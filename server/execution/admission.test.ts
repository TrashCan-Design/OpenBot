import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_EXECUTION_POLICY as defaults, parseRoutineExecution, type PrimaryState } from "../../shared/execution-policy.ts";
import { ExecutionAdmission } from "./admission.ts";
import { ExecutionStore } from "./job-store.ts";
import { PrimaryPresence, readPrimaryObservation } from "./placement.ts";
import { effectivePolicy, executionProfile, parseExecutionPolicy } from "./policy.ts";

afterEach(() => vi.useRealTimers());

it("leaves desktop, hosted and ordinary self-hosted servers alone", () => {
  const env = { OPENBOT_ALWAYS_ON: "1" };
  expect(executionProfile({}, "linux", false)).toBeNull();
  expect(executionProfile(env, "linux", true)).toBeNull();
  expect(executionProfile(env, "win32", false)).toBeNull();
  expect(executionProfile({ ...env, OPENBOT_CLOUD_ROLE: "team" }, "linux", false)).toBeNull();
  expect(executionProfile(env, "linux", false)).toBe("primary");
  expect(executionProfile({ OMB_MAX_CONCURRENT_TURNS: "1" }, "linux", false)).toBe("serial");
  expect(() => executionProfile({ ...env, OPENBOT_MAX_CONCURRENT_TURNS: "2" }, "linux", false)).toThrow();
});

it("requires an explicit server-only host with no primary device or worker", () => {
  const env = { OPENBOT_ALWAYS_ON: "1", OPENBOT_SERVER_ONLY: "1" };
  expect(executionProfile(env, "linux", false)).toBe("server");
  expect(executionProfile(env, "linux", true)).toBeNull();
  expect(executionProfile(env, "win32", false)).toBeNull();
  expect(() => executionProfile({ OPENBOT_SERVER_ONLY: "1" }, "linux", false)).toThrow();
  for (const conflict of [{ OPENBOT_PRIMARY_DEVICE_ID: "laptop" }, { OPENBOT_PRIMARY_WORKER_KEY: "worker" },
    { OPENBOT_MAX_CONCURRENT_TURNS: "2" }]) {
    expect(() => executionProfile({ ...env, ...conflict }, "linux", false)).toThrow();
  }
  const store = new ExecutionStore(":memory:");
  try {
    expect(new ExecutionAdmission(store).canLaunchAgy()).toBe(false);
    let state: PrimaryState = "unconfigured";
    const admission = new ExecutionAdmission(store, () => state, true);
    expect(admission.canLaunchAgy()).toBe(true);
    state = "unknown";
    expect(admission.canLaunchAgy()).toBe(false);
    state = "online";
    expect(admission.canLaunchAgy()).toBe(false);
  } finally { store.close(); }
});

it("requires a paused, idle, current server without parked approvals before rollback", async () => {
  const queue = new ExecutionAdmission(new ExecutionStore(":memory:"));
  try {
    expect(queue.readyForRollback(1)).toBe(false);
    const turn = await queue.acquire({ kind: "turn" });
    turn.park(100);
    expect(queue.update(1, { ...defaults, paused: true })).toBe(true);
    expect(queue.status()).toMatchObject({ active: false, queued: 0 });
    expect(queue.readyForRollback(2)).toBe(false);
    turn.finish("cancelled");
    expect(queue.readyForRollback(1)).toBe(false);
    expect(queue.readyForRollback(2)).toBe(true);
    expect(queue.update(2, { ...defaults, paused: true, agyEnabled: true })).toBe(true);
    expect(queue.readyForRollback(3)).toBe(false);
  } finally { queue.close(); }
});

it("limits per-routine overrides and requires an exact policy", () => {
  for (const invalid of [{ paused: false }, { queueMinutes: 0 }, { approvalMinutes: 0.1 }, { disconnectMinutes: 1 }, [], null]) {
    expect(parseRoutineExecution(invalid)).toBeNull();
  }
  for (const invalid of [{}, { ...defaults, next: 3 }, { ...defaults, paused: 1 }, { ...defaults, executionMinutes: 241 }]) {
    expect(parseExecutionPolicy(invalid)).toBeNull();
  }
  expect(effectivePolicy(defaults, { timeoutMinutes: 10, execution: { queueMinutes: 12 } }))
    .toEqual({ ...defaults, executionMinutes: 10, queueMinutes: 12 });
});

describe("strict primary laptop placement", () => {
  const base = { BackendState: "Running", Self: { Online: true, ID: "main" }, Peer: { one: { ID: "laptop", Online: false } } };
  it("requires one stable device ID on a healthy tailnet", () => {
    const read = (changes = {}, id = "laptop") => readPrimaryObservation(JSON.stringify({ ...base, ...changes }), id);
    expect(read()).toBe("offline");
    expect(read({ Peer: { one: { ID: "laptop", Online: true } } })).toBe("online");
    expect(read({ Health: ["offline"] })).toBe("unknown");
    expect(read({ Self: { Online: false } })).toBe("unknown");
    expect(read({ Peer: { ...base.Peer, two: base.Peer.one } })).toBe("unknown");
    expect(read({ Peer: { one: { ...base.Peer.one, Expired: true } } })).toBe("unknown");
    expect(read({}, "other")).toBe("unknown");
    expect(readPrimaryObservation("?", "laptop")).toBe("unknown");
  });
  it("restarts the disconnect interval on missing checks or a heartbeat", () => {
    const device = new PrimaryPresence();
    for (let i = 0; i <= 12; i++) {
      device.observe("offline", i * 10_000);
      expect(device.state(i * 10_000, 2)).toBe(i < 12 ? "unknown" : "offline");
    }
    expect(device.state(160_000, 2)).toBe("unknown");
    device.observe("offline", 160_000);
    expect(device.state(160_000, 2)).toBe("unknown");
    device.heartbeat(165_000);
    device.observe("offline", 170_000);
    expect(device.state(175_000, 2)).toBe("online");
    expect(device.state(200_000, 2)).toBe("unknown");
  });
});

