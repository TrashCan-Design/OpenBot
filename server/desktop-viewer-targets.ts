import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createServer, type Socket } from "node:net";
import { Duplex, Readable, Writable } from "node:stream";
import { promisify } from "node:util";
import { viewerTargetId } from "../shared/desktop-viewer.ts";
import { containerOwnershipLabelsMatch, imageLabelsMatch, dockerSecurityIsHardened, podmanSecurityIsHardened, dockerWorkspaceMountIsSafe, IMAGE, type ContainerComputerStatus, type DockerHardeningConfig, type LocalVmTarget } from "./container-computer.ts";
import { augmentedPath, resolveCliSpawn } from "./env-path.ts";
import type { RequestAuth } from "./request-auth.ts";
import { desktopViewerUrl, type DesktopTarget, type DesktopConnection } from "./routes/desktop-viewer.ts";

/** Native owner windows keep the existing direct viewer and cookie isolation. */
export function localVmViewerStatus<T extends { target_key: string; viewer_url: string } & Partial<Pick<ContainerComputerStatus, "viewer_port" | "container" | "managed" | "imageMatches" | "network" | "security" | "persistence">>>(status: T, auth: RequestAuth): T {
  const privateViewer = /^bot:[a-f0-9]{64}$/.test(status.target_key) && status.viewer_port === null && status.container === "running" && status.managed && status.imageMatches && status.network === "loopback" && status.security === "hardened" && status.persistence === "durable";
  return auth.kind === "loopback" && !privateViewer ? status : {
    ...status,
    viewer_url: status.viewer_url || privateViewer ? desktopViewerUrl(viewerTargetId({ key: status.target_key })) : "",
  };
}

