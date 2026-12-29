import { afterEach, expect, it, vi } from "vitest";
import type { ProviderInstance, RuntimeEvent, RuntimeEventListener } from "../contracts.ts";
import { ExecutionAdmission } from "./admission.ts";
import { ExecutionStore } from "./job-store.ts";
import { prepareTurn } from "./preparation.ts";
import { withExecution } from "./provider.ts";

afterEach(() => vi.useRealTimers());

function fixture() {
  let present = true, current = true;
  const store = new ExecutionStore(":memory:");
  const admission = new ExecutionAdmission(store, () => present ? "online" : "offline");
  let emit!: RuntimeEventListener;
  const hooks = { routine: () => ({ id: "run" }), notify: vi.fn() };
  const instance = withExecution({
    instanceId: "local", driverKind: "test", dispose: async () => {},
    adapter: { sendTurn: vi.fn(async () => ({ turnId: "sent" })), hasSession: () => false,
      onEvent: (listener: RuntimeEventListener) => { emit = listener; return () => {}; } },
  } as unknown as ProviderInstance, admission, hooks);
  const events: RuntimeEvent[] = [];
  const reserve = () => prepareTurn(admission, hooks, {
    instance, threadId: "thread", current: () => current, publish: event => events.push(event),
  });
  return {
    reserve, instance, events, admission, store,
    offline: () => { present = false; admission.wake(); },
    online: () => { present = true; admission.wake(); },
    cancel: () => { current = false; },
    done: () => emit({ threadId: "thread", turnId: "sent", type: "turn.completed", ok: true } as RuntimeEvent),
  };
}

it("waits before touching the computer and holds the same reservation through provider completion", async () => {
  const a = fixture();
  const waiting = a.reserve();
  expect(a.admission.status()).toMatchObject({ queued: 1, active: false });
  expect(a.store.dispatched("run")).toBe(false);
  a.offline();
  const preparation = await waiting;
  expect(a.events.map(event => event.type)).toEqual(["turn.wait_started", "turn.wait_ended"]);
  expect(a.store.dispatched("run")).toBe(true);
  expect(a.admission.computerAllowed("thread")).toBe(true);
  expect(a.admission.computerAllowed("another")).toBe(false);
  const next = a.admission.acquire({ kind: "turn", threadId: "another" });
  await a.instance.adapter.sendTurn({ text: "hi", threadId: "thread", preparation });
  preparation.release();
  expect(a.admission.status()).toMatchObject({ queued: 1, active: true });
  a.online();
  expect(a.admission.computerAllowed("thread")).toBe(false);
  a.done();
  expect(a.admission.status()).toMatchObject({ queued: 1, active: false });
  a.offline();
  const permit = await next;
  expect(a.admission.computerAllowed("thread")).toBe(false);
  expect(a.admission.computerAllowed("another")).toBe(true);
  permit.finish("completed");
  a.admission.close();
});

it("withdraws a cancelled setup without waiting for the queue deadline", async () => {
  vi.useFakeTimers();
  const a = fixture();
  const waiting = expect(a.reserve()).rejects.toThrow(/cancelled/);
  a.cancel();
  await vi.advanceTimersByTimeAsync(500);
  await waiting;
  expect(a.events.at(-1)).toMatchObject({ type: "turn.wait_ended", outcome: "stopped" });
  expect(a.store.dispatched("run")).toBe(false);
  a.admission.close();
});

it("prevents launch after the laptop returns during setup", async () => {
  const a = fixture();
  a.offline();
  const preparation = await a.reserve();
  a.online();
  expect(() => preparation.assertCurrent()).toThrow(/stopped/);
  await expect(a.instance.adapter.sendTurn({ text: "hi", threadId: "thread", preparation })).rejects.toThrow(/stopped/);
  preparation.release();
  expect(a.admission.status()).toMatchObject({ active: false, queued: 0 });
  a.admission.close();
});
