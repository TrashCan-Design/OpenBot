// BYO Linux VPS: Docker's SSH transport reaches the user's daemon; one Cua MCP container per bot.
import { checkDesktop, sharedDesktopProbe } from "./vps-readiness.ts";
import { createHash, randomBytes } from "node:crypto";

import {
  BASE_IMAGE,
  CUA_DRIVER_VERSION,
  CUA_SOCKET,
  IMAGE as CUA_IMAGE,
  cuaExecArgs,
  dockerSecurityIsHardened,
  imageLabelsMatch,
  managedImageDockerfile,
  wholeScreenshot,
  SCREENSHOT_TRANSFER,
  type DockerHardeningConfig,
  BASE_IMAGE_DIGEST,
  BASE_IMAGE_LABEL,
  DRIVER_LABEL,
  IMAGE_LAYER_LABEL,
  IMAGE_LAYER_VERSION,
  MANAGED_LABEL,
  OPENBOT_BASE_IMAGE_LABEL,
  OPENBOT_DRIVER_LABEL,
  OPENBOT_IMAGE_LAYER_LABEL,
  OPENBOT_MANAGED_LABEL,
} from "./container-computer.ts";
import { PER_BOT_VPS_MEMORY, PIDS_LIMIT, considerSharedDesktopMemory, raisePidsLimit, sharedProvisionMemory } from "./container-limits.ts";
import { DATA_DIR, isValidSshAlias, vpsSshAlias, type AppConfig } from "./config.ts";
import { augmentedPath } from "./env-path.ts";
import { sharedVpsOwnerId } from "./shared-vps.ts";

import { VpsViewerTransport, viewerEnvironment } from "./vps-viewer-transport.ts";
import { prepareVpsSsh, type VpsSshSetup } from "./vps-ssh.ts";
import { loadEnvironmentId } from "./environment.ts";
import { SPAWNED_PROXIES } from "./proxy-paths.ts";
import { privateDockerIpv4, runVpsCommand, openVpsDesktopBridge, type VpsDesktopBridge, type VpsPrivateStream } from "./vps-tunnel.ts";
import { prepareVpsBrowserProfile, vpsBrowserProfileMount } from "./vps-browser-profile.ts";
export { vpsSshTunnelArgs } from "./vps-tunnel.ts";

export const VPS_IMAGE = CUA_IMAGE;
export const OPENBOT_VPS_MANAGED_LABEL = "com.openbot.vps";
export const OPENBOT_VPS_CONTAINER_LABEL = "com.openbot.container";
export const OPENBOT_VPS_ENVIRONMENT_LABEL = "com.openbot.environment";
export const OPENBOT_VPS_VIEWER_LABEL = "com.openbot.vps-viewer";
export const OPENBOT_VPS_CONTAINER_PREFIX = "openbot-vps";
export const VPS_MANAGED_LABEL = "com.openmausbot.vps";
export const VPS_CONTAINER_LABEL = "com.openmausbot.container";
export const VPS_ENVIRONMENT_LABEL = "com.openmausbot.environment";
export const VPS_VIEWER_LABEL = "com.openmausbot.vps-viewer";
export const VPS_CONTAINER_PREFIX = "openmausbot-vps";
// Lazy: index must finish data migration and take the writer lease before this may create the data directory.
let vpsEnvironmentIdCache: string | null = null;
function vpsEnvironmentId(): string {
  if (!vpsEnvironmentIdCache) vpsEnvironmentIdCache = loadEnvironmentId(DATA_DIR);
  return vpsEnvironmentIdCache;
}
// ssh + docker need this long to tear down a remote exec over a WAN; an orphaned exec keeps the driver socket busy.
const COMMAND_TIMEOUT_TERM_GRACE_MS = 5_000;
// killCliTree also waits up to one second for the forced group exit.
const COMMAND_TIMEOUT_KILL_GRACE_MS = COMMAND_TIMEOUT_TERM_GRACE_MS + 1_000;

const CONTAINER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/;
const CONTAINER_ID = /^[a-f0-9]{12,64}$/i;
const FULL_CONTAINER_ID = /^[a-f0-9]{64}$/i;
const MANAGED_VPS_CONTAINER_NAME = /^(?:(?:openbot-vps|openmausbot-vps)-[a-z0-9]{1,12}-[a-f0-9]{12}|openbot-vps-profile-[a-f0-9]{64})$/;
const IMAGE_ID = /^sha256:[a-f0-9]{64}$/i;
const SCREENSHOT_PATH = "/tmp/openbot-vps-preview.png";
const VIEWER_VERSION = "1";
const lifecycleLocks = new Map<string, Promise<void>>();

/** The app config reloads in place: across awaits it could inspect one host and mutate another. */
function snapshotVpsConfig(cfg: AppConfig): AppConfig {
  const sshAlias = vpsSshAlias(cfg);
  return sshAlias ? { vps: { sshAlias, ...(cfg.vps?.browserDataDir ? { browserDataDir: cfg.vps.browserDataDir } : {}) }, ...(cfg.browserEngine?.engine ? { browserEngine: { engine: cfg.browserEngine.engine } } : {}) } : {};
}

export function vpsLifecycleBusy(alias?: string): boolean {
  return alias ? lifecycleLocks.has(`${alias}:${vpsContainerName(sharedVpsOwnerId(alias))}`) : lifecycleLocks.size > 0;
}
const LOCK_ACQUIRE_TIMEOUT_MS = 5_000;
const STATUS_CACHE_TTL_MS = 10_000;
const statusCache = new Map<string, { status: VpsComputerStatus; expiresAt: number }>();
const pendingStatuses = new Map<string, Promise<VpsComputerStatus>>();
const pendingProvisions = new Map<string, Promise<VpsComputerStatus>>();
const SCREENSHOT_BUDGET_MS = 45_000;
const SCREENSHOT_CLEANUP_BUDGET_MS = 10_000;
const PREPARATION_LOCK_TIMEOUT_MS = SCREENSHOT_BUDGET_MS + LOCK_ACQUIRE_TIMEOUT_MS;
type VpsScreenshot = { png: string; format: "png" | "jpeg" };
const pendingScreenshots = new Map<string, Promise<VpsScreenshot>>();
const viewerConnections = new WeakMap<VpsComputerStatus, { privateIp: string; password: string }>();
const REMOTE_VIEWER_GRACE_MS = 30_000;
const SHARED_VIEWER_INSPECTION_MS = 6_000;
const NATIVE_VIEWER_LIFETIME_MS = 8 * 60 * 60_000;
interface DesktopTunnel {
  bridge: VpsDesktopBridge; alias: string; containerId: string; imageId: string; password: string;
  joinUrl: string; expiry: ReturnType<typeof setTimeout>; viewers: number; localViewer: boolean;
  endpoints: Set<VpsDesktopBridge>; open(current: () => void): Promise<VpsPrivateStream>;
}
const transport = new VpsViewerTransport();
const desktopTunnels = new Map<string, DesktopTunnel>();
const closingDesktopTunnels = new Map<VpsDesktopBridge, string>();
const closingDesktopTasks = new Map<VpsDesktopBridge, Promise<void>>();
function retireDesktopBridge(bridge: VpsDesktopBridge, botId: string): Promise<void> {
  const pending = closingDesktopTasks.get(bridge); if (pending) return pending;
  closingDesktopTunnels.set(bridge, botId); const work = bridge.close(); closingDesktopTasks.set(bridge, work);
  void work.then(() => { closingDesktopTasks.delete(bridge); closingDesktopTunnels.delete(bridge); }, () => closingDesktopTasks.delete(bridge));
  return work;
}

function invalidateVpsStatus(key: string): void {
  transport.discard(key);
  statusCache.delete(key);
  // An inspection begun before a mutation must not be joined or republish its result after it.
  pendingStatuses.delete(key);
}

export interface VpsCommandOptions {
  input?: string;
  timeoutMs?: number;
  termGraceMs?: number;
}

export type VpsCommandRunner = (
  args: string[],
  options?: VpsCommandOptions,
) => Promise<{ stdout: string; stderr: string }>;

export type VpsLifecycleAction = "provision" | "start" | "stop" | "remove";

export function vpsStartsForTurn(input: { wants: "cloud" | "vm" | "local" | "off" | undefined; autoStartVps?: boolean; automationSource?: string }): boolean {
  if (input.wants === "cloud") return true;
  if (input.wants !== undefined) return false;
  return input.autoStartVps === true || Boolean(input.automationSource);
}

