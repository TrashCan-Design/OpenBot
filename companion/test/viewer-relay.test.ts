import { once } from "node:events";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { createConnection, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";

import { CompanionViewerRelay, viewerWebSocketGuard, type ControlCheck } from "../src/viewer-relay.ts";

const servers: Server[] = [];
const sockets: Duplex[] = [];
function viewerFrame(text: string, masked = false): Buffer {
  const payload = Buffer.from(text), frame = Buffer.alloc(2 + (masked ? 4 : 0) + payload.length);
  frame[0] = 130; frame[1] = payload.length | (masked ? 128 : 0); payload.copy(frame, masked ? 6 : 2); return frame;
}
const ready = (socket: Duplex) => { socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"); socket.write(viewerFrame("viewer-ready")); };

async function guardedChannel() {
  let connected!: (peer: WebSocket) => void;
  const accepted = new Promise<WebSocket>(resolve => { connected = resolve; });
  const endpoint = createServer(), wss = new WebSocketServer({ noServer: true }); servers.push(endpoint);
  endpoint.on("upgrade", (req, socket, head) => { sockets.push(socket); wss.handleUpgrade(req, socket, head, connected); });
  const relay = new CompanionViewerRelay(), upstreamPort = await listen(endpoint);
  const joined = relay.rewriteJoinResponse("/api/bots/bot-1/computer/join", { joinUrl: `http://127.0.0.1:${upstreamPort}/vnc.html` }, "device-1") as { joinUrl: string };
  const sidecar = createServer(); servers.push(sidecar);
  sidecar.on("upgrade", (req, socket, head) => relay.handleUpgrade(req, socket, head, { id: "device-1", cloudDesktopAccess: true }));
  const client = new WebSocket(`ws://127.0.0.1:${await listen(sidecar)}${joined.joinUrl.split("#")[0]!.replace(/vnc.html$/, "websockify")}`); client.on("error", () => {});
  await once(client, "open"); const peer = await accepted; peer.on("error", () => {});
  return { client, peer, close: async () => { client.terminate(); peer.terminate(); await relay.closeAll(); wss.close(); } };
}

describe("bounded viewer WebSocket transport", () => {
  it("streams exact 4 MiB messages and fragments with interleaved control frames over actual sockets", async () => {
    const channel = await guardedChannel();
    try {
      const first = once(channel.client, "message"); channel.peer.send(Buffer.alloc(4 * 1024 * 1024, 90));
      const body = (await first)[0] as Buffer; expect(body.length).toBe(4 * 1024 * 1024); expect(body[0]).toBe(90); expect(body.at(-1)).toBe(90);
      const next = once(channel.client, "message");
      channel.peer.send(Buffer.alloc(2 * 1024 * 1024, 65), { fin: false }); channel.peer.ping("live"); channel.peer.send(Buffer.alloc(2 * 1024 * 1024, 66), { fin: true });
      const combined = (await next)[0] as Buffer; expect(combined.length).toBe(4 * 1024 * 1024); expect(combined[0]).toBe(65); expect(combined.at(-1)).toBe(66);
    } finally { await channel.close(); }
  });

  it.each(["oversized", "fragment-total", "reserved", "continuation", "masked", "compressed", "fragmented-control"])("closes %s guest frames before an oversized message reaches the client", async kind => {
    const channel = await guardedChannel(), messages: unknown[] = []; channel.client.on("message", data => messages.push(data));
    try {
      const closed = once(channel.client, "close");
      if (kind === "fragment-total") channel.peer.send(Buffer.alloc(4 * 1024 * 1024), { fin: false });
      let frame: Buffer;
      if (kind === "oversized") { frame = Buffer.alloc(10); frame[0] = 130; frame[1] = 127; frame.writeBigUInt64BE(4n * 1024n * 1024n + 1n, 2); }
      else frame = Buffer.from(kind === "fragment-total" ? [128, 1] : kind === "reserved" ? [132, 0] : kind === "continuation" ? [128, 0] : kind === "masked" ? [130, 128, 0, 0, 0, 0] : kind === "compressed" ? [194, 0] : [9, 0]);
      (channel.peer as unknown as { _socket: Duplex })._socket.write(frame);
      await closed; expect(messages).toEqual([]);
    } finally { await channel.close(); }
  });

  it("forwards an accepted payload incrementally without waiting for its complete frame", async () => {
    const guard = viewerWebSocketGuard(false), chunks: Buffer[] = []; guard.on("data", chunk => chunks.push(chunk));
    const header = Buffer.alloc(10); header[0] = 130; header[1] = 127; header.writeBigUInt64BE(4n * 1024n * 1024n, 2);
    guard.write(header); guard.write(Buffer.from([42]));
    expect(Buffer.concat(chunks)).toEqual(Buffer.concat([header, Buffer.from([42])])); guard.destroy();
  });
});

const listen = (server: Server): Promise<number> =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)));

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  })));
});

