import { describe, expect, it, vi } from "vitest";
import { ComputerControl } from "./computer-control.ts";
import { sharedVpsControlKey, sharedVpsOwnerId, sharedVpsResource, vpsDesktopOwnerId } from "./shared-vps.ts";
import { SharedVpsSeat } from "./shared-vps-seat.ts";
import { TurnResources } from "./turn-resources.ts";

const alias = "gcp-desktop";
const resource = sharedVpsResource(alias);
const person = "a".repeat(20);

describe("shared VPS desktop ownership", () => {
  it("does not queue a take when the response already closed", async () => {
    const seat = new SharedVpsSeat(new TurnResources(), new ComputerControl(), () => {});
    const take = vi.spyOn(seat, "take");
    const res = { closed: true } as import("node:http").ServerResponse;
    expect(await seat.respondHttp(res, { alias, action: "take", lease: person, session: "one", changing: false, valid: () => true })).toBeNull();
    expect(take).not.toHaveBeenCalled();
  });

  it("waits for viewer disconnect at shutdown without requiring recovery on a clean handoff", async () => {
    let disconnected!: () => void;
    const seat = new SharedVpsSeat(new TurnResources(), new ComputerControl(), () => new Promise<void>(resolve => { disconnected = resolve; }));
    await seat.take(alias, person);
    seat.beginViewer(alias);
    const closed = seat.close();
    await expect(seat.take(alias, "late-control-request")).rejects.toMatchObject({ status: 503 });
    expect(seat.snapshot(alias, () => null)).toMatchObject({ recovering: true, needsRecovery: false });
    expect(seat.unresolved(alias)).toHaveLength(1);
    disconnected();
    await closed;
    expect(seat.unresolved(alias)).toEqual([]);
    await expect(seat.take(alias, "late-control-request")).rejects.toMatchObject({ status: 503 });
  });

  it.each([true, false])("reports hand-back only after the viewer closes (confirmed %s)", async confirmed => {
    let finish!: () => void;
    const seat = new SharedVpsSeat(new TurnResources(), new ComputerControl(), () => new Promise<void>((resolve, reject) => {
      finish = () => confirmed ? resolve() : reject(new Error("disconnect failed"));
    }));
    await seat.take(alias, person);
    seat.beginViewer(alias);
    const release = () => seat.respond(alias, "release", person, "loopback", false, () => false, new AbortController().signal);
    const done = vi.fn();
    const replies = Promise.all([release(), release()]).then(result => { done(); return result; });
    await new Promise(resolve => setImmediate(resolve));
    expect(done).not.toHaveBeenCalled();
    expect(seat.unresolved(alias)).toHaveLength(1);
    finish();
    for (const reply of await replies) {
      expect(reply).toMatchObject(confirmed ? { status: 200, body: { released: true } } : { status: 409, body: { error: expect.stringContaining("viewer") } });
    }
    expect(seat.unresolved(alias)).toHaveLength(confirmed ? 0 : 1);
    expect(seat.snapshot(alias, () => null).recoveryCause).toBe(confirmed ? undefined : "viewer");
    await seat.close();
  });

  it("only shares the name and ID of an active bot or waiter", () => {
    const resources = new TurnResources();
    const seat = new SharedVpsSeat(resources, new ComputerControl());
    resources.claim(resource, { threadId: "active", generation: "one" });
    resources.startWaiting(resource, { threadId: "next", generation: "two" });
    const status = seat.snapshot(alias, owner => ({ id: owner.threadId, name: "Bot", privateField: "private" }));
    expect(status.activeBot).toEqual({ id: "active", name: "Bot" });
    expect(status.waitingQueue).toEqual([{ id: "next", name: "Bot" }]);
    seat.close();
  });

  it("a late viewer-close result cannot release a new person after recovery", async () => {
    let drained!: () => void;
    const resources = new TurnResources();
    const seat = new SharedVpsSeat(resources, new ComputerControl(), () => new Promise<void>(resolve => { drained = resolve; }));
    await seat.take(alias, person);
    seat.beginViewer(alias);
    seat.release(alias, person);
    await seat.recover(alias, "a".repeat(64), async () => {});
    await seat.take(alias, "new-person-lease");
    drained(); await Promise.resolve();
    expect(seat.owns(alias, "new-person-lease")).toBe(true);
    seat.close();
  });

  it("keeps the recovery barrier until a failed viewer drain is reconciled", async () => {
    const resources = new TurnResources();
    const seat = new SharedVpsSeat(resources, new ComputerControl(), () => Promise.reject(new Error("viewer failed")));
    await seat.take(alias, person);
    seat.beginViewer(alias);
    expect(seat.recovering(alias)).toBe(false);
    seat.release(alias, person);
    await Promise.resolve();
    await Promise.resolve();
    expect(seat.recovering(alias)).toBe(true);
    expect(seat.unresolved(alias)).toHaveLength(1);
    expect(resources.claim(resource, { threadId: "next", generation: "1" })).toBe(false);
    await seat.recover(alias, "a".repeat(64), async () => {});
    expect(seat.recovering(alias)).toBe(false);
    await expect(seat.take(alias, "another-person")).resolves.toMatchObject({ held: true, owned: true });
    seat.close();
  });

  it("recovers a seat held by a person and allows a new lease to take control", async () => {
    const resources = new TurnResources();
    const control = new ComputerControl();
    const seat = new SharedVpsSeat(resources, control);
    await seat.take(alias, person);
    expect(seat.owns(alias, person)).toBe(true);
    seat.block(alias);
    await seat.recover(alias, "a".repeat(64), async () => {});
    expect(seat.owns(alias, person)).toBe(false);
    expect(control.snapshot(sharedVpsControlKey(alias)).held).toBe(false);
    await expect(seat.take(alias, "new-person-lease")).resolves.toMatchObject({ held: true, owned: true });
    expect(seat.owns(alias, "new-person-lease")).toBe(true);
    seat.close();
  });

  it("uses one stable per-host container for multiple bots and preserves per-bot names", () => {
    const alpha = { id: "alpha", vpsDesktopMode: "shared" as const };
    const beta = { id: "beta", vpsDesktopMode: "shared" as const };
    expect(vpsDesktopOwnerId(alpha, alias)).toBe(sharedVpsOwnerId(alias));
    expect(vpsDesktopOwnerId(beta, alias)).toBe(vpsDesktopOwnerId(alpha, alias));
    expect(vpsDesktopOwnerId(alpha, "another-host")).not.toBe(vpsDesktopOwnerId(alpha, alias));
    expect(vpsDesktopOwnerId({ id: "alpha" }, alias)).toBe("alpha");
  });

  it("prunes retired waiters and wakes on release without advancing the polling clock", async () => {
    vi.useFakeTimers();
    const resources = new TurnResources();
    const seat = new SharedVpsSeat(resources, new ComputerControl());
    try {
      const bot = { threadId: "alpha", generation: "one" };
      resources.claim(resource, bot);
      seat.note(alias, "alpha:one");
      seat.admit(alias, "alpha:one", "pending");
      let active = true;
      resources.startWaiting(resource, { threadId: "stale", generation: "old" }, () => active);
      const pending = seat.take(alias, person);
      active = false;
      seat.finish(alias, "alpha:one", "pending");
      resources.release(bot);
      await Promise.resolve();
      expect(seat.owns(alias, person)).toBe(true);
      await expect(pending).resolves.toMatchObject({ acquired: true });
      expect(resources.waiting(resource)).toHaveLength(0);
    } finally { seat.close(); vi.useRealTimers(); }
  });

  it("withdraws an outstanding take on hand-back or session revocation", async () => {
    const resources = new TurnResources();
    const seat = new SharedVpsSeat(resources, new ComputerControl());
    const bot = { threadId: "alpha", generation: "one" };
    resources.claim(resource, bot);
    seat.note(alias, "alpha:one");
    seat.admit(alias, "alpha:one", "pending");
    const cancelled = seat.take(alias, person, undefined, "one");
    const revoked = seat.take(alias, person, undefined, "two");
    await seat.respond(alias, "release", person, "one", false, () => false, new AbortController().signal);
    seat.releaseSession("two");
    seat.finish(alias, "alpha:one", "pending");
    resources.release(bot);
    await Promise.all([cancelled, revoked].map(take => expect(take).rejects.toThrow("cancelled")));
    expect(resources.waiting(resource)).toHaveLength(0);
    expect(resources.free(resource)).toBe(true);
    seat.close();
  });

  it("lets a person interrupt at an action boundary and returns the same turn before other bots", async () => {
    const resources = new TurnResources();
    const control = new ComputerControl();
    const seat = new SharedVpsSeat(resources, control);
    const alpha = { threadId: "alpha", generation: "one" };
    const beta = { threadId: "beta", generation: "two" };
    expect(resources.claim(resource, alpha)).toBe(true);
    resources.startWaiting(resource, beta);
    seat.note(alias, "alpha:one");
    expect(seat.admit(alias, "alpha:one", "typing")).toBe("ok");
    const take = seat.take(alias, person);
    expect(resources.owns(resource, alpha)).toBe(true);
    seat.finish(alias, "alpha:one", "typing");
    expect(await take).toMatchObject({ held: true, owned: true });
    expect(resources.waiting(resource)).toEqual([alpha, beta]);
    expect(resources.claim(resource, beta)).toBe(false);
    expect(seat.owns(alias, person)).toBe(true);
    expect(seat.release(alias, "wrong")).toBe(false);
    expect(seat.release(alias, person)).toBe(true);
    expect(resources.owns(resource, alpha)).toBe(true);
    expect(seat.admit(alias, "alpha:one", "stale")).toBe("stale");
    resources.release(alpha);
    expect(resources.claim(resource, beta)).toBe(true);
    resources.release(beta);
    seat.close();
  });

  it("cancels a queued request without leaving a stale waiter", async () => {
    const resources = new TurnResources();
    const seat = new SharedVpsSeat(resources, new ComputerControl());
    const bot = { threadId: "alpha", generation: "one" };
    resources.claim(resource, bot);
    seat.note(alias, "alpha:one");
    seat.admit(alias, "alpha:one", "pending");
    const cancellation = new AbortController();
    const take = seat.take(alias, person, cancellation.signal);
    expect(resources.waiting(resource)).toHaveLength(1);
    cancellation.abort();
    await expect(take).rejects.toThrow(/cancelled/);
    expect(resources.waiting(resource)).toHaveLength(0);
    seat.finish(alias, "alpha:one", "pending");
    resources.release(bot);
    expect(resources.claim(resource, { threadId: "beta", generation: "two" })).toBe(true);
    seat.close();
  });

  it("expires an abandoned human lease and releases its viewer", async () => {
    vi.useFakeTimers();
    const resources = new TurnResources();
    const released: string[] = [];
    const seat = new SharedVpsSeat(resources, new ComputerControl(), value => { released.push(value); });
    try {
      await seat.take(alias, person);
      seat.beginViewer(alias);
      expect(seat.owns(alias, person)).toBe(true);
      vi.advanceTimersByTime(3 * 60_000);
      seat.touchCurrent(alias);
      vi.advanceTimersByTime(60_000);
      expect(seat.owns(alias, person)).toBe(true);
      vi.advanceTimersByTime(60_001);
      expect(seat.owns(alias, person)).toBe(false);
      expect(resources.holder(resource)).toBeUndefined();
      expect(released).toEqual([alias]);
    } finally {
      seat.close();
      vi.useRealTimers();
    }
  });

  it("keeps the seat when a second take of the same lease was already waiting", async () => {
    const resources = new TurnResources();
    const seat = new SharedVpsSeat(resources, new ComputerControl());
    const bot = { threadId: "alpha", generation: "one" };
    resources.claim(resource, bot);
    const first = seat.take(alias, person, undefined, "session-one");
    const second = seat.take(alias, person, undefined, "session-one");
    expect(resources.waiting(resource)).toHaveLength(1);
    resources.release(bot);
    await expect(first).resolves.toMatchObject({ held: true, owned: true });
    await expect(second).resolves.toMatchObject({ held: true, owned: true, acquired: false });
    expect(seat.owns(alias, person, "session-one")).toBe(true);
    expect(resources.holder(resource)?.generation).toBe(person);
    expect(seat.release(alias, person, "session-one")).toBe(true);
    expect(resources.holder(resource)).toBeUndefined();
    seat.close();
  });

  it("does not let a different session's waiter drop the lease the first session won", async () => {
    const resources = new TurnResources();
    const seat = new SharedVpsSeat(resources, new ComputerControl());
    const bot = { threadId: "alpha", generation: "one" };
    resources.claim(resource, bot);
    const winner = seat.take(alias, person, undefined, "session-one");
    const other = seat.take(alias, person, undefined, "session-two");
    resources.release(bot);
    await expect(winner).resolves.toMatchObject({ held: true, owned: true });
    expect(seat.allows(alias, "session-two")).toBe(false);
    expect(seat.release(alias, person, "session-two")).toBe(false);
    expect(resources.holder(resource)?.generation).toBe(person);
    expect(seat.release(alias, person, "session-one")).toBe(true);
    await expect(other).resolves.toMatchObject({ held: true, owned: true });
    expect(seat.allows(alias, "session-two")).toBe(true);
    expect(seat.release(alias, person, "session-two")).toBe(true);
    seat.close();
  });

  it("does not let a different signed-in session release or view the current seat", async () => {
    const seat = new SharedVpsSeat(new TurnResources(), new ComputerControl());
    await seat.take(alias, person, undefined, "session-one");
    expect(seat.allows(alias, "session-one")).toBe(true);
    expect(seat.allows(alias, "session-two")).toBe(false);
    expect(seat.release(alias, person, "session-two")).toBe(false);
    expect(seat.owns(alias, person, "session-one")).toBe(true);
    expect(await seat.take(alias, person, undefined, "session-one")).toMatchObject({ held: true, owned: true, acquired: false });
    expect(seat.release(alias, person, "session-one")).toBe(true);
    seat.close();
  });

  it("keeps a confirmed seat when a retry's HTTP response closes", async () => {
    const seat = new SharedVpsSeat(new TurnResources(), new ComputerControl());
    await seat.take(alias, person, undefined, "one");
    expect(await seat.respond(alias, "take", person, "one", false, () => true, new AbortController().signal)).toBeNull();
    expect(seat.owns(alias, person, "one")).toBe(true);
    seat.close();
  });

  it("releases a newly acquired seat when nobody received its HTTP response", async () => {
    const resources = new TurnResources();
    const seat = new SharedVpsSeat(resources, new ComputerControl());
    expect(await seat.respond(alias, "take", person, "one", false, () => true, new AbortController().signal)).toBeNull();
    expect(resources.holder(resource)).toBeUndefined();
    seat.close();
  });

  it("handles a hand-back before the take response settles", async () => {
    const seat = new SharedVpsSeat(new TurnResources(), new ComputerControl());
    const response = seat.respond(alias, "take", person, "one", false, () => false, new AbortController().signal);
    seat.release(alias, person, "one");
    expect((await response)?.status).toBe(409);
    expect(seat.owns(alias, person, "one")).toBe(false);
    seat.close();
  });

  it("does not leave a seat behind if the bot is reconfigured or its session revoked while waiting", async () => {
    const resources = new TurnResources();
    const seat = new SharedVpsSeat(resources, new ComputerControl());
    const bot = { threadId: "alpha", generation: "one" };
    resources.claim(resource, bot);
    let valid = true;
    const response = seat.respond(alias, "take", person, "one", false, () => false, new AbortController().signal, () => valid);
    valid = false;
    resources.release(bot);
    expect((await response)?.status).toBe(409);
    expect(resources.holder(resource)).toBeUndefined();
    seat.close();
  });

  it("keeps a successful duplicate response when the acquiring response closes", async () => {
    const resources = new TurnResources();
    const seat = new SharedVpsSeat(resources, new ComputerControl());
    const bot = { threadId: "alpha", generation: "one" };
    resources.claim(resource, bot);
    const first = seat.respond(alias, "take", person, "one", false, () => true, new AbortController().signal);
    const second = seat.respond(alias, "take", person, "one", false, () => false, new AbortController().signal);
    resources.release(bot);
    expect(await first).toBeNull();
    expect((await second)?.body.owned).toBe(true);
    expect(seat.owns(alias, person, "one")).toBe(true);
    seat.close();
  });

  it("preserves FIFO when one duplicate waiter is cancelled", async () => {
    const resources = new TurnResources();
    const seat = new SharedVpsSeat(resources, new ComputerControl());
    const alpha = { threadId: "alpha", generation: "one" };
    const beta = { threadId: "beta", generation: "two" };
    resources.claim(resource, alpha);
    seat.note(alias, "alpha:one");
    seat.admit(alias, "alpha:one", "pending");
    const cancel = new AbortController();
    const first = seat.take(alias, person, cancel.signal, "one");
    const second = seat.take(alias, person, undefined, "one");
    resources.startWaiting(resource, beta);
    cancel.abort();
    await expect(first).rejects.toThrow(/cancelled/);
    expect(resources.waiting(resource)).toHaveLength(2);
    seat.finish(alias, "alpha:one", "pending");
    resources.release(alpha);
    expect(resources.claim(resource, beta)).toBe(false);
    await second;
    seat.release(alias, person, "one");
    expect(resources.claim(resource, beta)).toBe(true);
    resources.release(beta);
    seat.close();
  });

  it("reads a frame without taking, queueing, or renewing control", async () => {
    const resources = new TurnResources();
    const seat = new SharedVpsSeat(resources, new ComputerControl());
    await seat.take(alias, person, undefined, "session-one");
    const epoch = seat.frame(alias).epoch;
    seat.note(alias, "observer:turn");
    expect(seat.frame(alias)).toEqual({ epoch, inputPermitted: false, recovering: false, controller: "person" });
    expect(resources.waiting(resource)).toHaveLength(0);
    expect(seat.owns(alias, person, "session-one")).toBe(true);
    expect(seat.admit(alias, "observer:turn", "operation")).toBe("recovering");
    expect(seat.frame(alias).recovering).toBe(false);
    expect(seat.owns(alias, person, "session-one")).toBe(true);
    seat.close();
  });

  it("rejects a mutation until this owner has a fresh observation, including one from the previous epoch", () => {
    const resources = new TurnResources();
    const seat = new SharedVpsSeat(resources, new ComputerControl());
    const first = { threadId: "alpha", generation: "one" };
    const second = { threadId: "beta", generation: "two" };
    resources.claim(resource, first);
    seat.note(alias, "alpha:one");
    expect(seat.admit(alias, "beta:two", "operation")).toBe("recovering");
    expect(seat.admit(alias, "alpha:one", "operation")).toBe("ok");
    seat.finish(alias, "alpha:one", "operation");
    resources.release(first);
    resources.claim(resource, second);
    expect(seat.admit(alias, "alpha:one", "operation")).toBe("recovering");
    expect(seat.admit(alias, "beta:two", "operation")).toBe("stale");
    seat.note(alias, "beta:two");
    expect(seat.admit(alias, "beta:two", "operation")).toBe("ok");
    seat.finish(alias, "beta:two", "operation");
    resources.release(second);
    seat.close();
  });

  it("does not hand the desktop to the next owner while a mutation is still out", async () => {
    const resources = new TurnResources();
    const seat = new SharedVpsSeat(resources, new ComputerControl());
    const alpha = { threadId: "alpha", generation: "one" };
    resources.claim(resource, alpha);
    seat.note(alias, "alpha:one");
    expect(seat.admit(alias, "alpha:one", "operation")).toBe("ok");
    let settled = false;
    const next = seat.take(alias, person).then((result) => { settled = true; return result; });
    resources.release(alpha);
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(seat.recovering(alias)).toBe(true);
    expect(resources.holder(resource)?.threadId).toBe(`shared-vps-recovery:${alias}`);
    expect(seat.finish(alias, "other:turn", "operation")).toBeUndefined();
    expect(seat.recovering(alias)).toBe(true);
    expect(settled).toBe(false);
    seat.finish(alias, "alpha:one", "operation");
    await expect(next).resolves.toMatchObject({ held: true, owned: true });
    expect(seat.recovering(alias)).toBe(false);
    seat.close();
  });

  it("keeps each owner's look and retains unknown-operation recovery barriers", async () => {
    vi.useFakeTimers();
    const resources = new TurnResources();
    const seat = new SharedVpsSeat(resources, new ComputerControl());
    try {
      const alpha = { threadId: "alpha", generation: "one" };
      const beta = { threadId: "beta", generation: "two" };
      resources.claim(resource, alpha);
      seat.note(alias, "alpha:one");
      seat.note(alias, "beta:two");
      expect(seat.admit(alias, "alpha:one", "operation-alpha")).toBe("ok");
      resources.release(alpha);
      expect(seat.recovering(alias)).toBe(true);
      vi.advanceTimersByTime(45_000);
      // A timed-out reply is still an unknown outcome; only explicit recovery may clear its journal barrier.
      expect(seat.recovering(alias)).toBe(true);
      await seat.recover(alias, "a".repeat(64), async () => {});
      expect(seat.recovering(alias)).toBe(false);
      resources.claim(resource, beta);
      expect(seat.admit(alias, "beta:two", "operation-beta")).toBe("stale");
      seat.note(alias, "beta:two");
      expect(seat.admit(alias, "beta:two", "operation-beta-2")).toBe("ok");
      seat.finish(alias, "beta:two", "operation-beta-2");
      resources.release(beta);
    } finally {
      seat.close();
      vi.useRealTimers();
    }
  });

  it("releases only the revoked session's seat", async () => {
    const resources = new TurnResources();
    const seat = new SharedVpsSeat(resources, new ComputerControl());
    await seat.take(alias, person, undefined, "session-one");
    seat.releaseSession("session-two");
    expect(seat.owns(alias, person, "session-one")).toBe(true);
    seat.releaseSession("session-one");
    expect(seat.owns(alias, person, "session-one")).toBe(false);
    expect(resources.holder(resource)).toBeUndefined();
    seat.close();
  });
});

