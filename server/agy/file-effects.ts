import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { z } from "zod";
import { ATTACHMENTS_DIR } from "../attachments.ts";
import { withStoredAttachment } from "../attachment-containment.ts";
import type { RequestAuth } from "../request-auth.ts";
import { sharedComputerNeverLeased } from "../shared-computers.ts";
import { claimSharedFileTarget, fileReceiptReviewed, prepareFileReceipts, SharedFileTargetHeld } from "../shared-file-effect-claims.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import type { AgyScope } from "./assignments.ts";
import { committedReply, outputName, sourceMessage, type ChatStore } from "./delivery.ts";
import type { AgyDispatcher } from "./dispatcher.ts";
import { check, digest } from "./wire.ts";

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const maxSharedFileBytes = 256 * 1024;
const targetSchema = z.object({
  computerId: z.string().uuid(), folderId: z.string().uuid(),
  path: z.string().min(1).max(2048).refine(path => !/[\\:\p{Cc}\p{Cs}]/u.test(path) &&
    path.split("/").every(part => part && part !== "." && part !== ".." && part.normalize("NFC").toLowerCase() !== ".git")),
}).strict();
export type AgyFileTarget = z.infer<typeof targetSchema>;
type FileState = { sha256: string; desktopKey: string };
export interface AgyFileEffectBridge {
  inspect(auth: RequestAuth, target: AgyFileTarget): Promise<FileState>;
  write(auth: RequestAuth, target: AgyFileTarget, content: string, expectedSha256: string, active: () => boolean): Promise<void>;
  read(auth: RequestAuth, target: AgyFileTarget): Promise<FileState>;
}
const request = z.discriminatedUnion("action", [
  z.object({ action: z.literal("eligibility"), jobId: sha }).strict(),
  z.object({ action: z.literal("inspect"), jobId: sha, target: targetSchema }).strict(),
  z.object({ action: z.literal("commit"), jobId: sha, target: targetSchema, baseSha256: sha, revision: sha,
    confirmed: z.literal(true) }).strict(),
  z.object({ action: z.literal("status"), jobId: sha }).strict(),
  z.object({ action: z.literal("recover"), jobId: sha }).strict(),
]);
type Session = Extract<RequestAuth, { kind: "session" }>;
type Source = NonNullable<ReturnType<AgyDispatcher["artifactSource"]>>;

interface Deps {
  dataDir: string;
  dispatcher: AgyDispatcher;
  store: ChatStore;
  bridge: AgyFileEffectBridge;
  owner(auth: RequestAuth): boolean;
  actorKey(auth: Session): string;
  visibleFor(auth: RequestAuth): { bot(id: string): boolean; thread(id: string): boolean };
  levelOf(auth: RequestAuth, botId: string): string;
}

