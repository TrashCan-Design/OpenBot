export interface AcpToolDeadline {
  timeoutMs: number;
  message: string;
}

export class AcpToolDeadlines {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pending = new Map<string, AcpToolDeadline>();
  private closed = false;

  private readonly deadline: (update: Record<string, unknown>) => AcpToolDeadline | null;
  private readonly expired: (message: string) => void;

  constructor(deadline: (update: Record<string, unknown>) => AcpToolDeadline | null, expired: (message: string) => void) {
    this.deadline = deadline;
    this.expired = expired;
  }

  update(update: Record<string, unknown>): void {
    if (this.closed || !["tool_call", "tool_call_update"].includes(String(update.sessionUpdate))) return;
    const id = update.toolCallId;
    if (typeof id !== "string" || !id) return;
    if (update.status === "completed" || update.status === "failed") {
      const timer = this.timers.get(id);
      if (timer) clearTimeout(timer);
      this.timers.delete(id);
      this.pending.delete(id);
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
    this.timers.set(id, timer);
  }

  close(): void {
    this.closed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.pending.clear();
  }
}
