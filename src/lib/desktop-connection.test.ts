// @vitest-environment happy-dom
// One connection path for every in-app desktop: the panel's live desktop and the full-page viewer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const clients = vi.hoisted(() => [] as Array<{
  url: string;
  password: string;
  listeners: Map<string, Array<(event: { detail: { text: string } }) => void>>;
  disconnected: number;
  emit(type: string, text?: string): void;
}>);
vi.mock("@novnc/novnc", () => ({
  default: class {
    url: string;
    password: string;
    listeners = new Map<string, Array<(event: { detail: { text: string } }) => void>>();
    disconnected = 0;
    scaleViewport = false;
    background = "";
    constructor(_screen: HTMLElement, url: string, options: { credentials: { password: string } }) {
      this.url = url;
      this.password = options.credentials.password;
      clients.push(this);
    }
    addEventListener(type: string, listener: (event: { detail: { text: string } }) => void) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    disconnect() {
      this.disconnected++;
      this.emit("disconnect");
    }
    emit(type: string, text = "") {
      for (const listener of this.listeners.get(type) ?? []) listener({ detail: { text } });
    }
  },
}));

const { connectDesktop, DesktopUnreachable, typeOnDesktop } = await import("./desktop-connection");
const asked: string[] = [];
const events = () => ({ connected: vi.fn(), disconnected: vi.fn(), clipboard: vi.fn() });

