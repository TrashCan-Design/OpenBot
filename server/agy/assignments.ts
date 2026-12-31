import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { AgyDelivery, AgyOutcome } from "./client.ts";
import { actionKind } from "./actions.ts";
import { AgyGrants } from "./grants.ts";
import { agyUsage, check, digest, validateRef, type AgyRef } from "./wire.ts";

const key = z.string().trim().min(1).max(256).regex(/^[^\p{Cc}\p{Cs}]+$/u);
const effect = z.object({
  kind: actionKind, profile: key.optional(), revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  targetId: key, accountId: key, precondition: key,
}).strict();
export const scopeSchema = z.object({
  ownerId: key, botId: key, threadId: key, requestId: key, grantId: key, generation: z.number().int().positive(),
  routineRunId: key.optional(), effect: effect.optional(), questionDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  artifactDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  handoff: z.object({ rootId: key, assignmentId: key, attempt: z.number().int().positive() }).strict().optional(),
}).strict();
export type AgyScope = z.infer<typeof scopeSchema>;
export const proofSchema = z.object({ state: z.enum(["confirmed", "absent"]), receiptId: key }).strict();
export type EffectProof = z.infer<typeof proofSchema>;
export function origin(scope: AgyScope) {
  return digest([scope.botId, scope.threadId, scope.requestId, scope.routineRunId, scope.grantId]);
}
export interface Assignment {
  scope: AgyScope;
  ref: AgyRef;
  revision: number;
  launched: boolean;
  stopping: boolean;
  resultDigest?: string;
  resultStatus?: string;
  messageId?: string;
  attachmentDigest?: string;
  actionStarted?: boolean;
  proof?: EffectProof;
}

