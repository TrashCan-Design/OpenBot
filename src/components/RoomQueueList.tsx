import { t } from "@/lib/i18n";
import { navigableBot } from "@/lib/chat-history";
import { queuedMemberBusyElsewhere, roomQueueLabel, roomThreadQueue } from "@/lib/room-threads";
import { useStore, type Bot, type Group, type Message } from "@/state/store";
import type { RoomQueueEntry } from "../../shared/wire";

function queueTitle(entry: RoomQueueEntry, group: Group, members: Bot[], groups: Group[]) {
  const visible = (botId: string) => members.find((member) => member.id === botId && navigableBot(member));
  const bot = visible(entry.botId);
  const busy = bot && !entry.waitingForBotId ? queuedMemberBusyElsewhere(group, groups, bot) : undefined;
  return t("room.queue.member", {
    name: bot?.name ?? t("sidebar.preview.aBot"),
    status: roomQueueLabel(entry, (id) => visible(id)?.name, busy),
  });
}

export function RoomQueueList({ group, members }: { group: Group; members: Bot[] }) {
  const { state } = useStore();
  const queued = roomThreadQueue(group, group.threadId);
  if (!queued.length) return null;
  return (
    <ul data-testid="room-queue" className="flex flex-col gap-0.5 pl-12 text-[13px] text-ink-secondary">
      {queued.map((entry) => (
        <li key={`${entry.botId}:${entry.position}`}>
          {queueTitle(entry, group, members, state.groups)}
        </li>
      ))}
    </ul>
  );
}

export function roomMemberQueueTitle(group: Group, members: Bot[], bot: Bot, groups: Group[]): string | undefined {
  const entry = roomThreadQueue(group, group.threadId).find((candidate) => candidate.botId === bot.id);
  return entry ? queueTitle(entry, group, members, groups) : undefined;
}

export function RoutedByLine({ routedBy }: { routedBy: NonNullable<Message["routedBy"]> }) {
  const percent = Math.round(Math.min(1, Math.max(0, routedBy.probability)) * 100);
  return (
    <div data-testid="routed-by" className="mt-1 px-1 text-[11px] text-ink-secondary">
      {t(routedBy.provider === "openrouter" ? "room.routedBy.openrouter" : routedBy.provider === "workersai" ? "room.routedBy.workersai" : "room.routedBy", { percent: String(percent) })}
    </div>
  );
}
