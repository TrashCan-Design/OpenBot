import { ChevronRight, MessagesSquare } from "lucide-react";
import { openThread, useStore, type Message } from "@/state/store";
import { useShowThreads } from "@/lib/thread-preferences";
import { navigableBot } from "@/lib/chat-history";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/cn";
import { BotAvatar } from "./Avatar";
import { HandoffReply } from "./HandoffReply";
import { attentionRowStatus } from "./SidebarBotActivity";

export function ThreadChip({ message }: { message: Message }) {
  const { state, dispatch } = useStore();
  const showThreads = useShowThreads();
  const ref = message.threadRef;
  const tool = message.tool;
  if (!ref || !tool) return null;
  const bot = state.bots.find((candidate) => candidate.id === ref.botId && navigableBot(candidate) && !state.deletingBots[candidate.id]);
  const task = bot?.tasks?.find((candidate) => candidate.threadId === ref.threadId);
  const activity = task?.openedBy && task.openedBy.botId === message.from?.botId && !task.private &&
    !task.routineRunId && !task.closedBy && task.archivedAt === undefined && tool.ok === true && message.roomRequest?.phase !== "result"
    ? attentionRowStatus({ ...task, queued: Boolean(state.pendingQueued[ref.threadId]?.length), unread: false }) : undefined;
  const status = bot && activity?.active ? t("chat.handoffNow", { name: bot.name, status: activity.label }) : null;
  const direct = message.sentDirectly;
  const label = !direct ? tool.name
    : direct.room ? t("chat.sentDirectlyNotInRoom", { name: direct.name, room: direct.room }) : t("chat.sentDirectly", { name: direct.name });
  return (
    <HandoffReply message={message}>
      <button
        type="button"
        data-thread-chip={ref.threadId}
        onClick={() => openThread(dispatch, ref, state, showThreads)}
        title={t("chat.openThread", { title: ref.title })}
        className={cn("ui-pill", tool.ok === false && "text-danger")}
      >
        {bot ? <BotAvatar bot={bot} state="happy" size={16} animated={false} /> : <MessagesSquare size={13} aria-hidden="true" />}
        <span className="max-w-[480px] min-w-0">
          <span className="block truncate">{label}</span>
          {status && <span data-handoff-status title={status} className="block truncate text-[11px] text-ink-secondary">{status}</span>}
        </span>
        <ChevronRight size={13} />
      </button>
    </HandoffReply>
  );
}
