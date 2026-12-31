import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { visibleTextPath } from "../../electron/shared-text-rules.mjs";
import {
  OWNER_FILE_REVIEWS_PATH, type OwnerFileReview, type OwnerFileReviewRequest,
} from "../../shared/owner-file-reviews.ts";
import type { OwnerFileAccess } from "../owner/folder-grants.ts";
import type { RequestAuth } from "../request-auth.ts";
import { prepareFileReceipts, type FileReceiptTable } from "../shared-file-effect-claims.ts";
import { createAgyFileEffectBridge } from "../agy-file-effect-bridge.ts";
import { PASS, type RouteHandler } from "./table.ts";

const uuid = z.string().uuid();
const id = { kind: z.enum(["edit", "agy"]), id: z.union([uuid, z.string().regex(/^[a-f0-9]{64}$/)]) };
const request: z.ZodType<OwnerFileReviewRequest> = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  z.object({ action: z.literal("inspect"), ...id }).strict(),
  z.object({ action: z.literal("release"), ...id, revision: uuid, stopped: z.literal(true), checkedBackup: z.literal(true) }).strict(),
]);
const target = z.object({ computerId: uuid, folderId: uuid, path: z.string().max(2048).refine(visibleTextPath) }).strict();
const tables = [
  { kind: "edit", table: "owner_shared_text_edits", column: "operation_id" },
  { kind: "agy", table: "agy_file_effects", column: "job_id" },
] as const;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

function legacyOwner(table: FileReceiptTable, principal: string) {
  return hash(table === "owner_shared_text_edits" ? principal : JSON.stringify(["agy.file.effect.owner", principal]));
}

export function createOwnerFileReviewRoutes(deps: OwnerFileAccess & { dataDir: string }): RouteHandler {
  const reader = createAgyFileEffectBridge(deps);
  const reviews = new WeakMap<object, { revision: string; fingerprint: string; expires: number }>();
  function withDb<T>(work: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(join(deps.dataDir, "runtime.db"));
    try { db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL"); return work(db); }
    finally { db.close(); }
  }

  withDb(db => {
    for (const { table } of tables) {
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) prepareFileReceipts(db, table);
    }
  });

  function desktop(auth: RequestAuth) {
    if (auth.kind !== "session" || !deps.current(auth)) return;
    const entry = deps.computers.registeredBy(auth.session.id);
    if (!entry?.online || !entry.registration.atomicFileReplace || entry.person !== deps.principal(auth)) return;
    const key = deps.computers.fileDesktopKey(entry.registration.id, entry.person);
    return { ...entry, key };
  }

  function pending(entry: NonNullable<ReturnType<typeof desktop>>) {
    return withDb(db => tables.flatMap(({ kind, table, column }) => {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) return [];
      const receipts = db.prepare(`SELECT ${column} AS id,target,checked_at,reported,owner_hash,desktop_key,desired_sha
        FROM ${table} WHERE status='uncertain' AND reviewed_at IS NULL AND reviewed_sha IS NULL
        AND (desktop_key=? OR (desktop_key IS NULL AND owner_hash=?))`).all(entry.key, legacyOwner(table, entry.person));
      return receipts.flatMap(row => {
        const file = target.parse(JSON.parse(String(row.target)));
        const folder = entry.registration.folders.find(item => item.id === file.folderId && item.fileText && item.write);
        if (file.computerId !== entry.registration.id || !folder) return [];
        const item: OwnerFileReview = { kind, id: String(row.id), computer: entry.registration.name,
          folder: folder.name, path: file.path, startedAt: Number(row.checked_at) };
        return [{ item, file, row, table, column }];
      });
    }));
  }

  return async ({ path, method, req, res, auth, json, readBody }) => {
    if (path !== OWNER_FILE_REVIEWS_PATH) return PASS;
    res.setHeader("Cache-Control", "private, no-store");
    if (method !== "POST") return json(res, 405, { error: "Method not allowed" });
    if (!deps.current(auth)) return json(res, 403, { error: "A paired owner is required" });
    const parsed = request.safeParse(await readBody(req, 4096));
    if (!parsed.success) return json(res, 400, { error: "Invalid file review" });
    const input = parsed.data;
    const conflict = () => json(res, 409, { error: "Check the desktop, destination and recovery backup again" });
    try {
      const entry = desktop(auth);
      if (!entry) return conflict();
      const items = pending(entry);
      if (input.action === "list") return json(res, 200, { items: items.map(({ item }) => item) });
      const selected = items.find(({ item }) => item.kind === input.kind && item.id === input.id);
      if (!selected || entry.busy) return conflict();
      const { item, row, file, table, column } = selected;
      const challenge = reviews.get(entry.registration);
      if (input.action === "release" && (!challenge || challenge.revision !== input.revision || challenge.expires <= Date.now())) return conflict();
      // The desktop serializes its operations. A fresh leased read must finish before a hold can be released.
      const observed = await reader.read(auth, file);
      const current = desktop(auth);
      if (!current || current.registration !== entry.registration || current.busy || observed.desktopKey !== entry.key) return conflict();
      const fingerprint = hash(JSON.stringify([table, row, observed.sha256]));
      if (input.action === "inspect") {
        const revision = randomUUID();
        reviews.set(entry.registration, { revision, fingerprint, expires: Date.now() + 5 * 60_000 });
        return json(res, 200, { ...item, sha256: observed.sha256, revision });
      }
      if (!challenge || reviews.get(entry.registration) !== challenge) return conflict();
      reviews.delete(entry.registration);
      if (challenge.expires <= Date.now() || challenge.fingerprint !== fingerprint) return conflict();
      const changed = withDb(db => {
        db.exec("BEGIN IMMEDIATE");
        try {
          const result = db.prepare(`UPDATE ${table} SET reviewed_at=?, reviewed_sha=?
            WHERE ${column}=? AND status='uncertain' AND reviewed_at IS NULL AND reviewed_sha IS NULL
            AND checked_at=? AND target=? AND reported=? AND owner_hash=? AND desktop_key IS ? AND desired_sha=?`)
            .run(Date.now(), observed.sha256, item.id, row.checked_at, row.target, row.reported, row.owner_hash, row.desktop_key, row.desired_sha);
          if (result.changes && table === "agy_file_effects") {
            db.prepare("UPDATE agy_assignments SET artifact_source=NULL WHERE id=?").run(item.id);
          }
          db.exec("COMMIT");
          return result.changes;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      });
      return changed ? json(res, 200, { status: "reviewed" }) : conflict();
    } catch { return conflict(); }
  };
}