export function vpsUnavailableHint(input: { automationSource?: string; autoStartVps?: boolean; reachable?: boolean }): string {
  if (input.automationSource) return "This scheduled run tried to start the VPS computer and could not reach it. Check the VPS connection in Settings → API keys.";
  if (input.autoStartVps || input.reachable === false) return "Check the VPS connection in Settings → API keys.";
  return input.reachable ? "Open Computer and enable Start VPS automatically, or choose Cloud computer to start it manually." : "";
}

export interface VpsComputerStatus {
  configured: boolean;
  sshAlias: string | null;
  daemonUp: boolean;
  image: boolean;
  imageMatches: boolean;
  managed: boolean;
  container: "running" | "stopped" | "missing";
  network: "private" | "unsafe" | "unknown";
  mounts: "none" | "unsafe" | "unknown";
  security: "hardened" | "unsafe" | "unknown";
  desktopReady: boolean;
  desktop_error: string | null;
  ready: boolean;
  problem: string | null;
  image_ref: string;
  base_image_ref: string;
  driver_version: string;
  container_name: string;
  container_id: string | null; memoryBytes?: number; memoryHostBytes?: number; memoryDeferred?: boolean;
  image_id: string | null;
}

export interface ManagedVpsOwner {
  botId: string;
  name: string;
  inUse: boolean;
}

export interface ManagedVpsInventoryInstance {
  name: string;
  state: "created" | "restarting" | "running" | "removing" | "paused" | "exited" | "dead" | "unknown";
  /** The SSH alias whose host holds this container. */
  vpsAlias: string;
  ownerBotId: string | null;
  ownerName: string | null;
  orphaned: boolean;
  inUse: boolean;
}

export interface ManagedVpsInventory {
  configured: boolean;
  available: boolean;
  /** Every alias the listing covers: the default first, then each bot's own. */
  vpsAliases: string[];
  problem: string | null;
  instances: ManagedVpsInventoryInstance[];
}

function containerNamePart(botId: string): string {
  return botId.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12) || "bot";
}

export function isProfileVpsContainerName(name: string): boolean { return /^openbot-vps-profile-[a-f0-9]{64}$/.test(name); }

export function vpsContainerName(botId: string): string {
  const profile = /^openbot-browser-profile-([a-f0-9]{64})$/.exec(botId); if (profile) return `openbot-vps-profile-${profile[1]}`;
  const hash = createHash("sha256").update(botId).digest("hex").slice(0, 12);
  return `${OPENBOT_VPS_CONTAINER_PREFIX}-${containerNamePart(botId)}-${hash}`;
}

export function vpsDockerArgs(alias: string, args: string[]): string[] {
  if (!isValidSshAlias(alias)) {
    throw new Error("invalid VPS SSH config alias");
  }
  return ["-H", `ssh://${alias}`, ...args];
}

export function stopDesktopTunnel(botId: string): boolean {
  const tunnel = desktopTunnels.get(botId);
  if (!tunnel) return false;
  desktopTunnels.delete(botId);
  clearTimeout(tunnel.expiry);
  for (const bridge of [...tunnel.endpoints, tunnel.bridge]) void retireDesktopBridge(bridge, botId).catch(() => {});
  return true;
}

export function closeVpsDesktopTunnel(botId: string) {
  const tunnel = desktopTunnels.get(botId);
  if (tunnel?.viewers) {
    tunnel.localViewer = false;
    clearTimeout(tunnel.expiry);
    return { closed: false };
  }
  return { closed: stopDesktopTunnel(botId) };
}

export async function closeAllVpsDesktopTunnels(targetId?: string): Promise<void> {
  if (!targetId) transport.discard();
  for (const botId of desktopTunnels.keys()) if (targetId === undefined || targetId === botId) stopDesktopTunnel(botId);
  const pending = [...closingDesktopTunnels].filter(([, id]) => targetId === undefined || id === targetId);
  const results = await Promise.allSettled(pending.map(([bridge, id]) => retireDesktopBridge(bridge, id)));
  if (results.some(result => result.status === "rejected")) throw new Error("Private VPS viewer cleanup is uncertain.");
}

export async function vpsDesktopConnection(botId: string, current: () => void = () => {}) {
  current(); const tunnel = desktopTunnels.get(botId);
  if (!tunnel || !tunnel.bridge.live()) return;
  const check = () => { current(); if (desktopTunnels.get(botId) !== tunnel || !tunnel.bridge.live()) throw new Error("Private VPS viewer generation changed."); };
  let retained = false, released = false;
  const endpoint = await openVpsDesktopBridge({ current: check, open: async () => { check(); if (!retained) throw new Error("Private VPS viewer was not admitted."); return tunnel.open(check); } });
  try { check(); } catch (error) { await endpoint.close(); throw error; }
  tunnel.endpoints.add(endpoint);
  const close = () => { tunnel.endpoints.delete(endpoint); void retireDesktopBridge(endpoint, botId).catch(() => {}); };
  const expiry = setTimeout(close, 10_000); expiry.unref();
  return {
    port: endpoint.port, password: tunnel.password,
    live: () => { try { check(); return endpoint.live(); } catch { return false; } },
    retain: () => {
      check(); if (retained || released) return () => {};
      retained = true; clearTimeout(expiry); tunnel.viewers++;
      if (!tunnel.localViewer) clearTimeout(tunnel.expiry);
      return () => {
        if (released) return; released = true; retained = false; tunnel.viewers--; close();
        if (!tunnel.viewers && !tunnel.localViewer && desktopTunnels.get(botId) === tunnel) {
          tunnel.expiry = setTimeout(() => stopDesktopTunnel(botId), REMOTE_VIEWER_GRACE_MS); tunnel.expiry.unref();
        }
      };
    },
  };
}

export function defaultRunner(args: string[], options: VpsCommandOptions = {}): Promise<{ stdout: string; stderr: string }> {
  const ssh = prepareVpsSsh(DATA_DIR, augmentedPath());
  return runVpsCommand("docker", args, { ...process.env, PATH: ssh.path }, options);
}

function emptyStatus(botId: string, alias: string | null): VpsComputerStatus {
  return {
    configured: Boolean(alias),
    sshAlias: alias,
    daemonUp: false,
    image: false,
    imageMatches: false,
    managed: false,
    container: "missing",
    network: "unknown",
    mounts: "unknown",
    security: "unknown",
    desktopReady: false,
    desktop_error: null,
    ready: false,
    problem: alias ? "Docker over SSH is not reachable" : "Configure a VPS SSH alias in Settings → API keys",
    image_ref: VPS_IMAGE,
    base_image_ref: BASE_IMAGE,
    driver_version: CUA_DRIVER_VERSION,
    container_name: vpsContainerName(botId),
    container_id: null,
    image_id: null,
  };
}

/** Docker and Podman report "No such object/image/container"; any other inspect failure is transport, not absence. */
function isMissingObjectMessage(message: string): boolean {
  return /no such (object|image|container)/i.test(message);
}

function transportFailure(message: string): string {
  if (/timed out/i.test(message)) {
    return "Docker over SSH failed while checking the VPS: the connection timed out. Check that the VPS is online, SSH is reachable from this computer, and Docker is running on the VPS, then retry. No computer was reset.";
  }
  return `Docker over SSH failed while checking the VPS: ${message.trim().slice(0, 200) || "unknown transport error"}`;
}

function viewerPassword(env: string[] | undefined): string | null {
  const value = env?.find((entry) => entry.startsWith("VNC_PW="))?.slice("VNC_PW=".length);
  return value && /^[A-Za-z0-9_-]{8,128}$/.test(value) ? value : null;
}

function hasNoHostMounts(detail: {
  Mounts?: unknown;
  HostConfig?: { Binds?: string[] | null; VolumesFrom?: string[] | null };
}, botId?: string, cfg: AppConfig = {}): boolean {
  const profile = botId && vpsBrowserProfileMount(cfg, botId);
  const mounts = detail.Mounts as Array<{ Type?: string; Source?: string; Destination?: string; RW?: boolean }> | undefined;
  return Boolean(
    Array.isArray(detail.Mounts) &&
    (detail.Mounts.length === 0 || detail.Mounts.length === 1 && profile && mounts?.[0]?.Type === "bind" && mounts[0].Source === profile.source && mounts[0].Destination === profile.destination && mounts[0].RW === true) &&
    (!detail.HostConfig?.Binds || detail.HostConfig.Binds.length === 0) &&
    (!detail.HostConfig?.VolumesFrom || detail.HostConfig.VolumesFrom.length === 0)
  );
}

