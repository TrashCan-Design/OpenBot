import { effectCheck, type EffectCheck } from "../../shared/execution-evidence.ts";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { chmodSync, closeSync, openSync } from "node:fs";
import { DEFAULT_EXECUTION_POLICY, type BranchCheck, type DesktopAction, type ExecutionHistory, type ExecutionHistoryEntry, type ExecutionPolicy } from "../../shared/execution-policy.ts";
import { parseExecutionPolicy } from "./policy.ts";
import type { HandoffClaim } from "./handoff.ts";

export type ExecutionState = "laptop" | "parked" | "queued" | "running" | "completed" | "failed" | "expired" | "cancelled" | "uncertain";
export type ExecutionKind = "turn" | "helper" | "agy";
type Executor = "main" | "second" | "laptop" | "unknown";

const branchEligible = `s.kind='turn' AND s.started IS NOT NULL AND s.state IN ('completed','failed','cancelled','expired','uncertain')`;

export class ExecutionStore {
  private readonly db: DatabaseSync;
  private readonly desktopHistory: StatementSync;
  constructor(path: string) {
    if (path !== ":memory:") {
      closeSync(openSync(path, "a", 0o600));
      chmodSync(path, 0o600);
    }
    const db = this.db = new DatabaseSync(path);
    db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS execution_settings (
        id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, policy TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS execution_steps (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL, ready INTEGER NOT NULL,
        expires INTEGER NOT NULL, started INTEGER, ended INTEGER,
        read_only INTEGER NOT NULL DEFAULT 0 CHECK(read_only IN (0,1))
      );
      CREATE TABLE IF NOT EXISTS execution_routines (
        step TEXT PRIMARY KEY, run_id TEXT NOT NULL, policy TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS execution_run_idx ON execution_routines(run_id);
      CREATE TABLE IF NOT EXISTS execution_handoffs (
        step TEXT PRIMARY KEY, root_id TEXT NOT NULL, assignment_id TEXT NOT NULL, attempt INTEGER NOT NULL, active_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS execution_handoff_idx ON execution_handoffs(assignment_id, attempt);
      CREATE INDEX IF NOT EXISTS execution_root_idx ON execution_handoffs(root_id);
      CREATE TABLE IF NOT EXISTS execution_team_reviews (
        step TEXT PRIMARY KEY, skip INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS execution_desktop_actions (
        operation TEXT PRIMARY KEY, step TEXT NOT NULL, tool TEXT NOT NULL, authorized_at INTEGER NOT NULL,
        result TEXT CHECK(result IN ('completed','failed'))
      );
      CREATE INDEX IF NOT EXISTS execution_desktop_step_idx ON execution_desktop_actions(step);
      CREATE TABLE IF NOT EXISTS execution_effect_checks (step TEXT NOT NULL, observation TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS execution_effect_step_idx ON execution_effect_checks(step);
      CREATE TABLE IF NOT EXISTS execution_branch_checks (
        step TEXT NOT NULL, repository TEXT NOT NULL, branch TEXT NOT NULL,
        expected TEXT NOT NULL, observed TEXT, checked_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS execution_branch_step_idx ON execution_branch_checks(step);
      CREATE UNIQUE INDEX IF NOT EXISTS execution_single_step ON execution_steps((1)) WHERE state='running';
    `);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('execution_team_reviews') WHERE name='note'").get()) {
      db.exec("ALTER TABLE execution_team_reviews ADD COLUMN note TEXT");
    }
    if (!db.prepare("SELECT 1 FROM pragma_table_info('execution_steps') WHERE name='executor'").get()) {
      db.exec("ALTER TABLE execution_steps ADD COLUMN executor TEXT CHECK(executor IN ('main','second','laptop'))");
    }
    if (!db.prepare("SELECT 1 FROM pragma_table_info('execution_steps') WHERE name='thread_id'").get()) {
      db.exec("ALTER TABLE execution_steps ADD COLUMN thread_id TEXT");
    }
    if (!db.prepare("SELECT 1 FROM pragma_table_info('execution_steps') WHERE name='read_only'").get()) {
      db.exec("ALTER TABLE execution_steps ADD COLUMN read_only INTEGER NOT NULL DEFAULT 0 CHECK(read_only IN (0,1))");
    }
    if (!db.prepare("SELECT 1 FROM pragma_table_info('execution_handoffs') WHERE name='parent_id'").get()) {
      db.exec("ALTER TABLE execution_handoffs ADD COLUMN parent_id TEXT");
    }
    this.desktopHistory = db.prepare(`SELECT operation, tool, authorized_at, COALESCE(result,'unverified') AS result
      FROM execution_desktop_actions WHERE step=? ORDER BY rowid DESC LIMIT 5`);
    db.prepare("INSERT OR IGNORE INTO execution_settings VALUES(1,1,?)").run(JSON.stringify(DEFAULT_EXECUTION_POLICY));
    this.settings();
  }

  recover(now: number): void {
    this.db.prepare("UPDATE execution_steps SET state='failed', ended=? WHERE read_only=1 AND state IN ('running','laptop')").run(now);
    this.db.prepare(`UPDATE execution_handoffs SET active_ms=MAX(COALESCE(active_ms,0),
      ? - (SELECT started FROM execution_steps WHERE id=step))
      WHERE step IN (SELECT id FROM execution_steps WHERE state IN ('running','laptop') AND started IS NOT NULL)`).run(now);
    this.db.prepare(`UPDATE execution_steps SET state='uncertain', executor=COALESCE(executor,
      CASE WHEN state='laptop' THEN 'laptop' WHEN kind='agy' THEN 'second' ELSE 'main' END)
      WHERE state IN ('running','laptop')`).run();
    this.db.prepare("UPDATE execution_steps SET state='cancelled', ended=? WHERE state IN ('queued','parked')").run(now);
    const assignments = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assignments'").get();
    const preserve = assignments ? `AND NOT EXISTS (
      SELECT 1 FROM execution_handoffs h JOIN assignments a ON a.root_id=h.root_id
      WHERE h.step=execution_steps.id AND a.finished_at IS NULL
    )` : "";
    this.db.prepare(`DELETE FROM execution_steps WHERE ended IS NOT NULL AND ended<? AND state!='uncertain' ${preserve}`).run(now - 30 * 86400_000);
    this.db.exec("DELETE FROM execution_routines WHERE NOT EXISTS (SELECT 1 FROM execution_steps WHERE id=step)");
    this.db.exec("DELETE FROM execution_team_reviews WHERE NOT EXISTS (SELECT 1 FROM execution_steps WHERE id=step)");
    this.db.exec("DELETE FROM execution_handoffs WHERE NOT EXISTS (SELECT 1 FROM execution_steps WHERE id=step)");
    this.db.exec("DELETE FROM execution_effect_checks WHERE NOT EXISTS (SELECT 1 FROM execution_steps WHERE id=step)");
    this.db.exec("DELETE FROM execution_branch_checks WHERE NOT EXISTS (SELECT 1 FROM execution_steps WHERE id=step)");
    this.db.exec("DELETE FROM execution_desktop_actions WHERE NOT EXISTS (SELECT 1 FROM execution_steps WHERE id=step)");
  }

  teamReview(assignmentId: string, attempt: number) {
    const row = this.db.prepare(`SELECT s.id, s.state, s.ended, r.skip, r.note FROM execution_steps s
      JOIN execution_handoffs h ON h.step=s.id LEFT JOIN execution_team_reviews r ON r.step=s.id
      WHERE h.assignment_id=? AND h.attempt=? AND s.started IS NOT NULL AND s.kind='turn'`).all(assignmentId, attempt);
    if (row.length !== 1) return;
    const step = row[0]!;
    if (step.state === "failed" && typeof step.note === "string" && step.ended != null) {
      return { note: step.note, readyAt: Number(step.ended) };
    }
    if (step.state === "failed" && step.skip === 1) return "skip";
    if (step.state !== "uncertain") return;
    if (step.skip === null) this.db.prepare("INSERT OR IGNORE INTO execution_team_reviews(step) VALUES(?)").run(String(step.id));
    return "held";
  }

  handoffDispatched(assignmentId: string, attempt: number) {
    return !!this.db.prepare(`
      SELECT 1 FROM execution_handoffs h JOIN execution_steps s ON s.id=h.step
      WHERE h.assignment_id=? AND h.attempt=? AND s.started IS NOT NULL LIMIT 1
    `).get(assignmentId, attempt);
  }

  activeMs(rootId: string, runId?: string): number {
    const spent = runId === undefined
      ? this.db.prepare("SELECT SUM(active_ms) AS ms FROM execution_handoffs WHERE root_id=?").get(rootId)
      : this.db.prepare(`SELECT SUM(active_ms) AS ms FROM execution_handoffs
          WHERE root_id=? OR step IN (SELECT step FROM execution_routines WHERE run_id=?)`).get(rootId, runId);
    return Number(spent?.ms ?? 0);
  }

  dispatched(runId: string) {
    return !!this.db.prepare(`
      SELECT 1 FROM execution_routines r JOIN execution_steps s ON s.id=r.step
      WHERE r.run_id=? AND s.started IS NOT NULL LIMIT 1
    `).get(runId);
  }

  settings(): { revision: number; policy: ExecutionPolicy } {
    const row = this.db.prepare("SELECT revision,policy FROM execution_settings WHERE id=1").get()!;
    const policy = parseExecutionPolicy(JSON.parse(String(row.policy)));
    if (!policy) throw new Error("Invalid stored execution settings");
    return { revision: Number(row.revision), policy };
  }

  save(revision: number, policy: ExecutionPolicy): boolean {
    if (!parseExecutionPolicy(policy)) throw new Error("Invalid execution settings");
    return this.db.prepare("UPDATE execution_settings SET revision=revision+1,policy=? WHERE id=1 AND revision=?")
      .run(JSON.stringify(policy), revision).changes === 1;
  }

  private transaction<T>(write: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = write();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  queue(id: string, kind: ExecutionKind, ready: number, expires: number, run?: { id: string; policy: ExecutionPolicy }, handoff?: HandoffClaim,
    threadId?: string, readOnly = false) {
    const insert = () => this.db.prepare("INSERT INTO execution_steps(id,kind,state,ready,expires,thread_id,read_only) VALUES(?,?,'queued',?,?,?,?)")
      .run(id, kind, ready, expires, threadId ?? null, readOnly ? 1 : 0);
    if (!run && !handoff) return void insert();
    this.transaction(() => {
      const restored = kind === "agy" && handoff && this.db.prepare(`UPDATE execution_steps SET state='queued', ended=NULL
        WHERE id=? AND kind='agy' AND state='cancelled' AND started IS NULL AND ready=? AND expires=?
        AND EXISTS (SELECT 1 FROM execution_handoffs h LEFT JOIN execution_routines r ON r.step=h.step
          WHERE h.step=execution_steps.id AND h.root_id=? AND h.assignment_id=? AND h.attempt<? AND r.run_id IS ?)`)
        .run(id, ready, expires, handoff.rootId, handoff.assignmentId, handoff.attempt, run?.id ?? null).changes;
      if (restored && handoff) {
        this.db.prepare("UPDATE execution_handoffs SET attempt=?, active_ms=NULL WHERE step=?").run(handoff.attempt, id);
      } else {
        insert();
        if (run) this.db.prepare("INSERT INTO execution_routines VALUES(?,?,?)").run(id, run.id, JSON.stringify(run.policy));
        if (handoff) {
          const parent = this.hasAssignments() ? this.db.prepare("SELECT parent_id FROM assignments WHERE id=? AND root_id=?")
            .get(handoff.assignmentId, handoff.rootId)?.parent_id : null;
          this.db.prepare("INSERT INTO execution_handoffs(step, root_id, assignment_id, attempt, parent_id) VALUES(?,?,?,?,?)")
            .run(id, handoff.rootId, handoff.assignmentId, handoff.attempt, parent ?? null);
        }
      }
    });
  }

  park(id: string, activeMs?: number) {
    this.transaction(() => {
      if (!this.db.prepare("UPDATE execution_steps SET state='parked' WHERE id=? AND state='running'").run(id).changes) {
        throw new Error("Execution claim no longer held");
      }
      if (activeMs !== undefined) {
        this.db.prepare("UPDATE execution_handoffs SET active_ms=? WHERE step=?").run(Math.max(0, Math.ceil(activeMs)), id);
      }
    });
  }

  resume(id: string, expires: number) {
    if (!this.db.prepare("UPDATE execution_steps SET state='queued', expires=? WHERE id=? AND state='parked'").run(expires, id).changes) {
      throw new Error("No approval waiting for this step");
    }
  }

  claim(id: string, now: number): boolean {
    return this.db.prepare(`UPDATE execution_steps SET state='running', started=COALESCE(started,?),
      executor=CASE WHEN kind='agy' THEN 'second' ELSE 'main' END
      WHERE id=? AND state='queued' AND expires>? AND NOT EXISTS (
        SELECT 1 FROM execution_steps WHERE state IN ('running','uncertain','laptop')
      )`).run(now, id, now).changes === 1;
  }

  claimLaptop(id: string, now: number) {
    return this.db.prepare(`UPDATE execution_steps SET state='laptop', started=?, executor='laptop'
      WHERE id=? AND state='queued' AND started IS NULL AND expires>? AND NOT EXISTS (
        SELECT 1 FROM execution_steps WHERE state IN ('running','uncertain')
      )`).run(now, id, now).changes === 1;
  }

  finish(id: string, state: Exclude<ExecutionState, "laptop" | "running" | "queued" | "parked">, now: number, activeMs?: number) {
    this.transaction(() => {
      if (!this.db.prepare("UPDATE execution_steps SET state=?, ended=? WHERE id=? AND state IN ('running','laptop','queued','parked')")
        .run(state, now, id).changes) throw new Error("Execution claim no longer held");
      this.db.prepare(`UPDATE execution_handoffs SET active_ms=COALESCE(?, active_ms,
        (SELECT MAX(0, ended - started) FROM execution_steps WHERE id=step), 0) WHERE step=?`)
        .run(activeMs === undefined ? null : Math.max(0, Math.ceil(activeMs)), id);
    });
  }

  authorizeDesktopAction(id: string, operation: string, tool: string, now: number) {
    return this.db.prepare(`INSERT OR IGNORE INTO execution_desktop_actions(operation,step,tool,authorized_at)
      SELECT ?,id,?,? FROM execution_steps WHERE id=? AND kind='turn' AND state='laptop'`)
      .run(operation, tool, now, id).changes === 1;
  }

  recordDesktopResult(id: string, operation: string, ok: boolean) {
    return this.db.prepare(`UPDATE execution_desktop_actions SET result=?
      WHERE step=? AND operation=? AND result IS NULL AND EXISTS (
        SELECT 1 FROM execution_steps WHERE id=step AND state='laptop'
      )`).run(ok ? "completed" : "failed", id, operation).changes === 1;
  }

  recentDesktopActions(id: string): DesktopAction[] {
    return this.desktopHistory.all(id).map(row => ({
      operation: String(row.operation), tool: String(row.tool), authorizedAt: Number(row.authorized_at),
      result: row.result as DesktopAction["result"],
    }));
  }

  canCheckBranch(id: string) {
    return !!this.db.prepare(`SELECT 1 FROM execution_steps s WHERE s.id=? AND ${branchEligible}`).get(id);
  }

  private effectChecks(ids: string[]) {
    const results = new Map<string, EffectCheck[]>(ids.map(id => [id, []]));
    if (!ids.length) return results;
    const rows = this.db.prepare(`SELECT step, observation FROM execution_effect_checks
      WHERE step IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC`).all(JSON.stringify(ids));
    for (const row of rows) {
      const check = effectCheck.parse(JSON.parse(String(row.observation)));
      if ("evidence" in check && check.evidence.step !== row.step) throw new Error("Receipt belongs to another turn");
      results.get(String(row.step))!.push(check);
    }
    return results;
  }

  recordEffectCheck(id: string, check: EffectCheck) {
    return this.transaction(() => {
      if (!this.canCheckBranch(id)) return;
      if ("evidence" in check && (check.evidence.step !== id || !this.db.prepare(
        "SELECT 1 FROM execution_steps WHERE id=? AND started<=?"
      ).get(id, check.evidence.at))) return;
      const observation = JSON.stringify(effectCheck.parse(check));
      this.db.prepare("INSERT INTO execution_effect_checks VALUES(?,?)").run(id, observation);
      this.db.prepare(`DELETE FROM execution_effect_checks WHERE step=? AND rowid NOT IN (
        SELECT rowid FROM execution_effect_checks WHERE step=? ORDER BY rowid DESC LIMIT 5
      )`).run(id, id);
      return this.effectChecks([id]).get(id);
    });
  }

  private branchChecks(ids: string[]) {
    const checks = new Map<string, BranchCheck[]>(ids.map(id => [id, []]));
    if (!ids.length) return checks;
    const rows = this.db.prepare(`SELECT step, repository, branch, expected, observed, checked_at
      FROM execution_branch_checks WHERE step IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC`).all(JSON.stringify(ids));
    for (const row of rows) {
      checks.get(String(row.step))!.push({
        repository: String(row.repository), branch: String(row.branch), expected: String(row.expected),
        observed: row.observed === null ? null : String(row.observed), checkedAt: Number(row.checked_at),
      });
    }
    return checks;
  }

  recordBranchCheck(id: string, check: BranchCheck) {
    return this.transaction(() => {
      if (!this.canCheckBranch(id)) return;
      this.db.prepare("INSERT INTO execution_branch_checks VALUES(?,?,?,?,?,?)")
        .run(id, check.repository, check.branch, check.expected, check.observed, check.checkedAt);
      this.db.prepare(`DELETE FROM execution_branch_checks WHERE step=? AND rowid NOT IN (
        SELECT rowid FROM execution_branch_checks WHERE step=? ORDER BY rowid DESC LIMIT 5
      )`).run(id, id);
      return this.branchChecks([id]).get(id);
    });
  }

  uncertain(): string[] {
    return this.db.prepare("SELECT id FROM execution_steps WHERE state='uncertain'").all().map(row => String(row.id));
  }

  private hasAssignments() {
    return !!this.db.prepare("SELECT 1 FROM pragma_table_info('assignments') WHERE name='parent_id'").get();
  }

  links(id: string) {
    const row = this.db.prepare(`SELECT s.thread_id, r.run_id FROM execution_steps s
      LEFT JOIN execution_routines r ON r.step=s.id WHERE s.id=?`).get(id);
    return {
      ...(row?.thread_id ? { threadId: String(row.thread_id) } : {}),
      ...(row?.run_id ? { runId: String(row.run_id) } : {}),
    };
  }

  history(before = Number.MAX_SAFE_INTEGER, links = false): ExecutionHistory {
    const assignments = this.hasAssignments();
    const rows = this.db.prepare(`SELECT s.rowid AS cursor, s.id, s.thread_id, s.kind, s.state, s.executor, s.ready, s.started, s.ended,
        (${branchEligible}) AS check_branch,
        h.root_id, h.assignment_id, h.attempt, h.active_ms, ${assignments ? "COALESCE(h.parent_id, a.parent_id)" : "h.parent_id"} AS parent
      FROM execution_steps s LEFT JOIN execution_handoffs h ON h.step=s.id
      ${assignments ? "LEFT JOIN assignments a ON a.id=h.assignment_id AND a.root_id=h.root_id" : ""}
      WHERE s.rowid < ? ORDER BY s.rowid DESC LIMIT 51`).all(before);
    const page = rows.slice(0, 50);
    const eligible = page.filter(row => row.check_branch).map(row => String(row.id));
    const checks = this.branchChecks(eligible);
    const effects = this.effectChecks(eligible);
    const entries = page.map((row): ExecutionHistoryEntry => ({
      id: String(row.id), kind: row.kind as ExecutionKind, executor: (row.executor ?? "unknown") as Executor,
      state: row.state === "laptop" ? "running" : row.state as ExecutionHistoryEntry["state"], ready: Number(row.ready),
      ...(row.started != null ? { started: Number(row.started) } : {}),
      ...(row.ended != null ? { ended: Number(row.ended) } : {}),
      ...(links && row.thread_id ? { threadId: String(row.thread_id) } : {}),
      ...(row.check_branch ? { branchChecks: checks.get(String(row.id)), effectChecks: effects.get(String(row.id)) } : {}),
      ...(row.assignment_id ? { handoff: {
        root: String(row.root_id), assignment: String(row.assignment_id), attempt: Number(row.attempt),
        ...(row.parent ? { parent: String(row.parent) } : {}),
        ...(row.active_ms != null ? { activeMs: Number(row.active_ms) } : {}),
      } } : {}),
    }));
    for (const entry of entries) {
      if (entry.executor !== "laptop" || entry.kind !== "turn") continue;
      const actions = this.recentDesktopActions(entry.id);
      if (actions.length) entry.desktopActions = actions;
    }
    return { entries, ...(rows.length > 50 ? { before: Number(rows[49]!.cursor) } : {}) };
  }

  unresolvedSteps(): { id: string; kind: ExecutionKind; started: number; executor: Executor; teamReview?: true; recoverableTurn?: true }[] {
    return this.db.prepare(`SELECT id, kind, started, executor,
      EXISTS (SELECT 1 FROM execution_team_reviews WHERE step=id) AS review,
      EXISTS (SELECT 1 FROM execution_handoffs WHERE step=id AND assignment_id!=root_id) AS teammate FROM execution_steps
      WHERE state='uncertain' ORDER BY started, id`).all().map(row => ({
      id: String(row.id), kind: row.kind as ExecutionKind, started: Number(row.started), ...(row.review ? { recoverableTurn: true as const } : {}), ...(row.review && row.teammate ? { teamReview: true as const } : {}), executor: (row.executor ?? "unknown") as Executor,
    }));
  }

  reconcile(id: string, now: number, state: "completed" | "failed" | "cancelled" | "expired" = "failed", skip = false, note?: string) {
    return this.transaction(() => {
      if (note !== undefined && (skip || state !== "failed" || !note.trim() || !this.db.prepare(`UPDATE execution_team_reviews SET note=?
        WHERE step=? AND note IS NULL AND skip=0 AND EXISTS (SELECT 1 FROM execution_steps WHERE id=step AND state='uncertain')`).run(note, id).changes)) return false;
      if (skip && (state !== "failed" || !this.db.prepare(`UPDATE execution_team_reviews SET skip=1
        WHERE step=? AND skip=0 AND note IS NULL AND EXISTS (SELECT 1 FROM execution_handoffs WHERE step=execution_team_reviews.step AND assignment_id!=root_id)
        AND EXISTS (SELECT 1 FROM execution_steps WHERE id=step AND state='uncertain')`).run(id).changes)) return false;
      const receipt = this.db.prepare("UPDATE execution_steps SET state=?, ended=? WHERE id=? AND state='uncertain' RETURNING kind, started")
        .get(state, now, id);
      if (receipt?.kind === "agy" && receipt.started !== null) {
        // The AGY receipt protocol does not attest how long an interrupted job ran.
        this.db.prepare("UPDATE execution_handoffs SET active_ms=MAX(COALESCE(active_ms, 0), ?) WHERE step=?")
          .run(now - Number(receipt.started), id);
      }
      return !!receipt;
    });
  }

  state(id: string): ExecutionState | undefined {
    return this.db.prepare("SELECT state FROM execution_steps WHERE id=?").get(id)?.state as ExecutionState | undefined;
  }

  close() { this.db.close(); }
}
