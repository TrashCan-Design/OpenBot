import { randomBytes } from "node:crypto";
import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { Transform, type Duplex } from "node:stream";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface ViewerDevice {
  id?: string;
  cloudDesktopAccess: boolean;
}

interface ViewerSession {
  id: string;
  botId: string;
  deviceId: string;
  origin: string;
  expiresAt: number;
  sockets: Set<{ destroy(): void }>;
  /** A Local VM viewer lives only as long as its control lease holds. */
  watch?: ReturnType<typeof setInterval>;
  /** Whether that lease still holds; any failure answers false. */
  leaseHolds?: () => Promise<boolean>;
  privateTarget?: URL;
  current?: () => boolean;
  controlLeaseId?: string;
  threadId?: string | null;
  connections?: number;
  idle?: ReturnType<typeof setTimeout>;
}

interface ClosedViewer {
  deviceId: string; botId: string; controlLeaseId: string; threadId?: string | null;
  expiresAt: number; settled: boolean; failed: boolean; cleanup?: Promise<void>;
}

/** Whether `controlLeaseId` still holds `botId`'s computer, asked on behalf of
 * the paired device. Any failure must answer false. */
export type ControlCheck = (deviceId: string, botId: string, controlLeaseId: string, threadId?: string | null) => Promise<boolean>;

const VIEWER_PATH = /^\/vps-viewer\/([A-Za-z0-9_-]{32})(\/.*)?$/;
/** Both joins hand back a loopback noVNC address: a VPS through its SSH
 * tunnel, and the Local VM's own published port. */
const BOT_JOIN_PATH = /^\/api\/bots\/([\w-]+)\/(computer|local-computer)\/join$/;
const CONTROL_LEASE = /^[A-Za-z0-9_-]{16,120}$/;
const CONTROL_CHECK_MS = 3_000;
const SESSION_TTL_MS = 8 * 60 * 60_000;
const MAX_SESSIONS = 64;
const LEASE_PREFACE_BYTES = 64 * 1024;
const MAX_WS_MESSAGE = 4 * 1024 * 1024;

export function viewerWebSocketGuard(masked: boolean): Transform {
  let header = Buffer.alloc(0), headerSize = 2, remaining = 0, fragmented = false, messageSize = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      try {
        let offset = 0;
        while (offset < chunk.length) {
          if (remaining) { const size = Math.min(remaining, chunk.length - offset); this.push(chunk.subarray(offset, offset + size)); offset += size; remaining -= size; continue; }
          const size = Math.min(headerSize - header.length, chunk.length - offset);
          header = Buffer.concat([header, chunk.subarray(offset, offset + size)]); offset += size;
          if (header.length < headerSize) continue;
          const fin = Boolean(header[0]! & 128), opcode = header[0]! & 15, lengthCode = header[1]! & 127;
          if (header[0]! & 112 || Boolean(header[1]! & 128) !== masked || ![0, 1, 2, 8, 9, 10].includes(opcode) || opcode >= 8 && (!fin || lengthCode > 125)) throw new Error("Invalid viewer WebSocket frame.");
          headerSize = 2 + (lengthCode === 126 ? 2 : lengthCode === 127 ? 8 : 0) + (masked ? 4 : 0);
          if (header.length < headerSize) continue;
          const bytes = lengthCode === 127 ? header.readBigUInt64BE(2) : BigInt(lengthCode === 126 ? header.readUInt16BE(2) : lengthCode);
          if (bytes > BigInt(MAX_WS_MESSAGE) || lengthCode === 126 && bytes < 126n || lengthCode === 127 && bytes < 65536n || opcode === 8 && bytes === 1n) throw new Error("Oversized or invalid viewer WebSocket frame.");
          remaining = Number(bytes);
          if (opcode < 8) {
            if (opcode === 0 ? !fragmented : fragmented) throw new Error("Invalid viewer WebSocket continuation.");
            messageSize = opcode === 0 ? messageSize + remaining : remaining;
            if (messageSize > MAX_WS_MESSAGE) throw new Error("Viewer WebSocket message exceeded 4 MiB.");
            fragmented = !fin; if (fin) messageSize = 0;
          }
          this.push(header); header = Buffer.alloc(0); headerSize = 2;
        }
        done();
      } catch (error) { done(error as Error); }
    },
    flush(done) { done(header.length || remaining || fragmented ? new Error("Incomplete viewer WebSocket message.") : undefined); },
  });
}

