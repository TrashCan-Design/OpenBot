import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { DEFAULT_EXECUTION_POLICY } from "../../shared/execution-policy.ts";
import { removeTempDir } from "../testing/cleanup.ts";
import { ExecutionStore, type ExecutionKind } from "./job-store.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await removeTempDir(dir);
});

function database() {
  const dir = mkdtempSync(join(tmpdir(), "step-recovery-"));
  dirs.push(dir);
  return join(dir, "runtime.db");
}

it.each([
  ["turn", "main"], ["helper", "main"], ["agy", "second"], ["turn", "laptop"],
] as const)("keeps only claim metadata for an interrupted %s on %s", (kind: ExecutionKind, executor) => {
  const path = database();
  const first = new ExecutionStore(path);
  const policy = { ...DEFAULT_EXECUTION_POLICY, agyEnabled: true };
  first.queue("step", kind, 100, 1_000, { id: "private-run", policy }, {
    rootId: "private-root", assignmentId: "private-assignment", attempt: 3, readyAt: 100, current: () => true, policy,
  });
  first.queue("queued", "turn", 100, 1_000);
  expect(executor === "laptop" ? first.claimLaptop("step", 200) : first.claim("step", 200)).toBe(true);
  expect(first.unresolvedSteps()).toEqual([]);
  first.close();

  const next = new ExecutionStore(path);
  next.recover(500);
  expect(next.unresolvedSteps()).toEqual([{ id: "step", kind, executor, started: 200 }]);
  expect(next.state("queued")).toBe("cancelled");
  next.close();

  const final = new ExecutionStore(path);
  final.recover(1_500);
  expect(final.unresolvedSteps()).toEqual([{ id: "step", kind, executor, started: 200 }]);
  expect(final.reconcile("step", 1_600)).toBe(true);
  expect(final.unresolvedSteps()).toEqual([]);
  final.close();
});

it("releases an interrupted read-only laptop preview after restart", () => {
  const path = database();
  const first = new ExecutionStore(path);
  first.queue("preview", "helper", 100, 1_000, undefined, undefined, undefined, true);
  first.queue("next", "turn", 100, 1_000);
  expect(first.claimLaptop("preview", 200)).toBe(true);
  first.close();

  const next = new ExecutionStore(path);
  next.recover(300);
  expect(next.state("preview")).toBe("failed");
  expect(next.uncertain()).toEqual([]);
  expect(next.claim("next", 400)).toBe(false);
  next.queue("later", "turn", 400, 1_000);
  expect(next.claim("later", 500)).toBe(true);
  next.finish("later", "completed", 600);
  next.close();
});

it("preserves bounded VPS receipts across restarts without changing an action's reported outcome", () => {
  const path = database();
  const store = new ExecutionStore(path);
  store.queue("turn", "turn", 100, 1_000);
  expect(store.authorizeDesktopAction("turn", "early", "click", 150)).toBe(false);
  expect(store.claimLaptop("turn", 200)).toBe(true);
  for (let index = 0; index < 6; index++) {
    const op = String(index);
    expect(store.authorizeDesktopAction("turn", op, "click", 201)).toBe(true);
    expect(store.recordDesktopResult("wrong", op, true)).toBe(false);
    expect(store.recordDesktopResult("turn", op, index !== 5)).toBe(true);
    expect(store.recordDesktopResult("turn", op, true)).toBe(false);
    expect(store.authorizeDesktopAction("turn", op, "scroll", 202)).toBe(false);
  }
  expect(store.authorizeDesktopAction("turn", "last", "scroll", 203)).toBe(true);
  store.close();
  const next = new ExecutionStore(path);
  next.recover(500);
  expect(next.recordDesktopResult("turn", "last", true)).toBe(false);
  expect(next.recentDesktopActions("turn")).toEqual([
    { operation: "last", tool: "scroll", authorizedAt: 203, result: "unverified" },
    { operation: "5", tool: "click", authorizedAt: 201, result: "failed" },
    ...["4", "3", "2"].map(operation => ({ operation, tool: "click", authorizedAt: 201, result: "completed" })),
  ]);
  const receipts = next.recentDesktopActions("turn");
  expect(next.history().entries[0]).toMatchObject({ state: "uncertain", desktopActions: receipts });
  expect(next.reconcile("turn", 1_600)).toBe(true);
  expect(next.history().entries[0]).toMatchObject({ state: "failed", desktopActions: receipts });
  next.recover(32 * 86400_000);
  expect(next.recentDesktopActions("turn")).toEqual([]);
  next.close();
});

