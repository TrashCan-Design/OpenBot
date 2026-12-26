import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { mkdtemp, lstat, readdir, unlink, rmdir } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createConnection, type Socket } from "node:net";
import { Duplex } from "node:stream";

import { browserEngineEncryptionKey, resolveAgentBrowserBinary, closeBrowserSession } from "../browser-engine.ts";
import { browserRuntimeEnv } from "../browser-runtime-env.ts";
import { resolveAgentBrowserReleaseAsset } from "../browser-engine-release.ts";
import type { BrowserSpawnSpec } from "../browser-runtime.ts";
import { exportFromQutebrowserCdp } from "../browser/auth-vault.ts";
import { createObscuraSession, resolveObscuraBinary, obscuraProcessEnv, purgeObscuraAuthProfiles } from "../browser/obscura.ts";
import { nativeAuthBotDirectory, type NativeProfileAclTools } from "../browser/native-state.ts";
import { browserEgress } from "../browser/egress/registry.ts";
import { openQutebrowserExportTransport } from "../browser-dual-transport.ts";
import { IMAGE, IMAGE_LAYER_VERSION, OPENBOT_IMAGE_LAYER_LABEL, dockerSecurityIsHardened, imageLabelsMatch, containerOwnershipLabelsMatch, qutebrowserProfileMount, perBotLocalVmTarget, containerComputerAction, containerComputerStatus, type CommandRunner, type ContainerComputerStatus, type LocalVmTarget, type Runtime } from "../container-computer.ts";
import { OPENBOT_VPS_CONTAINER_LABEL, OPENBOT_VPS_MANAGED_LABEL, vpsContainerName, vpsDockerArgs, vpsComputerAction } from "../vps-computer.ts";
import { vpsBrowserProfileMount, purgeGuestBrowserProfileProgram, discoverGuestBrowserProfilesProgram, retainedBrowserProfilesExist, readNativeProfileBinding, saveNativeProfileBinding, type NativeProfileBinding } from "../vps-browser-profile.ts";
import { DATA_DIR, vpsSshAlias, type AppConfig } from "../config.ts";
import { prepareVpsSsh, type VpsSshSetup } from "../vps-ssh.ts";
import { runVpsCommand, openGuardedSocksBridge } from "../vps-tunnel.ts";
import { augmentedPath } from "../env-path.ts";
import { killCliTree, spawnCli } from "../procs.ts";
import { deleteBrowserAuthVault, deleteBrowserAuthVaultBot, browserAuthVaultBotDirectory } from "../browser/auth-vault.ts";
import { browserAuthRecipient, browserRecipientOwnerId, browserRecipientDataDir, browserRecipientVaultId, prepareBrowserRecipientDataDir, withBrowserProfileDataLock, captureBrowserProfileData, type BrowserProfileIdentity } from "../browser-profile-scope.ts";
import type { Audience } from "../audience.ts";
import { desktopBrowserProgram, desktopProfileKey, desktopWindow, type DesktopWindow } from "./desktop-browser.ts";
import { DualBrowserUnavailableError, type DualBrowserBackend, type DualBrowserContext, type DualBrowserProvider } from "./dual-browser.ts";

interface NativeSpecBinding {
  logicalSession: string;
  check(): void;
  spec: BrowserSpawnSpec;
  run<T>(current: () => void, run: (guard: () => void) => Promise<T>, viewerCurrent?: () => void): Promise<T>;
}
export { qutebrowserGuestPrograms } from "./native-browser-guest.ts";
import { QUTE_BOOTSTRAP, GUEST_PROBE, GUEST_LAUNCH, GUEST_DISCOVER, GUEST_VERIFY, GUEST_STOP, GUEST_PROXY } from "./native-browser-guest.ts";

const nativeSpecs = new Map<string, NativeSpecBinding>();
const controllerIdentities = new Map<string, { identity: string; approved: boolean }>();
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const sameRecipient = (a: DualBrowserContext, b: DualBrowserContext) => a.session === b.session && a.dataDir === b.dataDir && JSON.stringify(browserAuthRecipient(a)) === JSON.stringify(browserAuthRecipient(b));
const sameContext = (a: DualBrowserContext, b: DualBrowserContext) => sameRecipient(a, b) && a.botId === b.botId && a.threadId === b.threadId && a.profile?.profileId === b.profile?.profileId;
const storageContext = (context: DualBrowserContext) => ({ ...context, botId: browserRecipientVaultId(context), dataDir: browserRecipientDataDir(context.dataDir, context), threadId: context.profile ? context.session : context.threadId });
const physicalContext = (context: DualBrowserContext) => ({ ...context, botId: browserRecipientOwnerId(context), dataDir: browserRecipientDataDir(context.dataDir, context) });

function verifiedLaunchRecord(value: unknown, generation: string, retainedLegacy = false): Record<string, unknown> & { port: number } {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Qutebrowser process acknowledgement.");
  const row = value as Record<string, unknown>, args = row.args;
  const entryPoint = Array.isArray(args) && (args[1] === "-I" && args[2] === "-c" && args[3] === QUTE_BOOTSTRAP && args[4] === "/usr/local/bin/qutebrowser" || retainedLegacy && args[1] === "/usr/local/bin/qutebrowser");
  if (row.generation !== generation || typeof row.start !== "string" || !/^\d{1,32}$/.test(row.start) || !Number.isSafeInteger(row.pid) || Number(row.pid) <= 1 || !Number.isSafeInteger(row.profileFd) || Number(row.profileFd) < 3 || !Number.isSafeInteger(row.profileDevice) || !Number.isSafeInteger(row.profileInode) || Number(row.profileInode) <= 0 || !Number.isInteger(row.port) || Number(row.port) < 1024 || Number(row.port) > 65535 || !Array.isArray(args) || args.length > 100 || args.some(arg => typeof arg !== "string" || arg.includes("\0") || arg.length > 4096) || !["/opt/openbot-browser/bin/python", "/opt/openbot-browser/bin/python3.13"].includes(args[0]) || !entryPoint || args.filter(arg => arg === "--basedir").length !== 1 || args[args.indexOf("--basedir") + 1] !== `/proc/${row.pid}/fd/${row.profileFd}`) throw new Error("Invalid owned Qutebrowser process acknowledgement.");
  return { ...row, args: [...args], port: Number(row.port) };
}

export function approvedNativeController(): string | null {
  const controller = resolveAgentBrowserBinary({ managedOnly: true }), pin = resolveAgentBrowserReleaseAsset(process.platform, process.arch);
  if (!controller || !pin) return null;
  try {
    const details = lstatSync(controller, { bigint: true });
    if (realpathSync(controller) !== controller || !details.isFile() || details.size !== BigInt(pin.bytes) || details.mode & 0o022n || ![0n, BigInt(process.getuid!())].includes(details.uid)) return null;
    const identity = [details.dev, details.ino, details.mtimeNs, details.ctimeNs, details.size].join(":");
    const cached = controllerIdentities.get(controller);
    if (cached?.identity === identity) return cached.approved ? controller : null;
    const approved = createHash("sha256").update(readFileSync(controller)).digest("hex") === pin.sha256;
    controllerIdentities.set(controller, { identity, approved });
    return approved ? controller : null;
  } catch { return null; }
}

export function qutebrowserRuntimeSpec(spec: BrowserSpawnSpec): BrowserSpawnSpec | undefined {
  if (spec.env.AGENT_BROWSER_NAMESPACE !== "qutebrowser" || spec.command !== "openbot-qutebrowser-native" || spec.args?.length !== 1) return;
  const bound = nativeSpecs.get(spec.args[0]);
  if (!bound) return;
  bound.check();
  if (bound.logicalSession !== spec.env.AGENT_BROWSER_SESSION) return;
  return { command: bound.spec.command, args: [...bound.spec.args], env: { ...bound.spec.env } };
}

export async function withQutebrowserAdmission<T>(spec: BrowserSpawnSpec, current: () => void, run: (guard: () => void) => Promise<T>, options?: { viewerCurrent(): void }): Promise<T> {
  current(); options?.viewerCurrent();
  if (spec.env.AGENT_BROWSER_NAMESPACE !== "qutebrowser") { const result = await run(current); current(); return result; }
  if (spec.command !== "openbot-qutebrowser-native" || spec.args.length !== 1) throw new Error("Native desktop operation requires its captured provider binding.");
  const binding = nativeSpecs.get(spec.args[0]);
  if (!binding || binding.logicalSession !== spec.env.AGENT_BROWSER_SESSION) throw new Error("Native desktop operation generation changed.");
  return binding.run(current, run, options?.viewerCurrent);
}


