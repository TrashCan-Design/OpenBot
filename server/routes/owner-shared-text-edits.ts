import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { z } from "zod";
import { visibleTextPath } from "../../electron/shared-text-rules.mjs";
import type { RequestAuth } from "../request-auth.ts";
import { sharedComputerNeverLeased } from "../shared-computers.ts";
import { selectOwnerFolder, type OwnerFileAccess } from "../owner/folder-grants.ts";
import { claimSharedFileTarget, fileReceiptReviewed, prepareFileReceipts, SharedFileTargetHeld } from "../shared-file-effect-claims.ts";
import { PASS, type RouteHandler } from "./table.ts";

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const target = z.object({ computerId: z.string().uuid(), folderId: z.string().uuid(),
  path: z.string().max(2048).refine(value => visibleTextPath(value) && /\.(?:txt|md|csv|json)$/i.test(value)) }).strict();
const request = z.discriminatedUnion("action", [
  z.object({ action: z.literal("inspect"), target }).strict(),
  z.object({ action: z.literal("commit"), operationId: z.string().uuid(), target, baseSha256: sha,
    oldText: z.string().min(1).max(64 * 1024), newText: z.string().max(64 * 1024), confirmed: z.literal(true) }).strict(),
  z.object({ action: z.literal("status"), operationId: z.string().uuid() }).strict(),
]);
type Target = z.infer<typeof target>;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

function resultData(result: unknown): Record<string, unknown> {
  if (!result || typeof result !== "object" || !("content" in result) || !Array.isArray(result.content) ||
      result.content[0]?.type !== "text" || typeof result.content[0].text !== "string" ||
      "isError" in result && result.isError === true) throw new Error("Shared file unavailable");
  const data: unknown = JSON.parse(result.content[0].text);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Shared file unavailable");
  return data as Record<string, unknown>;
}