export function createAgyFileEffects(deps: Deps) {
  const db = new DatabaseSync(join(deps.dataDir, "runtime.db"));
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS agy_file_effects (
      job_id TEXT PRIMARY KEY, owner_hash TEXT NOT NULL, bot_id TEXT NOT NULL, thread_id TEXT NOT NULL,
      target TEXT NOT NULL, base_sha TEXT NOT NULL, desired_sha TEXT NOT NULL, revision TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('uncertain','confirmed')), checked_at INTEGER NOT NULL,
      reported INTEGER NOT NULL DEFAULT 0
    );
    UPDATE agy_assignments SET artifact_source=NULL
      WHERE id IN (SELECT job_id FROM agy_file_effects WHERE status='confirmed')`);
  prepareFileReceipts(db, "agy_file_effects");
  const current = (auth: RequestAuth): auth is Session => auth.kind === "session" && auth.via !== "ticket" &&
    !auth.session.token && auth.scopes.includes("admin") && deps.owner(auth);
  const ownerHash = (auth: Session) => digest(["agy.file.effect.owner", deps.actorKey(auth)]);
  const allowed = (auth: Session, scope: AgyScope) => {
    const visible = deps.visibleFor(auth);
    const source = sourceMessage(deps.store, scope);
    return current(auth) && visible.bot(scope.botId) && visible.thread(scope.threadId) &&
      deps.levelOf(auth, scope.botId) === "edit" && !!source &&
      (!source.sender || source.sender.id === deps.actorKey(auth));
  };
  const saved = (id: string, owner: string) => {
    const row = db.prepare("SELECT * FROM agy_file_effects WHERE job_id=? AND owner_hash=?").get(id, owner);
    if (!row) return;
    const visible = { botId: String(row.bot_id), threadId: String(row.thread_id) };
    if (row.status === "confirmed") return { status: "confirmed" as const, ...visible };
    if (fileReceiptReviewed(row)) return { status: "reviewed" as const, ...visible };
    return { status: "uncertain" as const, target: targetSchema.parse(JSON.parse(String(row.target))),
      desktopKey: row.desktop_key, desiredSha256: String(row.desired_sha), reported: row.reported === 1, ...visible };
  };
  const markConfirmed = (id: string, owner: string) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const changed = db.prepare(`UPDATE agy_file_effects SET status='confirmed',target='',base_sha='',desired_sha='',revision='',checked_at=?
        WHERE job_id=? AND owner_hash=? AND status='uncertain' AND reported=1 AND reviewed_at IS NULL`)
        .run(Date.now(), id, owner).changes;
      if (changed) db.prepare("UPDATE agy_assignments SET artifact_source=NULL WHERE id=?").run(id);
      db.exec("COMMIT");
      return Boolean(changed);
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  async function artifact(auth: Session, jobId: string) {
    const source: Source | undefined = deps.dispatcher.artifactSource(jobId);
    check(source && allowed(auth, source.scope));
    const { scope, messageId, attachmentDigest, output } = source;
    check(output.size <= maxSharedFileBytes);
    check(await committedReply(deps.store, scope, { id: jobId, digest: source.digest }, messageId, attachmentDigest,
      () => check(allowed(auth, scope))));
    const reply = deps.store.activePath(scope.threadId).find(message => message.id === messageId);
    check(reply?.role === "bot" && reply.turnId === "agy-" + jobId && reply.turnSucceeded &&
      reply.replyToId === scope.requestId && reply.attachments?.length === 1);
    const file = reply.attachments[0]!;
    check(file.kind === "file" && file.name === outputName(output.path) && /\.(txt|md|csv|tsv|json)$/i.test(file.name));
    const content = await withStoredAttachment(ATTACHMENTS_DIR, file.path, maxSharedFileBytes, async (handle, size) => {
      check(size > 0 && size === output.size);
      const chunks: Buffer[] = [];
      for await (const chunk of handle.createReadStream({ start: 0, end: size - 1, autoClose: false })) chunks.push(Buffer.from(chunk));
      const bytes = Buffer.concat(chunks);
      check(bytes.length === size && createHash("sha256").update(bytes).digest("hex") === output.sha256);
      const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      check(Buffer.from(content, "utf8").equals(bytes));
      return content;
    });
    check(typeof content === "string");
    return { source, name: file.name, content, sha256: output.sha256 };
  }
  const revision = (jobId: string, source: Source, target: AgyFileTarget, baseSha256: string, owner: string) =>
    digest(["agy.file.effect", jobId, source.messageId, source.digest, source.output.sha256, target, baseSha256, owner]);
  async function verify(auth: Session, jobId: string, owner: string) {
    const row = saved(jobId, owner);
    check(row);
    if (row.status !== "uncertain") return row.status;
    if (!row.reported) return "uncertain";
    try {
      const observed = await deps.bridge.read(auth, row.target);
      if ((row.desktopKey === null || row.desktopKey === observed.desktopKey) &&
          sha.safeParse(observed.sha256).success && observed.sha256 === row.desiredSha256 && markConfirmed(jobId, owner)) {
        return "confirmed";
      }
    } catch {}
    return "uncertain";
  }
  const route: RouteHandler = async ({ path, method, auth, res, json, readBody, req }) => {
    if (path !== "/api/agy/file-effects") return PASS;
    res.setHeader("Cache-Control", "private, no-store");
    if (method !== "POST") return json(res, 405, { error: "Method not allowed" });
    if (!current(auth)) return json(res, 403, { error: "A paired owner device is required" });
    const parsed = request.safeParse(await readBody(req, 16 * 1024));
    if (!parsed.success) return json(res, 400, { error: "Invalid AGY file action" });
    const input = parsed.data;
    const owner = ownerHash(auth);
    if (input.action === "eligibility") {
      if (db.prepare("SELECT 1 FROM agy_file_effects WHERE job_id=?").get(input.jobId)) {
        return json(res, 200, { jobId: input.jobId, effectReady: false });
      }
      try {
        const selected = await artifact(auth, input.jobId);
        return json(res, 200, { jobId: input.jobId, effectReady: !!selected });
      } catch { return json(res, 200, { jobId: input.jobId, effectReady: false }); }
    }
    if (input.action === "status" || input.action === "recover") {
      const row = saved(input.jobId, owner);
      if (!row || !deps.visibleFor(auth).bot(row.botId) || !deps.visibleFor(auth).thread(row.threadId)) {
        return json(res, 404, { error: "AGY file action unavailable" });
      }
      const status = input.action === "recover" ? await verify(auth, input.jobId, owner) : row.status;
      return json(res, status === "uncertain" ? 202 : 200, { jobId: input.jobId, status });
    }
    if (db.prepare("SELECT 1 FROM agy_file_effects WHERE job_id=?").get(input.jobId)) {
      return json(res, 409, { error: "AGY file action already dispatched" });
    }
    let selected: Awaited<ReturnType<typeof artifact>>;
    try { selected = await artifact(auth, input.jobId); }
    catch { return json(res, 404, { error: "AGY result unavailable" }); }
    let baseSha256: string;
    let desktopKey: string;
    try {
      const observed = await deps.bridge.inspect(auth, input.target);
      baseSha256 = sha.parse(observed.sha256);
      desktopKey = sha.parse(observed.desktopKey);
    } catch { return json(res, 409, { error: "Shared file unavailable" }); }
    const token = digest([revision(input.jobId, selected.source, input.target, baseSha256, owner), desktopKey]);
    if (input.action === "inspect") {
      return json(res, 200, { status: "ready", jobId: input.jobId, name: selected.name, content: selected.content,
        sha256: selected.sha256, baseSha256, target: input.target, revision: token });
    }
    if (input.baseSha256 !== baseSha256 || input.revision !== token || !allowed(auth, selected.source.scope)) {
      return json(res, 409, { error: "AGY file review changed" });
    }
    try {
      claimSharedFileTarget(db, input.target, () => db.prepare(`INSERT INTO agy_file_effects
        (job_id,owner_hash,bot_id,thread_id,target,base_sha,desired_sha,revision,status,checked_at,desktop_key)
        VALUES(?,?,?,?,?,?,?,?,'uncertain',?,?)`)
        .run(input.jobId, owner, selected.source.scope.botId, selected.source.scope.threadId, JSON.stringify(input.target),
          baseSha256, selected.sha256, token, Date.now(), desktopKey));
    } catch (error) { return json(res, 409, { error: error instanceof SharedFileTargetHeld
      ? "Shared file action needs review before another write" : "AGY file action already dispatched" }); }
    try {
      await deps.bridge.write(auth, input.target, selected.content, baseSha256, () => allowed(auth, selected.source.scope));
      db.prepare("UPDATE agy_file_effects SET reported=1 WHERE job_id=? AND owner_hash=? AND status='uncertain' AND reviewed_at IS NULL")
        .run(input.jobId, owner);
    } catch (error) {
      if (sharedComputerNeverLeased(error)) {
        try {
          const removed = db.prepare(`DELETE FROM agy_file_effects
            WHERE job_id=? AND owner_hash=? AND status='uncertain' AND reported=0 AND reviewed_at IS NULL`).run(input.jobId, owner).changes;
          if (removed) return json(res, 409, { error: "AGY file action did not start; review and retry" });
        } catch {}
      }
    }
    const status = await verify(auth, input.jobId, owner);
    return json(res, status === "uncertain" ? 202 : 200, { jobId: input.jobId, status });
  };
  return { route, close: () => db.close() };
}
