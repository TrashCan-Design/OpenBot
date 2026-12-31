import type { EffectCheck } from "../../shared/execution-evidence.ts";
import type { LaptopDesktop } from "./laptop-desktop.ts";
import type { DataPreviewChoice } from "../../shared/data-preview.ts";
import { workerInput, type WorkerImage, type LaptopInput, type WorkerModel, type WorkerResult } from "../../shared/execution-worker.ts";
import { randomUUID } from "node:crypto";
import { UnverifiedStopError } from "../contracts.ts";
import type { BranchCheck, ExecutionPolicy, ExecutionStatus, ExecutionStep, LaptopState, PrimaryState, RoutineExecution } from "../../shared/execution-policy.ts";
import { effectivePolicy } from "./policy.ts";
import type { ExecutionKind, ExecutionState, ExecutionStore } from "./job-store.ts";
import type { HandoffBudget, HandoffClaim } from "./handoff.ts";

type End = Exclude<ExecutionState, "laptop" | "running" | "queued" | "parked">;
export interface ExecutionPermit {
  readonly id: string;
  readonly desktop?: LaptopDesktop;
  readonly desktopReceipts?: {
    authorize(operation: string, tool: string): boolean;
    record(operation: string, ok: boolean): boolean;
  };
  readonly laptop?: { result: Promise<WorkerResult>; cancel(): void };
  readonly policy: Readonly<ExecutionPolicy>;
  readonly allowanceMs: number;
  trackApprovals(next: () => number | undefined): void;
  current(): boolean;
  park(activeMs: number): (signal: AbortSignal, waiting: (position: number) => void) => Promise<ExecutionPermit>;
  finish(outcome: End, activeMs?: number): void;
}

interface Claim {
  kind: ExecutionKind;
  threadId?: string;
  laptop?: LaptopInput;
  valid?(): boolean;
  laptopDocuments?(prompt: string): string | undefined;
  laptopImages?(): WorkerImage[] | undefined;
  desktop?: LaptopDesktop;
  id?: string;
  signal?: AbortSignal;
  routine?: { id?: string; createdAt?: number; timeoutMinutes?: number; execution?: RoutineExecution };
  handoff?: HandoffClaim;
  waiting?(position: number): void;
}

interface Ticket {
  started?: number;
  displaced?: boolean;
  approval?: () => number | undefined;
  request: Claim;
  id: string;
  policy: ExecutionPolicy;
  allowanceMs: number;
  expires: number;
  resolve(permit: ExecutionPermit): void;
  reject(error: Error): void;
  clear(): void;
}

function currentAssignment(ticket: Ticket): boolean {
  try { return (ticket.request.valid?.() ?? true) && (ticket.request.handoff?.current() ?? true); } catch { return false; }
}

export class ExecutionAdmission {
  private readonly store: ExecutionStore;
  private readonly presence: (disconnectMinutes: number) => PrimaryState;
  private readonly queue: Ticket[] = [];
  private selected?: Ticket;
  private readonly laptops = new Set<Ticket>();
  private laptop: LaptopState = "unenrolled";
  private lastPoll = -Infinity;
  private readonly parked = new Set<Ticket>();
  private closed = false;
  private revision: number;
  private policy: ExecutionPolicy;

  readonly serverOnly: boolean;

  constructor(store: ExecutionStore, presence: (disconnectMinutes: number) => PrimaryState = () => "unconfigured",
    serverOnly = false) {
    this.serverOnly = serverOnly;
    this.store = store;
    this.presence = presence;
    store.recover(Date.now());
    ({ revision: this.revision, policy: this.policy } = store.settings());
  }

  canLaunchAgy() {
    const primary = this.presence(this.policy.disconnectMinutes);
    return primary === "offline" || (this.serverOnly && primary === "unconfigured");
  }

  laptopStatus(state: LaptopState) {
    this.laptop = state;
    this.lastPoll = Date.now();
  }

  handoffBudget(run?: Claim["routine"]): HandoffBudget {
    return {
      policy: effectivePolicy(this.policy, run), readyAt: Math.min(run?.createdAt ?? Date.now(), Date.now()),
      ...(run?.id ? { runId: run.id } : {}),
    };
  }

  teamReview(id: string, attempt: number) {
    return this.store.teamReview(id, attempt);
  }

  handoffDispatched(assignmentId: string, attempt: number) {
    return this.store.handoffDispatched(assignmentId, attempt);
  }