type Guest = { env: NodeJS.ProcessEnv; command: string; prefix: string[]; id: string; profile: string; image: string; daemonId: string; mount: { source: string; destination: string } };
type Owned = { firefox?: DesktopWindow; operations?: number; reservations?: Set<() => void>; controller?: BrowserSpawnSpec; controllerSockets?: { directory: string; close(): Promise<void> }; ready?: boolean; admitted?: boolean; route: string; record?: Record<string, unknown>; launched?: boolean; sockets?: Set<Duplex>; context: DualBrowserContext; backend: DualBrowserBackend; id: string; guest?: Guest; obscura?: ReturnType<typeof createObscuraSession>; proxy?: GuestProxy; server?: Server; cdpPort?: number; path?: string; closing?: boolean; revoking?: boolean; channelHealthy?: () => boolean; closeCdp?: () => Promise<void> };
type GuestProxy = { port: number; alive(): boolean; check(): void; close(): Promise<void> };

async function privateControllerSockets(session: string) {
  const directory = await mkdtemp("/tmp/openbot-qute-"), captured = await lstat(directory, { bigint: true });
  const check = async () => {
    const named = await lstat(directory, { bigint: true });
    if (!named.isDirectory() || named.uid !== BigInt(process.getuid!()) || named.mode & 0o077n || named.dev !== captured.dev || named.ino !== captured.ino) throw new Error("The native controller socket directory changed.");
  };
  await check();
  return { directory, async close() {
    const clear = async (path: string, depth: number): Promise<void> => {
      await check(); const names = await readdir(path);
      if (names.length > 16) throw new Error("The native controller socket directory has unexpected entries.");
      for (const name of names) {
        const child = `${path}/${name}`, entry = await lstat(child);
        const expected = ["namespaces", "qutebrowser", "run"][depth];
        if (entry.uid !== process.getuid!() || (depth < 3 ? name !== expected || !entry.isDirectory() : !new RegExp(`^${session}\\.(?:sock|stream|config|target|lock)$`).test(name) || !entry.isFile() && !entry.isSocket() || entry.isFile() && entry.nlink !== 1)) throw new Error("The native controller socket entry changed.");
        await check(); if (entry.isDirectory()) await clear(child, depth + 1); else await unlink(child);
      }
      await check(); await rmdir(path);
    };
    await clear(directory, 0);
  } };
}

interface GuestInspection {
  Id?: string;
  Image?: string;
  State?: { Running?: boolean };
  Config?: { Labels?: Record<string, string> };
  HostConfig?: Parameters<typeof dockerSecurityIsHardened>[0] & { Binds?: string[]; VolumesFrom?: string[]; PortBindings?: Record<string, unknown>; NetworkMode?: string; PublishAllPorts?: boolean };
  NetworkSettings?: { Ports?: Record<string, { HostPort?: string }[] | null>; Networks?: Record<string, unknown> };
  Mounts?: Array<{ Type?: string; Source?: string; Destination?: string; RW?: boolean }>;
}

export function nativeGuestIsSafe(detail: GuestInspection | undefined, image: GuestInspection | undefined, context: DualBrowserContext, target?: LocalVmTarget, remoteProfile?: { source: string; destination: string }, allowStopped = false): boolean {
  const labels = detail?.Config?.Labels, mount = target ? qutebrowserProfileMount(context.botId, context.dataDir) : remoteProfile;
  if (!mount) return false;
  if (!detail?.Id || !/^(?:sha256:)?[a-f0-9]{64}$/.test(detail.Id) || typeof detail.State?.Running !== "boolean" || !allowStopped && !detail.State.Running || !image?.Id || !/^(?:sha256:)?[a-f0-9]{64}$/.test(image.Id) || detail.Image !== image.Id || !imageLabelsMatch(image.Config?.Labels) || !imageLabelsMatch(labels) || labels?.[OPENBOT_IMAGE_LAYER_LABEL] !== IMAGE_LAYER_VERSION) return false;
  if (!dockerSecurityIsHardened(detail.HostConfig, { restartPolicy: "any" }) || detail.HostConfig?.Binds?.length || detail.HostConfig?.VolumesFrom?.length || Object.keys(detail.HostConfig?.PortBindings ?? {}).length) return false;
  if (!["default", "bridge"].includes(detail.HostConfig?.NetworkMode ?? "")) return false;
  if (detail.HostConfig?.PublishAllPorts || Object.values(detail.NetworkSettings?.Ports ?? {}).some(bindings => bindings?.length) || Object.keys(detail.NetworkSettings?.Networks ?? {}).length !== 1 || !detail.NetworkSettings?.Networks?.bridge) return false;
  if (target ? !containerOwnershipLabelsMatch(labels, target) : labels?.[OPENBOT_VPS_MANAGED_LABEL] !== "1" || labels?.[OPENBOT_VPS_CONTAINER_LABEL] !== vpsContainerName(context.botId)) return false;
  const expected = [{ source: mount.source, destination: mount.destination }, ...(target ? [{ source: target.workspaceDir, destination: "/home/cua/workspace" }] : [])];
  return detail.Mounts?.length === expected.length && expected.every(row => detail.Mounts!.some(actual => actual.Type === "bind" && actual.Source === row.source && actual.Destination === row.destination && actual.RW === true));
}

export interface NativeBrowserProviderOptions {
  cfg: AppConfig;
  botComputer(botId: string, threadId?: string): string | undefined;
  localTarget(botId: string, threadId: string): LocalVmTarget;
  vpsAlias?(botId: string): string | null;
  vpsMode?(botId: string): string;
  vpsSsh?: VpsSshSetup;
  audienceOf?(threadId: string): Audience;
  guestCurrent?(context: DualBrowserContext): void;
  guestEgressCurrent?(context: DualBrowserContext): void;
  guestExportCurrent?(context: DualBrowserContext): void;
  guestViewerCurrent?(context: DualBrowserContext): void;
  guestViewerAdmit?(context: DualBrowserContext, current: () => void): void | (() => void) | Promise<void | (() => void)>;
  guestAdmit?(context: DualBrowserContext, current: () => void): void | (() => void) | Promise<void | (() => void)>;
  egressPort?(session: string): Promise<number>;
  key32?: Buffer;
  obscuraCandidates?: readonly string[];
  aclTools?: NativeProfileAclTools;
  vmLifecycle?: NativeProfileVmLifecycle;
}

function guestArgs(guest: Guest, command: readonly string[], interactive = false): string[] {
  return [...guest.prefix, "exec", ...(interactive ? ["-i"] : []), "-u", "cua", guest.id, ...command];
}
function guestCliEnv(path = augmentedPath()) { return { PATH: path, ...(process.env.HOME ? { HOME: process.env.HOME } : {}), ...(process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {}) }; }
function nativeCommand(command: string, args: string[], env: NodeJS.ProcessEnv, timeout: number, input?: string) {
  return runVpsCommand(command, args, env, { timeoutMs: Math.max(1, timeout - 1250), termGraceMs: 250, ...(input !== undefined ? { input } : {}) });
}
async function guestDocker(guest: Guest, args: string[], timeout = 5_000): Promise<string> {
  return (await nativeCommand(guest.command, [...guest.prefix, ...args], guest.env, timeout)).stdout;
}
async function guestRun(guest: Guest, script: string, args: string[] = [], timeout = 10_000): Promise<string> {
  const { stdout } = await nativeCommand(guest.command, guestArgs(guest, ["/opt/venv/bin/python", "-I", "-c", script, ...args]), guest.env, timeout);
  return stdout;
}
function guestSpawn(guest: Guest, command: readonly string[]) {
  return spawnCli(guest.command, guestArgs(guest, command, true), { stdio: ["pipe", "pipe", "pipe"], env: guest.env, windowsHide: true, box: false });
}

