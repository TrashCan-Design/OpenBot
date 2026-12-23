export interface AcpToolDeadline {
  timeoutMs: number;
  resetOnProgress?: boolean;
  message: string;
}

export class AcpToolDeadlines {
  private readonly timers = new Map<string, { timer: ReturnType<typeof setTimeout>; resetOnProgress: boolean }>();
  private readonly pending = new Map<string, AcpToolDeadline>();
  private closed = false;

  private readonly deadline: (update: Record<string, unknown>) => AcpToolDeadline | null;
  private readonly expired: (message: string) => void;

  constructor(deadline: (update: Record<string, unknown>) => AcpToolDeadline | null, expired: (message: string) => void) {
    this.deadline = deadline;
    this.expired = expired;
  }

  private progress() {
    for (const { timer, resetOnProgress } of this.timers.values()) if (resetOnProgress) timer.refresh();
  }

  update(update: Record<string, unknown>): void {
    if (this.closed) return;
    if (update.sessionUpdate === "agent_message_chunk" && this.timers.size) {
      const content = update.content as { type?: unknown; text?: unknown } | undefined;
      if (content?.type === "text" && typeof content.text === "string" && content.text.trim()) this.progress();
      return;
    }
    if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return;
    const id = update.toolCallId;
    if (typeof id !== "string" || !id) return;
    if (update.status === "completed" || update.status === "failed") {
      const active = this.timers.get(id);
      if (active) clearTimeout(active.timer);
      this.timers.delete(id);
      this.pending.delete(id);
      if (update.status === "completed") this.progress();
      return;
    }
    if (update.status === "pending") {
      const deadline = this.deadline(update);
      if (deadline) this.pending.set(id, deadline);
      return;
    }
    if (this.timers.has(id) || (update.status !== "in_progress" && !(update.sessionUpdate === "tool_call" && update.status == null))) return;
    const deadline = this.deadline(update) ?? this.pending.get(id);
    this.pending.delete(id);
    if (!deadline || !Number.isFinite(deadline.timeoutMs) || deadline.timeoutMs <= 0) return;
    const timer = setTimeout(() => {
      this.close();
      this.expired(deadline.message);
    }, deadline.timeoutMs);
    timer.unref?.();
    this.timers.set(id, { timer, resetOnProgress: deadline.resetOnProgress === true });
  }

  close(): void {
    this.closed = true;
    for (const { timer } of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.pending.clear();
  }
}
