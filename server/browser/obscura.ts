import { browserObservation } from "../trajectories/capture.ts";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import * as fs from "node:fs/promises";
import { createConnection } from "node:net";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { BrowserClient, TransportError, type BrowserSpawnSpec } from "../browser-runtime.ts";
import { OBSERVE_PAGE_SCRIPT } from "../browser-tool-shape.ts";
import { browserRuntimeEnv } from "../browser-runtime-env.ts";
import { OBSCURA_RELEASE } from "../browser-bundle-release.ts";
import { SHARED_BROWSER_UA } from "./auth-vault.ts";
import { prepareNativeAuthProfile, prepareEmptyNativeProfile, purgeNativeAuthProfiles, NativeProfileStateError, type NativeProfileProcess, type NativeStateScope, type NativeProfileAclTools, type PreparedNativeAuthProfile, type PreparedEmptyNativeProfile } from "./native-state.ts";

const COMMAND = "openbot-obscura-native";
const sessions = new Map<string, ObscuraMcpClient>();
const pins = [
  [OBSCURA_RELEASE.executable, OBSCURA_RELEASE.executableBytes, OBSCURA_RELEASE.executableSha256],
  [OBSCURA_RELEASE.worker, OBSCURA_RELEASE.workerBytes, OBSCURA_RELEASE.workerSha256],
] as const;
const verified = new Map<string, string>();