it("keeps first launch time over a parked approval and records uncertainty without a restart", () => {
  const store = new ExecutionStore(":memory:");
  store.queue("turn", "turn", 100, 1_000);
  expect(store.claim("turn", 200)).toBe(true);
  store.park("turn");
  store.resume("turn", 2_000);
  expect(store.claim("turn", 1_200)).toBe(true);
  store.finish("turn", "uncertain", 1_500);
  expect(store.unresolvedSteps()).toEqual([{ id: "turn", kind: "turn", started: 200, executor: "main" }]);
  store.close();
});

it.each(["interrupted", "uncertain"])("charges a recovered AGY answer from dispatch to its single verified reconciliation after %s", end => {
  const path = database();
  const store = new ExecutionStore(path);
  const policy = { ...DEFAULT_EXECUTION_POLICY, agyEnabled: true };
  store.queue("job", "agy", 100, 1_000, { id: "run", policy }, {
    rootId: "root", assignmentId: "child", attempt: 2, readyAt: 100, policy, runId: "run", current: () => true,
  });
  expect(store.claim("job", 400)).toBe(true);
  if (end === "uncertain") store.finish("job", "uncertain", 900);
  store.close();
  const next = new ExecutionStore(path);
  next.recover(5_000);
  expect(next.reconcile("job", 8_000, "completed")).toBe(true);
  expect(next.activeMs("root")).toBe(7_600);
  expect(next.reconcile("job", 10_000, "completed")).toBe(false);
  expect(next.activeMs("retry", "run")).toBe(7_600);
  next.close();
});

it.each(["cancelled", "expired", "parked restart", "queued restart", "completed"] as const)(
  "retains the active time spent before parking when the step ends with %s", outcome => {
    const path = database();
    let store = new ExecutionStore(path);
    const policy = DEFAULT_EXECUTION_POLICY;
    store.queue("step", "turn", 100, 1_000, { id: "run", policy }, {
      rootId: "root", assignmentId: "child", attempt: 1, runId: "run", readyAt: 100, current: () => true, policy,
    });
    expect(store.claim("step", 200)).toBe(true);
    store.park("step", 99.8);
    expect(() => store.park("step", 999)).toThrow(/claim no longer held/);
    expect(store.activeMs("root")).toBe(100);
    if (outcome !== "parked restart" && outcome !== "cancelled") store.resume("step", 60_000);
    if (outcome === "completed") {
      expect(store.claim("step", 59_000)).toBe(true);
      store.finish("step", "completed", 60_000, 1_100);
    } else if (outcome === "expired" || outcome === "cancelled") {
      store.finish("step", outcome, 60_000);
    }
    store.close();
    store = new ExecutionStore(path);
    store.recover(120_000);
    expect(store.state("step")).toBe(outcome.endsWith("restart") ? "cancelled" : outcome);
    expect(store.activeMs("retry", "run")).toBe(outcome === "completed" ? 1_100 : 100);
    store.close();
  },
);