function hasNoPublishedPorts(config: {
  NetworkMode?: string;
  PortBindings?: Record<string, unknown> | null;
  PublishAllPorts?: boolean;
} | undefined, networks?: Record<string, unknown> | null, ports?: Record<string, unknown[] | null> | null): boolean {
  if (!config) return false;
  const networkMode = (config.NetworkMode ?? "").toLowerCase();
  if (!["default", "bridge"].includes(networkMode)) return false;
  const attached = Object.keys(networks ?? {}).map((name) => name.toLowerCase());
  if (attached.length !== 1 || !["default", "bridge"].includes(attached[0]!)) return false;
  return (
    config.PublishAllPorts !== true &&
    !Object.values(ports ?? {}).some(value => value !== null && (!Array.isArray(value) || value.length > 0)) &&
    !Object.values(config.PortBindings ?? {}).some((value) => Array.isArray(value) && value.length > 0)
  );
}

function statusProblem(status: VpsComputerStatus, botId: string): string | null {
  if (!status.configured) return "Configure a VPS SSH alias in Settings → API keys";
  if (!status.daemonUp) return "Docker over SSH could not reach the VPS; check the SSH alias and Docker on the VPS";
  if (status.managed && status.container !== "missing" && !status.imageMatches && botId.startsWith("openbot-shared-desktop:")) return "Replace the shared VPS desktop in the Screen panel to use the current image. Replacing it deletes files stored in that desktop.";
  if (!status.image) return `Prepare the pinned OpenBot Cua image on the VPS (Driver ${CUA_DRIVER_VERSION})`;
  if (status.container === "missing") return "No OpenBot container exists for this bot on the VPS";
  if (!status.imageMatches) return "The VPS container uses an incompatible or untrusted OpenBot image";
  if (!status.managed) return "The VPS container name is occupied by a container OpenBot did not create";
  if (status.network === "unsafe") return "The VPS container uses an unapproved network or publishes ports; refusing to use it";
  if (status.mounts === "unsafe") return "The VPS container has host mounts; refusing to use it";
  if (status.security === "unsafe") return "The VPS container has unsupported privilege, isolation, or automatic-removal settings";
  if (status.container === "stopped") return "The OpenBot VPS container is stopped";
  if (status.desktop_error) return `The VPS Cua desktop failed to start: ${status.desktop_error}`;
  if (!status.desktopReady) return "The VPS container started, but Cua Driver is not ready yet";
  return null;
}

async function computeVpsComputerStatus(
  cfg: AppConfig,
  botId: string,
  runner: VpsCommandRunner,
  mode: "full" | "viewer" | "shared-status" = "full",
): Promise<VpsComputerStatus> {
  const alias = vpsSshAlias(cfg);
  const viewerOnly = mode === "viewer";
  const status = emptyStatus(botId, alias);
  if (!alias) return status;
  const deadline = mode === "shared-status" ? Date.now() + 36_000 : Infinity;
  const run = async (args: string[], timeoutMs = 10_000, input?: string) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("Desktop status check timed out");
    return runner(vpsDockerArgs(alias, args), { timeoutMs: Math.min(timeoutMs, remaining), input });
  };
  // Retry only read-only inspections, never an exec or mutation whose outcome a lost connection hides.
  const inspect = async (args: string[]) => {
    try { return await run(args); }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/timed out|connection reset by peer|broken pipe/i.test(message)) throw error;
      return run(args);
    }
  };

  let inspectedImageId: string | null = null;
  let combined: unknown[] | undefined;
  try {
    if (mode !== "full") {
      try {
        const pair = JSON.parse((await inspect(["inspect", VPS_IMAGE, status.container_name])).stdout);
        if (!Array.isArray(pair) || pair.length !== 2) throw new Error("Incomplete Docker inspection");
        combined = pair;
      } catch (error) {
        if (viewerOnly || !isMissingObjectMessage(error instanceof Error ? error.message : String(error))) throw error;
      }
    }
    const inspected = (combined ?? JSON.parse((await inspect(["image", "inspect", VPS_IMAGE])).stdout)) as Array<{
      Id?: string;
      id?: string;
      Config?: { Labels?: Record<string, string> };
      config?: { Labels?: Record<string, string>; labels?: Record<string, string> };
    }>;
    status.daemonUp = true;
    const image = inspected[0];
    const labels = image?.Config?.Labels ?? image?.config?.Labels ?? image?.config?.labels;
    const imageId = image?.Id ?? image?.id;
    inspectedImageId = imageId && IMAGE_ID.test(imageId) ? imageId : null;
    status.image_id = inspectedImageId;
    status.image = Boolean(inspectedImageId) && imageLabelsMatch(labels);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!isMissingObjectMessage(message)) {
      status.problem = transportFailure(message);
      return status;
    }
    status.daemonUp = true;
    status.image = false;
  }

  try {
    const inspected = (combined?.slice(1) ?? JSON.parse((await inspect(["inspect", status.container_name])).stdout)) as Array<{
      Config?: { Image?: string; Labels?: Record<string, string>; Env?: string[] };
      HostConfig?: DockerHardeningConfig & {
        Binds?: string[] | null;
        VolumesFrom?: string[] | null;
        NetworkMode?: string;
        PortBindings?: Record<string, unknown> | null;
        PublishAllPorts?: boolean;
      };
      Id?: string;
      id?: string;
      Image?: string;
      NetworkSettings?: { Networks?: Record<string, { IPAddress?: string }> | null; Ports?: Record<string, unknown[] | null> | null };
      Mounts?: unknown;
      State?: { Running?: boolean; StartedAt?: string };
    }>;
    const detail = inspected[0];
    const labels = detail?.Config?.Labels;
    const containerId = detail?.Id ?? detail?.id;
    status.container_id = containerId && CONTAINER_ID.test(containerId) ? containerId : null; if (typeof detail?.HostConfig?.Memory === "number") status.memoryBytes = detail.HostConfig.Memory;
    status.container = detail?.State?.Running ? "running" : "stopped";
    status.imageMatches =
      status.image &&
      Boolean(status.container_id) &&
      (detail?.Config?.Image === VPS_IMAGE || detail?.Config?.Image === inspectedImageId) &&
      Boolean(inspectedImageId) &&
      detail?.Image === inspectedImageId &&
      imageLabelsMatch(labels) &&
      (labels?.[OPENBOT_VPS_VIEWER_LABEL] ?? labels?.[VPS_VIEWER_LABEL]) === VIEWER_VERSION;
    const environmentLabel = labels?.[OPENBOT_VPS_ENVIRONMENT_LABEL] ?? labels?.[VPS_ENVIRONMENT_LABEL];
    const isManaged = (labels?.[OPENBOT_VPS_MANAGED_LABEL] ?? labels?.[VPS_MANAGED_LABEL]) === "1";
    const containerLabel = labels?.[OPENBOT_VPS_CONTAINER_LABEL] ?? labels?.[VPS_CONTAINER_LABEL];
    status.managed =
      isManaged &&
      containerLabel === status.container_name &&
      (environmentLabel === undefined || environmentLabel === vpsEnvironmentId());
    if (!viewerOnly && status.managed && status.container_id) raisePidsLimit(status.container_id, detail?.HostConfig?.PidsLimit, run);
    const memoryLock = vpsLockKey(cfg, botId);
    if (!viewerOnly && status.managed && botId.startsWith("openbot-shared-desktop:") && !(memoryLock && lifecycleLocks.has(memoryLock))) await considerSharedDesktopMemory(status, run, detail?.State?.StartedAt);
    status.network = hasNoPublishedPorts(detail?.HostConfig, detail?.NetworkSettings?.Networks, detail?.NetworkSettings?.Ports) ? "private" : "unsafe";
    status.mounts = hasNoHostMounts(detail ?? {}, botId, cfg) ? "none" : "unsafe";
    status.security = dockerSecurityIsHardened(detail?.HostConfig, { restartPolicy: "any" })
      ? "hardened"
      : "unsafe";

    const privateIp = Object.values(detail?.NetworkSettings?.Networks ?? {})[0]?.IPAddress;
    const password = viewerPassword(detail?.Config?.Env);
    if (status.managed && privateIp && privateDockerIpv4(privateIp) && password) {
      viewerConnections.set(status, { privateIp, password });
    }

    const containerRef = status.container_id;
    const canProbe =
      status.container === "running" &&
      status.image &&
      status.imageMatches &&
      status.managed &&
      status.network === "private" &&
      status.mounts === "none" &&
      status.security === "hardened";
    if (viewerOnly && canProbe && containerRef) {
      // RFB verifies viewer readiness. Keep this inspection out of the Cua health cache.
      status.ready = viewerConnections.has(status);
      return status;
    }
    if (canProbe && containerRef) {
      try {
        if (mode === "shared-status") {
          const result = await run(sharedDesktopProbe(containerRef), 25_000);
          if (result.stdout.trim() !== "desktop-ready") throw new Error("Incomplete VPS desktop readiness check");
        } else {
          await checkDesktop(containerRef, run);
        }
        status.desktopReady = true;
      } catch (error) {
        status.desktopReady = false;
        status.desktop_error = error instanceof Error ? error.message.slice(0, 320) : null;
        if (mode !== "shared-status") try {
          const errorLog = await run(
            ["exec", containerRef, "tail", "-n", "4", "/var/log/supervisor/cua-driver.error.log"],
            10_000,
          );
          status.desktop_error =
            errorLog.stdout.replace(/\s+/g, " ").trim().slice(0, 320) || status.desktop_error;
        } catch {
        }
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isMissingObjectMessage(message)) {
      status.container = "missing";
    } else {
      status.daemonUp = false;
      status.problem = transportFailure(message);
      return status;
    }
  }

  status.problem = statusProblem(status, botId);
  status.ready = status.problem === null;
  return status;
}