export class AgyAssignments {
  private readonly db: DatabaseSync;
  readonly grants: AgyGrants;
  constructor(dataDir: string) {
    const db = this.db = new DatabaseSync(join(dataDir, "runtime.db"));
    db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS agy_assignments (
        id TEXT PRIMARY KEY, origin TEXT NOT NULL UNIQUE, owner_hash TEXT NOT NULL,
        scope TEXT, ref TEXT, input_digest TEXT, revision INTEGER NOT NULL DEFAULT 1,
        launched INTEGER NOT NULL DEFAULT 0, stopping INTEGER NOT NULL DEFAULT 0,
        result_digest TEXT, result_status TEXT, message_id TEXT, attachment_digest TEXT, artifact_source TEXT, effect_proof TEXT,
        status TEXT NOT NULL, code TEXT, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS agy_pending ON agy_assignments(updated_at) WHERE ref IS NOT NULL;
    `);
    this.grants = new AgyGrants(db);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('agy_assignments') WHERE name='usage'").get()) {
      db.exec("ALTER TABLE agy_assignments ADD COLUMN usage TEXT");
    }
    if (!db.prepare("SELECT 1 FROM pragma_table_info('agy_assignments') WHERE name='action_prepared'").get()) {
      db.exec("ALTER TABLE agy_assignments ADD COLUMN action_prepared INTEGER NOT NULL DEFAULT 0");
    }
    if (!db.prepare("SELECT 1 FROM pragma_table_info('agy_assignments') WHERE name='action_started'").get()) {
      db.exec("ALTER TABLE agy_assignments ADD COLUMN action_started INTEGER NOT NULL DEFAULT 0");
    }
    if (!db.prepare("SELECT 1 FROM pragma_table_info('agy_assignments') WHERE name='attachment_digest'").get()) {
      db.exec("ALTER TABLE agy_assignments ADD COLUMN attachment_digest TEXT");
    }
    if (!db.prepare("SELECT 1 FROM pragma_table_info('agy_assignments') WHERE name='artifact_source'").get()) {
      db.exec("ALTER TABLE agy_assignments ADD COLUMN artifact_source TEXT");
    }
    if (!db.prepare("SELECT 1 FROM pragma_table_info('agy_assignments') WHERE name='result_status'").get()) {
      db.exec(`ALTER TABLE agy_assignments ADD COLUMN result_status TEXT;
        UPDATE agy_assignments SET result_status=status WHERE result_digest IS NOT NULL AND status IN ('completed','partial')`);
    }
    db.prepare(`UPDATE agy_assignments SET status='interrupted',updated_at=?
      WHERE status='queued' AND stopping=0 AND launched=0 AND ref IS NULL AND input_digest IS NULL
      AND json_valid(scope) AND json_type(scope,'$.handoff')='object'
      AND EXISTS (SELECT 1 FROM execution_steps s WHERE s.id=agy_assignments.id AND s.kind='agy'
        AND s.state='cancelled' AND s.started IS NULL)`).run(Date.now());
    db.prepare("UPDATE agy_assignments SET status='cancelled',scope=NULL,ref=NULL,updated_at=? WHERE status='queued' AND launched=0")
      .run(Date.now());
  }

  has(id: string, scope: AgyScope) {
    return !!this.db.prepare("SELECT 1 FROM agy_assignments WHERE id=? OR origin=?").get(id, origin(scope));
  }

  resume(id: string, scope: AgyScope) {
    const prior = this.db.prepare("SELECT scope FROM agy_assignments WHERE id=? AND origin=? AND status='interrupted'").get(id, origin(scope));
    if (!prior || !scope.handoff) return false;
    const saved = scopeSchema.parse(JSON.parse(String(prior.scope)));
    if (!saved.handoff || saved.handoff.attempt >= scope.handoff.attempt) return false;
    const expected = { ...saved, generation: scope.generation, handoff: { ...saved.handoff, attempt: scope.handoff.attempt } };
    if (digest(expected) !== digest(scope)) return false;
    return this.db.prepare(`UPDATE agy_assignments SET scope=?,status='queued',updated_at=?
      WHERE id=? AND status='interrupted' AND stopping=0 AND launched=0 AND ref IS NULL AND input_digest IS NULL`)
      .run(JSON.stringify(scope), Date.now(), id).changes === 1;
  }

  enqueue(id: string, scope: AgyScope) {
    this.db.prepare(`INSERT INTO agy_assignments
      (id,origin,owner_hash,scope,status,updated_at) VALUES(?,?,?,?,'queued',?)`)
      .run(id, origin(scope), digest(scope.ownerId), JSON.stringify(scope), Date.now());
  }

  unclaimed(id: string, outcome: AgyOutcome) {
    this.db.prepare(`UPDATE agy_assignments SET status=?,code=?,scope=NULL,updated_at=?
      WHERE id=? AND status='queued' AND ref IS NULL`)
      .run(outcome.status, outcome.code ?? null, Date.now(), id);
  }

  reserve(ref: AgyRef, scope: AgyScope) {
    check(scope.generation === ref.generation);
    check(this.db.prepare(`UPDATE agy_assignments SET ref=?,input_digest=?,updated_at=?
      WHERE id=? AND origin=? AND status='queued' AND ref IS NULL AND stopping=0`)
      .run(JSON.stringify(ref), ref.digest, Date.now(), ref.id, origin(scope)).changes === 1);
  }

  upload(ref: AgyRef) {
    check(this.db.prepare(`UPDATE agy_assignments SET status='reserved',updated_at=?
      WHERE id=? AND input_digest=? AND status='queued' AND ref IS NOT NULL AND stopping=0 AND launched=0`)
      .run(Date.now(), ref.id, ref.digest).changes === 1);
  }

  pending() {
    return this.db.prepare("SELECT id FROM agy_assignments WHERE ref IS NOT NULL ORDER BY updated_at").all().map(row => String(row.id));
  }

  released() {
    return this.db.prepare(`SELECT a.id, a.status FROM agy_assignments a JOIN execution_steps e ON e.id=a.id
      WHERE e.kind='agy' AND e.state='uncertain' AND a.status IN ('completed','partial','failed','expired','cancelled')`).all();
  }

  replyId(id: string, ownerId: string) {
    const row = this.db.prepare("SELECT message_id FROM agy_assignments WHERE id=? AND owner_hash=? AND status='completed'")
      .get(id, digest(ownerId));
    return typeof row?.message_id === "string" ? row.message_id : undefined;
  }

  artifactSource(id: string) {
    const row = this.db.prepare(`SELECT artifact_source, input_digest, message_id, attachment_digest
      FROM agy_assignments WHERE id=? AND status='completed' AND artifact_source IS NOT NULL
        AND result_digest IS NOT NULL AND message_id IS NOT NULL AND attachment_digest IS NOT NULL`).get(id);
    if (!row) return;
    const saved = JSON.parse(String(row.artifact_source));
    const scope = scopeSchema.parse(saved.scope);
    const output = z.object({ path: key, sha256: z.string().regex(/^[a-f0-9]{64}$/), size: z.number().int().positive().max(1024 * 1024) })
      .strict().parse(saved.output);
    check(scope.artifactDigest && scope.handoff && scope.handoff.rootId === scope.handoff.assignmentId &&
      !scope.routineRunId && !scope.effect);
    return { scope, output, digest: String(row.input_digest), messageId: String(row.message_id), attachmentDigest: String(row.attachment_digest) };
  }

  handoffReceipt(id: string, scope: AgyScope) {
    const handoff = scope.handoff;
    check(handoff && scope.generation === handoff.attempt);
    const row = this.db.prepare(`SELECT a.status, a.message_id, a.input_digest, a.attachment_digest, a.ref IS NOT NULL AS pending, s.started
      FROM agy_assignments a JOIN execution_handoffs h ON h.step=a.id JOIN execution_steps s ON s.id=a.id
      WHERE a.id=? AND a.origin=? AND a.owner_hash=? AND h.root_id=? AND h.assignment_id=? AND h.attempt=?
        AND s.kind='agy' AND s.started IS NOT NULL AND s.state IN ('uncertain','completed')`)
      .get(id, origin(scope), digest(scope.ownerId), handoff.rootId, handoff.assignmentId, handoff.attempt);
    check(row && typeof row.input_digest === "string" && typeof row.started === "number");
    return { status: row.status, messageId: row.message_id, digest: row.input_digest, pending: !!row.pending, started: row.started,
      attachmentDigest: typeof row.attachment_digest === "string" ? row.attachment_digest : undefined };
  }

  status(id: string, ownerId: string) {
    const row = this.db.prepare("SELECT status,code,usage,ref IS NOT NULL OR status='queued' AS pending,stopping FROM agy_assignments WHERE id=? AND owner_hash=?")
      .get(id, digest(ownerId));
    const usage = typeof row?.usage === "string" && agyUsage.safeParse(JSON.parse(String(row.usage)));
    return row && { ...(usage && usage.success ? { usage: usage.data } : {}),
      status: String(row.status), ...(row.code ? { code: String(row.code) } : {}),
      pending: !!row.pending, stopping: !!row.pending && !!row.stopping };
  }

  load(id: string): Assignment | undefined {
    const row = this.db.prepare("SELECT * FROM agy_assignments WHERE id=? AND ref IS NOT NULL").get(id);
    if (!row) return;
    const ref = JSON.parse(String(row.ref)) as AgyRef;
    validateRef(ref);
    const scope = scopeSchema.parse(JSON.parse(String(row.scope)));
    if (scope.questionDigest) check(ref.inputs.some(input => input.id === "question" && input.sha256 === scope.questionDigest));
    if (scope.artifactDigest) check(digest(ref.outputs) === scope.artifactDigest);
    check(ref.id === id && row.input_digest === ref.digest && ref.generation === scope.generation && row.origin === origin(scope));
    check(row.owner_hash === digest(scope.ownerId));
    return {
      ref, scope, revision: Number(row.revision), launched: !!row.launched, stopping: !!row.stopping,
      ...(row.result_digest ? { resultDigest: String(row.result_digest) } : {}),
      ...(row.result_status ? { resultStatus: String(row.result_status) } : {}),
      ...(row.message_id ? { messageId: String(row.message_id) } : {}),
      ...(row.attachment_digest ? { attachmentDigest: String(row.attachment_digest) } : {}),
      actionStarted: !!row.action_started,
      ...(row.effect_proof ? { proof: proofSchema.parse(JSON.parse(String(row.effect_proof))) } : {}),
    };
  }

  stop(id: string) {
    this.db.prepare("UPDATE agy_assignments SET stopping=1,updated_at=? WHERE id=? AND (ref IS NOT NULL OR status='queued')").run(Date.now(), id);
  }

  launch(ref: AgyRef, revision: number) {
    check(this.db.prepare(`UPDATE agy_assignments SET revision=?,launched=1,status='running',updated_at=?
      WHERE id=? AND input_digest=? AND status='reserved' AND stopping=0 AND launched=0`)
      .run(revision, Date.now(), ref.id, ref.digest).changes === 1);
  }

  observe(ref: AgyRef, revision: number) {
    check(this.db.prepare(`UPDATE agy_assignments SET revision=?,updated_at=?
      WHERE id=? AND input_digest=? AND ref IS NOT NULL AND result_digest IS NULL AND revision<=?`)
      .run(revision, Date.now(), ref.id, ref.digest, revision).changes === 1);
  }

  prepareAction(id: string) {
    check(this.db.prepare(`UPDATE agy_assignments SET action_prepared=1, updated_at=?
      WHERE id=? AND action_started=1 AND action_prepared=0 AND stopping=0 AND effect_proof IS NULL AND ref IS NOT NULL`)
      .run(Date.now(), id).changes === 1);
  }

  prepared(id: string) {
    return !!this.db.prepare("SELECT 1 FROM agy_assignments WHERE id=? AND action_prepared=1").get(id);
  }

  claimAction(id: string, resultDigest: string) {
    check(this.db.prepare(`UPDATE agy_assignments SET action_started=1, updated_at=?
      WHERE id=? AND result_digest=? AND result_status='completed' AND ref IS NOT NULL AND stopping=0
      AND action_started=0 AND effect_proof IS NULL AND launched=1`).run(Date.now(), id, resultDigest).changes === 1);
  }

  proof(id: string, proof: EffectProof) {
    check(this.db.prepare(`UPDATE agy_assignments SET effect_proof=?,updated_at=?
      WHERE id=? AND ref IS NOT NULL AND launched=1 AND effect_proof IS NULL`)
      .run(JSON.stringify(proof), Date.now(), id).changes === 1);
  }

  accept({ ref, revision, resultDigest, partial }: AgyDelivery) {
    const status = partial ? "partial" : "completed";
    check(this.db.prepare(`UPDATE agy_assignments SET result_digest=?,result_status=?,revision=?,updated_at=?
      WHERE id=? AND input_digest=? AND ref IS NOT NULL AND launched=1
      AND ((result_digest IS NULL AND revision<?)
        OR (result_digest=? AND revision=? AND (result_status IS NULL OR result_status=?)))`)
      .run(resultDigest, status, revision, Date.now(), ref.id, ref.digest, revision, resultDigest, revision, status).changes === 1);
  }

  delivered(result: AgyDelivery, { id, attachmentDigest }: { id: string; attachmentDigest: string }) {
    const row = this.db.prepare("SELECT scope FROM agy_assignments WHERE id=? AND result_digest=? AND revision=?")
      .get(result.ref.id, result.resultDigest, result.revision);
    check(row?.scope);
    const scope = scopeSchema.parse(JSON.parse(String(row.scope)));
    const source = !result.partial && attachmentDigest !== "rejected" && result.ref.outputs.length === 1 &&
      result.outputs.length === 1 && scope.artifactDigest && scope.handoff && scope.handoff.rootId === scope.handoff.assignmentId &&
      !scope.routineRunId && !scope.effect
      ? JSON.stringify({ scope, output: { path: result.outputs[0]!.path, sha256: result.outputs[0]!.sha256, size: result.outputs[0]!.size } }) : null;
    check(this.db.prepare(`UPDATE agy_assignments SET message_id=?,attachment_digest=?,artifact_source=?,status='imported',updated_at=?
      WHERE id=? AND result_digest=? AND revision=? AND (message_id IS NULL OR message_id=?)
      AND (attachment_digest IS NULL OR attachment_digest=?) AND (artifact_source IS NULL OR artifact_source IS ?)`)
      .run(id, attachmentDigest, source, Date.now(), result.ref.id, result.resultDigest, result.revision, id, attachmentDigest, source).changes === 1);
  }

  record(id: string, outcome: AgyOutcome, done: boolean) {
    check(this.db.prepare(`UPDATE agy_assignments SET status=?,code=?,updated_at=?,revision=COALESCE(?,revision),usage=COALESCE(usage,?),
      ref=CASE WHEN ? THEN NULL ELSE ref END,scope=CASE WHEN ? THEN NULL ELSE scope END
      WHERE id=? AND ref IS NOT NULL AND revision<=COALESCE(?,revision)`)
      .run(outcome.status, outcome.code ?? null, Date.now(), outcome.revision ?? null,
        outcome.usage ? JSON.stringify(outcome.usage) : null, Number(done), Number(done), id, outcome.revision ?? null).changes === 1);
  }

  close() { this.db.close(); }
}
