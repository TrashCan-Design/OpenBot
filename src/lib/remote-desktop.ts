import type { InstanceInfo } from "@/state/store";
import { canWorkOnCloud, type CloudEngine } from "../../shared/cloud-computer";
import { isCloudComputerBusyMessage } from "../../shared/computer-contention";

export function isRemoteScreenshotContention(error: { status: number; message: string }): boolean {
  return error.status === 409 && [
    "this bot's cloud computer is being changed — wait for it to finish",
    "the VPS is being prepared — try again shortly",
    "VPS connection settings are being updated — wait for them to finish",
    "Boat account settings are being updated — wait for them to finish",
  ].includes(error.message);
}

export function isActiveTurnRefusal(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { status, message } = error as { status?: unknown; message?: unknown };
  if (status !== undefined && status !== 409) return false;
  return typeof message === "string" && isCloudComputerBusyMessage(message);
}

export function remoteScreenshotSource(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const frame = raw as { png?: unknown; format?: unknown; image?: unknown };
  if (typeof frame.image === "string" && /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(frame.image)) {
    return frame.image;
  }
  if (typeof frame.png !== "string" || !frame.png || !/^[A-Za-z0-9+/=]+$/.test(frame.png)) return null;
  if (frame.format !== "png" && frame.format !== "jpeg") return null;
  return `data:${frame.format === "jpeg" ? "image/jpeg" : "image/png"};base64,${frame.png}`;
}

export function cloudEngineOf(instance: InstanceInfo | undefined): CloudEngine {
  return { computerMcp: instance?.capabilities?.computerMcp };
}

export function boatCapableEngine(instances: readonly InstanceInfo[], selectedId?: string): InstanceInfo | undefined {
  const selected = selectedId ? instances.find(instance => instance.instanceId === selectedId) : undefined;
  return selected && canWorkOnCloud(cloudEngineOf(selected)) ? selected : undefined;
}

