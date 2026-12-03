import type { ServerResponse } from "node:http";

interface PendingView {
  session: string;
  closed: boolean;
  abort: AbortController;
  res: ServerResponse;
}

type Outcome = { ok: true } | { ok: false; error: unknown };
interface Barrier { waiters: Set<(outcome: Outcome) => void> }

export class BrowserViewAdmission<T extends PendingView> {
  private readonly pending = new Set<T>();
  private readonly barriers = new Map<string, Barrier>();

  private readonly settled: (session: string) => Promise<void>;
  private readonly unavailable: () => Error;
  private readonly tooMany: () => Error;

  constructor(settled: (session: string) => Promise<void>, unavailable: () => Error, tooMany: () => Error) {
    this.settled = settled;
    this.unavailable = unavailable;
    this.tooMany = tooMany;
  }

  check(active: Iterable<T>, session: string, replaced?: T): void {
    const views = [...active, ...this.pending].filter((viewer) => viewer !== replaced);
    if (views.length >= 8 || views.filter((viewer) => viewer.session === session).length >= 2) throw this.tooMany();
  }

  private barrierFor(session: string): Barrier {
    const existing = this.barriers.get(session);
    if (existing) return existing;
    if (this.barriers.size >= 8) throw this.tooMany();
    const entry: Barrier = { waiters: new Set() };
    this.barriers.set(session, entry);
    try {
      void this.settled(session).then(
        () => this.finish(session, entry, { ok: true }),
        (error: unknown) => this.finish(session, entry, { ok: false, error }),
      );
    } catch (error) {
      this.barriers.delete(session);
      throw error;
    }
    return entry;
  }

  wait(viewer: T): Promise<() => void> {
    const entry = this.barrierFor(viewer.session);
    return new Promise<() => void>((resolve, reject) => {
      let settled = false, released = false;
      const release = () => {
        if (released) return;
        released = true;
        this.pending.delete(viewer);
        entry.waiters.delete(done);
        viewer.res.removeListener("close", cancelled);
        viewer.res.removeListener("error", cancelled);
        viewer.abort.signal.removeEventListener("abort", cancelled);
      };
      const done = (outcome: Outcome) => {
        if (settled) return;
        settled = true;
        entry.waiters.delete(done);
        if (outcome.ok) resolve(release);
        else { release(); reject(outcome.error); }
      };
      const cancelled = () => {
        viewer.closed = true;
        release();
        if (!settled) { settled = true; reject(this.unavailable()); }
      };
      this.pending.add(viewer);
      entry.waiters.add(done);
      viewer.res.once("close", cancelled);
      viewer.res.once("error", cancelled);
      viewer.abort.signal.addEventListener("abort", cancelled, { once: true });
      if (viewer.closed || viewer.res.destroyed || viewer.res.writableEnded || viewer.abort.signal.aborted) cancelled();
    });
  }

  closeWhere(match: (viewer: T) => boolean): void {
    for (const viewer of this.pending) {
      if (!match(viewer)) continue;
      viewer.closed = true;
      viewer.abort.abort();
      if (!viewer.res.writableEnded && !viewer.res.destroyed) viewer.res.end();
    }
  }

  private finish(session: string, barrier: Barrier, outcome: Outcome): void {
    if (this.barriers.get(session) === barrier) this.barriers.delete(session);
    for (const done of barrier.waiters) done(outcome);
  }
}