it("upgrades older claims and never guesses which computer ran a previously ambiguous turn", () => {
  const path = database();
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE execution_steps (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL, ready INTEGER NOT NULL,
      expires INTEGER NOT NULL, started INTEGER, ended INTEGER
    );
    INSERT INTO execution_steps VALUES
      ('other', 'turn', 'laptop', 2, 100, 6, NULL),
      ('older', 'turn', 'uncertain', 1, 100, 5, NULL),
      ('never-started', 'turn', 'queued', 1, 100, NULL, NULL);
  `);
  db.close();
  const store = new ExecutionStore(path);
  store.recover(20);
  expect(store.unresolvedSteps()).toEqual([
    { id: "older", kind: "turn", started: 5, executor: "unknown" },
    { id: "other", kind: "turn", started: 6, executor: "laptop" },
  ]);
  store.close();
});

it("only reclaims a never-started AGY wait for a later attempt on the same dependency and deadline", () => {
  const store = new ExecutionStore(":memory:");
  const policy = { ...DEFAULT_EXECUTION_POLICY, agyEnabled: true };
  const run = { id: "run", policy };
  const handoff = {
    rootId: "root", assignmentId: "child", attempt: 1, readyAt: 100, current: () => true, policy, runId: run.id,
  };
  store.queue("step", "agy", 100, 1_000, run, handoff);
  const retry = { ...handoff, attempt: 2 };
  expect(() => store.queue("step", "agy", 100, 1_000, run, retry)).toThrow();
  store.recover(200);
  expect(store.state("step")).toBe("cancelled");
  expect(() => store.queue("step", "agy", 100, 1_000, run, handoff)).toThrow();
  expect(() => store.queue("step", "agy", 100, 1_000, run, { ...retry, assignmentId: "other" })).toThrow();
  expect(() => store.queue("step", "agy", 100, 1_000, run, { ...retry, rootId: "other" })).toThrow();
  expect(() => store.queue("step", "agy", 100, 1_000, { ...run, id: "other" }, retry)).toThrow();
  expect(() => store.queue("step", "agy", 100, 1_000, undefined, retry)).toThrow();
  expect(() => store.queue("step", "agy", 100, 1_100, run, retry)).toThrow();
  expect(() => store.queue("step", "turn", 100, 1_000, run, retry)).toThrow();
  expect(() => store.queue("step", "agy", 100, 1_000, run)).toThrow();
  store.queue("step", "agy", 100, 1_000, run, retry);
  expect(store.claim("step", 300)).toBe(true);
  expect(store.handoffDispatched("child", 1)).toBe(false);
  expect(store.handoffDispatched("child", 2)).toBe(true);
  expect(store.dispatched(run.id)).toBe(true);
  store.finish("step", "cancelled", 400);
  expect(() => store.queue("step", "agy", 100, 1_000, run, { ...handoff, attempt: 3 })).toThrow();
  expect(store.activeMs("root")).toBe(100);
  store.close();
});

it("pages through retained steps and preserves handoff ancestry after the assignment is removed", () => {
  const path = database();
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE assignments(id TEXT PRIMARY KEY, root_id TEXT, parent_id TEXT, json TEXT); INSERT INTO assignments VALUES('child','root','parent','private prompt')");
  const store = new ExecutionStore(path);
  const policy = { ...DEFAULT_EXECUTION_POLICY };
  store.queue("step", "turn", 100, 1000, { id: "private-run", policy }, {
    rootId: "root", assignmentId: "child", attempt: 2, readyAt: 100, current: () => true, policy,
  }, "private-thread");
  expect(store.claimLaptop("step", 123)).toBe(true);
  store.finish("step", "completed", 200, 62);
  db.exec("DELETE FROM assignments");
  db.close();
  for (let i = 0; i < 50; i++) store.queue(String(i), "helper", 200, 1000);
  const page = store.history();
  expect(page.entries).toHaveLength(50);
  expect(page.before).toBeDefined();
  store.queue("new", "helper", 300, 1000);
  expect(store.history(page.before)).toEqual({ entries: [{
    id: "step", kind: "turn", ready: 100, started: 123, ended: 200, state: "completed", executor: "laptop", branchChecks: [], effectChecks: [],
    handoff: { root: "root", parent: "parent", assignment: "child", attempt: 2, activeMs: 62 },
  }] });
  expect(store.links("step")).toEqual({ runId: "private-run", threadId: "private-thread" });
  store.close();
});

it("retains public branch observations with the original step across restart and expiry", () => {
  const path = database();
  const store = new ExecutionStore(path);
  const check = { repository: "test/example", branch: "main", expected: "a".repeat(40), observed: null, checkedAt: 300 };
  store.queue("turn", "turn", 100, 1_000);
  expect(store.claim("turn", 150)).toBe(true);
  expect(store.recordBranchCheck("turn", check)).toBeUndefined();
  store.finish("turn", "completed", 200);
  for (let i = 0; i < 6; i++) store.recordBranchCheck("turn", { ...check, checkedAt: 300 + i });
  store.close();
  const reloaded = new ExecutionStore(path);
  reloaded.recover(1_000);
  expect(reloaded.history().entries[0]!.branchChecks?.map(item => item.checkedAt)).toEqual([305, 304, 303, 302, 301]);
  reloaded.recover(32 * 86400_000);
  const db = new DatabaseSync(path);
  expect(db.prepare("SELECT * FROM execution_branch_checks").all()).toEqual([]);
  db.close();
  reloaded.close();
});