function win32EntryIsPrivate(path: string): boolean {
  try {
    const command = [
      "$ErrorActionPreference = 'Stop'",
      "$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
      "$path = $env:OPENBOT_TLS_PATH",
      "$acl = if ([System.IO.Directory]::Exists($path)) { [System.IO.Directory]::GetAccessControl($path) } else { [System.IO.File]::GetAccessControl($path) }",
      "$owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value",
      "$allowed = @($me, 'S-1-5-18', 'S-1-5-32-544')",
      "if ($owner -ne $me) { exit 1 }",
      "foreach ($rule in $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) { if ($rule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow -and $rule.IdentityReference.Value -notin $allowed) { exit 1 } }",
    ].join("; ");
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
      env: { ...process.env, OPENBOT_TLS_PATH: path },
      stdio: "ignore",
      timeout: 3000,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

export function obscuraProcessEnv(
  overrides: NodeJS.ProcessEnv = {},
  options?: { platform?: NodeJS.Platform; isWin32Private?: (path: string) => boolean },
): NodeJS.ProcessEnv {
  const base = browserRuntimeEnv({});
  const env = Object.fromEntries(Object.entries(base).map(([name, value]) => [name, overrides[name] ?? value]));
  const platform = options?.platform ?? process.platform;
  for (const name of ["SSL_CERT_FILE", "SSL_CERT_DIR"] as const) {
    const value = overrides[name]?.trim();
    if (!value) continue;
    if (!isAbsolute(value)) throw new Error("Native TLS trust settings require absolute host paths.");
    const path = realpathSync(value), stat = lstatSync(path);
    const shapeOk = name === "SSL_CERT_FILE" ? stat.isFile() && stat.size <= 16 * 1024 * 1024 : stat.isDirectory();
    const privateOk = platform === "win32"
      ? (options?.isWin32Private ?? win32EntryIsPrivate)(path)
      : typeof process.getuid === "function" && (stat.uid === 0 || stat.uid === process.getuid()) && (stat.mode & 0o022) === 0;
    if (!shapeOk || !privateOk) throw new Error("Native TLS trust settings require trusted host entries.");
    env[name] = path;
  }
  return env;
}

export function obscuraBinaryCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const resources = env.OPENBOT_RESOURCES_PATH?.trim() || env.OMB_RESOURCES_PATH?.trim();
  return [env.OPENBOT_OBSCURA_BIN?.trim(), resources ? join(resolve(resources), "browser-engine", OBSCURA_RELEASE.executable) : undefined, `/opt/openbot-browser/obscura-${OBSCURA_RELEASE.version}/${OBSCURA_RELEASE.executable}`].filter((value): value is string => Boolean(value));
}

export function resolveObscuraBinary(candidates: readonly string[] = obscuraBinaryCandidates()): string | null {
  if (process.platform !== "linux" || process.arch !== "x64") return null;
  for (const candidate of candidates) {
    try {
      if (!isAbsolute(candidate) || realpathSync(candidate) !== candidate) continue;
      let valid = true;
      for (const [name, size, digest] of pins) {
        const file = name === "obscura" ? candidate : join(dirname(candidate), name);
        const stat = lstatSync(file, { bigint: true });
        if (!stat.isFile() || stat.size !== BigInt(size) || (stat.mode & 0o111n) === 0n || (stat.mode & 0o022n) !== 0n) { valid = false; break; }
        const identity = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
        if (verified.get(file) !== identity) {
          if (createHash("sha256").update(readFileSync(file)).digest("hex") !== digest) { valid = false; break; }
          verified.set(file, identity);
        }
      }
      if (valid) return candidate;
    } catch { continue; }
  }
  return null;
}

const properties = {
  agent_browser_open: { url: { type: "string" } },
  agent_browser_snapshot: { compact: { type: "boolean" } },
  agent_browser_get_url: {},
  agent_browser_get_title: {},
  agent_browser_get_text: { selector: { type: "string" } },
  agent_browser_read: {},
  agent_browser_screenshot: {},
};
export const OBSCURA_TOOLS = Object.entries(properties).map(([name, fields]) => ({
  name, description: name === "agent_browser_open" ? "Open a web address in the native read browser." : `Read the current page: ${name.replace("agent_browser_", "")}. Interactive work requires Qutebrowser and fresh references.`,
  inputSchema: { type: "object", properties: fields, additionalProperties: false, ...(name === "agent_browser_open" ? { required: ["url"] } : {}) },
}));
async function nativeProcessAlive(owner: Pick<NativeProfileProcess, "pid" | "started">): Promise<boolean> {
  try {
    const stat = await fs.readFile(`/proc/${owner.pid}/stat`, "utf8"), fields = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/);
    return fields[19] === owner.started && !["Z", "X"].includes(fields[0]);
  } catch (error) { if (["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) return false; throw error; }
}

async function ownedNativeProcess(owner: Pick<NativeProfileProcess, "pid" | "started" | "executable" | "args">, directory: string, executable: { dev: bigint; ino: bigint }, lifetime: { dev: bigint; ino: bigint }): Promise<boolean> {
  if (owner.pid === process.pid || owner.pid === process.ppid || owner.args.length !== 7 || owner.args[0] !== "--storage-dir" || owner.args[1] !== directory || owner.args[2] !== "mcp" || owner.args[3] !== "--proxy" || owner.args[5] !== "--user-agent" || owner.args[6] !== SHARED_BROWSER_UA) throw new Error("Native process retirement lacks an exact owned command.");
  const proxy = new URL(owner.args[4]);
  if (!["http:", "socks5h:"].includes(proxy.protocol) || proxy.hostname !== "127.0.0.1" || !proxy.port || proxy.username || proxy.password || proxy.search || proxy.hash || !["", "/"].includes(proxy.pathname)) throw new Error("Native process retirement proxy identity changed.");
  try {
    const stat = await fs.readFile(`/proc/${owner.pid}/stat`, "utf8"), fields = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/);
    if (fields[19] !== owner.started || ["Z", "X"].includes(fields[0])) return false;
    const [identity, image, inherited, args] = await Promise.all([fs.stat(`/proc/${owner.pid}`, { bigint: true }), fs.stat(`/proc/${owner.pid}/exe`, { bigint: true }), fs.stat(`/proc/${owner.pid}/fd/3`, { bigint: true }), fs.readFile(`/proc/${owner.pid}/cmdline`, "utf8")]);
    if (identity.uid !== BigInt(process.getuid!()) || image.dev !== executable.dev || image.ino !== executable.ino || inherited.dev !== lifetime.dev || inherited.ino !== lifetime.ino || JSON.stringify(args.split("\0").filter(Boolean)) !== JSON.stringify([owner.executable, ...owner.args])) throw new Error("Native process retirement identity changed.");
    return true;
  } catch (error) {
    if (!["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    try {
      const stat = await fs.readFile(`/proc/${owner.pid}/stat`, "utf8"), fields = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/);
      if (fields[19] === owner.started && !["Z", "X"].includes(fields[0])) throw new Error("Live native process lifetime metadata changed.");
    } catch (again) { if (!["ENOENT", "ESRCH"].includes((again as NodeJS.ErrnoException).code ?? "")) throw again; }
    return false;
  }
}

async function retireNativeProfile(directory: string, owner: NativeProfileProcess | undefined, current: () => void): Promise<void> {
  authority(current); if (!owner) return;
  try {
    const profile = await fs.lstat(directory, { bigint: true });
    if (!profile.isDirectory() || String(profile.dev) !== owner.device || String(profile.ino) !== owner.inode) throw new Error("Native process profile identity changed.");
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const statFile = `/proc/${owner.pid}/stat`;
  try { const text = await fs.readFile(statFile, "utf8"), fields = text.slice(text.lastIndexOf(")") + 2).trim().split(/\s+/); if (fields[19] !== owner.started || ["Z", "X"].includes(fields[0])) return; }
  catch (error) { if (["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) return; throw error; }
  if (resolveObscuraBinary([owner.executable]) !== owner.executable) throw new Error("Native process retirement requires the qualified executable pair.");
  const executable = await fs.lstat(owner.executable, { bigint: true }), lifetime = await fs.lstat(`${directory}.lock`, { bigint: true });
  for (const [signal, budget] of [["SIGTERM", 1500], ["SIGKILL", 1000]] as const) {
    authority(current); if (!await ownedNativeProcess(owner, directory, executable, lifetime)) return;
    try { process.kill(owner.pid, signal); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
    const until = performance.now() + budget;
    do { authority(current); if (!await nativeProcessAlive(owner)) return; await new Promise(resolve => setTimeout(resolve, 25)); } while (performance.now() < until);
  }
  throw new Error("Native process did not retire; its authentication profile is retained.");
}

export function purgeObscuraAuthProfiles(dataDir: string, botId: string, current: () => void, session?: string): Promise<void> {
  return purgeNativeAuthProfiles(dataDir, botId, session, current, retireNativeProfile);
}

export class NativeBrowserEscalationError extends Error {
  constructor() { super("This action requires Qutebrowser. The action did not run. Native references are invalid; open Qutebrowser and take a fresh snapshot before trying again."); this.name = "NativeBrowserEscalationError"; }
}
export function nativeRequiresEscalation(params: unknown): boolean {
  const value = params as { name?: unknown; arguments?: { script?: unknown } } | null;
  return typeof value?.name !== "string" || !Object.hasOwn(properties, value.name) && !(value.name === "agent_browser_eval" && value.arguments?.script === OBSERVE_PAGE_SCRIPT);
}
function authority(check: () => void): void {
  const result: unknown = check();
  if (result !== undefined) { void Promise.resolve(result).catch(() => {}); throw new Error("Native browser authority must validate synchronously."); }
}
function textResult(text: string) { return { content: [{ type: "text", text }] }; }
function firstText(result: unknown): string {
  const content = (result as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) throw new TransportError("Native browser returned an invalid result.");
  const text = content.find((part) => part?.type === "text")?.text;
  if (typeof text !== "string") throw new TransportError("Native browser returned an invalid result.");
  return text;
}

export function obscuraToolRequest(params: unknown, target: string, timeoutMs: number): { name: string; arguments: Record<string, unknown> } {
    if (nativeRequiresEscalation(params)) throw new NativeBrowserEscalationError();
    const call = params as { name: string; arguments?: Record<string, unknown> }, args = call.arguments ?? {};
    if (typeof args !== "object" || Array.isArray(args)) throw new Error("Invalid native browser arguments.");
    const allowed = call.name === "agent_browser_eval" ? ["script", "timeoutMs"] : Object.keys(properties[call.name as keyof typeof properties]);
    if (Object.keys(args).some((key) => !allowed.includes(key))) throw new Error("Unsupported native browser option.");
    let name: string, nativeArgs: Record<string, unknown> = {};
    if (call.name === "agent_browser_open") {
      if (typeof args.url !== "string" || new URL(args.url).href !== target) throw new Error("Native navigation requires fresh target hydration.");
      name = "browser_navigate"; nativeArgs = { url: target };
    } else if (call.name === "agent_browser_snapshot") { name = "browser_snapshot"; nativeArgs = { max_chars: 16000 }; }
    else if (call.name === "agent_browser_read") name = "browser_markdown";
    else if (call.name === "agent_browser_screenshot") name = "browser_screenshot";
    else {
      name = "browser_evaluate";
      let expression = call.name === "agent_browser_get_url" ? "location.href" : call.name === "agent_browser_get_title" ? "document.title" : OBSERVE_PAGE_SCRIPT;
      if (call.name === "agent_browser_get_text") {
        if (args.selector !== undefined && typeof args.selector !== "string") throw new Error("Native text selector must be a string.");
        const selector = args.selector ?? "body";
        if (typeof selector === "string" && selector.startsWith("@")) throw new Error("Native text reads require a CSS selector; references expired on engine changes.");
        expression = `(()=>{const e=document.querySelector(${JSON.stringify(selector)});return e?e.innerText:null})()`;
      }
      nativeArgs = { expression, timeoutMs: Math.min(timeoutMs, 5000) };
    }
    return { name, arguments: nativeArgs };
}

export interface ObscuraSessionOptions {
  scope: NativeStateScope;
  key32: Buffer;
  aclTools: NativeProfileAclTools;
  binary: string;
  env: Record<string, string | undefined>;
  proxyUrl: string;
}

async function verifyPrivateProxy(value: string, current: () => void): Promise<void> {
  authority(current); const proxy = new URL(value);
  const socket = createConnection({ host: "127.0.0.1", port: Number(proxy.port) });
  try {
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => { clearTimeout(timeout); socket.removeAllListeners("connect"); socket.removeAllListeners("data"); if (error) reject(error); else resolve(); };
      const timeout = setTimeout(() => finish(new TransportError("Native private egress proxy did not become ready.")), 2000);
      socket.once("error", () => finish(new TransportError("Native private egress proxy is unavailable.")));
      socket.once("connect", () => { if (proxy.protocol.startsWith("socks5")) socket.write(Buffer.from([5, 1, 0])); else finish(); });
      let reply = Buffer.alloc(0);
      socket.on("data", data => { reply = Buffer.concat([reply, typeof data === "string" ? Buffer.from(data, "utf8") : data]); if (reply.length >= 2) finish(reply[0] === 5 && reply[1] === 0 ? undefined : new TransportError("Native private egress proxy refused SOCKS admission.")); });
      socket.once("close", () => finish(new TransportError("Native private egress proxy closed during admission.")));
    });
    authority(current);
  } finally { socket.destroy(); }
}

export class ObscuraMcpClient {
  get ready(): Promise<void> { return this.#prepared && !this.#closed && !this.#invalid ? Promise.resolve() : Promise.reject(new TransportError("Native browser has not completed preparation.")); }
  readonly spec: BrowserSpawnSpec;
  readonly #options: ObscuraSessionOptions;
  #transport?: BrowserClient;
  #retiringTransport?: BrowserClient;
  #profile?: PreparedNativeAuthProfile | PreparedEmptyNativeProfile;
  #prepared = false;
  #profileIdentity?: { dev: bigint; ino: bigint };
  #target?: string;
  #epoch = randomUUID().replaceAll("-", "");
  #closed = false;
  #invalid = false;
  #busy = false;
  #idle?: Promise<void>;
  #drained?: () => void;
  constructor(options: ObscuraSessionOptions) {
    this.#options = { ...options, scope: { ...options.scope, assertCurrent: options.scope.assertCurrent.bind(options.scope) }, key32: Buffer.from(options.key32), env: obscuraProcessEnv(options.env), aclTools: { ...options.aclTools } };
    const proxy = new URL(options.proxyUrl);
    if (!["http:", "socks5:", "socks5h:"].includes(proxy.protocol) || proxy.hostname !== "127.0.0.1" || !proxy.port || proxy.username || proxy.password || !["", "/"].includes(proxy.pathname) || proxy.search || proxy.hash) throw new Error("Native browser requires the private loopback egress proxy.");
    if (sessions.size >= 500 || sessions.has(options.scope.connectionId)) throw new Error("Native browser connection capacity or identity conflict.");
    this.spec = { command: COMMAND, args: [options.scope.connectionId], env: { AGENT_BROWSER_NAMESPACE: "obscura", AGENT_BROWSER_SESSION: options.scope.session } };
    sessions.set(options.scope.connectionId, this);
  }
  #assert(current?: () => void) {
    if (this.#closed || this.#invalid) throw new TransportError("Native browser generation is closed; restart before continuing.");
    authority(this.#options.scope.assertCurrent);
    if (current) authority(current);
  }
  assertSupported(params: unknown, current?: () => void): void {
    this.#assert(current);
    if (!current) throw new Error("Native browser calls require fresh operation authority.");
    if (nativeRequiresEscalation(params)) { this.#invalid = true; this.#epoch = randomUUID().replaceAll("-", ""); throw new NativeBrowserEscalationError(); }
  }
  invalidateReferences(current: () => void): void {
    this.#assert(current);
    if (this.#busy) throw new Error("The native browser has an active operation.");
    this.#epoch = randomUUID().replaceAll("-", "");
  }
  async #discard(): Promise<void> {
    const transport = this.#transport;
    this.#retiringTransport = transport;
    try { await transport?.stop(); } finally { if (this.#retiringTransport === transport) this.#retiringTransport = undefined; }
    if (this.#transport === transport) this.#transport = undefined;
    const profile = this.#profile; this.#target = undefined;
    if (profile) {
      await profile.close();
      const stat = await fs.lstat(profile.directory, { bigint: true });
      if (!this.#profileIdentity || stat.dev !== this.#profileIdentity.dev || stat.ino !== this.#profileIdentity.ino || !stat.isDirectory()) throw new Error("Native profile cleanup identity changed.");
      const { scope } = this.#options;
      await purgeNativeAuthProfiles(scope.dataDir, scope.botId, scope.session, () => {}, retireNativeProfile, basename(profile.directory));
      if (this.#profile === profile) this.#profile = undefined;
      this.#profileIdentity = undefined;
    }
  }
  async #start(directory: string, current: () => void): Promise<BrowserClient> {
    const { binary, env, proxyUrl } = this.#options;
    const args = ["--storage-dir", directory, "mcp", "--proxy", proxyUrl.replace(/^socks5:/, "socks5h:"), "--user-agent", SHARED_BROWSER_UA];
    const transport: BrowserClient = new BrowserClient({ command: binary, args, env: obscuraProcessEnv(env) }, 5_000, 3_600_000, 4, () => { if (this.#transport === transport && this.#retiringTransport !== transport) this.#invalid = true; }, () => { this.#invalid = true; }, this.#profile!.lockFd);
    this.#transport = transport;
    const pid = transport.child.pid;
    if (!pid) throw new TransportError("Native browser did not expose its process identity.");
    const processStat = await fs.readFile(`/proc/${pid}/stat`, "utf8"), started = processStat.slice(processStat.lastIndexOf(")") + 2).trim().split(/\s+/)[19];
    const identity = { pid, started, executable: binary, args };
    if (!await ownedNativeProcess(identity, directory, await fs.lstat(binary, { bigint: true }), await fs.stat(`${directory}.lock`, { bigint: true }))) throw new TransportError("Native process lifetime identity was not established.");
    await this.#profile!.bindProcess(identity, current);
    await transport.ready; this.#assert(current);
    const inventory = await transport.rpc("tools/list", {}, 5000, current) as { tools?: { name?: unknown }[] };
    this.#assert(current);
    if (!Array.isArray(inventory?.tools) || ["browser_navigate", "browser_snapshot", "browser_evaluate", "browser_markdown", "browser_screenshot", "browser_set_storage_state"].some((name) => !inventory.tools!.some((tool) => tool?.name === name))) throw new TransportError("Native browser lacks the qualified MCP capabilities.");
    return transport;
  }
  async prepare(current: () => void): Promise<void> {
    this.#assert(current);
    if (this.#prepared) return;
    if (this.#busy) throw new Error("Native browser operation is already active.");
    const deadline = performance.now() + 15_000, check = () => { authority(current); if (performance.now() >= deadline) throw new TransportError("Native browser preparation exceeded its deadline."); };
    this.#busy = true; this.#idle = new Promise(resolve => { this.#drained = resolve; });
    try {
      const { scope, aclTools, binary, proxyUrl } = this.#options;
      await verifyPrivateProxy(proxyUrl, check); this.#assert(check);
      if (resolveObscuraBinary([binary]) !== binary) throw new Error("Native browser binaries do not match the qualified release.");
      const profile = await prepareEmptyNativeProfile(scope, aclTools, check); this.#profile = profile;
      const stat = await fs.lstat(profile.directory, { bigint: true }); this.#profileIdentity = { dev: stat.dev, ino: stat.ino }; this.#assert(check);
      const transport = await this.#start(profile.directory, check);
      const blank = await transport.rpc("tools/call", { name: "browser_navigate", arguments: { url: "about:blank" } }, 5000, check); this.#assert(check);
      if ((blank as { isError?: unknown })?.isError === true) throw new TransportError("Native browser blank document initialization failed.");
      const acknowledgement = await transport.rpc("tools/call", { name: "browser_set_storage_state", arguments: { state: {} } }, 5000, check); this.#assert(check);
      if ((acknowledgement as { isError?: unknown })?.isError === true || firstText(acknowledgement) !== "Restored 0 web storage entries; processed 0 cookie entries.") throw new TransportError("Native empty-profile persistence verification failed.");
      await profile.verifyEmpty(check); this.#assert(check);
      const frame = await transport.rpc("tools/call", { name: "browser_screenshot", arguments: {} }, 5000, check) as { isError?: unknown; content?: { type?: unknown; mimeType?: unknown; data?: unknown }[] }; this.#assert(check);
      const content = frame?.content, part = Array.isArray(content) && content.length === 1 ? content[0] : undefined;
      const png = part?.type === "image" && part.mimeType === "image/png" && typeof part.data === "string" ? Buffer.from(part.data, "base64") : Buffer.alloc(0);
      if (frame?.isError === true || png.length < 24 || !png.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || !png.readUInt32BE(16) || !png.readUInt32BE(20)) throw new TransportError("Native browser did not produce a verified blank render.");
      await profile.verifyEmpty(check); this.#assert(check); this.#prepared = true;
    } catch (error) { this.#invalid = true; await this.#discard(); throw error; }
    finally { this.#busy = false; this.#drained?.(); }
  }
  async hydrate(targetUrl: string, current: () => void): Promise<{ hydratedCookies: number; requiresEscalation?: true }> {
    this.#assert(current);
    if (!this.#prepared) throw new TransportError("Native browser has not completed preparation.");
    if (this.#busy) throw new Error("Native browser operation is already active.");
    this.#busy = true; this.#idle = new Promise((resolve) => { this.#drained = resolve; });
    try {
      await this.#discard(); this.#assert(current);
      this.#epoch = randomUUID().replaceAll("-", "");
      const { scope, key32, aclTools, binary } = this.#options;
      if (resolveObscuraBinary([binary]) !== binary) throw new Error("Native browser binaries do not match the qualified release.");
      const profile = await prepareNativeAuthProfile(scope, key32, targetUrl, aclTools, current);
      this.#profile = profile;
      const stat = await fs.lstat(profile.directory, { bigint: true }); this.#profileIdentity = { dev: stat.dev, ino: stat.ino };
      this.#assert(current);
      const transport = await this.#start(profile.directory, current);
      await profile.flushAndVerify({ connectionId: scope.connectionId, profileDirectory: profile.directory, assertCurrent: () => this.#assert(), call: (name, args) => transport.rpc("tools/call", { name, arguments: args }, 15_000, current), invalidateOwned: () => { this.#invalid = true; return transport.stop(); } }, current);
      this.#assert(current); this.#target = new URL(targetUrl).href;
      return { hydratedCookies: profile.hydratedCookies };
    } catch (error) {
      this.#invalid = true;
      await this.#discard();
      if (error instanceof NativeProfileStateError && error.requiresEscalation) return { hydratedCookies: 0, requiresEscalation: true };
      throw error;
    } finally { this.#busy = false; this.#drained?.(); }
  }
  async rpc(method: string, params: unknown, timeoutMs = 30_000, current?: () => void): Promise<unknown> {
    this.#assert(current);
    if (method === "tools/list") { if (!this.#prepared) throw new TransportError("Native browser has not completed preparation."); return { tools: OBSCURA_TOOLS }; }
    if (method !== "tools/call") throw new Error("Unsupported native browser method.");
    const trace = browserObservation();
    if (trace) { trace.surface = "obscura"; trace.url = this.#target; }
    this.assertSupported(params, current);
    if (!current) throw new Error("Native browser calls require fresh operation authority.");
    if (this.#busy) throw new Error("Native browser operation is already active.");
    if (!this.#transport || !this.#target) throw new Error("Open a web address before reading the native browser.");
    const call = params as { name: string };
    const request = obscuraToolRequest(params, this.#target, timeoutMs);
    this.#busy = true; this.#idle = new Promise((resolve) => { this.#drained = resolve; });
    try {
      this.#assert(current);
      const result = await this.#transport.rpc("tools/call", request, timeoutMs, current);
      this.#assert(current);
      if (trace && (call.name === "agent_browser_get_title" || call.name === "agent_browser_get_url")) {
        const content = (result as { content?: { text?: unknown }[] })?.content;
        const value = Array.isArray(content) && content.find(part => typeof part?.text === "string")?.text;
        if (typeof value === "string") {
          if (call.name === "agent_browser_get_title") trace.title = value;
          else trace.url = value;
        }
      }
      if (call.name === "agent_browser_snapshot" && (result as { isError?: unknown })?.isError !== true) return textResult(firstText(result).replace(/\bref=(e\d+)\b/g, `ref=@n${this.#epoch}_$1`));
      return result;
    } catch (error) {
      if (error instanceof TransportError) { this.#invalid = true; await this.#transport.stop(); }
      throw error;
    } finally { this.#busy = false; this.#drained?.(); }
  }
  async stop(): Promise<void> { await this.close(); }
  async close(current?: () => void): Promise<void> {
    if (current) authority(current);
    if (this.#closed && !this.#profile && !this.#transport) return;
    this.#closed = true; this.#invalid = true;
    await this.#transport?.stop();
    await this.#idle;
    await this.#discard();
    if (sessions.get(this.#options.scope.connectionId) === this) sessions.delete(this.#options.scope.connectionId);
    this.#options.key32.fill(0);
    if (current) authority(current);
  }
}

export function createObscuraSession(options: ObscuraSessionOptions): ObscuraMcpClient { return new ObscuraMcpClient(options); }
export function obscuraRuntimeClient(spec: BrowserSpawnSpec): ObscuraMcpClient | undefined {
  if (spec.env.AGENT_BROWSER_NAMESPACE !== "obscura") return undefined;
  const client = spec.command === COMMAND && spec.args.length === 1 ? sessions.get(spec.args[0]) : undefined;
  if (!client || client.spec.env.AGENT_BROWSER_SESSION !== spec.env.AGENT_BROWSER_SESSION) throw new Error("Native browser session is not registered; legacy browser fallback is refused.");
  return client;
}