it("observing a shared lease does not extend it, while explicit renewal never retakes or releases another owner", async () => {
  vi.useFakeTimers(); const resources = new TurnResources(), seat = new SharedVpsSeat(resources, new ComputerControl());
  const signal = new AbortController().signal;
  try {
    await seat.take(alias, person, undefined, "one");
    vi.advanceTimersByTime(29_000);
    expect((await seat.respond(alias, "renew", person, "one", false, () => false, signal))?.body.owned).toBe(true);
    expect((await seat.respond(alias, "check", person, "one", false, () => false, signal, () => true, true))?.body.owned).toBe(true);
    vi.advanceTimersByTime(1_001); expect(seat.owns(alias, person, "one")).toBe(false);
    expect((await seat.respond(alias, "renew", person, "one", false, () => false, signal))?.body.owned).toBe(false);
    expect(resources.holder(resource)).toBeUndefined();
    await seat.take(alias, "new-lease", undefined, "two");
    expect((await seat.respond(alias, "renew", person, "one", false, () => false, signal))?.body.owned).toBe(false);
    expect((await seat.respond(alias, "release", undefined, "two", false, () => false, signal))?.status).toBe(400);
    expect((await seat.respond(alias, "release", person, "one", false, () => false, signal))?.body.released).toBe(false);
    expect(seat.owns(alias, "new-lease", "two")).toBe(true);
    expect((await seat.respond(alias, "release", "new-lease", "two", false, () => false, signal))?.body.released).toBe(true);
  } finally { seat.close(); vi.useRealTimers(); }
});

