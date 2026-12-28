import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { DATA_DIR } from "../config.ts";
import { chatFollowups, closeMessageDb, settleChatFollowups } from "../message-db.ts";
import type { RequestAuth } from "../request-auth.ts";
import {
  cancelSteeredMessage, drainSteeredMessages, holdSteeredQueue, onSteeredQueueChange, queuedSteeredMessage,
  queuedSteerSnapshot, queueSteeredMessage, restoreSteeredMessages, trackSteeredDelivery, type SteerStore,
} from "../steer-queue.ts";
import { createBotMessageRoutes, type BotMessageRouteDeps } from "./bot-messages.ts";
import type { RouteContext } from "./table.ts";

afterEach(() => {
  settleChatFollowups(chatFollowups().map(row => row.id), null);
  restoreSteeredMessages();
});

const owner: RequestAuth = { kind: "loopback", scopes: ["admin"] };
const bot = { id: "bot", threadId: "thread", busy: false };
const sender = { id: "person", name: "Owner" };
const canReorder = vi.fn(() => true);
const route = createBotMessageRoutes({
  desktopManaged: true, canReorder,
  store: { tasks: () => [] }, messageSender: () => sender, cloudThreadRefusal: () => null,
  cloudGuestSendRefusal: () => null, routines: () => null,
  requestedTaskBot: (id: string, threadId: string) => ({ ...bot, id, threadId }),
} as unknown as BotMessageRouteDeps);

async function request(body?: object, auth: RequestAuth = owner, duringRead?: () => void) {
  const json = vi.fn();
  const path = "/api/bots/bot/queue/reorder";
  await route({
    req: { headers: {} }, auth, method: body ? "PATCH" : "GET", json, readBody: async () => { duringRead?.(); return body; },
    path, url: new URL(path + "?threadId=thread", "http://localhost"),
  } as unknown as RouteContext);
  return { status: json.mock.calls[0]?.[1], data: json.mock.calls[0]?.[2] };
}

const enqueue = (text: string, options: Parameters<typeof queueSteeredMessage>[3] = {}) =>
  queueSteeredMessage("bot", "thread", text, { trigger: { kind: "owner" }, sendId: "send-" + text, ...options }).id;
const order = () => queuedSteerSnapshot(() => true).thread?.map(item => item.queueId);
const move = (expected: string[], index = 0) => ({ threadId: "thread", expected, index });

it("publishes only durable adjacent changes, keeps receipts through two restarts and splits reversed timestamps", async () => {
  const a = enqueue("a", { queuedAt: 100 });
  const b = enqueue("b", { queuedAt: 200 });
  const c = enqueue("c", { queuedAt: 300 });
  const notice = vi.fn();
  const stop = onSteeredQueueChange(notice);
  try {
    expect(await request()).toMatchObject({ status: 200, data: { pairs: [[a, b], [b, c]] } });
    expect((await request(move([a, b, c]))).status).toBe(200);
    expect(order()).toEqual([b, a, c]);
    expect((await request(move([a, b, c], 1))).status).toBe(409);
    expect(notice).toHaveBeenCalledOnce();
  } finally { stop(); }
  for (let restart = 0; restart < 2; restart++) {
    closeMessageDb();
    restoreSteeredMessages();
    expect(order()).toEqual([b, a, c]);
    expect(queuedSteeredMessage("bot", "thread", "send-b")?.id).toBe(b);
  }
  const run = vi.fn();
  const store = { bot: () => bot, appendMessage: (_thread: string, message: object) => ({ ...message, id: "m" }) } as unknown as SteerStore;
  drainSteeredMessages(store, run);
  expect(run.mock.calls[0]?.[2]).toBe("b");
  expect(order()).toEqual([a, c]);
});

it.each([
  { fromApp: { messageId: "app", title: "App" } },
  { rowId: "hidden" },
  { sender, trigger: { kind: "user" as const } },
  { peerAsk: { botId: "peer", name: "Peer" } },
  { unattended: true },
  { via: "call" as const, callId: "call" },
  { trigger: undefined },
])("never moves a message over an ineligible item %j", async options => {
  enqueue("a");
  enqueue("middle", options);
  enqueue("c");
  const expected = order()!;
  expect((await request()).data.pairs).toEqual([]);
  expect((await request(move(expected))).status).toBe(409);
  expect(order()).toEqual(expected);
});

