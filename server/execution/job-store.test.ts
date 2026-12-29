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