const viewerFixture = async () => {
  let resolveUpstream: (socket: Duplex) => void = () => {};
  const upstream = new Promise<Duplex>((resolve) => {
    resolveUpstream = resolve;
  });
  const viewer = createServer();
  viewer.on("upgrade", (_req, socket) => {
    sockets.push(socket);
    socket.on("error", () => {});
    ready(socket);
    resolveUpstream(socket);
  });
  servers.push(viewer);
  const viewerPort = await listen(viewer);
  const relay = new CompanionViewerRelay();
  const rewritten = relay.rewriteJoinResponse(
    "/api/bots/bot-1/computer/join",
    { joinUrl: `http://127.0.0.1:${viewerPort}/vnc.html` },
    "device-1",
  ) as { joinUrl: string };
  const sessionPath = rewritten.joinUrl.split("#")[0].replace(/\/vnc\.html$/, "");
  const device = { id: "device-1", cloudDesktopAccess: true };
  const sidecar = createServer();
  sidecar.on("upgrade", (req, socket, head) => relay.handleUpgrade(req, socket, head, device));
  servers.push(sidecar);
  const sidecarPort = await listen(sidecar);
  return { relay, sessionPath, sidecar, sidecarPort, upstream };
};

const openViewer = (port: number, path: string, until?: string) =>
  new Promise<{ client: Socket; response: string }>((resolve, reject) => {
    const client = createConnection({ host: "127.0.0.1", port });
    sockets.push(client);
    let response = "";
    client.setEncoding("utf8");
    client.on("error", () => {});
    client.on("data", (chunk) => {
      response += chunk;
      if (until && response.includes(until)) resolve({ client, response });
    });
    client.once("close", () => resolve({ client, response }));
    client.once("connect", () => client.write(
      `GET ${path} HTTP/1.1\r\n`
        + `Host: 127.0.0.1:${port}\r\n`
        + "Connection: Upgrade\r\n"
        + "Upgrade: websocket\r\n"
        + "Sec-WebSocket-Key: dGVzdA==\r\n"
        + "Sec-WebSocket-Version: 13\r\n\r\n",
    ));
    client.setTimeout(2_000, () => reject(new Error("viewer WebSocket timed out")));
  });

