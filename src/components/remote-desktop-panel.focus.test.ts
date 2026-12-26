// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppState, Bot, InstanceInfo } from "@/state/store";
import { rememberComputerPanelOpen } from "@/lib/computer-panel-focus";
import { closeAllNativeDesktopViewers, nativeDesktopViewerStateClosed } from "@/lib/remote-desktop";

const { apiMock, visibility } = vi.hoisted(() => ({ apiMock: vi.fn(), visibility: { visible: false } }));

vi.mock("./DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("./DesktopCapabilities")>(),
  useCaptionChrome: () => ({ padClass: undefined }),
}));
vi.mock("@/lib/page-visible", () => ({ usePageVisible: () => visibility.visible }));
vi.mock("./BrowserPanel", () => ({ BrowserPanel: () => null }));
vi.mock("./RoutinesPage", () => ({ RoutineEditor: () => null }));
vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  api: apiMock,
}));

const { RemoteDesktopPanel } = await import("./remote-desktop-panel");
const { BotEditorStore, initialState } = await import("@/state/store");

const engine = (instanceId: string) => ({
  instanceId, driverKind: "claudeAgent", displayName: instanceId, access: "subscription",
  snapshot: { state: "available", version: "1", authenticated: true },
  models: { default: "m", options: [{ id: "m", label: "M" }] },
  capabilities: { computerMcp: true, browserMcp: true },
}) as InstanceInfo;
const makeBot = (patch: Partial<Bot> = {}): Bot => ({
  id: "scout", threadId: "thread", name: "Scout", title: "", description: "", color: "green",
  notifications: true, unread: false, busy: false, computer: "cloud", cloudBackend: "vps", messages: [],
  modelSelection: { instanceId: "claude", model: "m" },
  tasks: [{ threadId: "thread", title: "Thread", createdAt: 1, approvalMode: "ask" }],
  ...patch,
}) as unknown as Bot;

let root: Root | null = null;
let frames: Array<{ id: number; run: FrameRequestCallback }> = [];
let nextFrame = 1;

const value = (): Parameters<typeof BotEditorStore>[0]["value"] => ({
  state: { ...initialState, instances: [engine("claude")], config: { box: { configured: true } } as AppState["config"] } as AppState,
  dispatch: vi.fn(),
  flushBotPatches: async () => null,
  refreshInstances: async () => {},
  refreshModels: async () => {},
});
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const open = async (bot: Bot) => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root!.render(createElement(BotEditorStore, { value: value(), children: createElement(RemoteDesktopPanel, { bot, key: bot.id }) })));
  await settle();
};
const runFrames = () => {
  const pending = frames;
  frames = [];
  for (const frame of pending) frame.run(0);
};
const panelClose = () => document.querySelector<HTMLElement>("[data-computer-panel-close]")!;

