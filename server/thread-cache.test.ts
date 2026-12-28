import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DATA_DIR } from "./config.ts";
import type { ModelSelection } from "./contracts.ts";
import { closeMessageDb } from "./message-db.ts";
import { Store } from "./store.ts";
import { THREAD_IDLE_MS, ThreadCache } from "./thread-cache.ts";

const selection = (): ModelSelection => ({ instanceId: "claude", model: "claude-sonnet-5" });

describe("bounded transcript cache", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("evicts the least recently used idle conversation and retires the sweep timer when empty", () => {
    const busy = new Set(["active"]);
    const cache = new ThreadCache(() => busy, { idleEntries: 2, idleBytes: 1024 });
    const load = (id: string) => cache.load(id, { messages: [], activeLeafId: null });
    const active = load("active"), recent = load("recent");
    load("older");
    expect(cache.get("recent")).toBe(recent);
    load("new");
    expect(cache.get("older")).toBeUndefined();
    expect(cache.get("recent")).toBe(recent);
    expect(cache.size).toBe(3);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(THREAD_IDLE_MS);
    expect(cache.size).toBe(1);
    expect(cache.get("active")).toBe(active);
    busy.clear();
    vi.advanceTimersByTime(THREAD_IDLE_MS);
    expect(cache.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("counts payload bytes and rechecks edits without dropping busy messages", () => {
    const busy = new Set(["active"]);
    const cache = new ThreadCache(() => busy, { idleEntries: 25, idleBytes: 300 });
    const message = { role: "user" as const, kind: "text" as const, text: "あ".repeat(200), id: "line", at: 1 };
    cache.load("active", { messages: [message], activeLeafId: null });
    const recent = cache.load("recent", { messages: [], activeLeafId: null });
    cache.load("oversized", { messages: [message], activeLeafId: null });
    expect(cache.get("oversized")).toBeUndefined();
    expect(cache.get("recent")).toBe(recent);
    expect(cache.get("active")?.activeLeafId).toBe("line");
    const growing = cache.load("growing", { messages: [], activeLeafId: null });
    growing.messages.push(message);
    vi.advanceTimersByTime(60_000);
    expect(cache.get("growing")).toBeUndefined();
    busy.clear();
    vi.advanceTimersByTime(60_000);
    expect(cache.get("active")).toBeUndefined();
    expect(cache.size).toBe(1);
    cache.dispose();
  });

  it("keeps unconfigured caches lazy and supports explicit teardown of a live timer", () => {
    const ordinary = new ThreadCache(() => new Set());
    ordinary.load("one", { messages: [], activeLeafId: null });
    vi.advanceTimersByTime(THREAD_IDLE_MS);
    expect(ordinary.size).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    const limited = new ThreadCache(() => new Set(), { idleEntries: 4, idleBytes: 1024 });
    limited.load("one", { messages: [], activeLeafId: null });
    limited.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("Store message cache", () => {
  let now: number;

  beforeEach(() => {
    rmSync(DATA_DIR, { recursive: true, force: true });
    now = Date.UTC(2026, 9, 1, 9);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
  });

  afterEach(() => {
    vi.useRealTimers();
    closeMessageDb();
    rmSync(DATA_DIR, { recursive: true, force: true });
  });

  const later = (ms: number) => {
    now += ms;
    vi.setSystemTime(now);
  };

  it.runIf(process.platform === "linux")("reloads the same branch when the lightweight cache fills", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.stubEnv("OPENBOT_LIGHTWEIGHT", "1");
    try {
      const store = new Store(selection);
      const bot = store.createBot({ name: "Branches" });
      const first = store.appendMessage(bot.threadId, { role: "user", kind: "text", text: "first" });
      store.appendMessage(bot.threadId, { role: "bot", kind: "text", text: "reply" });
      store.branchMessage(bot.threadId, first.id, "edited");
      const before = store.messagesFor(bot.threadId);
      const path = structuredClone(store.activePath(bot.threadId));
      const leaf = store.activeLeaf(bot.threadId);
      for (let i = 0; i < 25; i++) store.messagesFor(store.createTask(bot.id, String(i), false)!.threadId);
      const after = store.messagesFor(bot.threadId);
      expect(after).not.toBe(before);
      expect(after).toEqual(before);
      expect(store.activePath(bot.threadId)).toEqual(path);
      expect(store.activeLeaf(bot.threadId)).toBe(leaf);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("lets an idle conversation go and reloads it unchanged", () => {
    const store = new Store(selection);
    const bot = store.createBot({ name: "Idle" });
    const other = store.createTask(bot.id, "Other", false)!;
    const first = store.appendMessage(bot.threadId, { role: "user", kind: "text", text: "first" });
    const reply = store.appendMessage(bot.threadId, { role: "bot", kind: "text", text: "reply" });
    store.patchMessage(bot.threadId, reply.id, { text: "edited reply" });
    store.branchMessage(bot.threadId, first.id, "second try");
    for (let i = 0; i < 5; i++) store.appendMessage(bot.threadId, { role: "bot", kind: "screen", png: `frame-${i}`, mime: "image/png" });
    const before = store.messagesFor(bot.threadId);
    const snapshot = structuredClone({ messages: before, leaf: store.activeLeaf(bot.threadId), path: store.activePath(bot.threadId) });

    later(THREAD_IDLE_MS + 1);
    store.messagesFor(other.threadId);

    const after = store.messagesFor(bot.threadId);
    expect(after).not.toBe(before);
    expect({ messages: after, leaf: store.activeLeaf(bot.threadId), path: store.activePath(bot.threadId) }).toEqual(snapshot);
  });

  it("keeps a conversation someone used within the idle window", () => {
    const store = new Store(selection);
    const bot = store.createBot({ name: "Recent" });
    const other = store.createTask(bot.id, "Other", false)!;
    store.appendMessage(bot.threadId, { role: "user", kind: "text", text: "hello" });
    const before = store.messagesFor(bot.threadId);

    later(THREAD_IDLE_MS / 2);
    store.messagesFor(bot.threadId);
    later(THREAD_IDLE_MS / 2 + 1);
    store.messagesFor(other.threadId);

    expect(store.messagesFor(bot.threadId)).toBe(before);
  });

  it("keeps a conversation whose turn is still running, however long it is quiet", () => {
    const store = new Store(selection);
    const bot = store.createBot({ name: "Busy" });
    const other = store.createTask(bot.id, "Other", false)!;
    const room = store.createGroup("Room", [bot.id]);
    store.appendMessage(bot.threadId, { role: "user", kind: "text", text: "long job" });
    store.appendMessage(room.threadId, { role: "user", kind: "text", text: "room job" });
    store.setTaskActivity(bot.id, bot.threadId, "working");
    store.patchGroup(room.id, { busyBotId: bot.id });
    const direct = store.messagesFor(bot.threadId);
    const roomLines = store.messagesFor(room.threadId);

    later(THREAD_IDLE_MS * 3);
    store.messagesFor(other.threadId);

    expect(store.messagesFor(bot.threadId)).toBe(direct);
    expect(store.messagesFor(room.threadId)).toBe(roomLines);
  });

  it("writes that land after a reload are kept", () => {
    const store = new Store(selection);
    const bot = store.createBot({ name: "Writer" });
    const other = store.createTask(bot.id, "Other", false)!;
    store.appendMessage(bot.threadId, { role: "user", kind: "text", text: "before" });

    later(THREAD_IDLE_MS + 1);
    store.messagesFor(other.threadId);
    const added = store.appendMessage(bot.threadId, { role: "bot", kind: "text", text: "after" });

    expect(store.messagesFor(bot.threadId).map((message) => message.text)).toEqual(
      new Store(selection).messagesFor(bot.threadId).map((message) => message.text),
    );
    expect(store.activeLeaf(bot.threadId)).toBe(added.id);
  });
});
