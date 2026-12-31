// @vitest-environment happy-dom
// A provider-hosted desktop opened from plain web lives in its own tab, which the app can only watch from outside.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { openProviderDesktop, useComputerTakeover } from "./computer-takeover";
import { closeAllNativeDesktopViewers, nativeDesktopViewerStateClosed } from "@/lib/remote-desktop";

type FakeTab = { closed: boolean; opener: unknown; location: { replace: ReturnType<typeof vi.fn> }; close: () => void };
let tab: FakeTab;
let requests: Array<{ action: string; lease?: string }>;
const request = async (action: "take" | "release", lease?: string) => {
  requests.push({ action, lease });
  return { held: action === "take", owned: true };
};

beforeEach(() => {
  vi.useFakeTimers();
  requests = [];
  tab = { closed: false, opener: window, location: { replace: vi.fn() }, close: () => { tab.closed = true; } };
  vi.stubGlobal("ogb", undefined);
  vi.spyOn(window, "open").mockImplementation(() => tab as unknown as Window);
});
afterEach(async () => {
  await closeAllNativeDesktopViewers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a provider desktop's own tab", () => {
  it("registers a native provider window under a unique captured lease and task", async () => {
    const viewer = { open: vi.fn(async (_url: string, _title: string, _contextId: string) => true), close: vi.fn(async (_contextId: string) => true) }, calls: Array<{ path: string; action?: string; lease?: string }> = [];
    vi.stubGlobal("ogb", { desktopViewer: viewer });
    await openProviderDesktop({ botId: "scout", threadId: "captured-task", title: "Scout", held: false, request, join: async () => { throw new Error("native joins must use the captured request"); }, current: () => true,
      nativeRequest: async (path, init) => { const body = JSON.parse(String(init.body)); calls.push({ path, action: body.action, lease: body.controlLeaseId }); return path.includes("/control?") ? { held: body.action !== "release", owned: body.action !== "release" } : { joinUrl: "https://desktop.invalid/scout" }; },
    });
    const context = viewer.open.mock.calls[0]![2];
    expect(context).toMatch(/^desktop-[a-f0-9]{36}$/); expect(context).not.toBe("scout");
    expect(calls.map(call => call.action).filter(Boolean)).toEqual(["take", "renew"]);
    expect(calls.every(call => new URL(call.path, "http://fixture").searchParams.get("threadId") === "captured-task")).toBe(true);
    expect(requests).toEqual([]);
    await expect(nativeDesktopViewerStateClosed("scout")).resolves.toBeUndefined();
    await nativeDesktopViewerStateClosed(context);
    expect(calls.filter(call => call.action === "release")).toEqual([{ path: expect.stringContaining("threadId=captured-task"), action: "release", lease: calls[0]!.lease }]);
    expect(viewer.close).toHaveBeenCalledWith(context);
  });

  it("opens inside the click, cut off from the app, and closing it gives the computer back", async () => {
    await openProviderDesktop({
      botId: "scout", title: "Scout's live desktop", held: false, request, current: () => true,
      join: async () => ({ joinUrl: "https://desktop.invalid/scout" }),
    });
    expect(window.open).toHaveBeenCalledWith("", "_blank");
    expect(tab.opener).toBeNull();
    expect(tab.location.replace).toHaveBeenCalledWith("https://desktop.invalid/scout");
    const lease = requests[0]!.lease;
    expect(requests).toEqual([{ action: "take", lease: expect.stringMatching(/^[0-9a-f]{36}$/) }]);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(requests, "the computer stays the person's while its tab is open").toHaveLength(1);
    tab.closed = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(requests.at(-1), "closing the tab left the bot waiting").toEqual({ action: "release", lease });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(requests).toHaveLength(2);
  });

  it("a join that fails closes the tab and gives the computer back", async () => {
    await expect(openProviderDesktop({
      botId: "scout", title: "Scout's live desktop", held: false, request, current: () => true,
      join: async () => { throw new Error("The cloud computer did not answer"); },
    })).rejects.toThrow("did not answer");
    expect(tab.closed).toBe(true);
    expect(requests.map((entry) => entry.action)).toEqual(["take", "release"]);
    expect(requests[1]!.lease).toBe(requests[0]!.lease);
  });

  it("a computer the person already holds is not taken again, nor given back by this tab", async () => {
    await openProviderDesktop({
      botId: "scout", title: "Scout's live desktop", held: true, request, current: () => true,
      join: async () => ({ joinUrl: "https://desktop.invalid/scout" }),
    });
    tab.closed = true;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(requests).toEqual([]);
  });
});