export function localDesktopTarget(target: LocalVmTarget, deps: {
  status: (target: LocalVmTarget) => Promise<ContainerComputerStatus>;
  touch: (target: LocalVmTarget) => void;
}): DesktopTarget {
  return {
    key: target.key,
    async resolve() {
      const status = await deps.status(target);
      if (target.quteProfile && status.viewer_port === null) {
        const guest = await inspectPrivateGuest(target, status);
        let ended = false;
        const endpoint = await openPrivateDesktopViewer({ password: guest.password, touch: () => deps.touch(target), assertCurrent() { if (ended) throw new Error("Private desktop generation ended."); },
          async open(signal) {
            const fresh = await inspectPrivateGuest(target, await deps.status(target));
            if (signal.aborted || fresh.id !== guest.id) throw new Error("Private desktop generation changed.");
            const command = resolveCliSpawn(status.runtime!, ["exec", "-i", "-u", "cua", guest.id, "/usr/bin/socat", "STDIO", "TCP4:127.0.0.1:6901"]);
            const child = spawn(command.command, command.args, { env: { PATH: augmentedPath() }, stdio: ["pipe", "pipe", "pipe"], shell: false, windowsHide: true });
            child.stderr.resume(); child.stdin.on("error", () => {});
            const cancel = () => { void closeExec(child).catch(() => {}); };
            signal.addEventListener("abort", cancel, { once: true });
            try {
              await new Promise<void>((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
              const verified = await inspectPrivateGuest(target, await deps.status(target));
              if (signal.aborted || verified.id !== guest.id) throw new Error("Private desktop generation changed.");
              const stream = Duplex.fromWeb({ readable: Readable.toWeb(child.stdout), writable: Writable.toWeb(child.stdin) });
              child.on("error", () => stream.destroy(new Error("Private desktop exec failed.")));
              return { stream, close: async () => { signal.removeEventListener("abort", cancel); await closeExec(child); } };
            } catch (error) { signal.removeEventListener("abort", cancel); await closeExec(child); throw error; }
          },
        });
        return { ...endpoint, close: async () => { ended = true; await endpoint.close(); } };
      }
      if (!status.managed || !status.imageMatches || status.network !== "loopback" || status.container !== "running"
        || !status.viewer_url) {
        throw Object.assign(new Error("Local VM unavailable"), { status: 409 });
      }
      return {
        port: status.viewer_port ?? 0,
        password: new URLSearchParams(new URL(status.viewer_url).hash.slice(1)).get("password"),
        touch: () => deps.touch(target),
      };
    },
  };
}

export interface PrivateDesktopStream { stream: Duplex; close(): Promise<void> }
export interface PrivateDesktopOptions {
  assertCurrent(): void;
  open(signal: AbortSignal): Promise<PrivateDesktopStream>;
  password: string | null;
  touch?(): void;
  admissionMs?: number;
}

export async function openPrivateDesktopViewer(options: PrivateDesktopOptions): Promise<DesktopConnection & { close(): Promise<void> }> {
  const assertCurrent = options.assertCurrent.bind(options), open = options.open.bind(options), password = options.password, touch = options.touch?.bind(options), admissionMs = options.admissionMs ?? 10_000;
  if (!Number.isSafeInteger(admissionMs) || admissionMs < 1 || admissionMs > 15_000) throw new Error("Invalid private desktop admission deadline.");
  const check = () => {
    const result: unknown = assertCurrent();
    if (result !== undefined) { void Promise.resolve(result).catch(() => {}); throw new Error("Private desktop authority must validate synchronously."); }
  };
  check();
  let retained = false, accepted = false, closed = false, closing: Promise<void> | undefined;
  let peer: PrivateDesktopStream | undefined, socket: Socket | undefined, opening: Promise<PrivateDesktopStream> | undefined;
  const abort = new AbortController();
  const server = createServer((incoming) => {
    if (!retained || accepted || closed) { incoming.destroy(); return; }
    accepted = true; socket = incoming; incoming.pause(); server.close();
    incoming.on("error", () => { void close(); }); incoming.once("close", () => { void close(); });
    void (async () => {
      check();
      opening = open(abort.signal);
      const opened = await opening;
      peer = opened;
      if (closed || incoming.destroyed) return;
      check();
      opened.stream.on("error", () => { void close(); }); opened.stream.once("close", () => { void close(); });
      incoming.pipe(opened.stream).pipe(incoming); incoming.resume();
    })().catch(() => { void close(); });
  });
  const close = (): Promise<void> => {
    if (closing) return closing;
    closed = true; retained = false; abort.abort();
    clearTimeout(expiry); clearInterval(recheck); socket?.destroy(); peer?.stream.destroy();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const stop = async () => { const opened = peer ?? await opening?.catch(() => undefined); opened?.stream.destroy(); await opened?.close(); };
    const cleanup = Promise.race([stop(), new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(new Error("Private desktop cleanup exceeded its deadline.")), 3000); })]).finally(() => clearTimeout(deadline));
    closing = Promise.allSettled([cleanup, new Promise<void>((resolve) => { if (!server.listening) resolve(); else server.close(() => resolve()); })]).then((results) => {
      if (results.some((result) => result.status === "rejected")) throw new Error("Private desktop cleanup failed.");
    });
    void closing.catch(() => {});
    return closing;
  };
  const expiry = setTimeout(() => { void close(); }, admissionMs); expiry.unref();
  const recheck = setInterval(() => { try { check(); } catch { void close(); } }, 1000); recheck.unref();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject); server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
    });
    server.on("error", () => { void close(); }); check();
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Private desktop endpoint unavailable.");
    return { port: address.port, password, live: () => { try { check(); return !closed; } catch { return false; } }, touch,
      retain() {
        if (closed || retained || accepted) return () => {};
        check(); retained = true; clearTimeout(expiry);
        const handshake = setTimeout(() => { if (!accepted) void close(); }, 10_000); handshake.unref();
        return () => { clearTimeout(handshake); void close(); };
      }, close };
  } catch (error) { await close(); throw error; }
}

