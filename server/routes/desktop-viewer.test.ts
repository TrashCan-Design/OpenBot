import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionRegistry } from "../sessions.ts";
import { resolveRequestAuth, type RequestAuth } from "../request-auth.ts";
import { json, readBody } from "../harness/http.ts";
import { SHARED_LOCAL_VM_TARGET, perBotLocalVmTarget, poolLocalVmTarget, type ContainerComputerStatus } from "../container-computer.ts";
import { createDesktopViewer, desktopViewerUrl, type DesktopTarget } from "./desktop-viewer.ts";
import { viewerTargetId } from "../../shared/desktop-viewer.ts";
import { localDesktopTarget, localVmViewerStatus } from "../desktop-viewer-targets.ts";

let dir: string;
let sessions: SessionRegistry;
let viewer: ReturnType<typeof createDesktopViewer>;
let app: Server;
let desktop: Server;
let appPort: number;
let desktopPort: number;
let admin: ReturnType<SessionRegistry["issue"]>;
let member: ReturnType<SessionRegistry["issue"]>;
let vpsTarget: DesktopTarget | undefined;
let inspected: string[];
let seenHeaders: IncomingHttpHeaders;
let seenPath: string | undefined;
let touched: string[];
let statusOverrides: Partial<ContainerComputerStatus>;
let inspection: Promise<void> | undefined;
let now: number;
let targetLookups: number;
let handled: () => void;
let leases: Set<string>;
let requiresLease: boolean;
const leaseKey = (id: string, botId: string, lease: string) => `${id} ${botId} ${lease}`;
let targets = [SHARED_LOCAL_VM_TARGET, perBotLocalVmTarget("test-bot"), poolLocalVmTarget(1)];
const peers = new Set<Duplex>();
const base = "/api/desktop-viewer/local/shared";
const remoteHeaders = { host: "workspace.example", origin: "https://workspace.example", "x-forwarded-proto": "https" };

async function listen(server: Server): Promise<number> {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as { port: number }).port;
}

function headers(token = admin.token) { return { ...remoteHeaders, cookie: `test_session=${token}` }; }

function get(path: string, extra: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: unknown }>((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", port: appPort, path, headers: { ...headers(), ...extra } }, res => {
      let text = "";
      res.on("data", chunk => text += chunk);
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: JSON.parse(text) }));
    });
    req.once("error", reject);
    req.end();
  });
}

