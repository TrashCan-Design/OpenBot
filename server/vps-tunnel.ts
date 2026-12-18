import { Duplex } from "node:stream";
import { createConnection, createServer, type AddressInfo, type Socket } from "node:net";

import { killCliTree, spawnCli } from "./procs.ts";

import { isValidSshAlias } from "./config.ts";

const INTERNAL_VIEWER_PORT = 6901;

/** Never published by Docker: SSH forwards one loopback port to noVNC, and every caller-controlled part is validated before argv. */
export function vpsSshTunnelArgs(alias: string, localPort: number, privateIp: string, configPath: string | null = null): string[] {
  if (!isValidSshAlias(alias)) throw new Error("invalid VPS SSH config alias");
  if (!Number.isInteger(localPort) || localPort < 1024 || localPort > 65535) {
    throw new Error("invalid VPS viewer port");
  }
  if (!privateDockerIpv4(privateIp)) throw new Error("invalid VPS private container address");
  return [
    ...(configPath ? ["-F", configPath] : []),
    "-N",
    "-o",
    "BatchMode=yes",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "PermitLocalCommand=no",
    "-o",
    "ServerAliveInterval=30",
    "-o",
    "ServerAliveCountMax=3",
    "-L",
    `127.0.0.1:${localPort}:${privateIp}:${INTERNAL_VIEWER_PORT}`,
    alias,
  ];
}

export function unusedLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      // SAFETY: bound to an IPv4 TCP address above, so Node returns AddressInfo, not a socket path.
      const port = (probe.address() as AddressInfo).port;
      probe.close((error) => {
        if (error) reject(error);
        else if (port >= 1024) resolve(port);
        else reject(new Error("could not reserve a VPS viewer port"));
      });
    });
  });
}

export function loopbackAnswers(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    let settled = false;
    const finish = (answer: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(answer);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.setTimeout(250, () => finish(false));
  });
}

export function privateDockerIpv4(value: string | undefined): boolean {
  if (!value) return false;
  const parts = value.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return (
    parts[0] === 10 ||
    (parts[0] === 172 && parts[1]! >= 16 && parts[1]! <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
  );
}

const STREAM_CAP_CHARS = 16 * 1024 * 1024;

function tailCollector() {
  const chunks: string[] = [];
  let total = 0;
  return {
    push(chunk: string) {
      chunks.push(chunk);
      total += chunk.length;
      for (;;) {
        const first = chunks[0];
        if (chunks.length < 2 || first === undefined || total - first.length < STREAM_CAP_CHARS) break;
        chunks.shift();
        total -= first.length;
      }
    },
    text(): string {
      return chunks.join("").slice(-STREAM_CAP_CHARS);
    },
  };
}

export function runVpsCommand(command: string, args: string[], env: NodeJS.ProcessEnv, options: { input?: string; timeoutMs?: number; termGraceMs?: number } = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawnCli(command, args, {
      shell: false,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout = tailCollector();
    const stderr = tailCollector();
    let settled = false;
    let failure: Error | null = null;
    let timeout: ReturnType<typeof setTimeout>;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      finish();
    };
    const fail = (error: Error) => {
      if (settled || failure) return;
      failure = error;
      clearTimeout(timeout);
      // ssh can hold these pipes after Docker exits; stop only this command's process group (SSH masters detach from it).
      const cleaned = () => {
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        settle(() => reject(error));
      };
      void killCliTree(child, options.termGraceMs ?? 5_000).then(cleaned, cleaned);
    };
    timeout = setTimeout(() => fail(Object.assign(new Error("Docker-over-SSH command timed out"), { code: "ETIMEDOUT" })), options.timeoutMs ?? 120_000);
    timeout.unref?.();

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: string) => {
      stderr.push(chunk);
    });
    child.stdout.on("error", error => fail(error)); child.stderr.on("error", error => fail(error));
    child.stdin.on("error", (error) => {
      fail(Object.assign(new Error(`Docker-over-SSH stdin failed: ${error.message}`), { code: "EPIPE" }));
    });
    child.on("error", (error) => {
      fail(new Error(`Docker-over-SSH could not start: ${error.message}`));
    });
    child.on("close", (code, signal) => {
      if (failure) return;
      settle(() => {
        if (code === 0) return resolve({ stdout: stdout.text(), stderr: stderr.text() });
        const detail = stderr.text().trim().slice(-1000);
        reject(Object.assign(new Error(detail || `Docker-over-SSH exited ${code ?? signal ?? "without a status"}`), { stderr: stderr.text(), stdout: stdout.text(), code }));
      });
    });
    try {
      child.stdin.end(options.input);
    } catch (error) {
      fail(new Error(`Docker-over-SSH stdin failed: ${error instanceof Error ? error.message : String(error)}`));
    }
  });
}

export interface VpsPrivateStream { stream: Duplex; close(): Promise<void> }