describe("mounted desktop control renewal", () => {
  it("keeps shared control despite an old panel snapshot and releases only its own lease on exit", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("{}")); vi.stubGlobal("fetch", fetch);
    const request = vi.fn(async () => ({ held: true, owned: true }));
    const check = vi.fn(async () => ({ held: true, owned: true }));
    let control!: ReturnType<typeof useComputerTakeover>;
    function Fixture() {
      control = useComputerTakeover({ botId: "scout", threadId: "actual-thread", session: "fixture",
        held: false, shared: true, request, check, viewerClose: "/viewer-close" });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    let id: string | null;
    try {
      await act(async () => root.render(createElement(Fixture)));
      await act(async () => { await control.take(); });
      id = control.leaseId;
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(check).toHaveBeenCalledWith(id, expect.any(AbortSignal));
      expect(control.here).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
    } finally { await act(async () => root.unmount()); }
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith("/api/bots/scout/computer/control?threadId=actual-thread", expect.objectContaining({
      body: JSON.stringify({ action: "release", controlLeaseId: id }),
    }));
  });

  it("renews only its captured lease and leaves an expired hold without taking it again", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("{}")); vi.stubGlobal("fetch", fetch);
    let owned = true, control!: ReturnType<typeof useComputerTakeover>;
    const request = vi.fn(async (_action: "take" | "release" | "renew", _lease?: string) => ({ held: owned, owned }));
    function Fixture() { control = useComputerTakeover({ botId: "scout", threadId: "actual-thread", session: "fixture", held: true, request, viewerClose: null }); return null; }
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => root.render(createElement(Fixture)));
      await act(async () => { await control.take(); });
      const id = control.leaseId;
      expect(id).toMatch(/^[0-9a-f]{36}$/);
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(request).toHaveBeenLastCalledWith("renew", id, expect.any(AbortSignal));
      owned = false;
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(control.here).toBe(false);
      expect(fetch).toHaveBeenCalledWith("/api/bots/scout/computer/control?threadId=actual-thread", expect.objectContaining({ body: JSON.stringify({ action: "release", controlLeaseId: id }) }));
      await act(async () => { await vi.advanceTimersByTimeAsync(40_000); });
      expect(request.mock.calls.map(call => call[0])).toEqual(["take", "renew", "renew"]);
    } finally { await act(async () => root.unmount()); }
  });
  it("bounds a stalled renewal and releases its captured lease", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("{}")); vi.stubGlobal("fetch", fetch);
    let control!: ReturnType<typeof useComputerTakeover>;
    let signal: AbortSignal | undefined;
    const request = vi.fn(async (action: "take" | "release" | "renew", _lease?: string, current?: AbortSignal) => {
      if (action === "renew") { signal = current; return new Promise<{ held: boolean; owned: boolean }>(() => {}); }
      return { held: true, owned: true };
    });
    function Fixture() { control = useComputerTakeover({ botId: "scout", threadId: "actual-thread", session: "fixture", held: true, request, viewerClose: null }); return null; }
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => root.render(createElement(Fixture)));
      await act(async () => { await control.take(); });
      const id = control.leaseId;
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(control.here).toBe(true);
      expect(signal?.aborted).toBe(false);
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(signal?.aborted).toBe(true);
      expect(control.here).toBe(false);
      expect(fetch).toHaveBeenCalledWith("/api/bots/scout/computer/control?threadId=actual-thread", expect.objectContaining({ body: JSON.stringify({ action: "release", controlLeaseId: id }) }));
      await act(async () => { await vi.advanceTimersByTimeAsync(40_000); });
      expect(request.mock.calls.map(call => call[0])).toEqual(["take", "renew"]);
    } finally { await act(async () => root.unmount()); }
  });

});