function open(path = `${base}/websockify`, overrides: Record<string, string> = {}, rawKey = "dGhlIHNhbXBsZSBub25jZQ==") {
  return new Promise<{ status: number; socket?: Duplex; body?: string }>((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", port: appPort, path, headers: {
      ...headers(), Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Key": rawKey, "Sec-WebSocket-Version": "13", ...overrides,
    } });
    req.once("upgrade", (res, socket) => { peers.add(socket); resolve({ status: res.statusCode!, socket }); });
    req.once("response", res => {
      let body = "";
      res.on("data", chunk => body += chunk);
      res.on("end", () => resolve({ status: res.statusCode!, body }));
    });
    req.once("error", reject);
    req.end();
  });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "omb-viewer-"));
  now = Date.now();
  sessions = new SessionRegistry({ file: join(dir, "sessions.json"), now: () => now });
  admin = sessions.issue({ label: "Mac", scopes: ["admin", "client"] });
  member = sessions.issue({ label: "Member", scopes: ["client"] });
  inspected = []; touched = []; statusOverrides = {}; inspection = undefined; seenPath = undefined;
  vpsTarget = undefined;
  targetLookups = 0; handled = () => {};
  leases = new Set();
  requiresLease = false;
  targets = [SHARED_LOCAL_VM_TARGET, perBotLocalVmTarget("test-bot"), poolLocalVmTarget(1)];
  desktop = createServer((_req, res) => res.writeHead(404).end());
  desktop.on("upgrade", (req, socket) => {
    peers.add(socket);
    seenHeaders = req.headers; seenPath = req.url;
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    // Bytes are opaque to the proxy; echo them to check both directions.
    socket.on("data", data => socket.write(data));
    socket.on("error", () => {});
  });
  desktopPort = await listen(desktop);
  viewer = createDesktopViewer({
    requiresLease: () => requiresLease,
    target: id => {
      targetLookups++;
      if (id === "vps/test-bot") return vpsTarget;
      const target = targets.find(target => viewerTargetId(target) === id);
      return target && localDesktopTarget(target, {
        status: async target => {
          inspected.push(target.key);
          await inspection;
          return {
            managed: true, imageMatches: true, network: "loopback", container: "running", viewer_port: desktopPort,
            viewer_url: `http://127.0.0.1:${desktopPort}/vnc.html#password=fixture-secret`, ...statusOverrides,
          } as ContainerComputerStatus;
        },
        touch: target => touched.push(target.key),
      });
    },
    live: auth => auth.kind === "loopback" || sessions.isLive(auth.session.id),
    lease: (id, botId, lease, threadId) => {
      if (!leases.has(leaseKey(id, botId, lease)) || (threadId !== undefined && threadId !== "th-1")) return;
      // Settled at open; afterwards only the lease is asked about.
      return Object.assign(() => leases.has(leaseKey(id, botId, lease)), { threadId: threadId ?? "th-1" });
    },
  });
  sessions.onSessionRevoked(id => viewer.closeForOwner(id));
  const handle = async (req: Parameters<typeof resolveRequestAuth>[0], res: Parameters<typeof json>[0]) => {
    const url = new URL(req.url!, "http://localhost");
    const gate = resolveRequestAuth(req, { sessions, cookieName: "test_session", url, streamPath: "/api/events", loopbackTrust: "service" });
    if (!gate.auth) return json(res, gate.status, { error: gate.error });
    await viewer.route({ req, res, url, path: url.pathname, method: req.method!, auth: gate.auth, json, readBody });
    handled();
  };
  app = createServer((req, res) => void handle(req, res));
  viewer.attach(app, handle);
  appPort = await listen(app);
});

afterEach(async () => {
  viewer.closeAll();
  for (const peer of peers) peer.destroy();
  peers.clear();
  await Promise.all([app, desktop].map(server => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); })));
  rmSync(dir, { recursive: true, force: true });
});

it("requires the exact current bot lease for named desktop metadata and input", async () => {
  requiresLease = true;
  const target = "vps/test-bot", path = `/api/desktop-viewer/${target}`, lease = "current-lease-0123456789";
  const resolve = vi.fn(async () => ({ port: desktopPort, password: "fixture" })); vpsTarget = { key: target, resolve };
  expect((await get(path)).status).toBe(409); expect((await open(`${path}/websockify`)).status).toBe(409);
  expect(resolve).not.toHaveBeenCalled();
  leases.add(leaseKey(target, "test-bot", lease));
  expect((await get(`${path}?botId=other-bot&controlLeaseId=${lease}`)).status).toBe(409);
  expect((await get(`${path}?botId=test-bot&controlLeaseId=stale-lease-0123456789`)).status).toBe(409);
  expect(resolve).not.toHaveBeenCalled();
  expect((await get(`${path}?botId=test-bot&controlLeaseId=${lease}`)).status).toBe(200);
  const answer = await open(`${path}/websockify?botId=test-bot&controlLeaseId=${lease}`); expect(answer.status).toBe(101);
  leases.clear();
  expect((await get(`${path}?botId=test-bot&controlLeaseId=${lease}`)).status).toBe(409);
});