it("bounds explicit renewals to sixty seconds even with a viewer heartbeat", async () => {
  vi.useFakeTimers(); const resources = new TurnResources(), seat = new SharedVpsSeat(resources, new ComputerControl());
  const signal = new AbortController().signal;
  try {
    await seat.take(alias, person, undefined, "one"); seat.beginViewer(alias); vi.advanceTimersByTime(10_000);
    expect((await seat.respond(alias, "check", person, "one", false, () => false, signal))?.body.owned).toBe(true);
    vi.advanceTimersByTime(20_000); expect(seat.owns(alias, person, "one")).toBe(true);
    expect((await seat.respond(alias, "renew", person, "one", false, () => false, signal))?.body.owned).toBe(true);
    vi.advanceTimersByTime(30_000); seat.touchCurrent(alias);
    vi.advanceTimersByTime(29_000); expect(seat.owns(alias, person, "one")).toBe(true);
    expect((await seat.respond(alias, "check", person, "one", false, () => false, signal, () => true, true))?.body.owned).toBe(true);
    vi.advanceTimersByTime(1001); expect(seat.owns(alias, person, "one")).toBe(false); expect(resources.holder(resource)).toBeUndefined();
  } finally { seat.close(); vi.useRealTimers(); }
});

it("interrupts an idle bot synchronously without journaling a viewer that never connected", async () => {
  const resources = new TurnResources(), drain = vi.fn();
  const seat = new SharedVpsSeat(resources, new ComputerControl(), drain);
  const bot = { threadId: "active", generation: "one" };
  resources.claim(resource, bot);
  const grant = seat.take(alias, person);
  expect(seat.owns(alias, person)).toBe(true);
  await grant;
  expect(seat.unresolved(alias)).toEqual([]);
  expect(seat.release(alias, person)).toBe(true);
  expect(drain).not.toHaveBeenCalled();
  expect(resources.owns(resource, bot)).toBe(true);
  expect(seat.recovering(alias)).toBe(false);
  expect(() => seat.beginViewer(alias)).toThrow();
  await seat.close();
});

