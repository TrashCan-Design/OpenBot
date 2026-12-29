import { SharedVpsCheckpoints } from "./shared-vps-checkpoints.ts";
import { SharedVpsJournal } from "./shared-vps-journal.ts";
import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { ComputerControl } from "./computer-control.ts";
import { describeSharedDesktop, sharedAliasFromResource, sharedVpsControlKey, sharedVpsResource } from "./shared-vps.ts";
import { TurnResources, type TurnOwner } from "./turn-resources.ts";

const TAKE_TIMEOUT_MS = 120_000;
const IDLE_MS = 5 * 60_000;
const CONNECT_MS = 30_000;
const HEARTBEAT_MS = 60_000;

const isBot = (owner: TurnOwner) => !owner.threadId.startsWith("shared-vps-person:") && !owner.threadId.startsWith("shared-vps-recovery:");

type Seat = { viewers: number; detached?: ReturnType<typeof setTimeout>; operationId?: string; owner: TurnOwner; session: string; confirmed: boolean; renewed: boolean; lastInput: number; timer: ReturnType<typeof setTimeout>; disconnect?: Promise<void> };

export class SharedVpsSeat {
  readonly checkpoints: SharedVpsCheckpoints;
  private readonly reads = new Map<string, { id: string; owner: string; abort: AbortController }>();
  private readonly reconciling = new Map<string, Promise<boolean>>();
  private readonly paused = new Map<string, TurnOwner>();
  private readonly seats = new Map<string, Seat>();
  private readonly waitRequests = new Map<string, { alias: string; session: string; cancel: AbortController; count: number }>();
  private readonly cancelled = new Map<string, number>();
  private readonly responses = new Map<string, number>();
  private readonly journal: SharedVpsJournal;
  private readonly discovery = new SharedVpsJournal();
  private readonly blocked = new Set<string>();
  private closing = false;
  private readonly draining = new Set<string>();
  private readonly epoch = new Map<string, number>();
  private readonly seen = new Map<string, Map<string, number>>();
  private readonly resources: TurnResources;
  private readonly control: ComputerControl;
  private readonly onRelease: (alias: string) => void | Promise<void>;

  constructor(resources: TurnResources, control: ComputerControl, onRelease: (alias: string) => void | Promise<void> = () => {}, journal = new SharedVpsJournal(), checkpoints = new SharedVpsCheckpoints()) {
    this.checkpoints = checkpoints;
    this.journal = journal;
    this.resources = resources;
    this.control = control;
    this.onRelease = onRelease;
    resources.onRelease((resource, owner) => this.afterResourceRelease(resource, owner));
    resources.onClaim((resource) => { const alias = sharedAliasFromResource(resource); if (alias) this.advance(alias); });
    for (const row of journal.list()) { this.block(row.alias); resources.hold(sharedVpsResource(row.alias), this.recoveryOwner(row.alias)); }
  }

  private owner(alias: string, lease: string, session: string): TurnOwner {
    return { threadId: `shared-vps-person:${alias}:${session}`, generation: lease };
  }

  private requestKey(alias: string, lease: string, session: string): string {
    return JSON.stringify([alias, lease, session]);
  }

  private cancelRequest(requestKey: string): void {
    // A keepalive release can reach the server before the cancelled take.
    const now = Date.now();
    for (const [key, expiry] of this.cancelled) {
      if (expiry > now && this.cancelled.size < 1024) break;
      this.cancelled.delete(key);
    }
    this.cancelled.delete(requestKey);
    this.cancelled.set(requestKey, now + TAKE_TIMEOUT_MS);
    this.waitRequests.get(requestKey)?.cancel.abort();
  }

  owns(alias: string, lease: string, session?: string): boolean {
    if (session && this.seats.get(alias)?.session !== session) return false;
    const ownerSession = session ?? this.seats.get(alias)?.session;
    return Boolean(ownerSession && this.resources.owns(sharedVpsResource(alias), this.owner(alias, lease, ownerSession))) &&
      this.control.ownsLease(sharedVpsControlKey(alias), lease);
  }

  allows(alias: string, session: string): boolean {
    const seat = this.seats.get(alias);
    return Boolean(seat && seat.session === session && this.owns(alias, seat.owner.generation));
  }

