// @vitest-environment happy-dom
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SharedVpsStatusLine } from "./SharedVpsDesktopControls";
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
    return createElement(SharedVpsStatusLine, { ...props, control: { owned: takeover.here, pending: takeover.waiting, position: takeover.queuePosition, take: () => { void takeover.take(); }, release: () => { void takeover.handBack(); }, cancel: takeover.leave } });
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
    expect(container.textContent).toContain("Input is off");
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
    expect(container.textContent).toContain("Input is on");
    await act(async () => { await vi.advanceTimersByTimeAsync(5_001); });
    expect(container.textContent).toContain("Input is off");
    expect(container.textContent).not.toContain("You have control");
  });
  it("keeps status and queue without a second preview or screenshot request", () => {
    render();
    expect(container.textContent).toContain("Shared VPS Desktop");
    expect(container.textContent).not.toContain("Observe");
    expect(container.querySelector("img")).toBeNull();
    expect(state.api).not.toHaveBeenCalled();
  });

  it("deduplicates status polls, times out a stall and ignores a superseded result", async () => {
    vi.useFakeTimers();
    const { props, draw } = render();
    let finish!: (value: { ready: boolean }) => void;
    props.refresh.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(props.refresh).toHaveBeenCalledTimes(1);
    const signal = props.refresh.mock.calls[0]![0] as AbortSignal;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_001); });
    expect(signal.aborted).toBe(true);
    expect(container.textContent).toContain("Could not refresh desktop status");
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(props.refresh).toHaveBeenCalledTimes(2);
    props.onStatus.mockClear();
    props.botId = "replacement"; draw();
    await act(async () => { finish({ ready: true }); await Promise.resolve(); });
    expect(props.onStatus).not.toHaveBeenCalled();
  });
  it("offers confirmed stop without promising a restart on an outdated desktop", async () => {
    const { props, draw } = render(true);
    props.ready = false; props.outdated = true; draw();
    expect(container.textContent).toContain("Recovery required");
    expect(container.textContent).not.toContain("reconnect");
    click("Stop");
    expect(state.api).not.toHaveBeenCalled();
    act(() => container.querySelector("input")!.click());
    click("Stop");
    await act(async () => { await Promise.resolve(); });
    expect(state.api.mock.calls[0]?.[0]).toBe("/api/bots/alpha/computer/recover");
    expect(JSON.parse(state.api.mock.calls[0]?.[1].body)).toEqual({ confirmStop: true });
  });

  it("explains an unconfirmed viewer disconnect without starting recovery", () => {
    const { props, draw } = render(true);
    Object.assign(props.desktop, { recoveryCause: "viewer", controller: null });
    draw();
    expect(container.textContent).toContain("previous viewer disconnected");
    expect(container.textContent).not.toContain("Take control");
    click("Stop and reconnect desktop");
    expect(state.api).not.toHaveBeenCalled();
  });

  it("waits past thirty seconds for a confirmed reconnect and skips polling until it finishes", async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    state.api.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    const { props } = render(true);
    act(() => container.querySelector("input")!.click());
    click("Stop and reconnect desktop");
    await act(async () => { await vi.advanceTimersByTimeAsync(65_000); });
    expect(state.api.mock.calls[0]![1].signal.aborted).toBe(false);
    expect(props.refresh).not.toHaveBeenCalled();
    await act(async () => { finish(); await vi.advanceTimersByTimeAsync(0); });
    expect(props.onStatus).toHaveBeenCalledWith({ ready: true });
    expect(requests("take")).toHaveLength(0);
  });

  it("aborts recovery on a conversation change and never refreshes the replacement", async () => {
    let finish!: (value: unknown) => void;
    state.api.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const { props, draw } = render(true);
    act(() => container.querySelector("input")!.click());
    click("Stop and reconnect desktop");
    await act(async () => { await Promise.resolve(); });
    const signal = state.api.mock.calls[0]![1].signal as AbortSignal;
    props.botId = "replacement"; draw();
    expect(signal.aborted).toBe(true);
    await act(async () => { finish({ ready: true }); });
    expect(props.refresh).not.toHaveBeenCalled();
    expect(props.onStatus).not.toHaveBeenCalled();
  });

  it("bounds a stalled ownership check and removes input authority", async () => {
    vi.useFakeTimers();
    state.api.mockImplementation(async (_path, init) => {
      const action = JSON.parse(init.body).action;
      return action === "check" ? new Promise(() => {}) : { held: action === "take", owned: action === "take" };
    });
    render(); click("Take control");
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(container.textContent).toContain("Input is on");
    const signal = requests("check")[0]![1].signal as AbortSignal;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(signal.aborted).toBe(true);
    expect(container.textContent).toContain("Input is off");
    expect(requests("check")).toHaveLength(1);
  });

});