it("requires the original visible order and exact thread even if cancellation races", async () => {
  const ids = [enqueue("a"), enqueue("b"), enqueue("c")];
  for (const body of [{ expected: ids, index: 0 }, move(ids, -1), move(ids, 2), move([ids[0], ids[0]])]) {
    expect((await request(body)).status).toBe(400);
  }
  expect((await request({ ...move(ids), threadId: "other" })).status).toBe(409);
  expect((await request(move(ids), { ...owner, trust: "service" })).status).toBe(403);
  expect((await request(move(ids), {
    kind: "session", scopes: ["client"], via: "bearer",
    session: { id: "device", tokenHash: "fixture", scopes: ["client"], label: "Phone", createdAt: 1, lastSeenAt: 1, expiresAt: Date.now() + 60000 },
  })).status).toBe(403);
  cancelSteeredMessage("bot", ids[2]);
  expect((await request(move(ids))).status).toBe(409);
  expect(order()).toEqual(ids.slice(0, 2));
});

it("rechecks the paired owner's access after reading the move and before updating the queue", async () => {
  const paired: RequestAuth = {
    kind: "session", scopes: ["admin"], via: "bearer",
    session: { id: "owner", tokenHash: "fixture", scopes: ["admin"], label: "Owner", createdAt: 1, lastSeenAt: 1, expiresAt: Date.now() + 60000 },
  };
  const options = { sender, trigger: { kind: "user" as const } };
  const ids = [enqueue("a", options), enqueue("b", options)];
  expect((await request(undefined, paired)).data.pairs).toEqual([ids]);
  try {
    const reply = await request(move(ids), paired, () => canReorder.mockReturnValue(false));
    expect(reply.status).toBe(403);
    expect(canReorder).toHaveBeenLastCalledWith(paired, "bot", "thread");
    expect(order()).toEqual(ids);
    closeMessageDb();
    restoreSteeredMessages();
    expect(order()).toEqual(ids);
  } finally {
    canReorder.mockReturnValue(true);
  }
  expect((await request(move(ids), { ...paired, session: { ...paired.session, token: true } })).status).toBe(403);
  expect((await request(move(ids), { ...owner, companionDevice: "phone" })).status).toBe(403);
  expect((await request(move(ids), paired)).status).toBe(200);
  expect(order()).toEqual(ids.toReversed());
});

it("checks the sender again on disk, refuses a dispatching item, and never broadcasts a failed write", async () => {
  const ids = [enqueue("a"), enqueue("b")];
  const db = new DatabaseSync(join(DATA_DIR, "messages.db"));
  const notice = vi.fn();
  const stop = onSteeredQueueChange(notice);
  try {
    db.exec("CREATE TRIGGER refuse_reorder BEFORE UPDATE OF payload ON chat_followups WHEN json_extract(OLD.payload, '$.text') = 'a' BEGIN SELECT RAISE(ABORT, 'write refused'); END");
    await expect(request(move(ids))).rejects.toThrow("write refused");
    db.exec("DROP TRIGGER refuse_reorder");
    expect(chatFollowups().map(row => row.payload.queuePosition)).toEqual([0, 1]);
    db.prepare("UPDATE chat_followups SET payload = json_set(payload, '$.sender.id', 'other') WHERE id = ?").run(ids[0]);
    expect((await request(move(ids))).status).toBe(409);
    settleChatFollowups([ids[1]], "dispatching");
    expect((await request(move(ids))).status).toBe(409);
    expect(order()).toEqual(ids);
    expect(notice).not.toHaveBeenCalled();
  } finally {
    db.close();
    stop();
  }
});

it("leaves later arrivals alone during a steer", async () => {
  const first = enqueue("first");
  const held = holdSteeredQueue("bot", "thread", first)!;
  const stop = trackSteeredDelivery(held);
  try {
    const ids = [enqueue("later"), enqueue("last")];
    expect((await request(move(ids))).status).toBe(409);
    expect(order()).toEqual(ids);
  } finally { stop(); }
});

it("announces that later arrivals can move once the original steer completes", async () => {
  const first = enqueue("first");
  const held = holdSteeredQueue("bot", "thread", first)!;
  const finish = trackSteeredDelivery(held);
  const snapshots: ReturnType<typeof queuedSteerSnapshot>[] = [];
  const unsubscribe = onSteeredQueueChange(() => snapshots.push(queuedSteerSnapshot(() => true)));
  try {
    const ids = [enqueue("later"), enqueue("last")];
    expect((await request()).data.pairs).toEqual([]);
    finish();
    const waiting = ids.map((queueId, index) => ({ queueId, text: ["later", "last"][index] }));
    expect(snapshots.at(-2)?.thread).toEqual(waiting.map(item => ({ ...item, steering: true })));
    expect(snapshots.at(-1)?.thread).toEqual(waiting);
    expect((await request()).data.pairs).toEqual([ids]);
  } finally {
    unsubscribe();
    finish();
  }
});
