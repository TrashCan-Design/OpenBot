import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_EXECUTION_POLICY } from "../../shared/execution-policy.ts";
import { createCoordinator, type HandoffView, type HostTurnResult } from "../coordinator.ts";
import { removeTempDir } from "../testing/cleanup.ts";
import { ExecutionAdmission } from "./admission.ts";
import { ExecutionStore } from "./job-store.ts";

const owner = { botId: "a", threadId: "owner" };
const teammate = { botId: "b", threadId: "work" };
const request = { requestId: "message", revision: "a".repeat(64), runId: "routine" };
const done = { ok: true, text: "Requested an answer" };
const nextTurn = () => new Promise<void>(resolve => setImmediate(resolve));
const cleanups: Array<() => void> = [];
const homes: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const close of cleanups.splice(0)) close();
  for (const dir of homes.splice(0)) await removeTempDir(dir);
});

function temporaryHome() {
  const dir = mkdtempSync(join(tmpdir(), "agy-handoff-"));
  homes.push(dir);
  return dir;
}

function fixture(dataDir = temporaryHome(), enabled = true) {
  const db = new ExecutionStore(join(dataDir, "runtime.db"));
  const admission = new ExecutionAdmission(db, () => "offline");
  if (admission.status().revision === 1) admission.update(1, {
    ...DEFAULT_EXECUTION_POLICY, executionMinutes: 5, queueMinutes: 1, agyEnabled: enabled,
  });
  const reports: HandoffView[] = [];
  const calls: Array<{ node: HandoffView; text: string; signal: AbortSignal; finish(result: HostTurnResult): void }> = [];
  let problem: string | undefined;
  let deferReport = false;
  const logs: string[] = [];
  let now = Date.now();
  const coordinator = createCoordinator({
    dataDir, now: () => now, log: line => logs.push(line),
    serialHandoffs: {
      budget: () => admission.handoffBudget({ id: "routine" }),
      dispatched: (id, attempt) => admission.handoffDispatched(id, attempt),
    },
    host: {
      busy: () => false,
      validate: () => problem,
      levelOf: () => ({ level: "ask" }),
      names: node => ({ assignee: node.botId, requester: "Owner" }),
      chiefOf: () => false,
      run: (node, _resumed, signal, composed) => new Promise(resolve => {
        calls.push({ node, text: composed.text, signal, finish: resolve });
      }),
      report: child => {
        if (deferReport) throw new Error("Routine manager still starting");
        reports.push(child);
      },
      park: () => {}, changed: () => {},
      shareAnswer: () => true,
    },
  });
  const start = () => coordinator.beginTurn({
    id: "parent", address: owner, brief: "Review", level: "ask",
    opener: { requester: { kind: "routine_run", runId: "routine" }, origin: { kind: "routine", source: "routine" } },
  });
  const claim = (node: HandoffView) => admission.acquire({
    kind: node.agy ? "agy" : "turn", handoff: coordinator.handoff(node.id, node.threadId)!,
  });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    coordinator.close();
    admission.close();
  };
  cleanups.push(close);
  return { coordinator, dataDir, start, calls, reports, claim, close, logs,
    defer: () => { deferReport = true; },
    revoke: () => { problem = "Access revoked"; }, expire: () => { now += 61_000; } };
}