  touch(alias: string, lease: string, session?: string, renew = false): void {
    if (!this.owns(alias, lease, session)) return;
    const seat = this.seats.get(alias);
    if (!seat?.operationId || !renew && seat.renewed) return;
    clearTimeout(seat.timer);
    seat.timer = setTimeout(() => this.release(alias, lease), Math.min(seat.lastInput + IDLE_MS - Date.now(), seat.renewed ? HEARTBEAT_MS : IDLE_MS));
    seat.timer.unref?.();
  }

  touchCurrent(alias: string): void {
    const seat = this.seats.get(alias);
    if (seat) this.touch(alias, seat.owner.generation);
  }

  hasViewer(alias: string, lease: string, session: string): boolean {
    return Boolean(this.seats.get(alias)?.operationId && this.owns(alias, lease, session));
  }

  beginViewer(alias: string): () => void {
    const seat = this.seats.get(alias);
    if (!seat?.confirmed || !this.owns(alias, seat.owner.generation) || this.recovering(alias)) throw new Error("Viewer control expired");
    if (!seat.operationId) {
      const id = randomUUID();
      this.journal.add({ id, alias, owner: this.currentOwner(alias)!, target: "" });
      seat.operationId = id;
      seat.lastInput = Date.now();
      this.touch(alias, seat.owner.generation, seat.session, true);
    }
    seat.viewers++;
    clearTimeout(seat.detached);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      if (--seat.viewers || this.seats.get(alias) !== seat || this.draining.has(alias)) return;
      seat.detached = setTimeout(() => {
        if (this.seats.get(alias) === seat && !seat.viewers) this.release(alias, seat.owner.generation, seat.session);
      }, 15_000);
      seat.detached.unref?.();
    };
  }

  private yieldToPerson(alias: string): void {
    const resource = sharedVpsResource(alias);
    const holder = this.resources.holder(resource);
    if (!holder || !isBot(holder) || this.pending(alias) || this.recovering(alias)) return;
    if (!this.resources.waiting(resource)[0]?.threadId.startsWith("shared-vps-person:")) return;
    this.checkpoints.pause(alias, holder);
    this.resources.releaseOne(resource, holder);
    this.paused.set(alias, holder);
    this.resources.startWaiting(resource, holder, undefined, isBot);
  }

  private resume(alias: string): void {
    const bot = this.paused.get(alias);
    if (!bot) return;
    const resource = sharedVpsResource(alias);
    if (!this.resources.waitPosition(resource, bot) || this.resources.claim(resource, bot)) this.paused.delete(alias);
  }

  async take(alias: string, lease: string, signal?: AbortSignal, session = "loopback", provisional = false, reclaim = false): Promise<{ held: boolean; owned: boolean; acquired: boolean }> {
    if (this.closing) throw Object.assign(new Error("The shared desktop server is shutting down."), { status: 503 });
    if (this.owns(alias, lease, session)) {
      if (!provisional) this.seats.get(alias)!.confirmed = true;
      this.touch(alias, lease);
      return { held: true, owned: true, acquired: false };
    }
    const resource = sharedVpsResource(alias);
    const owner = this.owner(alias, lease, session);
    const requestKey = this.requestKey(alias, lease, session);
    const deadline = Date.now() + TAKE_TIMEOUT_MS;
    const request = this.waitRequests.get(requestKey) ?? { alias, session, cancel: new AbortController(), count: 0 };
    request.count++;
    this.waitRequests.set(requestKey, request);
    signal = signal ? AbortSignal.any([signal, request.cancel.signal]) : request.cancel.signal;
    this.resources.startWaiting(resource, owner, undefined, isBot);
    if (!signal.aborted && reclaim) {
      for (const [key, other] of this.waitRequests) {
        if (key !== requestKey && other.session === session && other.alias === alias) this.cancelRequest(key);
      }
    }
    const previous = this.seats.get(alias);
    if (!signal.aborted && reclaim && previous?.session === session && previous.owner.generation !== lease) {
      this.release(alias, previous.owner.generation, session);
    }
    const read = this.reads.get(alias);
    if (read && !signal.aborted) {
      read.abort.abort();
      this.finish(alias, read.owner, read.id);
    }
    let releaseClaim = false;
    try {
      while (Date.now() < deadline && !signal?.aborted) {
        if (this.owns(alias, lease, session)) {
          if (!provisional) this.seats.get(alias)!.confirmed = true;
          return { held: true, owned: true, acquired: false };
        }
        if (this.needsRecovery(alias)) throw Object.assign(new Error("Shared desktop input is paused. Open Settings → Bot desktops to reconnect."), { status: 409 });
        this.yieldToPerson(alias);
        const blocked = this.draining.has(alias) || this.pending(alias) > 0;
        if (!blocked && this.resources.claim(resource, owner)) {
          releaseClaim = true;
          const stillBlocked = signal?.aborted || this.draining.has(alias) || this.pending(alias) > 0;
          const acquired = stillBlocked ? { owned: false, acquired: false } : this.control.acquireLease(sharedVpsControlKey(alias), lease);
          if (!acquired.owned) {
            this.resources.releaseOne(resource, owner);
            releaseClaim = false;
          } else {
            const timer = setTimeout(() => this.release(alias, lease, session), CONNECT_MS);
            timer.unref?.();
            this.seats.set(alias, { owner, session, viewers: 0, confirmed: !provisional, renewed: false, lastInput: Date.now(), timer });
            releaseClaim = false;
            return { held: true, owned: true, acquired: acquired.acquired };
          }
        }
        await this.resources.waitForRelease(resource, signal);
      }
      throw Object.assign(new Error(signal?.aborted ? "Desktop control request cancelled" : "Timed out waiting for the shared desktop"), { status: signal?.aborted ? 499 : 409 });
    } finally {
      if (--request.count === 0) {
        this.waitRequests.delete(requestKey);
        this.resources.stopWaiting(resource, owner);
      }
      if (releaseClaim) this.resources.releaseOne(resource, owner);
      this.resume(alias);
    }
  }

  async respond(alias: string, action: string, lease: string | undefined, session: string, changing: boolean, closed: () => boolean, signal: AbortSignal, valid: () => boolean = () => true, observe = false, reclaim = false): Promise<{ status: number; body: Record<string, unknown> } | null> {
    const key = sharedVpsControlKey(alias);
    if (action === "take") {
      if (!lease) return { status: 400, body: { error: "Shared desktop control requires a control lease" } };
      if (changing) return { status: 409, body: { error: "The shared VPS desktop is being changed; wait before taking control" } };
      const requestKey = this.requestKey(alias, lease, session);
      if ((this.cancelled.get(requestKey) ?? 0) > Date.now()) return { status: 409, body: { error: "Desktop control request cancelled" } };
      this.responses.set(requestKey, (this.responses.get(requestKey) ?? 0) + 1);
      try {
        if (closed() || signal.aborted) return null;
        if (!valid()) return { status: 409, body: { error: "The shared desktop selection changed" } };
        const result = await this.take(alias, lease, signal, session, true, reclaim);
        if (signal.aborted || closed()) return null;
        if (!valid()) return { status: 409, body: { error: "The shared desktop selection or session changed while waiting" } };
        if (!this.owns(alias, lease, session)) return { status: 409, body: { error: "This desktop control request was superseded" } };
        this.seats.get(alias)!.confirmed = true;
        return { status: 200, body: { ...this.control.snapshot(key), ...result } };
      } finally {
        const pending = (this.responses.get(requestKey) ?? 1) - 1;
        if (pending) this.responses.set(requestKey, pending);
        else {
          this.responses.delete(requestKey);
          const seat = this.seats.get(alias);
          if (seat && !seat.confirmed && seat.session === session && seat.owner.generation === lease) this.release(alias, lease, session);
        }
      }
    }
    if (action === "release") {
      if (!lease) return { status: 400, body: { error: "Shared desktop release requires its control lease" } };
      const requestKey = this.requestKey(alias, lease, session);
      this.cancelRequest(requestKey);
      const seat = this.seats.get(alias);
      const released = this.release(alias, lease, session);
      if (released && seat) {
        await seat.disconnect;
        if (this.seats.get(alias) === seat && this.needsRecovery(alias)) {
          return { status: 409, body: { error: "Desktop viewer still unconfirmed. Open Settings → Bot desktops." } };
        }
      }
      return { status: 200, body: { ...this.control.snapshot(key), released } };
    }
    if (action === "activity" && lease) {
      const owned = this.owns(alias, lease, session);
      const seat = this.seats.get(alias);
      if (owned && seat?.viewers && Date.now() < seat.lastInput + IDLE_MS) {
        seat.lastInput = Date.now();
        this.touch(alias, lease, session, true);
      }
      return { status: 200, body: { ...this.control.snapshot(key), owned } };
    }
    if (action === "renew" && lease) {
      const owned = this.owns(alias, lease, session);
      if (owned) { this.seats.get(alias)!.renewed = true; this.touch(alias, lease, session, true); }
      return { status: 200, body: { ...this.control.snapshot(key), owned } };
    }
    if (action === "check" && lease) {
      if (!observe) this.touch(alias, lease, session);
      return { status: 200, body: { ...this.control.snapshot(key), owned: this.owns(alias, lease, session), queuePosition: this.resources.waitPosition(sharedVpsResource(alias), this.owner(alias, lease, session)) ?? null } };
    }
    return { status: 400, body: { error: "action must be take, release, renew, activity, or check" } };
  }

  async respondHttp(res: ServerResponse, input: {
    alias: string; action: string; lease?: string; session: string; changing: boolean; valid: () => boolean; observe?: boolean; reclaim?: boolean;
  }): Promise<{ status: number; body: Record<string, unknown> } | null> {
    if (input.action === "take" && (res.destroyed || res.closed)) return null;
    const cancelled = new AbortController();
    const onClose = () => cancelled.abort();
    if (input.action === "take") res.once("close", onClose);
    try {
      return await this.respond(input.alias, input.action, input.lease, input.session, input.changing,
        () => cancelled.signal.aborted || res.destroyed, cancelled.signal, input.valid, input.observe === true, input.reclaim === true);
    } finally { if (input.action === "take") res.off("close", onClose); }
  }

  release(alias: string, lease?: string, session?: string): boolean {
    const seat = this.seats.get(alias);
    if (!seat || (lease && seat.owner.generation !== lease) || (session && seat.session !== session)) return false;
    if (this.draining.has(alias)) return true;
    this.draining.add(alias);
    this.cancelRequest(this.requestKey(alias, seat.owner.generation, seat.session));
    clearTimeout(seat.timer);
    clearTimeout(seat.detached);
    this.control.releaseLease(sharedVpsControlKey(alias), seat.owner.generation);
    const operationId = seat.operationId;
    if (!operationId) {
      this.finishDrain(alias);
      return true;
    }
    const finish = () => {
      if (this.seats.get(alias) !== seat || !this.journal.finish(operationId, alias, `${seat.owner.threadId}:${seat.owner.generation}`)) return;
      if (this.pending(alias) === 0) this.finishDrain(alias);
    };
    try {
      const closing = this.onRelease(alias);
      if (closing) {
        seat.disconnect = closing.then(finish).catch(() => { if (this.seats.get(alias) === seat) this.block(alias); });
      } else finish();
    } catch { this.block(alias); }
    return true;
  }

  async reconcileViewers(alias: string, verifyGuest: () => Promise<boolean>): Promise<boolean> {
    if (!this.needsRecovery(alias) || this.recoveryCause(alias) !== "viewer") return false;
    const pending = this.reconciling.get(alias);
    if (pending) return pending;
    const rows = this.unresolved(alias);
    const work = (async () => {
      await this.onRelease(alias);
      if (!await verifyGuest()) return false;
      if (!this.needsRecovery(alias) || this.recoveryCause(alias) !== "viewer") return false;
      if (!rows.every(row => this.unresolved(alias).some(other => other.id === row.id))) return false;
      for (const row of rows) this.finish(alias, row.owner, row.id);
      return !this.recovering(alias);
    })().catch(() => false);
    this.reconciling.set(alias, work);
    try { return await work; } finally { this.reconciling.delete(alias); }
  }

  discoverySignal(alias: string, owner: string, id: string) {
    const read = this.reads.get(alias);
    if (!read || read.id !== id || read.owner !== owner) throw new Error("Desktop discovery was cancelled");
    return read.abort.signal;
  }

  requested(alias: string) {
    return this.resources.waiting(sharedVpsResource(alias)).some(owner => owner.threadId.startsWith("shared-vps-person:"));
  }

  hasObservation(alias: string, owner: string) {
    return this.seen.get(alias)?.get(owner) === this.version(alias);
  }

  needsHandoffObservation(alias: string) {
    const holder = this.resources.holder(sharedVpsResource(alias));
    return !holder || !!this.checkpoints.forThread(alias, holder.threadId);
  }

  admitStart(alias: string, owner: string, id: string, target: string): boolean {
    if (this.recovering(alias) || this.requested(alias) || this.currentOwner(alias) !== owner || this.pending(alias) ||
        !/^[a-f0-9]{64}$/.test(target) || !this.journal.add({ id, alias, owner, target })) return false;
    this.advance(alias);
    return true;
  }

  admit(alias: string, owner: string, id: string, target = "", kind: "mutation" | "discovery" = "mutation", browserEpoch?: number): "ok" | "recovering" | "stale" {
    if (this.recovering(alias) || this.currentOwner(alias) !== owner) return "recovering";
    if (!this.hasObservation(alias, owner) &&
        (browserEpoch !== this.version(alias) || this.requested(alias) || this.needsHandoffObservation(alias))) return "stale";
    const operations = kind === "discovery" ? this.discovery : this.journal;
    if (this.reads.has(alias) || !operations.add({ id, alias, owner, target })) return "recovering";
    if (kind === "discovery") this.reads.set(alias, { id, owner, abort: new AbortController() });
    return "ok";
  }

  currentOwner(alias: string): string | null {
    const holder = this.resources.holder(sharedVpsResource(alias));
    return holder ? `${holder.threadId}:${holder.generation}` : null;
  }

  version(alias: string): number { return this.epoch.get(alias) ?? 0; }

  /** A successful desktop look is remembered per owner; another owner's look does not replace it. */
  note(alias: string, owner: string, epoch = this.version(alias)): string | undefined {
    if (epoch !== this.version(alias) || this.recovering(alias) || this.currentOwner(alias) !== owner) return;
    let owners = this.seen.get(alias);
    if (!owners) this.seen.set(alias, owners = new Map());
    const first = owners.get(owner) !== epoch;
    owners.set(owner, epoch);
    const holder = this.resources.holder(sharedVpsResource(alias));
    const checkpoint = holder && this.checkpoints.observed(alias, holder.threadId);
    if (checkpoint) return `Shared desktop handed over. Resume from this fresh screen. ${checkpoint.lastTool ? "Last confirmed tool: " + checkpoint.lastTool + ". " : ""}Discard earlier window references and coordinates. Check the result before continuing and never replay an earlier action blindly.`;
    if (first && epoch > 1) return "Shared desktop handed over. Use this fresh screen, discard earlier window references and coordinates, and check the result before continuing.";
  }

  finish(alias: string, owner: string, id: string, completedTool?: string): void {
    if (!this.discovery.finish(id, alias, owner) && !this.journal.finish(id, alias, owner)) return;
    if (this.reads.get(alias)?.id === id) this.reads.delete(alias);
    const holder = this.resources.holder(sharedVpsResource(alias));
    if (completedTool && holder && this.currentOwner(alias) === owner) this.checkpoints.completed(holder, completedTool);
    if (this.pending(alias)) return;
    this.blocked.delete(alias);
    const recovery = this.recoveryOwner(alias);
    if (this.resources.owns(sharedVpsResource(alias), recovery)) {
      this.draining.delete(alias);
      this.resources.releaseOne(sharedVpsResource(alias), recovery);
      this.advance(alias);
    } else if (this.draining.has(alias)) this.finishDrain(alias);
    else this.yieldToPerson(alias);
  }

  unresolved(alias: string) { return this.journal.list(alias); }
  block(alias: string): void { this.draining.add(alias); this.blocked.add(alias); }
  needsRecovery(alias: string): boolean { return this.blocked.has(alias); }

  private recoveryCause(alias: string): "reconnect" | "action" | "viewer" | "unknown" {
    const rows = this.unresolved(alias);
    if (rows.some(row => row.owner === "recovery")) return "reconnect";
    if (rows.some(row => row.target)) return "action";
    if (rows.length && rows.every(row => row.owner.startsWith(`shared-vps-person:${alias}:`))) return "viewer";
    return "unknown";
  }

  async recover(alias: string, target: string, stop: () => Promise<void>): Promise<void> {
    if (!this.recovering(alias)) throw new Error("The desktop is not awaiting recovery");
    this.journal.pinRecovery(alias, target);
    this.block(alias);
    await stop();
    for (const row of this.journal.list(alias)) this.finish(alias, row.owner, row.id);
    if (!this.pending(alias)) { this.draining.delete(alias); this.finishDrain(alias); }
  }

  releaseSession(sessionId: string): void {
    for (const request of this.waitRequests.values()) if (request.session === sessionId) request.cancel.abort();
    for (const [alias, seat] of this.seats) {
      if (seat.session === sessionId) this.release(alias, seat.owner.generation, sessionId);
    }
  }

  /** What an observer may read. It does not take, renew, or queue for control. */
  recovering(alias: string): boolean {
    return this.draining.has(alias) || this.resources.owns(sharedVpsResource(alias), this.recoveryOwner(alias));
  }

  snapshot(alias: string | null, botFor: (owner: TurnOwner) => { id: string; name: string } | null) {
    const resource = alias ? sharedVpsResource(alias) : "";
    const recoveryCause = alias && this.needsRecovery(alias) ? this.recoveryCause(alias) : undefined;
    return { needsRecovery: Boolean(recoveryCause), recoveryCause, ...describeSharedDesktop({
      alias,
      botFor: owner => {
        const bot = botFor(owner);
        return bot ? { id: bot.id, name: bot.name } : null;
      },
      holder: alias ? this.resources.holder(resource) ?? null : null,
      waiting: alias ? this.resources.waiting(resource) : [],
      personControls: alias ? this.control.snapshot(sharedVpsControlKey(alias)).held : false,
      recovering: alias ? this.recovering(alias) : false,
    }) };
  }

  frame(alias: string): { epoch: number; inputPermitted: false; recovering: boolean; controller: "person" | "bot" | null } {
    const seat = this.seats.get(alias);
    const person = Boolean(seat && !this.draining.has(alias) && this.control.snapshot(sharedVpsControlKey(alias)).held);
    const holder = this.resources.holder(sharedVpsResource(alias));
    const bot = Boolean(holder && !holder.threadId.startsWith("shared-vps-person:") && !holder.threadId.startsWith("shared-vps-recovery:"));
    return {
      epoch: this.epoch.get(alias) ?? 0,
      inputPermitted: false,
      recovering: this.recovering(alias),
      controller: person ? "person" : bot ? "bot" : null,
    };
  }

  private pending(alias: string): number {
    return this.journal.list(alias).length + this.discovery.list(alias).length;
  }

  private recoveryOwner(alias: string): TurnOwner {
    return { threadId: `shared-vps-recovery:${alias}`, generation: "recovering" };
  }

  private advance(alias: string): void {
    this.epoch.set(alias, (this.epoch.get(alias) ?? 0) + 1);
    this.seen.delete(alias);
  }

  private afterResourceRelease(resource: string, owner: TurnOwner): void {
    if (owner.threadId.startsWith("shared-vps-recovery:")) return;
    const alias = sharedAliasFromResource(resource);
    if (!alias) return;
    if (this.pending(alias) > 0) {
      this.draining.add(alias);
      this.resources.hold(resource, this.recoveryOwner(alias));
      return;
    }
    this.advance(alias);
  }

  private finishDrain(alias: string): void {
    if (this.pending(alias) > 0) return;
    const seat = this.seats.get(alias);
    this.blocked.delete(alias);
    this.seats.delete(alias);
    this.draining.delete(alias);
    if (seat) {
      clearTimeout(seat.timer);
      this.control.releaseLease(sharedVpsControlKey(alias), seat.owner.generation);
      this.resources.releaseOne(sharedVpsResource(alias), seat.owner);
      this.resume(alias);
    } else {
      this.advance(alias);
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    for (const request of this.waitRequests.values()) request.cancel.abort();
    await Promise.all([...this.seats].map(([alias, seat]) => {
      this.release(alias);
      return seat.disconnect;
    }));
  }
}