type PrivateGuestInspection = {
  Id?: string; Image?: string; State?: { Running?: boolean };
  Config?: { Image?: string; Labels?: Record<string, string>; Env?: string[] };
  HostConfig?: DockerHardeningConfig & { NetworkMode?: string; PortBindings?: Record<string, unknown[] | null> };
  NetworkSettings?: { Ports?: Record<string, unknown[] | null> };
  EffectiveCaps?: string[]; BoundingCaps?: string[];
  Mounts?: Array<{ Type?: string; Source?: string; Destination?: string; RW?: boolean }>;
};
const run = promisify(execFile);
async function inspectPrivateGuest(target: LocalVmTarget, status: ContainerComputerStatus): Promise<{ id: string; password: string }> {
  if (!target.quteProfile || !["docker", "podman"].includes(status.runtime ?? "") || !status.managed || !status.imageMatches || status.container !== "running" || status.security !== "hardened" || status.persistence !== "durable" || status.network !== "loopback" || !status.image_id) throw Object.assign(new Error("Private desktop guest is unavailable."), { status: 409 });
  const command = resolveCliSpawn(status.runtime!, ["inspect", target.containerName]);
  const { stdout } = await run(command.command, command.args, { timeout: 5000, maxBuffer: 1024 * 1024, env: { PATH: augmentedPath() }, windowsHide: true });
  const inventory: unknown = JSON.parse(stdout);
  const detail = Array.isArray(inventory) && inventory.length === 1 ? inventory[0] as PrivateGuestInspection : undefined;
  const password = detail?.Config?.Env?.find((entry) => entry.startsWith("VNC_PW="))?.slice(7);
  if (!detail || typeof detail.Id !== "string" || !/^[a-f0-9]{64}$/.test(detail.Id) || detail.State?.Running !== true || detail.Config?.Image !== IMAGE || !containerOwnershipLabelsMatch(detail.Config?.Labels, target) || !imageLabelsMatch(detail.Config?.Labels) || detail.Image?.replace(/^sha256:/, "") !== status.image_id.replace(/^sha256:/, "") || !dockerWorkspaceMountIsSafe(detail.Mounts, process.platform, target.workspaceDir, status.runtime!, target.quteProfile) || !["bridge", "default", "podman", "slirp4netns", "pasta"].includes(detail.HostConfig?.NetworkMode ?? "") || Object.values(detail.HostConfig?.PortBindings ?? {}).some((entries) => entries !== null && (!Array.isArray(entries) || entries.length > 0)) || Object.values(detail.NetworkSettings?.Ports ?? {}).some((entries) => entries !== null && (!Array.isArray(entries) || entries.length > 0)) || !(status.runtime === "podman" ? podmanSecurityIsHardened(detail.HostConfig, detail.EffectiveCaps, detail.BoundingCaps) : dockerSecurityIsHardened(detail.HostConfig)) || !password || !/^[A-Za-z0-9_-]{8,128}$/.test(password)) throw new Error("Private desktop guest identity or security changed.");
  return { id: detail.Id, password };
}

const execClosures = new WeakMap<ChildProcessWithoutNullStreams, Promise<void>>();
function closeExec(child: ChildProcessWithoutNullStreams): Promise<void> {
  const existing = execClosures.get(child); if (existing) return existing;
  const closing = stopExec(child); execClosures.set(child, closing); return closing;
}
async function stopExec(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
  await new Promise<void>((resolve, reject) => {
    const done = () => { clearTimeout(kill); clearTimeout(deadline); child.off("exit", done); resolve(); };
    const kill = setTimeout(() => { child.kill("SIGKILL"); }, 500);
    const deadline = setTimeout(() => { child.off("exit", done); reject(new Error("Private desktop exec cleanup was not confirmed.")); }, 2000);
    child.once("exit", done); child.kill("SIGTERM");
    if (child.exitCode !== null || child.signalCode !== null) done();
  });
}