export interface NativeDesktopViewerClosed {
  botId: string;
  threadId: string;
  controlLeaseId?: string;
  snapshot?: Record<string, unknown>;
}
export interface NativeDesktopViewerHandle {
  readonly contextId: string;
  readonly generation: number;
  close(): Promise<NativeDesktopViewerClosed | undefined>;
}
interface NativeDesktopViewerOptions {
  botId: string;
  threadId: string;
  title: string;
  surface?: "cloud" | "vm";
  request(path: string, init: RequestInit): Promise<unknown>;
  viewer: { open(url: string, title: string, contextId: string): Promise<boolean>; close(contextId: string): Promise<boolean> };
  current(): boolean;
  origin?: string;
  signal?: AbortSignal;
  takeControl?: boolean;
}
interface NativeDesktopCapture {
  options: NativeDesktopViewerOptions;
  contextId: string;
  generation: number;
  handle: NativeDesktopViewerHandle;
  lease?: string;
  viewerId?: string;
  abort: AbortController;
  timer?: ReturnType<typeof setInterval>;
  renewing: boolean;
  closed: boolean;
  nativeAttempted: boolean;
  cleanup?: Promise<NativeDesktopViewerClosed>;
  disposeAbort?: () => void;
  finished?: NativeDesktopViewerClosed;
}
const nativeDesktopViewers = new Map<string, NativeDesktopCapture>();
let nativeWindowPending = false;
let nativeDesktopRevision = 0;
let removeDesktopPageListener: (() => void) | undefined;
const randomDesktopId = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), byte => byte.toString(16).padStart(2, "0")).join("");
const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const desktopChanged = () => new DOMException("The selected desktop changed", "AbortError");
const desktopPath = (capture: NativeDesktopCapture, action: string, viewerId?: string) => {
  const query = new URLSearchParams({ threadId: capture.options.threadId, ...(capture.lease ? { controlLeaseId: capture.lease } : {}), ...(viewerId ? { viewerId } : {}) });
  const area = action === "join" && capture.options.surface === "vm" ? "local-computer" : "computer";
  return `/api/bots/${capture.options.botId}/${area}/${action}?${query}`;
};
function desktopCurrent(capture: NativeDesktopCapture): void {
  if (capture.closed || capture.options.signal?.aborted || !capture.options.current()) throw desktopChanged();
}
async function desktopBounded<T>(work: (signal: AbortSignal) => Promise<T>, milliseconds: number, parent?: AbortSignal): Promise<T> {
  const controller = new AbortController(), signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(new Error("The desktop request timed out")), milliseconds);
  let dispose = () => {};
  try {
    return await new Promise<T>((resolve, reject) => {
      const abort = () => reject(signal.reason ?? desktopChanged());
      if (signal.aborted) { abort(); return; }
      signal.addEventListener("abort", abort, { once: true }); dispose = () => signal.removeEventListener("abort", abort);
      Promise.resolve().then(() => work(signal)).then(resolve, reject);
    });
  } finally { clearTimeout(timer); dispose(); }
}
const desktopPost = (capture: NativeDesktopCapture, action: string, body: unknown, milliseconds = 10000, cleanup = false, viewerId?: string, completed?: (value: unknown) => void) => desktopBounded(signal => {
  const pending = capture.options.request(desktopPath(capture, action, viewerId), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal, ...(cleanup ? { keepalive: true } : {}) });
  if (completed) void pending.then(completed, () => {}).catch(() => {});
  return pending;
}, milliseconds, cleanup ? undefined : capture.abort.signal);
async function closeDesktopHandle(capture: NativeDesktopCapture, timeout = 120000): Promise<void> {
  if (!capture.viewerId) return;
  const result = record(await desktopPost(capture, "viewer-close", {}, timeout, true, capture.viewerId));
  if (typeof result?.closed !== "boolean") throw new Error("The desktop viewer did not confirm hand-back");
}
function closeDesktopCapture(capture: NativeDesktopCapture): Promise<NativeDesktopViewerClosed> {
  if (capture.finished) return Promise.resolve(capture.finished);
  if (capture.cleanup) return capture.cleanup;
  capture.closed = true; capture.abort.abort(desktopChanged()); clearInterval(capture.timer); capture.disposeAbort?.();
  capture.cleanup = (async () => {
    const deadline = Date.now() + 120000, remaining = () => Math.max(1, deadline - Date.now());
    const closed = await Promise.allSettled([
      closeDesktopHandle(capture, remaining()),
      capture.nativeAttempted ? desktopBounded(() => capture.options.viewer.close(capture.contextId), Math.min(15000, remaining())) : undefined,
    ]);
    const errors = closed.flatMap(result => result.status === "rejected" ? [result.reason] : []);
    let released: unknown;
    if (capture.lease) {
      try {
        released = await desktopPost(capture, "control", { action: "release", controlLeaseId: capture.lease }, remaining(), true);
        const snapshot = record(released);
        if (snapshot?.released !== true && snapshot?.owned !== false && snapshot?.held !== false) throw new Error("The desktop did not confirm its control release");
      } catch (releaseError) {
        try {
          const checked = record(await desktopPost(capture, "control", { action: "check", controlLeaseId: capture.lease, observe: true }, remaining(), true));
          if (checked?.owned !== false) throw releaseError;
          released = checked;
        } catch { errors.push(releaseError); }
      }
    }
    if (errors.length) throw new AggregateError(errors, "Desktop hand-back is incomplete; retry before opening another desktop");
    nativeDesktopViewers.delete(capture.contextId);
    if (!nativeDesktopViewers.size) { removeDesktopPageListener?.(); removeDesktopPageListener = undefined; }
    capture.finished = { botId: capture.options.botId, threadId: capture.options.threadId, controlLeaseId: capture.lease, snapshot: record(released) };
    return capture.finished;
  })();
  void capture.cleanup.finally(() => { capture.cleanup = undefined; }).catch(() => {});
  return capture.cleanup;
}
function retireLateDesktopCapture(capture: NativeDesktopCapture): void {
  const previous = capture.cleanup;
  void Promise.resolve(previous).catch(() => {}).then(() => {
    capture.finished = undefined; nativeDesktopViewers.set(capture.contextId, capture);
    return closeDesktopCapture(capture);
  }).catch(() => {});
}
export function nativeDesktopViewerForBot(contextId: string | null, botId: string, threadId?: string): boolean {
  const capture = contextId ? nativeDesktopViewers.get(contextId) : undefined;
  return Boolean(capture && !capture.closed && capture.options.botId === botId && (threadId === undefined || capture.options.threadId === threadId));
}
export function activeNativeDesktopViewer(botId: string, threadId?: string): { contextId: string; generation: number; handle: NativeDesktopViewerHandle } | undefined {
  let best: NativeDesktopCapture | undefined;
  for (const capture of nativeDesktopViewers.values()) {
    if (capture.finished || capture.options.botId !== botId || (threadId !== undefined && capture.options.threadId !== threadId)) continue;
    if (!best || capture.generation > best.generation) best = capture;
  }
  return best ? { contextId: best.contextId, generation: best.generation, handle: best.handle } : undefined;
}
export async function closeNativeDesktopViewerForBot(botId: string, threadId?: string, generation?: number): Promise<NativeDesktopViewerClosed | undefined> {
  const active = activeNativeDesktopViewer(botId, threadId);
  if (!active || (generation !== undefined && active.generation !== generation)) return undefined;
  return active.handle.close();
}
export async function nativeDesktopViewerStateClosed(contextId: string): Promise<NativeDesktopViewerClosed | undefined> {
  const capture = nativeDesktopViewers.get(contextId);
  return capture ? closeDesktopCapture(capture) : undefined;
}
export async function closeAllNativeDesktopViewers(): Promise<void> {
  await Promise.all([...nativeDesktopViewers.values()].map(closeDesktopCapture));
}
function joinedDesktop(capture: NativeDesktopCapture, joined: unknown, origin: string): string {
  const value = record(joined), raw = value?.joinUrl;
  if (typeof raw !== "string" || !raw || raw.startsWith("/") && !raw.startsWith("/vps-viewer/")) throw new Error("The host did not return a live desktop link");
  const url = new URL(raw, origin);
  if (url.username || url.password || url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw new Error("The host returned an unsafe desktop link");
  const privateId = url.origin === new URL(origin).origin ? /^\/vps-viewer\/([A-Za-z0-9_-]{24,128})\//.exec(url.pathname)?.[1] : undefined;
  if (url.origin === new URL(origin).origin && url.pathname.startsWith("/vps-viewer/") && !privateId) throw new Error("The desktop viewer handle is invalid");
  const supplied = record(value?.viewer);
  if (supplied && (!privateId || supplied.id !== privateId || supplied.basePath !== `/vps-viewer/${privateId}/`)) throw new Error("The desktop viewer handle changed");
  if (privateId) {
    capture.viewerId = privateId;
    if (!capture.lease) throw new Error("A private desktop viewer needs its captured control lease");
  }
  return url.toString();
}

export async function openNativeDesktopViewer(input: NativeDesktopViewerOptions): Promise<NativeDesktopViewerHandle> {
  const options = { ...input, viewer: { open: input.viewer.open.bind(input.viewer), close: input.viewer.close.bind(input.viewer) } };
  if (!/^[\w-]{1,128}$/.test(options.botId) || !options.threadId || options.threadId.length > 256 || Array.from(options.threadId).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) throw new Error("The desktop conversation is unavailable");
  if (nativeWindowPending) throw new Error("The previous desktop window is still opening");
  const revision = ++nativeDesktopRevision;
  await closeAllNativeDesktopViewers();
  if (revision !== nativeDesktopRevision) throw desktopChanged();
  const contextId = `desktop-${randomDesktopId()}`;
  const capture: NativeDesktopCapture = { options: { ...options }, contextId, generation: revision, handle: { contextId, generation: revision, close: () => closeDesktopCapture(capture) }, ...(options.takeControl === false ? {} : { lease: randomDesktopId() }), abort: new AbortController(), renewing: false, closed: false, nativeAttempted: false };
  const abort = () => { void closeDesktopCapture(capture).catch(() => {}); };
  options.signal?.addEventListener("abort", abort, { once: true });
  capture.disposeAbort = () => options.signal?.removeEventListener("abort", abort);
  nativeDesktopViewers.set(capture.contextId, capture);
  if (typeof window !== "undefined" && !removeDesktopPageListener) {
    const leave = () => { void closeAllNativeDesktopViewers().catch(() => {}); };
    window.addEventListener("pagehide", leave); removeDesktopPageListener = () => window.removeEventListener("pagehide", leave);
  }
  const renew = async () => {
    desktopCurrent(capture);
    const snapshot = record(await desktopPost(capture, "control", { action: "renew", controlLeaseId: capture.lease }, 5000));
    desktopCurrent(capture);
    if (snapshot?.owned !== true || snapshot.held !== true) throw new Error("The desktop control lease expired");
  };
  try {
    desktopCurrent(capture);
    if (capture.lease) {
      const taken = desktopPost(capture, "control", { action: "take", controlLeaseId: capture.lease }, 200000, false, undefined, () => { if (capture.closed) retireLateDesktopCapture(capture); });
      const snapshot = record(await taken); desktopCurrent(capture);
      if (snapshot?.held !== true || snapshot.owned !== true) throw new Error("Could not confirm desktop control");
      capture.timer = setInterval(() => {
        if (capture.renewing || capture.closed) return;
        capture.renewing = true;
        void renew().catch(() => closeDesktopCapture(capture)).finally(() => { capture.renewing = false; }).catch(() => {});
      }, 20000);
      await renew();
    }
    const origin = options.origin ?? window.location.origin;
    const joined = desktopPost(capture, "join", capture.lease ? { controlLeaseId: capture.lease } : {}, 200000, false, undefined, value => { if (capture.closed) { try { joinedDesktop(capture, value, origin); } catch {} retireLateDesktopCapture(capture); } });
    const url = joinedDesktop(capture, await joined, origin); desktopCurrent(capture);
    nativeWindowPending = true; capture.nativeAttempted = true;
    const opening = Promise.resolve().then(() => { desktopCurrent(capture); return options.viewer.open(url, options.title, capture.contextId); });
    void opening.then(opened => { nativeWindowPending = false; if (opened && capture.closed) retireLateDesktopCapture(capture); }, () => { nativeWindowPending = false; });
    if (!await desktopBounded(() => opening, 15000, capture.abort.signal)) throw new Error("Could not open the live desktop");
    desktopCurrent(capture);
    return capture.handle;
  } catch (error) { await closeDesktopCapture(capture); throw error; }
}