export async function vpsComputerStatus(
  cfg: AppConfig,
  botId: string,
  runner: VpsCommandRunner = defaultRunner,
): Promise<VpsComputerStatus> {
  cfg = snapshotVpsConfig(cfg);
  const key = vpsLockKey(cfg, botId);
  const cacheable = runner === defaultRunner && key !== null;
  if (cacheable) {
    const capture = pendingScreenshots.get(key);
    if (capture) await capture.catch(() => {});
    const cached = statusCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.status;
    const pending = pendingStatuses.get(key);
    if (pending) return pending;
  }
  const inspection = computeVpsComputerStatus(cfg, botId, runner, botId.startsWith("openbot-shared-desktop:") ? "shared-status" : "full");
  if (cacheable) pendingStatuses.set(key, inspection);
  try {
    const status = await inspection;
    if (cacheable && pendingStatuses.get(key) === inspection && !lifecycleLocks.has(key)) {
      statusCache.set(key, { status, expiresAt: Date.now() + STATUS_CACHE_TTL_MS });
    }
    return status;
  } finally {
    if (cacheable && pendingStatuses.get(key) === inspection) pendingStatuses.delete(key);
  }
}

const VPS_INVENTORY_LIMIT = 256;
const VPS_INVENTORY_STATES = new Set<ManagedVpsInventoryInstance["state"]>([
  "created",
  "restarting",
  "running",
  "removing",
  "paused",
  "exited",
  "dead",
]);

type ManagedVpsAliasScan = Pick<ManagedVpsInventory, "available" | "problem" | "instances"> & { containerIds: Map<string, string> };

function inventoryFailure(alias: string, error: unknown): ManagedVpsAliasScan {
  const detail = (error instanceof Error ? error.message : String(error))
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 200);
  return {
    available: false,
    problem: `Docker over SSH could not list managed computers on ${alias}${detail ? `: ${detail}` : ""}`,
    instances: [],
    containerIds: new Map(),
  };
}

function managedVpsState(value: unknown, running: unknown): ManagedVpsInventoryInstance["state"] {
  const state = typeof value === "string" ? value.toLowerCase() : "";
  if (VPS_INVENTORY_STATES.has(state as ManagedVpsInventoryInstance["state"])) {
    return state as ManagedVpsInventoryInstance["state"];
  }
  if (running === true) return "running";
  if (running === false) return "exited";
  return "unknown";
}

async function scanManagedVpsAlias(
  alias: string,
  owners: ManagedVpsOwner[],
  runner: VpsCommandRunner,
): Promise<ManagedVpsAliasScan> {
  try {
    const listed = await runner(vpsDockerArgs(alias, [
      "container",
      "ls",
      "--all",
      "--filter",
      `label=${VPS_MANAGED_LABEL}=1`,
      "--format",
      "{{.ID}}",
    ]), { timeoutMs: 20_000 });
    const ids = [...new Set(listed.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))];
    if (ids.length > VPS_INVENTORY_LIMIT || ids.some((id) => !CONTAINER_ID.test(id))) {
      throw new Error("the VPS returned an invalid or unexpectedly large managed-container list");
    }
    if (ids.length === 0) {
      return { available: true, problem: null, instances: [], containerIds: new Map() };
    }

    const inspected = await runner(
      vpsDockerArgs(alias, ["container", "inspect", ...ids]),
      { timeoutMs: 20_000 },
    );
    const details = JSON.parse(inspected.stdout) as unknown;
    if (!Array.isArray(details) || details.length !== ids.length) {
      throw new Error("the VPS returned an incomplete managed-container inventory");
    }

    const ownerByName = new Map(owners.flatMap((owner) => {
      const current = vpsContainerName(owner.botId);
      const names = isProfileVpsContainerName(current) ? [current]
        : [current, `${VPS_CONTAINER_PREFIX}${current.slice(OPENBOT_VPS_CONTAINER_PREFIX.length)}`];
      return names.map(name => [name, owner] as const);
    }));
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const containerIds = new Map<string, string>();
    const instances: ManagedVpsInventoryInstance[] = [];
    for (const raw of details) {
      if (!raw || typeof raw !== "object") throw new Error("the VPS returned a malformed managed container");
      const detail = raw as {
        Id?: unknown;
        Name?: unknown;
        Config?: { Labels?: unknown };
        State?: { Status?: unknown; Running?: unknown };
      };
      const id = typeof detail.Id === "string" ? detail.Id.toLowerCase() : "";
      const name = typeof detail.Name === "string" ? detail.Name.replace(/^\//, "") : "";
      const labels = detail.Config?.Labels;
      const listedId = ids.find((candidate) => id.startsWith(candidate.toLowerCase()));
      if (
        !FULL_CONTAINER_ID.test(id) ||
        !listedId ||
        seenIds.has(listedId) ||
        !MANAGED_VPS_CONTAINER_NAME.test(name) ||
        seenNames.has(name) ||
        !labels ||
        typeof labels !== "object" ||
        ((labels as Record<string, unknown>)[OPENBOT_VPS_MANAGED_LABEL] ?? (labels as Record<string, unknown>)[VPS_MANAGED_LABEL]) !== "1" ||
        ((labels as Record<string, unknown>)[OPENBOT_VPS_CONTAINER_LABEL] ?? (labels as Record<string, unknown>)[VPS_CONTAINER_LABEL]) !== name
      ) {
        throw new Error("the VPS returned a managed container whose identity could not be verified");
      }
      const owner = ownerByName.get(name);
      const environmentLabel =
        (labels as Record<string, unknown>)[OPENBOT_VPS_ENVIRONMENT_LABEL] ??
        (labels as Record<string, unknown>)[VPS_ENVIRONMENT_LABEL];
      seenIds.add(listedId);
      seenNames.add(name);
      // Another installation may share this daemon: never return an id that would make its container removable.
      if (environmentLabel !== vpsEnvironmentId() && !(environmentLabel === undefined && owner)) {
        continue;
      }
      if (isProfileVpsContainerName(name)) continue;
      containerIds.set(name, id);
      instances.push({
        name,
        state: managedVpsState(detail.State?.Status, detail.State?.Running),
        vpsAlias: alias,
        ownerBotId: owner?.botId ?? null,
        ownerName: owner?.name ?? null,
        orphaned: !owner,
        inUse: owner?.inUse === true,
      });
    }
    if (seenIds.size !== ids.length) {
      throw new Error("the VPS returned an incomplete managed-container inventory");
    }
    return { available: true, problem: null, instances, containerIds };
  } catch (error) {
    return inventoryFailure(alias, error);
  }
}

