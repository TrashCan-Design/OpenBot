// Only the RFB WebSocket crosses the container boundary: container-controlled JavaScript on the app's origin would reach the person's workspace.
import { createHash } from "node:crypto";
import { request, type IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { isSameOrigin, type RequestAuth } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./table.ts";
import { createUpgrades, type Upgrades } from "./upgrades.ts";

const ROUTE = /^\/api\/desktop-viewer\/(local\/(?:shared|bot-[a-f0-9]{64}|pool-\d+)|vps\/[\w-]+)(\/websockify)?$/;
const HANDSHAKE_MS = 10_000;
const RECHECK_MS = 5_000;
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const BOT_ID = /^[\w-]+$/;
const CONTROL_LEASE = /^[A-Za-z0-9_-]{16,120}$/;

/** Providers resolve a managed loopback endpoint, never a browser-supplied URL. */
export interface DesktopConnection {
  port: number;
  password: string | null;
  live?: () => boolean;
  touch?: () => void;
  shared?: boolean;
  /** Acquired only by WebSockets; release must not close other viewers. */
  retain?: () => () => void;
  close?: () => void | Promise<void>;
}
export interface DesktopTarget {
  key: string;
  resolve: () => Promise<DesktopConnection>;
}

export function desktopViewerUrl(target: string, threadId?: string, control?: { botId: string; controlLeaseId: string }): string {
  const params = new URLSearchParams({ target, ...(threadId ? { threadId } : {}), ...control });
  return `/desktop-viewer#${params}`;
}

interface Viewer { live?: () => boolean; socket: Socket; closed?: Promise<void>; close: () => void; owner?: string; botId?: string; targetId?: string; controlLeaseId?: string; threadId?: string }

export function createDesktopViewer(deps: {
  target: (id: string, threadId?: string) => DesktopTarget | undefined;
  live: (auth: RequestAuth) => boolean;
  authorize?: (id: string, auth: RequestAuth, threadId?: string) => boolean;
  requiresLease?: (id: string) => boolean;
  /** Binds a viewer to a control lease: answers only while `controlLeaseId` holds `botId`'s computer and the target is
   * that computer. Remote clients cannot reserve a shared or pooled desktop with a bot hold. */
  lease?: (id: string, botId: string, controlLeaseId: string, threadId?: string) => ((() => boolean) & { threadId?: string }) | undefined;
  /** The server's shared upgrade gate; a viewer made without one keeps its own. */
  upgrades?: Upgrades;
}) {
  const upgrades = deps.upgrades ?? createUpgrades();
  const ownGate = deps.upgrades === undefined;
  upgrades.route((path) => Boolean(ROUTE.exec(path)?.[2]));
  const viewers = new Map<IncomingMessage, Viewer>();
  let stopped = false;

  const route: RouteHandler = async ({ req, res, url, path, method, auth, json }) => {
    const match = ROUTE.exec(path);
    if (!match) return PASS;
    res.setHeader("cache-control", "private, no-store");
    if (method !== "GET") return json(res, 405, { error: "method not allowed" });
    // Also enforced at this boundary: admin and same-origin only.
    if (!auth.scopes.includes("admin") || !isSameOrigin(req)) return json(res, 403, { error: "forbidden" });
    // A lease-bound viewer: both names or neither, holding before anything is inspected, rechecked on every liveness pass.
    const botId = url.searchParams.get("botId");
    const controlLeaseId = url.searchParams.get("controlLeaseId");
    const threadId = url.searchParams.get("threadId") ?? undefined;
    if ((botId === null) !== (controlLeaseId === null)) {
      return json(res, 400, { error: "botId and controlLeaseId go together" });
    }
    if (botId !== null && (!BOT_ID.test(botId) || !CONTROL_LEASE.test(controlLeaseId!) || !deps.lease
      || (threadId !== undefined && !BOT_ID.test(threadId)))) {
      return json(res, 400, { error: "botId, threadId or controlLeaseId is not valid" });
    }
    if (botId === null && threadId !== undefined) return json(res, 400, { error: "threadId needs botId and controlLeaseId" });
    const isCompanion = req.headers["x-openbot-companion"] === "1" || req.headers["x-openmausbot-companion"] === "1" || auth.kind !== "loopback";
    // A saved or constructed socket URL must not bypass the join refusal: a bot's lease does not exclude other users of a shared desktop.
    if (isCompanion && botId !== null && (match[1] === "local/shared" || match[1].startsWith("local/pool-"))) {
      return json(res, 409, { error: `Phone control is not available in ${match[1] === "local/shared" ? "shared" : "pool"} mode. Select per-bot mode in Settings → Computers.` });
    }
    const bound = botId === null ? undefined : deps.lease!(match[1], botId, controlLeaseId!, threadId);
    if (botId !== null && !bound) return json(res, 409, { error: "Take control of this computer first" });
    const selectedThread = bound?.threadId ?? threadId;
    const authorized = () => deps.authorize?.(match[1], auth, selectedThread) ?? true;
    if (!authorized()) return json(res, 403, { error: "forbidden" });
    if (botId === null && deps.requiresLease?.(match[1])) return json(res, 409, { error: "Take control of this shared desktop before opening its viewer." });
    const holds = () => bound?.() ?? true;
    const target = deps.target(match[1], selectedThread);
    if (!target) return json(res, 404, { error: "Desktop not found" });
    const pending = upgrades.pending(req);
    if (pending && stopped) { pending.socket.destroy(); return; }
    let upgrade: Viewer | undefined;
    if (pending) {
      const viewer: Viewer = { socket: pending.socket, close: () => pending.socket.destroy(), targetId: match[1] };
      viewer.owner = auth.kind === "session" ? auth.session.id : "loopback";
      if (botId !== null) { viewer.botId = botId; viewer.controlLeaseId = controlLeaseId!; viewer.threadId = bound?.threadId ?? threadId; }
      viewers.set(req, viewer);
      viewer.closed = new Promise(resolve => pending.socket.once("close", resolve));
      pending.socket.once("close", () => { void Promise.resolve().then(() => viewer.closed).then(() => viewers.delete(req), () => {}); });
      upgrade = viewer;
    }
    let connection: DesktopConnection;
    try { connection = await target.resolve(); }
    catch (error) {
      const status = error && typeof error === "object" && "status" in error ? error.status : 502;
      return json(res, typeof status === "number" && status >= 400 && status < 600 ? status : 502,
        { error: "The desktop is not available. Open it again from OpenBot." });
    }
    let cleanup: Promise<void> | undefined;
    const dispose = () => {
      if (!cleanup) {
        cleanup = Promise.resolve().then(() => connection.close?.());
        if (upgrade) { upgrade.closed = Promise.all([upgrade.closed, cleanup]).then(() => {}); void upgrade.closed.catch(() => {}); }
      }
      return cleanup;
    };
    // Inspection may outlive a closed tab or the handshake deadline.
    if (res.destroyed || upgrade?.socket.destroyed) { await dispose(); return; }
    const live = () => deps.live(auth) && authorized() &&
      deps.target(match[1], selectedThread)?.key === target.key && (connection.live?.() ?? true);
    if (!live()) { await dispose(); return json(res, 401, { error: "Viewer access expired" }); }
    if (!holds()) { await dispose(); return json(res, 409, { error: "Take control of this computer first" }); }
    if (upgrade) upgrade.live = () => live() && holds();
    if (!Number.isInteger(connection.port) || connection.port < 1 || connection.port > 65535) {
      await dispose();
      return json(res, 409, { error: "The desktop viewer is not available." });
    }
    if (!match[2]) {
      const password = connection.password;
      await dispose();
      if (!deps.live(auth) || !authorized() || deps.target(match[1], selectedThread)?.key !== target.key || !holds()) return json(res, 409, { error: "Viewer access expired" });
      return json(res, 200, { password, ...(connection.shared ? { shared: true } : {}) });
    }
    if (!upgrade || !pending) { await dispose(); return json(res, 426, { error: "WebSocket upgrade required" }); }
    const key = req.headers["sec-websocket-key"];
    if (req.headers.upgrade?.toLowerCase() !== "websocket" || req.headers["sec-websocket-version"] !== "13"
      || typeof key !== "string" || !/^[A-Za-z0-9+/]{22}==$/.test(key)) {
      await dispose();
      return json(res, 400, { error: "Invalid WebSocket handshake" });
    }
    // Fixed host and path, port from an inspected managed container. Never forward cookies, bearer tokens, query parameters or forwarded headers.
    let release: (() => void) | undefined;
    try { release = connection.retain?.(); }
    catch { await dispose(); return json(res, 409, { error: "Could not start desktop input." }); }
    const upstream = request({
      hostname: "127.0.0.1", port: connection.port, path: "/websockify",
      headers: { Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Key": key, "Sec-WebSocket-Version": "13" },
    });
    const { socket } = upgrade;
    let peer: Duplex | undefined;
    let recheck: ReturnType<typeof setInterval> | undefined;
    let closed = false;
    const timeout = setTimeout(() => fail(), HANDSHAKE_MS);
    timeout.unref();
    upgrade.close = () => {
      if (closed) return;
      closed = true;
      release?.();
      void dispose();
      clearTimeout(timeout);
      clearInterval(recheck);
      upstream.destroy();
      peer?.destroy();
      socket.destroy();
    };
    const fail = () => {
      if (closed) return;
      if (peer || socket.destroyed) { upgrade.close(); return; }
      if (!res.headersSent && !socket.destroyed) json(res, 502, { error: "Could not connect to the desktop viewer" });
      upstream.destroy();
    };
    socket.once("close", upgrade.close);
    upstream.once("error", fail);
    upstream.once("response", (answer) => { answer.resume(); fail(); });
    upstream.once("upgrade", (answer, remote, remoteHead) => {
      const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
      if (!live() || !holds() || socket.destroyed || answer.headers["sec-websocket-accept"] !== accept
        || answer.headers.upgrade?.toLowerCase() !== "websocket") {
        remote.destroy(); fail(); return;
      }
      clearTimeout(timeout);
      peer = remote;
      upgrade.closed = Promise.all([upgrade.closed, new Promise<void>(resolve => remote.once("close", resolve))]).then(() => {});
      remote.once("error", upgrade.close);
      remote.once("close", upgrade.close);
      pending.release();
      res.detachSocket(socket);
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      if (remoteHead.length) socket.write(remoteHead);
      if (pending.head.length) remote.write(pending.head);
      pending.head = Buffer.alloc(0);
      socket.pipe(remote).pipe(socket);
      socket.setKeepAlive(true, 15_000);
      connection.touch?.();
      recheck = setInterval(() => {
        if (!live() || !holds()) upgrade.close();
        else connection.touch?.();
      }, RECHECK_MS);
      recheck.unref();
    });
    upstream.end();
  };

  return {
    route,
    attach: upgrades.attach,
    hasActiveViewer: (botId: string, targetId?: string): boolean => [...viewers.values()].some(viewer =>
      !viewer.socket.destroyed && viewer.live?.() === true && (viewer.botId === botId || (targetId !== undefined && viewer.targetId === targetId))),
    hasViewerForOwner: (owner: string, botId: string, unleasedOnly = false): boolean => [...viewers.values()].some(viewer =>
      viewer.owner === owner && viewer.botId === botId && (!unleasedOnly || viewer.controlLeaseId === undefined) && !viewer.socket.destroyed && viewer.live?.() === true),
    hasViewerForLease: (owner: string, botId: string, controlLeaseId: string, threadId?: string): boolean => [...viewers.values()].some(viewer =>
      viewer.owner === owner && viewer.botId === botId && viewer.controlLeaseId === controlLeaseId && (threadId === undefined || viewer.threadId === threadId) && !viewer.socket.destroyed && viewer.live?.() === true),
    closeForLease: (owner: string, botId: string, controlLeaseId: string, threadId?: string): number => {
      let closed = 0;
      for (const viewer of viewers.values()) if (viewer.owner === owner && viewer.botId === botId && viewer.controlLeaseId === controlLeaseId && (threadId === undefined || viewer.threadId === threadId) && !viewer.socket.destroyed) { viewer.close(); closed++; }
      return closed;
    },
    closeForOwner: (owner: string, botId?: string, unleasedOnly = false) => {
      let closed = 0;
      for (const viewer of viewers.values()) {
        if (viewer.owner !== owner || (botId !== undefined && viewer.botId !== botId) || unleasedOnly && viewer.controlLeaseId !== undefined) continue;
        // A closed viewer stays listed until its socket's close event, which arrives later on Windows.
        if (viewer.socket.destroyed) continue;
        viewer.close();
        closed++;
      }
      return closed;
    },
    drainForTarget: async (id: string): Promise<void> => {
      const pending = [...viewers.values()].filter(viewer => viewer.targetId === id);
      await Promise.all(pending.map(async viewer => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          viewer.close();
          await Promise.race([viewer.closed, new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("Viewer disconnect was not confirmed")), 5_000);
          })]);
        } finally { clearTimeout(timer); }
      }));
    },
    closeForTarget: (id: string) => {
      for (const viewer of viewers.values()) if (viewer.targetId === id) viewer.close();
    },
    closeAll: () => {
      stopped = true;
      if (ownGate) upgrades.close();
      for (const viewer of viewers.values()) viewer.close();
    },
  };
}
