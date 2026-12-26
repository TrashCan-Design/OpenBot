import { afterEach, describe, expect, it, vi } from "vitest";
import type { BotRecord, Message } from "../store.ts";
import { createSignInSettle } from "./sign-in-settle.ts";
import { ComputerControl } from "../computer-control.ts";
import { computerControlRequest, releaseUnscopedComputerControl } from "./computer-control-request.ts";

afterEach(() => vi.useRealTimers());
describe("captured desktop control requests", () => {
  it("expires a lost client, observes without extending, and never reacquires through renewal", async () => {
    vi.useFakeTimers();
    const controls = new ComputerControl();
    const request = (action: string, lease = "lease-a") => computerControlRequest({ controls, key: "physical-profile", action, lease, changing: false, current() {}, async export() {} });
    expect((await request("take")).body).toMatchObject({ owned: true, acquired: true });
    vi.advanceTimersByTime(40_000);
    expect((await request("check")).body).toMatchObject({ held: true, owned: true });
    vi.advanceTimersByTime(20_000);
    expect((await request("renew")).body).toMatchObject({ owned: false });
    expect(controls.snapshot("physical-profile").held).toBe(false);
    await request("take", "lease-b");
    expect((await request("renew")).body).toMatchObject({ owned: false });
    expect(controls.ownsLease("physical-profile", "lease-b")).toBe(true);
    await request("release", "lease-b");
  });
  it("renews only its exact hold and protects a newer holder during awaited export", async () => {
    vi.useFakeTimers(); const controls = new ComputerControl(); let exports = 0;
    controls.acquireLease("desktop", "old", { armed: true });
    const request = (action: string, lease: string) => computerControlRequest({ controls, key: "desktop", action, lease, changing: false, current() {}, async export() {
      exports++; controls.releaseLease("desktop", "old"); controls.acquireLease("desktop", "new", { armed: true });
    } });
    vi.advanceTimersByTime(40_000); await request("renew", "old"); vi.advanceTimersByTime(30_000);
    expect(controls.ownsLease("desktop", "old")).toBe(true);
    expect((await request("release", "old")).body).toMatchObject({ released: false });
    expect(exports).toBe(1);
    expect((await request("release", "old")).body).toMatchObject({ released: false }); expect(exports).toBe(1);
    expect(controls.ownsLease("desktop", "new")).toBe(true); controls.release("desktop");
  });
  it("refuses stale authority, lifecycle changes, and failed export without destroying the hold", async () => {
    const controls = new ComputerControl(); let current = true, exported = false;
    const input = { controls, key: "desktop", action: "take", lease: "lease", changing: true, current() { if (!current) throw new Error("stale"); }, async export() { exported = true; throw new Error("vault unavailable"); } };
    expect((await computerControlRequest(input)).status).toBe(409); expect(controls.snapshot("desktop").held).toBe(false);
    await computerControlRequest({ ...input, changing: false });
    await expect(computerControlRequest({ ...input, action: "release" })).rejects.toThrow("vault unavailable");
    expect(exported).toBe(true); expect(controls.ownsLease("desktop", "lease")).toBe(true);
    current = false; await expect(computerControlRequest({ ...input, action: "renew" })).rejects.toThrow("stale"); controls.release("desktop");
    expect((await computerControlRequest({ ...input, current() {}, lease: undefined, action: "renew" })).status).toBe(400);
  });
});


