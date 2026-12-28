import type { GroupTask } from "../shared/wire.ts";
import type { GroupRecord } from "./store.ts";

export type GroupTaskPatch = Partial<Pick<GroupTask, "title" | "pinned">> & {
  turnTimeoutMinutes?: number | null;
  closed?: boolean;
};

export function mirrorActiveGroupTask(group: GroupRecord, task: GroupTask): void {
  Object.assign(group, { threadId: task.threadId, pinnedCwd: task.pinnedCwd, pinnedMessageId: task.pinnedMessageId });
}

export function applyGroupTaskPatch(task: GroupTask, patch: GroupTaskPatch, defaultTitle: string): void {
  if (patch.title !== undefined) task.title = patch.title.trim().slice(0, 80) || defaultTitle;
  if (patch.pinned) task.pinned = true;
  else if (patch.pinned === false) delete task.pinned;
  if (patch.turnTimeoutMinutes === null) delete task.turnTimeoutMinutes;
  else if (patch.turnTimeoutMinutes !== undefined) task.turnTimeoutMinutes = patch.turnTimeoutMinutes;
  if (patch.closed) task.closedAt ??= Date.now();
  else if (patch.closed === false) delete task.closedAt;
}

export const CLOSED_ROOM_THREAD = "This room thread is closed. Reopen it before sending a message.";

export function roomThreadClosed(group: Pick<GroupRecord, "tasks" | "threadId">, threadId = group.threadId): boolean {
  return group.tasks?.some(task => task.threadId === threadId && task.closedAt !== undefined) ?? false;
}

export class ClosedRoomThreads {
  private readonly closed = new Set<string>();

  remember(task: GroupTask): void {
    if (task.closedAt !== undefined) this.closed.add(task.threadId);
    else this.forget(task.threadId);
  }

  forget(threadId: string): void {
    this.closed.delete(threadId);
  }

  assertWritable(threadId: string): void {
    if (this.closed.has(threadId)) throw Object.assign(new Error(CLOSED_ROOM_THREAD), { status: 409 });
  }
}
