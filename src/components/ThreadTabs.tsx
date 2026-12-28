import { useLayoutEffect, useRef } from "react";
import { Loader2, Pin } from "lucide-react";
import type { Bot, Task } from "@/state/store";
import { cn } from "@/lib/cn";
import { navigableBot, navigableTask } from "@/lib/chat-history";
import { t } from "@/lib/i18n";
import { localizedTaskTitle } from "@/lib/task-title";
import { isArchived, isSnoozed, orderedThreadList, useSnoozeExpiry } from "./SidebarThreadRow";
import { useChatNavigation } from "./ChatNavigation";

function tabbed(task: Task, active: string) {
  return navigableTask(task) && (task.threadId === active || task.pinned ||
    (!task.openedBy && !task.closedBy && !isArchived(task) && !isSnoozed(task)));
}

export function hasThreadTabs(bot: Bot) {
  return navigableBot(bot) && bot.tasks?.some((task) => task.threadId !== bot.threadId && tabbed(task, bot.threadId)) === true;
}

export function ThreadTabs({ bot }: { bot: Bot }) {
  const nav = useChatNavigation();
  return nav?.tabs.has(bot.id) && navigableBot(bot) ? <OpenThreadTabs bot={bot} /> : null;
}

function OpenThreadTabs({ bot }: { bot: Bot }) {
  const nav = useChatNavigation();
  const container = useRef<HTMLDivElement>(null);
  const active = bot.switchingTo ?? bot.threadId;
  const tasks = bot.tasks ?? [];
  useSnoozeExpiry(tasks);
  const tabs = orderedThreadList(tasks.filter((task) => tabbed(task, active)));
  useLayoutEffect(() => {
    const row = container.current;
    const tab = row?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!row || !tab) return;
    const bounds = row.getBoundingClientRect();
    const selected = tab.getBoundingClientRect();
    if (selected.left < bounds.left) row.scrollLeft += selected.left - bounds.left;
    else if (selected.right > bounds.right) row.scrollLeft += selected.right - bounds.right;
  }, [active, tasks]);
  if (tabs.length < 2 || !tabs.some(task => task.threadId === active)) return null;
  return <div ref={container} role="navigation" aria-label={t("task.list")} data-thread-tabs=""
    className="flex shrink-0 gap-1 overflow-x-auto border-b border-hairline/40 px-3 py-1">
    {tabs.map((task) => {
      const selected = task.threadId === active;
      const title = localizedTaskTitle(task.title || t("task.newShort"));
      const working = task.busy || task.activity === "working";
      return <button key={task.threadId} type="button" title={title} aria-current={selected ? "page" : undefined}
        disabled={Boolean(bot.switchingTo)} onMouseDown={(event) => event.preventDefault()}
        onClick={() => !selected && nav?.open({ kind: "bot", id: bot.id, threadId: task.threadId, access: bot.yourAccess })}
        className={cn("flex max-w-48 shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] hover:bg-raised",
          selected ? "bg-raised font-medium text-ink" : "text-ink-secondary")}>
        {task.pinned && <Pin size={12} aria-hidden="true" className="shrink-0" />}
        <span className="truncate">{title}</span>
        {working && <Loader2 size={12} aria-label={t("chat.activity.working")} className="shrink-0 animate-spin text-success" />}
        {task.unread && <span className="size-1.5 shrink-0 rounded-full bg-accent"><span className="sr-only">{t("task.unread")}</span></span>}
      </button>;
    })}
  </div>;
}
