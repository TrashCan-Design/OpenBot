// @vitest-environment happy-dom
import { createElement, StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const connectDesktop = vi.fn(async () => ({
  disconnect: vi.fn(),
  sendKey: vi.fn(),
  sendCtrlAltDel: vi.fn(),
  focusOnClick: true,
}));
vi.mock("@/lib/desktop-connection", () => ({
  connectDesktop,
  DesktopUnreachable: class extends Error { invalid = false; },
  typeOnDesktop: vi.fn(),
}));

const { DesktopViewer } = await import("./DesktopViewer");
const roots: Root[] = [];
let fetches: Array<{ url: string; body: Record<string, unknown>; keepalive: boolean }> = [];
const firstRelease = { url: "/api/bots/scout/computer/control?threadId=thread-1", body: { action: "release", controlLeaseId: "lease-0123456789abcdef" }, keepalive: true };
function mount(strict = false) {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  flushSync(() => root.render(strict ? createElement(StrictMode, null, createElement(DesktopViewer)) : createElement(DesktopViewer)));
  return root;
}
function unmount(root: Root) { root.unmount(); roots.splice(roots.indexOf(root), 1); }

beforeEach(() => {
  vi.useFakeTimers();
  fetches = [];
  location.hash = "#target=vps%2Fscout&botId=scout&threadId=thread-1&controlLeaseId=lease-0123456789abcdef";
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    fetches.push({ url, body: JSON.parse(String(init?.body ?? "{}")), keepalive: init?.keepalive === true });
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }));
});

afterEach(async () => {
  for (const root of roots.splice(0)) root.unmount();
  await Promise.resolve();
  vi.runAllTimers();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("DesktopViewer control lease release", () => {
  it("keeps the lease through StrictMode replay and releases after actual unmount without a grace timer", async () => {
    const root = mount(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(fetches).toEqual([]);
    unmount(root);
    expect(fetches).toEqual([]);
    await Promise.resolve();
    expect(fetches).toEqual([firstRelease]);
  });

  it("retains ownership until the last concurrent consumer unmounts", async () => {
    const first = mount(true), second = mount(true);
    unmount(first);
    await vi.advanceTimersByTimeAsync(500);
    expect(fetches).toEqual([]);
    unmount(second);
    await Promise.resolve();
    expect(fetches).toEqual([firstRelease]);
  });

  it("cancels stale cleanup when the same lease gains an active consumer in the same commit turn", async () => {
    const old = mount(true);
    unmount(old);
    const replacement = mount(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(fetches).toEqual([]);
    unmount(replacement);
    await Promise.resolve();
    expect(fetches).toEqual([firstRelease]);
  });

  it("releases exactly once on pagehide with concurrent consumers", async () => {
    const first = mount(), second = mount();
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("pagehide"));
    expect(fetches).toEqual([firstRelease]);
    unmount(first); unmount(second);
    await Promise.resolve();
    expect(fetches).toEqual([firstRelease]);
  });

  it("keeps pagehide ownership during pending unmount cleanup", async () => {
    const root = mount();
    unmount(root);
    window.dispatchEvent(new Event("pagehide"));
    expect(fetches).toEqual([firstRelease]);
    await Promise.resolve();
    expect(fetches).toEqual([firstRelease]);
  });

  it("releases only the old captured lease after the hash selects another generation", async () => {
    mount(true);
    flushSync(() => {
      location.hash = "#target=vps%2Fscout&botId=scout&threadId=thread-2&controlLeaseId=lease-2222222222222222";
      window.dispatchEvent(new Event("hashchange"));
    });
    await Promise.resolve();
    expect(fetches).toEqual([firstRelease]);
    window.dispatchEvent(new Event("pagehide"));
    expect(fetches[1]).toEqual({ url: "/api/bots/scout/computer/control?threadId=thread-2", body: { action: "release", controlLeaseId: "lease-2222222222222222" }, keepalive: true });
  });

  it("finishes an actual unmount before a delayed replacement takes a new lease", async () => {
    unmount(mount(true));
    await vi.advanceTimersByTimeAsync(500);
    expect(fetches).toEqual([firstRelease]);
    location.hash = "#target=vps%2Fscout&botId=scout&threadId=thread-2&controlLeaseId=lease-2222222222222222";
    const replacement = mount(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(fetches).toEqual([firstRelease]);
    unmount(replacement);
    await Promise.resolve();
    expect(fetches).toHaveLength(2);
    expect(fetches[1].body.controlLeaseId).toBe("lease-2222222222222222");
  });
});
