// @vitest-environment happy-dom
// Take control where the person watches: the real panel, its real control requests, a stand-in for the live desktop.
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, AppState, Bot, InstanceInfo } from "@/state/store";
import { publishLiveFrame } from "@/lib/live-events";
import { answerSignIn } from "@/lib/sign-in";
import { closeAllNativeDesktopViewers, closeNativeDesktopViewerForBot, nativeDesktopViewerForBot, openNativeDesktopViewer } from "@/lib/remote-desktop";

const fixture = vi.hoisted(() => ({
  dispatch: vi.fn(),
  held: false,
  releaseReply: null as Promise<void> | null,
  controlRead: null as Promise<void> | null,
  stopReply: null as Promise<void> | null,
  answerReply: null as Promise<void> | null,
  /** Whether a take with a lease gets it: false plays a hold someone else already has. */
  owned: true,
  sharedStatus: false,
  recoveryRequired: false,
  stopped: false,
  vpsMismatch: false,
  replacement: null as Promise<void> | null,
  mutationBodies: [] as unknown[],
  advanced: false,
  statusReads: 0,
  controls: [] as Array<{ action?: string; controlLeaseId?: string }>,
  posts: [] as string[],
  beacons: [] as Array<{ url: string; body: Record<string, unknown>; keepalive: boolean }>,
  live: null as null | { target: string; expanded: boolean; onReady: (ready: boolean) => void; onUnreachable: (diagnostic: Error) => void },
}));
vi.mock("./DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("./DesktopCapabilities")>(),
  useCaptionChrome: () => ({ padClass: undefined }),
  useDesktopCapabilities: () => ({
    ready: true,
    capabilities: {
      host: { platform: "darwin", label: "Host", session: "unknown", packaged: true, homeDir: "/Users/me" },
      windowChrome: "native",
      screenPreview: { available: false, interaction: "none" },
      dictation: { available: false, engine: "none", onDevice: false },
      localComputer: { available: false, support: "unsupported", enabled: false, status: "unavailable" },
    },
  }),
}));
vi.mock("@/lib/interface-mode", () => ({ useAdvancedMode: () => fixture.advanced, setAdvancedMode: () => {} }));
vi.mock("./CloudScreenPreview", () => ({
  CloudScreenPreview: ({ onOpen, expanded, onTakeControl, src }: { src: string | null; onOpen: () => void; expanded: boolean; onTakeControl: () => void }) => createElement("div", { "data-preview": "", "data-frame": src, "data-expanded": String(expanded) },
    createElement("button", { onClick: onOpen }, "preview"), expanded && createElement("button", { onClick: onTakeControl }, "Take control from preview")),
}));
vi.mock("./LiveDesktop", () => ({
  LiveDesktop: (props: NonNullable<typeof fixture.live>) => {
    fixture.live = props;
    return createElement("div", { "data-live-desktop": "", "data-target": props.target, "data-expanded": String(props.expanded) });
  },
}));
vi.mock("./AndroidDevicePanel", () => ({ AndroidDevicePanel: () => null, useAndroidUsbDevices: () => ({ devices: [] }) }));
vi.mock("./BrowserPanel", () => ({ BrowserPanel: () => null }));
vi.mock("./CloudBackendPicker", () => ({ CloudBackendPicker: () => null }));
vi.mock("./bot-settings/RoutinesSection", () => ({ RoutinesSection: () => null }));
vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  api: async (path: string, init?: RequestInit) => {
    const route = path.split("?")[0]!;
    if (init?.method === "POST") fixture.posts.push(route);
    if (route.includes("/sign-in/")) { await fixture.answerReply; return {}; }
    if (route === "/api/bots/scout/computer/control") {
      if (init?.method !== "POST") {
        const held = fixture.held;
        await fixture.controlRead;
        return { held, helpReason: null };
      }
      const body = JSON.parse(String(init.body));
      fixture.controls.push(body);
      if (body.action === "take") {
        const owned = !fixture.held || fixture.owned;
        fixture.held = true;
        return { held: true, helpReason: null, ...(body.controlLeaseId ? { owned: owned && fixture.owned, acquired: owned } : {}) };
      }
      if (body.action === "renew" || body.action === "check") return { held: fixture.held, owned: fixture.held && fixture.owned };
      await fixture.releaseReply;
      fixture.held = false;
      return { held: false, helpReason: null };
    }
    if (route === "/api/bots/scout/local-computer") {
      return {
        mode: "per-bot", max_instances: 2, image: true, create_supported: true, container: "running", imageMatches: true,
        managed: true, network: "loopback", security: "hardened", persistence: "durable", desktopReady: true, ready: true,
        problem: null, viewer_url: "http://127.0.0.1:49152/vnc.html#password=fixture", target_key: `bot:${"a".repeat(64)}`,
      };
    }
    if (route === "/api/bots/scout/local-computer/screenshot") return { image: "data:image/png;base64,FRAME" };
    if (route === "/api/bots/scout/computer/sleep") {
      await fixture.stopReply;
      return { configured: true, ready: false, managed: true, imageMatches: true, container: "stopped", problem: null };
    }
    if (route === "/api/bots/scout/computer/replace" || route === "/api/bots/scout/computer/provision") {
      fixture.mutationBodies.push(JSON.parse(String(init?.body ?? "{}")));
      await fixture.replacement;
      fixture.vpsMismatch = false;
      return { configured: true, ready: true, managed: true, imageMatches: true, container: "running", problem: null, container_name: "openbot-shared", container_id: "b".repeat(64) };
    }
    if (route === "/api/bots/scout/computer/recover") {
      fixture.mutationBodies.push(JSON.parse(String(init?.body)));
      fixture.recoveryRequired = false;
      return { ok: true };
    }
    if (route === "/api/bots/scout/computer") {
      if (fixture.recoveryRequired) return { configured: true, ready: !fixture.stopped, managed: true, imageMatches: true, container: fixture.stopped ? "stopped" : "running", sharedDesktop: { mode: "shared", recovering: true, needsRecovery: true } };
      if (fixture.vpsMismatch) return { ...(fixture.sharedStatus ? { sharedDesktop: { mode: "shared", recovering: true } } : {}), configured: true, ready: false, managed: true, imageMatches: false, container: "running", problem: "Prepare the pinned OpenBot Cua image on the VPS (Driver 0.37.0)", container_name: "openbot-shared", container_id: "a".repeat(64) };
      fixture.statusReads++;
      return { configured: true, ready: true, managed: true, imageMatches: true, container: "running", problem: null, box: { state: "ready" },
        ...(fixture.sharedStatus ? { sharedDesktop: { mode: "shared", controller: "bot", activeBot: { id: "alpha", name: "Alpha" }, waitingQueue: [{ id: "beta", name: "Beta" }] } } : {}) };
    }
    if (route === "/api/bots/scout/computer/screenshot") return { png: "FRAME", format: "png" };
    if (route === "/api/bots/scout/computer/join") return { joinUrl: `/vps-viewer/viewer${fixture.posts.filter(path => path === route).length}${"x".repeat(24)}/vnc.html` };
    if (route === "/api/bots/scout/computer/viewer-close") return { closed: true };
    return {};
  },
}));

