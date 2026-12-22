import RFB from "@novnc/novnc";
import { DESKTOP_VIEWER_TARGET } from "../../shared/desktop-viewer";

export type DesktopStreamStage = "socket" | "greeting" | "negotiation" | "authentication" | "frame" | "stream";

export interface DesktopConnectionEvents {
  stage?(stage: DesktopStreamStage): void;
  connected(): void;
  disconnected(): void;
  clipboard?(text: string): void;
}

/** The connection never came up: the link was wrong, the desktop is gone, or it did not answer in time. */
export class DesktopUnreachable extends Error {
  readonly invalid: boolean;
  constructor(invalid = false, readonly stage: "join" | "metadata" | "stream" = "stream", readonly status?: number) {
    super(invalid ? "invalid desktop link" : "desktop unreachable");
    this.invalid = invalid;
  }
}

function trackActivity(area: EventTarget, client: RFB, path: string, controlLeaseId: string) {
  const inputs = ["pointerdown", "pointermove", "wheel", "keydown", "touchstart", "input"];
  let next = 0;
  let pending: ReturnType<typeof setTimeout> | undefined;
  const send = () => {
    pending = undefined;
    if (client.viewOnly) return;
    next = Date.now() + 1_000;
    void fetch(path, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "activity", controlLeaseId }), redirect: "error", keepalive: true }).catch(() => {});
  };
  const activity = () => {
    if (client.viewOnly || pending) return;
    if (Date.now() >= next) send();
    else pending = setTimeout(send, next - Date.now());
  };
  for (const event of inputs) area.addEventListener(event, activity, { capture: true, passive: true });
  return () => {
    clearTimeout(pending);
    for (const event of inputs) area.removeEventListener(event, activity, true);
  };
}

/** Security: only desktop pixels and input cross the VM boundary. The app's own noVNC client talks RFB through the
 * desktop proxy; the VM never supplies page code. A VPS opens its tunnel first; a Local VM's viewer runs with it. */
