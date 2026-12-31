import type { Action, AppState, Bot, Task } from "@/state/store";
import { teamChats } from "@/state/team-chats";

type ChatState = Pick<AppState, "bots" | "groups" | "activeView" | "selectedId" | "deletingBots">;
export interface ChatLocation {
  kind: "bot" | "group";
  id: string;
  threadId: string;
  access?: string;
}

export interface ChatHistory {
  scope: string | null;
  entries: ChatLocation[];
  index: number;
}

export const emptyHistory: ChatHistory = { scope: null, entries: [], index: -1 };
const sameChat = (a: ChatLocation | undefined, b: ChatLocation) =>
  a?.kind === b.kind && a.id === b.id && a.threadId === b.threadId && a.access === b.access;

export function navigableBot(bot: Pick<Bot, "hidden" | "movedTo" | "yourAccess">) {
  return !bot.hidden && !bot.movedTo && bot.yourAccess !== "none";
}

export function navigableTask(task: Task) {
  if (task.routineRunId) return false;
  if (!task.private || task.inbox) return true;
  const team = teamChats();
  return team?.member === true || team?.opened?.includes(task.threadId) === true;
}

function visibleBot(state: ChatState, id: string) {
  if (state.deletingBots[id]) return;
  return state.bots.find((bot) => bot.id === id && navigableBot(bot));
}

function hasThread(owner: { threadId: string; tasks?: Task[] }, threadId: string) {
  if (!owner.tasks) return owner.threadId === threadId;
  const task = owner.tasks.find((item) => item.threadId === threadId);
  return task && navigableTask(task);
}

export function currentChat(state: ChatState): ChatLocation | undefined {
  if (state.activeView !== "chat") return;
  const id = state.selectedId;
  const group = state.groups.find((owner) => owner.id === id);
  if (group && hasThread(group, group.threadId)) return { kind: "group", id, threadId: group.threadId };
  const bot = visibleBot(state, id);
  if (bot && !bot.switchingTo && !bot.awaitingThreadSnapshot && hasThread(bot, bot.threadId)) {
    return { kind: "bot", id, threadId: bot.threadId, access: bot.yourAccess };
  }
}

export function chatAction(state: ChatState, target: ChatLocation): Action | undefined {
  const { kind, id, threadId } = target;
  const owner = kind === "group" ? state.groups.find((room) => room.id === id) : visibleBot(state, id);
  if (!owner || ("yourAccess" in owner ? owner.yourAccess : undefined) !== target.access || !hasThread(owner, threadId)) return;
  if (owner.threadId === threadId) return { type: "select", id };
  return kind === "group" ? { type: "switchGroupTask", groupId: id, threadId } : { type: "switchTask", botId: id, threadId };
}

export function observeChat(history: ChatHistory, state: ChatState, scope: string | null, requested?: ChatLocation): ChatHistory {
  if (scope === null) return emptyHistory;
  const current = currentChat(state);
  if (history.scope !== scope) return { scope, entries: current ? [current] : [], index: current ? 0 : -1 };
  const entries: ChatLocation[] = [];
  let index = -1;
  for (const [i, entry] of history.entries.entries()) {
    if (!chatAction(state, entry)) continue;
    if (!sameChat(entries.at(-1), entry)) entries.push(entry);
    if (i <= history.index) index = entries.length - 1;
  }
  if (!current || sameChat(entries[index], current)) {
    return entries.length === history.entries.length ? history : { scope, entries, index };
  }
  if (requested && sameChat(requested, current)) {
    const destination = entries.indexOf(requested);
    if (destination >= 0) return { scope, entries, index: destination };
  }
  const next = [...entries.slice(0, index + 1), current].slice(-50);
  return { scope, entries: next, index: next.length - 1 };
}