beforeAll(() => {
  vi.stubGlobal("ogb", undefined);
});
beforeEach(() => {
  visibility.visible = false;
  apiMock.mockReset();
  let held: string | undefined, joins = 0;
  apiMock.mockImplementation(async (path: string, init: RequestInit) => {
    if (path.includes("/screenshot")) return { png: "aGVsbG8=", format: "png" };
    if (path.includes("/viewer-close?")) return { closed: true };
    if (path.includes("/join?")) { const id = `handle${++joins}${"x".repeat(24)}`; return { joinUrl: `/vps-viewer/${id}/vnc.html` }; }
    const body = JSON.parse(String(init.body));
    if (body.action === "take") held = body.controlLeaseId;
    if (body.action === "release") { const released = held === body.controlLeaseId; if (released) held = undefined; return { held: Boolean(held), released }; }
    return { held: Boolean(held), owned: held === body.controlLeaseId };
  });
  frames = [];
  nextFrame = 1;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.push({ id, run: callback });
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames = frames.filter((frame) => frame.id !== id);
  });
});
afterEach(async () => {
  root?.unmount();
  root = null;
  await closeAllNativeDesktopViewers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function nativeViewer() {
  const listeners = new Set<(state: { open: boolean; contextId: string | null }) => void>();
  let context: string | null = null;
  const emit = (open: boolean, contextId: string | null) => { for (const listener of listeners) listener({ open, contextId }); };
  const viewer = {
    open: vi.fn(async (_url: string, _title: string, contextId: string) => { context = contextId; emit(true, contextId); return true; }),
    close: vi.fn(async (contextId: string) => { if (context !== contextId) return false; context = null; emit(false, contextId); return true; }),
    currentState: async () => ({ open: Boolean(context), contextId: context }),
    onState: (callback: (state: { open: boolean; contextId: string | null }) => void) => { listeners.add(callback); return () => { listeners.delete(callback); }; },
  };
  vi.stubGlobal("ogb", { desktopViewer: viewer });
  return { viewer, emit, context: () => context };
}
const takeControl = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.includes("Take control"))!;
const renderBot = (bot: Bot) => flushSync(() => root!.render(createElement(BotEditorStore, { value: value(), children: createElement(RemoteDesktopPanel, { bot, key: bot.id }) })));

describe("remote native window lifetime", () => {
  it("clears and aborts a same-bot task preview, ignores its late frame and polls only the new task", async () => {
    visibility.visible = true;
    const requests: Array<{ path: string; init: RequestInit; resolve(value: unknown): void }> = [];
    apiMock.mockImplementation((path: string, init: RequestInit) => new Promise(resolve => { requests.push({ path, init, resolve }); }));
    await open(makeBot({ threadId: "task-A" }));
    expect(requests).toHaveLength(1); expect(requests[0].path).toContain("threadId=task-A");
    requests[0].resolve({ png: "YQ==", format: "png" }); await settle();
    expect(document.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,YQ==");
    renderBot(makeBot({ threadId: "task-B" }));
    expect(document.querySelector("img")).toBeNull();
    expect(requests[0].init.signal?.aborted).toBe(true);
    await settle();
    const b = requests.find(request => request.path.includes("screenshot") && request.path.includes("threadId=task-B"));
    expect(b).toBeDefined();
    b!.resolve({ png: "Yg==", format: "png" }); await settle();
    expect(document.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,Yg==");
    expect(requests.filter(request => request.path.includes("screenshot") && request.path.includes("threadId=task-A"))).toHaveLength(1);
  });

  it("aborts a deferred old task screenshot and refuses its late frame after a new task is selected", async () => {
    visibility.visible = true;
    const requests: Array<{ path: string; init: RequestInit; resolve(value: unknown): void }> = [];
    apiMock.mockImplementation((path: string, init: RequestInit) => new Promise(resolve => { requests.push({ path, init, resolve }); }));
    await open(makeBot({ threadId: "task-A" })); renderBot(makeBot({ threadId: "task-B" })); await settle();
    expect(requests[0].init.signal?.aborted).toBe(true);
    expect(requests.map(request => new URL(request.path, "https://fixture").searchParams.get("threadId"))).toEqual(["task-A", "task-B"]);
    requests[0].resolve({ png: "YQ==", format: "png" }); await settle(); expect(document.querySelector("img")).toBeNull();
    requests[1].resolve({ png: "Yg==", format: "png" }); await settle();
    expect(document.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,Yg==");
  });

  it.each(["private", "off", "browser", "switching", "snapshot"])("does not retain or poll a desktop preview after entering %s scope", async kind => {
    visibility.visible = true; await open(makeBot()); expect(document.querySelector("img")).not.toBeNull();
    apiMock.mockClear();
    const task = { threadId: "thread", title: "Task", createdAt: 1, ...(kind === "private" ? { private: true as const } : {}), ...(kind === "browser" ? { surface: "browser" as const } : {}) };
    renderBot(makeBot({ tasks: [task], ...(kind === "off" ? { computer: "off" } : {}), ...(kind === "switching" ? { switchingTo: "new-task" } : {}), ...(kind === "snapshot" ? { awaitingThreadSnapshot: true } : {}) }));
    expect(document.querySelector("img")).toBeNull(); await settle();
    expect(apiMock).not.toHaveBeenCalled(); expect(takeControl().disabled).toBe(true);
  });

  it("uses the actual task and releases its exact capture on a task change", async () => {
    const native = nativeViewer(); await open(makeBot({ threadId: "actual-task" }));
    flushSync(() => takeControl().click()); await settle();
    expect(native.viewer.open).toHaveBeenCalledOnce();
    const context = native.viewer.open.mock.calls[0][2], taken = apiMock.mock.calls.find(([, init]) => JSON.parse(String(init.body)).action === "take")!;
    expect(context).not.toBe("scout"); expect(taken[0]).toContain("threadId=actual-task");
    const lease = JSON.parse(String(taken[1].body)).controlLeaseId;
    renderBot(makeBot({ threadId: "new-task" })); await settle();
    expect(native.viewer.close).toHaveBeenCalledWith(context);
    const released = apiMock.mock.calls.find(([, init]) => JSON.parse(String(init.body)).action === "release")!;
    expect(released[0]).toContain("threadId=actual-task"); expect(JSON.parse(String(released[1].body)).controlLeaseId).toBe(lease);
    expect(apiMock.mock.calls.filter(([path]) => path.includes("viewer-close"))).toHaveLength(1);
  });

  it("cancels a pending join during navigation and closes only its late private handle", async () => {
    const native = nativeViewer(), original = apiMock.getMockImplementation()!;
    let resolve!: (value: unknown) => void;
    const pending = new Promise(resolvePending => { resolve = resolvePending; });
    apiMock.mockImplementation((path, init) => path.includes("/join?") ? pending : original(path, init));
    await open(makeBot({ threadId: "first-task" })); flushSync(() => takeControl().click()); await settle();
    renderBot(makeBot({ threadId: "second-task" })); await settle();
    resolve({ joinUrl: `/vps-viewer/${"a".repeat(32)}/vnc.html` }); await settle();
    expect(native.viewer.open).not.toHaveBeenCalled();
    const closed = apiMock.mock.calls.find(([path]) => path.includes("viewer-close"))!;
    expect(closed[0]).toContain("threadId=first-task"); expect(closed[0]).toContain(`viewerId=${"a".repeat(32)}`);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("keeps the newer window and preview state when an older closed event arrives", async () => {
    visibility.visible = true; const native = nativeViewer(); await open(makeBot({ threadId: "first-task" }));
    flushSync(() => takeControl().click()); await settle(); const first = native.context()!;
    renderBot(makeBot({ threadId: "second-task" })); await settle();
    flushSync(() => takeControl().click()); await settle(); const second = native.context()!;
    expect(second).not.toBe(first);
    const previews = apiMock.mock.calls.filter(([path]) => path.includes("screenshot")).length;
    await nativeDesktopViewerStateClosed(first); native.emit(false, first); await settle();
    expect(native.context()).toBe(second);
    expect(apiMock.mock.calls.filter(([path]) => path.includes("screenshot"))).toHaveLength(previews);
    expect(native.viewer.close.mock.calls.some(([context]) => context === second)).toBe(false);
  });

  it("hands back the captured lease and handle when the page exits", async () => {
    const native = nativeViewer(); await open(makeBot()); flushSync(() => takeControl().click()); await settle();
    const context = native.context(); window.dispatchEvent(new Event("pagehide")); await settle();
    expect(native.viewer.close).toHaveBeenCalledWith(context);
    expect(apiMock.mock.calls.some(([, init]) => JSON.parse(String(init.body)).action === "release")).toBe(true);
    expect(apiMock.mock.calls.find(([path]) => path.includes("viewer-close"))?.[0]).toContain("viewerId=");
  });

  it("enables local VM previews and joins via local-computer when place is vm or auto resolves to vm", async () => {
    visibility.visible = true;
    const native = nativeViewer();
    const original = apiMock.getMockImplementation()!;
    let autoSurface = "vm";
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith("/api/bots/scout/computer?")) return { surface: autoSurface };
      if (path.includes("/local-computer/screenshot")) return { image: "data:image/png;base64,Vk0=" };
      return original(path, init!);
    });
    await open(makeBot({ computer: "vm" }));
    expect(document.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,Vk0=");
    expect(takeControl().disabled).toBe(false);
    flushSync(() => takeControl().click());
    await settle();
    expect(apiMock.mock.calls.some(([path]) => path.startsWith("/api/bots/scout/local-computer/join?"))).toBe(true);
    expect(native.viewer.open).toHaveBeenCalledOnce();
    await closeAllNativeDesktopViewers();
    apiMock.mockClear();

    autoSurface = "vm";
    renderBot(makeBot({ computer: undefined, threadId: "auto-vm-thread", tasks: [{ threadId: "auto-vm-thread", title: "Auto", createdAt: 1, approvalMode: "ask" }] }));
    await settle();
    expect(document.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,Vk0=");
    flushSync(() => takeControl().click());
    await settle();
    expect(apiMock.mock.calls.some(([path]) => path.startsWith("/api/bots/scout/local-computer/join?"))).toBe(true);
  });

  it("disables VM controls when computerMcp is unavailable", async () => {
    visibility.visible = true;
    const noVm = { ...engine("claude"), capabilities: { computerMcp: false, browserMcp: true } } as InstanceInfo;
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    flushSync(() => root!.render(createElement(BotEditorStore, {
      value: {
        state: { ...initialState, instances: [noVm], config: { box: { configured: true } } as AppState["config"] } as AppState,
        dispatch: vi.fn(),
        flushBotPatches: async () => null,
        refreshInstances: async () => {},
        refreshModels: async () => {},
      },
      children: createElement(RemoteDesktopPanel, { bot: makeBot({ computer: "vm" }), key: "scout" }),
    })));
    await settle();
    expect(takeControl().disabled).toBe(true);
    expect(apiMock).not.toHaveBeenCalled();
  });
});

describe("remote desktop panel entry focus", () => {
  it("opens onto its close button, the only entry a panel without tabs has", async () => {
    rememberComputerPanelOpen({ botId: "scout", opener: null, tabs: true });
    await open(makeBot());
    runFrames();
    expect(document.querySelector('[role="tablist"]')).toBeNull();
    expect(document.activeElement).toBe(panelClose());
  });

  it("leaves a pointer open's focus alone", async () => {
    rememberComputerPanelOpen({ botId: "scout", opener: null, tabs: false });
    await open(makeBot());
    expect(frames).toHaveLength(0);
    expect(document.activeElement).toBe(document.body);
  });

  it("returns focus to the opener from its X", async () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    rememberComputerPanelOpen({ botId: "scout", opener, tabs: true });
    await open(makeBot());
    runFrames();
    const close = panelClose();
    close.focus();

    flushSync(() => close.click());
    expect(document.activeElement).toBe(opener);
  });
});
