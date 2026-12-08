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

let root: Root | null = null;
let fetches: Array<{ url: string; body: Record<string, unknown>; keepalive: boolean }> = [];

beforeEach(() => {
  vi.useFakeTimers();
  fetches = [];
  location.hash = "#target=vps%2Fscout&botId=scout&threadId=thread-1&controlLeaseId=lease-0123456789abcdef";
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    fetches.push({ url, body: JSON.parse(String(init?.body ?? "{}")), keepalive: init?.keepalive === true });
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }));
});

afterEach(() => {
  root?.unmount();
  root = null;
  vi.runAllTimers();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("DesktopViewer control lease release", () => {
  it("cancels the unmount release when StrictMode immediately remounts the same lease", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    flushSync(() => root!.render(createElement(StrictMode, null, createElement(DesktopViewer))));
    await vi.advanceTimersByTimeAsync(100);
    expect(fetches).toEqual([]);

    root.unmount();
    root = null;
    expect(fetches).toEqual([]);
    await vi.advanceTimersByTimeAsync(50);
    expect(fetches).toEqual([
      {
        url: "/api/bots/scout/computer/control?threadId=thread-1",
        body: { action: "release", controlLeaseId: "lease-0123456789abcdef" },
        keepalive: true,
      },
    ]);
  });

  it("releases immediately on pagehide without waiting for the unmount timer", () => {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    flushSync(() => root!.render(createElement(DesktopViewer)));
    window.dispatchEvent(new Event("pagehide"));
    expect(fetches).toHaveLength(1);
    expect(fetches[0]).toEqual({
      url: "/api/bots/scout/computer/control?threadId=thread-1",
      body: { action: "release", controlLeaseId: "lease-0123456789abcdef" },
      keepalive: true,
    });
    root.unmount();
    root = null;
    vi.advanceTimersByTime(100);
    expect(fetches).toHaveLength(1);
  });
});


it("releases only the old captured lease after the hash selects another generation", async () => {
  const container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  flushSync(() => root!.render(createElement(StrictMode, null, createElement(DesktopViewer))));
  flushSync(() => {
    location.hash = "#target=vps%2Fscout&botId=scout&threadId=thread-2&controlLeaseId=lease-2222222222222222";
    window.dispatchEvent(new Event("hashchange"));
  });
  await vi.advanceTimersByTimeAsync(50);
  expect(fetches).toEqual([{ url: "/api/bots/scout/computer/control?threadId=thread-1", body: { action: "release", controlLeaseId: "lease-0123456789abcdef" }, keepalive: true }]);
  window.dispatchEvent(new Event("pagehide"));
  expect(fetches[1]).toEqual({ url: "/api/bots/scout/computer/control?threadId=thread-2", body: { action: "release", controlLeaseId: "lease-2222222222222222" }, keepalive: true });
});
