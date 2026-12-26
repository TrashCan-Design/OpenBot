import { useCallback, useEffect, useRef, useState } from "react";
import { LocalizedPanelError } from "@/lib/computer-messages";
import { productName } from "@/lib/brand";
import { desktopRequest } from "@/lib/desktop-request";
import { openNativeDesktopViewer } from "@/lib/remote-desktop";

export interface TakeoverSnapshot {
  held: boolean;
  /** This view's lease holds the computer; absent from a plain take or release. */
  owned?: boolean;
  queuePosition?: number | null;
}

/** Another device's hand-back and this view's next take can arrive out of order; only a release that lasts ends a session. */
const RELEASE_SETTLE_MS = 1_500;
/** Past a sleeping Boat's wake (90 s) and its desktop link (bounded per request on the server). */
const JOIN_TIMEOUT_MS = 200_000;

/** `crypto.randomUUID` exists only in secure contexts, and a phone may reach the app over plain LAN http. */
const newLeaseId = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), (byte) => byte.toString(16).padStart(2, "0")).join("");
const leaseClosePath = (path: string | null, id: string) => path ? `${path}${path.includes("?") ? "&" : "?"}${new URLSearchParams({ controlLeaseId: id })}` : null;

type Request = (action: "take" | "release", controlLeaseId?: string, signal?: AbortSignal) => Promise<TakeoverSnapshot>;
type LeaseRequest = (action: "take" | "release" | "renew", controlLeaseId?: string, signal?: AbortSignal) => Promise<TakeoverSnapshot>;

function releaseWhenClosed(tab: Window, release: () => void): void {
  const watch = window.setInterval(() => {
    if (!tab.closed) return;
    window.clearInterval(watch);
    release();
  }, 1_000);
}

/** A provider-hosted desktop (a Boat) ships its own viewer, so it opens in the app's viewer window or its own tab. A
 * stuck join gives the computer back instead of leaving the bot waiting. */
export async function openProviderDesktop({ botId, threadId, nativeRequest, title, held, request, join, current }: {
  botId: string;
  threadId?: string;
  nativeRequest?: (path: string, init: RequestInit) => Promise<unknown>;
  title: string;
  held: boolean;
  request: Request;
  join: (signal: AbortSignal, controlLeaseId?: string) => Promise<{ joinUrl?: unknown }>;
  /** Still the conversation and computer the person asked for. */
  current: () => boolean;
}): Promise<void> {
  if (window.ogb?.desktopViewer) {
    if (!threadId || !nativeRequest) throw new LocalizedPanelError("computer.err.openDesktop");
    await openNativeDesktopViewer({ botId, threadId, title, request: nativeRequest, viewer: window.ogb.desktopViewer, current, takeControl: !held }); return;
  }
  let lease: string | null = null;
  // Plain web opens its blank tab synchronously, inside the user gesture; the packaged app uses the Electron viewer window.
  let fallbackTab: Window | null = null;
  if (!window.ogb?.desktopViewer && !window.ogb?.openExternal) {
    fallbackTab = window.open("", "_blank");
    if (fallbackTab) fallbackTab.opener = null;
  }
  const changed = () => new DOMException("The selected conversation changed", "AbortError");
  try {
    if (!held) {
      lease = newLeaseId();
      if (!(await request("take", lease)).held) throw new Error(`${productName()} could not confirm computer control`);
    }
    if (!current()) throw changed();
    const { joinUrl } = await join(AbortSignal.timeout(JOIN_TIMEOUT_MS), lease ?? undefined);
    const viewerUrl = typeof joinUrl === "string" && joinUrl ? joinUrl : null;
    if (!current()) throw changed();
    if (!viewerUrl) throw new LocalizedPanelError("computer.err.noDesktopLink");
    if (fallbackTab) {
      fallbackTab.location.replace(viewerUrl);
      const taken = lease;
      if (taken) releaseWhenClosed(fallbackTab, () => void request("release", taken).catch(() => {}));
    } else if (window.ogb?.openExternal) {
      if (!(await window.ogb.openExternal(viewerUrl))) throw new LocalizedPanelError("computer.err.openDesktopLink");
    } else if (!window.open(viewerUrl, "_blank", "noopener")) {
      throw new LocalizedPanelError("computer.err.popupBlocked");
    }
  } catch (error) {
    fallbackTab?.close();
    if (lease) await request("release", lease).catch(() => {});
    throw error;
  }
}

function post(path: string, body: unknown): void {
  void fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true })
    .catch(() => {});
}

/**
 * Taking control where the person watches: the panel's own picture becomes the live, drivable desktop at once, and the
 * bot's computer calls wait. Leaving it in any way (Hand back, closing the panel or the page, another conversation)
 * gives the computer back, but only a hold this view took: another device's stays.
 */
