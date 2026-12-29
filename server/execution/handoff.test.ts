import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_EXECUTION_POLICY } from "../../shared/execution-policy.ts";
import { removeTempDir } from "../testing/cleanup.ts";
import { ExecutionAdmission } from "./admission.ts";
import { ApprovalDeadlines } from "./approval-deadline.ts";
import { ExecutionStore } from "./job-store.ts";
import type { HandoffClaim } from "./handoff.ts";

afterEach(() => vi.useRealTimers());

it("keeps active time across two server steps and a restart, excluding the approval wait", async () => {
  vi.useFakeTimers();
  const dir = mkdtempSync(join(tmpdir(), "handoff-clock-"));
  try {
    const db = join(dir, "runtime.db");
    const admission = new ExecutionAdmission(new ExecutionStore(db));
    const handoff: HandoffClaim = {
      ...admission.handoffBudget({ id: "routine", timeoutMinutes: 5, execution: { queueMinutes: 15 } }),
      rootId: "root", assignmentId: "root", attempt: 1, current: () => true,
    };
    const parent = await admission.acquire({ kind: "turn", handoff });
    const stop = vi.fn();
    const timer = new ApprovalDeadlines("parent", parent.policy, vi.fn(), stop, parent.allowanceMs);
    await vi.advanceTimersByTimeAsync(180_000);
    timer.open("approval");
    await vi.advanceTimersByTimeAsync(300_000);
    timer.resolve("approval");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(timer.close()).toBe(240_000);
    parent.finish("completed", timer.close());
    admission.close();
    const next = new ExecutionAdmission(new ExecutionStore(db));
    expect(next.handoffDispatched("root", 1)).toBe(true);
    expect(next.handoffDispatched("root", 2)).toBe(false);
    next.update(1, { ...DEFAULT_EXECUTION_POLICY, executionMinutes: 120 });
    const child = await next.acquire({ kind: "turn", handoff: { ...handoff, assignmentId: "child", readyAt: Date.now() } });
    expect(child.policy).toMatchObject({ executionMinutes: 5, queueMinutes: 15 });
    expect(child.allowanceMs).toBe(60_000);
    const deadline = new ApprovalDeadlines("child", child.policy, vi.fn(), stop, child.allowanceMs);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(stop).toHaveBeenCalledWith("limit");
    child.finish("cancelled", deadline.close());
    await expect(next.acquire({ kind: "turn", handoff: { ...handoff, attempt: 2, readyAt: Date.now() } })).rejects.toThrow(/shared execution time/);
    expect(next.handoffDispatched("root", 2)).toBe(false);
    expect(next.status()).toMatchObject({ active: false, queued: 0 });
    next.close();
  } finally {
    vi.useRealTimers();
    await removeTempDir(dir);
  }
});

it("denies a queued step if its authority changes before the server permit becomes available", async () => {
  const admission = new ExecutionAdmission(new ExecutionStore(":memory:"));
  const busy = await admission.acquire({ kind: "turn" });
  let authorized = true;
  const handoff = {
    ...admission.handoffBudget(), rootId: "root", assignmentId: "child", attempt: 1, current: () => authorized,
  };
  const child = admission.acquire({ kind: "turn", handoff });
  authorized = false;
  busy.finish("completed");
  await expect(child).rejects.toThrow(/assignment changed/);
  expect(admission.handoffDispatched("child", 1)).toBe(false);
  expect(admission.status()).toMatchObject({ queued: 0, active: false });
  admission.close();
});

it("charges a routine retry for its previous root and teammates once without charging the next occurrence", async () => {
  const dir = mkdtempSync(join(tmpdir(), "handoff-retry-"));
  const db = join(dir, "runtime.db");
  let admission = new ExecutionAdmission(new ExecutionStore(db));
  const handoff = (runId: string, rootId: string, assignmentId = rootId): HandoffClaim => ({
    ...admission.handoffBudget({ id: runId, timeoutMinutes: 5 }),
    rootId, assignmentId, attempt: 1, current: () => true,
  });
  try {
    const first = await admission.acquire({ kind: "turn", handoff: handoff("run", "first") });
    first.finish("completed", 40_000);
    const teammate = await admission.acquire({ kind: "turn", handoff: handoff("run", "first", "teammate") });
    expect(teammate.allowanceMs).toBe(260_000);
    teammate.finish("failed", 90_000);
    admission.close();
    admission = new ExecutionAdmission(new ExecutionStore(db));
    const retry = await admission.acquire({ kind: "turn", handoff: handoff("run", "retry") });
    expect(retry.allowanceMs).toBe(170_000);
    retry.finish("completed", 170_000);
    await expect(admission.acquire({ kind: "turn", handoff: handoff("run", "retry", "late") }))
      .rejects.toThrow(/shared execution time/);
    const next = await admission.acquire({ kind: "turn", handoff: handoff("next", "new") });
    expect(next.allowanceMs).toBe(300_000);
    next.finish("completed");
  } finally {
    admission.close();
    await removeTempDir(dir);
  }
});

it("issues only the remaining time to a laptop after the server handed off a step", async () => {
  vi.useFakeTimers();
  let online = false;
  const admission = new ExecutionAdmission(new ExecutionStore(":memory:"), () => online ? "online" : "offline");
  const budget = admission.handoffBudget({ timeoutMinutes: 5 });
  const handoff = { ...budget, rootId: "root", assignmentId: "root", attempt: 1, current: () => true };
  const parent = await admission.acquire({ kind: "turn", handoff });
  parent.finish("completed", 295_000);
  online = true;
  const model = { instanceId: "local", model: "default", driverKind: "openai-compat" };
  const child = admission.acquire({ kind: "turn", handoff: { ...handoff, assignmentId: "child" },
    laptop: { ...model, kind: "chat", text: "Check the report" } });
  const offer = admission.offerLaptop([model])!;
  const laptop = admission.claimLaptop(offer.id, [model], { result: Promise.resolve({ status: "completed", text: "Checked" }), cancel: vi.fn() });
  expect(laptop?.deadline).toBe(Date.now() + 5_000);
  const claim = await child;
  expect(claim.allowanceMs).toBe(5_000);
  claim.finish("completed");
  admission.close();
});
