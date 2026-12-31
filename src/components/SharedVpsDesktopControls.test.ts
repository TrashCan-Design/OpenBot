// @vitest-environment happy-dom
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SharedVpsRecoverySettings, SharedVpsStatusLine } from "./SharedVpsDesktopControls";
import { useComputerTakeover } from "./computer-takeover";
import { api } from "@/state/store";
const state = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/state/store", () => ({ api: state.api }));
let root: Root | undefined, container: HTMLDivElement;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("fetch", async (path: string, init: RequestInit) => { await state.api(path, init); return new Response("{}"); }); });
afterEach(() => { if (root) act(() => { flushSync(() => root!.unmount()); }); root = undefined; container?.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); state.api.mockReset(); });
function render(recovering = false) {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  const props = { active: true, ready: true, outdated: false, botId: "alpha", desktop: { mode: "shared" as const, controller: "person" as const, recovering }, refresh: vi.fn(async (_signal: AbortSignal) => ({ ready: true })), onStatus: vi.fn() };
  function Panel() {
    const path = "/api/bots/alpha/computer/control";
    const request = (action: string, id?: string, signal?: AbortSignal) => api(path, { method: "POST", body: JSON.stringify({ action, controlLeaseId: id }), signal });
    const takeover = useComputerTakeover({ botId: "alpha", session: "test", held: true, shared: true, viewerClose: null, request, check: (id, signal) => request("check", id, signal) });
    return createElement("div", { "data-paused": takeover.uncertain },
      createElement(SharedVpsStatusLine, { ...props, control: { owned: takeover.here, pending: takeover.waiting, position: takeover.queuePosition } }),
      createElement("button", { onClick: takeover.waiting ? takeover.leave : () => void takeover.take() }, takeover.waiting ? "Cancel request" : "Take control"));
  }
  const draw = () => act(() => { flushSync(() => root!.render(createElement(Panel))); });
  draw(); return { props, draw };
}
const click = (text: string) => { const button = [...container.querySelectorAll("button")].find(button => button.textContent === text); expect(button).toBeDefined(); act(() => { flushSync(() => button!.click()); }); };
const requests = (action: string) => state.api.mock.calls.filter(([, init]) => init?.body && JSON.parse(init.body).action === action);
describe("shared desktop control cancellation", () => {
  it("releases a grant that arrives after Cancel and never displays input authority", async () => {
    let grant!: (result: unknown) => void;
    state.api.mockImplementation(async (_path, init) => JSON.parse(init.body).action === "take" ? new Promise(resolve => { grant = resolve; }) : { held: false });
    render(); click("Take control");
    const take = requests("take")[0]![1];
    click("Cancel request"); expect(take.signal.aborted).toBe(true);
    grant({ held: true, owned: true });
    await vi.waitFor(() => expect(requests("release").length).toBeGreaterThan(0));
    expect(container.textContent).not.toContain("You have control");
    expect(requests("release").every(([, init]) => JSON.parse(init.body).controlLeaseId === JSON.parse(take.body).controlLeaseId)).toBe(true);
  });
  it("aborts a queued request when the panel unmounts and releases its exact lease", async () => {
    state.api.mockImplementation(async (_path, init) => JSON.parse(init.body).action === "take" ? new Promise(() => {}) : { held: false });
    render(); click("Take control"); const take = requests("take")[0]![1];
    act(() => { flushSync(() => root!.unmount()); }); root = undefined;
    expect(take.signal.aborted).toBe(true);
    expect(JSON.parse(requests("release")[0]![1].body).controlLeaseId).toBe(JSON.parse(take.body).controlLeaseId);
  });
  it("removes input authority when the server says this lease expired", async () => {
    vi.useFakeTimers();
    state.api.mockImplementation(async (_path, init) => JSON.parse(init.body).action === "take" ? { held: true, owned: true } : { held: false, owned: false });
    render(); click("Take control"); await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(container.textContent).toContain("You have control");
    await act(async () => { await vi.advanceTimersByTimeAsync(5_001); });
    expect(container.textContent).not.toContain("You have control");
    expect(container.textContent).not.toContain("You have control");
  });
  it("keeps status and queue without a second preview or screenshot request", () => {
    render();
    expect(container.textContent).toContain("Shared VPS Desktop");
    expect(container.textContent).not.toContain("Observe");
    expect(container.querySelector("img")).toBeNull();
    expect(state.api).not.toHaveBeenCalled();
  });

  it("checks immediately after waking without polling while hidden", async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      const { props } = render();
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(props.refresh).not.toHaveBeenCalled();
      visibility.mockReturnValue("visible");
      await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
      expect(props.refresh).toHaveBeenCalledTimes(1);
    } finally { visibility.mockRestore(); }
  });

  it("deduplicates status polls, times out a stall and ignores a superseded result", async () => {
    vi.useFakeTimers();
    const { props, draw } = render();
    let finish!: (value: { ready: boolean }) => void;
    props.refresh.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(props.refresh).toHaveBeenCalledTimes(1);
    const signal = props.refresh.mock.calls[0]![0] as AbortSignal;
    await act(async () => { await vi.advanceTimersByTimeAsync(25_000); });
    expect(signal.aborted).toBe(false);
    expect(props.refresh).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_001); });
    expect(signal.aborted).toBe(true);
    expect(container.textContent).toContain("Could not refresh desktop status");
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(props.refresh).toHaveBeenCalledTimes(2);
    props.onStatus.mockClear();
    props.botId = "replacement"; draw();
    await act(async () => { finish({ ready: true }); await Promise.resolve(); });
    expect(props.onStatus).not.toHaveBeenCalled();
  });
  it("never shows recovery controls on the Screen panel", () => {
    render(true);
    expect(container.querySelector("input")).toBeNull();
    expect(container.textContent).not.toContain("Reset desktop");
  });

  it.each([false, true])("requires confirmation in Settings and never retakes control (outdated %s)", async outdated => {
    vi.useFakeTimers();
    let finish!: () => void;
    state.api.mockResolvedValueOnce({ sharedDesktop: { mode: "shared", recovering: true, needsRecovery: true, recoveryCause: "viewer" }, managed: true, imageMatches: !outdated })
      .mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; })).mockResolvedValue({ sharedDesktop: { mode: "shared", recovering: false } });
    container = document.createElement("div"); root = createRoot(container);
    await act(async () => { root!.render(createElement(SharedVpsRecoverySettings, { botId: "alpha" })); });
    expect(container.textContent).toContain("previous viewer");
    const action = outdated ? "Stop" : "Reset desktop";
    click(action);
    expect(state.api).toHaveBeenCalledTimes(1);
    act(() => container.querySelector("input")!.click());
    click(action);
    await act(async () => { await vi.advanceTimersByTimeAsync(65_000); });
    expect(state.api.mock.calls[1]![0]).toBe("/api/bots/alpha/computer/recover");
    expect(JSON.parse(state.api.mock.calls[1]![1].body)).toEqual({ confirmStop: true });
    expect(state.api.mock.calls[1]![1].signal.aborted).toBe(false);
    await act(async () => { finish(); await vi.advanceTimersByTimeAsync(0); });
    expect(container.textContent).toBe("");
    expect(requests("take")).toHaveLength(0);
  });

  it("aborts a pending settings check on a target change", async () => {
    let finish!: (value: unknown) => void;
    state.api.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue({});
    container = document.createElement("div"); root = createRoot(container);
    const draw = async (botId: string) => act(async () => { root!.render(createElement(SharedVpsRecoverySettings, { botId })); });
    await draw("one");
    const signal = state.api.mock.calls[0]![1].signal as AbortSignal;
    await draw("two");
    expect(signal.aborted).toBe(true);
    await act(async () => { finish({ sharedDesktop: { mode: "shared", recovering: true } }); });
    expect(container.textContent).toBe("");
  });

  it("restores input after a transient error without releasing or retaking", async () => {
    vi.useFakeTimers();
    state.api.mockResolvedValue({ held: true, owned: true });
    render(); click("Take control");
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    state.api.mockRejectedValueOnce(new Error("offline"));
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(container.firstElementChild?.getAttribute("data-paused")).toBe("true");
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(container.firstElementChild?.getAttribute("data-paused")).toBe("false");
    expect(requests("take")).toHaveLength(1);
    expect(requests("release")).toHaveLength(0);
  });

  it("pauses on one missed ownership check and relinquishes control on a second", async () => {
    vi.useFakeTimers();
    state.api.mockImplementation(async (_path, init) => {
      const action = JSON.parse(init.body).action;
      return action === "check" ? new Promise(() => {}) : { held: action === "take", owned: action === "take" };
    });
    render(); click("Take control");
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(container.textContent).toContain("You have control");
    const signal = requests("check")[0]![1].signal as AbortSignal;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(signal.aborted).toBe(true);
    expect(container.firstElementChild?.getAttribute("data-paused")).toBe("true");
    expect(requests("release")).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_001); });
    expect(container.textContent).not.toContain("You have control");
    expect(requests("release")).toHaveLength(1);
  });

});