function trustedViewerAsset(path: string): boolean {
  return path === "/LICENSE.txt" || /^\/(?:core|vendor)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.js$/.test(path) && !path.split("/").some(part => part === "." || part === "..");
}

const PRIVATE_VIEWER_HTML = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Desktop</title><style>body{margin:0;background:#171717;color:white;font:16px system-ui}header{display:flex;gap:8px;padding:8px}button,textarea{font:inherit}#screen{height:calc(100dvh - 100px)}textarea{width:200px}</style></head><body><header><span id="status" role="status">Connecting…</span><button id="retry">Reconnect</button><textarea id="text" rows="1" aria-label="Text to type"></textarea><button id="send">Type text</button></header><div id="screen"></div><script type="module">
import RFB from './core/rfb.js';
const status=document.querySelector('#status'),send=document.querySelector('#send');send.disabled=true;
document.querySelector('#retry').onclick=()=>location.reload();
try{const response=await fetch('./metadata',{cache:'no-store',redirect:'error'});if(!response.ok)throw Error();const config=await response.json();const url=new URL('./websockify',location.href);url.protocol=location.protocol==='https:'?'wss:':'ws:';const rfb=new RFB(document.querySelector('#screen'),url.href,{credentials:{password:config.password??''}});rfb.scaleViewport=true;rfb.addEventListener('connect',()=>{status.textContent='Connected';send.disabled=false});rfb.addEventListener('disconnect',()=>{status.textContent='Disconnected';send.disabled=true});send.onclick=()=>{const text=document.querySelector('#text');for(const char of text.value){const code=char.codePointAt(0);rfb.sendKey(code===10?0xff0d:code===9?0xff09:code<=255?code:0x01000000|code,null)}text.value=''};addEventListener('pagehide',()=>rfb.disconnect(),{once:true})}catch{status.textContent='Desktop unavailable'}
</script></body></html>`;

function safeLoopbackViewer(raw: unknown): URL | null {
  if (typeof raw !== "string") return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const port = Number(url.port);
  if (
    url.protocol !== "http:"
    || url.hostname !== "127.0.0.1"
    || url.username
    || url.password
    || url.pathname !== "/vnc.html"
    || url.search
    || !Number.isSafeInteger(port)
    || port < 1024
    || port > 65_535
  ) {
    return null;
  }
  return url;
}

/** Null for a target the WHATWG parser rejects, such as `//[`. */
export function requestTarget(rawUrl: string | undefined): URL | null {
  try {
    return new URL(rawUrl ?? "/", "http://companion.invalid");
  } catch {
    return null;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "cache-control": "private, no-store",
    "content-length": Buffer.byteLength(text),
    "content-type": "application/json",
  });
  res.end(text);
}