it("never restores a bot turn that ended during person control", async () => {
  const resources = new TurnResources(), seat = new SharedVpsSeat(resources, new ComputerControl());
  const bot = { threadId: "active", generation: "one" };
  resources.claim(resource, bot);
  await seat.take(alias, person);
  seat.beginViewer(alias);
  seat.beginViewer(alias);
  expect(seat.unresolved(alias)).toHaveLength(1);
  resources.release(bot);
  seat.release(alias, person);
  expect(resources.free(resource)).toBe(true);
  expect(seat.unresolved(alias)).toEqual([]);
  await seat.close();
});

it("rejects a delayed take after a keepalive release without affecting other sessions", async () => {
  const resources = new TurnResources(), seat = new SharedVpsSeat(resources, new ComputerControl());
  const respond = (action: string, session = "one") => seat.respond(alias, action, person, session, false, () => false, new AbortController().signal);
  await respond("release");
  expect((await respond("take"))?.status).toBe(409);
  expect(resources.free(resource)).toBe(true);
  expect((await respond("take", "other"))?.body.owned).toBe(true);
  expect(seat.hasViewer(alias, person, "other")).toBe(false);
  seat.beginViewer(alias);
  expect(seat.hasViewer(alias, person, "other")).toBe(true);
  expect(seat.hasViewer(alias, person, "one")).toBe(false);
  await seat.close();
});