it("blocks online and unknown placement, cancels queued work and checks policy at dispatch", async () => {
  let primary: PrimaryState = "online";
  const queue = new ExecutionAdmission(new ExecutionStore(":memory:"), () => primary);
  const abort = new AbortController();
  const a = queue.acquire({ kind: "turn", signal: abort.signal });
  const b = queue.acquire({ kind: "turn" });
  primary = "unknown";
  queue.wake();
  expect(queue.status()).toMatchObject({ active: false, queued: 2 });
  abort.abort();
  await expect(a).rejects.toThrow(/cancelled/);
  expect(queue.update(1, { ...defaults, paused: true })).toBe(true);
  expect(queue.update(1, defaults)).toBe(false);
  primary = "offline";
  queue.wake();
  expect(queue.status()).toMatchObject({ active: false, queued: 1 });
  expect(queue.update(2, defaults)).toBe(true);
  const permit = await b;
  expect(permit.current()).toBe(true);
  primary = "online";
  expect(permit.current()).toBe(false);
  permit.finish("cancelled");
  queue.close();
});

it.each(["online", "unknown"] as const)("never revives an old server claim after a transient %s observation", async state => {
  let primary: PrimaryState = "offline";
  const queue = new ExecutionAdmission(new ExecutionStore(":memory:"), () => primary);
  const first = await queue.acquire({ kind: "turn", threadId: "first" });
  const second = queue.acquire({ kind: "turn", threadId: "second" });
  expect(queue.computerAllowed("first")).toBe(true);
  primary = state;
  queue.wake();
  primary = "offline";
  queue.wake();
  expect(first.current()).toBe(false);
  expect(queue.computerAllowed("first")).toBe(false);
  expect(queue.status()).toMatchObject({ active: true, queued: 1 });
  first.finish("cancelled");
  const next = await second;
  expect(next.current()).toBe(true);
  next.finish("completed");
  queue.close();
});

it("keeps the queue deadline separate from service time and disables pending AGY work", async () => {
  vi.useFakeTimers();
  const queue = new ExecutionAdmission(new ExecutionStore(":memory:"));
  await expect(queue.acquire({ kind: "agy" })).rejects.toThrow(/disabled/);
  queue.update(1, { ...defaults, agyEnabled: true });
  const first = await queue.acquire({ kind: "turn" });
  const second = queue.acquire({ kind: "agy" });
  const third = queue.acquire({ kind: "turn", routine: { execution: { queueMinutes: 1 } } });
  const expired = expect(third).rejects.toThrow(/expired/);
  await vi.advanceTimersByTimeAsync(60_000);
  await expired;
  queue.update(2, defaults);
  await expect(second).rejects.toThrow(/disabled/);
  expect(first.current()).toBe(true);
  expect(queue.status().queued).toBe(0);
  first.finish("completed");
  queue.close();
});

it("keeps a person's assignment separate from a waiting routine on the destination thread", async () => {
  const store = new ExecutionStore(":memory:");
  const queue = new ExecutionAdmission(store);
  const handoff = {
    ...queue.handoffBudget(), rootId: "person", assignmentId: "person", attempt: 1, current: () => true,
  };
  const turn = await queue.acquire({
    kind: "turn", handoff, routine: { id: "other", timeoutMinutes: 5, createdAt: Date.now() - 2 * 86400_000 },
  });
  expect(turn.allowanceMs).toBe(defaults.executionMinutes * 60_000);
  turn.finish("completed", 31_000);
  expect(store.activeMs("person")).toBe(31_000);
  expect(store.dispatched("other")).toBe(false);
  expect(store.activeMs("routine-retry", "other")).toBe(0);
  queue.close();
});

it("preserves settings and quarantines an interrupted step across restarts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "execution-"));
  try {
    const db = join(dir, "runtime.db");
    const first = new ExecutionStore(db);
    first.save(1, { ...defaults, graceMinutes: 2 });
    first.queue("in-flight", "turn", 1, 50, { id: "dispatched", policy: defaults });
    first.queue("pending", "turn", 2, 50, { id: "waiting", policy: defaults });
    expect(first.claim("in-flight", 3)).toBe(true);
    first.close();
    const second = new ExecutionStore(db);
    const queue = new ExecutionAdmission(second);
    expect(queue.status()).toMatchObject({ revision: 2, policy: { graceMinutes: 2 }, uncertain: ["in-flight"] });
    expect(second.dispatched("waiting")).toBe(false);
    expect(second.dispatched("dispatched")).toBe(true);
    expect(second.state("pending")).toBe("cancelled");
    const next = queue.acquire({ kind: "turn" });
    expect(queue.status().active).toBe(false);
    expect(queue.reconcile("pending")).toBe(false);
    expect(queue.reconcile("in-flight")).toBe(true);
    (await next).finish("completed");
    queue.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("expires a recovered routine using its original ready time before accessing an engine", async () => {
  const store = new ExecutionStore(":memory:");
  const queue = new ExecutionAdmission(store);
  await expect(queue.acquire({ kind: "turn", routine: {
    id: "overdue", createdAt: Date.now() - 61_000, execution: { queueMinutes: 1 },
  } })).rejects.toThrow(/expired/);
  expect(store.dispatched("overdue")).toBe(false);
  expect(queue.status()).toMatchObject({ active: false, queued: 0 });
  queue.close();
});