it("disposes metadata bridges and only the captured lease's private socket while siblings stay live", async () => {
  const closed: Array<ReturnType<typeof vi.fn>> = [];
  vpsTarget = { key: "private-fixture", resolve: async () => { const close = vi.fn(async () => {}); closed.push(close); return { port: desktopPort, password: "fixture", close }; } };
  const target = "vps/test-bot", path = `/api/desktop-viewer/${target}`;
  expect((await get(path)).status).toBe(200);
  expect(closed[0]).toHaveBeenCalledOnce();
  const firstLease = "first-lease-0123456789", secondLease = "second-lease-0123456789";
  leases.add(leaseKey(target, "test-bot", firstLease)); leases.add(leaseKey(target, "test-bot", secondLease));
  const first = await open(`${path}/websockify?botId=test-bot&controlLeaseId=${firstLease}&threadId=th-1`);
  const second = await open(`${path}/websockify?botId=test-bot&controlLeaseId=${secondLease}`);
  expect(first.status).toBe(101); expect(second.status).toBe(101);
  expect(viewer.hasViewerForOwner(admin.session.id, "test-bot", true)).toBe(false);
  expect(viewer.closeForOwner(admin.session.id, "test-bot", true)).toBe(0);
  expect(closed[1]).not.toHaveBeenCalled(); expect(closed[2]).not.toHaveBeenCalled();
  expect(viewer.hasViewerForLease(admin.session.id, "test-bot", firstLease, "other-thread")).toBe(false);
  expect(viewer.closeForLease(admin.session.id, "test-bot", firstLease, "other-thread")).toBe(0);
  expect(closed[1]).not.toHaveBeenCalled();
  expect(viewer.hasViewerForLease(admin.session.id, "test-bot", firstLease, "th-1")).toBe(true);
  expect(viewer.hasViewerForLease(admin.session.id, "test-bot", firstLease)).toBe(true);
  expect(viewer.closeForLease(admin.session.id, "test-bot", firstLease, "th-1")).toBe(1);
  await vi.waitFor(() => expect(closed[1]).toHaveBeenCalledOnce());
  expect(viewer.hasViewerForLease(admin.session.id, "test-bot", firstLease)).toBe(false);
  expect(viewer.hasViewerForLease(admin.session.id, "test-bot", secondLease, "th-1")).toBe(true);
  expect(viewer.hasViewerForLease(admin.session.id, "test-bot", secondLease, "other-thread")).toBe(false);
  expect(viewer.closeForLease(admin.session.id, "test-bot", firstLease)).toBe(0);
  expect(closed[2]).not.toHaveBeenCalled();
  expect(viewer.closeForOwner(admin.session.id, "test-bot")).toBe(1);
  await vi.waitFor(() => expect(closed[2]).toHaveBeenCalledOnce());
});

it("disposes a private bridge when authorization changes while resolution is awaiting", async () => {
  let ready!: () => void, entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const released = new Promise<void>(resolve => { ready = resolve; });
  const close = vi.fn(async () => {});
  vpsTarget = { key: "private-fixture", resolve: async () => { entered(); await released; return { port: desktopPort, password: "fixture", close }; } };
  const response = get("/api/desktop-viewer/vps/test-bot");
  await waiting; sessions.revoke(admin.session.id); ready();
  expect((await response).status).toBe(401);
  expect(close).toHaveBeenCalledOnce();
});

it("proxies opaque bytes and keeps workspace credentials out of the VM", async () => {
  const answer = await open(`${base}/websockify?host=evil.example&token=do-not-forward`, { authorization: `Bearer ${admin.token}`, "sec-websocket-protocol": "binary" });
  expect(answer.status).toBe(101);
  const socket = answer.socket!;
  const echo = new Promise<Buffer>(resolve => socket.once("data", resolve));
  const bytes = Buffer.from([0, 255, 12, 13, 127]);
  socket.write(bytes);
  expect(await echo).toEqual(bytes);
  expect(seenPath).toBe("/websockify");
  expect(seenHeaders.cookie).toBeUndefined();
  expect(seenHeaders.authorization).toBeUndefined();
  expect(seenHeaders["x-forwarded-proto"]).toBeUndefined();
  expect(seenHeaders["sec-websocket-protocol"]).toBeUndefined();
  expect(touched).toContain("shared");
});