export function useComputerTakeover({ botId, threadId, session, held, request, viewerClose, shared = false, check }: {
  botId: string;
  threadId?: string;
  /** The bot, conversation and computer being watched; a new one ends a session started on the old. */
  session: string;
  held: boolean;
  request: LeaseRequest;
  /** A VPS keeps its viewer tunnel until told; the Local VM's viewer runs with the VM. */
  viewerClose: string | null;
  shared?: boolean;
  check?: (lease: string, signal?: AbortSignal) => Promise<TakeoverSnapshot>;
}) {
  const [here, setHere] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [ready, setReady] = useState(false);
  const [leaseId, setLeaseId] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [queuePosition, setQueuePosition] = useState<number | null>(null);
  const revision = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [handingBack, setHandingBack] = useState(false);
  const lease = useRef<{ id: string; viewerClose: string | null } | null>(null);
  const closeRef = useRef(viewerClose);
  closeRef.current = shared ? null : viewerClose;
  const controlPath = `/api/bots/${botId}/computer/control${threadId ? `?${new URLSearchParams({ threadId })}` : ""}`;

  const end = useCallback(() => {
    setHere(false);
    setUncertain(false);
    setReady(false);
    setLeaseId(null);
    setExpanded(false);
    setWaiting(false);
    setQueuePosition(null);
  }, []);

  const leave = useCallback(() => {
    revision.current++; pending.current?.abort(); pending.current = null;
    const mine = lease.current;
    lease.current = null;
    end();
    if (!mine) return;
    post(controlPath, { action: "release", controlLeaseId: mine.id });
    if (mine.viewerClose) post(mine.viewerClose, {});
  }, [controlPath, end]);

  const take = useCallback(async (expand = false) => {
    if (lease.current) leave();
    const id = newLeaseId(), generation = revision.current;
    const controller = new AbortController();
    pending.current = controller;
    lease.current = { id, viewerClose: leaseClosePath(closeRef.current, id) };
    setWaiting(true);
    try {
      const snap = await request("take", id, ...(shared ? [controller.signal] : []));
      if (controller.signal.aborted || generation !== revision.current) {
        post(controlPath, { action: "release", controlLeaseId: id }); return;
      }
      if (!snap.held || !snap.owned) throw new Error(`${productName()} could not confirm computer control`);
      lease.current = { id, viewerClose: leaseClosePath(closeRef.current, id) }; setLeaseId(id);
      setHere(true); setExpanded(expand);
    } catch (error) {
      post(controlPath, { action: "release", controlLeaseId: id });
      if (generation === revision.current) { lease.current = null; throw error; }
    } finally {
      if (generation === revision.current) { pending.current = null; setWaiting(false); }
    }
  }, [request, shared, controlPath, leave]);

  const handBack = useCallback(async () => {
    revision.current++; pending.current?.abort(); pending.current = null;
    const id = lease.current?.id;
    const close = lease.current?.viewerClose;
    lease.current = null;
    end();
    setHandingBack(true);
    try {
      if (id) await request("release", id);
    } finally {
      setHandingBack(false);
      if (close) post(close, {});
    }
  }, [end, request, shared]);

  const requestRef = useRef(request); requestRef.current = request;
  const checkRef = useRef(check); checkRef.current = check;
  useEffect(() => {
    if (shared || !here || !leaseId) return;
    let stopped = false, renewing = false;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      const mine = lease.current;
      if (renewing || !mine || mine.id !== leaseId) return;
      renewing = true;
      void desktopRequest(signal => request("renew", mine.id, signal), controller.signal, 5_000).then(snap => { if (!stopped && lease.current === mine && !snap.owned) leave(); }, () => { if (!stopped && lease.current === mine) leave(); }).finally(() => { renewing = false; });
    }, 20_000);
    return () => { stopped = true; controller.abort(); window.clearInterval(timer); };
  }, [shared, here, leaseId, request, leave]);

  useEffect(() => {
    if (!shared || (!here && !waiting)) return;
    let stopped = false, busy = false, renewed = Date.now(), failures = 0;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      const mine = lease.current;
      const check = checkRef.current;
      if (!mine || busy || !check) return;
      busy = true;
      const renew = here && Date.now() - renewed >= 20_000;
      void desktopRequest(signal => renew ? requestRef.current("renew", mine.id, signal) : check(mine.id, signal), controller.signal, 5_000).then(snap => {
        if (stopped || lease.current?.id !== mine.id) return;
        if (renew) renewed = Date.now();
        failures = 0;
        setUncertain(false);
        setQueuePosition(snap.queuePosition ?? null);
        if (here && !snap.owned) leave();
      }).catch(() => {
        if (stopped || !here || lease.current !== mine) return;
        if (++failures >= 2) leave();
        else setUncertain(true);
      }).finally(() => { busy = false; });
    }, 5_000);
    return () => { stopped = true; controller.abort(); window.clearInterval(timer); };
  }, [shared, here, waiting, leave, leaseId]);

  useEffect(() => leave, [session, leave]);
  useEffect(() => {
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, [leave]);
  useEffect(() => {
    if (shared || !here || held) return;
    const timer = setTimeout(() => {
      lease.current = null;
      end();
    }, RELEASE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [shared, here, held, end]);

  return { here, ready, setReady, uncertain, leaseId, waiting, queuePosition, expanded, setExpanded, handingBack, take, handBack, leave };
}
