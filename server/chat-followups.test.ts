import { afterEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as journal from "./message-db.ts";
import { DATA_DIR } from "./config.ts";
import { cancelChannelMessage, drainChannelMessages, holdChannelQueue, queuedChannelMessage, queueChannelMessage, restoreChannelMessages } from "./channel-queue.ts";
import { cancelSteeredMessage, drainSteeredMessages, holdSteeredQueue, queuedSteerSnapshot, queueSteeredMessage, restoreHeldSteeredQueue, restoreSteeredMessages, type SteerStore } from "./steer-queue.ts";
import type { BotRecord, Message } from "./store.ts";

afterEach(() => {
  vi.restoreAllMocks();
  journal.settleChatFollowups(journal.chatFollowups().map((row) => row.id), null);
  restoreSteeredMessages();
  restoreChannelMessages();
});

function storeFor(botId: string, threadId: string): SteerStore & { messages: Message[] } {
  const messages: Message[] = [];
  return {
    messages,
    bot: (id) => id === botId ? { id, threadId, busy: false } as BotRecord : null,
    appendMessage: (_thread, message) => {
      const saved = { ...message, id: `message-${messages.length}`, at: Date.now() };
      messages.push(saved);
      return saved;
    },
    patchMessage: () => null,
  };
}

describe("durable accepted follow-ups", () => {
  it("restores bot order, receipt, attachments, reply context, unattended provenance and who to bill", async () => {
    const text = 'inspect this\n\n<attached-image path="/fixture/picture.png" name="picture.png" />';
    const first = queueSteeredMessage("bot", "thread", text, {
      prompt: `Reply context\n${text}`, replyToId: "reply", sendId: "first", reason: "capacity", unattended: true,
      dataContext: { cardId: "c_1", draftSql: "select 1" },
      sender: { name: "ada@example.test" }, trigger: { kind: "user", email: "ada@example.test", label: "Ada's laptop" },
    });
    const second = queueSteeredMessage("bot", "thread", "then summarize", { sendId: "second" });
    const cancelled = queueSteeredMessage("bot", "thread", "never run", { sendId: "cancelled" });
    expect(cancelSteeredMessage("bot", cancelled.id)).toBe(true);
    journal.closeMessageDb();
    restoreSteeredMessages();
    expect(queuedSteerSnapshot(() => true)).toEqual({ thread: [
      { queueId: first.id, text, reason: "capacity" },
      { queueId: second.id, text: "then summarize" },
    ] });
    const store = storeFor("bot", "thread");
    // the durable row flips to dispatching before its turn runs; the
    // expected set changes with each drain below
    let dispatchingNow: string[] = [];
    const run = vi.fn(() => {
      expect(journal.chatFollowups().filter((row) => row.status === "dispatching").map((row) => row.id))
        .toEqual(dispatchingNow);
    });
    // The first line is the bot's own unattended work, the second a person's words: different provenance never merges.
    dispatchingNow = [first.id];
    drainSteeredMessages(store, run);
    expect(run.mock.calls[0]).toEqual([
      "bot", "thread", `Reply context\n${text}`, store.messages[0],
      ["message-0"], true,
      { trigger: { kind: "user", email: "ada@example.test", label: "Ada's laptop" }, sender: { name: "ada@example.test" }, peerAsk: undefined },
    ]);
    expect(store.messages).toEqual([
      expect.objectContaining({ text, replyToId: "reply", sendId: "first", queueId: first.id, dataContext: { cardId: "c_1", draftSql: "select 1" } }),
    ]);
    // let the first turn's durable row settle before the next drain reads it
    await Promise.resolve();
    dispatchingNow = [second.id];
    drainSteeredMessages(store, run);
    expect(run.mock.calls[1]).toEqual([
      "bot", "thread", "then summarize", store.messages[1],
      ["message-1"], false,
      { trigger: undefined, sender: undefined, peerAsk: undefined },
    ]);
    expect(store.messages).toEqual([
      expect.objectContaining({ text, replyToId: "reply", sendId: "first", queueId: first.id }),
      expect.objectContaining({ text: "then summarize", sendId: "second", queueId: second.id }),
    ]);
    expect(store.messages[1]).not.toHaveProperty("dataContext");
    await Promise.resolve();
    expect(journal.chatFollowups().map((row) => row.id)).toEqual([cancelled.id]);
    expect(journal.cancelledChatFollowup("bot", "bot", "thread", "cancelled")).toBe(true);
    expect(journal.cancelledChatFollowup("bot", "other", "thread", "cancelled")).toBe(false);
    expect(journal.chatFollowups()[0].payload).toEqual({ text: "" });
  });

  it("restores channel target, mode and API provenance without reviving cancelled messages", async () => {
    const first = queueChannelMessage("group", "old-thread", "continue goal", {
      mode: "goal", via: "api", replyToId: "reply", sendId: "first", trigger: { kind: "user", label: "Ada's phone" },
    });
    const second = queueChannelMessage("group", "old-thread", "next", { sendId: "second" });
    const cancelled = queueChannelMessage("group", "old-thread", "drop", { sendId: "cancelled" });
    expect(cancelChannelMessage("group", cancelled.id)).toBe(true);
    journal.closeMessageDb();
    restoreChannelMessages();
    const run = vi.fn();
    drainChannelMessages(() => false, run);
    expect(run).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      groupId: "group", threadId: "old-thread",
      items: [expect.objectContaining({
        id: first.id, text: "continue goal",
        mode: "goal", via: "api", replyToId: "reply", sendId: "first", trigger: { kind: "user", label: "Ada's phone" },
        queuedAt: expect.any(Number),
      })],
    }));
    expect(journal.chatFollowups().find((row) => row.id === first.id)?.status).toBe("dispatching");
    drainChannelMessages(() => false, run);
    expect(run.mock.calls[1][0]).toMatchObject({
      groupId: "group", threadId: "old-thread",
      items: [expect.objectContaining({ id: second.id, mode: "chat", text: "next", queuedAt: expect.any(Number) })],
    });
    await Promise.resolve();
    expect(journal.cancelledChatFollowup("channel", "group", "old-thread", "cancelled")).toBe(true);
  });

  it.each([false, true])("keeps the person's messages ahead of a teammate's and reuses a stopped steered row (restart: %s)", async (restart) => {
    const store = storeFor("bot", "thread");
    const handOn = queueSteeredMessage("bot", "thread", "Nightly note", { peerAsk: { botId: "chief", name: "Chief" } });
    const steered = store.appendMessage("thread", { role: "user", kind: "text", text: "is the PR up?", steered: true });
    // Sent a moment later, while the turn still ran: a runner can be slow enough for the clock to move.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const queued = queueSteeredMessage("bot", "thread", "and the docs?", { sendId: "later", first: true });
    queueSteeredMessage("bot", "thread", steered.text!, { prompt: "is the PR up?\n\n[note]", rowId: steered.id, first: true, queuedAt: steered.at });
    if (restart) {
      journal.closeMessageDb();
      restoreSteeredMessages();
    }
    expect(queuedSteerSnapshot(() => true)).toEqual({ thread: [{ queueId: queued.id, text: "and the docs?" }, { queueId: handOn.id, text: "Nightly note" }] });
    const run = vi.fn();
    const messagesFor = () => store.messages;
    drainSteeredMessages({ ...store, messagesFor }, run);
    // Both are the person's words, so they run as one turn, the stopped one first and as its own row, before the teammate's.
    expect(run.mock.calls[0]?.[2]).toBe("is the PR up?\n\n[note]\n\nand the docs?");
    expect(run.mock.calls[0]?.[4]).toEqual([steered.id, "message-1"]);
    expect(store.messages.map((message) => message.text)).toEqual(["is the PR up?", "and the docs?"]);
    expect(store.messages[1]).toMatchObject({ queueId: queued.id });
    await Promise.resolve();
    drainSteeredMessages({ ...store, messagesFor }, run);
    expect(run.mock.calls[1]?.[2]).toBe("Nightly note");
  });

  it("keeps running a stopped steered row as itself across a restart", () => {
    const store = storeFor("bot", "thread");
    const steered = store.appendMessage("thread", { role: "user", kind: "text", text: "is the PR up?", steered: true });
    queueSteeredMessage("bot", "thread", steered.text!, { prompt: "is the PR up?\n\n[note]", rowId: steered.id, first: true });
    journal.closeMessageDb();
    restoreSteeredMessages();
    const run = vi.fn();
    drainSteeredMessages({ ...store, messagesFor: () => store.messages }, run);
    expect(run.mock.calls[0]?.slice(2, 5)).toEqual(["is the PR up?\n\n[note]", steered, [steered.id]]);
    expect(store.messages).toHaveLength(1);
  });

  it("restores the exact priority order after cancelling a teammate's item", () => {
    const teammate = queueSteeredMessage("bot", "thread", "teammate", { peerAsk: { botId: "chief", name: "Chief" }, queuedAt: 10 });
    const olderPerson = queueSteeredMessage("bot", "thread", "older person", { queuedAt: 20 });
    const priority = queueSteeredMessage("bot", "thread", "priority person", { first: true, queuedAt: 30 });
    cancelSteeredMessage("bot", teammate.id);
    const expected = { thread: [{ queueId: priority.id, text: "priority person" }, { queueId: olderPerson.id, text: "older person" }] };
    expect(queuedSteerSnapshot(() => true)).toEqual(expected);
    journal.closeMessageDb();
    restoreSteeredMessages();
    expect(queuedSteerSnapshot(() => true)).toEqual(expected);
  });

  it("preserves the held queue's order after new priority work arrives and a restart", () => {
    const teammate = queueSteeredMessage("bot", "thread", "teammate", { peerAsk: { botId: "chief", name: "Chief" } });
    const person = queueSteeredMessage("bot", "thread", "person", { first: true });
    const held = holdSteeredQueue("bot", "thread", person.id)!;
    const newer = queueSteeredMessage("bot", "thread", "newer person", { first: true });
    restoreHeldSteeredQueue(held);
    const expected = { thread: [{ queueId: person.id, text: "person" }, { queueId: teammate.id, text: "teammate" }, { queueId: newer.id, text: "newer person" }] };
    expect(queuedSteerSnapshot(() => true)).toEqual(expected);
    journal.closeMessageDb();
    restoreSteeredMessages();
    expect(queuedSteerSnapshot(() => true)).toEqual(expected);
  });

  it("claims only the channel head group, leaving a different sender's work pending on restart", () => {
    const first = queueChannelMessage("group", "channel", "first");
    const second = queueChannelMessage("group", "channel", "second");
    const other = queueChannelMessage("group", "channel", "third", { sender: { name: "Sam" } });
    expect(holdChannelQueue("group", "channel", first.id)).not.toBeNull();
    journal.closeMessageDb();
    restoreChannelMessages();
    expect(journal.chatFollowups()).toMatchObject([
      { id: first.id, status: "dispatching" }, { id: second.id, status: "dispatching" }, { id: other.id, status: "pending" },
    ]);
    const run = vi.fn();
    drainChannelMessages(() => false, run);
    expect(run.mock.calls[0]?.[0].items.map((item: { id: string }) => item.id)).toEqual([other.id]);
  });

  it("leaves the entire queue pending in memory and SQLite if the dispatch claim fails", () => {
    const first = queueSteeredMessage("bot", "thread", "first");
    queueSteeredMessage("bot", "thread", "second");
    const before = journal.chatFollowups();
    const memory = queuedSteerSnapshot(() => true);
    const db = new DatabaseSync(join(DATA_DIR, "messages.db"));
    try {
      db.exec("CREATE TRIGGER reject_claim BEFORE UPDATE OF status ON chat_followups WHEN json_extract(OLD.payload, '$.text') = 'second' BEGIN SELECT RAISE(ABORT, 'claim failed'); END");
      expect(() => holdSteeredQueue("bot", "thread", first.id)).toThrow("claim failed");
      expect(queuedSteerSnapshot(() => true)).toEqual(memory);
      expect(journal.chatFollowups()).toEqual(before);
    } finally {
      db.exec("DROP TRIGGER IF EXISTS reject_claim");
      db.close();
    }
  });

  it("rolls back enqueue and ordering together when a position write fails", () => {
    queueSteeredMessage("bot", "thread", "older person");
    const before = journal.chatFollowups();
    const snapshot = queuedSteerSnapshot(() => true);
    const db = new DatabaseSync(join(DATA_DIR, "messages.db"));
    try {
      db.exec("CREATE TRIGGER reject_queue_position BEFORE UPDATE OF payload ON chat_followups WHEN json_extract(OLD.payload, '$.text') = 'older person' BEGIN SELECT RAISE(ABORT, 'position write failed'); END");
      expect(() => queueSteeredMessage("bot", "thread", "rejected person", { first: true, queuedAt: 0 })).toThrow("position write failed");
      expect(queuedSteerSnapshot(() => true)).toEqual(snapshot);
      expect(journal.chatFollowups()).toEqual(before);
    } finally {
      db.exec("DROP TRIGGER IF EXISTS reject_queue_position");
      db.close();
    }
    journal.closeMessageDb();
    restoreSteeredMessages();
    expect(queuedSteerSnapshot(() => true)).toEqual(snapshot);
  });

  it("does not publish or cancel in memory when its durable write fails", () => {
    const saved = queueSteeredMessage("bot", "thread", "keep");
    const save = vi.spyOn(journal, "saveChatFollowup").mockImplementation(() => { throw new Error("disk full"); });
    expect(() => queueSteeredMessage("bot", "thread", "not accepted")).toThrow("disk full");
    expect(() => queueChannelMessage("group", "channel", "not accepted")).toThrow("disk full");
    save.mockRestore();
    const channel = queueChannelMessage("group", "channel", "keep channel", { sendId: "channel-send" });
    const settle = vi.spyOn(journal, "settleChatFollowups").mockImplementation(() => { throw new Error("disk full"); });
    expect(() => cancelSteeredMessage("bot", saved.id)).toThrow("disk full");
    expect(() => cancelChannelMessage("group", channel.id)).toThrow("disk full");
    expect(queuedSteerSnapshot(() => true)).toEqual({ thread: [{ queueId: saved.id, text: "keep" }] });
    const store = storeFor("bot", "thread");
    const run = vi.fn();
    expect(() => drainSteeredMessages(store, run)).toThrow("disk full");
    expect(() => drainChannelMessages(() => false, run)).toThrow("disk full");
    expect(queuedChannelMessage("group", "channel", "channel-send")?.id).toBe(channel.id);
    expect(store.messages).toEqual([]);
    expect(run).not.toHaveBeenCalled();
    settle.mockRestore();
  });

  it.each([0, 1])("settles only the claimed batch on append failure at %i with no restart replay", (failureAt) => {
    const store = storeFor("bot", "thread");
    const saved = store.appendMessage;
    const failure = new Error("append failed");
    store.appendMessage = (thread, message) => {
      if (store.messages.length === failureAt) throw failure;
      return saved(thread, message);
    };
    const first = queueSteeredMessage("bot", "thread", "first");
    const next = queueSteeredMessage("bot", "thread", "second");
    const after = queueSteeredMessage("bot", "thread", "later", { unattended: true });
    const run = vi.fn();
    expect(() => drainSteeredMessages(store, run)).toThrow(failure);
    expect(run).not.toHaveBeenCalled();
    expect(store.messages.map((m) => m.text)).toEqual(["first"].slice(0, failureAt));
    journal.closeMessageDb();
    restoreSteeredMessages();
    expect(journal.chatFollowups().map(({ id, status }) => [id, status])).toEqual([
      [first.id, "interrupted"], [next.id, "interrupted"], [after.id, "pending"],
    ]);
    expect(queuedSteerSnapshot(() => true)).toEqual({ thread: [{ queueId: after.id, text: "later" }] });
  });

  it.each(["app", "owner"] as const)("keeps separate card and typed messages, %s first, through a restart", (first) => {
    const store = storeFor("bot", "thread");
    const run = vi.fn();
    const sources = first === "app" ? ["card-A", "owner", "card-B", "card-C"] : ["owner", "card-A", "card-B", "card-C"];
    for (const source of sources) {
      for (const word of ["one", "two"]) queueSteeredMessage("bot", "thread", source + word,
        source !== "owner" ? { fromApp: { messageId: source, title: "Test" } } : {});
    }
    journal.closeMessageDb();
    restoreSteeredMessages();
    for (const _ of sources) drainSteeredMessages(store, run);
    expect(run.mock.calls.map(([, , prompt, line]) => [prompt, line.fromApp?.messageId])).toEqual(
      sources.map((s) => [s + "one\n\n" + s + "two", s === "owner" ? undefined : s]));
  });

  it.each([{ unattended: true }, { peerAsk: { botId: "peer", name: "Peer" } }])("keeps app identity with other sender metadata %j", (sender) => {
    const store = storeFor("bot", "thread");
    const run = vi.fn();
    queueSteeredMessage("bot", "thread", "card", { ...sender, fromApp: { messageId: "app", title: "App" } });
    queueSteeredMessage("bot", "thread", "next", sender);
    drainSteeredMessages(store, run);
    expect(run.mock.calls[0]?.[2]).toBe("card");
    expect(queuedSteerSnapshot(() => true).thread.map(item => item.text)).toEqual(["next"]);
  });

  it("never restores a claim whose dispatch may have started", async () => {
    const bot = queueSteeredMessage("bot", "thread", "possibly executed");
    const channel = queueChannelMessage("group", "channel", "possibly executed");
    expect(() => drainSteeredMessages(storeFor("bot", "thread"), () => { throw new Error("lost dispatch"); })).toThrow();
    drainChannelMessages(() => false, () => Promise.reject(new Error("lost channel dispatch")));
    await Promise.resolve();
    journal.closeMessageDb();
    restoreSteeredMessages();
    restoreChannelMessages();
    const run = vi.fn();
    drainSteeredMessages(storeFor("bot", "thread"), run);
    drainChannelMessages(() => false, run);
    expect(run).not.toHaveBeenCalled();
    expect(journal.chatFollowups()).toEqual([
      expect.objectContaining({ id: bot.id, status: "interrupted" }),
      expect.objectContaining({ id: channel.id, status: "interrupted" }),
    ]);
  });

  it("deleting a thread deletes pending work and cancellation tombstones", () => {
    queueSteeredMessage("bot", "thread", "pending");
    const cancelled = queueChannelMessage("group", "thread", "cancelled", { sendId: "old-id" });
    cancelChannelMessage("group", cancelled.id);
    journal.deleteThread("thread");
    journal.closeMessageDb();
    restoreSteeredMessages();
    restoreChannelMessages();
    expect(journal.chatFollowups()).toEqual([]);
    expect(queuedSteerSnapshot(() => true)).toEqual({});
    const run = vi.fn();
    drainChannelMessages(() => false, run);
    expect(run).not.toHaveBeenCalled();
  });
});