export async function connectDesktop(screen: HTMLElement, target: string, options: {
  threadId?: string | null;
  botId?: string | null;
  controlLeaseId?: string | null;
  renewLease?: boolean;
  waitForFrame?: boolean;
  signal: AbortSignal;
  events: DesktopConnectionEvents;
}): Promise<RFB> {
  if (!DESKTOP_VIEWER_TARGET.test(target)) throw new DesktopUnreachable(true);
  if (Boolean(options.botId) !== Boolean(options.controlLeaseId) || options.botId && !/^[\w-]+$/.test(options.botId) || options.controlLeaseId && !/^[A-Za-z0-9_-]{16,120}$/.test(options.controlLeaseId)) throw new DesktopUnreachable(true);
  const authority = new URLSearchParams(options.botId && options.controlLeaseId ? { botId: options.botId, controlLeaseId: options.controlLeaseId, ...(options.threadId ? { threadId: options.threadId } : {}) } : {});
  const { signal: cancelled, events } = options;
  const signal = AbortSignal.any([cancelled, AbortSignal.timeout(30_000)]);
  if (target.startsWith("vps/")) {
    const params = new URLSearchParams({ ...(options.threadId ? { threadId: options.threadId } : {}), ...(options.controlLeaseId ? { controlLeaseId: options.controlLeaseId } : {}) });
    const query = params.size ? `?${params}` : "";
    const joined = await fetch(`/api/bots/${target.slice(4)}/computer/join${query}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal,
    });
    if (!joined.ok) throw new DesktopUnreachable(false, "join", joined.status);
  }
  const path = `/api/desktop-viewer/${target}`;
  const query = authority.size ? `?${authority}` : "";
  const response = await fetch(`${path}${query}`, { signal, credentials: "same-origin", cache: "no-store", redirect: "error" });
  if (!response.ok) throw new DesktopUnreachable(false, "metadata", response.status);
  const config = await response.json();
  cancelled.throwIfAborted();
  const websocket = new URL(`${path}/websockify${query}`, location.href);
  websocket.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const shared = options.waitForFrame || config.shared === true;
  const report = shared ? events.stage : undefined;
  report?.("socket");
  const socket = report ? new WebSocket(websocket.href) : undefined;
  socket?.addEventListener("open", () => report?.("greeting"), { once: true });
  socket?.addEventListener("message", () => report?.("negotiation"), { once: true });
  let client: RFB;
  try {
    client = new RFB(screen, socket ?? websocket.href, {
      credentials: { password: config.password ?? "", username: "", target: "" },
    });
  } catch (error) {
    socket?.close();
    throw error;
  }
  if (shared) client.viewOnly = true;
  let stopTracking: (() => void) | undefined;
  client.scaleViewport = true;
  client.background = "var(--color-inset)";
  let ended = false;
  let renewing = false;
  const renewal = options.renewLease && options.botId && options.controlLeaseId ? setInterval(() => {
    if (renewing || cancelled.aborted || ended) return;
    renewing = true;
    const query = options.threadId ? `?${new URLSearchParams({ threadId: options.threadId })}` : "";
    void fetch(`/api/bots/${options.botId}/computer/control${query}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "renew", controlLeaseId: options.controlLeaseId }), signal: AbortSignal.any([cancelled, AbortSignal.timeout(5000)]), redirect: "error" })
      .then(async response => { const value = await response.json(); if (!response.ok || value.owned !== true) throw new Error(); }, () => { throw new DesktopUnreachable(); })
      .catch(() => { if (!cancelled.aborted) { client.disconnect(); end(); } }).finally(() => { renewing = false; });
  }, 20_000) : undefined;
  const deadline = setTimeout(() => { client.disconnect(); end(); }, 15_000);
  function end() {
    clearTimeout(deadline);
    clearInterval(renewal);
    stopTracking?.();
    if (ended || cancelled.aborted) return;
    ended = true;
    events.disconnected();
  }
  cancelled.addEventListener("abort", () => { clearTimeout(deadline); clearInterval(renewal); stopTracking?.(); }, { once: true });
  client.addEventListener("securityfailure", () => report?.("authentication"));
  client.addEventListener("connect", () => {
    const ready = () => {
      clearTimeout(deadline);
      if (cancelled.aborted || ended) return;
      if (shared && options.botId && options.controlLeaseId) {
        const query = options.threadId ? `?${new URLSearchParams({ threadId: options.threadId })}` : "";
        const area = options.renewLease ? screen.ownerDocument : screen.closest("[data-live-desktop]") ?? screen;
        stopTracking = trackActivity(area, client, `/api/bots/${options.botId}/computer/control${query}`, options.controlLeaseId);
        if (options.renewLease) client.viewOnly = false;
      }
      report?.("stream");
      events.connected();
    };
    if (!shared) return ready();
    report?.("frame");
    // noVNC 1.7 emits connect before the first framebuffer update. Its Display copies rendered pixels to the visible canvas with drawImage.
    const context = screen.querySelector("canvas")?.getContext("2d");
    if (!context) { client.disconnect(); end(); return; }
    const draw = context.drawImage;
    const restore = () => { context.drawImage = draw; };
    context.drawImage = function (...args: Parameters<typeof draw>) {
      draw.apply(context, args);
      restore();
      cancelled.removeEventListener("abort", restore);
      requestAnimationFrame(ready);
    } as typeof draw;
    cancelled.addEventListener("abort", restore, { once: true });
  });
  client.addEventListener("disconnect", end);
  client.addEventListener("clipboard", (event) => {
    if (!cancelled.aborted) events.clipboard?.(event.detail.text);
  });
  return client;
}

/** Explicit text entry works with phone keyboards without reading the clipboard; non-Latin text uses Unicode keysyms. */
export function typeOnDesktop(client: RFB, text: string): void {
  for (const char of text) {
    const code = char.codePointAt(0)!;
    client.sendKey(code === 10 ? 0xff0d : code === 9 ? 0xff09 : code <= 255 ? code : 0x01000000 | code, null);
  }
}