beforeEach(() => {
  clients.length = 0;
  asked.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    asked.push(`${init?.method ?? "GET"} ${url}`);
    return new Response(JSON.stringify({ password: "fixture-secret" }), { status: 200 });
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("connecting to a desktop", () => {
  it("distinguishes a refused viewer login from a failed tunnel without exposing server messages", async () => {
    const socket = new EventTarget();
    vi.stubGlobal("WebSocket", class { constructor() { return socket; } });
    const on = { ...events(), stage: vi.fn() };
    const client = await connectDesktop(document.createElement("div"), "vps/scout", {
      signal: new AbortController().signal, events: on, waitForFrame: true,
    });
    expect(clients[0]!.url).toBe(socket);
    socket.dispatchEvent(new Event("open"));
    socket.dispatchEvent(new Event("message"));
    socket.dispatchEvent(new Event("message"));
    clients[0]!.emit("securityfailure", "private server response");
    client.disconnect();
    expect(on.stage.mock.calls).toEqual([["socket"], ["greeting"], ["negotiation"], ["authentication"]]);
    expect(on.connected).not.toHaveBeenCalled();
    expect(on.disconnected).toHaveBeenCalledOnce();
  });

  it("renews a standalone viewer's captured lease and disconnects when it expires without taking control", async () => {
    vi.useFakeTimers(); const on = events(), lease = "owned-lease-0123456789";
    const fetch = vi.fn(async (url: string, init?: RequestInit) => new Response(JSON.stringify(init?.method === "POST" && url.includes("/computer/control") ? { owned: false } : { password: "fixture" }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await connectDesktop(document.createElement("div"), "local/shared", { botId: "scout", threadId: "actual-thread", controlLeaseId: lease, renewLease: true, signal: new AbortController().signal, events: on });
    clients[0]!.emit("connect");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetch).toHaveBeenLastCalledWith("/api/bots/scout/computer/control?threadId=actual-thread", expect.objectContaining({ body: JSON.stringify({ action: "renew", controlLeaseId: lease }) }));
    expect(clients[0]!.disconnected).toBe(1); expect(on.disconnected).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("binds metadata, tunnel join and the RFB socket to the captured control lease", async () => {
    const lease = "captured-lease-0123456789";
    await connectDesktop(document.createElement("div"), "vps/scout", { botId: "scout", controlLeaseId: lease, threadId: "thread", signal: new AbortController().signal, events: events() });
    const query = `botId=scout&controlLeaseId=${lease}&threadId=thread`;
    expect(asked).toEqual([`POST /api/bots/scout/computer/join?threadId=thread&controlLeaseId=${lease}`, `GET /api/desktop-viewer/vps/scout?${query}`]);
    expect(clients[0]!.url).toBe(`ws://${location.host}/api/desktop-viewer/vps/scout/websockify?${query}`);
  });

  it("speaks RFB through the app's own proxy, never the VM's page", async () => {
    const on = events();
    await connectDesktop(document.createElement("div"), `local/bot-${"a".repeat(64)}`, { signal: new AbortController().signal, events: on });
    expect(asked).toEqual([`GET /api/desktop-viewer/local/bot-${"a".repeat(64)}`]);
    expect(clients[0]!.url).toBe(`ws://${location.host}/api/desktop-viewer/local/bot-${"a".repeat(64)}/websockify`);
    expect(clients[0]!.password).toBe("fixture-secret");
    clients[0]!.emit("connect");
    clients[0]!.emit("clipboard", "copied");
    expect(on.connected).toHaveBeenCalledTimes(1);
    expect(on.clipboard).toHaveBeenCalledWith("copied");
  });

  it("opens a VPS's tunnel for this conversation first", async () => {
    await connectDesktop(document.createElement("div"), "vps/scout", { threadId: "thread", signal: new AbortController().signal, events: events() });
    expect(asked).toEqual(["POST /api/bots/scout/computer/join?threadId=thread", "GET /api/desktop-viewer/vps/scout"]);
  });

  it("refuses a target the proxy does not serve, before any request", async () => {
    await expect(connectDesktop(document.createElement("div"), "../api/secret", { signal: new AbortController().signal, events: events() }))
      .rejects.toMatchObject({ invalid: true });
    expect(asked).toEqual([]);
  });

  it("a viewer the server refuses is unreachable, not a hang", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 409 })));
    await expect(connectDesktop(document.createElement("div"), "local/shared", { signal: new AbortController().signal, events: events() }))
      .rejects.toMatchObject({ stage: "metadata", status: 409 });
  });

  it("reports only the failed setup stage and HTTP status", async () => {
    const fetch = vi.fn(async () => new Response("private-server-diagnostic", { status: 502 }));
    vi.stubGlobal("fetch", fetch);
    const result = connectDesktop(document.createElement("div"), "vps/scout", { signal: new AbortController().signal, events: events() });
    await expect(result).rejects.toBeInstanceOf(DesktopUnreachable);
    await expect(result).rejects.toMatchObject({ stage: "join", status: 502, message: "desktop unreachable" });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("a desktop that never answers is given up after 15 seconds, and says so once", async () => {
    vi.useFakeTimers();
    const on = events();
    await connectDesktop(document.createElement("div"), "local/shared", { signal: new AbortController().signal, events: on });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(clients[0]!.disconnected).toBe(1);
    expect(on.disconnected).toHaveBeenCalledTimes(1);
    clients[0]!.emit("connect");
    expect(on.connected).not.toHaveBeenCalled();
  });

  it("goes quiet once the viewer has left", async () => {
    vi.useFakeTimers();
    const left = new AbortController();
    const on = events();
    await connectDesktop(document.createElement("div"), "local/shared", { signal: left.signal, events: on });
    left.abort();
    clients[0]!.emit("connect");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(on.connected).not.toHaveBeenCalled();
    expect(on.disconnected).not.toHaveBeenCalled();
  });

  it("types text as keysyms, Latin and not", () => {
    const sent: number[] = [];
    typeOnDesktop({ sendKey: (keysym: number) => sent.push(keysym) } as never, "a\n\tП");
    expect(sent).toEqual([0x61, 0xff0d, 0xff09, 0x0100041f]);
  });
});

it.each([false, true])("enables shared input and tracks activity only after a live frame (standalone %s)", async standalone => {
  const screen = document.createElement("div"), canvas = document.createElement("canvas");
  const draw = vi.fn(), context = { drawImage: draw };
  Object.defineProperty(canvas, "getContext", { value: () => context });
  screen.append(canvas);
  const on = events(), controller = new AbortController();
  const lease = "active-lease-0123456789";
  const fetch = vi.fn(async (_path: string, _init?: RequestInit) => new Response(JSON.stringify({ shared: true, password: "test" })));
  vi.stubGlobal("fetch", fetch);
  const client = await connectDesktop(screen, "vps/scout", { signal: controller.signal, events: on, waitForFrame: !standalone,
    botId: "scout", threadId: "thread", controlLeaseId: lease, renewLease: standalone });
  fetch.mockClear();
  const move = () => (standalone ? document : screen).dispatchEvent(new Event("pointermove", { bubbles: true }));
  clients[0]!.emit("connect");
  expect(client.viewOnly).toBe(true);
  expect(on.connected).not.toHaveBeenCalled();
  move();
  expect(fetch).not.toHaveBeenCalled();
  context.drawImage(canvas, 0, 0);
  expect(context.drawImage).toBe(draw);
  await vi.waitFor(() => expect(on.connected).toHaveBeenCalledOnce());
  expect(client.viewOnly).toBe(!standalone);
  client.viewOnly = false;
  move(); move();
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledWith("/api/bots/scout/computer/control?threadId=thread", expect.objectContaining({
    body: JSON.stringify({ action: "activity", controlLeaseId: lease }),
  }));
  controller.abort();
  move();
  expect(fetch).toHaveBeenCalledOnce();
  client.disconnect();
});
