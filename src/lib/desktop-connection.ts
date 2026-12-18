import RFB from "@novnc/novnc";
import { DESKTOP_VIEWER_TARGET } from "../../shared/desktop-viewer";

export interface DesktopConnectionEvents {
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

/** Security: only desktop pixels and input cross the VM boundary. The app's own noVNC client talks RFB through the
 * desktop proxy; the VM never supplies page code. A VPS opens its tunnel first; a Local VM's viewer runs with it. */
export async function connectDesktop(screen: HTMLElement, target: string, options: {
  threadId?: string | null;
  botId?: string | null;
  controlLeaseId?: string | null;
  renewLease?: boolean;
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
  const client = new RFB(screen, websocket.href, {
    credentials: { password: config.password ?? "", username: "", target: "" },
  });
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
    if (ended || cancelled.aborted) return;
    ended = true;
    events.disconnected();
  }
  cancelled.addEventListener("abort", () => { clearTimeout(deadline); clearInterval(renewal); }, { once: true });
  client.addEventListener("connect", () => {
    clearTimeout(deadline);
    if (!cancelled.aborted && !ended) events.connected();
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
