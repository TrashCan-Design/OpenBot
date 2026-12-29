import { DatabaseSync } from "node:sqlite";
import { chmodSync, closeSync, openSync } from "node:fs";
import { DEFAULT_EXECUTION_POLICY, type ExecutionPolicy } from "../../shared/execution-policy.ts";
import { parseExecutionPolicy } from "./policy.ts";

export type ExecutionState = "laptop" | "parked" | "queued" | "running" | "completed" | "failed" | "expired" | "cancelled" | "uncertain";
export type ExecutionKind = "turn" | "helper" | "agy";

export class ExecutionStore {
  private readonly db: DatabaseSync;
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
        expires INTEGER NOT NULL, started INTEGER, ended INTEGER
      );
      CREATE TABLE IF NOT EXISTS execution_routines (
        step TEXT PRIMARY KEY, run_id TEXT NOT NULL, policy TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS execution_run_idx ON execution_routines(run_id);
      CREATE UNIQUE INDEX IF NOT EXISTS execution_single_step ON execution_steps((1)) WHERE state='running';
    `);
    db.prepare("INSERT OR IGNORE INTO execution_settings VALUES(1,1,?)").run(JSON.stringify(DEFAULT_EXECUTION_POLICY));
    this.settings();
  }

  recover(now: number): void {
    // A crash loses in-memory continuations. Never replay an accepted external effect on a restart.
    this.db.prepare("UPDATE execution_steps SET state='uncertain' WHERE state IN ('running','laptop')").run();
    this.db.prepare("UPDATE execution_steps SET state='cancelled', ended=? WHERE state IN ('queued','parked')").run(now);
    this.db.prepare("DELETE FROM execution_steps WHERE ended IS NOT NULL AND ended<? AND state!='uncertain'").run(now - 30 * 86400_000);
    this.db.exec("DELETE FROM execution_routines WHERE NOT EXISTS (SELECT 1 FROM execution_steps WHERE id=step)");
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

  queue(id: string, kind: ExecutionKind, ready: number, expires: number, run?: { id: string; policy: ExecutionPolicy }) {
    const insert = () => this.db.prepare("INSERT INTO execution_steps(id,kind,state,ready,expires) VALUES(?,?,'queued',?,?)").run(id, kind, ready, expires);
    if (!run) return void insert();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      insert();
      this.db.prepare("INSERT INTO execution_routines VALUES(?,?,?)").run(id, run.id, JSON.stringify(run.policy));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  park(id: string) {
    if (!this.db.prepare("UPDATE execution_steps SET state='parked' WHERE id=? AND state='running'").run(id).changes) {
      throw new Error("Execution claim no longer held");
    }
  }

  resume(id: string, expires: number) {
    if (!this.db.prepare("UPDATE execution_steps SET state='queued', expires=? WHERE id=? AND state='parked'").run(expires, id).changes) {
      throw new Error("No approval waiting for this step");
    }
  }

  claim(id: string, now: number): boolean {
    return this.db.prepare(`UPDATE execution_steps SET state='running', started=COALESCE(started,?)
      WHERE id=? AND state='queued' AND expires>? AND NOT EXISTS (
        SELECT 1 FROM execution_steps WHERE state IN ('running','uncertain','laptop')
      )`).run(now, id, now).changes === 1;
  }

  claimLaptop(id: string, now: number) {
    return this.db.prepare(`UPDATE execution_steps SET state='laptop', started=?
      WHERE id=? AND state='queued' AND started IS NULL AND expires>? AND NOT EXISTS (
        SELECT 1 FROM execution_steps WHERE state IN ('running','uncertain')
      )`).run(now, id, now).changes === 1;
  }

  finish(id: string, state: Exclude<ExecutionState, "laptop" | "running" | "queued" | "parked">, now: number) {
    if (!this.db.prepare("UPDATE execution_steps SET state=?, ended=? WHERE id=? AND state IN ('running','laptop','queued','parked')")
      .run(state, now, id).changes) throw new Error("Execution claim no longer held");
  }

  uncertain(): string[] {
    return this.db.prepare("SELECT id FROM execution_steps WHERE state='uncertain'").all().map(row => String(row.id));
  }

  reconcile(id: string, now: number, state: "completed" | "failed" | "cancelled" | "expired" = "failed") {
    return this.db.prepare("UPDATE execution_steps SET state=?, ended=? WHERE id=? AND state='uncertain'").run(state, now, id).changes === 1;
  }

  state(id: string): ExecutionState | undefined {
    return this.db.prepare("SELECT state FROM execution_steps WHERE id=?").get(id)?.state as ExecutionState | undefined;
  }

  close() { this.db.close(); }
}