function socketError(socket: Duplex, status: number, message: string): void {
  if (socket.destroyed) return;
  const body = JSON.stringify({ error: message });
  socket.end(
    `HTTP/1.1 ${status} ${status === 401 ? "Unauthorized" : status === 403 ? "Forbidden" : status === 502 ? "Bad Gateway" : "Not Found"}\r\n`
      + "Connection: close\r\n"
      + "Content-Type: application/json\r\n"
      + `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}

function websocketHeaders(req: IncomingMessage): Record<string, string> | null {
  if (req.method !== "GET" || String(req.headers.upgrade ?? "").toLowerCase() !== "websocket") return null;
  const headers: Record<string, string> = { connection: "Upgrade", upgrade: "websocket" };
  for (const name of [
    "sec-websocket-key",
    "sec-websocket-version",
    "sec-websocket-protocol",
  ]) {
    const value = req.headers[name];
    if (typeof value === "string") headers[name] = value;
  }
  return headers;
}

function acceptUpgrade(socket: Duplex, response: IncomingMessage): void {
  const headers: string[] = [];
  for (const name of [
    "upgrade",
    "connection",
    "sec-websocket-accept",
    "sec-websocket-protocol",
  ]) {
    const value = response.headers[name];
    if (typeof value === "string") headers.push(`${name}: ${value}`);
  }
  socket.write(
    `HTTP/1.1 ${response.statusCode ?? 101} ${response.statusMessage ?? "Switching Protocols"}\r\n`
      + `${headers.join("\r\n")}\r\n\r\n`,
  );
}

export class CompanionViewerRelay {
  readonly #sessions = new Map<string, ViewerSession>();
  readonly #upgrades = new Set<Duplex>();
  readonly #checkControl?: ControlCheck;
  readonly #checkMs: number;
  readonly #harness?: { port: number; headers(deviceId: string): Record<string, string> };
  readonly #assetRoot?: string;
  readonly #releaseControl?: ControlCheck;
  readonly #releases = new Set<Promise<void>>();
  readonly #closedHandles = new Map<string, ClosedViewer>();

  constructor(options: { checkControl?: ControlCheck; releaseControl?: ControlCheck; checkIntervalMs?: number; harness?: { port: number; headers(deviceId: string): Record<string, string> }; assetRoot?: string } = {}) {
    this.#checkControl = options.checkControl;
    this.#checkMs = options.checkIntervalMs ?? CONTROL_CHECK_MS;
    this.#harness = options.harness;
    this.#assetRoot = options.assetRoot;
    this.#releaseControl = options.releaseControl;
  }

  #pruneExpired(): void {
    const now = Date.now();
    for (const [id, closed] of this.#closedHandles) if (closed.settled && closed.expiresAt <= now) this.#closedHandles.delete(id);
    for (const session of this.#sessions.values()) {
      if (session.expiresAt <= now) this.#remove(session);
    }
  }

  #pruneForInsert(): void {
    this.#pruneExpired();
    while (this.#sessions.size >= MAX_SESSIONS) {
      const oldest = this.#sessions.values().next().value as ViewerSession | undefined;
      if (!oldest) break;
      this.#remove(oldest);
    }
  }

  #remove(session: ViewerSession): Promise<void> | undefined {
    if (!this.#isActive(session)) return;
    if (session.watch) clearInterval(session.watch);
    clearTimeout(session.idle);
    this.#sessions.delete(session.id);
    for (const socket of session.sockets) socket.destroy();
    session.sockets.clear();
    if (session.privateTarget && session.controlLeaseId && this.#releaseControl && !this.#hasLeaseViewer(session)) {
      const closed: ClosedViewer = { deviceId: session.deviceId, botId: session.botId, controlLeaseId: session.controlLeaseId, threadId: session.threadId, expiresAt: Date.now() + 60_000, settled: false, failed: false };
      this.#closedHandles.set(session.id, closed); return this.#releaseClosed(closed);
    }
  }

  #hasLeaseViewer(scope: { deviceId: string; botId: string; controlLeaseId?: string | null }): boolean {
    return [...this.#sessions.values()].some(other => other.privateTarget && other.deviceId === scope.deviceId && other.botId === scope.botId && other.controlLeaseId === scope.controlLeaseId);
  }

  #releaseClosed(closed: ClosedViewer): Promise<void> {
    if (this.#hasLeaseViewer(closed)) {
      closed.settled = true; closed.failed = false; closed.expiresAt = Date.now() + 60_000;
      closed.cleanup = Promise.resolve(); return closed.cleanup;
    }
    closed.settled = false; closed.failed = false;
    const release = Promise.resolve().then(() => this.#releaseControl!(closed.deviceId, closed.botId, closed.controlLeaseId, closed.threadId)).then(released => { if (!released) throw new Error("The captured desktop lease release was not confirmed."); });
    closed.cleanup = release; this.#releases.add(release);
    const settled = (failed: boolean) => { closed.settled = true; closed.failed = failed; closed.expiresAt = Date.now() + 60_000; this.#releases.delete(release); };
    void release.then(() => settled(false), () => settled(true)); return release;
  }

  #expireIdle(session: ViewerSession, ms: number): void {
    clearTimeout(session.idle);
    session.idle = setTimeout(() => { if (!session.connections && this.#isActive(session)) this.#remove(session); }, ms); session.idle.unref();
  }

  #isActive(session: ViewerSession): boolean {
    return this.#sessions.get(session.id) === session;
  }

  close(deviceId: string, botId: string): void {
    for (const session of this.#sessions.values()) {
      if (session.deviceId === deviceId && session.botId === botId && !session.privateTarget) this.#remove(session);
    }
  }

  async closeHandle(deviceId: string, botId: string, id: string): Promise<boolean> {
    this.#pruneExpired();
    const session = this.#sessions.get(id);
    if (!session) { const closed = this.#closedHandles.get(id); if (!closed || closed.deviceId !== deviceId || closed.botId !== botId) return false; await (closed.failed || !closed.cleanup ? this.#releaseClosed(closed) : closed.cleanup); return true; }
    if (session.deviceId !== deviceId || session.botId !== botId) return false;
    await this.#remove(session); return true;
  }

  closeDevice(deviceId: string): void {
    for (const session of this.#sessions.values()) {
      if (session.deviceId === deviceId) this.#remove(session);
    }
  }

  /** `server.close()` never resolves while an upgraded socket is open, and
   * `closeAllConnections()` does not reach one. */
  async closeAll(): Promise<void> {
    for (const session of this.#sessions.values()) this.#remove(session);
    for (const socket of this.#upgrades) socket.destroy();
    this.#upgrades.clear();
    await Promise.allSettled(this.#releases);
  }

  /** Whether rewriteJoinResponse may change this path's answer, which it does to the whole parsed body. */
  rewritesJoin(path: string): boolean {
    return BOT_JOIN_PATH.test(path);
  }

  rewriteJoinResponse(path: string, value: unknown, deviceId?: string, controlLeaseId?: string | null, threadId?: string | null, current?: () => boolean): unknown {
    const join = BOT_JOIN_PATH.exec(path);
    const botId = join?.[1];
    if (!botId || !value || typeof value !== "object" || Array.isArray(value)) return value;
    const body = value as Record<string, unknown>;
    if (typeof body.socketPath === "string") return this.#privateJoin(botId, body, deviceId, controlLeaseId, threadId, current);
    const viewer = safeLoopbackViewer(body.joinUrl);
    if (!viewer) return value;
    if (!deviceId) throw new Error("the paired device has no viewer identity");
    // A Local VM viewer is bound to the control lease that asked for it, and
    // is closed the moment that lease stops holding the computer. Without a
    // lease, or nothing to check it with, it is never handed out at all.
    const localVm = join[2] === "local-computer";
    if (localVm && (!controlLeaseId || !CONTROL_LEASE.test(controlLeaseId) || !this.#checkControl)) {
      throw new Error("a Local VM viewer needs a control lease");
    }

    this.#pruneForInsert();
    this.close(deviceId, botId);
    const id = randomBytes(24).toString("base64url");
    const session: ViewerSession = {
      id,
      botId,
      deviceId,
      origin: viewer.origin,
      expiresAt: Date.now() + SESSION_TTL_MS,
      sockets: new Set(),
    };
    this.#sessions.set(id, session);
    if (localVm) {
      const check = this.#checkControl!;
      const lease = controlLeaseId!;
      const leaseHolds = () => check(deviceId, botId, lease, threadId).catch(() => false);
      session.leaseHolds = leaseHolds;
      let checking = false;
      const failWatch = () => {
        checking = false;
        if (this.#isActive(session)) this.#remove(session);
      };
      session.watch = setInterval(() => {
        if (checking || !session.sockets.size) return;
        checking = true;
        try {
          void Promise.resolve(leaseHolds()).then((owned) => {
            checking = false;
            if (!owned && this.#isActive(session)) this.#remove(session);
          }, failWatch);
        } catch {
          failWatch();
        }
      }, this.#checkMs);
      session.watch.unref?.();
    }

    const settings = new URLSearchParams(viewer.hash.slice(1));
    settings.set("path", `vps-viewer/${id}/websockify`);
    return {
      ...body,
      joinUrl: `/vps-viewer/${id}${viewer.pathname}#${settings.toString()}`,
    };
  }

  #privateJoin(botId: string, body: Record<string, unknown>, deviceId?: string, controlLeaseId?: string | null, threadId?: string | null, current?: () => boolean): unknown {
    if (!this.#harness || !deviceId || !controlLeaseId || !CONTROL_LEASE.test(controlLeaseId) || !this.#checkControl || current?.() === false) throw new Error("a private desktop viewer needs a control lease");
    this.#pruneExpired();
    if (this.#closedHandles.size >= MAX_SESSIONS * 4) throw new Error("Too many recent desktop cleanups; try again shortly.");
    const path = String(body.socketPath);
    if (!/^\/?api\/desktop-viewer\/(local\/(?:shared|bot-[a-f0-9]{64}|pool-\d+)|vps\/[\w-]+)\/websockify\?/.test(path)) throw new Error("invalid private desktop viewer");
    const target = new URL(path.startsWith("/") ? path : `/${path}`, `http://127.0.0.1:${this.#harness.port}`);
    const capturedThread = target.searchParams.get("threadId");
    if (!capturedThread || capturedThread.length > 256 || [...capturedThread].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) throw new Error("private desktop viewer thread is missing");
    if (target.origin !== `http://127.0.0.1:${this.#harness.port}` || target.hash || target.searchParams.get("botId") !== botId || target.searchParams.get("controlLeaseId") !== controlLeaseId || (threadId != null && capturedThread !== threadId) || [...target.searchParams.keys()].some(key => !["botId", "controlLeaseId", "threadId"].includes(key))) throw new Error("private desktop viewer authority changed");
    this.#pruneForInsert();
    if ([...this.#closedHandles.values()].some(closed => !closed.settled && closed.deviceId === deviceId && closed.botId === botId && closed.controlLeaseId === controlLeaseId)) throw new Error("This desktop lease is being released. Wait for handback to finish.");
    const id = randomBytes(24).toString("base64url"), basePath = `/vps-viewer/${id}/`;
    const session: ViewerSession = { id, botId, deviceId, origin: target.origin, expiresAt: Date.now() + SESSION_TTL_MS, sockets: new Set(), privateTarget: target, current, controlLeaseId, threadId: capturedThread, connections: 0 };
    session.leaseHolds = async () => (session.current?.() ?? true) && await this.#checkControl!(deviceId, botId, controlLeaseId, capturedThread).catch(() => false);
    let checking = false;
    session.watch = setInterval(() => {
      if (session.expiresAt <= Date.now()) { this.#remove(session); return; }
      if (checking || !session.sockets.size) return;
      checking = true;
      void session.leaseHolds!().then(holds => { if (!holds && this.#isActive(session)) this.#remove(session); }, () => { if (this.#isActive(session)) this.#remove(session); }).finally(() => { checking = false; });
    }, this.#checkMs); session.watch.unref();
    this.#sessions.set(id, session);
    this.#expireIdle(session, 30_000);
    return { ...body, password: undefined, socketPath: undefined, joinUrl: `${basePath}vnc.html`, viewer: { id, basePath, metadataPath: `${basePath}metadata`, socketPath: `${basePath}websockify` } };
  }

  #target(rawUrl: string | undefined, device: ViewerDevice | null): { session: ViewerSession; target: URL } | null {
    this.#pruneExpired();
    if (!device?.id || !device.cloudDesktopAccess) return null;
    const incoming = requestTarget(rawUrl);
    const match = incoming && VIEWER_PATH.exec(incoming.pathname);
    if (!match) return null;
    const session = this.#sessions.get(match[1]);
    if (!session || session.deviceId !== device.id || session.expiresAt <= Date.now() || session.current?.() === false) return null;
    const suffix = match[2] || "/";
    if (session.privateTarget) {
      if (incoming.search || !["/metadata", "/websockify", "/vnc.html"].includes(suffix) && !trustedViewerAsset(suffix)) return null;
      const target = new URL(session.privateTarget);
      if (suffix === "/metadata") target.pathname = target.pathname.replace(/\/websockify$/, "");
      else if (suffix !== "/websockify") target.pathname = suffix;
      session.expiresAt = Date.now() + SESSION_TTL_MS;
      return { session, target };
    }
    let target: URL;
    try {
      target = new URL(`${suffix}${incoming.search}`, session.origin);
    } catch {
      return null;
    }
    if (target.origin !== session.origin) return null;
    session.expiresAt = Date.now() + SESSION_TTL_MS;
    return { session, target };
  }

  isViewerPath(rawUrl: string | undefined): boolean {
    return requestTarget(rawUrl)?.pathname.startsWith("/vps-viewer/") ?? false;
  }

  handleHttp(req: IncomingMessage, res: ServerResponse, device: ViewerDevice | null): void {
    if (!device) return sendJson(res, 401, { error: "pair this device first" });
    if (!device.cloudDesktopAccess) return sendJson(res, 403, { error: "cloud desktop access is off for this device" });
    const resolved = this.#target(req.url, device);
    if (!resolved || req.method !== "GET") return sendJson(res, 404, { error: "viewer session not found" });
    if (resolved.session.privateTarget) {
      void this.#privateHttp(req, res, resolved).catch(() => { if (!res.headersSent) sendJson(res, 502, { error: "the desktop viewer did not answer" }); else res.destroy(); });
      return;
    }

    const headers: Record<string, string> = { accept: String(req.headers.accept ?? "*/*") };
    for (const name of ["range", "if-none-match", "if-modified-since"]) {
      const value = req.headers[name];
      if (typeof value === "string") headers[name] = value;
    }
    const upstream = httpRequest(resolved.target, { method: "GET", headers }, (remote) => {
      upstream.setTimeout(0);
      const responseHeaders: Record<string, string | string[]> = {
        "cache-control": "private, no-store",
      };
      for (const name of [
        "content-type",
        "content-length",
        "content-encoding",
        "content-range",
        "accept-ranges",
        "etag",
        "last-modified",
      ]) {
        const value = remote.headers[name];
        if (value !== undefined) responseHeaders[name] = value;
      }
      res.writeHead(remote.statusCode ?? 502, responseHeaders);
      remote.once("error", () => res.destroy());
      remote.pipe(res);
    });
    upstream.setTimeout(30_000, () => upstream.destroy(new Error("viewer did not answer")));
    upstream.once("error", () => {
      if (res.headersSent) res.destroy();
      else sendJson(res, 502, { error: "the VPS viewer did not answer" });
    });
    res.once("close", () => upstream.destroy());
    upstream.end();
  }

  async #privateHttp(req: IncomingMessage, res: ServerResponse, resolved: { session: ViewerSession; target: URL }): Promise<void> {
    const { session, target } = resolved;
    if (!await session.leaseHolds!() || !this.#isActive(session) || session.current?.() === false || req.aborted || res.destroyed) return sendJson(res, 404, { error: "viewer session not found" });
    if (target.pathname === "/vnc.html" || trustedViewerAsset(target.pathname)) {
      const staged = this.#assetRoot ?? fileURLToPath(new URL("./novnc/", import.meta.url));
      const root = existsSync(join(staged, "core/rfb.js")) ? staged : import.meta.url.endsWith("/companion/src/viewer-relay.ts") && !this.#assetRoot ? dirname(dirname(createRequire(import.meta.url).resolve("@novnc/novnc"))) : null;
      if (!root) throw new Error("The trusted desktop viewer assets are missing.");
      const body = target.pathname === "/vnc.html" ? PRIVATE_VIEWER_HTML : readFileSync(join(root, target.pathname));
      res.writeHead(200, { "cache-control": "private, no-store", "content-type": target.pathname === "/vnc.html" ? "text/html; charset=utf-8" : target.pathname === "/LICENSE.txt" ? "text/plain; charset=utf-8" : "text/javascript; charset=utf-8", "content-length": Buffer.byteLength(body), "content-security-policy": "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data: blob:; base-uri 'none'; frame-ancestors 'none'" });
      res.end(body); return;
    }
    if (!target.pathname.startsWith("/api/desktop-viewer/") || target.pathname.endsWith("/websockify")) return sendJson(res, 404, { error: "viewer session not found" });
    const upstream = httpRequest(target, { headers: this.#harness!.headers(session.deviceId) }, remote => {
      const chunks: Buffer[] = []; let size = 0;
      remote.on("data", (chunk: Buffer) => { size += chunk.length; if (size > 16384) upstream.destroy(); else chunks.push(chunk); });
      remote.once("end", () => { void (async () => {
        if (!await session.leaseHolds!()) { if (this.#isActive(session)) this.#remove(session); return sendJson(res, 404, { error: "viewer session not found" }); }
        if (!this.#isActive(session) || session.current?.() === false) return sendJson(res, 404, { error: "viewer session not found" });
        try { const value = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { password?: unknown }; if (remote.statusCode !== 200 || value.password !== null && typeof value.password !== "string") throw new Error(); sendJson(res, 200, { password: value.password }); }
        catch { sendJson(res, 502, { error: "the desktop viewer did not answer" }); }
      })().catch(() => res.destroy()); }); remote.once("error", () => res.destroy());
    });
    session.sockets.add(upstream); upstream.once("close", () => session.sockets.delete(upstream));
    upstream.setTimeout(10000, () => upstream.destroy()); upstream.once("error", () => { if (!res.headersSent) sendJson(res, 502, { error: "the desktop viewer did not answer" }); else res.destroy(); });
    res.once("close", () => upstream.destroy()); upstream.end();
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, device: ViewerDevice | null): void {
    // Node removes its own error listener from a socket it hands to `upgrade`.
    socket.on("error", () => socket.destroy());
    this.#upgrades.add(socket);
    socket.once("close", () => this.#upgrades.delete(socket));
    if (!device) return socketError(socket, 401, "pair this device first");
    if (!device.cloudDesktopAccess) return socketError(socket, 403, "cloud desktop access is off for this device");
    const resolved = this.#target(req.url, device);
    const headers = websocketHeaders(req);
    if (!resolved || !headers) return socketError(socket, 404, "viewer session not found");
    const { session } = resolved;
    if (session.privateTarget && !resolved.target.pathname.endsWith("/websockify")) return socketError(socket, 404, "viewer session not found");
    if (session.privateTarget) Object.assign(headers, this.#harness!.headers(session.deviceId));
    if (!session.leaseHolds) return this.#pipe(resolved, socket, head, headers);

    // The lease may have lapsed while no socket was open to check it. Reading meanwhile is what shows a hang-up.
    const early: Buffer[] = [];
    let earlyBytes = 0;
    const detach = () => {
      socket.off("data", keep).off("end", hangUp).off("close", discard).pause();
    };
    const discard = () => {
      detach();
      early.length = 0;
    };
    const hangUp = () => { discard(); socket.destroy(); };
    const keep = (chunk: Buffer) => {
      earlyBytes += chunk.length;
      if (earlyBytes > LEASE_PREFACE_BYTES) return hangUp();
      if (chunk.length) early.push(chunk);
    };
    keep(head);
    if (socket.destroyed) return;
    socket.on("data", keep).once("end", hangUp).once("close", discard);
    const fail = () => {
      discard();
      if (!socket.destroyed) socketError(socket, 502, "viewer lease check failed");
    };
    try {
      void session.leaseHolds().then((owned) => {
        detach();
        if (socket.destroyed) return;
        if (owned && this.#isActive(session) && device.cloudDesktopAccess && device.id === session.deviceId && session.current?.() !== false) {
          return this.#pipe(resolved, socket, Buffer.concat(early), headers);
        }
        early.length = 0;
        if (!owned && this.#isActive(session)) this.#remove(session);
        socketError(socket, 404, "viewer session not found");
      }).catch(fail);
    } catch {
      fail();
    }
  }

  #pipe(resolved: { session: ViewerSession; target: URL }, socket: Duplex, head: Buffer, headers: Record<string, string>): void {
    if (resolved.session.privateTarget) {
      clearTimeout(resolved.session.idle); resolved.session.connections = (resolved.session.connections ?? 0) + 1;
      socket.once("close", () => { resolved.session.connections = Math.max(0, (resolved.session.connections ?? 1) - 1); if (!resolved.session.connections && this.#isActive(resolved.session)) this.#expireIdle(resolved.session, 15_000); });
    }
    const upstream = httpRequest(resolved.target, { method: "GET", headers });
    resolved.session.sockets.add(socket);
    resolved.session.sockets.add(upstream);
    socket.once("close", () => resolved.session.sockets.delete(socket));
    upstream.once("close", () => resolved.session.sockets.delete(upstream));
    upstream.setTimeout(30_000, () => upstream.destroy(new Error("viewer upgrade timed out")));
    upstream.once("upgrade", (response, remote, remoteHead) => {
      upstream.setTimeout(0);
      remote.setTimeout(0);
      if (!this.#isActive(resolved.session) || resolved.session.current?.() === false || socket.destroyed || response.headers["sec-websocket-extensions"]) {
        remote.destroy();
        socket.destroy();
        return;
      }
      resolved.session.sockets.delete(upstream);
      acceptUpgrade(socket, response);
      resolved.session.sockets.add(remote);
      const release = () => {
        resolved.session.sockets.delete(socket);
        resolved.session.sockets.delete(remote);
      };
      // `pipe` forwards no error, so a reset on one end must end the other.
      const teardown = () => {
        input.destroy(); output.destroy();
        socket.destroy();
        remote.destroy();
      };
      const input = viewerWebSocketGuard(true), output = viewerWebSocketGuard(false);
      input.once("error", teardown); output.once("error", teardown);
      socket.on("error", teardown);
      remote.on("error", teardown);
      socket.once("close", release);
      remote.once("close", release);
      remote.once("close", teardown);
      if (head.length) input.write(head);
      if (remoteHead.length) output.write(remoteHead);
      socket.pipe(input).pipe(remote);
      remote.pipe(output).pipe(socket);
    });
    upstream.once("response", (response) => {
      response.resume();
      socketError(socket, 404, "viewer WebSocket was refused");
    });
    upstream.once("error", () => socket.destroy());
    socket.once("close", () => upstream.destroy());
    upstream.end();
  }
}
