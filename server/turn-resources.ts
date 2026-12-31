export type TurnOwner = {
  threadId: string;
  generation: string;
  /** Already reported: Claude settles the follow-up interrupt as exit_before_result, which must not read as a second failure. */
  lazyClaimFailureReported?: boolean;
  computerParkedOn?: string;
};

/** Whole-turn claims on app-managed resources (a desktop, a browser session, a phone), so a screenshot and its click see the same desktop. Not a shell sandbox. */
export class TurnResources {
  private readonly owners = new Map<string, TurnOwner>();
  /** Only turns actually waiting: a lazy claim that failed once and moved on must not block the front. */
  private readonly waiters = new Map<string, Array<TurnOwner & { current?: () => boolean }>>();
  private readonly waitStats = new Map<string, { ewmaMs: number; samples: number }>();
  private readonly claimListeners = new Set<(resource: string, owner: TurnOwner) => void>();
  private readonly releaseListeners = new Set<(resource: string, owner: TurnOwner) => void>();

  /** Told each time a claim makes a turn a resource's new holder; returns the way to stop listening. */
  onClaim(listener: (resource: string, owner: TurnOwner) => void): () => void {
    this.claimListeners.add(listener);
    return () => { this.claimListeners.delete(listener); };
  }

  /** Told after a holder is removed, so a shared desktop can keep writes blocked while a remote action is still out. */
  onRelease(listener: (resource: string, owner: TurnOwner) => void): () => void {
    this.releaseListeners.add(listener);
    return () => { this.releaseListeners.delete(listener); };
  }

  startWaiting(resource: string, owner: TurnOwner, current?: () => boolean, before?: (other: TurnOwner) => boolean): number {
    const queue = this.waiters.get(resource);
    const waiter = current ? { ...owner, current } : owner;
    if (!queue) {
      this.waiters.set(resource, [waiter]);
      return 1;
    }
    const index = queue.findIndex(waiting => sameOwner(waiting, owner));
    if (index >= 0) return index + 1;
    const insert = before ? queue.findIndex(before) : -1;
    if (insert >= 0) {
      queue.splice(insert, 0, waiter);
      return insert + 1;
    }
    queue.push(waiter);
    return queue.length;
  }

  stopWaiting(resource: string, owner: TurnOwner): void {
    const queue = this.waiters.get(resource);
    if (!queue) return;
    const next = queue.filter(waiting => !sameOwner(waiting, owner));
    if (next.length) this.waiters.set(resource, next);
    else this.waiters.delete(resource);
  }

  waitPosition(resource: string, owner: TurnOwner): number | undefined {
    const queue = this.waiters.get(resource);
    if (!queue) return undefined;
    const index = queue.findIndex(waiting => sameOwner(waiting, owner));
    return index < 0 ? undefined : index + 1;
  }

  isWaiting(owner: TurnOwner): boolean {
    return [...this.waiters.values()].some(queue => queue.some(waiting => sameOwner(waiting, owner)));
  }

  waiting(resource: string): readonly TurnOwner[] {
    return [...(this.waiters.get(resource) ?? [])];
  }

  waitForRelease(resource: string, signal?: AbortSignal): Promise<void> {
    return new Promise(resolve => {
      const stop = this.onRelease(key => { if (key === resource) done(); });
      const timer = setTimeout(done, 100);
      signal?.addEventListener("abort", done, { once: true });
      function done() {
        stop();
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        resolve();
      }
    });
  }

  noteWait(resource: string, waitedMs: number): void {
    if (!Number.isFinite(waitedMs) || waitedMs < 0) return;
    const sample = Math.min(waitedMs, 24 * 60 * 60_000);
    const stats = this.waitStats.get(resource);
    this.waitStats.set(resource, stats
      ? { ewmaMs: stats.ewmaMs + 0.25 * (sample - stats.ewmaMs), samples: stats.samples + 1 }
      : { ewmaMs: sample, samples: 1 });
  }

  waitEstimateMs(resource: string): number | undefined {
    return this.waitStats.get(resource)?.ewmaMs;
  }

  blocker(resource: string, owner: TurnOwner): TurnOwner | undefined {
    const current = this.owners.get(resource);
    return current && !sameOwner(current, owner) ? current : undefined;
  }

  /** Holds a free resource without taking a queue place. A recovery owner uses this so waiters keep their order. */
  hold(resource: string, owner: TurnOwner): boolean {
    if (this.owners.has(resource)) return false;
    this.owners.set(resource, owner);
    for (const listener of this.claimListeners) listener(resource, owner);
    return true;
  }

  claim(resource: string, owner: TurnOwner): boolean {
    if (this.blocker(resource, owner)) return false;
    const existing = this.owners.get(resource);
    if (existing && sameOwner(existing, owner)) return true;
    // A current holder's revalidation never loses its own claim to this queue.
    const queue = this.waiters.get(resource);
    while (queue?.length && queue[0]!.current?.() === false) queue.shift();
    if (queue && !queue.length) this.waiters.delete(resource);
    if (queue?.length && !sameOwner(queue[0]!, owner)) return false;
    if (queue?.length) {
      queue.shift();
      while (queue.length && queue[0]!.current?.() === false) queue.shift();
      if (!queue.length) this.waiters.delete(resource);
    }
    this.owners.set(resource, owner);
    for (const listener of this.claimListeners) listener(resource, owner);
    return true;
  }

  holder(resource: string): TurnOwner | undefined {
    return this.owners.get(resource);
  }

  owns(resource: string, owner: TurnOwner): boolean {
    const current = this.owners.get(resource);
    return Boolean(current && sameOwner(current, owner));
  }

  release(owner: TurnOwner): void {
    for (const [key, queue] of this.waiters) {
      const next = queue.filter(waiting => !sameOwner(waiting, owner));
      if (next.length) this.waiters.set(key, next);
      else this.waiters.delete(key);
    }
    for (const [key, current] of this.owners) {
      if (!sameOwner(current, owner)) continue;
      this.owners.delete(key);
      for (const listener of this.releaseListeners) listener(key, owner);
    }
  }

  releaseOne(resource: string, owner: TurnOwner): void {
    if (this.owns(resource, owner)) {
      this.owners.delete(resource);
      for (const listener of this.releaseListeners) listener(resource, owner);
    }
    this.stopWaiting(resource, owner);
  }

  free(resource: string): boolean {
    return !this.owners.has(resource);
  }
}

function sameOwner(a: TurnOwner, b: TurnOwner): boolean {
  return a.threadId === b.threadId && a.generation === b.generation;
}