export async function listManagedVpsComputers(
  cfg: AppConfig,
  owners: ManagedVpsOwner[],
  runner: VpsCommandRunner = defaultRunner,
  vpsAliases?: string[],
): Promise<ManagedVpsInventory> {
  const defaultAlias = vpsSshAlias(snapshotVpsConfig(cfg));
  const scanning = [...new Set((vpsAliases?.length ? vpsAliases : defaultAlias ? [defaultAlias] : []).filter(isValidSshAlias))];
  if (scanning.length === 0) {
    return { configured: false, available: false, vpsAliases: [], problem: null, instances: [] };
  }
  // Concurrently: one dead host must not delay the others behind its timeouts. Promise.all keeps
  // alias order, so the aggregate below matches the old serial loop exactly.
  const scans = await Promise.all(scanning.map((alias) => scanManagedVpsAlias(alias, owners, runner)));
  const problem = scans.find((scan) => !scan.available)?.problem ?? null;
  const instances = scans.flatMap((scan) => scan.instances).sort((left, right) =>
    Number(left.orphaned) - Number(right.orphaned) ||
    (left.ownerName ?? left.name).localeCompare(right.ownerName ?? right.name) ||
    left.vpsAlias.localeCompare(right.vpsAlias),
  );
  return { configured: true, available: scans.every((scan) => scan.available), vpsAliases: scanning, problem, instances };
}

export function vpsContainerRunArgs(containerName: string, imageRef = VPS_IMAGE, viewerSecret = randomBytes(18).toString("base64url"), memory = PER_BOT_VPS_MEMORY, botId?: string, cfg: AppConfig = {}): string[] {
  if (!CONTAINER_NAME.test(containerName) || (imageRef !== VPS_IMAGE && !IMAGE_ID.test(imageRef))) {
    throw new Error("invalid managed VPS container or image reference");
  }
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(viewerSecret)) throw new Error("invalid managed VPS viewer secret");
  const profile = botId && vpsBrowserProfileMount(cfg, botId);
  return [
    "run",
    "-d",
    "--name",
    containerName,
    "--label",
    `${OPENBOT_VPS_MANAGED_LABEL}=1`,
    "--label",
    `${OPENBOT_VPS_CONTAINER_LABEL}=${containerName}`,
    "--label",
    `${OPENBOT_VPS_ENVIRONMENT_LABEL}=${vpsEnvironmentId()}`,
    "--label",
    `${OPENBOT_VPS_VIEWER_LABEL}=${VIEWER_VERSION}`,
    "--label",
    `${OPENBOT_MANAGED_LABEL}=1`,
    "--label",
    `${OPENBOT_DRIVER_LABEL}=${CUA_DRIVER_VERSION}`,
    "--label",
    `${OPENBOT_BASE_IMAGE_LABEL}=${BASE_IMAGE_DIGEST}`,
    "--label",
    `${OPENBOT_IMAGE_LAYER_LABEL}=${IMAGE_LAYER_VERSION}`,
    "--label",
    `${VPS_MANAGED_LABEL}=1`,
    "--label",
    `${VPS_CONTAINER_LABEL}=${containerName}`,
    "--label",
    `${VPS_ENVIRONMENT_LABEL}=${vpsEnvironmentId()}`,
    "--label",
    `${VPS_VIEWER_LABEL}=${VIEWER_VERSION}`,
    "--label",
    `${MANAGED_LABEL}=1`,
    "--label",
    `${DRIVER_LABEL}=${CUA_DRIVER_VERSION}`,
    "--label",
    `${BASE_IMAGE_LABEL}=${BASE_IMAGE_DIGEST}`,
    "--label",
    `${IMAGE_LAYER_LABEL}=${IMAGE_LAYER_VERSION}`,
    "--memory",
    memory,
    "--memory-swap",
    memory,
    "--cpus",
    "2",
    "--pids-limit", String(PIDS_LIMIT),
    "--network",
    "bridge",
    "--ipc",
    "private",
    "--cgroupns",
    "private",
    "--cap-drop",
    "ALL",
    "--cap-add",
    "SETUID",
    "--cap-add",
    "SETGID",
    "--shm-size",
    "512m",
    // Without a restart policy Docker leaves the container down after a VPS reboot; unless-stopped still honors Stop.
    "--restart",
    "unless-stopped",
    ...(profile ? ["--mount", `type=bind,source=${profile.source},target=${profile.destination}`] : []),
    "-e",
    `VNC_PW=${viewerSecret}`,
    imageRef,
  ];
}

function assertUsableContainer(status: VpsComputerStatus) {
  if (
    !status.image ||
    !status.imageMatches ||
    !status.managed ||
    status.network !== "private" ||
    status.mounts !== "none" ||
    status.security !== "hardened"
  ) {
    throw Object.assign(new Error(status.problem ?? "The existing VPS container is unsafe or incompatible"), {
      status: 409,
    });
  }
}

async function prepareVpsImage(alias: string, runner: VpsCommandRunner) {
  await runner(vpsDockerArgs(alias, ["pull", BASE_IMAGE]), { timeoutMs: 10 * 60_000 });
  await runner(vpsDockerArgs(alias, ["build", "-t", VPS_IMAGE, "-"]), {
    input: managedImageDockerfile(),
    timeoutMs: 10 * 60_000,
  });
}

async function waitForVpsReady(
  cfg: AppConfig,
  botId: string,
  runner: VpsCommandRunner,
  budgetMs = 60_000,
): Promise<VpsComputerStatus> {
  const alias = vpsSshAlias(cfg);
  const deadline = Date.now() + budgetMs;
  let budgetExpired = false;
  const boundedRunner: VpsCommandRunner = async (args, options = {}) => {
    const remaining = deadline - Date.now() - COMMAND_TIMEOUT_KILL_GRACE_MS;
    if (remaining <= 0) {
      budgetExpired = true;
      throw new Error("VPS desktop readiness timed out");
    }
    try {
      return await runner(args, { ...options, timeoutMs: Math.min(options.timeoutMs ?? 120_000, remaining) });
    } catch (error) {
      if (Date.now() >= deadline - COMMAND_TIMEOUT_KILL_GRACE_MS) budgetExpired = true;
      throw error;
    }
  };
  let status = await computeVpsComputerStatus(cfg, botId, boundedRunner);
  let delayMs = 500;
  while (!status.ready && alias && !budgetExpired && Date.now() < deadline) {
    if (
      !status.daemonUp ||
      !status.image ||
      !status.imageMatches ||
      !status.managed ||
      status.container !== "running" ||
      status.network !== "private" ||
      status.mounts !== "none" ||
      status.security !== "hardened"
    ) {
      return status;
    }
    await new Promise((resolve) => {
      const sleep = setTimeout(resolve, Math.min(delayMs, Math.max(0, deadline - Date.now())));
      sleep.unref?.();
    });
    delayMs = Math.min(delayMs * 2, 4_000);
    const container = status.container_id ?? status.container_name;
    const driverAnswers = await boundedRunner(
      vpsDockerArgs(alias, cuaExecArgs(["status", "--socket", CUA_SOCKET], { container })),
      { timeoutMs: 10_000 },
    ).then(
      () => true,
      () => false,
    );
    if (budgetExpired) break;
    if (!driverAnswers && Date.now() < deadline) continue;
    const next = await computeVpsComputerStatus(cfg, botId, boundedRunner);
    if (!budgetExpired) status = next;
  }
  if (budgetExpired) return {
    ...status,
    ready: false,
    desktopReady: false,
    desktop_error: "VPS desktop readiness timed out",
    problem: "The VPS desktop did not become ready in time — retry when the connection recovers",
  };
  return status;
}

async function withVpsLifecycleLock<T>(key: string, operation: () => Promise<T>, acquireTimeoutMs = LOCK_ACQUIRE_TIMEOUT_MS): Promise<T> {
  const previous = lifecycleLocks.get(key);
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  lifecycleLocks.set(key, current);
  if (previous) {
    let acquireTimer: ReturnType<typeof setTimeout> | undefined;
    const acquired = await Promise.race([
      previous.then(() => true),
      new Promise<boolean>((resolve) => {
        acquireTimer = setTimeout(() => resolve(false), acquireTimeoutMs);
        acquireTimer.unref?.();
      }),
    ]);
    if (acquireTimer) clearTimeout(acquireTimer);
    if (!acquired) {
      // This slot opens only when the holder's does, so a later caller never runs beside the long operation.
      void previous.then(() => {
        release();
        if (lifecycleLocks.get(key) === current) lifecycleLocks.delete(key);
      });
      throw Object.assign(new Error("the VPS is being prepared — try again shortly"), { status: 409 });
    }
  }
  try {
    return await operation();
  } finally {
    release();
    if (lifecycleLocks.get(key) === current) lifecycleLocks.delete(key);
  }
}