it("protects HTTP and upgrade requests with the existing session and scope checks", async () => {
  for (const [extra, expected] of [
    [{ cookie: "" }, 403], [{ cookie: `test_session=${member.token}` }, 403],
    [{ origin: "https://evil.example" }, 403], [{ cookie: "test_session=revoked" }, 401],
  ] as const) {
    expect((await open(undefined, extra)).status).toBe(expected);
    expect((await get(base, extra)).status).toBe(expected);
  }
  expect(inspected).toEqual([]);
});

it("returns fresh credentials only to admins and selects shared, per-bot and pool targets", async () => {
  for (const target of targets) {
    const path = `/api/desktop-viewer/${viewerTargetId(target)}`;
    const response = await get(path);
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(response.body).toEqual({ password: "fixture-secret" });
    expect((await open(`${path}/websockify`)).status).toBe(101);
  }
  expect(inspected).toContain(targets[1].key);
  expect(inspected).toContain("pool:1");
  expect((await open("/api/desktop-viewer/local/pool-999/websockify")).status).toBe(404);
  expect((await open("/api/desktop-viewer/local/127.0.0.1:22/websockify")).status).toBe(404);
});

it.each([
  { managed: false }, { imageMatches: false }, { network: "unsafe" }, { container: "stopped" },
  { viewer_port: null }, { viewer_port: null, viewer_url: "" }, { viewer_port: 0 }, { viewer_port: 65536 },
])("refuses unavailable or untrusted containers: %j", async override => {
  statusOverrides = override as Partial<ContainerComputerStatus>;
  expect((await open()).status).toBe(409);
});

it("rejects ordinary HTTP on the socket path and invalid WebSocket handshakes", async () => {
  expect((await get(`${base}/websockify`)).status).toBe(426);
  expect((await open(undefined, {}, "invalid")).status).toBe(400);
  expect((await open(undefined, { "sec-websocket-version": "12" })).status).toBe(400);
});

it("closes an established viewer when its paired session is revoked", async () => {
  const socket = (await open()).socket!;
  const closed = new Promise<void>(resolve => socket.once("close", () => resolve()));
  sessions.revoke(admin.session.id);
  await closed;
  expect((await open()).status).toBe(401);
});

it("expires an open viewer without renewing its session in the background", async () => {
  const socket = (await open()).socket!;
  const closed = new Promise<void>(resolve => socket.once("close", () => resolve()));
  now = sessions.list().find(session => session.id === admin.session.id)!.expiresAt + 1;
  await closed;
  expect((await open()).status).toBe(401);
}, 8000);

it("rechecks access after asynchronous container inspection", async () => {
  let inspectedDone!: () => void;
  inspection = new Promise(resolve => { inspectedDone = resolve; });
  const result = get(base);
  await expect.poll(() => inspected.length).toBe(1);
  sessions.revoke(admin.session.id);
  inspectedDone();
  expect((await result).status).toBe(401);
  expect(seenPath).toBeUndefined();
});

it.each(["shutdown", "revocation"])("closes a pending upgrade immediately on %s", async action => {
  let inspectedDone!: () => void;
  inspection = new Promise(resolve => { inspectedDone = resolve; });
  const accepted = once(app, "connection");
  const completed = new Promise<void>(resolve => { handled = resolve; });
  const rejected = expect(open()).rejects.toThrow();
  await expect.poll(() => inspected.length).toBe(1);
  const [socket] = await accepted;
  try {
    if (action === "shutdown") viewer.closeAll();
    else sessions.revoke(admin.session.id);
    await expect.poll(() => socket.destroyed, { timeout: 1000 }).toBe(true);
    await rejected;
  } finally {
    inspectedDone();
  }
  await completed;
  expect(seenPath).toBeUndefined();
  if (action === "shutdown") await expect(open()).rejects.toThrow();
});