it("releases A and B before AGY and resumes only A with B's answer and the remaining budget across restart", async () => {
  const before = fixture();
  const parent = await before.claim(before.start());
  const { node } = before.coordinator.enqueue(owner, "parent", undefined, teammate, "Check references");
  expect(before.coordinator.delegateAgy("parent", owner.threadId, request)).toBe(false);
  parent.finish("completed", 60_000);
  before.coordinator.endTurn("parent", done);
  before.coordinator.tick();
  const work = before.calls[0]!;
  expect(work.node).toMatchObject({ id: node.id, executions: 1 });
  const child = await before.claim(work.node);
  expect(child.allowanceMs).toBe(240_000);
  expect(before.coordinator.delegateAgy(node.id, teammate.threadId, request)).toBe(true);
  expect(before.coordinator.delegateAgy(node.id, teammate.threadId, request)).toBe(false);
  expect(before.coordinator.node(node.id)?.agy).toEqual(request);
  expect(() => before.coordinator.enqueue(teammate, "child", node.id, { botId: "c", threadId: "other" }, "Review")).toThrow(/already delegated/);
  before.coordinator.tick();
  expect(before.calls).toHaveLength(1);
  child.finish("completed", 120_000);
  work.finish(done);
  await nextTurn();
  expect(before.coordinator.node(node.id)).toMatchObject({ status: "queued", agy: request });
  expect(before.coordinator.awaitingTeammateThreads()).toEqual(new Set(["owner", "work"]));
  before.close();

  const after = fixture(before.dataDir);
  after.coordinator.tick();
  const delegated = after.calls[0]!;
  expect(delegated.node).toMatchObject({ id: node.id, executions: 2, agy: request });
  const agy = await after.claim(delegated.node);
  expect(agy.allowanceMs).toBe(120_000);
  after.coordinator.tick();
  expect(after.calls).toHaveLength(1);
  agy.finish("completed", 30_000);
  delegated.finish({ ok: true, text: "References checked.\nNEEDS INPUT: literal quoted text" });
  await nextTurn();
  expect(after.reports).toEqual([expect.objectContaining({ id: node.id, status: "completed" })]);
  after.coordinator.tick();
  const resumed = after.calls[1]!;
  expect(resumed.node).toMatchObject({ id: "parent", executions: 2 });
  expect(resumed.node.agy).toBeUndefined();
  expect(resumed.text).toContain("References checked.");
  const final = await after.claim(resumed.node);
  expect(final.allowanceMs).toBe(90_000);
  final.finish("completed", 10_000);
  resumed.finish({ ok: true, text: "Reviewed." });
  await nextTurn();
  after.coordinator.tick();
  expect(after.coordinator.active()).toEqual([]);
  expect(after.calls).toHaveLength(2);
  expect(after.reports).toHaveLength(1);
});

it("requires an active dispatched assignment, matching run and thread, access and enabled policy", async () => {
  const { coordinator, claim, start, revoke } = fixture();
  const node = start();
  expect(coordinator.delegateAgy(node.id, owner.threadId, request)).toBe(false);
  const permit = await claim(node);
  expect(coordinator.delegateAgy(node.id, teammate.threadId, request)).toBe(false);
  expect(coordinator.delegateAgy(node.id, owner.threadId, { ...request, runId: "other" })).toBe(false);
  expect(coordinator.delegateAgy(node.id, owner.threadId, { ...request, revision: "" })).toBe(false);
  revoke();
  expect(coordinator.delegateAgy(node.id, owner.threadId, request)).toBe(false);
  permit.finish("cancelled");
  const disabled = fixture(undefined, false);
  const other = await disabled.claim(disabled.start());
  expect(disabled.coordinator.delegateAgy(node.id, owner.threadId, request)).toBe(false);
  other.finish("completed");
});

it("keeps another owner's identical teammate brief separate from a grant covering the first request", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  const { coordinator, claim, start, calls } = fixture();
  const first = start();
  const brief = "Please review the complete document for this requester";
  const { node } = coordinator.enqueue(owner, first.id, undefined, teammate, brief);
  coordinator.endTurn(first.id, done);
  coordinator.tick();
  const permit = await claim(calls[0]!.node);
  const other = { botId: "c", threadId: "someone-else" };
  coordinator.beginTurn({ id: "second", address: other, brief: "Review", level: "ask" });
  const { node: joined } = coordinator.enqueue(other, "second", undefined, { ...teammate, threadId: "work-2" }, brief);
  coordinator.endTurn("second", done);
  coordinator.tick();
  expect(calls).toHaveLength(1);
  expect(coordinator.delegateAgy(node.id, teammate.threadId, request)).toBe(true);
  permit.finish("completed");
  calls[0]!.finish(done);
  await nextTurn();
  coordinator.tick();
  expect(calls[1]!.node.agy).toEqual(request);
  (await claim(calls[1]!.node)).finish("completed");
  calls[1]!.finish({ ok: true, text: "First owner's result" });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(calls[2]!.node.id).toBe(joined.id);
  expect(calls[2]!.node.agy).toBeUndefined();
  expect(calls[2]!.text).not.toContain("First owner's result");
});