  status(): ExecutionStatus {
    const primary = this.presence(this.policy.disconnectMinutes);
    const since = Date.now() - this.lastPoll;
    const state = this.laptop !== "unenrolled" && (since < 0 || since > 25_000) ? "disconnected" as const : this.laptop;
    return {
      revision: this.revision, policy: { ...this.policy }, primary,
      ...(primary === "online" ? { laptop: { state, active: this.laptops.size } } : {}),
      queued: this.queue.length, active: !!this.selected || this.laptops.size > 0, uncertain: this.store.uncertain(),
    };
  }

  readyForRollback(revision: number): boolean {
    if (this.closed || revision !== this.revision || !this.policy.paused || this.policy.agyEnabled) return false;
    return !this.selected && !this.laptops.size && !this.parked.size && !this.queue.length &&
      !this.store.uncertain().length && !this.store.unresolvedSteps().length;
  }

  waiting(threadId: string): boolean {
    if (this.closed) return false;
    const matches = ({ request }: Ticket) => request.threadId === threadId && !request.signal?.aborted;
    if (this.queue.some(matches)) return true;
    for (const ticket of this.parked) if (matches(ticket)) return true;
    const approval = (ticket: Ticket) => matches(ticket) && ticket.approval?.() !== undefined;
    if (this.selected && approval(this.selected)) return true;
    for (const ticket of this.laptops) if (approval(ticket)) return true;
    return false;
  }

  canCheckBranch(id: string) {
    return !this.closed && this.store.canCheckBranch(id);
  }

  recordEffectCheck(id: string, check: EffectCheck) {
    if (!this.closed) return this.store.recordEffectCheck(id, check);
  }

  recordBranchCheck(id: string, check: BranchCheck) {
    if (!this.closed) return this.store.recordBranchCheck(id, check);
  }

  history(before?: number, links = false) {
    return this.store.history(before, links);
  }