const { ComputerPanel } = await import("./ComputerPanel");
const { BotEditorStore, initialState } = await import("@/state/store");

const engine = {
  instanceId: "claude", driverKind: "claudeAgent", displayName: "Claude", access: "subscription",
  snapshot: { state: "available", version: "1", authenticated: true },
  models: { default: "m", options: [{ id: "m", label: "M" }] },
  capabilities: { computerMcp: true, browserMcp: true },
} as InstanceInfo;
const makeBot = (patch: Partial<Bot> = {}): Bot => ({
  id: "scout", threadId: "thread", name: "Scout", title: "", description: "", color: "green",
  notifications: true, unread: false, busy: true, cloudBackend: "vps", messages: [],
  modelSelection: { instanceId: "claude", model: "m" },
  tasks: [{ threadId: "thread", title: "Thread", createdAt: 1, approvalMode: "ask" }],
  ...patch,
}) as unknown as Bot;

let root: Root | null = null;
let state: AppState;
let shown: Bot;
let flushMode: (() => Promise<Bot | null>) | null = null;
const flushBotPatches = async () => flushMode ? flushMode() : null;
const draw = () => flushSync(() => root!.render(createElement(BotEditorStore, {
  value: {
    state,
    dispatch: (action: Action) => {
      fixture.dispatch(action);
      if (action.type === "updateBot") {
        shown = { ...shown, ...action.patch } as Bot;
        queueMicrotask(draw);
        return;
      }
      if (action.type !== "computerControl") return;
      state = { ...state, computerControl: { ...state.computerControl, [action.botId]: { held: action.held, helpReason: action.helpReason, help: action.help } } };
      queueMicrotask(draw);
    },
    flushBotPatches,
    refreshInstances: async () => {},
    refreshModels: async () => {},
  },
  children: createElement(ComputerPanel, { bot: shown }),
})));
const settle = async () => {
  for (let i = 0; i < 25; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const open = async (bot: Bot) => {
  shown = bot;
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  draw();
  await settle();
};
const launchCapturedNative = async () => {
  const capture = await openNativeDesktopViewer({ botId: "scout", threadId: "thread", title: "Scout's live desktop", viewer: window.ogb!.desktopViewer!, request: (await import("@/state/store")).api, current: () => true });
  await settle();
  return capture;
};
const button = (label: string) => [...document.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label);
const press = async (label: string) => {
  const target = button(label);
  expect(target, `no "${label}" button in: ${document.body.textContent}`).toBeDefined();
  flushSync(() => target!.click());
  await settle();
};
const liveDesktop = () => document.querySelector<HTMLElement>("[data-live-desktop]");
const shownLive = () => vi.waitFor(() => expect(liveDesktop(), "the live desktop must replace the picture, here").not.toBeNull());
/** What the server's broadcast does to every open view. */
const heldElsewhere = (held: boolean) => {
  state = { ...state, computerControl: { ...state.computerControl, scout: { held, helpReason: null } } };
  if (root) draw();
};
const releases = () => fixture.beacons.filter((beacon) => beacon.url.split("?")[0] === "/api/bots/scout/computer/control" && beacon.body.action === "release");

beforeEach(() => {
  // The panel remembers each conversation's tab (computer-panel-view.ts), so one test's tab must not open the next test on it.
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  });
  fixture.held = false;
  fixture.controlRead = null;
  fixture.releaseReply = null;
  fixture.stopReply = null;
  fixture.answerReply = null;
  fixture.owned = true;
  fixture.sharedStatus = false;
  fixture.dispatch.mockClear();
  fixture.recoveryRequired = false;
  fixture.stopped = false;
  fixture.vpsMismatch = false;
  fixture.replacement = null;
  fixture.mutationBodies = [];
  fixture.advanced = false;
  fixture.statusReads = 0;
  flushMode = null;
  fixture.controls = [];
  fixture.posts = [];
  fixture.beacons = [];
  fixture.live = null;
  state = { ...initialState, instances: [engine], config: { box: { configured: true } } as AppState["config"], computerControl: {} } as AppState;
  vi.stubGlobal("ogb", {
    desktopViewer: { open: vi.fn(async () => true), close: vi.fn(async () => true), onState: () => () => {}, currentState: async () => ({ open: false, contextId: null }) },
  });
  vi.spyOn(window, "open").mockImplementation(() => null);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    fixture.beacons.push({ url, body, keepalive: init?.keepalive === true });
    if (url.split("?")[0] === "/api/bots/scout/computer/control" && body.action === "release") {
      fixture.held = false;
      setTimeout(() => heldElsewhere(false), 0);
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(async () => {
  await closeAllNativeDesktopViewers();
  root?.unmount();
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("taking control of a Local VM", () => {
  it("turns the panel's own picture into the live desktop at once; no window or tab opens", async () => {
    await open(makeBot({ computer: "vm" }));
    await press("Take control");
    await shownLive();
    expect(liveDesktop()!.dataset.target).toBe(`local/bot-${"a".repeat(64)}`);
    expect(window.ogb!.desktopViewer!.open, "nothing may open in another window").not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
    expect(fixture.controls).toEqual([{ action: "take", controlLeaseId: expect.stringMatching(/^[0-9a-f]{36}$/) }]);
    expect(document.body.textContent).toContain("You're in control");
    expect(button("Hand control back")).toBeDefined();
  });

  it("hands back at once and returns to watching", async () => {
    await open(makeBot({ computer: "vm" }));
    await press("Take control");
    await press("Hand control back");
    expect(fixture.controls.at(-1)).toEqual({ action: "release", controlLeaseId: fixture.controls[0]!.controlLeaseId });
    expect(liveDesktop()).toBeNull();
    expect(button("Take control")).toBeDefined();
  });

  it.each(["per-bot", "shared"] as const)("Full screen takes control of a Local VM with saved VPS mode %s", async vpsDesktopMode => {
    await open(makeBot({ computer: "vm", vpsDesktopMode }));
    await press("Full screen");
    expect(fixture.controls.map((control) => control.action)).toEqual(["take"]);
    await shownLive();
    expect(liveDesktop()!.dataset.expanded).toBe("true");
  });

  it("closing the panel, leaving its Screen view or closing the page gives back the hold it took", async () => {
    await open(makeBot({ computer: "vm" }));
    await press("Take control");
    const lease = fixture.controls[0]!.controlLeaseId;
    root!.unmount();
    root = null;
    expect(releases(), "closing the panel left the bot waiting").toEqual([
      { url: "/api/bots/scout/computer/control?threadId=thread", body: { action: "release", controlLeaseId: lease }, keepalive: true },
    ]);

    fixture.beacons = [];
    await open(makeBot({ computer: "vm" }));
    await press("Take control");
    await press("Browser");
    expect(releases(), "leaving the Screen view left the bot waiting").toHaveLength(1);

    fixture.beacons = [];
    await press("Screen");
    await press("Take control");
    window.dispatchEvent(new Event("pagehide"));
    await settle();
    expect(releases(), "closing the page left the bot waiting").toHaveLength(1);
    expect(liveDesktop()).toBeNull();
  });

  it("never gives back a hold another device has", async () => {
    fixture.held = true;
    fixture.owned = false;
    heldElsewhere(true);
    await open(makeBot({ computer: "vm" }));
    await press("Full screen");
    await settle();
    expect(liveDesktop()).toBeNull();
    root!.unmount();
    root = null;
    expect(releases()).toEqual([{ url: "/api/bots/scout/computer/control?threadId=thread", body: { action: "release", controlLeaseId: fixture.controls[0]!.controlLeaseId }, keepalive: true }]);
  });

  it("a hand-back from elsewhere ends the live view once it lasts, and a flicker does not", async () => {
    await open(makeBot({ computer: "vm" }));
    await press("Take control");
    await shownLive();
    heldElsewhere(false);
    await new Promise((resolve) => setTimeout(resolve, 300));
    heldElsewhere(true);
    await new Promise((resolve) => setTimeout(resolve, 1_700));
    expect(liveDesktop(), "an out-of-order event ended the session").not.toBeNull();
    heldElsewhere(false);
    await new Promise((resolve) => setTimeout(resolve, 1_700));
    await settle();
    expect(liveDesktop()).toBeNull();
    expect(releases(), "it was not this panel's to give back").toEqual([]);
  });

  it("a desktop that never comes up gives the computer back and says so", async () => {
    await open(makeBot({ computer: "vm" }));
    await press("Take control");
    await shownLive();
    flushSync(() => fixture.live!.onUnreachable(new Error("OpenBot couldn't open the live desktop. Try again.")));
    await settle();
    expect(releases()).toHaveLength(1);
    expect(liveDesktop()).toBeNull();
    expect(document.body.textContent).toContain("OpenBot couldn't open the live desktop. Try again.");
  });
});

describe("taking control of other computers", () => {
  it("only claims shared control with a live frame and refreshes the holder after a failed stream", async () => {
    fixture.sharedStatus = true;
    await open(makeBot({ computer: "cloud", cloudBackend: "vps", vpsDesktopMode: "shared" }));
    await press("Take control");
    await shownLive();
    expect(document.body.textContent).not.toContain("You're in control");
    flushSync(() => fixture.live!.onReady(true));
    expect(document.body.textContent).toContain("You're in control");
    flushSync(() => fixture.live!.onReady(false));
    expect(document.body.textContent).not.toContain("You're in control");
    const reads = fixture.statusReads;
    flushSync(() => fixture.live!.onUnreachable(new Error("Screen connection failed.")));
    await settle();
    expect(fixture.controls).toContainEqual({ action: "release", controlLeaseId: fixture.controls[0]!.controlLeaseId });
    expect(state.computerControl.scout?.held).toBe(false);
    expect(fixture.statusReads).toBeGreaterThan(reads);
    expect(document.body.textContent).toContain("Screen connection failed.");
    expect(button("Take control")?.disabled).toBe(false);
  });

  it("ignores a delayed initial status after a successful takeover", async () => {
    let finish!: () => void;
    fixture.controlRead = new Promise(resolve => { finish = resolve; });
    await open(makeBot({ computer: "cloud", vpsDesktopMode: "shared" }));
    await press("Take control");
    await shownLive();
    finish();
    await settle();
    expect(state.computerControl.scout?.held).toBe(true);
    expect(liveDesktop()).not.toBeNull();
    await press("Hand control back");
    expect(state.computerControl.scout?.held).toBe(false);
  });

  it.each(["per-bot", "shared"] as const)("keeps Start available after sleeping a %s VPS", async vpsDesktopMode => {
    fixture.advanced = true;
    fixture.sharedStatus = vpsDesktopMode === "shared";
    await open(makeBot({ computer: "cloud", busy: false, vpsDesktopMode }));
    await press("Sleep");
    expect(button("Sleep")).toBeUndefined();
    expect(fixture.posts).not.toContain("/api/bots/scout/computer/provision");
    await press("Start the desktop on your VPS");
    expect(fixture.posts.filter(path => path.endsWith("/provision"))).toHaveLength(1);
    expect(button("Sleep")).toBeDefined();
  });

  it("ignores a late Sleep response after switching to a different desktop", async () => {
    let finish!: () => void;
    fixture.stopReply = new Promise(resolve => { finish = resolve; });
    fixture.advanced = true;
    await open(makeBot({ computer: "cloud", busy: false, vpsDesktopMode: "shared" }));
    await press("Sleep");
    shown = makeBot({ computer: "cloud", busy: false, vpsDesktopMode: "per-bot" });
    draw();
    await settle();
    finish();
    await settle();
    expect(button("Sleep")?.disabled).toBe(false);
    expect(button("Start the desktop on your VPS")).toBeUndefined();
  });

  it("waits for the saved VPS mode before checking the new desktop", async () => {
    fixture.advanced = true;
    await open(makeBot({ computer: "cloud", cloudBackend: "vps", busy: false }));
    const reads = fixture.statusReads;
    let finish!: (bot: Bot) => void;
    flushMode = () => new Promise<Bot>(resolve => { finish = resolve; });
    await press("Shared VPS Desktop");
    expect(fixture.statusReads).toBe(reads);
    expect(fixture.posts).not.toContain("/api/bots/scout/computer/provision");
    expect(finish).toBeDefined();
    finish(shown);
    await settle();
    expect(fixture.statusReads).toBe(reads + 1);
  });

  it.each([[true, false], [false, false], [true, true]])("keeps recovery exclusively in Settings (advanced %s, stopped %s)", async (advanced, stopped) => {
    fixture.stopped = stopped;
    fixture.sharedStatus = true;
    fixture.recoveryRequired = true;
    fixture.advanced = advanced;
    await open(makeBot({ computer: "cloud", cloudBackend: "vps", vpsDesktopMode: "shared", busy: false }));
    expect(button("Reconnect and take control")).toBeUndefined();
    expect(button("Reset desktop")).toBeUndefined();
    expect(document.body.textContent).not.toContain("unsaved changes");
    if (!stopped) {
      expect(button("Take control")!.parentElement).toBe(button("Sleep")!.parentElement);
      await press("Take control");
      expect(fixture.dispatch).toHaveBeenCalledWith({ type: "toggleAppSettings", open: true, section: "computer" });
    }
    expect(fixture.mutationBodies).toEqual([]);
    expect(fixture.controls).toEqual([]);
  });

  it("shows the shared desktop holder and queue while preserving Take Control", async () => {
    fixture.sharedStatus = true;
    await open(makeBot({ computer: "cloud", cloudBackend: "vps", vpsDesktopMode: "shared" }));
    expect(document.body.textContent).toContain("Shared VPS Desktop");
    expect(document.body.textContent).toContain("Alpha is using it");
    expect(document.body.textContent).toContain("Waiting: Beta");
    expect(button("Take control")).toBeDefined();
  });

  it.each(["preview", "Full screen"])("opens a shared VPS with %s as one fullscreen observe preview until explicit Take control", async label => {
    fixture.sharedStatus = true;
    await open(makeBot({ computer: "cloud", cloudBackend: "vps", vpsDesktopMode: "shared" }));
    const captures = () => fixture.posts.filter(path => path.endsWith("/screenshot")).length;
    expect(captures()).toBe(1);
    await press(label);
    expect(document.querySelectorAll("[data-preview]")).toHaveLength(1);
    expect(document.querySelector<HTMLElement>("[data-preview]")!.dataset.expanded).toBe("true");
    expect(captures()).toBe(1);
    expect(fixture.controls).toEqual([]);
    expect(liveDesktop()).toBeNull();
    expect(fixture.posts.some(path => path.endsWith("/join"))).toBe(false);
    await press("Take control from preview");
    await shownLive();
    expect(fixture.controls[0]).toMatchObject({ reclaim: true, action: "take" });
    expect(fixture.controls.map(control => control.action)).toEqual(["take"]);
    expect(liveDesktop()!.dataset.expanded).toBe("true");
  });

  it("waits for handback and immediately requests a fresh shared preview despite a recent frame", async () => {
    fixture.sharedStatus = true;
    await open(makeBot({ computer: "cloud", vpsDesktopMode: "shared" }));
    const frame = { kind: "screen" as const, botId: "scout", threadId: "thread" };
    flushSync(() => publishLiveFrame({ ...frame, surface: "computer", png: "BEFORE" }));
    flushSync(() => publishLiveFrame({ ...frame, surface: "browser", png: "BROWSER" }));
    expect(document.querySelector("[data-preview]")?.getAttribute("data-frame")).toContain("BEFORE");
    await press("Take control");
    await shownLive();
    flushSync(() => fixture.live!.onReady(true));
    const captures = () => fixture.posts.filter(path => path.endsWith("/screenshot")).length;
    const before = captures();
    let release!: () => void;
    fixture.releaseReply = new Promise(resolve => { release = resolve; });
    await press("Hand control back");
    expect(captures()).toBe(before);
    expect(button("Take control")?.disabled).toBe(true);
    release();
    await settle();
    expect(captures()).toBe(before + 1);
    expect(button("Take control")?.disabled).toBe(false);
  });

  it("a VPS is driven in place too, and handing back closes its viewer tunnel", async () => {
    await open(makeBot({ computer: "cloud", cloudBackend: "vps" }));
    await press("Take control");
    await shownLive();
    expect(liveDesktop()!.dataset.target).toBe("vps/scout");
    expect(window.ogb!.desktopViewer!.open).not.toHaveBeenCalled();
    await press("Hand control back");
    expect(fixture.beacons.some((beacon) => beacon.url.startsWith("/api/bots/scout/computer/viewer-close"))).toBe(true);
  });

  it("keeps the current native viewer recognized after an older window's delayed close event", async () => {
    let onState: ((state: { open: boolean; contextId: string | null }) => void) | undefined;
    window.ogb!.desktopViewer!.onState = listener => { onState = listener; return () => { onState = undefined; }; };
    await open(makeBot({ computer: "cloud" })); await launchCapturedNative();
    const nativeOpen = vi.mocked(window.ogb!.desktopViewer!.open), first = nativeOpen.mock.calls[0]![2];
    flushSync(() => onState!({ open: true, contextId: first })); await settle();
    await launchCapturedNative();
    const second = nativeOpen.mock.calls[1]![2]; expect(second).not.toBe(first);
    flushSync(() => onState!({ open: true, contextId: second })); await settle();
    const screenshots = () => fixture.posts.filter(path => path === "/api/bots/scout/computer/screenshot").length;
    const before = screenshots();
    flushSync(() => onState!({ open: false, contextId: first })); await settle(); expect(screenshots()).toBe(before);
    flushSync(() => onState!({ open: false, contextId: second })); await settle(); expect(screenshots()).toBeGreaterThan(before);
  });

  it("opens a self-hosted desktop through the captured native viewer API", async () => {
    await open(makeBot({ computer: "cloud" }));
    await launchCapturedNative();
    expect(liveDesktop()).toBeNull();
    expect(fixture.posts).toContain("/api/bots/scout/computer/join");
    expect(window.ogb!.desktopViewer!.open).toHaveBeenCalledWith(expect.stringContaining("/vps-viewer/"), "Scout's live desktop", expect.stringMatching(/^desktop-[a-f0-9]{36}$/));
  });

  it("closes the captured contextId by active generation on hand-back and sign-in Done/Cancel, never by botId", async () => {
    let onState: ((state: { open: boolean; contextId: string | null }) => void) | undefined;
    window.ogb!.desktopViewer!.onState = listener => { onState = listener; return () => { onState = undefined; }; };
    await open(makeBot({ computer: "cloud" }));
    await launchCapturedNative();
    const nativeOpen = vi.mocked(window.ogb!.desktopViewer!.open);
    const nativeClose = vi.mocked(window.ogb!.desktopViewer!.close);
    const firstContext = nativeOpen.mock.calls[0]![2];
    flushSync(() => onState!({ open: true, contextId: firstContext }));
    await settle();
    await launchCapturedNative();
    const secondContext = nativeOpen.mock.calls[1]![2];
    expect(secondContext).not.toBe(firstContext);
    flushSync(() => onState!({ open: true, contextId: secondContext }));
    await settle();
    expect(await closeNativeDesktopViewerForBot("scout", "thread", 0)).toBeUndefined();
    expect(nativeDesktopViewerForBot(secondContext, "scout", "thread")).toBe(true);
    heldElsewhere(true);
    nativeClose.mockClear();
    await press("Hand control back");
    expect(nativeClose).toHaveBeenCalledWith(secondContext);
    expect(nativeClose).not.toHaveBeenCalledWith("scout");

    heldElsewhere(false);
    await launchCapturedNative();
    const thirdContext = nativeOpen.mock.calls[2]![2];
    flushSync(() => onState!({ open: true, contextId: thirdContext }));
    await settle();
    nativeClose.mockClear();
    await answerSignIn({ botId: "scout", threadId: "thread", messageId: "msg-1", place: "cloud" }, "done");
    await settle();
    expect(nativeClose).toHaveBeenCalledWith(thirdContext);
    expect(nativeClose).not.toHaveBeenCalledWith("scout");
  });
});


it.each(["done", "cancel"] as const)("keeps a replacement viewer open when an older sign-in %s response arrives", async answer => {
  await open(makeBot({ computer: "cloud" }));
  await launchCapturedNative();
  let finish!: () => void;
  fixture.answerReply = new Promise<void>(resolve => { finish = resolve; });
  const pending = answerSignIn({ botId: "scout", threadId: "thread", messageId: "old-card", place: "cloud" }, answer);
  const next = await openNativeDesktopViewer({ botId: "scout", threadId: "thread", title: "replacement", viewer: window.ogb!.desktopViewer!, request: (await import("@/state/store")).api, current: () => true });
  vi.mocked(window.ogb!.desktopViewer!.close).mockClear();
  finish(); await pending;
  expect(nativeDesktopViewerForBot(next.contextId, "scout", "thread")).toBe(true);
  expect(window.ogb!.desktopViewer!.close).not.toHaveBeenCalledWith(next.contextId);
  expect(fixture.held).toBe(true);
});

it("surfaces a native hand-back failure and retries the same captured viewer", async () => {
  await open(makeBot({ computer: "cloud" })); await launchCapturedNative();
  const close = vi.mocked(window.ogb!.desktopViewer!.close), context = vi.mocked(window.ogb!.desktopViewer!.open).mock.calls[0]![2];
  close.mockRejectedValueOnce(new Error("fixture native close failed"));
  const card = { botId: "scout", threadId: "thread", messageId: "card", place: "cloud" as const };
  await expect(answerSignIn(card, "done")).rejects.toThrow("hand-back is incomplete");
  await answerSignIn(card, "done");
  expect(close.mock.calls.filter(([id]) => id === context)).toHaveLength(2);
  expect(nativeDesktopViewerForBot(context, "scout", "thread")).toBe(false);
});


it("waits for captured native close before answering the sign-in card", async () => {
  await open(makeBot({ computer: "cloud" })); await launchCapturedNative();
  let complete!: (closed: boolean) => void;
  vi.mocked(window.ogb!.desktopViewer!.close).mockImplementationOnce(() => new Promise<boolean>(resolve => { complete = resolve; }));
  const pending = answerSignIn({ botId: "scout", threadId: "thread", messageId: "card", place: "cloud" }, "done");
  await settle(); expect(fixture.posts.filter(path => path.includes("/sign-in-cards/"))).toEqual([]);
  complete(true); await pending;
  expect(fixture.posts.filter(path => path.includes("/sign-in-cards/"))).toEqual(["/api/bots/scout/sign-in-cards/card/done"]);
});


describe("replacing an outdated VPS desktop", () => {
  const mutations = () => fixture.posts.filter((path) => !path.endsWith("/screenshot"));
  const replaceLabel = "Replace the desktop on your VPS";
  const openOutdated = async (mode: "shared" | "per-bot" = "shared") => {
    fixture.advanced = true;
    fixture.vpsMismatch = true;
    await open(makeBot({ computer: "cloud", busy: false, vpsDesktopMode: mode }));
  };

  it("requires recovery before an outdated shared desktop can be replaced", async () => {
    fixture.sharedStatus = true;
    await openOutdated();
    expect(document.body.textContent).toContain("Paused · Settings → Bot desktops");
    expect(button(replaceLabel)?.disabled).toBe(true);
    expect(mutations()).toEqual([]);
  });

  it("warns about every bot and desktop file loss before replacing the captured shared container", async () => {
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    await openOutdated();
    expect(document.body.textContent).toContain("Your shared desktop needs an update");
    expect(document.body.textContent).not.toContain("Prepare the pinned");
    expect(button("Take control")).toBeUndefined();
    await press(replaceLabel);
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/every bot.*Files stored only inside the desktop will be deleted/));
    expect(mutations()).toEqual(["/api/bots/scout/computer/replace"]);
    expect(fixture.mutationBodies).toEqual([{ confirmName: "openbot-shared", containerId: "a".repeat(64) }]);
    expect(button(replaceLabel)).toBeUndefined();
  });

  it("does not mutate when confirmation is cancelled", async () => {
    vi.stubGlobal("confirm", vi.fn(() => false));
    await openOutdated();
    await press(replaceLabel);
    expect(mutations()).toEqual([]);
  });

  it("keeps the failed attempt visible without retrying and clears it after a deliberate successful retry", async () => {
    vi.stubGlobal("confirm", vi.fn(() => true));
    await openOutdated();
    fixture.replacement = Promise.reject(new Error("VPS replacement could not acquire the shared desktop"));
    await press(replaceLabel);
    await settle();
    expect(document.body.textContent).toContain("VPS replacement could not acquire the shared desktop");
    expect(mutations()).toEqual(["/api/bots/scout/computer/replace"]);
    fixture.replacement = null;
    await press(replaceLabel);
    expect(mutations()).toEqual(["/api/bots/scout/computer/replace", "/api/bots/scout/computer/replace"]);
    expect(document.body.textContent).not.toContain("VPS replacement could not acquire the shared desktop");
  });

  it("allows only one pending shared replacement", async () => {
    vi.stubGlobal("confirm", vi.fn(() => true));
    await openOutdated();
    let finish!: () => void;
    fixture.replacement = new Promise<void>((resolve) => { finish = resolve; });
    flushSync(() => { button(replaceLabel)!.click(); button(replaceLabel)!.click(); });
    await settle();
    expect(mutations()).toEqual(["/api/bots/scout/computer/replace"]);
    finish();
    await settle();
  });

  it("retains the remove and provision flow for private VPS desktops", async () => {
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    await openOutdated("per-bot");
    await press(replaceLabel);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Scout's desktop"));
    expect(mutations()).toEqual(["/api/bots/scout/computer/remove", "/api/bots/scout/computer/provision"]);
  });
  it("updates an incompatible member tab when polling finds the desktop ready", async () => {
    const intervals = vi.spyOn(window, "setInterval");
    await openOutdated();
    fixture.vpsMismatch = false;
    const refresh = intervals.mock.calls.find(([, delay]) => delay === 5_000)?.[0];
    expect(typeof refresh).toBe("function");
    (refresh as () => void)();
    await settle();
    expect(button(replaceLabel)).toBeUndefined();
    expect(document.body.textContent).not.toContain("Your shared desktop needs an update");
    expect(button("Take control")?.disabled).toBe(false);
    expect(mutations()).toEqual([]);
  });

  it("ignores a failed response after switching away from the VPS", async () => {
    vi.stubGlobal("confirm", vi.fn(() => true));
    await openOutdated();
    let fail!: (error: Error) => void;
    fixture.replacement = new Promise<void>((_, reject) => { fail = reject; });
    await press(replaceLabel);
    shown = makeBot({ computer: "off", busy: false });
    draw();
    await settle();
    const switchedView = document.body.textContent;
    fail(new Error("stale replacement failed"));
    await settle();
    expect(document.body.textContent).toBe(switchedView);
    expect(document.body.textContent).not.toContain("stale replacement failed");
    expect(mutations()).toEqual(["/api/bots/scout/computer/replace"]);
  });

});