function vpsLockKey(cfg: AppConfig, botId: string): string | null {
  const alias = vpsSshAlias(cfg);
  return alias ? `${alias}:${vpsContainerName(botId)}` : null;
}

export async function removeManagedVpsComputer(
  cfg: AppConfig,
  owners: ManagedVpsOwner[],
  containerName: string,
  confirmName: string,
  runner: VpsCommandRunner = defaultRunner,
): Promise<{ removed: true; name: string }> {
  cfg = snapshotVpsConfig(cfg);
  const alias = vpsSshAlias(cfg);
  if (!alias) {
    throw Object.assign(new Error("VPS is not configured — add an SSH config alias in Settings → API keys"), { status: 409 });
  }
  if (!MANAGED_VPS_CONTAINER_NAME.test(containerName)) {
    throw Object.assign(new Error("invalid managed VPS computer name"), { status: 400 });
  }
  if (isProfileVpsContainerName(containerName)) throw Object.assign(new Error("Delete this dedicated browser guest through its browser profile."), { status: 409 });
  const key = `${alias}:${containerName}`;
  return withVpsLifecycleLock(key, async () => {
    invalidateVpsStatus(key);
    const scan = await scanManagedVpsAlias(alias, owners, runner);
    if (!scan.available) {
      throw Object.assign(new Error(scan.problem ?? "VPS computer inventory is unavailable"), { status: 503 });
    }
    const instance = scan.instances.find((candidate) => candidate.name === containerName);
    if (!instance) throw Object.assign(new Error("managed VPS computer not found"), { status: 404 });
    if (instance.inUse) {
      throw Object.assign(new Error("this VPS computer is in use — stop its bot's work first"), { status: 409 });
    }
    if (confirmName !== instance.name) {
      throw Object.assign(new Error("confirmation no longer matches this VPS computer — refresh and try again"), { status: 400 });
    }

    const containerId = scan.containerIds.get(instance.name);
    if (!containerId || !FULL_CONTAINER_ID.test(containerId)) {
      throw Object.assign(new Error("the VPS computer identity could not be revalidated"), { status: 409 });
    }
    try {
      // The immutable ID, not the name: a same-name replacement must not receive this removal.
      await runner(vpsDockerArgs(alias, ["rm", "-f", containerId]), { timeoutMs: 2 * 60_000 });
    } catch (error) {
      invalidateVpsStatus(key);
      const detail = (error instanceof Error ? error.message : String(error))
        .replace(/[\r\n\t]+/g, " ")
        .trim()
        .slice(0, 200);
      throw Object.assign(
        new Error(`The VPS refused to remove this computer${detail ? `: ${detail}` : ""}`),
        { status: 502 },
      );
    }
    invalidateVpsStatus(key);
    if (instance.ownerBotId) stopDesktopTunnel(instance.ownerBotId);
    return { removed: true, name: instance.name };
  });
}

export async function stopOutdatedSharedVps(cfg: AppConfig, container: string, runner: VpsCommandRunner): Promise<void> {
  cfg = snapshotVpsConfig(cfg);
  const alias = vpsSshAlias(cfg);
  if (!alias || !FULL_CONTAINER_ID.test(container)) throw new Error("Cannot verify the shared desktop identity");
  const owner = sharedVpsOwnerId(alias);
  const key = `${alias}:${vpsContainerName(owner)}`;
  await withVpsLifecycleLock(key, async () => {
    invalidateVpsStatus(key);
    const inspect = async () => {
      const status = await computeVpsComputerStatus(cfg, owner, runner);
      if (!status.daemonUp || !status.managed || status.container_id !== container || status.imageMatches || status.container === "missing") {
        throw new Error("The outdated shared desktop identity or image changed during recovery");
      }
      return status;
    };
    try {
      await closeAllVpsDesktopTunnels(owner);
      if ((await inspect()).container === "running") await runner(vpsDockerArgs(alias, ["stop", container]), { timeoutMs: 120_000 });
      if ((await inspect()).container !== "stopped") throw new Error("The shared desktop is still running");
      const result = await runner(vpsDockerArgs(alias, ["inspect", container]), { timeoutMs: 10_000 });
      const [detail] = JSON.parse(result.stdout);
      if (detail?.Id !== container || detail.State?.Running !== false || !["exited", "created"].includes(detail.State.Status)) {
        throw new Error("The old desktop was not confirmed stopped");
      }
    } finally {
      invalidateVpsStatus(key);
    }
  });
}

export async function replaceSharedVpsComputer(
  cfg: AppConfig,
  botId: string,
  containerId: string,
  current: () => void,
  runner: VpsCommandRunner = defaultRunner,
): Promise<VpsComputerStatus> {
  cfg = snapshotVpsConfig(cfg);
  const alias = vpsSshAlias(cfg);
  const conflict = (message: string) => Object.assign(new Error(message), { status: 409 });
  if (!alias || botId !== sharedVpsOwnerId(alias) || !FULL_CONTAINER_ID.test(containerId)) {
    throw conflict("A configured shared VPS desktop and its full container identity are required");
  }
  const key = `${alias}:${vpsContainerName(botId)}`;
  return withVpsLifecycleLock(key, async () => {
    invalidateVpsStatus(key);
    const checkedRunner: VpsCommandRunner = (args, options) => { current(); return runner(args, options); };
    const revalidate = async () => {
      const status = await computeVpsComputerStatus(cfg, botId, checkedRunner);
      current();
      if (!status.daemonUp || status.container === "missing" || !status.managed || status.container_id !== containerId) {
        throw conflict("The shared VPS desktop identity changed — refresh and try again");
      }
      return status;
    };
    try {
      const before = await revalidate();
      if (before.imageMatches) throw conflict("The shared VPS desktop already uses the current image");
      if (!before.image) await prepareVpsImage(alias, checkedRunner);
      const prepared = await revalidate();
      if (prepared.imageMatches) return prepared;
      const imageId = prepared.image_id;
      if (!prepared.image || !imageId) throw conflict("The prepared VPS image could not be verified");
      const memory = await sharedProvisionMemory(botId, (args, timeoutMs) => checkedRunner(vpsDockerArgs(alias, args), { timeoutMs }));
      await closeAllVpsDesktopTunnels(botId);
      const latest = await revalidate();
      if (latest.imageMatches) return latest;
      if (!latest.image || latest.image_id !== imageId) throw conflict("The prepared VPS image changed — retry the update");
      current();
      await runner(vpsDockerArgs(alias, ["rm", "-f", containerId]), { timeoutMs: 2 * 60_000 });
      // Once removal succeeds, finish the authorized creation even if the requesting client disconnects.
      const created = await runner(vpsDockerArgs(alias, vpsContainerRunArgs(latest.container_name, imageId, undefined, memory)), { timeoutMs: 2 * 60_000 });
      const replacementId = created.stdout.trim();
      if (!FULL_CONTAINER_ID.test(replacementId) || replacementId === containerId) throw conflict("The replacement VPS desktop identity could not be verified");
      const status = await waitForVpsReady(cfg, botId, runner);
      if (status.container_id !== replacementId || !status.image || status.image_id !== imageId || !status.imageMatches) {
        throw conflict("The replacement VPS desktop identity or image changed — refresh its status");
      }
      return status;
    } finally {
      invalidateVpsStatus(key);
    }
  });
}