it("reclaims only the same session, drains the old viewer and ignores late release and input", async () => {
  const resources = new TurnResources();
  let disconnected!: () => void;
  const seat = new SharedVpsSeat(resources, new ComputerControl(), () => new Promise<void>(resolve => { disconnected = resolve; }));
  const post = (action: string, id: string, session = "one", cancel = new AbortController()) =>
    seat.respond(alias, action, id, session, false, () => false, cancel.signal, () => true, false, true);
  await post("take", person);
  const detach = seat.beginViewer(alias);
  const cancel = new AbortController();
  const other = post("take", "different", "two", cancel);
  expect(seat.owns(alias, person, "one")).toBe(true);
  cancel.abort();
  await expect(other).rejects.toMatchObject({ status: 499 });
  const next = post("take", "replacement");
  expect(seat.owns(alias, person, "one")).toBe(false);
  expect(seat.owns(alias, "replacement", "one")).toBe(false);
  disconnected();
  expect((await next)?.body.owned).toBe(true);
  detach();
  expect((await post("take", person))?.status).toBe(409);
  expect((await post("release", person))?.body.released).toBe(false);
  expect((await post("activity", person))?.body.owned).toBe(false);
  expect(seat.owns(alias, "replacement", "one")).toBe(true);
  await seat.close();
});

