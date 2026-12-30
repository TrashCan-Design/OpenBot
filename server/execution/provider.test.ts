import { afterEach, expect, it, vi } from "vitest";
import { UnverifiedStopError, type ProviderInstance, type RuntimeEvent, type RuntimeEventListener, type SendTurnInput } from "../contracts.ts";
import { DEFAULT_EXECUTION_POLICY as defaults } from "../../shared/execution-policy.ts";
import { ExecutionAdmission } from "./admission.ts";
import { ExecutionStore } from "./job-store.ts";
import { withExecution } from "./provider.ts";
import { prepareTurn } from "./preparation.ts";
import { permissionTimeout } from "./approval-deadline.ts";

function setup(queue = new ExecutionAdmission(new ExecutionStore(":memory:")), driverKind = "test") {
  const listeners = new Set<RuntimeEventListener>();
  const notify = vi.fn();
  const sendTurn = vi.fn(async ({ threadId }: SendTurnInput) => ({ turnId: threadId + "-turn" }));
  const stop = vi.fn(async () => {});
  const hasSession = vi.fn(() => true);
  const respond = vi.fn(async () => "sent");
  const generate = vi.fn(async () => "text");
  const instance = withExecution({
    driverKind, generateText: generate, dispose: async () => {},
    models: { default: "fixture", options: [{ id: "fixture", label: "Fixture" }] },
    adapter: {
      sendTurn, interruptTurn: stop, respondToRequest: respond, hasSession,
      onEvent(listener: RuntimeEventListener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  } as unknown as ProviderInstance, queue, { routine: () => undefined, notify });
  const fire = (threadId: string, type: string, fields = {}) => {
    const event = { eventId: "example", provider: "test", createdAt: new Date().toISOString(), type, threadId, turnId: threadId + "-turn", ok: true, requestId: "r", requestType: "permission", ...fields } as RuntimeEvent;
    for (const listener of listeners) listener(event);
  };
  const start = (threadId: string, botId?: string) => instance.adapter.sendTurn({ threadId, botId } as SendTurnInput);
  return { queue, sendTurn, instance, start, fire, stop, respond, generate, notify, hasSession };
}
afterEach(() => { vi.useRealTimers(); });

it("serializes two drivers until exact completion and lets a queued thread cancel", async () => {
  const a = setup();
  const b = setup(a.queue);
  const events: string[] = [];
  b.instance.adapter.onEvent(event => { events.push(event.type); });
  await a.start("one");
  const second = b.start("two");
  const third = a.start("three");
  const fourth = b.start("four");
  await a.instance.adapter.interruptTurn("three");
  await expect(third).rejects.toThrow(/cancelled/);
  await expect(b.instance.generateText!("helper")).rejects.toThrow(/deferred/);
  expect(b.generate).not.toHaveBeenCalled();
  a.fire("one", "turn.completed", { turnId: "stale" });
  await Promise.resolve();
  expect(b.sendTurn).not.toHaveBeenCalled();
  a.fire("one", "turn.completed");
  expect(await second).toMatchObject({ turnId: "two-turn" });
  expect(events).toEqual(["turn.wait_started", "turn.wait_started", "turn.wait_ended"]);
  expect(b.sendTurn).toHaveBeenCalledTimes(1);
  b.fire("two", "turn.completed");
  await fourth;
  b.fire("four", "turn.completed");
  expect(a.queue.status()).toMatchObject({ queued: 0, active: false });
  a.queue.close();
});

it("processes a completion before sendTurn resolves and never repeats a failed launch", async () => {
  const a = setup();
  a.sendTurn.mockImplementationOnce(async () => {
    a.fire("one", "turn.completed");
    return { turnId: "one-turn" };
  });
  await a.start("one");
  expect(a.queue.status().active).toBe(false);
  a.sendTurn.mockRejectedValueOnce(new Error("ambiguous"));
  await expect(a.start("two")).rejects.toThrow("ambiguous");
  expect(a.queue.status().uncertain).toHaveLength(1);
  expect(a.sendTurn).toHaveBeenCalledTimes(2);
  a.queue.close();
});

it("notifies once, accepts approval at the exact grace boundary and excludes approval time", async () => {
  vi.useFakeTimers();
  const a = setup();
  a.queue.update(1, { ...defaults, executionMinutes: 5 });
  await a.start("one", "bot-one");
  await vi.advanceTimersByTimeAsync(60_000);
  a.fire("one", "request.opened");
  a.fire("one", "request.opened");
  expect(permissionTimeout("one")).toBe(1_205_000);
  await vi.advanceTimersByTimeAsync(899_999);
  expect(a.notify).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(300_001);
  expect(a.notify).toHaveBeenCalledTimes(1);
  expect(a.notify).toHaveBeenCalledWith("one", "bot-one", expect.any(String), "approval-grace");
  await a.instance.adapter.respondToRequest("one", "r", { behavior: "allow" });
  expect(a.respond).toHaveBeenCalledTimes(1);
  a.fire("one", "request.resolved");
  await vi.advanceTimersByTimeAsync(239_999);
  expect(a.stop).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(a.stop).toHaveBeenCalledTimes(1);
  a.fire("one", "turn.completed");
  expect(permissionTimeout("one")).toBe(900_000);
  a.queue.close();
});

it("prevents late approvals and blocks other work after unverified cleanup", async () => {
  vi.useFakeTimers();
  const a = setup();
  await a.start("one");
  a.fire("one", "request.opened");
  const next = a.start("two");
  await vi.advanceTimersByTimeAsync(1_200_001);
  expect(a.stop).toHaveBeenCalledTimes(1);
  expect(a.queue.status().active).toBe(true);
  await expect(a.instance.adapter.respondToRequest("one", "r", { behavior: "allow" })).resolves.toBe("unavailable");
  await vi.advanceTimersByTimeAsync(30_000);
  a.fire("one", "turn.completed");
  expect(a.queue.status()).toMatchObject({ active: false, queued: 1 });
  expect(a.sendTurn).toHaveBeenCalledTimes(1);
  expect(a.queue.reconcile(a.queue.status().uncertain[0]!)).toBe(true);
  await next;
  a.fire("two", "turn.completed");
  a.queue.close();
});

it.each([true, false])("pairs queue events when a parked tool loop resumes with preparation=%s", async prepared => {
  vi.useFakeTimers();
  const a = setup();
  const waits: RuntimeEvent[] = [];
  const record = (event: RuntimeEvent) => {
    if (event.threadId === "one" && event.type.startsWith("turn.wait_")) waits.push(event);
  };
  a.instance.adapter.onEvent(record);
  const preparation = prepared ? await prepareTurn(a.queue, { routine: () => undefined, notify: a.notify }, {
    instance: a.instance, threadId: "one", current: () => true, publish: record,
  }) : undefined;
  await a.instance.adapter.sendTurn({ threadId: "one", text: "test", preparation });
  const wait = a.sendTurn.mock.calls[0]![0].waitForToolApproval!;
  let answer!: (allowed: boolean) => void;
  const approved = new Promise<boolean>(resolve => { answer = resolve; });
  const resume = vi.fn();
  const blocked = wait(() => {
    a.fire("one", "request.opened");
    return approved;
  }, new AbortController().signal).then(resume);
  const next = a.start("two");
  expect(a.queue.waiting("one")).toBe(true);
  expect(a.queue.waiting("two")).toBe(true);
  expect(a.queue.waiting("other")).toBe(false);
  await vi.advanceTimersByTimeAsync(899_999);
  expect(a.sendTurn).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  await next;
  expect(a.sendTurn).toHaveBeenCalledTimes(2);
  expect(a.queue.computerAllowed("one")).toBe(false);
  expect(a.queue.computerAllowed("two")).toBe(true);
  expect(a.queue.waiting("two")).toBe(false);
  expect(a.queue.waiting("one")).toBe(true);
  expect(a.queue.ownerStatus().steps?.map(step => step.state)).toEqual(["running", "approval"]);
  a.fire("one", "request.resolved");
  answer(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(resume).not.toHaveBeenCalled();
  expect(a.queue.waiting("one")).toBe(true);
  expect(a.queue.status()).toMatchObject({ active: true, queued: 1 });
  a.fire("two", "turn.completed");
  await blocked;
  expect(resume).toHaveBeenCalledWith(true);
  expect(waits).toMatchObject([
    { type: "turn.wait_started", position: 1, resource: "execution" },
    { type: "turn.wait_ended", outcome: "acquired", resource: "execution", waitedMs: 60_000 },
  ]);
  expect(a.queue.waiting("one")).toBe(false);
  expect(a.queue.computerAllowed("one")).toBe(true);
  expect(a.queue.computerAllowed("two")).toBe(false);
  expect(a.queue.status()).toMatchObject({ active: true, queued: 0 });
  a.fire("one", "turn.completed");
  expect(a.queue.status().active).toBe(false);
  a.queue.close();
});

it("quarantines a Codex process that reports completion while its child is still active", async () => {
  const a = setup(undefined, "codex");
  await a.start("one");
  a.fire("one", "turn.completed");
  expect(a.queue.status().uncertain).toHaveLength(1);
  a.queue.close();
});

it("holds execution if the provider loses its session before reporting an unverified launch failure", async () => {
  const a = setup();
  a.hasSession.mockReturnValue(false);
  a.sendTurn.mockRejectedValueOnce(new UnverifiedStopError());
  await expect(a.start("one")).rejects.toBeInstanceOf(UnverifiedStopError);
  expect(a.queue.status().uncertain).toHaveLength(1);
  await expect(a.queue.helper(async () => "next")).rejects.toThrow(/deferred/);
  a.queue.close();
});

it.each([true, false])("checks for a surviving session after provider disposal (still active: %s)", async active => {
  const a = setup();
  await a.start("one");
  a.hasSession.mockReturnValue(active);
  await a.instance.dispose();
  expect(a.queue.status().uncertain).toHaveLength(active ? 1 : 0);
  if (active) await expect(a.queue.helper(async () => "next")).rejects.toThrow(/deferred/);
  else await expect(a.queue.helper(async () => "next")).resolves.toBe("next");
  a.queue.close();
});

it("keeps a launch reserved when disposal races the adapter returning a turn ID", async () => {
  const a = setup();
  a.hasSession.mockReturnValue(false);
  a.sendTurn.mockImplementationOnce(async () => {
    await a.instance.dispose();
    return { turnId: "one-turn" };
  });
  await a.start("one");
  expect(a.queue.status().uncertain).toHaveLength(1);
  await expect(a.queue.helper(async () => "next")).rejects.toThrow(/deferred/);
  a.queue.close();
});

it("only the matching turn can report an unverified stop and its hold survives later events", async () => {
  const a = setup();
  await a.start("one");
  const next = a.start("two");
  a.fire("one", "turn.completed", { turnId: "stale", ok: false, stopUnverified: true });
  expect(a.queue.status()).toMatchObject({ active: true, queued: 1, uncertain: [] });
  a.fire("one", "turn.completed", { ok: false, stopUnverified: true });
  a.fire("one", "turn.completed");
  expect(a.queue.status()).toMatchObject({ active: false, queued: 1, uncertain: [expect.any(String)] });
  expect(a.sendTurn).toHaveBeenCalledTimes(1);
  expect(a.queue.reconcile(a.queue.status().uncertain[0]!)).toBe(true);
  await next;
  a.fire("two", "turn.completed", { ok: false });
  expect(a.queue.status()).toMatchObject({ active: false, queued: 0, uncertain: [] });
  a.queue.close();
});