export async function vpsComputerAction(
  action: VpsLifecycleAction,
  cfg: AppConfig,
  botId: string,
  runner: VpsCommandRunner = defaultRunner,
  preparedSsh?: VpsSshSetup,
  authorizeStart?: (status: VpsComputerStatus) => boolean,
): Promise<VpsComputerStatus> {
  if (action === "remove" && isProfileVpsContainerName(vpsContainerName(botId))) throw Object.assign(new Error("Delete this dedicated browser guest through its browser profile."), { status: 409 });
  cfg = snapshotVpsConfig(cfg);
  const alias = vpsSshAlias(cfg);
  if (!alias) throw Object.assign(new Error("VPS is not configured — add an SSH config alias in Settings → API keys"), { status: 409 });
  const key = `${alias}:${vpsContainerName(botId)}`;
  const pending = action === "provision" ? pendingProvisions.get(key) : undefined;
  if (pending) return pending;
  const operation = async () => {
    invalidateVpsStatus(key);
    try {
      const before = await computeVpsComputerStatus(cfg, botId, runner);
      if (!before.daemonUp) throw Object.assign(new Error(before.problem ?? "Docker over SSH is not reachable"), { status: 409 });
      if (action === "provision" && before.ready) return before;
      if (action !== "provision" || before.container !== "running") stopDesktopTunnel(botId);
      const run = (args: string[], timeoutMs = 2 * 60_000) => runner(vpsDockerArgs(alias, args), { timeoutMs });

      const containerRef = before.container_id ?? before.container_name;
      if (action === "provision") {
        if (before.container === "missing") {
          let imageRef = before.image ? before.image_id : null;
          if (!before.image) {
            await prepareVpsImage(alias, runner);
            imageRef = (await computeVpsComputerStatus(cfg, botId, runner)).image_id;
          }
          if (!imageRef) throw Object.assign(new Error("The prepared VPS image could not be identified"), { status: 409 });
          const native = cfg.browserEngine?.engine === "dual" && !botId.startsWith("openbot-shared-desktop:");
          if (native) await prepareVpsBrowserProfile(cfg, botId, alias, preparedSsh);
          await run(vpsContainerRunArgs(before.container_name, imageRef, undefined, await sharedProvisionMemory(botId, run), native ? botId : undefined, cfg));
        } else {
          assertUsableContainer(before);
          if (before.container === "stopped") await run(["start", containerRef]);
        }
      } else if (action === "start") {
        if (before.container === "missing") throw Object.assign(new Error("No VPS container exists for this bot"), { status: 409 });
        if (before.container === "running") throw Object.assign(new Error("The VPS container is already running"), { status: 409 });
        assertUsableContainer(before);
        if (authorizeStart && !authorizeStart(before)) throw new Error("VPS start permission expired");
        await run(["start", containerRef]);
      } else if (action === "remove") {
        // Skips the usability check (remove escapes a broken container); the ownership labels are the only gate.
        if (before.container === "missing") return before;
        if (!before.managed) {
          throw Object.assign(
            new Error("The VPS container name is occupied by a container OpenBot did not create — remove it on the VPS yourself"),
            { status: 409 },
          );
        }
        await run(["rm", "-f", containerRef]);
        return await computeVpsComputerStatus(cfg, botId, runner);
      } else {
        if (before.container !== "running") throw Object.assign(new Error("The VPS container is not running"), { status: 409 });
        assertUsableContainer(before);
        await run(["stop", containerRef]);
      }
      return await (action === "stop" ? computeVpsComputerStatus(cfg, botId, runner) : waitForVpsReady(cfg, botId, runner));
    } finally {
      invalidateVpsStatus(key);
    }
  };
  const preparation = withVpsLifecycleLock(key, operation, action === "provision" ? PREPARATION_LOCK_TIMEOUT_MS : LOCK_ACQUIRE_TIMEOUT_MS);
  if (action === "provision") pendingProvisions.set(key, preparation);
  try { return await preparation; }
  finally { if (pendingProvisions.get(key) === preparation) pendingProvisions.delete(key); }
}

export async function reuseVps(
  cfg: AppConfig,
  botId: string,
  runner: VpsCommandRunner = defaultRunner,
): Promise<VpsComputerStatus | null> {
  const status = await inspectVpsForAuto(cfg, botId, runner);
  return status.ready ? status : null;
}

/** Auto inspections in flight: a turn joins one unless a start or stop has queued behind it. */
const pendingAutoInspections = new Map<string, { inspection: Promise<VpsComputerStatus>; lock?: Promise<void>; runner: VpsCommandRunner }>();

export async function inspectVpsForAuto(
  cfg: AppConfig,
  botId: string,
  runner: VpsCommandRunner = defaultRunner,
): Promise<VpsComputerStatus> {
  cfg = snapshotVpsConfig(cfg);
  const key = vpsLockKey(cfg, botId);
  if (!key) return computeVpsComputerStatus(cfg, botId, runner);
  const pending = pendingAutoInspections.get(key);
  if (pending && pending.runner === runner && lifecycleLocks.get(key) === pending.lock) return pending.inspection;
  const inspection = withVpsLifecycleLock(key, () => computeVpsComputerStatus(cfg, botId, runner), PREPARATION_LOCK_TIMEOUT_MS);
  // withVpsLifecycleLock queues synchronously, so the newest lock slot is this inspection's own.
  const entry = { inspection, lock: lifecycleLocks.get(key), runner };
  pendingAutoInspections.set(key, entry);
  try { return await inspection; }
  finally { if (pendingAutoInspections.get(key) === entry) pendingAutoInspections.delete(key); }
}

function reuseLiveTunnel(botId: string, existing: DesktopTunnel | undefined, remoteViewer: boolean): { joinUrl: string; state: "running" } | null {
  if (!existing || !existing.bridge.live()) return null;
  if (!remoteViewer) existing.localViewer = true;
  if (!existing.viewers || existing.localViewer) {
    clearTimeout(existing.expiry);
    existing.expiry = setTimeout(() => stopDesktopTunnel(botId), existing.localViewer ? NATIVE_VIEWER_LIFETIME_MS : REMOTE_VIEWER_GRACE_MS);
    existing.expiry.unref();
  }
  return { joinUrl: existing.joinUrl, state: "running" };
}

function viewerExec(alias: string, id: string) {
  return vpsDockerArgs(alias, ["exec", "-i", "-u", "cua", id]);
}

export function prepareSharedViewer(alias: string, status: VpsComputerStatus) {
  if (process.platform !== "win32" || !status.ready || !status.container_id || status.sshAlias !== alias || !viewerConnections.has(status)) return;
  const owner = sharedVpsOwnerId(alias);
  if (status.container_name !== vpsContainerName(owner) || desktopTunnels.has(owner) || vpsLifecycleBusy(alias)) return;
  try { transport.prepare(`${alias}:${status.container_name}:${status.container_id}`, viewerExec(alias, status.container_id), viewerEnvironment(augmentedPath())); }
  catch { transport.discard(); }
}

/** The loopback URL carries the container password in its fragment, which is never sent over HTTP. */
export async function vpsComputerJoin(cfg: AppConfig, botId: string, runner: VpsCommandRunner = defaultRunner, remoteViewer = false, current: () => void = () => {}, physicalCurrent: () => void = () => {}): Promise<{ joinUrl: string; state: "running" }> {
  const configured = cfg; cfg = snapshotVpsConfig(cfg);
  const alias = vpsSshAlias(cfg);
  if (!alias) throw Object.assign(new Error("VPS is not configured"), { status: 409 });
  const physical = () => { physicalCurrent(); if (vpsSshAlias(configured) !== alias) throw new Error("The VPS alias changed."); };
  const guard = () => { current(); physical(); };
  const shared = botId.startsWith("openbot-shared-desktop:");
  if (shared && !remoteViewer) throw new Error("A shared desktop requires a leased viewer.");
  guard();
  const cached = shared && runner === defaultRunner ? statusCache.get(`${alias}:${vpsContainerName(botId)}`) : undefined;
  const status = cached && cached.expiresAt > Date.now() && cached.status.ready && viewerConnections.has(cached.status)
    ? cached.status : await computeVpsComputerStatus(cfg, botId, runner, shared ? "viewer" : "full");
  guard();
  if (!status.ready || !status.container_id || !status.image_id) throw Object.assign(new Error(status.problem ?? "The VPS computer is not ready"), { status: 409 });
  const connection = viewerConnections.get(status);
  if (!connection) throw Object.assign(new Error("The VPS computer has no verified private viewer password."), { status: 409 });
  const matches = (entry: DesktopTunnel) => entry.alias === alias && entry.containerId === status.container_id && entry.imageId === status.image_id && entry.password === connection.password;
  const existing = desktopTunnels.get(botId);
  if (existing && matches(existing)) { const reused = reuseLiveTunnel(botId, existing, remoteViewer); if (reused) return reused; }
  stopDesktopTunnel(botId);
  const ssh = prepareVpsSsh(DATA_DIR, augmentedPath());
  let tunnel: DesktopTunnel | undefined;
  const check = () => { physical(); if (tunnel && desktopTunnels.get(botId) !== tunnel) throw new Error("The VPS viewer generation changed."); };
  const open = async (authorized: () => void) => {
    const live = () => { check(); authorized(); }; live();
    const deadline = Date.now() + SHARED_VIEWER_INSPECTION_MS;
    const next = await computeVpsComputerStatus(cfg, botId, (args, options) => {
      live();
      const remaining = shared ? deadline - Date.now() : 2_000;
      if (remaining <= 0) throw new Error("VPS viewer inspection timed out");
      return runner(args, { ...options, timeoutMs: Math.min(options?.timeoutMs ?? remaining, remaining), termGraceMs: 250 });
    }, shared ? "viewer" : "full");
    live();
    const latest = viewerConnections.get(next);
    const replaced = !next.ready || next.container_id !== status.container_id || next.image_id !== status.image_id;
    if (replaced || !latest || latest.password !== connection.password) {
      invalidateVpsStatus(`${alias}:${status.container_name}`);
      throw new Error(replaced ? "The VPS viewer guest was replaced." : "The VPS viewer credential changed.");
    }
    return transport.connect(`${alias}:${status.container_name}:${status.container_id}`, viewerExec(alias, status.container_id!), viewerEnvironment(ssh.path), live);
  };
  const bridge = await openVpsDesktopBridge({ current: check, open: () => {
    if (shared) throw new Error("A shared desktop requires a leased viewer.");
    return open(check);
  } });
  try {
    guard(); const raced = desktopTunnels.get(botId);
    if (raced && matches(raced)) { const reused = reuseLiveTunnel(botId, raced, remoteViewer); if (reused) { await bridge.close(); return reused; } }
    stopDesktopTunnel(botId);
    const joinUrl = `http://127.0.0.1:${bridge.port}/vnc.html#autoconnect=true&resize=scale&password=${encodeURIComponent(connection.password)}`;
    const expiry = setTimeout(() => stopDesktopTunnel(botId), remoteViewer ? REMOTE_VIEWER_GRACE_MS : NATIVE_VIEWER_LIFETIME_MS); expiry.unref();
    tunnel = { bridge, alias, containerId: status.container_id, imageId: status.image_id, password: connection.password, joinUrl, expiry, viewers: 0, localViewer: !remoteViewer, endpoints: new Set(), open };
    desktopTunnels.set(botId, tunnel); return { joinUrl, state: "running" };
  } catch (error) { await bridge.close(); throw error; }
}

