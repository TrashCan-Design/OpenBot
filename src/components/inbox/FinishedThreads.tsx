import { useState } from "react";
import { CheckCircle2, ChevronRight, Pin } from "lucide-react";
import { useStore, type AppState, type Task } from "@/state/store";
import { navigableBot, navigableTask, type ChatLocation } from "@/lib/chat-history";
import { roomThreadWorking } from "@/lib/room-threads";
import { localizedTaskTitle } from "@/lib/task-title";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/cn";
import { isArchived, isSnoozed, threadRecency, threadUpdatedLabel, useRelativeNow } from "../SidebarThreadRow";
import { useChatNavigation } from "../ChatNavigation";

interface FinishedThread {
  target: ChatLocation;
  name: string;
  task: Task;
}

function started(task: Task) {
  return (task.updatedAt ?? 0) > task.createdAt || Boolean(task.lastReadMessageId);
}

export function finishedThreads({ bots, groups, pendingQueued, deletingBots }: Pick<AppState, "bots" | "groups" | "pendingQueued" | "deletingBots">) {
  const rows: FinishedThread[] = [];
  for (const bot of bots) {
    if (!navigableBot(bot) || deletingBots[bot.id]) continue;
    for (const task of bot.tasks ?? []) {
      if (!navigableTask(task) || task.inbox || task.openAsks || isArchived(task) || isSnoozed(task) || !started(task)) continue;
      if (task.unread || task.busy || task.waitingForTeammates || pendingQueued[task.threadId]?.length) continue;
      if (task.activity && task.activity !== "idle") continue;
      if (task.threadId === bot.threadId && (bot.busy || bot.waitingForTeammates ||
        (bot.activity && bot.activity !== "idle") || (bot.unread && task.unread === undefined))) continue;
      rows.push({ name: bot.name, task, target: { kind: "bot", id: bot.id, threadId: task.threadId, access: bot.yourAccess } });
    }
  }
  for (const group of groups) {
    if (group.dm || group.unread) continue;
    const pending = new Set(group.queue?.map(entry => entry.threadId));
    for (const messages of Object.values(group.heldMessages ?? {})) {
      for (const message of messages) pending.add(message.threadId);
    }
    for (const task of group.tasks ?? []) {
      const { threadId } = task;
      if (!started(task) && !(threadId === group.threadId && group.lastReadMessageId)) continue;
      if (roomThreadWorking(group, threadId) || pending.has(threadId) || pendingQueued[threadId]?.length) continue;
      rows.push({ name: group.name, task, target: { kind: "group", id: group.id, threadId } });
    }
  }
  return rows.sort((a, b) => threadRecency(b.task) - threadRecency(a.task)).slice(0, 10);
}

export function FinishedThreads({ onOpen }: { onOpen?: () => void }) {
  const { state } = useStore();
  const nav = useChatNavigation();
  const [expanded, setExpanded] = useState(false);
  const now = useRelativeNow();
  if (!nav || !state.connected || !state.hydrated) return null;
  const rows = finishedThreads(state);
  if (!rows.length) return null;
  return <section className="mt-1 border-t border-hairline/40 pt-1" data-completed-work="">
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded((open) => !open)}
      className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[13px] font-medium text-ink-secondary hover:bg-menu-hover">
      <ChevronRight size={14} aria-hidden="true" className={cn(expanded && "rotate-90")} />
      {t("inbox.finishedThreads")}
    </button>
    {expanded && rows.map(({ name, task, target }) => {
      const Icon = task.pinned ? Pin : CheckCircle2;
      return <button key={`${target.kind}:${target.id}:${task.threadId}`} type="button" onMouseDown={(event) => event.preventDefault()}
        onClick={() => { if (nav.open(target)) onOpen?.(); }}
        className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] text-ink hover:bg-menu-hover">
        <Icon size={15} aria-hidden="true" className="shrink-0 text-ink-secondary" />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{localizedTaskTitle(task.title || t("task.newShort"))}</span>
          <span className="block truncate text-[11px] text-ink-secondary">{name} · {threadUpdatedLabel(threadRecency(task), now)}</span>
        </span>
      </button>;
    })}
  </section>;
}
