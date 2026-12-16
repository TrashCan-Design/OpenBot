import { createServer, connect, type Socket, type Server } from "node:net";
import { once } from "node:events";
import { PassThrough, Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { localDesktopTarget, localVmViewerStatus, openPrivateDesktopViewer, type PrivateDesktopStream } from "./desktop-viewer-targets.ts";

import { perBotLocalVmTarget, type ContainerComputerStatus } from "./container-computer.ts";

const endpoints: Array<{ close(): Promise<void> }> = [], sockets: Socket[] = [], servers: Server[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(endpoints.splice(0).map((endpoint) => endpoint.close()));
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});
function pair(): PrivateDesktopStream {
  const stream = new PassThrough();
  return { stream, close: vi.fn(async () => { stream.destroy(); }) };
}
async function client(port: number) { const socket = connect({ host: "127.0.0.1", port }); socket.on("error", () => {}); sockets.push(socket); await once(socket, "connect"); return socket; }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }

describe("private desktop target status", () => {
  it("returns the app-owned viewer route for a ready private guest without a published port", () => {
    const target = perBotLocalVmTarget("fixture", "/tmp/private-target");
    const status = { target_key: target.key, viewer_url: "", viewer_port: null, managed: true, imageMatches: true, network: "loopback" as const, security: "hardened" as const, persistence: "durable" as const, container: "running" as const };
    const result = localVmViewerStatus(status, { kind: "loopback", scopes: ["admin", "client"] });
    expect(result.viewer_url).toMatch(/^\/desktop-viewer#target=local%2Fbot-/);
    expect(localVmViewerStatus({ ...status, container: "stopped" }, { kind: "loopback", scopes: ["admin", "client"] }).viewer_url).toBe("");
  });
  it("refuses an unsafe private status before attempting guest inspection or exec", async () => {
    const target = perBotLocalVmTarget("fixture", "/tmp/private-target"), touch = vi.fn();
    const desktop = localDesktopTarget(target, { status: async () => ({ viewer_port: null, managed: false } as ContainerComputerStatus), touch });
    await expect(desktop.resolve()).rejects.toThrow(/unavailable/); expect(touch).not.toHaveBeenCalled();
  });
});

describe("private guest desktop endpoints", () => {
  it("listens only on loopback, opens no guest stream until a retained viewer connects, and forwards real bytes", async () => {
    const echo = createServer((socket) => { sockets.push(socket); socket.on("error", () => {}); socket.pipe(socket); }); servers.push(echo);
    await new Promise<void>((resolve) => echo.listen(0, "127.0.0.1", resolve));
    const address = echo.address(); if (!address || typeof address === "string") throw new Error("fixture listener missing");
    const close = vi.fn(), open = vi.fn(async () => {
      const remote = await client(address.port);
      return { stream: remote, close: async () => { close(); remote.destroy(); } };
    });
    const endpoint = await openPrivateDesktopViewer({ assertCurrent() {}, password: "fixture-password", open }); endpoints.push(endpoint);
    expect(endpoint.port).toBeGreaterThan(0); expect(open).not.toHaveBeenCalled();
    const release = endpoint.retain!(), socket = await client(endpoint.port);
    const received = once(socket, "data"); socket.write("GET /websockify HTTP/1.1\r\n\r\n");
    expect((await received)[0].toString()).toBe("GET /websockify HTTP/1.1\r\n\r\n");
    expect(open).toHaveBeenCalledOnce(); const closed = once(socket, "close"); release(); await closed; await endpoint.close();
    expect(close).toHaveBeenCalledOnce(); expect(endpoint.live!()).toBe(false);
  });
  it("refuses unauthenticated loopback connections without spawning a guest process", async () => {
    const open = vi.fn(async () => pair());
    const endpoint = await openPrivateDesktopViewer({ assertCurrent() {}, open, password: null }); endpoints.push(endpoint);
    const socket = await client(endpoint.port); await once(socket, "close");
    expect(open).not.toHaveBeenCalled();
  });
  it("retires unused metadata endpoints after their admission deadline", async () => {
    const endpoint = await openPrivateDesktopViewer({ assertCurrent() {}, open: async () => pair(), password: null, admissionMs: 10 }); endpoints.push(endpoint);
    await vi.waitFor(() => expect(endpoint.live!()).toBe(false));
    expect(endpoint.password).toBeNull();
  });
  it("rechecks physical authority before opening and refuses a retired generation", async () => {
    let current = true; const open = vi.fn(async () => pair());
    const endpoint = await openPrivateDesktopViewer({ assertCurrent() { if (!current) throw new Error("retired"); }, open, password: null }); endpoints.push(endpoint);
    endpoint.retain!(); current = false;
    const socket = await client(endpoint.port); await once(socket, "close");
    expect(open).not.toHaveBeenCalled(); expect(endpoint.live!()).toBe(false);
  });
  it("aborts an in-flight opening and waits for its own late stream to close", async () => {
    const opened = deferred<PrivateDesktopStream>(), entered = deferred<AbortSignal>(), late = pair();
    const endpoint = await openPrivateDesktopViewer({ assertCurrent() {}, open: (signal) => { entered.resolve(signal); return opened.promise; }, password: null }); endpoints.push(endpoint);
    const release = endpoint.retain!(); await client(endpoint.port); const signal = await entered.promise;
    release(); const stopped = endpoint.close(); expect(signal.aborted).toBe(true);
    opened.resolve(late); await stopped; expect(late.close).toHaveBeenCalledOnce();
  });
  it("one viewer's release never closes another private endpoint", async () => {
    const first = await openPrivateDesktopViewer({ assertCurrent() {}, open: async () => pair(), password: null });
    const second = await openPrivateDesktopViewer({ assertCurrent() {}, open: async () => pair(), password: null }); endpoints.push(first, second);
    first.retain!()(); await first.close(); expect(second.live!()).toBe(true);
  });
  it("does not accept asynchronous authority validators", async () => {
    await expect(openPrivateDesktopViewer({ assertCurrent: (async () => {}) as () => void, open: async () => ({ stream: Duplex.from([]), close: async () => {} }), password: null })).rejects.toThrow(/synchronously/);
  });
});