export function vpsContainerMcpArgs(alias: string, containerName: string): string[] {
  if (!isValidSshAlias(alias) || (!CONTAINER_NAME.test(containerName) && !CONTAINER_ID.test(containerName))) {
    throw new Error("invalid VPS MCP connection");
  }
  return vpsDockerArgs(
    alias,
    cuaExecArgs(["mcp", "--socket", CUA_SOCKET], { container: containerName, interactive: true }),
  );
}

export function vpsComputerMcp(cfg: AppConfig, botId: string, containerRef?: string, reconnect = false): {
  command: string;
  args: string[];
  env: Record<string, string>;
} {
  const alias = vpsSshAlias(cfg);
  if (!alias) throw new Error("VPS is not configured — add an SSH config alias first");
  return {
    command: process.execPath,
    args: [SPAWNED_PROXIES.vpsContainerMcp, alias, containerRef ?? vpsContainerName(botId)],
    env: { ELECTRON_RUN_AS_NODE: "1", ...(reconnect ? { OMB_VPS_RECONNECT: "1" } : {}) },
  };
}

export async function vpsComputerScreenshot(
  cfg: AppConfig,
  botId: string,
  runner: VpsCommandRunner = defaultRunner,
): Promise<VpsScreenshot> {
  cfg = snapshotVpsConfig(cfg);
  const alias = vpsSshAlias(cfg);
  if (!alias) throw Object.assign(new Error("VPS is not configured"), { status: 409 });
  const key = `${alias}:${vpsContainerName(botId)}`;
  const pending = pendingScreenshots.get(key);
  if (pending) return pending;
  const cacheable = runner === defaultRunner;
  const deadline = Date.now() + SCREENSHOT_BUDGET_MS;
  const workDeadline = deadline - SCREENSHOT_CLEANUP_BUDGET_MS;
  let budgetExpired = false;
  const timeoutError = () => Object.assign(new Error("The VPS screen preview timed out. Retry the preview when the connection recovers."), { status: 504 });
  // Await the runner's termination grace: racing it would release the lock before cleanup.
  const boundedRunner: VpsCommandRunner = async (args, options = {}) => {
    const remaining = workDeadline - Date.now() - COMMAND_TIMEOUT_KILL_GRACE_MS;
    if (remaining <= 0) { budgetExpired = true; throw timeoutError(); }
    try {
      const result = await runner(args, { ...options, timeoutMs: Math.min(options.timeoutMs ?? 120_000, remaining) });
      if (Date.now() >= workDeadline) { budgetExpired = true; throw timeoutError(); }
      return result;
    } catch (error) {
      if (Date.now() >= workDeadline - COMMAND_TIMEOUT_KILL_GRACE_MS) budgetExpired = true;
      throw budgetExpired ? timeoutError() : error;
    }
  };
  const capture = withVpsLifecycleLock(key, async () => {
    const cached = cacheable ? statusCache.get(key) : undefined;
    const pendingStatus = cacheable ? pendingStatuses.get(key) : undefined;
    let statusTimer: ReturnType<typeof setTimeout> | undefined;
    const status =
      cached && cached.expiresAt > Date.now()
        ? cached.status
        : pendingStatus
          ? await Promise.race([
            pendingStatus,
            new Promise<never>((_resolve, reject) => {
              statusTimer = setTimeout(() => {
                invalidateVpsStatus(key);
                reject(timeoutError());
              }, Math.max(0, workDeadline - Date.now()));
              statusTimer.unref?.();
            }),
          ]).finally(() => { if (statusTimer) clearTimeout(statusTimer); })
          : await computeVpsComputerStatus(cfg, botId, boundedRunner);
    if (budgetExpired) {
      if (cacheable) statusCache.delete(key);
      throw timeoutError();
    }
    if (!status.ready) {
      if (cacheable) statusCache.delete(key);
      throw Object.assign(new Error(status.problem ?? "The VPS computer is not ready"), { status: 409 });
    }
    const containerRef = status.container_id ?? status.container_name;
    // The ref goes straight into docker argv: revalidate it.
    if (!CONTAINER_ID.test(containerRef) && !CONTAINER_NAME.test(containerRef)) {
      throw Object.assign(new Error("the VPS container reference is malformed"), { status: 409 });
    }
    let frame: VpsScreenshot;
    try {
      await boundedRunner(
        vpsDockerArgs(
          alias,
          cuaExecArgs(
            ["call", "get_desktop_state", "{}", "--socket", CUA_SOCKET, "--screenshot-out-file", SCREENSHOT_PATH],
            { container: containerRef },
          ),
        ),
        { timeoutMs: 30_000 },
      );
      const encoded = (await boundedRunner(vpsDockerArgs(alias, [
        "exec",
        "-u",
        "cua",
        "-e",
        "HOME=/home/cua",
        containerRef,
        "sh",
        "-c",
        SCREENSHOT_TRANSFER,
        "openbot-preview",
        SCREENSHOT_PATH,
      ]), { timeoutMs: 30_000 })).stdout.trim();
      const data = encoded.startsWith("jpeg:") ? encoded.slice(5) : encoded;
      const checked = wholeScreenshot(Buffer.from(data, "base64"));
      if (!checked.ok) throw Object.assign(new Error("Cua Driver returned an incomplete VPS screenshot"), { status: 502 });
      frame = { png: data, format: checked.mime === "image/jpeg" ? "jpeg" : "png" };
    } catch (error) {
      if (cacheable) statusCache.delete(key);
      throw error;
    } finally {
      const cleanupMs = Math.min(5_000, deadline - Date.now() - COMMAND_TIMEOUT_KILL_GRACE_MS);
      if (cleanupMs > 0) await runner(vpsDockerArgs(alias, ["exec", "-u", "cua", containerRef, "rm", "-f", SCREENSHOT_PATH]), {
        timeoutMs: cleanupMs,
      }).catch(() => {});
    }
    if (cacheable) statusCache.set(key, { status, expiresAt: Date.now() + STATUS_CACHE_TTL_MS });
    return frame;
  });
  pendingScreenshots.set(key, capture);
  try { return await capture; }
  finally { if (pendingScreenshots.get(key) === capture) pendingScreenshots.delete(key); }
}