it("closes established viewers during shutdown", async () => {
  const socket = (await open()).socket!;
  const closed = once(socket, "close");
  viewer.closeAll();
  await closed;
  await expect(open()).rejects.toThrow();
});

it("does not connect upstream after the waiting browser disconnects", async () => {
  let inspectedDone!: () => void;
  inspection = new Promise(resolve => { inspectedDone = resolve; });
  const accepted = once(app, "connection");
  const completed = new Promise<void>(resolve => { handled = resolve; });
  const req = request({ hostname: "127.0.0.1", port: appPort, path: `${base}/websockify`, headers: {
    ...headers(), Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version": "13",
  } });
  req.on("error", () => {});
  req.end();
  await expect.poll(() => inspected.length).toBe(1);
  const [serverSocket] = await accepted;
  const closed = once(serverSocket, "close");
  req.destroy();
  await closed;
  inspectedDone();
  await completed;
  expect(targetLookups).toBe(1);
  expect(seenPath).toBeUndefined();
});

it("closes viewers whose target disappears, and keeps active viewers from idle removal", async () => {
  const socket = (await open()).socket!;
  await expect.poll(() => touched.length, { timeout: 7000 }).toBeGreaterThan(1);
  const closed = new Promise<void>(resolve => socket.once("close", () => resolve()));
  targets = [];
  await closed;
}, 15_000);

it("returns a bounded error when the viewer refuses an upgrade", async () => {
  desktop.removeAllListeners("upgrade");
  desktop.on("upgrade", (_req, socket) => socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n"));
  expect((await open()).status).toBe(502);
});

it("refuses forged upstream handshakes and does not forward upstream cookies", async () => {
  desktop.removeAllListeners("upgrade");
  desktop.on("upgrade", (_req, socket) => {
    peers.add(socket);
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: forged\r\nSet-Cookie: injected=true\r\n\r\n");
  });
  expect((await open()).status).toBe(502);
});

it("times out an upstream that never answers the handshake", async () => {
  desktop.removeAllListeners("upgrade");
  desktop.on("upgrade", (_req, socket) => { peers.add(socket); });
  expect((await open()).status).toBe(502);
}, 13_000);

it("preserves local desktop URLs and removes passwords from paired viewer links", () => {
  const original = { target_key: targets[1].key, viewer_url: "http://127.0.0.1:49152/vnc.html#password=secret" };
  const local: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };
  expect(localVmViewerStatus(original, local)).toBe(original);
  const remote: RequestAuth = { kind: "session", session: sessions.authenticate(admin.token)!, via: "cookie", scopes: admin.session.scopes };
  expect(localVmViewerStatus(original, remote).viewer_url).toBe(desktopViewerUrl(viewerTargetId(targets[1])));
});

it("drains viewer connections before a shared owner can hand back control", async () => {
  vpsTarget = { key: "vps/test-bot", resolve: async () => ({ port: desktopPort, password: "fixture-secret" }) };
  const socket = (await open("/api/desktop-viewer/vps/test-bot/websockify")).socket!;
  const closed = once(socket, "close");
  await viewer.drainForTarget("vps/test-bot");
  await closed;
  expect(socket.destroyed).toBe(true);
  await viewer.drainForTarget("vps/test-bot");
});

it("uses the same authenticated proxy for VPS and releases only its own connection", async () => {
  let holds = 0;
  vpsTarget = { key: "vps/test-bot", resolve: async () => ({
    port: desktopPort, password: "fixture-secret",
    retain: () => { holds++; return () => { holds--; }; },
  }) };
  const path = "/api/desktop-viewer/vps/test-bot";
  expect((await get(path)).body).toEqual({ password: "fixture-secret" });
  expect(holds).toBe(0);
  const first = (await open(`${path}/websockify`)).socket!;
  const second = (await open(`${path}/websockify`)).socket!;
  expect(holds).toBe(2);
  first.destroy();
  await expect.poll(() => holds).toBe(1);
  expect(second.destroyed).toBe(false);
  const closed = once(second, "close");
  sessions.revoke(admin.session.id);
  await closed;
  expect(holds).toBe(0);
});

