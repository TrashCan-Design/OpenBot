import { expect, it } from "vitest";
import type { AppState, Bot, Group } from "@/state/store";
import { chatAction, currentChat, emptyHistory, observeChat } from "./chat-history";

const tasks = ["a", "b", "c"].map(threadId => ({ threadId, title: threadId, createdAt: 1 }));
const bot = (threadId: string, extra: Partial<Bot> = {}) => ({ id: "bot", threadId, tasks, ...extra }) as Bot;
const state = (current: Bot, rooms: Group[] = []) => ({
  bots: [current], groups: rooms, selectedId: current.id, deletingBots: {}, activeView: "chat",
}) satisfies Pick<AppState, "bots" | "groups" | "selectedId" | "deletingBots" | "activeView">;
const history = () => ["a", "b", "c"].reduce((record, id) => observeChat(record, state(bot(id)), "one"), emptyHistory);

it("skips deleted conversations, preserves Forward on Back, and drops Forward on a new selection", () => {
  const full = history();
  const pruned = observeChat(full, state(bot("c", { tasks: tasks.filter(t => t.threadId !== "b") })), "one");
  expect(pruned.entries.map(entry => entry.threadId)).toEqual(["a", "c"]);
  expect(pruned.index).toBe(1);
  const previous = observeChat(pruned, state(bot("a")), "one", pruned.entries[0]);
  expect(previous.index).toBe(0);
  expect(previous.entries[1]?.threadId).toBe("c");
  const next = observeChat(previous, state(bot("b")), "one");
  expect(next.entries.map(entry => entry.threadId)).toEqual(["a", "b"]);
  expect(observeChat(next, state(bot("b")), "one")).toBe(next);
});

it("keeps in-progress navigation out of history and records no drafts, messages, model or names", () => {
  const full = history();
  const inFlight = state(bot("c", { switchingTo: "b", name: "Private", messages: [] }));
  expect(observeChat(full, inFlight, "one", full.entries[1])).toBe(full);
  expect(observeChat(full, state(bot("b", { awaitingThreadSnapshot: true })), "one")).toBe(full);
  expect(observeChat(full, { ...inFlight, activeView: "files" }, "one")).toBe(full);
  expect(full.entries[2]).toEqual({ id: "bot", kind: "bot", threadId: "c" });
});

it("trims history to the newest 50 locations and forgets it on a disconnect or identity change", () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ threadId: String(i), title: "", createdAt: i }));
  const full = many.reduce((record, item) => observeChat(record, state(bot(item.threadId, { tasks: many })), "one"), emptyHistory);
  expect(full.entries).toHaveLength(50);
  expect(full.entries[0].threadId).toBe("10");
  expect(full.index).toBe(49);
  expect(observeChat(full, state(bot("a")), null)).toBe(emptyHistory);
  expect(observeChat(full, state(bot("a")), "two").entries.map(entry => entry.threadId)).toEqual(["a"]);
});

it("rechecks the exact owner, thread and grant at navigation, including a stale current thread", () => {
  const room = { id: "room", tasks, threadId: "a" } as Group;
  const entry = history().entries[0];
  expect(chatAction(state(bot("b"), [room]), entry)).toEqual({ type: "switchTask", botId: "bot", threadId: "a" });
  expect(chatAction(state(bot("a"), [room]), { ...entry, kind: "group", id: "room", threadId: "b" }))
    .toEqual({ type: "switchGroupTask", groupId: "room", threadId: "b" });
  expect(chatAction(state(bot("a")), { ...entry, kind: "group" })).toBeUndefined();
  for (const patch of [{ hidden: true }, { yourAccess: "none" as const }, { tasks: tasks.slice(1) }]) {
    const after = state(bot("a", patch), [room]);
    expect(chatAction(after, entry)).toBeUndefined();
    expect(currentChat(after)).toBeUndefined();
  }
  expect(chatAction({ ...state(bot("a")), deletingBots: { bot: true } }, entry)).toBeUndefined();
  const restricted = observeChat(history(), state(bot("c", { yourAccess: "view" })), "one");
  expect(restricted.entries).toEqual([{ ...entry, threadId: "c", access: "view" }]);
});
