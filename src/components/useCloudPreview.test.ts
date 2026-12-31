// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/state/store";
import { publishLiveFrame } from "@/lib/live-events";
import { useCloudPreview } from "./useCloudPreview";

const fixture = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/state/store", () => ({ api: fixture.api, ApiError: class extends Error {} }));
vi.mock("@/lib/remote-desktop", () => ({ isRemoteScreenshotContention: () => true }));
let root: Root;
let props: { active: boolean; polling: boolean; session: string; threadPath: (suffix: string) => string };
const busy = { current: true };
function Panel() {
  const [frame, setPolledFrame] = useState<{ png: string; mime: string } | null>(null);
  const [error, setPreviewError] = useState<Error | null>(null);
  const [refreshing, setPreviewRefreshing] = useState(false);
  useCloudPreview({ ...props, shared: true, busy, botId: "bot", threadId: "thread", previewRetry: 0, setPolledFrame, setPreviewError, setPreviewRefreshing });
  return createElement("div", { "data-frame": frame?.png, "data-error": error?.message, "data-refreshing": String(refreshing) });
}
const draw = () => act(() => { flushSync(() => root.render(createElement(Panel))); });
const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(100_000);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fixture.api.mockReset(); fixture.api.mockResolvedValue({ png: "frame" });
  busy.current = true;
  props = { active: true, polling: true, session: "first", threadPath: suffix => `/fixture/first/${suffix}` };
  const container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("shared cloud preview polling", () => {
  it.each(["active", "polling"] as const)("clears a pending refresh when %s becomes false", async option => {
    fixture.api.mockImplementationOnce(() => new Promise(() => {}));
    draw(); await advance(0);
    const refreshing = () => document.querySelector("[data-refreshing]")?.getAttribute("data-refreshing");
    expect(refreshing()).toBe("true");
    props[option] = false;
    draw(); await advance(0);
    expect(refreshing()).toBe("false");
    expect(fixture.api.mock.calls[0]![1].signal.aborted).toBe(true);
  });

  it("keeps one request in flight, bounds stalls and throttles retries", async () => {
    fixture.api.mockImplementationOnce(() => new Promise(() => {}));
    draw(); await advance(0);
    const signal = fixture.api.mock.calls[0]![1].signal as AbortSignal;
    await advance(29_000);
    expect(fixture.api).toHaveBeenCalledTimes(1);
    await advance(1_000);
    expect(signal.aborted).toBe(true);
    expect(document.querySelector("[data-error]")?.getAttribute("data-error")).toBe("computer.err.frameTimeout");
    expect(document.querySelector("[data-refreshing]")?.getAttribute("data-refreshing")).toBe("false");
    await advance(3_000); expect(fixture.api).toHaveBeenCalledTimes(1);
    await advance(1_000); expect(fixture.api).toHaveBeenCalledTimes(2);
    expect(document.querySelector("[data-frame]")?.getAttribute("data-frame")).toBe("frame");
  });

  it("refreshes promptly when the last viewer releases the screen", async () => {
    fixture.api.mockRejectedValueOnce(new ApiError("busy", 409));
    draw(); await advance(999);
    expect(fixture.api).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(fixture.api).toHaveBeenCalledTimes(2);
    expect(document.querySelector("[data-frame]")?.getAttribute("data-frame")).toBe("frame");
    expect(document.querySelector("[data-refreshing]")?.getAttribute("data-refreshing")).toBe("false");
  });

  it("cancels an old desktop request even if the conversation is unchanged", async () => {
    fixture.api.mockImplementationOnce(() => new Promise(() => {}));
    draw(); await advance(0);
    const signal = fixture.api.mock.calls[0]![1].signal as AbortSignal;
    props.session = "replacement";
    draw(); await advance(0);
    expect(signal.aborted).toBe(true);
    expect(fixture.api).toHaveBeenCalledTimes(2);
    expect(document.querySelector("[data-frame]")?.getAttribute("data-frame")).toBe("frame");
  });

  it("cancels an old conversation and discards its late pixels", async () => {
    let finish!: (value: { png: string }) => void;
    fixture.api.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    draw(); await advance(0);
    const signal = fixture.api.mock.calls[0]![1].signal as AbortSignal;
    props.threadPath = suffix => `/fixture/replacement/${suffix}`;
    draw(); await advance(0);
    expect(signal.aborted).toBe(true);
    await act(async () => { finish({ png: "stale" }); });
    expect(document.querySelector("[data-frame]")?.getAttribute("data-frame")).toBe("frame");
    expect(fixture.api).toHaveBeenCalledTimes(2);
  });

  it("uses recent live frames instead of issuing redundant screenshot requests", async () => {
    props.polling = false;
    draw();
    act(() => publishLiveFrame({ kind: "screen", surface: "computer", botId: "bot", threadId: "thread", png: "live" }));
    expect(document.querySelector("[data-frame]")?.getAttribute("data-frame")).toBe("live");
    props.polling = true;
    draw(); await advance(9_000);
    expect(fixture.api).not.toHaveBeenCalled();
    expect(document.querySelector("[data-refreshing]")?.getAttribute("data-refreshing")).toBe("false");
    await advance(1_000); expect(fixture.api).toHaveBeenCalledTimes(1);
    props.active = false; draw();
    await advance(60_000); expect(fixture.api).toHaveBeenCalledTimes(1);
  });
});