it.each([
  { ok: false, text: "Failed" },
  { ok: true, text: "", cards: { question: "Sign in", ids: ["card"] } },
  { ok: true, text: "", cap: { note: "Paused" } },
])("never activates a delegation when its requesting model stops early ($text)", async result => {
  const { coordinator, start, claim } = fixture();
  const parent = await claim(start());
  expect(coordinator.delegateAgy("parent", owner.threadId, request)).toBe(true);
  parent.finish("completed");
  coordinator.endTurn("parent", result);
  expect(coordinator.node("parent")?.agy).toBeUndefined();
});

async function delegatedRoot() {
  const f = fixture();
  const parent = await f.claim(f.start());
  expect(f.coordinator.delegateAgy("parent", owner.threadId, request)).toBe(true);
  parent.finish("completed", 30_000);
  f.coordinator.endTurn("parent", done);
  f.coordinator.tick();
  return f;
}

it("restores an undispatched AGY handoff once and ignores late completion of its initiating model", async () => {
  const before = await delegatedRoot();
  before.close();
  const after = fixture(before.dataDir);
  expect(after.coordinator.pendingAgy(owner.threadId)).toBe(true);
  expect(after.coordinator.pendingAgy(teammate.threadId)).toBe(false);
  after.coordinator.tick();
  const delegated = after.calls[0]!;
  expect(delegated.node).toMatchObject({ id: "parent", executions: 3, agy: request });
  const permit = await after.claim(delegated.node);
  after.coordinator.endTurn("parent", done);
  expect(permit.current()).toBe(true);
  permit.finish("completed");
  delegated.finish({ ok: true, text: "Final answer." });
  await nextTurn();
  expect(after.coordinator.node("parent")).toMatchObject({ status: "completed", result: "Final answer." });
  expect(after.reports).toHaveLength(1);
  expect(after.coordinator.pendingAgy(owner.threadId)).toBe(false);
  after.close();
  const replay = fixture(before.dataDir);
  replay.coordinator.tick();
  expect(replay.reports).toEqual([]);
  expect(replay.calls).toEqual([]);
});

it("restores a terminal AGY answer awaiting a routine report without repeating AGY", async () => {
  const f = await delegatedRoot();
  f.defer();
  const delegated = f.calls[0]!;
  (await f.claim(delegated.node)).finish("completed", 10_000);
  delegated.finish({ ok: true, text: "Checked" });
  await nextTurn();
  expect(f.logs.join(" ")).toContain("Routine manager still starting");
  expect(f.coordinator.pendingAgy(owner.threadId)).toBe(true);
  f.close();
  const next = fixture(f.dataDir);
  expect(next.coordinator.pendingAgy(owner.threadId)).toBe(true);
  next.coordinator.tick();
  next.coordinator.tick();
  expect(next.reports).toEqual([expect.objectContaining({ id: "parent", status: "completed", result: "Checked" })]);
  expect(next.calls).toEqual([]);
  expect(next.coordinator.pendingAgy(owner.threadId)).toBe(false);
});

it("does not replay a dispatched AGY step even if the server exits just after its receipt", async () => {
  const before = await delegatedRoot();
  (await before.claim(before.calls[0]!.node)).finish("completed");
  before.close();
  const after = fixture(before.dataDir);
  after.coordinator.tick();
  expect(after.coordinator.node("parent")).toMatchObject({ status: "failed", outcome: "interrupted" });
  expect(after.calls).toEqual([]);
});

it("stops a running delegation and rejects a late success", async () => {
  const f = await delegatedRoot();
  const delegated = f.calls[0]!;
  const permit = await f.claim(delegated.node);
  f.coordinator.stopAwaitingDirect(owner.threadId);
  expect(permit.current()).toBe(false);
  expect(delegated.signal.aborted).toBe(true);
  permit.finish("cancelled");
  delegated.finish({ ok: true, text: "Late answer" });
  await nextTurn();
  f.coordinator.tick();
  expect(f.coordinator.node("parent")).toMatchObject({ status: "cancelled", outcome: "stopped" });
  expect(f.reports).toHaveLength(1);
  expect(f.calls).toHaveLength(1);
});

it("expires an AGY queue wait across restart using its original ready time", async () => {
  const before = await delegatedRoot();
  before.close();
  const after = fixture(before.dataDir);
  after.expire();
  after.coordinator.tick();
  expect(after.coordinator.node("parent")).toMatchObject({ status: "failed", outcome: "expired" });
  expect(after.calls).toHaveLength(0);
});
