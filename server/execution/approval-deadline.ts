import type { ExecutionPolicy } from "../../shared/execution-policy.ts";

const fallbackByThread = new Map<string, number>();

export function permissionTimeout(threadId?: string): number {
  return (threadId && fallbackByThread.get(threadId)) || 15 * 60_000;
}

interface Pending {
  deadline: number;
  warn: NodeJS.Timeout;
  stop: NodeJS.Timeout;
}

export class ApprovalDeadlines {
  private readonly pending = new Map<string, Pending>();
  private readonly holdMs: number;
  private readonly graceMs: number;
  private readonly threadId: string;
  private readonly warn: () => void;
  private readonly stop: () => void;
  private readonly runTimer: () => void;
  private readonly allowance: number;
  private remaining: number;
  private runningSince?: number;
  private runLimit?: NodeJS.Timeout;
  private closed = false;
  private parked = false;

  constructor(threadId: string, policy: ExecutionPolicy, warn: () => void, stop: (reason: "approval" | "limit") => void,
    allowance = policy.executionMinutes * 60_000) {
    this.threadId = threadId;
    this.holdMs = policy.approvalMinutes * 60_000;
    this.graceMs = policy.graceMinutes * 60_000;
    this.warn = warn;
    this.stop = () => stop("approval");
    this.runTimer = () => stop("limit");
    this.remaining = this.allowance = allowance;
    // The native timer is the last resort if the harness fails to close a card.
    fallbackByThread.set(threadId, this.holdMs + this.graceMs + 5_000);
    this.resume();
  }

  setParked(parked: boolean) {
    this.parked = parked;
    if (!parked) this.resume();
  }

  private resume() {
    if (this.parked || this.closed || this.pending.size || this.runLimit) return;
    this.runningSince = performance.now();
    this.runLimit = setTimeout(this.runTimer, this.remaining);
    this.runLimit.unref?.();
  }

  private pause() {
    if (this.runningSince !== undefined) {
      this.remaining = Math.max(0, this.remaining - (performance.now() - this.runningSince));
      clearTimeout(this.runLimit);
      this.runningSince = undefined;
      this.runLimit = undefined;
    }
  }

  open(id: string) {
    if (this.closed || this.pending.has(id)) return;
    this.pause();
    const duration = this.holdMs + this.graceMs;
    const deadline = Date.now() + duration;
    const warn = setTimeout(() => { if (this.pending.has(id)) this.warn(); }, this.holdMs);
    const stop = setTimeout(() => { if (this.pending.has(id)) this.stop(); }, duration + 1);
    warn.unref?.();
    stop.unref?.();
    this.pending.set(id, { deadline, warn, stop });
  }

  nextApproval(): number | undefined {
    let first: number | undefined;
    for (const { deadline } of this.pending.values()) {
      if (first === undefined || deadline < first) first = deadline;
    }
    return first;
  }

  activeMs(): number {
    const elapsed = this.runningSince === undefined ? 0 : performance.now() - this.runningSince;
    return this.allowance - Math.max(0, this.remaining - elapsed);
  }

  accepts(id: string): boolean {
    const pending = this.pending.get(id);
    return !this.closed && (!pending || Date.now() <= pending.deadline);
  }

  resolve(id: string) {
    const pending = this.pending.get(id);
    if (!pending) return;
    clearTimeout(pending.warn);
    clearTimeout(pending.stop);
    this.pending.delete(id);
    this.resume();
  }

  close(): number {
    if (!this.closed) {
      this.closed = true;
      fallbackByThread.delete(this.threadId);
      this.pause();
      for (const id of this.pending.keys()) this.resolve(id);
    }
    return this.activeMs();
  }
}
