import { expect, it } from "vitest";
import { accountDelegationWait, accountExecutionWait, activeMs, settleAsk } from "./routine-waits.ts";
import type { RoutineRun } from "./routines.ts";

const minute = 60_000;
const event = { eventId: "event", threadId: "thread", createdAt: "2026-12-29T00:00:00Z", provider: "fake", resource: "execution" };
const queue = { ...event, type: "turn.wait_started" } as const;
const acquired = { ...event, type: "turn.wait_ended", outcome: "acquired", waitedMs: 0 } as const;

function run(): RoutineRun {
  return {
    id: "run", routineId: "routine", routineName: "Check", target: "bot", botId: "a", runOn: "maus", threadId: "thread",
    status: "running", scheduledFor: 0, manual: false, startedAt: 0, createdAt: 0, timeoutMinutes: 5,
  };
}

it("excludes the initial queue even when the wait is longer than the entire routine limit", () => {
  const active = run();
  accountExecutionWait(active, queue, minute);
  accountExecutionWait(active, queue, 2 * minute);
  expect(activeMs(active, 8 * 60 * minute)).toBe(minute);
  accountExecutionWait(active, acquired, 8 * 60 * minute);
  accountExecutionWait(active, acquired, 8 * 60 * minute + 1);
  expect(activeMs(active, (8 * 60 + 4) * minute)).toBe(5 * minute);
});

it.each([true, false])("counts overlapping teammate and queue waits once, delegation ends first: %s", first => {
  const active = run();
  active.status = "waiting";
  active.waitingSince = 2 * minute;
  accountDelegationWait(active, true, 10 * minute);
  const restored = structuredClone(active);
  accountDelegationWait(restored, true, 60 * minute);
  accountDelegationWait(restored, true, 61 * minute);
  accountExecutionWait(restored, queue, 70 * minute);
  expect(activeMs(restored, 80 * minute)).toBe(2 * minute);
  if (first) accountDelegationWait(restored, false, 80 * minute);
  else accountExecutionWait(restored, acquired, 80 * minute);
  expect(activeMs(restored, 90 * minute)).toBe(2 * minute);
  if (first) accountExecutionWait(restored, acquired, 90 * minute);
  else accountDelegationWait(restored, false, 90 * minute);
  expect(restored.waitedMs).toBe(88 * minute);
  expect(activeMs(restored, 93 * minute)).toBe(5 * minute);
});

it.each([true, false])("counts overlapping approval and queue waits once, approval ends first: %s", first => {
  const active = run();
  active.asked = { approval: true, since: minute, subject: "review" };
  accountExecutionWait(active, queue, 4 * minute);
  expect(activeMs(active, 10 * minute)).toBe(minute);
  if (first) settleAsk(active, undefined, 10 * minute);
  else accountExecutionWait(active, acquired, 10 * minute);
  expect(activeMs(active, 20 * minute)).toBe(minute);
  if (first) accountExecutionWait(active, acquired, 20 * minute);
  else settleAsk(active, undefined, 20 * minute);
  expect(active.waitedMs).toBe(19 * minute);
  expect(activeMs(active, 24 * minute)).toBe(5 * minute);
});