export function createOwnerSharedTextEditRoutes(deps: OwnerFileAccess & { dataDir: string }): RouteHandler {
  const database = join(deps.dataDir, "runtime.db");
  const withDb = <T>(work: (db: DatabaseSync) => T): T => {
    const db = new DatabaseSync(database);
    try { db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL"); return work(db); }
    finally { db.close(); }
  };
  withDb(db => db.exec(`CREATE TABLE IF NOT EXISTS owner_shared_text_edits (
    operation_id TEXT PRIMARY KEY, owner_hash TEXT NOT NULL, target TEXT NOT NULL,
    desired_sha TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('uncertain','confirmed')),
    checked_at INTEGER NOT NULL, reported INTEGER NOT NULL DEFAULT 0
  )`));
  withDb(db => {
    prepareFileReceipts(db, "owner_shared_text_edits");
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS owner_shared_text_edits_pending
      ON owner_shared_text_edits(owner_hash,target) WHERE status='uncertain' AND reviewed_at IS NULL;
      DROP INDEX IF EXISTS owner_shared_text_edits_target`);
  });
  const read = async (auth: RequestAuth, value: Target, whole: boolean) => {
    const access = selectOwnerFolder(deps, auth, value, true);
    if (!access) throw new Error("Shared text folder unavailable");
    const result = resultData(await deps.computers.requestOnline({
      computer_id: value.computerId, folder_id: value.folderId, action: "read_file", path: value.path,
      start_line: whole ? 1 : Number.MAX_SAFE_INTEGER, end_line: whole ? 200 : Number.MAX_SAFE_INTEGER,
    }, access.principal, access.active));
    if (!access.active() || !sha.safeParse(result.sha256).success) throw new Error("Shared file unavailable");
    if (!whole) return { sha256: result.sha256 as string, content: "" };
    if (typeof result.content !== "string" || result.truncated !== false) {
      throw new Error("Shared file exceeds the edit preview limit");
    }
    const content = Buffer.byteLength(result.content) === result.bytes && hash(result.content) === result.sha256
      ? result.content : "\uFEFF" + result.content;
    if (Buffer.byteLength(content) !== result.bytes || hash(content) !== result.sha256 ||
        Buffer.byteLength(content) > 64 * 1024) throw new Error("Shared file exceeds the edit preview limit");
    return { sha256: result.sha256 as string, content };
  };
  const saved = (operationId: string, ownerHash: string) => withDb(db => db.prepare(
    "SELECT * FROM owner_shared_text_edits WHERE operation_id=? AND owner_hash=?"
  ).get(operationId, ownerHash));
  const verify = async (auth: RequestAuth, operationId: string, ownerHash: string) => {
    const row = saved(operationId, ownerHash);
    if (!row) return null;
    if (row.status === "confirmed") return "confirmed";
    if (fileReceiptReviewed(row)) return "reviewed";
    if (row.reported !== 1) return "uncertain";
    try {
      const value = target.parse(JSON.parse(String(row.target)));
      const access = selectOwnerFolder(deps, auth, value, true);
      if (!access || row.desktop_key !== null && row.desktop_key !== deps.computers.fileDesktopKey(value.computerId, access.principal)) return "uncertain";
      if ((await read(auth, value, false)).sha256 === row.desired_sha) {
        const changed = withDb(db => db.prepare("UPDATE owner_shared_text_edits SET status='confirmed',target='',desired_sha='',checked_at=? WHERE operation_id=? AND owner_hash=? AND status='uncertain' AND reported=1 AND reviewed_at IS NULL")
          .run(Date.now(), operationId, ownerHash).changes);
        if (changed) return "confirmed";
      }
    } catch {}
    return "uncertain";
  };
  return async ({ path, method, auth, req, res, json, readBody }) => {
    if (path !== "/api/owner/shared-files/edit") return PASS;
    res.setHeader("Cache-Control", "private, no-store");
    if (method !== "POST") return json(res, 405, { error: "Method not allowed" });
    if (!deps.current(auth)) return json(res, 403, { error: "A paired owner is required" });
    // JSON may encode each UTF-16 code unit of both 64 KiB passages as a six-byte escape.
    const parsed = request.safeParse(await readBody(req, 2 * 64 * 1024 * 6 + 16 * 1024));
    if (!parsed.success) return json(res, 400, { error: "Invalid shared text edit" });
    const input = parsed.data;
    const principal = deps.principal(auth);
    if (!principal) return json(res, 403, { error: "A paired owner is required" });
    const ownerHash = hash(principal);
    if (input.action === "status") {
      const status = await verify(auth, input.operationId, ownerHash);
      if (!status && withDb(db => Boolean(db.prepare("SELECT 1 FROM owner_shared_text_edits WHERE operation_id=?").get(input.operationId)))) {
        return json(res, 403, { error: "Shared text edit belongs to another owner" });
      }
      return status ? json(res, status === "uncertain" ? 202 : 200, { operationId: input.operationId, status })
        : json(res, 404, { error: "Shared text edit unavailable" });
    }
    if (input.action === "inspect") {
      try { return json(res, 200, { status: "ready", ...(await read(auth, input.target, true)) }); }
      catch { return json(res, 409, { error: "Shared text file unavailable or too large to edit" }); }
    }
    if (saved(input.operationId, ownerHash)) return json(res, 409, { error: "Shared text edit already dispatched" });
    const neverLeased = (error: string) => json(res, 409, { error, code: "never_leased" });
    if (Buffer.from(input.oldText, "utf8").toString("utf8") !== input.oldText ||
        Buffer.from(input.newText, "utf8").toString("utf8") !== input.newText ||
        input.oldText.includes("\0") || input.newText.includes("\0")) {
      return json(res, 400, { error: "Invalid shared text edit" });
    }
    let content: string;
    let desired: string;
    const access = selectOwnerFolder(deps, auth, input.target, true);
    if (!access) return neverLeased("Shared text folder unavailable");
    try {
      const file = await read(auth, input.target, true);
      if (!access.active() || file.sha256 !== input.baseSha256) throw new Error("Shared text file changed");
      const at = file.content.indexOf(input.oldText);
      if (at < 0 || file.content.indexOf(input.oldText, at + 1) >= 0) throw new Error("Select a unique exact passage");
      content = file.content.slice(0, at) + input.newText + file.content.slice(at + input.oldText.length);
      if (Buffer.byteLength(content) > 256 * 1024) throw new Error("Shared text edit is too large");
      desired = hash(content);
    } catch { return neverLeased("Shared text file changed or exact passage unavailable"); }
    try {
      const desktop = deps.computers.fileDesktopKey(input.target.computerId, access.principal);
      withDb(db => claimSharedFileTarget(db, input.target, () => db.prepare(`INSERT INTO owner_shared_text_edits
        (operation_id,owner_hash,target,desired_sha,status,checked_at,desktop_key) VALUES(?,?,?,?,'uncertain',?,?)`)
        .run(input.operationId, ownerHash, JSON.stringify(input.target), desired, Date.now(), desktop)));
    } catch (error) {
      if (error instanceof SharedFileTargetHeld) return neverLeased("Shared file action needs review before another edit");
      return json(res, 409, { error: "Shared text edit already dispatched" });
    }
    try {
      const result = resultData(await deps.computers.requestOnline({
        computer_id: input.target.computerId, folder_id: input.target.folderId, action: "write_file", path: input.target.path,
        content, expected_sha256: input.baseSha256, atomic_required: true,
      }, access.principal, access.active));
      if (result.written !== true || result.sha256 !== desired) throw new Error("Shared text edit unconfirmed");
      withDb(db => db.prepare("UPDATE owner_shared_text_edits SET reported=1 WHERE operation_id=? AND owner_hash=? AND status='uncertain' AND reviewed_at IS NULL")
        .run(input.operationId, ownerHash));
    } catch (error) {
      if (sharedComputerNeverLeased(error)) {
        try {
          const removed = withDb(db => db.prepare(`DELETE FROM owner_shared_text_edits
            WHERE operation_id=? AND owner_hash=? AND status='uncertain' AND reported=0 AND reviewed_at IS NULL`)
            .run(input.operationId, ownerHash).changes);
          if (removed) return neverLeased("Shared text edit did not start; review and retry");
        } catch {}
      }
    }
    const status = await verify(auth, input.operationId, ownerHash);
    return json(res, status === "confirmed" ? 200 : 202, { operationId: input.operationId, status });
  };
}