const lease = "phone-lease-0123456789";
const phoneTarget = viewerTargetId(perBotLocalVmTarget("test-bot"));
const phoneBase = `/api/desktop-viewer/${phoneTarget}`;
const bound = (query = `botId=test-bot&controlLeaseId=${lease}`) => `${phoneBase}/websockify?${query}`;

it("refuses phone control of a pool seat even with a valid bot lease", async () => {
  const target = viewerTargetId(poolLocalVmTarget(1));
  leases.add(leaseKey(target, "test-bot", lease));
  const query = `botId=test-bot&threadId=th-1&controlLeaseId=${lease}`;
  for (const response of [
    await open(`/api/desktop-viewer/${target}/websockify?${query}`),
    await get(`/api/desktop-viewer/${target}?${query}`),
  ]) {
    expect(response.status).toBe(409);
    expect(JSON.stringify(response.body)).toContain("pool mode");
  }
  expect(inspected).toEqual([]);
});

it("refuses an ordinary shared desktop even when a per-bot phone lease holds", async () => {
  const target = viewerTargetId(SHARED_LOCAL_VM_TARGET);
  leases.add(leaseKey(target, "test-bot", lease));
  const query = `botId=test-bot&threadId=th-1&controlLeaseId=${lease}`;
  expect((await get(`/api/desktop-viewer/${target}?${query}`)).status).toBe(409);
  const answer = await open(`/api/desktop-viewer/${target}/websockify?${query}`);
  expect(answer.status).toBe(409);
  expect(inspected).toEqual([]);
});

it("keeps a TCP keepalive on a viewer's socket, so a phone that vanishes is found", async () => {
  const keepAlive = vi.spyOn(Socket.prototype, "setKeepAlive");
  try {
    leases.add(leaseKey(phoneTarget, "test-bot", lease));
    expect((await open(bound())).status).toBe(101);
    expect(keepAlive).toHaveBeenCalledWith(true, 15_000);
  } finally {
    keepAlive.mockRestore();
  }
});

it("opens a lease-bound viewer only while that lease holds the bot's computer", async () => {
  const refused = await open(bound());
  expect(refused.status).toBe(409);
  expect(refused.body).toContain("Take control");
  expect(inspected).toEqual([]);

  leases.add(leaseKey(phoneTarget, "test-bot", lease));
  const answer = await open(bound(), { authorization: `Bearer ${admin.token}`, "sec-websocket-protocol": "binary" });
  expect(answer.status).toBe(101);
  const socket = answer.socket!;
  const echo = new Promise<Buffer>(resolve => socket.once("data", resolve));
  const bytes = Buffer.from("RFB 003.008\n");
  socket.write(bytes);
  expect(await echo).toEqual(bytes);
  expect(seenPath).toBe("/websockify");
  expect(seenHeaders.authorization).toBeUndefined();

  const closed = new Promise<void>(resolve => socket.once("close", () => resolve()));
  leases.clear();
  await closed;
  expect((await open(bound())).status).toBe(409);
}, 10_000);

it("binds a lease to one bot's desktop and refuses malformed or half-given lease names", async () => {
  leases.add(leaseKey(phoneTarget, "test-bot", lease));
  expect((await open(bound(`botId=other-bot&controlLeaseId=${lease}`))).status).toBe(409);
  expect((await open(`/api/desktop-viewer/${viewerTargetId(perBotLocalVmTarget("other-bot"))}/websockify?botId=test-bot&controlLeaseId=${lease}`)).status).toBe(409);
  for (const query of ["botId=test-bot", `controlLeaseId=${lease}`, "botId=test-bot&controlLeaseId=short", `botId=bad%20bot&controlLeaseId=${lease}`,
    "threadId=th-1", `botId=test-bot&threadId=bad%20thread&controlLeaseId=${lease}`]) {
    expect((await open(bound(query))).status).toBe(400);
  }
  expect((await open(bound(`botId=test-bot&threadId=th-1&controlLeaseId=${lease}`))).status).toBe(101);
  expect((await open(bound(`botId=test-bot&threadId=th-2&controlLeaseId=${lease}`))).status).toBe(409);
  expect((await get(`${phoneBase}?botId=test-bot&controlLeaseId=${lease}`)).body).toEqual({ password: "fixture-secret" });
  leases.clear();
  expect((await get(`${phoneBase}?botId=test-bot&controlLeaseId=${lease}`)).status).toBe(409);
});

