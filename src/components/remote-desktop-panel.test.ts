import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";

import { boatCapableEngine, isActiveTurnRefusal, isRemoteScreenshotContention, remoteScreenshotSource } from "@/lib/remote-desktop";
import type { InstanceInfo } from "@/state/store";
import { CLOUD_COMPUTER_BUSY_ERROR } from "../../shared/computer-contention";
import { openNativeDesktopViewer, closeAllNativeDesktopViewers, nativeDesktopViewerForBot, nativeDesktopViewerStateClosed, activeNativeDesktopViewer, closeNativeDesktopViewerForBot } from "@/lib/remote-desktop";

describe("remote VPS preview", () => {
  it("runs the cloud computer on the bot's own engine, never on a swapped-in Boat runner", () => {
    const plain = { instanceId: "plain", driverKind: "openai-compat", snapshot: { state: "available" }, capabilities: { computerMcp: false } } as InstanceInfo;
    const tools = { ...plain, instanceId: "tools", driverKind: "claude", capabilities: { computerMcp: true } } as InstanceInfo;
    expect(boatCapableEngine([plain, tools], "plain")).toBeUndefined();
    expect(boatCapableEngine([plain, tools], "tools")).toBe(tools);
    expect(boatCapableEngine([plain, { ...tools, snapshot: { state: "unavailable" } }], "tools")?.snapshot.state).toBe("unavailable");
    expect(boatCapableEngine([plain, tools])).toBeUndefined();
  });
  it("retries only known transient contention, not permanent 409 failures", () => {
    expect(isRemoteScreenshotContention({ status: 409, message: "this bot's cloud computer is being changed — wait for it to finish" })).toBe(true);
    expect(isRemoteScreenshotContention({ status: 409, message: "the VPS is being prepared — try again shortly" })).toBe(true);
    for (const message of ["VPS is not configured", "The VPS computer is not ready", "Choose Cloud computer before changing or opening this cloud computer. Auto only checks existing computer state."]) {
      expect(isRemoteScreenshotContention({ status: 409, message })).toBe(false);
    }
    expect(isRemoteScreenshotContention({ status: 503, message: "this bot's cloud computer is being changed — wait for it to finish" })).toBe(false);
  });
  it("recognises the active-turn refusal as a wait, not a fault", () => {
    const message = CLOUD_COMPUTER_BUSY_ERROR;
    expect(isActiveTurnRefusal({ status: 409, message })).toBe(true);
    expect(isActiveTurnRefusal(new Error(message))).toBe(true);
    expect(isActiveTurnRefusal({ status: 409, message: `computer: ${message}` })).toBe(true);
    expect(isActiveTurnRefusal({ status: 503, message })).toBe(false);
    expect(isActiveTurnRefusal({ status: 409, message: "this bot's cloud computer is being changed — wait for it to finish" })).toBe(false);
    expect(isActiveTurnRefusal(null)).toBe(false);
  });

  it("accepts only validated screenshot response shapes", () => {
    expect(remoteScreenshotSource({ png: "aGVsbG8=", format: "png" }))
      .toBe("data:image/png;base64,aGVsbG8=");
    expect(remoteScreenshotSource({ png: "aGVsbG8=", format: "jpeg" }))
      .toBe("data:image/jpeg;base64,aGVsbG8=");
    expect(remoteScreenshotSource({ image: "data:image/png;base64,aGVsbG8=" }))
      .toBe("data:image/png;base64,aGVsbG8=");
  });

  it("rejects malformed formats and payloads", () => {
    expect(remoteScreenshotSource({ png: "<svg onload=alert(1)>", format: "png" })).toBeNull();
    expect(remoteScreenshotSource({ png: "aGVsbG8=", format: "image/svg+xml" })).toBeNull();
    expect(remoteScreenshotSource({ image: "data:image/svg+xml;base64,aGVsbG8=" })).toBeNull();
    expect(remoteScreenshotSource({ format: "png" })).toBeNull();
    expect(remoteScreenshotSource(null)).toBeNull();
  });
});

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};
const drain = async () => { for (let i = 0; i < 35; i++) await Promise.resolve(); };
type NativeOptions = Parameters<typeof openNativeDesktopViewer>[0];
const fixtures: ReturnType<typeof nativeFixture>[] = [];
function nativeFixture() {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  const fixture = {
    calls, holder: undefined as string | undefined, current: true, nativeContext: null as string | null,
    renewOwned: true, failRelease: false, checkOwned: undefined as boolean | undefined, failJoin: false, openResult: true,
    heldJoin: undefined as ReturnType<typeof deferred<unknown>> | undefined,
    heldClose: undefined as ReturnType<typeof deferred<unknown>> | undefined,
    heldOpen: undefined as ReturnType<typeof deferred<boolean>> | undefined,
  };
  const bridge = {
    open: vi.fn(async (_url: string, _title: string, context: string) => { fixture.nativeContext = context; return fixture.heldOpen ? fixture.heldOpen.promise : fixture.openResult; }),
    close: vi.fn(async (context: string) => { if (fixture.nativeContext !== context) return false; fixture.nativeContext = null; return true; }),
  };
  const request = vi.fn(async (path: string, init: RequestInit): Promise<unknown> => {
    const body = JSON.parse(String(init.body)); calls.push({ path, body });
    if (path.includes("/viewer-close?")) return fixture.heldClose ? fixture.heldClose.promise : { closed: true };
    if (path.includes("/join?")) {
      if (fixture.failJoin) throw new Error("Fixture join failed");
      return fixture.heldJoin ? fixture.heldJoin.promise : { joinUrl: "/vps-viewer/abcdefghijklmnopqrstuvwx/vnc.html", viewer: { id: "abcdefghijklmnopqrstuvwx", basePath: "/vps-viewer/abcdefghijklmnopqrstuvwx/" } };
    }
    if (body.action === "take") { fixture.holder = body.controlLeaseId; return { held: true, owned: true }; }
    if (body.action === "renew") return { held: fixture.renewOwned, owned: fixture.renewOwned };
    if (body.action === "check") return { held: true, owned: fixture.checkOwned ?? fixture.holder === body.controlLeaseId };
    if (fixture.failRelease) throw new Error("Fixture release failed");
    const released = fixture.holder === body.controlLeaseId; if (released) fixture.holder = undefined;
    return { held: Boolean(fixture.holder), released };
  });
  const options: NativeOptions = { botId: "scout", threadId: "actual-task / selected", title: "Scout desktop", origin: "https://app.example", viewer: bridge, request, current: () => fixture.current };
  return Object.assign(fixture, { options, bridge, request });
}
afterEach(async () => {
  for (const fixture of fixtures) { fixture.failRelease = false; fixture.heldClose = undefined; fixture.heldOpen?.resolve(false); }
  await drain(); await closeAllNativeDesktopViewers(); fixtures.length = 0; vi.useRealTimers();
});