it("returns to the bot five minutes after the last input even when control is being renewed", async () => {
  vi.useFakeTimers();
  const resources = new TurnResources(), seat = new SharedVpsSeat(resources, new ComputerControl());
  const bot = { threadId: "bot", generation: "turn" };
  const post = (action: string) => seat.respond(alias, action, person, "one", false, () => false, new AbortController().signal);
  try {
    resources.claim(resource, bot);
    await post("take");
    seat.beginViewer(alias);
    const minute = async () => {
      for (let n = 0; n < 3; n++) { vi.advanceTimersByTime(20_000); await post("renew"); }
    };
    for (let n = 0; n < 4; n++) await minute();
    await post("activity");
    for (let n = 0; n < 4; n++) await minute();
    vi.advanceTimersByTime(59_999);
    expect(seat.owns(alias, person, "one")).toBe(true);
    await post("renew");
    vi.advanceTimersByTime(1);
    expect(resources.owns(resource, bot)).toBe(true);
    expect(seat.unresolved(alias)).toEqual([]);
  } finally { await seat.close(); vi.useRealTimers(); }
});

it("allows a short reconnect but drops a disconnected viewer even if a stuck panel renews", async () => {
  vi.useFakeTimers();
  const seat = new SharedVpsSeat(new TurnResources(), new ComputerControl());
  try {
    await seat.take(alias, person);
    seat.beginViewer(alias)();
    vi.advanceTimersByTime(10_000);
    const detach = seat.beginViewer(alias);
    vi.advanceTimersByTime(10_000);
    expect(seat.owns(alias, person)).toBe(true);
    detach();
    await seat.respond(alias, "renew", person, "loopback", false, () => false, new AbortController().signal);
    vi.advanceTimersByTime(15_000);
    expect(seat.owns(alias, person)).toBe(false);
    expect(seat.recovering(alias)).toBe(false);
  } finally { await seat.close(); vi.useRealTimers(); }
});

it("supersedes a pending request from the same session without bypassing a write", async () => {
  const resources = new TurnResources(), seat = new SharedVpsSeat(resources, new ComputerControl());
  resources.claim(resource, { threadId: "bot", generation: "turn" });
  seat.note(alias, "bot:turn");
  expect(seat.admit(alias, "bot:turn", "pending")).toBe("ok");
  const old = seat.take(alias, "abandoned", undefined, "one", false, true);
  const next = seat.take(alias, "current", undefined, "one", false, true);
  await expect(old).rejects.toMatchObject({ status: 499 });
  expect(seat.owns(alias, "current")).toBe(false);
  seat.finish(alias, "bot:turn", "pending");
  expect((await next).owned).toBe(true);
  expect(seat.owns(alias, "current")).toBe(true);
  await seat.close();
});
