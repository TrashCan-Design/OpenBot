import { randomUUID } from "node:crypto";
import type { ExecutionPolicy, ExecutionStatus, PrimaryState, RoutineExecution } from "../../shared/execution-policy.ts";
import { effectivePolicy } from "./policy.ts";
import type { ExecutionKind, ExecutionState, ExecutionStore } from "./job-store.ts";

type End = Exclude<ExecutionState, "running" | "queued" | "parked">;
export interface ExecutionPermit {
  readonly id: string;
  readonly policy: Readonly<ExecutionPolicy>;
  current(): boolean;
  park(): (signal: AbortSignal) => Promise<ExecutionPermit>;
  finish(outcome: End): void;
}

interface Claim {
  kind: ExecutionKind;
  id?: string;
  signal?: AbortSignal;
  routine?: { id?: string; createdAt?: number; timeoutMinutes?: number; execution?: RoutineExecution };
  waiting?(position: number): void;
}

interface Ticket {
  request: Claim;
  id: string;
  policy: ExecutionPolicy;
  expires: number;
  resolve(permit: ExecutionPermit): void;
  reject(error: Error): void;
  clear(): void;
}

export class ExecutionAdmission {
  private readonly store: ExecutionStore;
  private readonly presence: (disconnectMinutes: number) => PrimaryState;
  private readonly queue: Ticket[] = [];
  private selected?: Ticket;
  private readonly parked = new Set<Ticket>();
  private closed = false;
  private revision: number;
  private policy: ExecutionPolicy;

  constructor(store: ExecutionStore, presence: (disconnectMinutes: number) => PrimaryState = () => "unconfigured") {
    this.store = store;
    this.presence = presence;
    store.recover(Date.now());
    ({ revision: this.revision, policy: this.policy } = store.settings());
  }

  status(): ExecutionStatus {
    return {
      revision: this.revision, policy: { ...this.policy }, primary: this.presence(this.policy.disconnectMinutes),
      queued: this.queue.length, active: !!this.selected, uncertain: this.store.uncertain(),
    };
  }

  update(revision: number, policy: ExecutionPolicy) {
    if (this.closed || !this.store.save(revision, policy)) return false;
    ({ revision: this.revision, policy: this.policy } = this.store.settings());
    for (const ticket of this.queue.slice()) {
      if (ticket.request.kind === "agy" && !policy.agyEnabled) this.remove(ticket, "cancelled", "AGY is disabled");
    }
    this.wake();
    return true;
  }

  reconcile(id: string) {
    if (this.closed || !this.store.reconcile(id, Date.now())) return false;
    this.wake();
    return true;
  }

  private eligible(kind: ExecutionKind) {
    if (this.closed || this.policy.paused || (kind === "agy" && !this.policy.agyEnabled)) return false;
    const primary = this.presence(this.policy.disconnectMinutes);
    return primary === "offline" || primary === "unconfigured";
  }

  private remove(ticket: Ticket, reason: "expired" | "cancelled", message: string) {
    const index = this.queue.indexOf(ticket);
    if (index < 0) return;
    this.queue.splice(index, 1);
    ticket.clear();
    this.store.finish(ticket.id, reason, Date.now());
    ticket.reject(new Error(message));
  }

  wake() {
    if (this.selected || this.closed) return;
    while (this.queue.length) {
      const ticket = this.queue[0]!;
      const now = Date.now();
      if (now >= ticket.expires) {
        this.remove(ticket, "expired", "The task expired before it could start");
        continue;
      }
      if (!this.eligible(ticket.request.kind) || !this.store.claim(ticket.id, now)) return;
      this.queue.shift();
      ticket.clear();
      this.selected = ticket;
      const waitLeft = ticket.expires - now;
      ticket.resolve({
        id: ticket.id, policy: ticket.policy,
        current: () => this.selected === ticket && !ticket.request.signal?.aborted && this.eligible(ticket.request.kind),
        park: () => {
          if (this.selected !== ticket || ticket.request.kind !== "turn") throw new Error("No active provider step");
          this.store.park(ticket.id);
          this.parked.add(ticket);
          this.selected = undefined;
          queueMicrotask(() => this.wake());
          return async signal => {
            if (!this.parked.delete(ticket)) throw new Error("This approval is no longer active");
            if (signal.aborted || this.closed) {
              this.store.finish(ticket.id, "cancelled", Date.now());
              throw new Error("Stopped during approval");
            }
            const expires = Date.now() + waitLeft;
            this.store.resume(ticket.id, expires);
            return this.enqueue({ ...ticket.request, signal }, ticket.id, ticket.policy, expires);
          };
        },
        finish: outcome => {
          if (this.parked.delete(ticket)) {
            this.store.finish(ticket.id, outcome, Date.now());
            return;
          }
          if (this.selected !== ticket) return;
          this.store.finish(ticket.id, outcome, Date.now());
          this.selected = undefined;
          queueMicrotask(() => this.wake());
        },
      });
      return;
    }
  }

  async acquire(request: Claim): Promise<ExecutionPermit> {
    if (this.closed || request.signal?.aborted) throw new Error("Task cancelled before launch");
    if (request.kind === "agy" && !this.policy.agyEnabled) throw new Error("AGY is disabled");
    const id = request.id ?? randomUUID();
    const policy = effectivePolicy(this.policy, request.routine);
    const created = request.routine?.createdAt;
    const ready = created && Number.isSafeInteger(created) ? Math.min(created, Date.now()) : Date.now();
    const expires = ready + policy.queueMinutes * 60_000;
    const run = request.routine?.id;
    this.store.queue(id, request.kind, ready, expires, run ? { id: run, policy } : undefined);
    if (expires <= Date.now()) {
      this.store.finish(id, "expired", Date.now());
      throw new Error("The task expired before it could start");
    }
    return this.enqueue(request, id, policy, expires);
  }

  private enqueue(request: Claim, id: string, policy: ExecutionPolicy, expires: number) {
    return new Promise<ExecutionPermit>((resolve, reject) => {
      const abort = () => this.remove(ticket, "cancelled", "Task cancelled before launch");
      const expiry = setTimeout(() => this.remove(ticket, "expired", "The task expired before it could start"), Math.max(0, expires - Date.now()));
      expiry.unref?.();
      const ticket: Ticket = {
        id, request, policy, expires, resolve, reject,
        clear: () => { clearTimeout(expiry); request.signal?.removeEventListener("abort", abort); },
      };
      this.queue.push(ticket);
      request.signal?.addEventListener("abort", abort, { once: true });
      this.wake();
      if (this.queue.includes(ticket)) request.waiting?.(this.queue.length);
    });
  }

  async helper<T>(call: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    // Background model calls can themselves be dependencies of an active turn.
    if (this.selected || this.queue.length || !this.eligible("helper") || this.store.uncertain().length) {
      throw new Error("Background call deferred while execution is reserved");
    }
    const permit = await this.acquire({ kind: "helper", signal });
    if (!permit.current()) {
      permit.finish("cancelled");
      throw new Error("Background call cancelled before launch");
    }
    try {
      const result = await call();
      permit.finish("completed");
      return result;
    } catch (err) {
      permit.finish("failed");
      throw err;
    }
  }

  close() {
    this.closed = true;
    for (const ticket of this.queue.slice()) this.remove(ticket, "cancelled", "Server stopped");
    for (const ticket of this.parked) this.store.finish(ticket.id, "cancelled", Date.now());
    this.parked.clear();
    if (!this.selected) this.store.close();
  }
}
