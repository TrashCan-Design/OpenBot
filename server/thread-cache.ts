import { lightweightLinux } from "./execution/host-pressure.ts";
import type { ThreadRows } from "./message-db.ts";
import type { Message } from "./store.ts";

export interface ThreadState {
  messages: Message[];
  activeLeafId: string | null;
}

/** A conversation nobody read or wrote for this long gives its parsed transcript back; the next read reloads it from messages.db. */
export const THREAD_IDLE_MS = 10 * 60_000;
const SWEEP_EVERY_MS = 60_000;

interface CacheLimits {
  idleEntries: number;
  idleBytes: number;
}

function payloadBytes(state: ThreadState, limit: number): number {
  let bytes = 0;
  for (const message of state.messages) {
    bytes += Buffer.byteLength(JSON.stringify(message));
    if (bytes > limit) break;
  }
  return bytes;
}

export class ThreadCache {
  private entries = new Map<string, { state: ThreadState; usedAt: number; bytes: number }>();
  private sweptAt = Date.now();
  private readonly busyThreadIds: () => ReadonlySet<string>;
  private readonly limits?: CacheLimits;
  private timer?: NodeJS.Timeout;

  constructor(busyThreadIds: () => ReadonlySet<string>, limits: CacheLimits | undefined = lightweightLinux() ? { idleEntries: 25, idleBytes: 16 * 1024 * 1024 } : undefined) {
    this.busyThreadIds = busyThreadIds;
    this.limits = limits;
  }

  private static watch(cache: WeakRef<ThreadCache>): NodeJS.Timeout {
    const timer = setInterval(() => {
      const current = cache.deref();
      if (current) current.sweep(Date.now());
      else clearInterval(timer);
    }, SWEEP_EVERY_MS);
    return timer.unref();
  }

  dispose(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  get(threadId: string): ThreadState | undefined {
    const now = Date.now();
    this.sweep(now);
    const entry = this.entries.get(threadId);
    if (entry) {
      entry.usedAt = now;
      if (this.limits) {
        this.entries.delete(threadId);
        this.entries.set(threadId, entry);
      }
    }
    return entry?.state;
  }

  /** Rows stored without a parentId chain onto the row before them. */
  load(threadId: string, rows: ThreadRows): ThreadState {
    const { messages } = rows;
    let prev: string | null = null;
    for (const m of messages) {
      if (m.parentId === undefined) m.parentId = prev;
      prev = m.id;
    }
    const state = { messages, activeLeafId: rows.activeLeafId || (messages.at(-1)?.id ?? null) };
    const bytes = this.limits ? payloadBytes(state, this.limits.idleBytes) : 0;
    this.entries.set(threadId, { state, usedAt: Date.now(), bytes });
    if (this.limits) {
      this.trim(this.limits, this.busyThreadIds());
      if (this.entries.size) this.timer ??= ThreadCache.watch(new WeakRef(this));
    }
    return state;
  }

  delete(threadId: string): void {
    this.entries.delete(threadId);
    if (!this.entries.size && this.timer) this.dispose();
  }

  get size(): number {
    return this.entries.size;
  }

  private trim(limits: CacheLimits, busy: ReadonlySet<string>): void {
    let bytes = 0, count = 0;
    for (const [id, entry] of this.entries) {
      if (busy.has(id)) continue;
      if (entry.bytes > limits.idleBytes) {
        this.delete(id);
        continue;
      }
      bytes += entry.bytes;
      count++;
    }
    if (count <= limits.idleEntries && bytes <= limits.idleBytes) return;
    for (const [id, entry] of this.entries) {
      if (busy.has(id)) continue;
      this.delete(id);
      bytes -= entry.bytes;
      count--;
      if (count <= limits.idleEntries && bytes <= limits.idleBytes) break;
    }
  }

  private sweep(now: number): void {
    if (now - this.sweptAt < SWEEP_EVERY_MS) return;
    const previous = this.sweptAt;
    this.sweptAt = now;
    let busy = this.limits ? this.busyThreadIds() : undefined;
    for (const [threadId, entry] of this.entries) {
      if (now - entry.usedAt >= THREAD_IDLE_MS) {
        busy ??= this.busyThreadIds();
        if (!busy.has(threadId)) this.delete(threadId);
      } else if (this.limits && entry.usedAt >= previous) {
        entry.bytes = payloadBytes(entry.state, this.limits.idleBytes);
      }
    }
    if (this.limits && busy) this.trim(this.limits, busy);
  }
}