function deferred() {
  let resolve!: () => void, reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

describe("shared profile lease requirement", () => {
  it("rejects every missing-lease action before exporting or mutating an existing hold", async () => {
    let changes = 0, exports = 0;
    const controls = new ComputerControl(() => { changes++; });
    controls.acquireLease("shared", "owner", { armed: true });
    const before = controls.snapshot("shared"), previousChanges = changes;
    for (const action of ["take", "release", "check", "renew"]) {
      const answer = await computerControlRequest({ controls, key: "shared", action, requireLease: true, changing: true, current() {}, async export() { exports++; } });
      expect(answer).toMatchObject({ status: 400, body: { error: expect.stringContaining("controlLeaseId") } });
      expect(controls.snapshot("shared")).toEqual(before);
      expect(controls.ownsLease("shared", "owner")).toBe(true);
    }
    expect(exports).toBe(0); expect(changes).toBe(previousChanges);
    controls.releaseLease("shared", "owner");
    expect((await computerControlRequest({ controls, key: "shared", action: "take", requireLease: true, changing: false, current() {}, async export() { exports++; } })).status).toBe(400);
    expect(controls.snapshot("shared").held).toBe(false); expect(exports).toBe(0);
  });
  it("preserves ordinary legacy take and exported release without requiring a lease", async () => {
    const controls = new ComputerControl(); let exports = 0;
    const input = { controls, key: "ordinary", changing: false, current() {}, async export() { exports++; } };
    expect((await computerControlRequest({ ...input, action: "take" })).body).toMatchObject({ held: true });
    expect(exports).toBe(0);
    expect((await computerControlRequest({ ...input, action: "release" })).body).toMatchObject({ held: false });
    expect(exports).toBe(1);
  });
  it.each(["stale", "cancelled"])("retains the exact hold when authority becomes %s during awaited export", async reason => {
    const controls = new ComputerControl(), gate = deferred(), entered = deferred(), cancellation = new AbortController(); let live = true;
    controls.acquireLease("shared", "owner", { armed: true });
    const release = computerControlRequest({ controls, key: "shared", action: "release", lease: "owner", requireLease: true, changing: false,
      current() { cancellation.signal.throwIfAborted(); if (!live) throw new Error("stale"); }, async export() { entered.resolve(); await gate.promise; } });
    await entered.promise;
    if (reason === "cancelled") cancellation.abort(new Error("cancelled")); else live = false;
    const failure = expect(release).rejects.toThrow(reason);
    gate.resolve(); await failure;
    expect(controls.ownsLease("shared", "owner")).toBe(true);
    controls.releaseLease("shared", "owner");
  });
  it("propagates failed asynchronous export and retains the current lease", async () => {
    const controls = new ComputerControl(), gate = deferred(), entered = deferred();
    controls.acquireLease("shared", "owner", { armed: true });
    const release = computerControlRequest({ controls, key: "shared", action: "release", lease: "owner", requireLease: true, changing: false, current() {}, async export() { entered.resolve(); await gate.promise; } });
    await entered.promise;
    const failure = expect(release).rejects.toThrow("vault unavailable"); gate.reject(new Error("vault unavailable")); await failure;
    expect(controls.ownsLease("shared", "owner")).toBe(true); controls.releaseLease("shared", "owner");
  });
  it.each([false, true])("does not reacquire or release a replacement after the old lease expires during export (replacement=%s)", async replacement => {
    vi.useFakeTimers();
    const controls = new ComputerControl(), gate = deferred(), entered = deferred(); let exports = 0;
    controls.acquireLease("shared", "old", { armed: true });
    const input = { controls, key: "shared", lease: "old", requireLease: true, changing: false, current() {}, async export() { exports++; entered.resolve(); await gate.promise; } };
    const release = computerControlRequest({ ...input, action: "release" });
    await entered.promise; vi.advanceTimersByTime(60_000);
    expect(controls.ownsLease("shared", "old")).toBe(false);
    if (replacement) controls.acquireLease("shared", "new", { armed: true });
    gate.resolve(); expect((await release).body).toMatchObject({ released: false, held: replacement });
    expect((await computerControlRequest({ ...input, action: "renew" })).body).toMatchObject({ owned: false, held: replacement });
    expect(exports).toBe(1); expect(controls.ownsLease("shared", "new")).toBe(replacement);
    controls.release("shared");
  });
});


describe("guarded shared-profile handoff before control", () => {
  it("takes the lease only after a guarded preparation finishes", async () => {
    const controls = new ComputerControl(), entered = deferred(), finish = deferred();
    const pending = computerControlRequest({ controls, key: "shared", action: "take", lease: "owner", requireLease: true, changing: false,
      current() {}, async export() {}, async beforeTake(current) { current(); entered.resolve(); await finish.promise; current(); },
    });
    await entered.promise; expect(controls.snapshot("shared").held).toBe(false);
    finish.resolve(); expect((await pending).body).toMatchObject({ owned: true, acquired: true });
    controls.releaseLease("shared", "owner");
  });
  it.each(["lease", "legacy"])("refuses a raced %s holder after awaited preparation without mutating it", async kind => {
    const controls = new ComputerControl(), entered = deferred(), finish = deferred();
    const pending = computerControlRequest({ controls, key: "shared", action: "take", lease: "old", requireLease: true, changing: false, current() {}, async export() {},
      async beforeTake() { entered.resolve(); await finish.promise; },
    });
    await entered.promise;
    if (kind === "lease") controls.acquireLease("shared", "new", { armed: true }); else controls.take("shared");
    const snapshot = controls.snapshot("shared"), failure = expect(pending).rejects.toMatchObject({ status: 409 });
    finish.resolve(); await failure;
    expect(controls.snapshot("shared")).toEqual(snapshot);
    expect(controls.ownsLease("shared", "old")).toBe(false);
    expect(controls.ownsLease("shared", "new")).toBe(kind === "lease"); controls.release("shared");
  });
  it("refuses cancelled authority after awaited preparation before acquiring any lease", async () => {
    const controls = new ComputerControl(), entered = deferred(), finish = deferred(), cancellation = new AbortController();
    const pending = computerControlRequest({ controls, key: "shared", action: "take", lease: "owner", requireLease: true, changing: false,
      current() { cancellation.signal.throwIfAborted(); }, async export() {}, async beforeTake() { entered.resolve(); await finish.promise; },
    });
    await entered.promise; cancellation.abort(new Error("cancelled"));
    const failure = expect(pending).rejects.toThrow("cancelled"); finish.resolve(); await failure;
    expect(controls.snapshot("shared").held).toBe(false);
  });
  it("does not prepare already-held, legacy, invalid, missing-lease, or lifecycle-refused requests", async () => {
    const controls = new ComputerControl(); let calls = 0;
    const input = { controls, key: "shared", action: "take", lease: "owner", changing: false, current() {}, async export() {}, async beforeTake() { calls++; } };
    controls.acquireLease("shared", "existing", { armed: true });
    expect((await computerControlRequest(input)).body).toMatchObject({ owned: false, acquired: false });
    expect(controls.ownsLease("shared", "existing")).toBe(true); controls.releaseLease("shared", "existing");
    expect((await computerControlRequest({ ...input, requireLease: true, lease: undefined })).status).toBe(400);
    expect((await computerControlRequest({ ...input, changing: true })).status).toBe(409);
    expect((await computerControlRequest({ ...input, action: "invalid" })).status).toBe(400);
    expect((await computerControlRequest({ ...input, lease: undefined })).body).toMatchObject({ held: true });
    expect(calls).toBe(0); controls.release("shared");
  });
  it("propagates preparation failure without taking control", async () => {
    const controls = new ComputerControl();
    await expect(computerControlRequest({ controls, key: "shared", action: "take", lease: "owner", changing: false, current() {}, async export() {}, async beforeTake() { throw new Error("admission refused"); } })).rejects.toThrow("admission refused");
    expect(controls.snapshot("shared").held).toBe(false);
  });
});


it.each(["done", "cancelled"] as const)("does not let an older sign-in %s release a newer ordinary VM or VPS viewer lease", async outcome => {
  const controls = new ComputerControl();
  for (const key of ["ordinary-vm-bot", "ordinary-vps-bot", "computer:vm:profile", "computer:vps:fixture:profile"]) {
    controls.acquireLease(key, "old-window", { armed: true });
    controls.releaseLease(key, "old-window"); controls.acquireLease(key, "new-window", { armed: true });
    const bot = { id: "bot", threadId: "old-thread" } as BotRecord;
    const message = { id: "old-card", at: 1, role: "bot", kind: "signin", signIn: { site: "fixture", url: "https://fixture.invalid", place: "vm" } } as Message;
    const settlement = createSignInSettle({
      store: { bot: () => bot, activePath: () => [message], patchMessage: (_thread, _id, patch) => Object.assign(message, patch) },
      signInMessage: () => message, answerCardNode: () => true, releaseCardNode() {}, resumableCards: () => [], parkedDirect: () => undefined,
      settleHelp: () => [key], handBackBrowser() {}, releaseComputer: target => releaseUnscopedComputerControl(controls, target), computerKey: () => key,
    });
    expect(settlement.settle(bot.id, bot.threadId, message.id, outcome).status).toBe(200);
    expect(message.signIn?.[outcome === "done" ? "done" : "cancelled"]).toBe(true);
    expect(controls.ownsLease(key, "new-window")).toBe(true);
    const manual = await computerControlRequest({ controls, key, action: "release", changing: false, current() {}, async export() {} });
    expect(manual.body).toMatchObject({ held: false });
  }
  controls.take("unleased-legacy-bot"); releaseUnscopedComputerControl(controls, "unleased-legacy-bot");
  expect(controls.snapshot("unleased-legacy-bot").held).toBe(false);
});