  ownerStatus(links = false): ExecutionStatus {
    const status = this.status();
    const steps: ExecutionStep[] = [];
    const running = (ticket: Ticket) => {
      const { id, request: { kind }, started } = ticket;
      const deadline = ticket.approval?.();
      steps.push({
        id, kind, started, executor: this.laptops.has(ticket) ? "laptop" : kind === "agy" ? "second" : "main",
        state: deadline === undefined ? "running" : "approval", deadline,
      });
    };
    if (this.selected) running(this.selected);
    for (const ticket of this.laptops) running(ticket);
    for (const ticket of this.parked) running(ticket);
    for (const ticket of this.queue.slice(0, 32)) {
      const { kind, laptop, desktop } = ticket.request;
      const offlineRequired = status.primary === "online" && !laptop && !desktop;
      steps.push({
        id: ticket.id, kind, deadline: ticket.expires,
        executor: kind === "agy" ? "second" : status.primary === "unknown" ? "unknown" :
          status.primary === "online" && !offlineRequired ? "laptop" : "main",
        state: status.uncertain.length ? "blocked" : status.policy.paused ? "paused" :
          offlineRequired ? "offlineRequired" : "queued",
      });
    }
    for (const entry of this.store.unresolvedSteps()) steps.push({ ...entry, state: "uncertain" });
    for (const step of steps) {
      if (links) Object.assign(step, this.store.links(step.id));
      if (step.executor !== "laptop" || step.started === undefined || step.kind !== "turn") continue;
      const actions = this.store.recentDesktopActions(step.id);
      if (actions.length) step.desktopActions = actions;
    }
    return { ...status, steps };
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

  reconcile(id: string, state: "completed" | "failed" | "cancelled" | "expired" = "failed", skip = false, note?: string) {
    if (this.closed || !this.store.reconcile(id, Date.now(), state, skip, note)) return false;
    this.wake();
    return true;
  }

  offerLaptop(models: WorkerModel[], desktops: string[] = [], imageModels: WorkerModel[] = [], previews: DataPreviewChoice[] = [], dataTargets: string[] = []) {
    if (this.closed || this.selected || this.policy.paused || this.store.uncertain().length ||
        this.presence(this.policy.disconnectMinutes) !== "online") return;
    for (const ticket of this.queue) {
      const { desktop, laptop } = ticket.request;
      const job = desktop?.offer ?? laptop;
      if (!job || Date.now() >= ticket.expires || !currentAssignment(ticket)) continue;
      if (job.kind === "desktop" || job.kind === "data") {
        const targets = job.kind === "desktop" ? desktops : dataTargets;
        if (!desktop || !targets.includes(job.target) || !desktop.current()) continue;
      }
      if (job.kind === "preview") {
        if (previews.some(choice => choice.target === job.preview.target && choice.botId === job.preview.botId)) {
          return { id: ticket.id, kind: job.kind, target: job.preview.target, botId: job.preview.botId };
        }
        continue;
      }
      const { instanceId, driverKind, model, kind } = job;
      const matches = (m: WorkerModel) => m.instanceId === instanceId && m.driverKind === driverKind && m.model === model;
      const images = !!ticket.request.laptopImages || job.kind === "chat" && !!job.images;
      if (models.some(matches) && (!images || imageModels.some(matches))) {
        return { id: ticket.id, instanceId, driverKind, model, kind, ...(images ? { images: true } : {}), ...(desktop ? { target: desktop.offer.target } : {}) };
      }
    }
  }

  claimLaptop(id: string, models: WorkerModel[], call: NonNullable<ExecutionPermit["laptop"]>, desktops: string[] = [], imageModels: WorkerModel[] = [], previews: DataPreviewChoice[] = [], dataTargets: string[] = []) {
    if (this.offerLaptop(models, desktops, imageModels, previews, dataTargets)?.id !== id) return;
    const ticket = this.queue.find(t => t.id === id);
    let input = ticket?.request.laptop;
    const desktop = ticket?.request.desktop;
    if (ticket?.request.laptopDocuments) {
      const text = input?.kind === "chat" && ticket.request.laptopDocuments(input.text);
      const parsed = workerInput.safeParse({ ...input, text });
      if (!parsed.success || parsed.data.kind !== "chat") {
        this.remove(ticket, "failed", "The reviewed documents are no longer available");
        return;
      }
      input = parsed.data;
    }
    if (ticket?.request.laptopImages) {
      const images = ticket.request.laptopImages();
      if (!images || input?.kind !== "chat") {
        this.remove(ticket, "failed", "An image changed or became unavailable before dispatch");
        return;
      }
      input = { ...input, images };
    }
    if (!ticket || (!input && !desktop) || ticket.request.signal?.aborted || !this.store.claimLaptop(id, Date.now())) return;
    this.queue.splice(this.queue.indexOf(ticket), 1);
    ticket.clear();
    ticket.started = Date.now();
    this.laptops.add(ticket);
    ticket.resolve({
      id, policy: ticket.policy, allowanceMs: ticket.allowanceMs, laptop: call, desktop,
      desktopReceipts: desktop && {
        authorize: (operation, tool) => this.store.authorizeDesktopAction(id, operation, tool, Date.now()),
        record: (operation, ok) => this.store.recordDesktopResult(id, operation, ok),
      },
      trackApprovals: next => { ticket.approval = next; },
      current: () => this.laptops.has(ticket) && !ticket.request.signal?.aborted && !this.closed && currentAssignment(ticket),
      park: () => { throw new Error("Laptop work cannot park on Main"); },
      finish: (outcome, activeMs) => {
        if (!this.laptops.has(ticket)) return;
        this.store.finish(id, outcome, Date.now(), activeMs);
        this.laptops.delete(ticket);
        queueMicrotask(() => this.wake());
      },
    });
    return { input, desktop, deadline: Date.now() + ticket.allowanceMs };
  }

  private serverPlacement() {
    const primary = this.presence(this.policy.disconnectMinutes);
    const available = primary === "offline" || primary === "unconfigured";
    if (this.selected && !available) this.selected.displaced = true;
    return available;
  }

  private eligible(kind: ExecutionKind) {
    return this.serverPlacement() && !this.closed && !this.policy.paused && (kind !== "agy" || this.policy.agyEnabled);
  }

  private current(ticket: Ticket) {
    return this.selected === ticket && !ticket.displaced && !ticket.request.signal?.aborted &&
      this.eligible(ticket.request.kind) && currentAssignment(ticket);
  }

  computerAllowed(threadId: string) {
    const request = this.selected?.request;
    return !!this.selected && request?.kind === "turn" && request.threadId === threadId && this.current(this.selected) &&
      !this.store.uncertain().length;
  }

  private remove(ticket: Ticket, reason: "expired" | "cancelled" | "failed", message: string) {
    const index = this.queue.indexOf(ticket);
    if (index < 0) return;
    this.queue.splice(index, 1);
    ticket.clear();
    this.store.finish(ticket.id, reason, Date.now());
    ticket.reject(new Error(message));
  }

  wake() {
    if (this.closed || this.laptops.size) return;
    if (this.selected) {
      this.serverPlacement();
      return;
    }
    while (this.queue.length) {
      const ticket = this.queue[0]!;
      const now = Date.now();
      if (now >= ticket.expires) {
        this.remove(ticket, "expired", "The task expired before it could start");
        continue;
      }
      if (!currentAssignment(ticket)) {
        this.remove(ticket, "cancelled", "The assignment changed before it could start");
        continue;
      }
      if (!this.eligible(ticket.request.kind)) return;
      if (ticket.request.laptop?.kind === "preview") {
        this.remove(ticket, "cancelled", "The primary laptop is unavailable");
        continue;
      }
      if (!this.store.claim(ticket.id, now)) return;
      this.queue.shift();
      ticket.clear();
      ticket.started = now;
      this.selected = ticket;
      const waitLeft = ticket.expires - now;
      ticket.resolve({
        id: ticket.id, policy: ticket.policy, allowanceMs: ticket.allowanceMs,
        trackApprovals: next => { ticket.approval = next; },
        current: () => this.current(ticket),
        park: activeMs => {
          if (this.selected !== ticket || ticket.request.kind !== "turn") throw new Error("No active provider step");
          this.store.park(ticket.id, activeMs);
          this.parked.add(ticket);
          this.selected = undefined;
          queueMicrotask(() => this.wake());
          return async (signal, waiting) => {
            if (!this.parked.delete(ticket)) throw new Error("This approval is no longer active");
            if (signal.aborted || this.closed) {
              this.store.finish(ticket.id, "cancelled", Date.now());
              throw new Error("Stopped during approval");
            }
            const expires = Date.now() + waitLeft;
            this.store.resume(ticket.id, expires);
            return this.enqueue({ ...ticket.request, signal, waiting, laptop: undefined, desktop: undefined }, ticket.id, ticket.policy, expires, ticket.allowanceMs);
          };
        },
        finish: (outcome, activeMs) => {
          if (this.parked.delete(ticket)) {
            this.store.finish(ticket.id, outcome, Date.now(), activeMs);
            return;
          }
          if (this.selected !== ticket) return;
          this.store.finish(ticket.id, outcome, Date.now(), activeMs);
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
    const { handoff } = request;
    const policy = handoff?.policy ?? effectivePolicy(this.policy, request.routine);
    const created = handoff?.readyAt ?? request.routine?.createdAt;
    const ready = created && Number.isSafeInteger(created) ? Math.min(created, Date.now()) : Date.now();
    const expires = ready + policy.queueMinutes * 60_000;
    const run = handoff ? handoff.runId : request.routine?.id;
    const allowanceMs = policy.executionMinutes * 60_000 - (handoff ? this.store.activeMs(handoff.rootId, handoff.runId) : 0);
    this.store.queue(id, request.kind, ready, expires, run ? { id: run, policy } : undefined, handoff, request.threadId,
      request.kind === "helper" && request.laptop?.kind === "preview");
    if (expires <= Date.now() || allowanceMs <= 0) {
      this.store.finish(id, "expired", Date.now());
      if (allowanceMs <= 0) throw new Error("The shared execution time for this request has run out");
      throw new Error("The task expired before it could start");
    }
    return this.enqueue(request, id, policy, expires, allowanceMs);
  }

  private enqueue(request: Claim, id: string, policy: ExecutionPolicy, expires: number, allowanceMs: number) {
    return new Promise<ExecutionPermit>((resolve, reject) => {
      const abort = () => this.remove(ticket, "cancelled", "Task cancelled before launch");
      const expiry = setTimeout(() => this.remove(ticket, "expired", "The task expired before it could start"), Math.max(0, expires - Date.now()));
      expiry.unref?.();
      const ticket: Ticket = {
        id, request, policy, expires, allowanceMs, resolve, reject,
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
    if (this.selected || this.laptops.size || this.queue.length || !this.eligible("helper") || this.store.uncertain().length) {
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
      permit.finish(err instanceof UnverifiedStopError ? "uncertain" : "failed");
      throw err;
    }
  }

  close() {
    this.closed = true;
    for (const ticket of this.queue.slice()) this.remove(ticket, "cancelled", "Server stopped");
    for (const ticket of this.parked) this.store.finish(ticket.id, "cancelled", Date.now());
    this.parked.clear();
    for (const ticket of this.laptops) this.store.finish(ticket.id,
      ticket.request.kind === "helper" && ticket.request.laptop?.kind === "preview" ? "failed" : "uncertain", Date.now());
    this.laptops.clear();
    if (!this.selected) this.store.close();
  }
}