it("keeps the session and scope checks ahead of the lease, and closes a session's viewers per bot or all at once", async () => {
  leases.add(leaseKey(phoneTarget, "test-bot", lease));
  leases.add(leaseKey(phoneTarget, "other-bot", lease));
  expect((await open(bound(), { cookie: `test_session=${member.token}` })).status).toBe(403);
  expect((await open(bound(), { cookie: "test_session=revoked" })).status).toBe(401);
  const mine = (await open(bound())).socket!;
  const other = (await open(bound(`botId=other-bot&controlLeaseId=${lease}`))).socket!;
  const browser = (await open()).socket!;
  const closedMine = once(mine, "close");
  expect(viewer.closeForOwner("nobody", "test-bot")).toBe(0);
  expect(viewer.closeForOwner(admin.session.id, "test-bot")).toBe(1);
  expect(viewer.closeForOwner(admin.session.id, "test-bot")).toBe(0);
  await closedMine;
  expect(other.destroyed).toBe(false);
  expect(browser.destroyed).toBe(false);
  const rest = Promise.all([other, browser].map(socket => once(socket, "close")));
  expect(viewer.closeForOwner(admin.session.id)).toBe(2);
  await rest;
});

it("counts only connected viewers whose owner and control lease are still live", async () => {
  leases.add(leaseKey(phoneTarget, "test-bot", lease));
  expect(viewer.hasActiveViewer("test-bot")).toBe(false);
  expect((await open(bound())).status).toBe(101);
  expect(viewer.hasActiveViewer("test-bot")).toBe(true);
  expect(viewer.hasActiveViewer("another-bot")).toBe(false);
  expect(viewer.hasViewerForOwner(admin.session.id, "test-bot")).toBe(true);
  expect(viewer.hasViewerForOwner(member.session.id, "test-bot")).toBe(false);
  leases.clear();
  expect(viewer.hasActiveViewer("test-bot")).toBe(false);
  expect(viewer.hasViewerForOwner(admin.session.id, "test-bot")).toBe(false);
});

it("counts an unbound desktop viewer only for its exact resolved target", async () => {
  expect((await open()).status).toBe(101);
  expect(viewer.hasActiveViewer("test-bot")).toBe(false);
  expect(viewer.hasActiveViewer("test-bot", "local/shared")).toBe(true);
  expect(viewer.hasActiveViewer("test-bot", phoneTarget)).toBe(false);
  viewer.closeForOwner(admin.session.id);
  expect(viewer.hasActiveViewer("test-bot", "local/shared")).toBe(false);
});