describe("VPS companion viewer relay", () => {
  it("prunes a settled failed cleanup on an expired exact close without restoring its viewer", async () => {
    vi.useFakeTimers();
    const releaseControl = vi.fn(async () => false), lease = "expired-cleanup-0123456789";
    const relay = new CompanionViewerRelay({ checkControl: async () => true, releaseControl, harness: { port: 43210, headers: () => ({}) } });
    try {
      const joined = relay.rewriteJoinResponse("/api/bots/bot-1/computer/join", { socketPath: `/api/desktop-viewer/vps/bot-1/websockify?botId=bot-1&controlLeaseId=${lease}&threadId=task` }, "device-1", lease) as { viewer: { id: string } };
      await expect(relay.closeHandle("device-1", "bot-1", joined.viewer.id)).rejects.toThrow("not confirmed");
      await vi.advanceTimersByTimeAsync(60_001);
      await expect(relay.closeHandle("device-1", "bot-1", joined.viewer.id)).resolves.toBe(false);
      expect(releaseControl).toHaveBeenCalledOnce();
    } finally { await relay.closeAll(); vi.useRealTimers(); }
  });

  it("expires abandoned private handles and releases only the last handle's captured lease, including shutdown", async () => {
    vi.useFakeTimers();
    const releaseControl = vi.fn(async () => true), lease = "captured-lease-0123456789";
    const relay = new CompanionViewerRelay({ checkControl: async () => true, releaseControl, harness: { port: 43210, headers: () => ({}) } });
    const open = (id = lease) => relay.rewriteJoinResponse("/api/bots/bot-1/computer/join", { socketPath: `/api/desktop-viewer/vps/bot-1/websockify?botId=bot-1&controlLeaseId=${id}&threadId=thread-default` }, "device-1", id) as { viewer: { id: string } };
    try {
      const first = open();
      await vi.advanceTimersByTimeAsync(15_000);
      const next = open();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await relay.closeHandle("device-1", "bot-1", first.viewer.id)).toBe(false);
      expect(releaseControl).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await relay.closeHandle("device-1", "bot-1", next.viewer.id)).toBe(true);
      expect(releaseControl).toHaveBeenCalledExactlyOnceWith("device-1", "bot-1", lease, "thread-default");
      open("newer-lease-0123456789");
      await relay.closeAll();
      expect(releaseControl).toHaveBeenLastCalledWith("device-1", "bot-1", "newer-lease-0123456789", "thread-default");
      expect(vi.getTimerCount()).toBe(0);
    } finally { await relay.closeAll(); vi.useRealTimers(); }
  });

  it("serves trusted private viewer assets and proxies only its lease-bound metadata and RFB socket", async () => {
    const lease = "owned-fixture-lease-0123456789", target = "/api/desktop-viewer/vps/bot-1";
    let owned = true, allowed = true;
    const received: string[] = [];
    const harness = createServer((req, res) => {
      expect(req.headers.authorization).toBeUndefined(); expect(req.headers["x-fixture-device"]).toBe("device-1");
      expect(req.url).toBe(`${target}?botId=bot-1&controlLeaseId=${lease}&threadId=thread-1`);
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ password: "private-secret" }));
    }); servers.push(harness);
    const wss = new WebSocketServer({ noServer: true });
    harness.on("upgrade", (req, socket, head) => {
      sockets.push(socket);
      expect(req.url).toBe(`${target}/websockify?botId=bot-1&controlLeaseId=${lease}&threadId=thread-1`);
      expect(req.headers["x-fixture-device"]).toBe("device-1"); expect(req.headers.authorization).toBeUndefined();
      wss.handleUpgrade(req, socket, head, ws => { ws.send("RFB fixture ready"); ws.on("message", data => { received.push(data.toString()); ws.send(data); }); });
    });
    const relay = new CompanionViewerRelay({ checkIntervalMs: 25, checkControl: async () => owned, harness: { port: await listen(harness), headers: id => ({ "x-fixture-device": id }) } });
    const join = () => relay.rewriteJoinResponse("/api/bots/bot-1/computer/join", { socketPath: `${target}/websockify?botId=bot-1&controlLeaseId=${lease}&threadId=thread-1`, password: "must-not-cross-join" }, "device-1", lease, "thread-1", () => allowed) as { viewer: { id: string; basePath: string; metadataPath: string; socketPath: string }; joinUrl: string; password?: string };
    const first = join(), second = join();
    expect(first.password).toBeUndefined(); expect(first.viewer.id).not.toBe(second.viewer.id);
    const device = { id: "device-1", cloudDesktopAccess: true };
    const sidecar = createServer((req, res) => relay.handleHttp(req, res, device));
    sidecar.on("upgrade", (req, socket, head) => relay.handleUpgrade(req, socket, head, device)); servers.push(sidecar);
    const port = await listen(sidecar), origin = `http://127.0.0.1:${port}`;
    try {
      expect(await (await fetch(`${origin}${first.joinUrl}`)).text()).toContain("import RFB from './core/rfb.js'");
      const asset = await fetch(`${origin}${first.viewer.basePath}core/rfb.js`);
      expect(asset.status).toBe(200); expect(await asset.text()).toContain("class RFB");
      expect(await (await fetch(`${origin}${first.viewer.metadataPath}`)).json()).toEqual({ password: "private-secret" });
      expect((await fetch(`${origin}${first.viewer.basePath}core/package.json`)).status).toBe(404);
      const ws = new WebSocket(`ws://127.0.0.1:${port}${first.viewer.socketPath}`), ws2 = new WebSocket(`ws://127.0.0.1:${port}${second.viewer.socketPath}`);
      ws.on("error", () => {}); ws2.on("error", () => {});
      await Promise.all([once(ws, "open"), once(ws2, "open")]);
      const echoed = new Promise<string>(resolve => ws2.on("message", data => { if (data.toString() === "known keyboard bytes") resolve(data.toString()); })); ws2.send("known keyboard bytes");
      expect(await echoed).toBe("known keyboard bytes"); expect(received).toContain("known keyboard bytes");
      const oldClosed = once(ws, "close"); expect(await relay.closeHandle("device-1", "bot-1", first.viewer.id)).toBe(true); await oldClosed;
      expect(ws2.readyState).toBe(WebSocket.OPEN);
      expect(await relay.closeHandle("other-device", "bot-1", second.viewer.id)).toBe(false);
      const abandoned = join(), ws3 = new WebSocket(`ws://127.0.0.1:${port}${abandoned.viewer.socketPath}`); ws3.on("error", () => {}); await once(ws3, "open");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const dropped = once(ws3, "close"); ws3.close(); await dropped;
        await vi.advanceTimersByTimeAsync(15_000);
        expect((await fetch(`${origin}${abandoned.viewer.metadataPath}`)).status).toBe(404);
        expect(ws2.readyState).toBe(WebSocket.OPEN);
      } finally { vi.useRealTimers(); }
      const newClosed = once(ws2, "close"); owned = false; await newClosed;
      expect((await fetch(`${origin}${second.viewer.metadataPath}`)).status).toBe(404);
      allowed = false; expect(() => join()).toThrow("control lease");
    } finally { relay.closeAll(); wss.close(); }
  });

  it("rewrites only a generated loopback noVNC URL and keeps its password in the fragment", () => {
    const relay = new CompanionViewerRelay();
    const rewritten = relay.rewriteJoinResponse(
      "/api/bots/bot-1/computer/join",
      { joinUrl: "http://127.0.0.1:45678/vnc.html#autoconnect=true&password=viewer-secret" },
      "device-1",
    ) as { joinUrl: string };
    expect(rewritten.joinUrl).toMatch(/^\/vps-viewer\/[A-Za-z0-9_-]{32}\/vnc\.html#/);
    expect(rewritten.joinUrl).toContain("password=viewer-secret");
    expect(rewritten.joinUrl).toContain("path=vps-viewer%2F");
    expect(rewritten.joinUrl).not.toContain("127.0.0.1");

    expect(relay.rewriteJoinResponse(
      "/api/bots/bot-1/computer/join",
      { joinUrl: "http://203.0.113.8:6901/vnc.html#password=stolen" },
      "device-1",
    )).toEqual({ joinUrl: "http://203.0.113.8:6901/vnc.html#password=stolen" });

    expect(relay.rewriteJoinResponse(
      "/api/bots/bot-1/local-computer/run",
      { joinUrl: "http://127.0.0.1:45679/vnc.html#password=vm-secret" },
      "device-1",
    )).toEqual({ joinUrl: "http://127.0.0.1:45679/vnc.html#password=vm-secret" });
  });

  it("binds a Local VM viewer to its control lease, checks it only while a socket is open, and closes it once that lease lets go", async () => {
    const viewer = createServer();
    viewer.on("upgrade", (_req, socket) => {
      sockets.push(socket);
      socket.on("error", () => {});
      ready(socket);
    });
    servers.push(viewer);
    const vmJoin = { joinUrl: `http://127.0.0.1:${await listen(viewer)}/vnc.html#password=vm-secret` };
    // No lease, or nothing to check it with: never handed out.
    expect(() => new CompanionViewerRelay().rewriteJoinResponse(
      "/api/bots/bot-1/local-computer/join", vmJoin, "device-1", "phone-lease-0123456789",
    )).toThrow(/control lease/);

    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      let owned = true;
      const asked: string[] = [];
      const relay = new CompanionViewerRelay({
        checkIntervalMs: 1_000,
        checkControl: async (deviceId, botId, lease) => {
          asked.push(`${deviceId}/${botId}/${lease}`);
          return owned;
        },
      });
      expect(() => relay.rewriteJoinResponse("/api/bots/bot-1/local-computer/join", vmJoin, "device-1", null)).toThrow();
      expect(() => relay.rewriteJoinResponse("/api/bots/bot-1/local-computer/join", vmJoin, "device-1", "short")).toThrow();

      const vm = relay.rewriteJoinResponse(
        "/api/bots/bot-1/local-computer/join", vmJoin, "device-1", "phone-lease-0123456789",
      ) as { joinUrl: string };
      expect(vm.joinUrl).toMatch(/^\/vps-viewer\/[A-Za-z0-9_-]{32}\/vnc\.html#/);
      expect(vm.joinUrl).not.toContain("127.0.0.1");
      const sessionPath = vm.joinUrl.split("#")[0].replace(/\/vnc\.html$/, "");

      await vi.advanceTimersByTimeAsync(5_000);
      expect(asked).toEqual([]);

      const device = { id: "device-1", cloudDesktopAccess: true };
      const sidecar = createServer();
      sidecar.on("upgrade", (req, socket, head) => relay.handleUpgrade(req, socket, head, device));
      servers.push(sidecar);
      const sidecarPort = await listen(sidecar);
      const { client, response } = await openViewer(sidecarPort, `${sessionPath}/websockify`, "viewer-ready");
      expect(response).toContain("101 Switching Protocols");
      expect(asked).toEqual(["device-1/bot-1/phone-lease-0123456789"]);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(asked).toHaveLength(2);
      expect(client.destroyed).toBe(false);

      owned = false;
      const closed = once(client, "close");
      await vi.advanceTimersByTimeAsync(1_000);
      await closed;
      expect(asked).toHaveLength(3);
      // The session is gone: even a well-formed request for it is not found.
      expect((await openViewer(sidecarPort, `${sessionPath}/websockify`)).response).toContain("404 Not Found");
    } finally {
      vi.useRealTimers();
    }
  });

  /** A Local VM viewer behind the relay, asking `checkControl` about its lease; `upgrades` are the desktop's sockets and
   * `received` what reached it. The desktop answers once `answer` is called, or at once without `held`. */
  const localVmViewer = async (checkControl: ControlCheck, { held = false } = {}) => {
    const upgrades: Duplex[] = [];
    let received = "";
    let pending = Buffer.alloc(0);
    let answer = () => {};
    const viewer = createServer();
    viewer.on("upgrade", (_req, socket) => {
      upgrades.push(socket);
      sockets.push(socket);
      socket.on("error", () => {});
      socket.on("end", () => socket.end());
      socket.on("data", (chunk: Buffer) => { pending = Buffer.concat([pending, chunk]); while (pending.length >= 6 && pending.length >= 6 + (pending[1]! & 127)) { const length = pending[1]! & 127; received += pending.subarray(6, 6 + length).toString(); pending = pending.subarray(6 + length); } });
      answer = () => ready(socket);
      if (!held) answer();
    });
    servers.push(viewer);
    const relay = new CompanionViewerRelay({ checkIntervalMs: 1_000, checkControl });
    const vm = relay.rewriteJoinResponse(
      "/api/bots/bot-1/local-computer/join",
      { joinUrl: `http://127.0.0.1:${await listen(viewer)}/vnc.html#password=vm-secret` },
      "device-1",
      "phone-lease-0123456789",
    ) as { joinUrl: string };
    const path = `${vm.joinUrl.split("#")[0].replace(/\/vnc\.html$/, "")}/websockify`;
    const device = { id: "device-1", cloudDesktopAccess: true };
    const sidecar = createServer();
    sidecar.on("upgrade", (req, socket, head) => relay.handleUpgrade(req, socket, head, device));
    servers.push(sidecar);
    const port = await listen(sidecar);
    /** Opens the viewer, and once the desktop answers, hangs up and waits until the desktop's socket has closed too. */
    const visit = async () => {
      const { client, response } = await openViewer(port, path, "viewer-ready");
      expect(response).toContain("101 Switching Protocols");
      const closed = once(upgrades.at(-1)!, "close");
      client.destroy();
      await closed;
      await new Promise((resolve) => setTimeout(resolve, 50));
    };
    return { relay, path, port, upgrades, visit, received: () => received, answer: () => answer() };
  };
  const upgradeRequest = (path: string) => `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n`
    + "Sec-WebSocket-Key: dGVzdA==\r\nSec-WebSocket-Version: 13\r\n\r\n";

  it("refuses a reconnect to a Local VM viewer whose lease has let go, before reaching the desktop", async () => {
    let owned = true;
    const vm = await localVmViewer(async () => owned);
    await vm.visit();
    owned = false;
    expect((await openViewer(vm.port, vm.path)).response).toContain("404 Not Found");
    owned = true;
    expect((await openViewer(vm.port, vm.path)).response).toContain("404 Not Found");
    expect(vm.upgrades).toHaveLength(1);
  });

  it("refuses a reconnect whose lease check fails", async () => {
    let checks = 0;
    const vm = await localVmViewer(async () => {
      if (checks++) throw new Error("the harness did not answer");
      return true;
    });
    await vm.visit();
    const { client, response } = await openViewer(vm.port, vm.path);
    expect(response).toMatch(/^HTTP\/1\.1 404 /);
    expect(response).toContain("404 Not Found");
    expect(client.destroyed).toBe(true);
    expect(vm.upgrades).toHaveLength(1);
  });

  it("answers 502 and cleans up the socket when its lease check rejects", async () => {
    let unhandledRejection: unknown = null;
    const listener = (err: unknown) => { unhandledRejection = err; };
    process.on("unhandledRejection", listener);
    try {
      const rejectingCheck: ControlCheck = (() => ({
        catch: () => Promise.reject(new Error("lease check exploded")),
      })) as unknown as ControlCheck;
      const vm = await localVmViewer(rejectingCheck);
      const { client, response } = await openViewer(vm.port, vm.path);
      expect(response).toMatch(/^HTTP\/1\.1 502 /);
      expect(response).toContain("502 Bad Gateway");
      expect(response).toContain("viewer lease check failed");
      expect(client.destroyed).toBe(true);
      expect(unhandledRejection).toBeNull();
    } finally {
      process.off("unhandledRejection", listener);
    }
  });

  it("answers 502 and cleans up the socket when its lease check throws synchronously", async () => {
    const throwingCheck: ControlCheck = (() => { throw new Error("synchronous explosion"); }) as unknown as ControlCheck;
    const vm = await localVmViewer(throwingCheck);
    const { client, response } = await openViewer(vm.port, vm.path);
    expect(response).toContain("502 Bad Gateway");
    expect(response).toContain("viewer lease check failed");
    expect(client.destroyed).toBe(true);
  });

  it("refuses a viewer ended while its lease check was on its way, even when the lease still holds", async () => {
    const answers: Array<(owned: boolean) => void> = [];
    const vm = await localVmViewer(() => new Promise((resolve) => answers.push(resolve)));
    const opened = openViewer(vm.port, vm.path);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    vm.relay.close("device-1", "bot-1");
    answers[0]!(true);
    expect((await opened).response).toContain("404 Not Found");
    expect(vm.upgrades).toHaveLength(0);
  });

  it("never reaches the desktop for a phone that hung up while its lease check was on its way, and stops checking", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const answers: Array<(owned: boolean) => void> = [];
      const vm = await localVmViewer(() => new Promise((resolve) => answers.push(resolve)));
      const client = createConnection({ host: "127.0.0.1", port: vm.port });
      sockets.push(client);
      client.on("error", () => {});
      client.write(upgradeRequest(vm.path));
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      const closed = once(client, "close");
      client.destroy();
      await closed;
      await new Promise((resolve) => setTimeout(resolve, 50));
      answers[0]!(true);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await vi.advanceTimersByTimeAsync(3_000);
      expect(vm.upgrades).toHaveLength(0);
      expect(answers).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [65537, 0, false], [65535, 2, false], [65536, 0, true], [65535, 1, true],
  ] as const)("bounds upgrade bytes across head %i and subsequent %i bytes", async (head, extra, allowed) => {
    let release!: (value: boolean) => void;
    const pending = new Promise<boolean>(resolve => { release = resolve; });
    const vm = await localVmViewer(() => pending, { held: true });
    const stream = new Duplex({ read() {}, write(_chunk, _encoding, done) { done(); } });
    const request = { url: vm.path, method: "GET", headers: { upgrade: "websocket", "sec-websocket-key": "dGVzdA==", "sec-websocket-version": "13" } };
    try {
      vm.relay.handleUpgrade(request as unknown as IncomingMessage, stream, Buffer.alloc(head), { id: "device-1", cloudDesktopAccess: true });
      if (extra) stream.push(Buffer.alloc(extra));
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(stream.destroyed).toBe(!allowed);
      if (!allowed) expect(stream.listenerCount("data")).toBe(0);
      release(true);
      if (allowed) await vi.waitFor(() => expect(vm.upgrades).toHaveLength(1));
      else {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(vm.upgrades).toHaveLength(0);
      }
    } finally { stream.destroy(); release(false); await vm.relay.closeAll(); }
  });

  it("never reaches the desktop for a relayed phone stream that ended while its lease check was on its way", async () => {
    const answers: Array<(owned: boolean) => void> = [];
    const vm = await localVmViewer(() => new Promise((resolve) => answers.push(resolve)));
    const stream = new Duplex({ read() {}, write(_chunk, _encoding, done) { done(); } });
    const request = { url: vm.path, method: "GET", headers: { upgrade: "websocket", "sec-websocket-key": "dGVzdA==", "sec-websocket-version": "13" } };
    vm.relay.handleUpgrade(request as unknown as IncomingMessage, stream, Buffer.alloc(0), { id: "device-1", cloudDesktopAccess: true });
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    stream.push(null);
    await new Promise((resolve) => setTimeout(resolve, 50));
    answers[0]!(true);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(vm.upgrades).toHaveLength(0);
    expect(stream.destroyed).toBe(true);
  });

  it("delivers what the phone sent during its lease check and before the desktop answered, first and in order", async () => {
    const answers: Array<(owned: boolean) => void> = [];
    const vm = await localVmViewer(() => new Promise((resolve) => answers.push(resolve)), { held: true });
    const client = createConnection({ host: "127.0.0.1", port: vm.port });
    sockets.push(client);
    client.on("error", () => {});
    let response = "";
    client.setEncoding("utf8");
    client.on("data", (chunk) => { response += chunk; });
    client.write(Buffer.concat([Buffer.from(upgradeRequest(vm.path)), viewerFrame("one,", true)]));
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    client.write(viewerFrame("two,", true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    answers[0]!(true);
    await vi.waitFor(() => expect(vm.upgrades).toHaveLength(1));
    client.write(viewerFrame("three,", true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    vm.answer();
    await vi.waitFor(() => expect(response).toContain("viewer-ready"));
    client.write(viewerFrame("four", true));
    await vi.waitFor(() => expect(vm.received()).toBe("one,two,three,four"));
  });

  it("pins HTTP and WebSocket traffic to the session, device, and loopback viewer", async () => {
    let upgradedPath = "";
    const viewer = createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`asset:${req.url}`);
    });
    viewer.on("upgrade", (req, socket) => {
      sockets.push(socket);
      upgradedPath = req.url ?? "";
      socket.write(Buffer.concat([Buffer.from(
        "HTTP/1.1 101 Switching Protocols\r\n"
          + "Upgrade: websocket\r\n"
          + "Connection: Upgrade\r\n"
          + "Sec-WebSocket-Accept: test\r\n\r\n"), viewerFrame("viewer-ready")]));
    });
    servers.push(viewer);
    const viewerPort = await listen(viewer);

    const relay = new CompanionViewerRelay();
    const rewritten = relay.rewriteJoinResponse(
      "/api/bots/bot-1/computer/join",
      { joinUrl: `http://127.0.0.1:${viewerPort}/vnc.html#password=viewer-secret` },
      "device-1",
    ) as { joinUrl: string };
    const sessionPath = rewritten.joinUrl.split("#")[0];
    const sessionId = sessionPath.split("/")[2];
    const device = { id: "device-1", cloudDesktopAccess: true };

    const sidecar = createServer((req, res) => relay.handleHttp(req, res, device));
    sidecar.on("upgrade", (req, socket, head) => relay.handleUpgrade(req, socket, head, device));
    servers.push(sidecar);
    const sidecarPort = await listen(sidecar);

    const asset = await fetch(`http://127.0.0.1:${sidecarPort}${sessionPath}`);
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe("asset:/vnc.html");

    const wrongDevice = createServer((req, res) =>
      relay.handleHttp(req, res, { id: "device-2", cloudDesktopAccess: true }));
    servers.push(wrongDevice);
    const wrongPort = await listen(wrongDevice);
    expect((await fetch(`http://127.0.0.1:${wrongPort}${sessionPath}`)).status).toBe(404);

    let clientSocket: Socket | null = null;
    const received = await new Promise<string>((resolve, reject) => {
      clientSocket = createConnection({ host: "127.0.0.1", port: sidecarPort });
      sockets.push(clientSocket);
      let text = "";
      clientSocket.setEncoding("utf8");
      clientSocket.once("connect", () => clientSocket?.write(
        `GET /vps-viewer/${sessionId}/websockify HTTP/1.1\r\n`
          + `Host: 127.0.0.1:${sidecarPort}\r\n`
          + "Connection: Upgrade\r\n"
          + "Upgrade: websocket\r\n"
          + "Sec-WebSocket-Key: dGVzdA==\r\n"
          + "Sec-WebSocket-Version: 13\r\n\r\n",
      ));
      clientSocket.on("data", (chunk) => {
        text += chunk;
        if (text.includes("viewer-ready")) resolve(text);
      });
      clientSocket.once("error", reject);
      clientSocket.setTimeout(2_000, () => reject(new Error("viewer WebSocket timed out")));
    });
    expect(received).toContain("101 Switching Protocols");
    expect(received).toContain("viewer-ready");
    expect(upgradedPath).toBe("/websockify");

    const closed = new Promise<void>((resolve) => clientSocket?.once("close", () => resolve()));
    relay.closeDevice("device-1");
    await expect(Promise.race([
      closed,
      new Promise((_, reject) => setTimeout(() => reject(new Error("viewer WebSocket stayed open")), 2_000)),
    ])).resolves.toBeUndefined();
  });

  it("refuses viewer request targets that are not URLs", async () => {
    const relay = new CompanionViewerRelay();
    const rewritten = relay.rewriteJoinResponse(
      "/api/bots/bot-1/computer/join",
      { joinUrl: "http://127.0.0.1:45678/vnc.html" },
      "device-1",
    ) as { joinUrl: string };
    const sessionPath = rewritten.joinUrl.split("#")[0].replace(/\/vnc\.html$/, "");
    const device = { id: "device-1", cloudDesktopAccess: true };
    expect(relay.isViewerPath("//[")).toBe(false);

    const sidecar = createServer((req, res) => relay.handleHttp(req, res, device));
    sidecar.on("upgrade", (req, socket, head) => relay.handleUpgrade(req, socket, head, device));
    servers.push(sidecar);
    const sidecarPort = await listen(sidecar);
    expect((await fetch(`http://127.0.0.1:${sidecarPort}${sessionPath}//[`)).status).toBe(404);

    const { response } = await openViewer(sidecarPort, `${sessionPath}//[`);
    expect(response).toMatch(/^HTTP\/1\.1 404 /);
  });

  it("survives a reset on either end of a viewer WebSocket and closes the other end", async () => {
    for (const reset of ["phone", "viewer"] as const) {
      const { relay, sessionPath, sidecarPort, upstream } = await viewerFixture();
      const { client } = await openViewer(sidecarPort, `${sessionPath}/websockify`, "viewer-ready");
      const viewerSocket = await upstream;
      const survivor = reset === "phone" ? viewerSocket : client;
      // The viewer's server socket is half-open by default: its peer going away shows as `end`.
      const closed = Promise.race([once(survivor, "end"), once(survivor, "close")]);
      (reset === "phone" ? client : viewerSocket as Socket).resetAndDestroy();
      await expect(Promise.race([
        closed,
        new Promise((_, fail) => setTimeout(() => fail(new Error(`${reset} reset left the other end open`)), 2_000)),
      ])).resolves.toBeDefined();
      relay.closeAll();
    }
  });

  it("closes every viewer WebSocket at shutdown so the listener can close", async () => {
    const { relay, sessionPath, sidecar, sidecarPort } = await viewerFixture();
    const { client } = await openViewer(sidecarPort, `${sessionPath}/websockify`, "viewer-ready");
    const pending = createConnection({ host: "127.0.0.1", port: sidecarPort });
    sockets.push(pending);
    pending.on("error", () => {});
    pending.write(
      "GET /vps-viewer/abcdefghijklmnopqrstuvwxyz012345/websockify HTTP/1.1\r\n"
        + "Host: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
    );
    await once(pending, "data");
    const clientClosed = once(client, "close");
    const listenerClosed = new Promise<void>((resolve) => {
      sidecar.closeAllConnections();
      relay.closeAll();
      sidecar.close(() => resolve());
    });
    servers.splice(servers.indexOf(sidecar), 1);
    await expect(Promise.race([
      Promise.all([listenerClosed, clientClosed]),
      new Promise((_, fail) => setTimeout(() => fail(new Error("a viewer WebSocket kept the listener open")), 2_000)),
    ])).resolves.toBeDefined();
  });

  it("closes a viewer removed while its upstream WebSocket handshake is pending", async () => {
    let handshakeStarted: (() => void) | undefined;
    const handshake = new Promise<void>((resolve) => {
      handshakeStarted = resolve;
    });
    const viewer = createServer();
    viewer.on("upgrade", (_req, socket) => {
      sockets.push(socket);
      handshakeStarted?.();
      // Deliberately leave the handshake unanswered until the device is
      // removed. A late 101 must never resurrect this session.
    });
    servers.push(viewer);
    const viewerPort = await listen(viewer);

    const relay = new CompanionViewerRelay();
    const rewritten = relay.rewriteJoinResponse(
      "/api/bots/bot-1/computer/join",
      { joinUrl: `http://127.0.0.1:${viewerPort}/vnc.html` },
      "device-1",
    ) as { joinUrl: string };
    const sessionId = rewritten.joinUrl.split("/")[2];
    const sidecar = createServer();
    sidecar.on("upgrade", (req, socket, head) => relay.handleUpgrade(
      req,
      socket,
      head,
      { id: "device-1", cloudDesktopAccess: true },
    ));
    servers.push(sidecar);
    const sidecarPort = await listen(sidecar);

    const client = createConnection({ host: "127.0.0.1", port: sidecarPort });
    sockets.push(client);
    let response = "";
    client.setEncoding("utf8");
    client.on("data", (chunk) => {
      response += chunk;
    });
    client.once("connect", () => client.write(
      `GET /vps-viewer/${sessionId}/websockify HTTP/1.1\r\n`
        + `Host: 127.0.0.1:${sidecarPort}\r\n`
        + "Connection: Upgrade\r\n"
        + "Upgrade: websocket\r\n"
        + "Sec-WebSocket-Key: dGVzdA==\r\n"
        + "Sec-WebSocket-Version: 13\r\n\r\n",
    ));
    await handshake;
    const closed = new Promise<void>((resolve) => client.once("close", () => resolve()));
    relay.closeDevice("device-1");
    await expect(Promise.race([
      closed,
      new Promise((_, reject) => setTimeout(() => reject(new Error("pending viewer stayed open")), 2_000)),
    ])).resolves.toBeUndefined();
    expect(response).not.toContain("101 Switching Protocols");
  });

  it("closes a Local VM viewer fail-closed when its periodic lease check throws or rejects", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let unhandledRejection: unknown = null;
    const listener = (err: unknown) => { unhandledRejection = err; };
    process.on("unhandledRejection", listener);
    try {
      for (const mode of ["reject", "throw"] as const) {
        let checks = 0;
        const vm = await localVmViewer((() => {
          if (checks++ === 0) return Promise.resolve(true);
          if (mode === "throw") throw new Error("periodic sync explosion");
          return { catch: () => Promise.reject(new Error("periodic async explosion")) };
        }) as unknown as ControlCheck);
        const { client, response } = await openViewer(vm.port, vm.path, "viewer-ready");
        expect(response).toContain("101 Switching Protocols");
        const closed = once(client, "close");
        await vi.advanceTimersByTimeAsync(1_000);
        await closed;
        expect((await openViewer(vm.port, vm.path)).response).toContain("404 Not Found");
      }
      expect(unhandledRejection).toBeNull();
    } finally {
      process.off("unhandledRejection", listener);
      vi.useRealTimers();
    }
  });

  it("keeps all 64 active sessions accessible and ignores unauthenticated lookups when full", async () => {
    const viewer = createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`asset:${req.url}`);
    });
    servers.push(viewer);
    const viewerPort = await listen(viewer);
    const relay = new CompanionViewerRelay();
    const device = { id: "device-1", cloudDesktopAccess: true };
    const sidecar = createServer((req, res) => {
      if (req.url === "/unauth") return relay.handleHttp(req, res, null);
      if (req.url === "/denied") return relay.handleHttp(req, res, { id: "device-2", cloudDesktopAccess: false });
      return relay.handleHttp(req, res, device);
    });
    servers.push(sidecar);
    const sidecarPort = await listen(sidecar);

    const paths: string[] = [];
    for (let i = 0; i < 64; i++) {
      const rewritten = relay.rewriteJoinResponse(
        `/api/bots/bot-${i}/computer/join`,
        { joinUrl: `http://127.0.0.1:${viewerPort}/vnc.html` },
        "device-1",
      ) as { joinUrl: string };
      paths.push(rewritten.joinUrl.split("#")[0]);
    }

    expect((await fetch(`http://127.0.0.1:${sidecarPort}/unauth`)).status).toBe(401);
    expect((await fetch(`http://127.0.0.1:${sidecarPort}/denied`)).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${sidecarPort}${paths[0]}`)).status).toBe(200);

    const extra = relay.rewriteJoinResponse(
      "/api/bots/bot-64/computer/join",
      { joinUrl: `http://127.0.0.1:${viewerPort}/vnc.html` },
      "device-1",
    ) as { joinUrl: string };
    expect((await fetch(`http://127.0.0.1:${sidecarPort}${paths[0]}`)).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${sidecarPort}${extra.joinUrl.split("#")[0]}`)).status).toBe(200);
  });
});