async function isolatedProfileCommand(guest: Guest, program: string, args: string[], current: () => void): Promise<string> {
  const daemon = JSON.parse(await guestDocker(guest, ["info", "--format", "{{json .ID}}"])); current();
  if (daemon !== guest.daemonId) throw new Error("Refusing profile cleanup on a different Docker host.");
  const name = `openbot-native-cleanup-${randomUUID()}`, label = "com.openbot.native-cleanup";
  let id: string | undefined, failure: unknown, output = "";
  const matches = (detail: { Id?: string; Image?: string; Config?: { Labels?: Record<string, string>; User?: string }; HostConfig?: { NetworkMode?: string }; Mounts?: { Type?: string; Source?: string; Destination?: string; RW?: boolean }[] }) => detail.Image === guest.image && detail.Config?.Labels?.[label] === name && detail.Config.User === "1000:1000" && detail.HostConfig?.NetworkMode === "none" && detail.Mounts?.length === 1 && detail.Mounts[0].Type === "bind" && detail.Mounts[0].Source === guest.mount.source && detail.Mounts[0].Destination === guest.mount.destination && detail.Mounts[0].RW === true;
  try {
    current();
    const created = (await guestDocker(guest, ["create", "--name", name, "--label", `${label}=${name}`, "--network", "none", "--user", "1000:1000", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges=true", "--pids-limit", "64", "--memory", "256m", "--mount", `type=bind,source=${guest.mount.source},target=${guest.mount.destination}`, "--entrypoint", "/opt/venv/bin/python", guest.image, "-I", "-c", program, ...args])).trim();
    if (!/^[a-f0-9]{64}$/.test(created)) throw new Error("Profile cleanup container identity is uncertain."); id = created;
    current(); const detail = JSON.parse(await guestDocker(guest, ["inspect", id]))[0]; current();
    if (!matches(detail) || JSON.parse(await guestDocker(guest, ["info", "--format", "{{json .ID}}"])) !== guest.daemonId) throw new Error("Profile cleanup ownership changed.");
    current(); output = await guestDocker(guest, ["start", "-a", id], 8_000); current();
    const state = JSON.parse(await guestDocker(guest, ["inspect", "--format", "{{json .State}}", id])) as { Running?: boolean; ExitCode?: number }; current();
    if (state.Running !== false || state.ExitCode !== 0) throw new Error("The owned profile cleanup did not complete successfully.");
  } catch (error) { failure = error; }
  finally {
    if (!id) { try { const detail = JSON.parse(await guestDocker(guest, ["inspect", name]))[0]; if (matches(detail) && /^[a-f0-9]{64}$/.test(detail.Id)) id = detail.Id; } catch { /* An unconfirmed cleanup namespace is never adopted or removed. */ } }
    if (id) { try { await guestDocker(guest, ["rm", "-f", id]); } catch (error) { failure ??= error; } }
  }
  if (failure) throw failure;
  return output;
}
async function purgeStoppedGuestProfile(guest: Guest, record: Record<string, unknown>, current: () => void): Promise<void> {
  await isolatedProfileCommand(guest, purgeGuestBrowserProfileProgram, [guest.profile, JSON.stringify(record)], current);
}
function privateStream(guest: Guest, port: number): { stream: Duplex; close(): Promise<void> } {
  const child = guestSpawn(guest, ["/usr/bin/socat", "STDIO", `TCP4:127.0.0.1:${port}`]);
  child.stderr.resume();
  let stopping: Promise<void> | undefined;
  const stop = () => {
    if (stopping) return stopping;
    const work = killCliTree(child, 1_000).then(stopped => { if (!stopped) throw new Error("Private guest stream cleanup is uncertain."); }); stopping = work;
    void work.catch(() => { if (stopping === work) stopping = undefined; }); return work;
  };
  const stream = new Duplex({
    read() { child.stdout.resume(); },
    write(chunk, encoding, callback) { child.stdin.write(chunk, encoding, callback); },
    final(callback) { child.stdin.end(callback); },
    destroy(error, callback) { child.stdout.destroy(); child.stdin.destroy(); void stop().then(() => callback(error), callback); },
  });
  child.stdout.on("data", (chunk: Buffer) => { if (!stream.push(chunk)) child.stdout.pause(); });
  child.stdout.on("end", () => stream.push(null));
  child.stdout.on("error", (error) => stream.destroy(error));
  child.stdin.on("error", (error) => stream.destroy(error));
  child.on("error", (error) => stream.destroy(error));
  return { stream, close: async () => { stream.destroy(); await stop(); } };
}

async function openGuestProxy(guest: Guest, gate: number, current: () => void, authorized?: () => void): Promise<GuestProxy> {
  current(); return openPrivateGuestProxy(guestSpawn(guest, ["/opt/venv/bin/python", "-I", "-u", "-c", GUEST_PROXY]), gate, current, authorized);
}

export async function openPrivateGuestProxy(child: ReturnType<typeof guestSpawn>, gate: number, current: () => void, authorized?: () => void): Promise<GuestProxy> {
  current();
  child.stderr.resume();
  const sockets = new Map<number, Socket>(), refused = new Set<number>();
  let failed = false, buffer = "", ready = false;
  let closing: Promise<void> | undefined;
  let fail!: (error: unknown) => void;
  const write = (message: object) => { if (child.stdin.writableLength > 2 * 1024 * 1024 || !child.stdin.writable) throw new Error("Private proxy backpressure exceeded."); child.stdin.write(`${JSON.stringify(message)}\n`, error => { if (error) fail(error); }); };
  const close = () => {
    if (closing) return closing;
    const work = (async () => { failed = true; for (const socket of sockets.values()) socket.destroy(); sockets.clear(); child.stdin.destroy(); child.stdout.destroy(); if (!await killCliTree(child, 1_000)) throw new Error("Private guest egress cleanup is uncertain."); })(); closing = work;
    void work.catch(() => { if (closing === work) closing = undefined; }); return work;
  };
  const allow = (id: number) => { try { authorized?.(); return true; } catch { if (refused.size >= 128) refused.delete(refused.values().next().value!); refused.add(id); sockets.get(id)?.destroy(); write({ id, end: true }); return false; } };
  const alive = () => !failed && child.exitCode === null && child.signalCode === null;
  const check = () => { current(); if (!alive()) throw new Error("Private guest egress channel closed."); };
  return new Promise<GuestProxy>((resolve, reject) => {
    const timer = setTimeout(() => fail(new DualBrowserUnavailableError("qutebrowser", "Private guest egress channel did not become ready.")), 5_000);
    fail = (error: unknown) => { clearTimeout(timer); void close().then(() => { if (!ready) reject(error); }, cleanup => { if (!ready) reject(cleanup); }); };
    child.on("error", fail); child.on("exit", () => fail(new Error("Private guest egress channel exited.")));
    child.stdin.on("error", fail); child.stdout.on("error", fail); child.stderr.on("error", fail);
    child.stdout.on("data", (chunk: Buffer) => {
      try {
        check(); buffer += chunk.toString("utf8"); if (buffer.length > 262144) throw new Error("Private proxy message exceeded its bound.");
        for (let index; (index = buffer.indexOf("\n")) >= 0;) {
          const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
          if (line.length > 131072) throw new Error("Private proxy message exceeded its bound.");
          const message = JSON.parse(line) as { ready?: number; id?: number; open?: boolean; data?: string; end?: boolean };
          if (!ready) {
            if (!Number.isInteger(message.ready) || message.ready! < 1024 || message.ready! > 65535) throw new Error("Invalid guest proxy endpoint.");
            ready = true; clearTimeout(timer); resolve({ port: message.ready!, alive, check, close }); continue;
          }
          const id = message.id;
          if (!Number.isSafeInteger(id) || id! <= 0) throw new Error("Invalid private proxy channel.");
          if (message.open) {
            if (!allow(id!)) continue;
            refused.delete(id!);
            if (sockets.has(id!) || sockets.size >= 128) throw new Error("Private proxy channel limit exceeded.");
            const socket = createConnection({ host: "127.0.0.1", port: gate }); sockets.set(id!, socket);
            socket.on("data", (data) => { try { check(); if (!allow(id!)) return; write({ id, data: data.toString("base64") }); } catch (error) { fail(error); } });
            socket.on("error", () => { try { write({ id, end: true }); } catch (error) { fail(error); } });
            socket.on("close", () => { sockets.delete(id!); try { write({ id, end: true }); } catch (error) { fail(error); } });
          } else if (message.data !== undefined) {
            if (refused.has(id!) || !allow(id!)) continue;
            if (typeof message.data !== "string" || message.data.length > 44000) throw new Error("Invalid private proxy payload.");
            const socket = sockets.get(id!); if (!socket || socket.writableLength > 2 * 1024 * 1024) throw new Error("Private proxy backpressure exceeded.");
            socket.write(Buffer.from(message.data, "base64"));
          } else if (message.end) { refused.delete(id!); sockets.get(id!)?.end(); }
          else throw new Error("Invalid private proxy message.");
        }
      } catch (error) { fail(error); }
    });
  });
}

async function cdpProxy(guest: Guest, port: number, path: string, record: Record<string, unknown>, current: () => void): Promise<{ server: Server; sockets: Set<Duplex>; url: string; healthy(): boolean; closeOwned(): Promise<void> }> {
  const sockets = new Set<Duplex>();
  const channels = new Set<ReturnType<typeof privateStream>>(), failedChannels = new Set<ReturnType<typeof privateStream>>(), closing = new Set<Promise<void>>();
  let failed = false;
  const closeChannel = (channel: ReturnType<typeof privateStream>) => {
    if (!channels.delete(channel)) return;
    const work = channel.close(); closing.add(work);
    void work.then(() => closing.delete(work), () => { failed = true; failedChannels.add(channel); closing.delete(work); });
  };
  const token = randomUUID(), prefix = `/${token}`;
  const server = createServer((request, response) => {
    try {
      current();
      if (request.headers.origin || request.url !== `${prefix}/json/version`) { response.writeHead(403).end(); return; }
      const address = server.address(); if (!address || typeof address === "string") throw new Error("Private browser endpoint closed.");
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ Browser: "OpenBot Qutebrowser", "Protocol-Version": "1.3", webSocketDebuggerUrl: `ws://127.0.0.1:${address.port}${prefix}${path}` }));
    } catch { response.writeHead(403).end(); }
  });
  server.on("upgrade", (request, socket, head) => {
    void (async () => { try {
      current();
      if (request.headers.origin || request.url !== `${prefix}${path}`) { socket.destroy(); return; }
      sockets.add(socket); socket.on("close", () => sockets.delete(socket));
      await guestRun(guest, GUEST_VERIFY, [JSON.stringify(record)]); current();
      if (socket.destroyed) return;
      const channel = privateStream(guest, port); channels.add(channel);
      const headers = Object.entries(request.headers).filter(([name]) => !["host", "origin"].includes(name)).map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(", ") : value}`).join("\r\n");
      channel.stream.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${headers}\r\n\r\n`);
      if (head.length) channel.stream.write(head);
      socket.pipe(channel.stream).pipe(socket); socket.on("close", () => closeChannel(channel)); channel.stream.on("error", () => socket.destroy());
    } catch { socket.destroy(); } })();
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address(); if (!address || typeof address === "string") throw new Error("Private browser endpoint did not open.");
  return { server, sockets, url: `ws://127.0.0.1:${address.port}${prefix}${path}`, healthy: () => !failed, closeOwned: async () => {
    for (const channel of failedChannels) channels.add(channel); failedChannels.clear(); failed = false;
    for (const socket of sockets) socket.destroy(); for (const channel of channels) closeChannel(channel);
    server.closeAllConnections(); if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await Promise.allSettled(closing); if (failed) throw new Error("Native CDP channel cleanup is uncertain.");
  } };
}