it("allows loopback host panels on leased shared/pool Local VMs while keeping companion requests refused", async () => {
  let loopbackPort = 0;
  const loopbackHandler = async (req: Parameters<typeof resolveRequestAuth>[0], res: Parameters<typeof json>[0]) => {
    const url = new URL(req.url!, `http://127.0.0.1:${loopbackPort}`);
    const gate = resolveRequestAuth(req, { sessions, cookieName: "test_session", url, streamPath: "/api/events", trustLocalBrowser: true });
    if (!gate.auth) return json(res, gate.status, { error: gate.error });
    await viewer.route({ req, res, url, path: url.pathname, method: req.method!, auth: gate.auth, json, readBody });
  };
  const loopbackApp = createServer((req, res) => void loopbackHandler(req, res));
  viewer.attach(loopbackApp, loopbackHandler);
  loopbackPort = await listen(loopbackApp);
  const loopbackGet = (path: string, extra: Record<string, string> = {}) =>
    new Promise<{ status: number; body: unknown }>((resolve, reject) => {
      const req = request({
        hostname: "127.0.0.1", port: loopbackPort, path,
        headers: { host: `127.0.0.1:${loopbackPort}`, origin: `http://127.0.0.1:${loopbackPort}`, ...extra },
      }, res => {
        let text = "";
        res.on("data", chunk => text += chunk);
        res.on("end", () => resolve({ status: res.statusCode!, body: JSON.parse(text) }));
      });
      req.once("error", reject);
      req.end();
    });
  const loopbackOpen = (path: string, extra: Record<string, string> = {}) =>
    new Promise<{ status: number; socket?: Duplex; body?: string }>((resolve, reject) => {
      const req = request({
        hostname: "127.0.0.1", port: loopbackPort, path,
        headers: {
          host: `127.0.0.1:${loopbackPort}`, origin: `http://127.0.0.1:${loopbackPort}`,
          Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version": "13",
          ...extra,
        },
      });
      req.once("upgrade", (_res, socket) => { peers.add(socket); resolve({ status: 101, socket }); });
      req.once("response", res => {
        let body = "";
        res.on("data", chunk => body += chunk);
        res.on("end", () => resolve({ status: res.statusCode!, body }));
      });
      req.once("error", reject);
      req.end();
    });
  try {
    for (const target of [viewerTargetId(SHARED_LOCAL_VM_TARGET), viewerTargetId(poolLocalVmTarget(1))]) {
      leases.add(leaseKey(target, "test-bot", lease));
      const query = `botId=test-bot&threadId=th-1&controlLeaseId=${lease}`;
      expect((await loopbackGet(`/api/desktop-viewer/${target}?${query}`)).body).toEqual({ password: "fixture-secret" });
      const opened = await loopbackOpen(`/api/desktop-viewer/${target}/websockify?${query}`);
      expect(opened.status).toBe(101);
      opened.socket?.destroy();
      for (const header of ["x-openbot-companion", "x-openmausbot-companion"]) {
        expect((await loopbackGet(`/api/desktop-viewer/${target}?${query}`, { [header]: "1" })).status).toBe(409);
        expect((await loopbackOpen(`/api/desktop-viewer/${target}/websockify?${query}`, { [header]: "1" })).status).toBe(409);
      }
    }
  } finally {
    viewer.closeForOwner("loopback");
    for (const peer of peers) peer.destroy();
    peers.clear();
    await new Promise<void>(resolve => { loopbackApp.close(() => resolve()); loopbackApp.closeAllConnections(); });
  }
});


it("passes the captured lease thread to target lookup and every liveness recheck", async () => {
  const threads: Array<string | undefined> = [], target = "vps/test-bot", lease = "thread-target-lease-0123456789";
  const scoped = createDesktopViewer({
    target: (_id, thread) => { threads.push(thread); return { key: "scoped-target", resolve: async () => ({ port: desktopPort, password: "fixture" }) }; },
    live: () => true, lease: () => Object.assign(() => true, { threadId: "captured-thread" }),
  });
  const req = { headers: { host: "127.0.0.1:8799", origin: "http://127.0.0.1:8799" } };
  const url = new URL(`http://127.0.0.1:8799/api/desktop-viewer/${target}?botId=test-bot&controlLeaseId=${lease}`);
  let status: number | undefined;
  await scoped.route({ req, res: { setHeader() {} }, url, path: url.pathname, method: "GET", auth: { kind: "loopback", scopes: ["admin"] }, json: (_res: unknown, code: number) => { status = code; } } as unknown as Parameters<typeof scoped.route>[0]);
  expect(status).toBe(200); expect(threads.length).toBeGreaterThanOrEqual(3); expect(new Set(threads)).toEqual(new Set(["captured-thread"])); scoped.closeAll();
});
