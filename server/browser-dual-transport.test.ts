import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect, createServer as createNetServer, type Socket } from "node:net";
import { Duplex, Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";

import {
  openObscuraHydrationTransport, openQutebrowserExportTransport,
  PrivateBrowserCdpCommandError, type PrivateBrowserCdpEndpoint, type PrivateBrowserCdpOptions,
} from "./browser-dual-transport.ts";
import { ObscuraHydrationCdp } from "./browser/auth-vault.ts";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

type Request = { id: number; method: string; params: Record<string, unknown>; sessionId?: string };
function endpoint(backend: "qutebrowser" | "obscura" = "qutebrowser"): PrivateBrowserCdpEndpoint {
  return { backend, namespace: backend, connectionId: "owned-generation-1", guestLoopbackPort: 35191, devtoolsPath: "/devtools/page/owned-target", assertCurrent() {} };
}
async function peer() {
  const server = createServer();
  const wss = new WebSocketServer({ server, perMessageDeflate: false });
  const sockets = new Set<Socket>();
  const messages: Request[] = [];
  const connections: WebSocket[] = [];
  server.on("connection", (socket) => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
  wss.on("connection", (socket) => {
    connections.push(socket);
    socket.on("error", () => {});
    socket.on("message", (data) => messages.push(JSON.parse(data.toString()) as Request));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected private fixture TCP address");
  cleanup.push(async () => {
    for (const socket of connections) socket.terminate();
    for (const socket of sockets) socket.destroy();
    await Promise.all([new Promise<void>((resolve) => wss.close(() => resolve())), new Promise<void>((resolve) => server.close(() => resolve()))]);
  });
  const stream = connect({ host: "127.0.0.1", port: address.port });
  await once(stream, "connect");
  return { server, stream, wss, connections, messages };
}
async function fixture(options: Partial<PrivateBrowserCdpOptions> = {}) {
  const p = await peer();
  const connected = once(p.wss, "connection");
  const connection = await openQutebrowserExportTransport({ stream: p.stream, endpoint: endpoint(), ...options });
  cleanup.push(() => connection.close());
  const [socket] = await connected as [WebSocket];
  return { ...p, socket, connection };
}
function receive(socket: WebSocket): Promise<Request> {
  return once(socket, "message").then(([data]) => JSON.parse(data.toString()) as Request);
}
function reply(socket: WebSocket, request: Request, result: Record<string, unknown>) {
  socket.send(JSON.stringify({ id: request.id, result, ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }) }));
}
async function roundTrip(socket: WebSocket, send: () => Promise<Record<string, unknown>>, result: Record<string, unknown>) {
  const incoming = receive(socket);
  const pending = send();
  reply(socket, await incoming, result);
  return pending;
}

describe("private native CDP byte transport", () => {
  it("uses only the supplied authenticated byte channel, with exact guest endpoint and no Origin", async () => {
    const p = await peer();
    const upgraded = once(p.server, "upgrade");
    const connected = once(p.wss, "connection");
    const c = await openQutebrowserExportTransport({ stream: p.stream, endpoint: endpoint() });
    cleanup.push(() => c.close());
    const [request] = await upgraded;
    const [socket] = await connected as [WebSocket];
    expect(request.url).toBe("/devtools/page/owned-target");
    expect(request.headers.host).toBe("127.0.0.1:35191");
    expect(request.headers.origin).toBeUndefined();
    expect(request.headers["sec-websocket-extensions"]).toBeUndefined();
    expect(c.connectionId).toBe("owned-generation-1");
    expect(Object.isFrozen(c)).toBe(true);
    expect(Object.isFrozen(c.client)).toBe(true);
    expect(await roundTrip(socket, () => c.client.send("Target.getTargetInfo"), { targetInfo: { targetId: "owned-target" } })).toEqual({ targetInfo: { targetId: "owned-target" } });
    expect(p.connections).toHaveLength(1);
  });

  it("puts flattened sessionId on the envelope and preserves legitimate detach params.sessionId", async () => {
    const { socket, connection } = await fixture();
    const attached = receive(socket);
    const evaluated = connection.client.send("Runtime.evaluate", { expression: "location.origin", returnByValue: true }, "attached-session");
    const request = await attached;
    expect(request).toEqual({ id: 1, method: "Runtime.evaluate", params: { expression: "location.origin", returnByValue: true }, sessionId: "attached-session" });
    reply(socket, request, { result: { value: "https://fixture.openbot.test" } });
    await expect(evaluated).resolves.toEqual({ result: { value: "https://fixture.openbot.test" } });
    const detached = receive(socket);
    const closing = connection.client.send("Target.detachFromTarget", { sessionId: "attached-session" });
    const detach = await detached;
    expect(detach.params).toEqual({ sessionId: "attached-session" });
    expect(detach.sessionId).toBeUndefined();
    reply(socket, detach, {});
    await closing;
  });

  it("handles actual fragmented frames, events and out-of-order responses without mixing requests", async () => {
    const { socket, connection } = await fixture();
    const firstReceived = receive(socket);
    const first = connection.client.send("Target.getTargets");
    const a = await firstReceived;
    const secondReceived = receive(socket);
    const second = connection.client.send("Network.getAllCookies");
    const b = await secondReceived;
    socket.send(JSON.stringify({ method: "Target.targetCreated", params: { targetInfo: { targetId: "event-target" } } }));
    reply(socket, b, { cookies: [] });
    const text = JSON.stringify({ id: a.id, result: { targetInfos: [{ targetId: "first-target" }] } });
    socket.send(text.slice(0, 17), { fin: false });
    socket.send(text.slice(17), { fin: true });
    await expect(second).resolves.toEqual({ cookies: [] });
    await expect(first).resolves.toEqual({ targetInfos: [{ targetId: "first-target" }] });
  });

  it("keeps definite protocol refusals usable and never exposes browser error details", async () => {
    const { socket, connection } = await fixture();
    const incoming = receive(socket);
    const response = connection.client.send("Target.attachToTarget", { targetId: "gone-target", flatten: true });
    const request = await incoming;
    socket.send(JSON.stringify({ id: request.id, error: { code: -32000, message: "sensitive synthetic cookie value", data: "sensitive token" } }));
    await expect(response).rejects.toBeInstanceOf(PrivateBrowserCdpCommandError);
    await expect(response).rejects.toMatchObject({ code: -32000, message: "The private browser refused the CDP command." });
    connection.assertCurrent();
    expect(await roundTrip(socket, () => connection.client.send("Target.getTargets"), { targetInfos: [] })).toEqual({ targetInfos: [] });
  });

  it.each([
    ["malformed JSON", () => "{"],
    ["array", () => "[]"],
    ["unknown response identity", () => JSON.stringify({ id: 999, result: {} })],
    ["ambiguous result/error", (id: number) => JSON.stringify({ id, result: {}, error: { code: -1, message: "private" } })],
    ["nonobject result", (id: number) => JSON.stringify({ id, result: [] })],
    ["invalid error code", (id: number) => JSON.stringify({ id, error: { code: "bad", message: "private" } })],
    ["wrong flattened session", (id: number) => JSON.stringify({ id, result: {}, sessionId: "foreign-session" })],
    ["invalid event", () => JSON.stringify({ method: "Target.targetCreated", params: [] })],
  ])("invalidates every pending request and future use after %s", async (_name, text) => {
    const { socket, stream, connection, connections } = await fixture();
    const incoming = receive(socket);
    const a = connection.client.send("Target.getTargets");
    const request = await incoming;
    const b = connection.client.send("Network.getAllCookies");
    const results = Promise.allSettled([a, b]);
    socket.send(text(request.id));
    expect((await results).map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(() => connection.assertCurrent()).toThrow("invalid CDP message");
    await expect(connection.client.send("Target.getTargets")).rejects.toMatchObject({ code: "EPROTO" });
    expect(stream.destroyed).toBe(true);
    expect(connections).toHaveLength(1);
  });

  it("rejects binary messages and closes an oversized actual WebSocket frame", async () => {
    for (const kind of ["binary", "oversized"] as const) {
      const { socket, stream, connection } = await fixture({ maxMessageBytes: 128 });
      const incoming = receive(socket);
      const response = connection.client.send("Target.getTargets");
      await incoming;
      if (kind === "binary") socket.send(Buffer.from("{}"));
      else socket.send(JSON.stringify({ method: "Target.changed", params: { data: "x".repeat(512) } }));
      await expect(response).rejects.toBeInstanceOf(Error);
      expect(stream.destroyed).toBe(true);
    }
  });

  it("bounds dispatched requests without dropping or replaying existing work", async () => {
    const { socket, messages, connection } = await fixture({ maxPending: 1 });
    const incoming = receive(socket);
    const pending = connection.client.send("Target.getTargets");
    const request = await incoming;
    await expect(connection.client.send("Network.getAllCookies")).rejects.toMatchObject({ code: "EBUSY" });
    expect(messages).toHaveLength(1);
    reply(socket, request, { targetInfos: [] });
    await pending;
    await roundTrip(socket, () => connection.client.send("Target.getTargets"), {});
  });

  it.each(["serialization", "authorization"] as const)("bounds requests after reentrant %s without dispatching or replaying the refused command", async (stage) => {
    let nested: Promise<Record<string, unknown>> | undefined;
    let dispatchNested: (() => void) | undefined;
    const { socket, messages, connection } = await fixture({
      maxPending: 1,
      endpoint: { ...endpoint(), assertCurrent() { const dispatch = dispatchNested; dispatchNested = undefined; dispatch?.(); } },
    });
    const dispatch = () => { nested = connection.client.send("Target.getTargets"); };
    const incoming = receive(socket);
    await expect(connection.client.send("Runtime.evaluate", {
      toJSON() { if (stage === "serialization") dispatch(); else dispatchNested = dispatch; return { expression: "location.origin" }; },
    })).rejects.toMatchObject({ code: "EBUSY" });
    const request = await incoming;
    expect(request.method).toBe("Target.getTargets");
    expect(nested).toBeDefined();
    expect(messages).toEqual([request]);
    reply(socket, request, { targetInfos: [] });
    await expect(nested).resolves.toEqual({ targetInfos: [] });
    await roundTrip(socket, () => connection.client.send("Target.getTargetInfo"), {});
    expect(messages.map((message) => message.method)).toEqual(["Target.getTargets", "Target.getTargetInfo"]);
  });

  it("refuses invalid or oversized outgoing values before dispatch, retaining the original connection", async () => {
    const { socket, messages, connection } = await fixture({ maxMessageBytes: 256 });
    const circular: Record<string, unknown> = {}; circular.self = circular;
    for (const send of [
      () => connection.client.send("bad\nmethod"),
      () => connection.client.send("Runtime.evaluate", {}, "bad session"),
      () => connection.client.send("Runtime.evaluate", circular),
      () => connection.client.send("Runtime.evaluate", { expression: "x".repeat(300) }),
    ]) await expect(send()).rejects.toBeInstanceOf(Error);
    expect(messages).toHaveLength(0);
    await roundTrip(socket, () => connection.client.send("Target.getTargets"), {});
  });

  it("captures the original validator receiver and endpoint scalars before asynchronous work", async () => {
    const p = await peer();
    const authority = { ...endpoint(), current: true, assertCurrent() { if (!this.current) throw new Error("private reason"); } };
    const connected = once(p.wss, "connection");
    const opening = openQutebrowserExportTransport({ stream: p.stream, endpoint: authority });
    authority.connectionId = "replacement";
    authority.devtoolsPath = "/devtools/page/replacement";
    authority.assertCurrent = () => {};
    const connection = await opening;
    cleanup.push(() => connection.close());
    const [socket] = await connected as [WebSocket];
    expect(connection.connectionId).toBe("owned-generation-1");
    const incoming = receive(socket);
    const pending = connection.client.send("Target.getTargets");
    const request = await incoming;
    authority.current = false;
    reply(socket, request, {});
    await expect(pending).rejects.toMatchObject({ code: "ESTALE" });
    expect(() => connection.assertCurrent()).toThrow("authorization is no longer current");
  });

  it("fails closed on revocation during command serialization", async () => {
    const authority = { ...endpoint(), current: true, assertCurrent() { if (!this.current) throw new Error("private"); } };
    const { messages, connection } = await fixture({ endpoint: authority });
    const params = { toJSON() { authority.current = false; return {}; } };
    await expect(connection.client.send("Target.getTargets", params)).rejects.toMatchObject({ code: "ESTALE" });
    expect(messages).toHaveLength(0);
  });

  it("cancellation after dispatch rejects all work, closes exactly once and never reconnects", async () => {
    const controller = new AbortController();
    let closes = 0;
    const { socket, stream, connections, connection } = await fixture({ signal: controller.signal, closeOwned() { closes++; } });
    const incoming = receive(socket);
    const a = connection.client.send("Target.attachToTarget", { targetId: "owned-target", flatten: true });
    await incoming;
    const b = connection.client.send("Network.getAllCookies");
    const results = Promise.allSettled([a, b]);
    controller.abort("sensitive reason must not be included");
    expect((await results).map((r) => r.status)).toEqual(["rejected", "rejected"]);
    await expect(connection.client.send("Target.getTargets")).rejects.toMatchObject({ code: "ECANCELED" });
    expect(await connection.close()).toBe(true);
    expect(await connection.close()).toBe(true);
    expect(closes).toBe(1);
    expect(stream.destroyed).toBe(true);
    expect(connections).toHaveLength(1);
  });

  it("invalidates a response-lost attachment at the absolute deadline and never sends another RPC", async () => {
    const { socket, stream, messages, connection } = await fixture({ requestTimeoutMs: 40 });
    const incoming = receive(socket);
    const a = connection.client.send("Target.attachToTarget", { targetId: "owned-target", flatten: true });
    expect((await incoming).method).toBe("Target.attachToTarget");
    const b = connection.client.send("Network.getAllCookies");
    const result = await Promise.allSettled([a, b]);
    expect(result.map((r) => r.status === "rejected" && r.reason.code)).toEqual(["ETIMEDOUT", "ETIMEDOUT"]);
    const sent = messages.length;
    await expect(connection.client.send("Target.getTargets")).rejects.toMatchObject({ code: "ETIMEDOUT" });
    expect(messages).toHaveLength(sent);
    expect(stream.destroyed).toBe(true);
  });

  it("destroys the original byte channel and rejects pending work after EOF", async () => {
    const { socket, stream, connection } = await fixture();
    const incoming = receive(socket);
    const response = connection.client.send("Target.getTargets");
    await incoming;
    socket.terminate();
    await expect(response).rejects.toMatchObject({ code: "ECONNRESET" });
    expect(stream.destroyed).toBe(true);
    await expect(connection.client.send("Target.getTargets")).rejects.toBeInstanceOf(Error);
  });

  it("reports bounded owned cleanup failure honestly without keeping the stream usable", async () => {
    for (const closeOwned of [() => Promise.reject(new Error("private")), () => new Promise<void>(() => {})]) {
      const { connection, stream } = await fixture({ closeOwned, cleanupTimeoutMs: 30 });
      expect(await connection.close()).toBe(false);
      expect(stream.destroyed).toBe(true);
      expect(await connection.close()).toBe(false);
    }
  });

  it("exposes only the frozen restricted hydration capability for Obscura", async () => {
    const p = await peer();
    const connected = once(p.wss, "connection");
    const connection = await openObscuraHydrationTransport({ stream: p.stream, endpoint: endpoint("obscura") });
    cleanup.push(() => connection.close());
    const [socket] = await connected as [WebSocket];
    expect(connection.client).toBeInstanceOf(ObscuraHydrationCdp);
    const target = connection.client.forTarget("https://fixture.openbot.test/path");
    for (const method of ["Network.getAllCookies", "Target.getTargets", "Network.setExtraHTTPHeaders", "Runtime.enable"]) await expect(target.send(method)).rejects.toBeInstanceOf(Error);
    expect(p.messages).toHaveLength(0);
    await roundTrip(socket, () => target.send("Network.enable"), {});
    await expect(target.send("Network.getCookies", { urls: ["https://foreign.openbot.test/"] })).rejects.toBeInstanceOf(Error);
  });

  it.each([
    { endpoint: { ...endpoint(), backend: "obscura", namespace: "obscura" } },
    { endpoint: { ...endpoint(), namespace: "obscura" } },
    { endpoint: { ...endpoint(), guestLoopbackPort: 0 } },
    { endpoint: { ...endpoint(), guestLoopbackPort: 65536 } },
    { endpoint: { ...endpoint(), devtoolsPath: "/devtools/page/owned?secret=bad" } },
    { endpoint: { ...endpoint(), devtoolsPath: "ws://public.test/devtools/page/owned" } },
    ...[".", "..", "%2e", "%2E", ".%2e", "%2e.", "%2e%2e"].flatMap((target) =>
      ["page", "browser"].map((kind) => ({ endpoint: { ...endpoint(), devtoolsPath: `/devtools/${kind}/${target}` } }))),
    { endpoint: { ...endpoint(), connectionId: "bad identity" } },
    { endpoint: { ...endpoint(), assertCurrent: async () => {} } },
    { maxPending: 0 }, { maxMessageBytes: 16 * 1024 * 1024 + 1 }, { requestTimeoutMs: Infinity },
  ] as Array<Partial<PrivateBrowserCdpOptions>>)("refuses invalid configuration and destroys only its supplied stream %#", async (options) => {
    const p = await peer();
    let closed = 0;
    let upgrades = 0;
    p.server.on("upgrade", () => { upgrades++; });
    await expect(openQutebrowserExportTransport({ stream: p.stream, endpoint: endpoint(), closeOwned() { closed++; }, ...options })).rejects.toBeInstanceOf(Error);
    expect(p.stream.destroyed).toBe(true);
    expect(closed).toBe(1);
    expect(p.messages).toHaveLength(0);
    expect(p.connections).toHaveLength(0);
    expect(upgrades).toBe(0);
  });

  it("cleans only captured original resources if authorization rebinds options before throwing", async () => {
    const original = await peer(), unrelated = await peer();
    let originalClosed = 0, unrelatedClosed = 0;
    const options: PrivateBrowserCdpOptions = {
      stream: original.stream, endpoint: endpoint(), cleanupTimeoutMs: 100,
      closeOwned() { expect(this).toBe(options); originalClosed++; },
    };
    const rebound = options as { stream: Duplex; closeOwned: () => void; endpoint: PrivateBrowserCdpEndpoint; cleanupTimeoutMs: number };
    rebound.endpoint = { ...endpoint(), assertCurrent() {
      rebound.stream = unrelated.stream;
      rebound.closeOwned = () => { unrelatedClosed++; };
      rebound.cleanupTimeoutMs = 1;
      throw new Error("revoked");
    } };
    await expect(openQutebrowserExportTransport(options)).rejects.toMatchObject({ code: "ESTALE", message: "Private browser authorization is no longer current." });
    expect(original.stream.destroyed).toBe(true);
    expect(unrelated.stream.destroyed).toBe(false);
    expect(originalClosed).toBe(1);
    expect(unrelatedClosed).toBe(0);
  });

  it("bounds an unanswered real HTTP upgrade and cleans its original channel", async () => {
    const server = createNetServer();
    const sockets = new Set<Socket>();
    server.on("connection", (socket) => { sockets.add(socket); socket.on("error", () => {}); socket.on("data", () => {}); });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    cleanup.push(async () => { for (const socket of sockets) socket.destroy(); await new Promise<void>((resolve) => server.close(() => resolve())); });
    const address = server.address(); if (!address || typeof address === "string") throw new Error("Expected TCP address");
    const stream = connect({ host: "127.0.0.1", port: address.port }); await once(stream, "connect");
    await expect(openQutebrowserExportTransport({ stream, endpoint: endpoint(), handshakeTimeoutMs: 30 })).rejects.toBeInstanceOf(Error);
    expect(stream.destroyed).toBe(true);
  });
});

const childSource = String.raw`
const {Duplex}=require('node:stream');
const {IncomingMessage}=require('node:http');
const {WebSocketServer}=require('ws');
const channel=Duplex.from({readable:process.stdin,writable:process.stdout});
const server=new WebSocketServer({noServer:true,perMessageDeflate:false});
let bytes=Buffer.alloc(0);
function handshake(chunk){
 bytes=Buffer.concat([bytes,chunk]);const end=bytes.indexOf('\r\n\r\n');if(end<0)return;
 channel.off('data',handshake);const lines=bytes.subarray(0,end).toString().split('\r\n');
 const request=new IncomingMessage(channel);const[first]=lines;[request.method,request.url]=first.split(' ');request.headers={};
 for(const line of lines.slice(1)){const i=line.indexOf(':');request.headers[line.slice(0,i).toLowerCase()]=line.slice(i+1).trim();}
 server.handleUpgrade(request,channel,bytes.subarray(end+4),socket=>{
  socket.on('error',()=>{});socket.on('message',data=>{const r=JSON.parse(data.toString());socket.send(JSON.stringify({id:r.id,result:{received:r},...(r.sessionId?{sessionId:r.sessionId}:{})}));});
 });
}
channel.on('data',handshake);process.stdin.on('end',()=>process.exit(0));
`;

it("runs the production WebSocket/CDP transport over actual child stdin/stdout without a TCP listener", async () => {
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, ["-e", childSource], {
    cwd: fileURLToPath(new URL("..", import.meta.url)), env: {}, stdio: ["pipe", "pipe", "pipe"], shell: false,
  });
  const exited = once(child, "exit");
  const errors: Buffer[] = []; child.stderr.on("data", (data: Buffer) => errors.push(data));
  cleanup.push(async () => {
    if (child.exitCode === null) child.kill();
    await exited;
  });
  const stream = Duplex.from({ readable: Readable.toWeb(child.stdout), writable: Writable.toWeb(child.stdin) });
  const connection = await openQutebrowserExportTransport({ stream, endpoint: endpoint(), closeOwned: async () => { child.stdin.end(); await exited; } });
  cleanup.push(() => connection.close());
  expect(await connection.client.send("Target.getTargetInfo", {}, "attached-session")).toEqual({ received: { id: 1, method: "Target.getTargetInfo", params: {}, sessionId: "attached-session" } });
  expect(await connection.close()).toBe(true);
  expect((await exited)[0]).toBe(0);
  expect(Buffer.concat(errors).toString()).toBe("");
});