export interface NativeProfileVmLifecycle {
  /** Acquires the host's per-bot VM provisioning gate before creating a missing container. */
  acquireProvision?(target: LocalVmTarget): (() => void) | Promise<() => void>;
  /** Enforces the host's per-bot/profile VM limit before creating a missing container. */
  assertWithinMaxInstances?(runtime: Runtime, target: LocalVmTarget): Promise<void>;
  /** Registers a provisioned/started VM target with the host's seen/idle tracking. */
  noteTarget?(target: LocalVmTarget, status?: ContainerComputerStatus): void;
}

export interface NativeProfileGuestOptions { dataDir: string; profile: BrowserProfileIdentity; computer: "vm" | "vps"; cfg: AppConfig; vpsAlias?: string | null; vpsSsh?: VpsSshSetup; vmLifecycle?: NativeProfileVmLifecycle }

export function provisionNativeProfileGuest(input: NativeProfileGuestOptions, current: () => void): Promise<void> {
  return withBrowserProfileDataLock(input.dataDir, input.profile, current, () => provisionNativeProfileGuestOwned(input, current));
}

export async function waitForNativeProfileDesktopReady(runner: CommandRunner, target: LocalVmTarget, current: () => void, deadline = performance.now() + 60_000): Promise<void> {
  const check = () => {
    current();
    if (performance.now() >= deadline) throw new Error("The shared browser desktop did not become ready within 60 seconds.");
  };
  const boundedRunner: CommandRunner = async (command, args, timeout = 10_000) => {
    check();
    try { return await runner(command, args, Math.min(timeout, deadline - performance.now())); }
    finally { check(); }
  };
  let delayMs = 500;
  for (;;) {
    check();
    const status = await containerComputerStatus(boundedRunner, "linux", target, { skipFrameWait: true }); check();
    if (status.ready) return;
    if (!status.daemonUp || !status.image || !status.imageMatches || !status.managed || status.container !== "running" || status.network !== "loopback" || status.security !== "hardened" || status.persistence !== "durable") throw new Error(status.problem ?? "The shared browser desktop is unavailable.");
    await new Promise(resolve => setTimeout(resolve, Math.min(delayMs, deadline - performance.now()))); check();
    delayMs = Math.min(delayMs * 2, 4_000);
  }
}

async function provisionNativeProfileGuestOwned(input: NativeProfileGuestOptions, current: () => void): Promise<void> {
  current(); if (process.platform !== "linux" || process.arch !== "x64") throw new Error("Shared native browser profiles require a verified Linux x64 host.");
  const scope = { botId: "profile", profile: input.profile }, ownerId = browserRecipientOwnerId(scope);
  const dataDir = await prepareBrowserRecipientDataDir(input.dataDir, scope, current), remote = input.computer === "vps"; current();
  if (remote && (!input.vpsAlias || !input.cfg.vps?.browserDataDir)) throw new Error("The shared browser VPS requires an SSH alias and private remote browserDataDir.");
  const ssh = input.vpsSsh ?? prepareVpsSsh(DATA_DIR, augmentedPath()), env = guestCliEnv(remote ? ssh.path : undefined);
  const command = ["/usr/bin/docker", "/usr/local/bin/docker"].find(existsSync); if (!command) throw new Error("The native browser profile requires Docker.");
  const prefix = remote ? vpsDockerArgs(input.vpsAlias!, []) : [];
  const daemonId: unknown = JSON.parse((await nativeCommand(command, [...prefix, "info", "--format", "{{json .ID}}"], env, 5000)).stdout); current();
  const binding: NativeProfileBinding = { version: 1, partitionId: input.profile.partitionId, ownerId, computer: input.computer, alias: remote ? input.vpsAlias! : null, remoteBase: remote ? input.cfg.vps!.browserDataDir! : null, daemonId: daemonId as string };
  await saveNativeProfileBinding(input.dataDir, input.profile, binding, current); current();
  if (remote) await vpsComputerAction("provision", { ...input.cfg, browserEngine: { ...input.cfg.browserEngine, engine: "dual" }, vps: { ...input.cfg.vps, sshAlias: input.vpsAlias! } }, ownerId, async (args, settings) => { current(); const result = await nativeCommand(command, args, env, settings?.timeoutMs ?? 120_000, settings?.input); current(); return result; }, ssh);
  else {
    const target = perBotLocalVmTarget(ownerId, dataDir);
    const deadline = performance.now() + 60_000;
    const withinBudget = () => {
      current();
      if (performance.now() >= deadline) throw new Error("The shared browser desktop did not become ready within 60 seconds.");
    };
    const runner: CommandRunner = async (binary, args, timeout = 10_000) => {
      withinBudget();
      if (binary === "/usr/bin/which") { if (args[0] !== "docker") throw new Error("Unverified native runtime."); return { stdout: command }; }
      if (binary !== "docker" && binary !== command) throw new Error("Unverified native runtime.");
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw new Error("The shared browser desktop did not become ready within 60 seconds.");
      const result = await nativeCommand(command, args, env, Math.min(timeout, remaining)); withinBudget(); return result;
    };
    let status = await containerComputerStatus(runner, "linux", target); withinBudget();
    if (status.container === "missing") {
      const releaseProvision = await input.vmLifecycle?.acquireProvision?.(target);
      try {
        withinBudget();
        status = await containerComputerStatus(runner, "linux", target); withinBudget();
        if (status.container === "missing") {
          if (status.runtime) await input.vmLifecycle?.assertWithinMaxInstances?.(status.runtime, target);
          withinBudget();
          status = await containerComputerAction("run", runner, "linux", target); withinBudget();
        } else if (status.container === "stopped") {
          status = await containerComputerAction("start", runner, "linux", target); withinBudget();
        }
      } finally {
        releaseProvision?.();
      }
    } else if (status.container === "stopped") {
      status = await containerComputerAction("start", runner, "linux", target); withinBudget();
    }
    input.vmLifecycle?.noteTarget?.(target, status);
    if (!status.ready) {
      await waitForNativeProfileDesktopReady(runner, target, current, deadline);
      const readyStatus = await containerComputerStatus(runner, "linux", target, { skipFrameWait: true }).catch(() => undefined);
      input.vmLifecycle?.noteTarget?.(target, readyStatus ?? { ...status, ready: true });
    }
  }
  current();
}

