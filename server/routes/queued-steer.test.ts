import { afterEach, describe, expect, it, vi } from "vitest";
import { createBotMessageRoutes, type BotMessageRouteDeps } from "./bot-messages.ts";
import { createChannelRoutes, type ChannelRouteDeps } from "./channels.ts";
import type { RouteContext } from "./table.ts";
import type { SteerOutcome } from "../contracts.ts";
import { chatFollowups, closeMessageDb, settleChatFollowups } from "../message-db.ts";
import { _queuedCount, drainSteeredMessages, queuedSteeredMessage, queueSteeredMessage, queuedSteerSnapshot, restoreSteeredMessages, type SteerStore } from "../steer-queue.ts";
import { drainChannelMessages, queuedChannelMessage, queueChannelMessage, queuedChannelSends, restoreChannelMessages } from "../channel-queue.ts";

afterEach(() => {
  settleChatFollowups(chatFollowups().map(row => row.id), null);
  restoreSteeredMessages();
  restoreChannelMessages();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function fixture(room: boolean, cards?: [string | null, string | null]) {
  const threadId = "thread";
  const bot = { id: "bot", threadId, busy: true };
  const group = { id: "group", threadId, busyBotId: bot.id };
  const appendMessage = vi.fn((_: string, message: object) => ({ ...message, id: "message", at: 1 }));
  const task = { exists: true };
  const store = {
    bot: () => bot, group: () => group, projectBotForTask: () => bot, setTaskAskedAt: vi.fn(),
    taskByThread: () => task.exists, groupTaskByThread: () => task.exists, appendMessage,
  };
  const entered = deferred<void>();
  const delivery = deferred<SteerOutcome>();
  const steer = vi.fn(() => {
    entered.resolve();
    return delivery.promise;
  });
  const drain = vi.fn();
  const deps = {
    store, routines: () => null, runningTurnInstance: () => ({ adapter: { capabilities: { queueing: true }, steer } }),
    engineSteersImages: () => false, requestedTaskBot: () => bot, handoffs: { current: vi.fn(), steered: vi.fn() },
    groupSpeakers: new Map(), userName: () => "User", groupThreadIsWorking: () => bot.busy,
    drainQueuedSends: drain, drainQueuedChannelSends: drain,
  };
  const route = room
    ? createChannelRoutes(deps as unknown as ChannelRouteDeps)
    : createBotMessageRoutes(deps as unknown as BotMessageRouteDeps);
  const enqueue = (text: string) => room
    ? queueChannelMessage(group.id, threadId, text, { sendId: "send-" + text })
    : queueSteeredMessage(bot.id, threadId, text, { sendId: "send-" + text });
  const head = cards ? cards.map((messageId, i) => queueSteeredMessage(bot.id, threadId, i ? "second" : "first",
    messageId ? { fromApp: { messageId, title: "App" } } : {}))[0]! : enqueue("first");
  const json = vi.fn();
  const request = route({
    req: { headers: {} }, auth: { kind: "loopback" }, method: "POST", json, readBody: async () => ({ threadId }),
    path: "/api/" + (room ? "groups/group" : "bots/bot") + "/queue/" + head.id + "/steer",
  } as unknown as RouteContext);
  return { entered: entered.promise, delivery, request, bot, group, task, json, head, enqueue, appendMessage, drain, steer };
}

it.each([["A", null], [null, "A"], ["A", "B"]])("leaves separate sources %s and %s pending during manual steering", async (first, second) => {
  const f = fixture(false, [first, second]);
  f.delivery.resolve("steered");
  await f.request;
  expect(f.steer).not.toHaveBeenCalled();
  expect(f.json).toHaveBeenCalledWith(undefined, 200, expect.objectContaining({ queued: true, threadId: "thread" }));
  expect(chatFollowups().map(row => [row.payload.text, row.status])).toEqual([["first", "pending"], ["second", "pending"]]);
});

it("still steers messages from the same app card together", async () => {
  const f = fixture(false, ["A", "A"]);
  f.delivery.resolve("steered");
  await f.request;
  expect(f.steer).toHaveBeenCalledWith("thread", "first\n\nsecond");
  expect(chatFollowups()).toEqual([]);
});

describe.each([false, true])("queued delivery, channel %s", room => {
  it("records a late acknowledgement without dispatching the instruction again", async () => {
    const f = fixture(room);
    await f.entered;
    f.bot.busy = false;
    f.group.busyBotId = "";
    f.delivery.resolve("steered");
    await f.request;
    expect(f.json).toHaveBeenCalledWith(undefined, 200, expect.objectContaining({ steered: true, queueIds: [f.head.id] }));
    expect(f.appendMessage).toHaveBeenCalledTimes(1);
    expect(f.appendMessage).toHaveBeenCalledWith("thread", expect.objectContaining({ queueId: f.head.id, steered: true }));
    expect(chatFollowups()).toEqual([]);
    expect(_queuedCount("thread") + queuedChannelSends("thread")).toBe(0);
  });

  it("recognizes retries while awaiting the engine and keeps later work behind the delivery", async () => {
    const f = fixture(room);
    await f.entered;
    f.bot.busy = false;
    const later = f.enqueue("later");
    const retry = room
      ? queuedChannelMessage("group", "thread", "send-first")
      : queuedSteeredMessage("bot", "thread", "send-first");
    expect(retry?.id).toBe(f.head.id);
    const run = vi.fn();
    drainChannelMessages(() => false, run);
    drainSteeredMessages({ bot: () => f.bot } as unknown as SteerStore, run);
    expect(run).not.toHaveBeenCalled();
    f.delivery.resolve("steered");
    await f.request;
    expect(f.drain).toHaveBeenCalledTimes(1);
    expect(chatFollowups()).toMatchObject([{ id: later.id, status: "pending" }]);
  });

  it("leaves no pending replay at the adapter boundary, even when recording the receipt fails", async () => {
    const f = fixture(room);
    await f.entered;
    expect(chatFollowups()).toMatchObject([{ id: f.head.id, status: "dispatching" }]);
    f.appendMessage.mockImplementation(() => { throw new Error("disk full"); });
    f.delivery.resolve("steered");
    await expect(f.request).rejects.toThrow("disk full");
    closeMessageDb();
    restoreSteeredMessages();
    restoreChannelMessages();
    expect(chatFollowups()).toMatchObject([{ id: f.head.id, status: "dispatching" }]);
    expect(_queuedCount("thread") + queuedChannelSends("thread")).toBe(0);
  });

  it("restores a refused steer ahead of later work across restart", async () => {
    const f = fixture(room);
    await f.entered;
    const second = f.enqueue("second");
    f.delivery.resolve("refused");
    await f.request;
    closeMessageDb();
    restoreSteeredMessages();
    restoreChannelMessages();
    expect(chatFollowups()).toMatchObject([{ id: f.head.id, status: "pending" }, { id: second.id, status: "pending" }]);
    expect(_queuedCount("thread") + queuedChannelSends("thread")).toBe(2);
    if (!room) expect(queuedSteerSnapshot(() => true).thread.map(item => item.text)).toEqual(["first", "second"]);
  });

  it("does not replay an uncertain delivery after the destination disappears", async () => {
    const f = fixture(room);
    await f.entered;
    f.task.exists = false;
    f.delivery.reject(new Error("no acknowledgement"));
    if (room) await f.request;
    else await expect(f.request).rejects.toMatchObject({ status: 409 });
    expect(f.appendMessage).not.toHaveBeenCalled();
    expect(f.drain).not.toHaveBeenCalled();
    expect(chatFollowups()).toEqual([]);
  });
});

it("rejects a malformed room thread selector without holding its queue", async () => {
  const id = queueChannelMessage("room", "thread", "first").id;
  const json = vi.fn();
  const route = createChannelRoutes({
    store: { group: () => ({ id: "room", threadId: "thread", dm: true }) },
    groupSpeakers: new Map(), routines: () => null,
  } as unknown as ChannelRouteDeps);
  await route({
    req: { headers: {} }, auth: { kind: "loopback" }, method: "POST", json, readBody: async () => ({ threadId: false }),
    path: "/api/groups/room/queue/" + id + "/steer",
  } as unknown as RouteContext);
  expect(json).toHaveBeenCalledWith(undefined, 400, expect.anything());
  expect(queuedChannelSends("thread")).toBe(1);
});