export function openVpsExecStream(command: string, args: string[], env: NodeJS.ProcessEnv, current: () => void): VpsPrivateStream {
  current();
  const child = spawnCli(command, args, { env, stdio: ["pipe", "pipe", "pipe"], box: false, windowsHide: true });
  child.stderr.resume(); let closing: Promise<void> | undefined;
  const close = () => {
    if (closing) return closing;
    const work = (async () => {
      try {
        if (!await killCliTree(child, process.platform === "win32" ? 5_000 : 250)) throw new Error("Private VPS stream cleanup is uncertain.");
      } finally {
        child.stdin.destroy();
        child.stdout.destroy();
      }
    })();
    closing = work;
    void work.catch(() => { if (closing === work) closing = undefined; }); return work;
  };
  const stream = new Duplex({
    read() { child.stdout.resume(); },
    write(chunk, encoding, callback) { try { current(); child.stdin.write(chunk, encoding, callback); } catch (error) { callback(error as Error); } },
    final(callback) {
      if (process.platform === "win32") void close().then(() => callback(), callback);
      else child.stdin.end(callback);
    },
    destroy(error, callback) { void close().then(() => callback(error), failure => callback(failure)); },
  });
  stream.on("error", () => {});
  child.stdout.on("data", bytes => { try { current(); if (!stream.push(bytes)) child.stdout.pause(); } catch (error) { stream.destroy(error as Error); } });
  child.stdout.once("end", () => stream.push(null));
  child.once("error", error => stream.destroy(error)); child.stdin.on("error", error => stream.destroy(error)); child.stdout.on("error", error => stream.destroy(error));
  child.once("close", code => { if (code !== 0 && !closing) stream.destroy(new Error("Private VPS exec channel exited.")); });
  try { current(); } catch (error) { stream.destroy(error as Error); }
  return { stream, close: async () => { stream.destroy(); await close(); } };
}

export interface VpsDesktopBridge { port: number; live(): boolean; close(): Promise<void> }

export async function openVpsDesktopBridge(options: { current(): void; open(): Promise<VpsPrivateStream> }): Promise<VpsDesktopBridge> {
  options.current();
  const sockets = new Set<Socket>(), streams = new Set<VpsPrivateStream>(), pending = new Set<Promise<void>>(), stopping = new Set<Promise<void>>(), failedStreams = new Set<VpsPrivateStream>();
  const stopStream = (stream: VpsPrivateStream) => {
    streams.delete(stream); const work = stream.close(); stopping.add(work);
    void work.then(() => { stopping.delete(work); failedStreams.delete(stream); }, () => { stopping.delete(work); failedStreams.add(stream); }); return work;
  };
  let closed = false, closing: Promise<void> | undefined;
  const check = () => { if (closed) throw new Error("Private VPS viewer ended."); options.current(); };
  const server = createServer(socket => {
    socket.pause(); sockets.add(socket); socket.on("error", () => socket.destroy());
    let stream: VpsPrivateStream | undefined;
    const stop = () => { sockets.delete(socket); if (stream) void stopStream(stream).catch(() => {}); };
    socket.once("close", stop);
    const work = (async () => {
      check(); stream = await options.open(); streams.add(stream);
      try { check(); } catch (error) { await stopStream(stream); throw error; }
      if (socket.destroyed) { await stopStream(stream); return; }
      stream.stream.on("error", () => socket.destroy()); stream.stream.once("end", () => socket.end());
      socket.pipe(stream.stream).pipe(socket); socket.resume();
    })().catch(() => { socket.destroy(); });
    pending.add(work); void work.finally(() => pending.delete(work));
  });
  const close = () => {
    if (closing) return closing;
    const work = (async () => {
    closed = true; clearInterval(recheck);
    for (const socket of sockets) socket.destroy();
    const stopped = new Promise<void>((resolve, reject) => { if (!server.listening) resolve(); else server.close(error => error ? reject(error) : resolve()); });
    const results = await Promise.allSettled([...new Set([...streams, ...failedStreams])].map(stopStream));
    await Promise.all(pending); const retired = await Promise.allSettled(stopping); await stopped;
    if ([...results, ...retired].some(result => result.status === "rejected") || failedStreams.size) throw new Error("Private VPS viewer cleanup is uncertain.");
    })(); closing = work;
    void work.catch(() => { if (closing === work) closing = undefined; }); return work;
  };
  const recheck = setInterval(() => { try { check(); } catch { void close().catch(() => {}); } }, 1000); recheck.unref();
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); }); });
    server.on("error", () => { void close().catch(() => {}); }); check();
    const address = server.address(); if (!address || typeof address === "string") throw new Error("Private VPS viewer did not listen.");
    return { port: address.port, live: () => { try { check(); return true; } catch { return false; } }, close };
  } catch (error) { await close(); throw error; }
}

export async function openGuardedSocksBridge(port: number, current: () => void, authorized: () => void): Promise<{ port: number; alive(): boolean; check(): void; close(): Promise<void> }> {
  current(); const sockets = new Set<Socket>(); let closed = false;
  const server = createServer(client => {
    client.pause(); sockets.add(client); let peer: Socket | undefined;
    const stop = () => { client.destroy(); peer?.destroy(); };
    const relay = (source: Socket, target: Socket) => {
      source.on("data", bytes => { try { current(); authorized(); if (!target.write(bytes)) source.pause(); } catch { stop(); } });
      target.on("drain", () => source.resume()); source.once("end", () => target.end());
    };
    client.on("error", stop); client.once("close", () => { sockets.delete(client); peer?.destroy(); });
    try {
      current(); authorized(); peer = createConnection({ host: "127.0.0.1", port }); sockets.add(peer);
      peer.on("error", stop); peer.once("close", () => { sockets.delete(peer!); client.destroy(); });
      peer.once("connect", () => { try { current(); authorized(); if (client.destroyed) { stop(); return; } relay(client, peer!); relay(peer!, client); client.resume(); } catch { stop(); } });
    } catch { stop(); }
  });
  const close = async () => { closed = true; for (const socket of sockets) socket.destroy(); if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); };
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); }); });
    server.on("error", () => { void close().catch(() => {}); }); current();
    const address = server.address(); if (!address || typeof address === "string") throw new Error("Private profile egress did not listen.");
    return { port: address.port, alive: () => !closed, check: () => { current(); if (closed) throw new Error("Private profile egress ended."); }, close };
  } catch (error) { await close(); throw error; }
}