export function createNativeBrowserProvider(options: NativeBrowserProviderOptions): DualBrowserProvider {
  const ssh = options.vpsSsh ?? prepareVpsSsh(DATA_DIR, augmentedPath());
  const owned = new Map<string, Owned>();
  const computerFor = (context: DualBrowserContext) => context.profile ? options.botComputer(context.botId, context.threadId) === "vps" ? "vps" : "vm" : options.botComputer(context.botId, context.threadId);
  const localFor = (context: DualBrowserContext) => context.profile ? perBotLocalVmTarget(browserRecipientOwnerId(context), browserRecipientDataDir(context.dataDir, context)) : options.localTarget(context.botId, context.threadId);
  const route = (context: DualBrowserContext) => {
    const computer = computerFor(context);
    return JSON.stringify(computer === "vps" ? { computer, alias: options.vpsAlias ? options.vpsAlias(context.botId) : vpsSshAlias(options.cfg), mode: context.profile ? "profile" : options.vpsMode?.(context.botId), profile: options.cfg.vps?.browserDataDir } : computer === "vm" || computer === undefined ? { computer: context.profile ? "vm" : computer, target: localFor(context) } : { computer });
  };
  const checkPhysical = (entry: Owned) => { if (owned.get(entry.context.session) !== entry || entry.closing) throw new Error("Native browser physical generation changed."); };
  const checkResources = (entry: Owned) => { checkPhysical(entry); if (entry.revoking) throw new Error("Native browser is retiring."); if (entry.proxy && !entry.proxy.alive() || entry.channelHealthy && !entry.channelHealthy()) throw new Error("Native browser private channel failed."); if (entry.controller && approvedNativeController() !== entry.controller.command) throw new Error("The approved browser controller changed."); };
  const checkScope = (entry: Owned, context = entry.context) => { checkResources(entry); if (route(context) !== entry.route) throw new Error("Native browser target configuration changed."); if (entry.backend !== "obscura" && options.audienceOf?.(context.threadId) && options.audienceOf(context.threadId) !== "team") throw new Error("Native desktop audience changed."); };
  const checkOwned = (entry: Owned) => { checkScope(entry); if (entry.admitted) options.guestCurrent?.(entry.context); };
  const egressCurrent = (entry: Owned) => { checkScope(entry); if (!options.guestEgressCurrent) throw new Error("The shared browser egress authority is unavailable."); options.guestEgressCurrent(entry.context); };
  const admitted = async <T>(entry: Owned, current: () => void, run: (guard: () => void) => Promise<T>, operation = true, viewerCurrent?: () => void): Promise<T> => {
    const actor = entry.context;
    const before = () => { current(); viewerCurrent?.(); if (entry.context !== actor) throw new Error("Native browser actor changed."); checkScope(entry); };
    const admit = viewerCurrent ? options.guestViewerAdmit : options.guestAdmit;
    before(); if (!admit || viewerCurrent && !options.guestViewerCurrent) throw new Error("Native desktop admission is unavailable.");
    let release: (() => void) | undefined, dispatched = false;
    try {
      const reservation = await admit(entry.context, before);
      if (typeof reservation === "function") release = reservation;
      else if (reservation !== undefined) throw new Error("Invalid native desktop admission.");
      const guard = () => { before(); if (viewerCurrent) options.guestViewerCurrent!(entry.context); else checkOwned(entry); };
      guard(); dispatched = operation; if (operation) entry.operations = (entry.operations ?? 0) + 1;
      const result = await run(guard); guard(); release?.(); return result;
    } catch (error) {
      if (dispatched && release) (entry.reservations ??= new Set()).add(release);
      else release?.();
      throw error;
    } finally { if (dispatched) entry.operations = Math.max(0, (entry.operations ?? 0) - 1); }
  };
  const key = (context: DualBrowserContext) => options.key32 ?? Buffer.from(browserEngineEncryptionKey(storageContext(context).dataDir), "hex");
  const entryFor = (context: DualBrowserContext) => { const entry = owned.get(context.session); if (!entry || !sameContext(entry.context, context)) throw new Error("Native browser authentication context changed."); checkOwned(entry); return entry; };
  const planGuest = async (context: DualBrowserContext, firefox = false): Promise<Guest> => {
    if (process.platform !== "linux" || process.arch !== "x64" || !["/usr/bin/docker", "/usr/local/bin/docker"].some(existsSync)) throw new DualBrowserUnavailableError("qutebrowser", "Native desktop browsing requires a verified Linux x64 Docker runtime.", false);
    if (options.audienceOf?.(context.threadId) !== undefined && options.audienceOf(context.threadId) !== "team") throw new DualBrowserUnavailableError("qutebrowser", "Private audiences require a dedicated desktop before GUI browsing is available.", false);
    if (!options.guestCurrent || !options.guestAdmit) throw new DualBrowserUnavailableError("qutebrowser", "The desktop ownership authority is unavailable.", false);
    const computer = computerFor(context), physicalOwner = physicalContext(context);
    let command: string, prefix: string[], id: string;
    let target: LocalVmTarget | undefined;
    const mount = computer === "vps" ? vpsBrowserProfileMount(options.cfg, physicalOwner.botId) : qutebrowserProfileMount(physicalOwner.botId, physicalOwner.dataDir);
    if (!mount) throw new DualBrowserUnavailableError("qutebrowser", "Configure vps.browserDataDir as a private absolute directory on the VPS.", false);
    if (computer === "vps") {
      const alias = options.vpsAlias ? options.vpsAlias(context.botId) : vpsSshAlias(options.cfg); if (!alias || !context.profile && options.vpsMode?.(context.botId) === "shared") throw new DualBrowserUnavailableError("qutebrowser", "A verified per-bot VPS is required.", false);
      command = ["/usr/bin/docker", "/usr/local/bin/docker"].find(existsSync)!; prefix = vpsDockerArgs(alias, []); id = vpsContainerName(physicalOwner.botId);
    } else if (computer === "vm" || computer === undefined) {
      target = localFor(context);
      if (!target.key.startsWith("bot:") || !target.quteProfile || target.quteProfile.source !== qutebrowserProfileMount(physicalOwner.botId, physicalOwner.dataDir).source) throw new DualBrowserUnavailableError("qutebrowser", "Native browsing requires a per-bot desktop with a private profile mount.", false);
      command = ["/usr/bin/docker", "/usr/local/bin/docker"].find(existsSync)!; prefix = []; id = target.containerName;
    } else throw new DualBrowserUnavailableError("qutebrowser", "Native browsing requires a verified per-bot Linux desktop.", false);
    const env = guestCliEnv(computer === "vps" ? ssh.path : undefined);
    let inspected: GuestInspection[];
    try { inspected = JSON.parse((await nativeCommand(command, [...prefix, "inspect", id], env, 5_000)).stdout); }
    catch (error) { if (/No such (?:object|container)/i.test(String((error as { stderr?: unknown }).stderr ?? ""))) throw new DualBrowserUnavailableError("qutebrowser", "Start this bot's private desktop before opening its native browser.", false); throw error; }
    if (!inspected[0]?.State?.Running) throw new DualBrowserUnavailableError("qutebrowser", "Start this bot's private desktop before opening its native browser.", false);
    const image = JSON.parse((await nativeCommand(command, [...prefix, "image", "inspect", IMAGE], env, 5_000)).stdout) as GuestInspection[];
    if (!nativeGuestIsSafe(inspected[0], image[0], physicalOwner, target, mount)) throw new DualBrowserUnavailableError("qutebrowser", "The per-bot guest image, mounts or security prerequisites are unavailable.", false);
    id = inspected[0].Id!;
    const profile = `${mount.destination}/${digest(context.session)}`;
    const daemonId: unknown = JSON.parse((await nativeCommand(command, [...prefix, "info", "--format", "{{json .ID}}"], env, 5_000)).stdout);
    if (typeof daemonId !== "string" || !daemonId || daemonId.length > 256) throw new Error("Invalid Docker host identity.");
    const guest: Guest = { env, command, prefix, id, profile, image: inspected[0].Image!, daemonId, mount };
    const mounts = JSON.parse((await nativeCommand(command, [...prefix, "inspect", "--format", "{{json .Mounts}}", id], env, 5_000)).stdout) as Array<{ Type: string; Source: string; Destination: string; RW: boolean }>;
    if (!mounts.some(row => row.Type === "bind" && row.Source === mount.source && row.Destination === mount.destination && row.RW)) throw new DualBrowserUnavailableError("qutebrowser", "The guest has no verified private browser profile mount.", false);
    if (firefox) return guest;
    const result = JSON.parse(await guestRun(guest, GUEST_PROBE)) as { qute?: string };
    if (result.qute !== "3.7.0") throw new DualBrowserUnavailableError("qutebrowser", "The guest browser version has not been verified.", false);
    return guest;
  };
  const firefoxArgs = (guest: Guest, context: DualBrowserContext, proxy: number, window?: DesktopWindow) =>
    ["firefox", desktopProfileKey(context.botId, context.session), guest.profile, String(proxy), window ? JSON.stringify(window) : "open", digest(browserRecipientOwnerId(context)), context.session];
  const retire = async (context: DualBrowserContext, current: () => void, purge: boolean): Promise<void> => {
    current(); const entry = owned.get(context.session);
    if (!entry || !sameContext(entry.context, context) && purge) { if (purge) await purgeRetained(context.dataDir, context.botId, current, context.session, context.profile); return; }
    let lifecycleCurrent = current;
    if (!sameContext(entry.context, context)) {
      if (!context.profile || !sameRecipient(entry.context, context)) throw new Error("Refusing cleanup of a foreign native browser.");
      const readCurrent = () => { current(); checkScope(entry, context); if (!options.guestExportCurrent) throw new Error("Shared browser lifecycle authority is unavailable."); options.guestExportCurrent(context); };
      readCurrent();
      if (entry.guest) { const candidate = await planGuest(context); readCurrent(); if (candidate.id !== entry.guest.id || candidate.daemonId !== entry.guest.daemonId || candidate.image !== entry.guest.image) throw new Error("The shared browser retirement guest changed."); }
      lifecycleCurrent = () => { current(); if (route(context) !== entry.route) throw new Error("Shared browser lifecycle target changed."); options.guestExportCurrent!(context); };
    }
    const guard = () => { lifecycleCurrent(); checkPhysical(entry); }; guard(); entry.ready = false; entry.revoking = true;
    let failure: unknown, channelCleanup: Promise<void> | undefined;
    const closeChannels = () => channelCleanup ??= (async () => {
      nativeSpecs.delete(entry.id);
      const results = await Promise.allSettled([entry.closeCdp?.(), entry.proxy?.close()]);
      const errors = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
      if (errors.length) throw new AggregateError(errors, "Native private channel cleanup is uncertain.");
    })();
    const deadline = performance.now() + 8_000, remaining = () => Math.max(1, Math.ceil(deadline - performance.now()));
    try {
      if (entry.obscura) await entry.obscura.close(guard);
      if (entry.guest && entry.backend === "firefox" && entry.launched) {
        if (!entry.firefox || !entry.proxy) throw new Error("Firefox launch identity is uncertain. Check the assigned desktop before retrying.");
        const guest = entry.guest;
        if (JSON.parse(await guestDocker(guest, ["info", "--format", "{{json .ID}}"])) !== guest.daemonId) throw new Error("The Firefox desktop host changed.");
        guard();
        const stopped = await guestRun(guest, desktopBrowserProgram, firefoxArgs(guest, entry.context, entry.proxy.port, entry.firefox));
        if (stopped.trim() !== "stopped") throw new Error("Firefox did not confirm shutdown.");
        guard();
        if (purge) await guestRun(guest, purgeGuestBrowserProfileProgram, [guest.profile, JSON.stringify(entry.firefox)], 8_000);
      } else if (entry.guest && entry.launched) {
        if (!entry.record) throw new Error("Qutebrowser launch identity is uncertain; refusing an automatic retry or cleanup.");
        const guest = entry.guest, controller = entry.controller;
        guard();
        const controllerClose = async () => {
          if (!controller) return;
          if (controller.env.AGENT_BROWSER_SESSION !== `q${digest(entry.id).slice(0, 24)}` || controller.env.AGENT_BROWSER_SOCKET_DIR !== entry.controllerSockets?.directory || controller.env.AGENT_BROWSER_NAMESPACE !== "qutebrowser" || approvedNativeController() !== controller.command) throw new Error("The owned controller identity changed before retirement.");
          if (!await closeBrowserSession(controller.command, browserRuntimeEnv(controller.env), Math.min(250, remaining()))) throw new Error("The owned browser controller did not retire safely.");
          guard();
        };
        const metadata = async () => {
          const [rawDaemon, rawState] = await Promise.all([
            guestDocker(guest, ["info", "--format", "{{json .ID}}"], Math.min(2_000, remaining())),
            guestDocker(guest, ["inspect", "--format", "{{json .State}}", guest.id], Math.min(2_000, remaining())).catch(error => { if (!/No such (?:object|container)/i.test(String((error as { stderr?: unknown }).stderr ?? ""))) throw error; return '{"Running":false}'; }),
          ]); guard();
          if (JSON.parse(rawDaemon) !== guest.daemonId) throw new Error("The captured browser Docker host changed.");
          return (JSON.parse(rawState) as { Running?: boolean }).Running === true;
        };
        const [stoppedController, guestState] = await Promise.allSettled([controllerClose(), metadata()]);
        if (stoppedController.status === "rejected") failure = stoppedController.reason;
        if (guestState.status === "rejected") throw guestState.reason;
        const running = guestState.value;
        void closeChannels().catch(() => {});
        guard();
        if (running) {
          await guestRun(guest, GUEST_STOP, [guest.profile, entry.id, JSON.stringify(entry.record), "retain", String(remaining())], remaining()); guard();
          if (purge) { await guestRun(guest, purgeGuestBrowserProfileProgram, [guest.profile, JSON.stringify(entry.record)], 8_000); guard(); }
        } else if (purge) await purgeStoppedGuestProfile(guest, entry.record, guard);
        else throw new Error("The stopped browser guest requires explicit profile cleanup.");

      }
    } catch (error) { failure = error; }
    finally {
      try { await closeChannels(); } catch (error) { failure ??= error; }
    }
    if (failure) throw failure;
    await entry.controllerSockets?.close();
    for (const release of entry.reservations ?? []) release(); entry.reservations?.clear();
    guard();
    if (purge) { const auth = storageContext(context); await purgeObscuraAuthProfiles(auth.dataDir, auth.botId, guard, context.session); await deleteBrowserAuthVault(auth.dataDir, auth.botId, context.session, guard); }
    guard(); entry.closing = true; if (owned.get(context.session) === entry) owned.delete(context.session);
  };
  const purgeRetained = async (rootDir: string, actorId: string, current: () => void, onlySession?: string, profile?: BrowserProfileIdentity): Promise<void> => {
    const recipient = { dataDir: rootDir, botId: actorId, profile }, dataDir = browserRecipientDataDir(rootDir, recipient), botId = browserRecipientVaultId(recipient), ownerId = browserRecipientOwnerId(recipient);
    const binding = profile ? await readNativeProfileBinding(rootDir, profile, current) : undefined;
    const eraseVault = async () => {
      if (process.platform !== "linux") {
        for (const directory of [nativeAuthBotDirectory(dataDir, botId), browserAuthVaultBotDirectory(dataDir, botId)]) {
          const retained = await lstat(directory).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; });
          current();
          if (retained) throw new Error("Retained native browser authentication requires verified Linux cleanup.");
        }
        return;
      }
      await purgeObscuraAuthProfiles(dataDir, botId, current, onlySession); current();
      if (onlySession) await deleteBrowserAuthVault(dataDir, botId, onlySession, current);
      else await deleteBrowserAuthVaultBot(dataDir, botId, current);
    };
    current();
    for (const entry of owned.values()) if (entry.context.dataDir === rootDir && (profile ? entry.context.profile?.partitionId === profile.partitionId : !entry.context.profile && entry.context.botId === actorId) && (!onlySession || entry.context.session === onlySession)) { await retire(entry.context, current, true); current(); }
    if (profile && !binding) { await eraseVault(); return; }
    const remote = binding ? binding.computer === "vps" : options.botComputer(actorId) === "vps";
    const profileCfg = binding?.remoteBase ? { ...options.cfg, vps: { ...options.cfg.vps, browserDataDir: binding.remoteBase } } : options.cfg;
    const mount = remote ? vpsBrowserProfileMount(profileCfg, ownerId) : qutebrowserProfileMount(ownerId, dataDir);
    if (!mount) { if (existsSync(browserAuthVaultBotDirectory(dataDir, botId))) throw new Error("Restore vps.browserDataDir before deleting retained native browser state."); await eraseVault(); return; }
    const alias = remote ? binding?.alias ?? (options.vpsAlias ? options.vpsAlias(actorId) : vpsSshAlias(options.cfg)) : null;
    if (remote && !alias) throw new Error("Restore the bot's VPS SSH alias before deleting its retained native profile.");
    const retained = await retainedBrowserProfilesExist(mount.source, onlySession, remote ? { alias: alias!, base: profileCfg.vps!.browserDataDir! } : undefined);
    if (!retained && !profile) { current(); await eraseVault(); return; }
    current();
    const command = ["/usr/bin/docker", "/usr/local/bin/docker"].find(existsSync);
    if (!command) throw new Error("Docker is required to delete retained private native browser profiles.");
    const prefix = alias ? vpsDockerArgs(alias, []) : [], target = remote ? undefined : perBotLocalVmTarget(ownerId, dataDir), name = remote ? vpsContainerName(ownerId) : target!.containerName;
    const env = guestCliEnv(remote ? ssh.path : undefined);
    const read = async (args: string[]) => (await nativeCommand(command, [...prefix, ...args], env, 5_000)).stdout;
    let detail: GuestInspection | undefined;
    try { detail = JSON.parse(await read(["inspect", name]))[0]; }
    catch (error) { if (!/No such (?:object|container)/i.test(String((error as { stderr?: unknown }).stderr ?? ""))) throw error; }
    current();
    if (!detail && !retained && binding) {
      if (JSON.parse(await read(["info", "--format", "{{json .ID}}"])) !== binding.daemonId) throw new Error("The profile cleanup Docker host changed.");
      current(); await eraseVault(); return;
    }
    const image = JSON.parse(await read(["image", "inspect", detail?.Image ?? IMAGE]))[0] as GuestInspection; current();
    const context = { botId: ownerId, dataDir, session: "native-profile-cleanup", threadId: "native-profile-cleanup" };
    if (detail ? !nativeGuestIsSafe(detail, image, context, target, mount, true) : !imageLabelsMatch(image.Config?.Labels) || !image.Id || !/^(?:sha256:)?[a-f0-9]{64}$/.test(image.Id)) throw new Error("Refusing retained profile cleanup on an unverified guest or image.");
    const daemonId: unknown = JSON.parse(await read(["info", "--format", "{{json .ID}}"])) ; current();
    if (typeof daemonId !== "string" || !daemonId || daemonId.length > 256 || binding && daemonId !== binding.daemonId) throw new Error("Invalid cleanup Docker host identity.");
    const guest: Guest = { env, command, prefix, id: detail?.Id ?? name, profile: mount.destination, image: image.Id!, daemonId, mount };
    const running = detail?.State?.Running === true;
    let raw: string;
    try { raw = running ? await guestRun(guest, discoverGuestBrowserProfilesProgram, [mount.destination, digest(ownerId), ...(onlySession ? [onlySession] : [])]) : await isolatedProfileCommand(guest, discoverGuestBrowserProfilesProgram, [mount.destination, digest(ownerId), ...(onlySession ? [onlySession] : [])], current); }
    catch (error) { if (remote && !detail && /bind source path does not exist/i.test(String((error as { stderr?: unknown }).stderr ?? ""))) { await eraseVault(); return; } throw error; }
    current();
    const profiles: unknown = JSON.parse(raw);
    if (!Array.isArray(profiles) || profiles.length > 1000) throw new Error("Invalid retained native profile inventory.");
    for (const item of profiles) {
      current();
      if (!item || typeof item.session !== "string" || !/^[A-Za-z0-9_.-]{1,96}$/.test(item.session) || item.profile !== `${mount.destination}/${digest(item.session)}` || !Number.isSafeInteger(item.profileDevice) || !Number.isSafeInteger(item.profileInode)) throw new Error("Retained native profile recipient changed.");
      const scope = { ...guest, profile: item.profile }, record = item.record ? verifiedLaunchRecord(item.record, item.record.generation, true) : { profileDevice: item.profileDevice, profileInode: item.profileInode };
      if (record.profileDevice !== item.profileDevice || record.profileInode !== item.profileInode) throw new Error("Retained native profile identity changed.");
      if (running && item.record) { const generation = verifiedLaunchRecord(item.record, item.record.generation, true).generation; await guestRun(scope, GUEST_STOP, [scope.profile, String(generation), JSON.stringify(record), "retain", "8000"], 8_000); current(); }
      if (running) await guestRun(scope, purgeGuestBrowserProfileProgram, [scope.profile, JSON.stringify(record)], 8_000);
      else await purgeStoppedGuestProfile(scope, record, current);
      current();
    }
    await eraseVault(); current();
    if (profile && detail?.Id) {
      if (JSON.parse(await read(["info", "--format", "{{json .ID}}"])) !== binding!.daemonId) throw new Error("The profile cleanup Docker host changed.");
      current(); await read(["rm", "-f", detail.Id]); current();
    }
  };
  const provisionProfileOwned = async (context: DualBrowserContext, current: () => void): Promise<void> => {
    if (!context.profile) throw new Error("Explicit browser profile provisioning requires a profile recipient.");
    const computer = computerFor(context), alias = computer === "vps" ? options.vpsAlias ? options.vpsAlias(context.botId) : vpsSshAlias(options.cfg) : null;
    await provisionNativeProfileGuestOwned({ dataDir: context.dataDir, profile: context.profile, computer: computer === "vps" ? "vps" : "vm", cfg: options.cfg, vpsAlias: alias, vpsSsh: ssh, vmLifecycle: options.vmLifecycle }, current);
  };
  const prepareOwned = async (backend: DualBrowserBackend, context: DualBrowserContext, spec: BrowserSpawnSpec, current: () => void): Promise<void> => {
      current();
      if (owned.has(context.session) || spec.args?.length !== 1 || !/^[a-f0-9-]{36}$/.test(spec.args[0]) || spec.command !== `openbot-${backend}-native` || spec.env.AGENT_BROWSER_NAMESPACE !== backend || spec.env.AGENT_BROWSER_SESSION !== context.session || spec.env.AGENT_BROWSER_NATIVE_ROUTE !== digest(route(context))) throw new Error("Native browser plan no longer matches its owner.");
      const entry: Owned = { context: { ...context }, route: route(context), backend, id: spec.args[0] }; owned.set(context.session, entry);
      const physical = () => { checkResources(entry); if (!context.profile && route(entry.context) !== entry.route) throw new Error("Native browser target configuration changed."); }, guard = () => { current(); checkOwned(entry); };
      let releaseAdmission: (() => void) | undefined;
      try {
      if (context.profile) await prepareBrowserRecipientDataDir(context.dataDir, context, guard);
      if (backend === "obscura") {
        const binary = resolveObscuraBinary(options.obscuraCandidates); if (!binary) throw new DualBrowserUnavailableError(backend, "Verified Obscura binaries are unavailable.", false);
        let port = await (options.egressPort ?? (session => browserEgress.open(session)))(context.session); guard();
        if (context.profile) { entry.proxy = await openGuardedSocksBridge(port, physical, () => egressCurrent(entry)); port = entry.proxy.port; }
        entry.obscura = createObscuraSession({ scope: { ...storageContext(context), namespace: "obscura", guestId: `host-${process.pid}`, connectionId: entry.id, assertCurrent: physical }, key32: key(context), aclTools: options.aclTools ?? { setfacl: "/usr/bin/setfacl", getfacl: "/usr/bin/getfacl" }, binary, env: obscuraProcessEnv(process.env), proxyUrl: `socks5://127.0.0.1:${port}` });
        if (entry.obscura.spec.command !== spec.command || entry.obscura.spec.args?.[0] !== entry.id) throw new Error("Native browser binding differs from its plan.");
        if (context.profile) { await admitted(entry, current, async scoped => { await entry.obscura!.prepare(scoped); }, false); entry.admitted = true; }
        else await entry.obscura.prepare(guard);
        guard(); entry.ready = true;
        guard(); return;
      }
      const admission = await options.guestAdmit!(context, guard);
      if (typeof admission === "function") releaseAdmission = admission;
      else if (admission !== undefined) throw new Error("Invalid native desktop admission.");
      guard(); entry.admitted = true; guard();
      if (context.profile) await provisionProfileOwned(context, guard);
      entry.guest = await planGuest(context, backend === "firefox"); guard();
      if (spec.env.OPENBOT_NATIVE_GUEST && entry.guest.id !== spec.env.OPENBOT_NATIVE_GUEST) throw new Error("The resolved browser guest was replaced before preparation.");
      const gate = await (options.egressPort ?? (session => browserEgress.open(session)))(context.session); guard();
      entry.proxy = await openGuestProxy(entry.guest, gate, physical, context.profile ? () => egressCurrent(entry) : undefined); guard();
      if (backend === "firefox") {
        entry.launched = true;
        const window = desktopWindow(await guestRun(entry.guest, desktopBrowserProgram, firefoxArgs(entry.guest, context, entry.proxy.port), 25_000));
        if (!window) {
          entry.launched = false;
          throw new DualBrowserUnavailableError("firefox", "Firefox could not start on the assigned desktop.", false);
        }
        entry.firefox = window; guard(); entry.ready = true;
        return;
      }
      let record: { port?: number; generation?: string; refused?: boolean; uncertain?: boolean };
      entry.launched = true;
      try { record = JSON.parse(await guestRun(entry.guest, GUEST_LAUNCH, [entry.guest.profile, entry.id, String(entry.proxy.port), digest(browserRecipientOwnerId(context)), context.session])); }
      catch { throw new Error("Qutebrowser launch outcome is uncertain; recovery must retire this owned generation before retrying."); }
      if (record.refused === true) { entry.launched = false; throw new DualBrowserUnavailableError(backend, "Qutebrowser refused to start before spawning; close any existing profile owner and verify private profile permissions.", false); }
      const acknowledged = verifiedLaunchRecord(record, entry.id);
      entry.record = Object.freeze(acknowledged);
      entry.cdpPort = acknowledged.port;
      guard();
      let version: { webSocketDebuggerUrl?: string };
      try { version = JSON.parse(await guestRun(entry.guest, GUEST_DISCOVER, [String(record.port)], 9_000)); }
      catch (cause) { throw Object.assign(new DualBrowserUnavailableError(backend, "Qutebrowser did not expose its private CDP endpoint."), { cause }); }
      guard(); const endpoint = new URL(version.webSocketDebuggerUrl ?? "");
      if (endpoint.protocol !== "ws:" || !["127.0.0.1", "localhost"].includes(endpoint.hostname) || Number(endpoint.port) !== entry.cdpPort || !/^\/devtools\/browser\/[A-Za-z0-9-]+$/.test(endpoint.pathname)) throw new Error("Invalid guest Qutebrowser endpoint.");
      entry.path = endpoint.pathname;
      await guestRun(entry.guest, GUEST_VERIFY, [JSON.stringify(entry.record)]); guard();
      const controller = approvedNativeController(); if (!controller) throw new DualBrowserUnavailableError(backend, "The approved browser controller disappeared.", false);
      const proxy = await cdpProxy(entry.guest, entry.cdpPort, entry.path, entry.record!, () => { physical(); entry.proxy!.check(); }); entry.server = proxy.server; entry.sockets = proxy.sockets; entry.closeCdp = proxy.closeOwned; entry.channelHealthy = proxy.healthy; guard();
      entry.controllerSockets = await privateControllerSockets(`q${digest(entry.id).slice(0, 24)}`); guard();
      entry.controller = { command: controller, args: ["mcp"], env: { AGENT_BROWSER_SESSION: `q${digest(entry.id).slice(0, 24)}`, AGENT_BROWSER_SOCKET_DIR: entry.controllerSockets.directory, AGENT_BROWSER_NAMESPACE: backend, AGENT_BROWSER_CDP: proxy.url, AGENT_BROWSER_RESTORE_SAVE: "never", AGENT_BROWSER_NO_WEBMCP: "1" } };
      nativeSpecs.set(entry.id, { logicalSession: context.session, check: () => { physical(); entry.proxy!.check(); if (approvedNativeController() !== controller) throw new Error("The approved browser controller changed."); }, spec: entry.controller, run: (caller, run, viewerCurrent) => admitted(entry, caller, run, true, viewerCurrent) }); entry.ready = true;
      } finally { releaseAdmission?.(); }
  };
  const provisionProfile = (context: DualBrowserContext, current: () => void): Promise<void> => {
    if (!context.profile) throw new Error("Explicit profile provisioning requires a profile.");
    return withBrowserProfileDataLock(context.dataDir, context.profile, current, () => provisionProfileOwned(context, current));
  };
  return {
    status() {
      const obscura = resolveObscuraBinary(options.obscuraCandidates) !== null;
      const active = [...owned.values()].filter(entry => { try { checkOwned(entry); return entry.ready; } catch { return false; } });
      const activeBackends = [...new Set(active.map(entry => entry.backend))];
      const qutebrowser = active.some(entry => entry.backend === "qutebrowser" && nativeSpecs.has(entry.id));
      const qutePrerequisites = process.platform === "linux" && process.arch === "x64" && ["/usr/bin/docker", "/usr/local/bin/docker"].some(existsSync) && approvedNativeController() !== null;
      return { obscura: { available: obscura, state: obscura ? activeBackends.includes("obscura") ? "ready" : "cold" : "missing", missing: obscura ? [] : ["Verified Obscura binaries are unavailable."] }, qutebrowser: { available: qutebrowser, state: qutebrowser ? "ready" : qutePrerequisites ? "cold" : "missing", missing: qutePrerequisites ? [] : ["The approved Linux x64 Docker browser controller is unavailable."] }, activeBackends };
    },
    available(backend, context) {
      if (backend === "obscura") return resolveObscuraBinary(options.obscuraCandidates) !== null;
      if (process.platform !== "linux" || process.arch !== "x64" || backend === "qutebrowser" && !approvedNativeController() || !options.guestAdmit || !options.guestCurrent || !["/usr/bin/docker", "/usr/local/bin/docker"].some(existsSync) || options.audienceOf?.(context.threadId) && options.audienceOf(context.threadId) !== "team") return false;
      if (computerFor(context) === "vps") return (Boolean(context.profile) || options.vpsMode?.(context.botId) !== "shared") && (options.vpsAlias ? options.vpsAlias(context.botId) : vpsSshAlias(options.cfg)) !== null;
      const target = localFor(context);
      return target.key.startsWith("bot:") && Boolean(target.quteProfile);
    },
    async resolve(backend, context) {
      const plannedRoute = route(context);
      if (context.profile && (!options.guestAdmit || !options.guestCurrent || !options.guestEgressCurrent)) throw new DualBrowserUnavailableError(backend, "Shared browser profile authority is unavailable.", false);
      if (backend === "obscura") {
        if (!resolveObscuraBinary(options.obscuraCandidates)) throw new DualBrowserUnavailableError(backend, "Verified Obscura binaries are unavailable.", false);
      } else if (backend === "qutebrowser" && !approvedNativeController()) throw new DualBrowserUnavailableError(backend, "The approved browser controller is unavailable.", false);
      let guest: Guest | undefined;
      if (backend !== "obscura") {
        try { guest = await planGuest(context, backend === "firefox"); }
        catch (error) { if (!context.profile || !(error instanceof DualBrowserUnavailableError) || !error.message.startsWith("Start this bot's private desktop")) throw error; }
      }
      if (route(context) !== plannedRoute) throw new Error("Native browser target changed during resolution.");
      const id = randomUUID();
      return { command: `openbot-${backend}-native`, args: [id], env: { AGENT_BROWSER_NAMESPACE: backend, AGENT_BROWSER_SESSION: context.session, AGENT_BROWSER_NATIVE_ROUTE: digest(plannedRoute), ...(guest ? { OPENBOT_NATIVE_GUEST: guest.id } : {}) } };
    },
    prepare: (backend, context, spec, current) => context.profile ? withBrowserProfileDataLock(context.dataDir, context.profile, current, () => prepareOwned(backend, context, spec, current)) : prepareOwned(backend, context, spec, current),
    async admit(context, current) {
      current(); const entry = owned.get(context.session);
      if (!entry || !sameRecipient(entry.context, context)) throw new Error("Native browser authentication context changed.");
      if (!sameContext(entry.context, context)) {
        if (!context.profile || entry.operations || entry.reservations?.size) throw new Error("The shared browser is busy or its actor cannot transfer.");
        const before = () => { current(); checkScope(entry, context); };
        before(); const candidate = entry.guest ? await planGuest(context) : undefined; before();
        if (entry.guest && (!candidate || candidate.id !== entry.guest.id || candidate.daemonId !== entry.guest.daemonId || candidate.image !== entry.guest.image)) throw new Error("The shared browser physical guest changed.");
        const release = await options.guestAdmit?.(context, before);
        try { before(); options.guestCurrent?.(context); entry.obscura?.invalidateReferences(before); before(); entry.context = { ...context }; }
        finally { if (typeof release === "function") release(); }
        return;
      }
      await admitted(entry, current, async guard => guard(), false);
    },
    async export(context, current) {
      current(); const entry = owned.get(context.session);
      if (!entry || !(context.profile ? sameRecipient(entry.context, context) : sameContext(entry.context, context))) throw new Error("Native browser authentication context changed.");
      if (entry.backend !== "qutebrowser") return;
      if (!entry.guest || !entry.cdpPort || !entry.path) throw new Error("The Qutebrowser export endpoint is incomplete.");
      const guard = () => { current(); checkScope(entry, context); (options.guestExportCurrent ?? options.guestCurrent)?.(context); entry.proxy?.check(); };
      guard();
      if (context.profile) {
        const candidate = await planGuest(context); guard();
        if (candidate.id !== entry.guest.id || candidate.daemonId !== entry.guest.daemonId || candidate.image !== entry.guest.image) throw new Error("The shared browser export guest changed.");
      }
      await guestRun(entry.guest, GUEST_VERIFY, [JSON.stringify(entry.record)]); guard();
      const channel = privateStream(entry.guest, entry.cdpPort);
      const connection = await openQutebrowserExportTransport({ stream: channel.stream, endpoint: { backend: "qutebrowser", namespace: "qutebrowser", connectionId: entry.id, guestLoopbackPort: entry.cdpPort, devtoolsPath: entry.path, assertCurrent: guard }, closeOwned: channel.close });
      let failure: unknown;
      try {
        guard(); const { targetInfos } = await connection.client.send("Target.getTargets"); guard();
        if (!Array.isArray(targetInfos)) throw new Error("Qutebrowser target inventory is unavailable.");
        const anchor = targetInfos.find((target: Record<string, unknown>) => target.type === "page" && typeof target.targetId === "string" && typeof target.browserContextId === "string") as { targetId: string; browserContextId: string } | undefined;
        if (!anchor) throw new Error("Qutebrowser did not prove a named export context.");
        const auth = storageContext(context);
        await exportFromQutebrowserCdp(connection.client, auth.dataDir, auth.botId, key(context), { ...auth, targetId: anchor.targetId, browserContextId: anchor.browserContextId, assertCurrent: guard }); guard();
      } catch (error) { failure = error; }
      const closed = await connection.close();
      if (failure) throw failure;
      if (!closed) throw new Error("Qutebrowser export channel cleanup is uncertain.");
    },
    async hydrate(context, targetUrl, current) {
      current(); const entry = entryFor(context);
      if (!entry.obscura) return { hydratedCookies: 0 };
      const result = await entry.obscura.hydrate(targetUrl, () => { current(); checkOwned(entry); });
      current(); checkOwned(entry); entry.ready = result.requiresEscalation !== true; return result;
    },
    teardown: (context, current) => context.profile ? withBrowserProfileDataLock(context.dataDir, context.profile, current, () => retire(context, current, false)) : retire(context, current, false),
    purge: (context, current) => context.profile ? withBrowserProfileDataLock(context.dataDir, context.profile, current, () => retire(context, current, true)) : retire(context, current, true),
    purgeBot: (dataDir, botId, current) => purgeRetained(dataDir, botId, current),
    purgeProfile: (dataDir, profile, current) => withBrowserProfileDataLock(dataDir, profile, current, async lock => {
      const captured = await captureBrowserProfileData(lock, current);
      try { await purgeRetained(dataDir, "profile", current, undefined, profile); current(); if (!(await captured.remove(current)).removed) throw new Error("The shared browser workspace was retained; profile cleanup remains pending."); }
      finally { await captured.close(); }
    }),
    provisionProfile,
  };
}
