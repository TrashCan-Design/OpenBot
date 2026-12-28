import { expect, it } from "vitest";
import type { Bot, Group, Task } from "@/state/store";
import { finishedThreads } from "./FinishedThreads";

const task = (threadId: string, extra: Partial<Task> = {}): Task => ({ threadId, title: threadId, createdAt: 1, updatedAt: 2, ...extra });
const bot = (tasks: Task[], extra: Partial<Bot> = {}) => ({ id: "bot", threadId: "a", name: "Maple", tasks, ...extra }) as Bot;
const empty = { bots: [], groups: [], deletingBots: {}, pendingQueued: {} };

it("keeps only idle, visible, read work and preserves pin, unread and queue state", () => {
  const tasks = [task("a", { pinned: true }), task("b", { unread: true }), task("c", { busy: true }),
    task("d", { activity: "waiting-on-you" }), task("e", { archivedAt: 0 }), task("f", { routineRunId: "routine" }),
    task("g", { waitingForTeammates: true }), task("h", { snoozedUntil: 0 }), task("i", { updatedAt: 1 }),
    task("j"), task("k", { inbox: true, openAsks: 1 }), task("l", { private: true }),
    task("m", { updatedAt: 4 }), task("n", { openAsks: 2 })];
  const data = { ...empty, bots: [bot(tasks)], pendingQueued: { j: [{ queueId: "q", text: "queued" }] } };
  const before = structuredClone(data);
  const rows = finishedThreads(data);
  expect(rows.map(row => row.task.threadId)).toEqual(["m", "a"]);
  expect(rows[1].task.pinned).toBe(true);
  expect(data).toEqual(before);
  expect(finishedThreads({ ...data, deletingBots: { bot: true } })).toHaveLength(0);
  expect(finishedThreads({ ...data, bots: [bot(tasks, { hidden: true })] })).toHaveLength(0);
  expect(finishedThreads({ ...data, bots: [bot(tasks, { yourAccess: "none" })] })).toHaveLength(0);
});

it("excludes held, queued and active room work without suppressing other conversations", () => {
  const room: Group = {
    defaultResponder: { kind: "mentions" }, bulletin: "", unread: false, createdAt: 1, messages: [],
    id: "room", name: "Office", threadId: "first", tasks: [task("first"), task("second"), task("third"),
      { ...task("fourth"), busyBotId: "bot" }, task("fifth")], memberIds: ["bot"],
    heldMessages: { bot: [{ threadId: "first", messageId: "held" }] },
    queue: [{ threadId: "second", botId: "bot", state: "queued", position: 1, of: 1 },
      { threadId: "fifth", botId: "bot", state: "running", position: 1, of: 1 }],
  };
  expect(finishedThreads({ ...empty, groups: [room] }).map(row => row.task.threadId)).toEqual(["third"]);
  expect(finishedThreads({ ...empty, groups: [{ ...room, dm: true }, { ...room, unread: true }] })).toHaveLength(0);
});

it("limits results to ten conversations by last activity", () => {
  const tasks = Array.from({ length: 20 }, (_, i) => task(String(i), { updatedAt: i + 2 }));
  expect(finishedThreads({ ...empty, bots: [bot(tasks)] }).map(row => row.task.threadId)).toEqual(tasks.slice(10).reverse().map(t => t.threadId));
});
