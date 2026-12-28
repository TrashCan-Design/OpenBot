import { expect, it } from "vitest";

import { reconcileSnapshotQueues } from "./queue-receipts";
import { initialState, reducer, type Message } from "./store";

it("keeps live consumed receipts ahead of overlapping loaded history", () => {
  const recent = reducer(reducer(initialState, { type: "consumePendingQueued", threadId: "live", queueId: "overlap" }),
    { type: "consumePendingQueued", threadId: "live", queueId: "new-live" });
  const messages: Message[] = Array.from({ length: 64 }, (_, at) => ({
    id: `m-${at}`, at, role: "user", kind: "text", text: "Already ran", queueId: at === 0 ? "overlap" : `old-${at}`,
  }));
  const hydrated = reconcileSnapshotQueues(recent, [{ messages }]);
  const late = reducer(hydrated, { type: "pendingQueued", threadId: "old-thread", queueId: "overlap", text: "Already ran" });
  expect(late.pendingQueued).toEqual({});
  expect(hydrated.consumedQueueIds["new-live"]).toBe(true);
  expect(Object.keys(hydrated.consumedQueueIds)).toHaveLength(64);
  expect(recent.consumedQueueIds).toEqual({ overlap: true, "new-live": true });
});

it("refreshes a repeated live receipt before evicting the oldest queue ID", () => {
  let state = initialState;
  for (let i = 0; i < 64; i++) state = reducer(state, { type: "consumePendingQueued", threadId: "t", queueId: `q-${i}` });
  state = reducer(state, { type: "consumePendingQueued", threadId: "t", queueId: "q-0" });
  state = reducer(state, { type: "consumePendingQueued", threadId: "t", queueId: "q-64" });
  expect(reducer(state, { type: "pendingQueued", threadId: "t", queueId: "q-0", text: "Already ran" }).pendingQueued).toEqual({});
  expect(state.consumedQueueIds["q-1"]).toBeUndefined();
  expect(Object.keys(state.consumedQueueIds)).toHaveLength(64);
});

it("keeps a held notice on its exact pending message across broadcasts and reordering", () => {
  const held = { queueId: "held", text: "one" };
  const other = { queueId: "second", text: "two" };
  const queued = reducer(initialState, { type: "botQueues", queues: { chat: [held, other] } });
  const marked = reducer(queued, { type: "queuedHeld", threadId: "chat", queueId: held.queueId });
  const updated = reducer(marked, { type: "botQueues", queues: {
    chat: [other, { ...held, reason: "capacity" }], different: [{ queueId: "third", text: "three" }],
  } });
  expect(updated.pendingQueued.chat).toEqual([other, { ...held, reason: "capacity", held: true }]);
  expect(held).toEqual({ queueId: "held", text: "one" });
  const moved = reducer(updated, { type: "botQueues", queues: { chat: [other], different: [held] } });
  expect(moved.pendingQueued).toEqual({ chat: [other], different: [held] });
  expect(reducer(updated, { type: "botQueues", queues: {} }).pendingQueued).toEqual({});
});