describe("captured native desktop windows", () => {
  it("carries the same actual thread and lease through real HTTP take, renewal, join and exact hand-back", async () => {
    const seen: Array<{ path: URL; body: Record<string, unknown> }> = [];
    let holder: string | undefined;
    const server = createServer(async (request, response) => {
      let body = ""; for await (const bytes of request) body += bytes;
      const parsed = JSON.parse(body), path = new URL(request.url!, "http://fixture"); seen.push({ path, body: parsed });
      response.setHeader("content-type", "application/json");
      if (path.pathname.endsWith("/join")) return response.end(JSON.stringify({ joinUrl: "/vps-viewer/abcdefghijklmnopqrstuvwx/vnc.html", viewer: { id: "abcdefghijklmnopqrstuvwx", basePath: "/vps-viewer/abcdefghijklmnopqrstuvwx/" } }));
      if (path.pathname.endsWith("/viewer-close")) return response.end('{"closed":true}');
      if (parsed.action === "take") holder = parsed.controlLeaseId;
      if (parsed.action === "release") { const released = holder === parsed.controlLeaseId; if (released) holder = undefined; return response.end(JSON.stringify({ held: Boolean(holder), released })); }
      response.end(JSON.stringify({ held: Boolean(holder), owned: holder === parsed.controlLeaseId }));
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); if (!address || typeof address === "string") throw new Error("Fixture endpoint unavailable");
    const origin = `http://127.0.0.1:${address.port}`, fixture = nativeFixture(); fixtures.push(fixture);
    try {
      const handle = await openNativeDesktopViewer({ ...fixture.options, origin, request: async (path, init) => { const response = await fetch(new URL(path, origin), init); if (!response.ok) throw new Error("Fixture API refused"); return response.json(); } });
      const lease = holder!;
      expect(handle.contextId).not.toBe("scout"); expect(handle.contextId.length).toBeLessThanOrEqual(120);
      expect(nativeDesktopViewerForBot(handle.contextId, "scout", "actual-task / selected")).toBe(true);
      expect(seen.slice(0, 3).map(call => call.body.action ?? "join")).toEqual(["take", "renew", "join"]);
      for (const call of seen) { expect(call.path.searchParams.get("threadId")).toBe("actual-task / selected"); expect(call.path.searchParams.get("controlLeaseId")).toBe(lease); }
      expect(fixture.bridge.open.mock.calls[0]?.[0]).toBe(`${origin}/vps-viewer/abcdefghijklmnopqrstuvwx/vnc.html`);
      expect(await nativeDesktopViewerStateClosed("scout")).toBeUndefined();
      await nativeDesktopViewerStateClosed(handle.contextId); expect(holder).toBeUndefined();
      expect(seen.at(-2)?.path.searchParams.get("viewerId")).toBe("abcdefghijklmnopqrstuvwx");
      expect(seen.at(-1)?.body).toEqual({ action: "release", controlLeaseId: lease });
      const count = seen.length; await handle.close(); expect(seen).toHaveLength(count);
    } finally { await closeAllNativeDesktopViewers(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });

  it("renews while join is pending, stops on an expired lease and closes only the late captured handle", async () => {
    vi.useFakeTimers(); const fixture = nativeFixture(); fixtures.push(fixture); fixture.heldJoin = deferred();
    const opening = openNativeDesktopViewer(fixture.options), rejected = expect(opening).rejects.toThrow();
    await drain(); expect(fixture.calls.map(call => call.body.action ?? "join")).toEqual(["take", "renew", "join"]);
    await vi.advanceTimersByTimeAsync(20000); expect(fixture.calls.filter(call => call.body.action === "renew")).toHaveLength(2);
    fixture.renewOwned = false; await vi.advanceTimersByTimeAsync(20000); await rejected;
    expect(fixture.calls.filter(call => call.body.action === "take")).toHaveLength(1); expect(fixture.holder).toBeUndefined(); expect(fixture.bridge.open).not.toHaveBeenCalled();
    fixture.holder = "newer-foreign-lease";
    fixture.heldJoin.resolve({ joinUrl: "/vps-viewer/lateabcdefghijklmnopqrst/vnc.html" }); await drain();
    expect(fixture.calls.filter(call => call.path.includes("viewer-close")).at(-1)?.path).toContain("viewerId=lateabcdefghijklmnopqrst"); expect(fixture.holder).toBe("newer-foreign-lease");
  });

  it("ignores an old window close after a new window owns another lease", async () => {
    const fixture = nativeFixture(); fixtures.push(fixture);
    const first = await openNativeDesktopViewer(fixture.options), oldLease = fixture.holder;
    const second = await openNativeDesktopViewer(fixture.options), nextLease = fixture.holder;
    expect(nextLease).not.toBe(oldLease); expect(second.contextId).not.toBe(first.contextId);
    const count = fixture.calls.length;
    expect(await nativeDesktopViewerStateClosed(first.contextId)).toBeUndefined(); await first.close();
    expect(fixture.calls).toHaveLength(count); expect(fixture.holder).toBe(nextLease); expect(fixture.nativeContext).toBe(second.contextId);
    expect(nativeDesktopViewerForBot(second.contextId, "scout")).toBe(true); await second.close();
  });

  it("cancels a deferred native open and fences new opens until its acknowledgement settles", async () => {
    const fixture = nativeFixture(); fixtures.push(fixture); fixture.heldOpen = deferred();
    const controller = new AbortController(), opening = openNativeDesktopViewer({ ...fixture.options, signal: controller.signal });
    const rejected = expect(opening).rejects.toThrow(); await drain(); expect(fixture.bridge.open).toHaveBeenCalledOnce();
    const oldContext = fixture.bridge.open.mock.calls[0][2]; controller.abort(); await rejected;
    expect(fixture.holder).toBeUndefined(); expect(fixture.nativeContext).toBeNull();
    await expect(openNativeDesktopViewer(fixture.options)).rejects.toThrow("still opening");
    fixture.heldOpen.resolve(true); await drain(); fixture.heldOpen = undefined;
    const newer = await openNativeDesktopViewer(fixture.options); await nativeDesktopViewerStateClosed(oldContext);
    expect(fixture.nativeContext).toBe(newer.contextId); expect(fixture.holder).toBeTruthy(); await newer.close();
  });

  it.each(["join", "open"])("releases only its captured lease when %s fails", async failure => {
    const fixture = nativeFixture(); fixtures.push(fixture); fixture.failJoin = failure === "join"; fixture.openResult = failure !== "open";
    await expect(openNativeDesktopViewer(fixture.options)).rejects.toThrow(); expect(fixture.holder).toBeUndefined();
    expect(fixture.calls.filter(call => call.body.action === "release")).toHaveLength(1);
    if (failure === "open") expect(fixture.calls.find(call => call.path.includes("viewer-close"))?.path).toContain("viewerId=abcdefghijklmnopqrstuvwx");
    else expect(fixture.calls.some(call => call.path.includes("viewer-close"))).toBe(false);
  });

  it("waits past five seconds for confirmed hand-back and never releases ahead of export", async () => {
    vi.useFakeTimers(); const fixture = nativeFixture(); fixtures.push(fixture);
    const handle = await openNativeDesktopViewer(fixture.options); fixture.heldClose = deferred();
    let complete = false; const closing = handle.close().then(() => { complete = true; }); await drain();
    await vi.advanceTimersByTimeAsync(12000); expect(complete).toBe(false); expect(fixture.holder).toBeTruthy();
    expect(fixture.calls.some(call => call.body.action === "release")).toBe(false);
    fixture.heldClose.resolve({ closed: true }); await closing; expect(fixture.holder).toBeUndefined();
  });

  it("retains uncertain cleanup, refuses a new take, and accepts only a passive proof that the old lease is absent", async () => {
    const fixture = nativeFixture(); fixtures.push(fixture); const handle = await openNativeDesktopViewer(fixture.options);
    fixture.failRelease = true; fixture.checkOwned = true;
    await expect(handle.close()).rejects.toThrow("hand-back is incomplete");
    await expect(openNativeDesktopViewer(fixture.options)).rejects.toThrow("hand-back is incomplete");
    expect(fixture.calls.filter(call => call.body.action === "take")).toHaveLength(1);
    fixture.holder = "another-client"; fixture.checkOwned = false; await handle.close();
    expect(fixture.holder).toBe("another-client"); expect(fixture.calls.at(-1)?.body).toMatchObject({ action: "check", observe: true });
    fixture.failRelease = false;
  });

  it("preserves an externally held provider desktop without taking, renewing or releasing it", async () => {
    const fixture = nativeFixture(); fixtures.push(fixture); fixture.holder = "another-client";
    fixture.request.mockImplementation(async (path, init) => { fixture.calls.push({ path, body: JSON.parse(String(init.body)) }); return { joinUrl: "https://provider.example/view?capability=fixture" }; });
    const handle = await openNativeDesktopViewer({ ...fixture.options, takeControl: false }); await handle.close();
    expect(fixture.calls).toHaveLength(1); expect(fixture.calls[0].path).toContain("/join?"); expect(fixture.holder).toBe("another-client");
  });

  it("refuses an unowned take and preserves the existing holder", async () => {
    const fixture = nativeFixture(); fixtures.push(fixture); fixture.holder = "another-client";
    const original = fixture.request.getMockImplementation()!;
    fixture.request.mockImplementation((path, init) => JSON.parse(String(init.body)).action === "take" ? Promise.resolve({ held: true, owned: false }) : original(path, init));
    await expect(openNativeDesktopViewer(fixture.options)).rejects.toThrow("Could not confirm desktop control");
    expect(fixture.holder).toBe("another-client"); expect(fixture.bridge.open).not.toHaveBeenCalled();
    expect(fixture.calls.some(call => call.path.includes("/join?"))).toBe(false);
  });

  it("releases a late take acknowledgement without affecting a replacement holder", async () => {
    const fixture = nativeFixture(); fixtures.push(fixture); const taken = deferred<unknown>(), original = fixture.request.getMockImplementation()!;
    fixture.request.mockImplementation((path, init) => JSON.parse(String(init.body)).action === "take" ? taken.promise : original(path, init));
    const controller = new AbortController(), opening = openNativeDesktopViewer({ ...fixture.options, signal: controller.signal });
    const rejected = expect(opening).rejects.toThrow(); await drain(); controller.abort(); await rejected;
    fixture.holder = "replacement-holder"; taken.resolve({ held: true, owned: true }); await drain();
    expect(fixture.calls.filter(call => call.body.action === "release")).toHaveLength(2); expect(fixture.holder).toBe("replacement-holder");
    expect(fixture.bridge.open).not.toHaveBeenCalled();
  });

  it("reports failed handle cleanup and retains it for an exact retry", async () => {
    const fixture = nativeFixture(); fixtures.push(fixture); const handle = await openNativeDesktopViewer(fixture.options), original = fixture.request.getMockImplementation()!;
    let failing = true;
    fixture.request.mockImplementation((path, init) => path.includes("viewer-close") && failing ? Promise.reject(new Error("Fixture export failed")) : original(path, init));
    await expect(handle.close()).rejects.toThrow("hand-back is incomplete"); expect(fixture.holder).toBeUndefined();
    await expect(openNativeDesktopViewer(fixture.options)).rejects.toThrow("hand-back is incomplete");
    expect(fixture.calls.filter(call => call.body.action === "take")).toHaveLength(1);
    failing = false; await handle.close(); expect(await nativeDesktopViewerStateClosed(handle.contextId)).toBeUndefined();
  });

  it("captures the original target and native bridge before asynchronous work", async () => {
    const fixture = nativeFixture(); fixtures.push(fixture);
    const opening = openNativeDesktopViewer(fixture.options);
    fixture.options.botId = "replacement"; fixture.options.threadId = "replacement-thread";
    fixture.options.viewer = { open: vi.fn(async () => false), close: vi.fn(async () => false) };
    const handle = await opening;
    expect(fixture.bridge.open).toHaveBeenCalledOnce();
    expect(fixture.calls.every(call => call.path.startsWith("/api/bots/scout/") && new URL(call.path, "https://fixture").searchParams.get("threadId") === "actual-task / selected")).toBe(true);
    expect(nativeDesktopViewerForBot(handle.contextId, "scout")).toBe(true); await handle.close();
  });

  it.each([true, false])("confirms an ambiguous released:false response only when a passive check proves absence (owned=%s)", async owned => {
    const fixture = nativeFixture(); fixtures.push(fixture); const handle = await openNativeDesktopViewer(fixture.options), original = fixture.request.getMockImplementation()!;
    fixture.checkOwned = owned;
    fixture.request.mockImplementation((path, init) => JSON.parse(String(init.body)).action === "release" ? Promise.resolve({ released: false, held: true, owned: true }) : original(path, init));
    if (owned) {
      await expect(handle.close()).rejects.toThrow("hand-back is incomplete");
      await expect(openNativeDesktopViewer(fixture.options)).rejects.toThrow("hand-back is incomplete");
      expect(fixture.calls.filter(call => call.body.action === "take")).toHaveLength(1);
      fixture.checkOwned = false; await handle.close();
    } else await handle.close();
    expect(fixture.calls.at(-1)?.body).toMatchObject({ action: "check", observe: true });
    expect(await nativeDesktopViewerStateClosed(handle.contextId)).toBeUndefined();
  });

  it("routes local VM joins to local-computer/join while keeping control/viewer-close on computer/*", async () => {
    const fixture = nativeFixture(); fixtures.push(fixture);
    const handle = await openNativeDesktopViewer({ ...fixture.options, surface: "vm" });
    expect(fixture.calls.map(call => call.path.split("?")[0])).toEqual([
      "/api/bots/scout/computer/control",
      "/api/bots/scout/computer/control",
      "/api/bots/scout/local-computer/join",
    ]);
    await handle.close();
    expect(fixture.calls.slice(3).map(call => call.path.split("?")[0])).toEqual([
      "/api/bots/scout/computer/viewer-close",
      "/api/bots/scout/computer/control",
    ]);
  });

  it("tracks active generation per bot/thread capture and ignores stale generation closes", async () => {
    const fixture = nativeFixture(); fixtures.push(fixture);
    const first = await openNativeDesktopViewer(fixture.options);
    const second = await openNativeDesktopViewer(fixture.options);
    expect(second.generation).toBeGreaterThan(first.generation);
    expect(activeNativeDesktopViewer("scout", "actual-task / selected")).toMatchObject({
      contextId: second.contextId,
      generation: second.generation,
      handle: second,
    });
    expect(await closeNativeDesktopViewerForBot("scout", "actual-task / selected", first.generation)).toBeUndefined();
    expect(fixture.nativeContext).toBe(second.contextId);
    expect(await closeNativeDesktopViewerForBot("scout", "other-thread")).toBeUndefined();
    expect(fixture.nativeContext).toBe(second.contextId);
    const closed = await closeNativeDesktopViewerForBot("scout", "actual-task / selected", second.generation);
    expect(closed?.botId).toBe("scout");
    expect(fixture.nativeContext).toBeNull();
  });
});
