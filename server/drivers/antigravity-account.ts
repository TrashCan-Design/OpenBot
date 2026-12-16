import { createHash } from "node:crypto";
import { execFile, type ChildProcess, type ExecFileException } from "node:child_process";
import { constants } from "node:fs";
import type { Stats } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { augmentedPath } from "../env-path.ts";
import { serverMayRunFrom, serverPath } from "../bot-box/program-trust.ts";
import { under } from "../bot-box/plan.ts";
import { DATA_DIR } from "../config.ts";
import { killCliTree, linuxGroupOnlyExited, spawnCli } from "../procs.ts";
import { redactSecretsInText } from "../redact.ts";

export type AntigravityIdentity = { email: string; method: "login" };
export interface AntigravityCliUsage {
  groups: { name: string; windows: { window: "5h" | "weekly"; remainingFraction: number; resetsAt: string | null }[] }[];
}
export interface AntigravityMetadata { usage: AntigravityCliUsage; account?: AntigravityIdentity }
export interface WindowsAclInfo { me: string; owner: string; rules: ReadonlyArray<{ sid: string; type: string; rights?: number }> }
export interface AntigravityMetadataOptions { environment?: NodeJS.ProcessEnv; executable?: string; timeoutMs?: number; now?: () => number; current?: () => boolean; inspectWindowsAcl?: (path: string) => Promise<WindowsAclInfo> }
export function antigravityTokenPath(home: string, cli = false): string {
  return cli ? join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token") : join(home, "antigravity-acp", "acp_token.json");
}
interface Running { child: ChildProcess; stop(): Promise<void> }
interface Entry { key: string; expires: number; result: Promise<AntigravityMetadata | undefined> }
interface State { epoch: number; entry?: Entry; running: Set<Running>; tokenPaths: Set<string>; unconfirmed?: boolean }
const states = new Map<string, State>();
const paused = new Map<string, number>();
const pendingAdmissions = new Set<{ revoked: Set<string> }>();
const retiring = new Map<string, Set<State>>();
const MAX_BYTES = 64 * 1024;
let activeChildren = 0;
const childWaiters: (() => void)[] = [];
function childSlot(deadline: number, current: () => boolean): Promise<(() => void) | undefined> {
  return new Promise(resolveSlot => {
    let settled = false;
    const begin = () => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (Date.now() >= deadline || !current()) { resolveSlot(undefined); return; }
      activeChildren++; let released = false;
      resolveSlot(() => { if (released) return; released = true; activeChildren--; while (activeChildren < 2 && childWaiters.length) childWaiters.shift()!(); });
    };
    const timer = setTimeout(() => { if (settled) return; settled = true; const index = childWaiters.indexOf(begin); if (index >= 0) childWaiters.splice(index, 1); resolveSlot(undefined); }, Math.max(1, deadline - Date.now())); timer.unref();
    if (activeChildren < 2) begin(); else if (childWaiters.length < 128) childWaiters.push(begin); else { clearTimeout(timer); settled = true; resolveSlot(undefined); }
  });
}
const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 16_384;

export function parseAntigravityCliUsage(value: unknown): AntigravityCliUsage | undefined {
  const root = record(value), command = record(root?.command), data = record(command?.data);
  if (root?.status !== "SUCCESS" || command?.name !== "usage" || root.num_turns !== 0 || !Array.isArray(data?.groups) || !data.groups.length || data.groups.length > 16) return;
  const groups: AntigravityCliUsage["groups"] = [];
  for (const raw of data.groups) {
    const group = record(raw);
    if (typeof group?.name !== "string" || !group.name || group.name.length > 128 || /[\r\n\0@]|bearer|access.token|refresh.token/i.test(group.name) || !Array.isArray(group.buckets) || !group.buckets.length || group.buckets.length > 16) return;
    const windows: AntigravityCliUsage["groups"][number]["windows"] = [], seen = new Set<string>();
    for (const rawBucket of group.buckets) {
      const bucket = record(rawBucket), window = bucket?.window, fraction = bucket?.remaining_fraction;
      if ((window !== "5h" && window !== "weekly") || seen.has(window) || typeof fraction !== "number" || !Number.isFinite(fraction) || fraction < 0 || fraction > 1 || typeof bucket?.reset_time !== "string" || bucket.reset_time.length > 64) return;
      const reset = Date.parse(bucket.reset_time);
      if (!Number.isFinite(reset)) return;
      seen.add(window); windows.push({ window, remainingFraction: fraction, resetsAt: reset > 0 ? new Date(reset).toISOString() : null });
    }
    groups.push({ name: group.name, windows });
  }
  return { groups };
}

const TRUSTED_WINDOWS_SIDS = new Set(["S-1-5-18", "S-1-5-32-544"]);
const WINDOWS_EXECUTABLE_WRITE_RIGHTS = 2 | 4 | 16 | 64 | 256 | 65_536 | 262_144 | 524_288 | 0x10000000 | 0x40000000 | 0x02000000;

export function isWindowsAclPrivate(info: unknown, executable = false): boolean {
  const data = record(info);
  const me = data?.me, owner = data?.owner, rawRules = data?.rules;
  const rules = Array.isArray(rawRules) ? rawRules : record(rawRules) ? [rawRules] : null;
  if (typeof me !== "string" || !me.startsWith("S-1-") || (owner !== me && !(executable && typeof owner === "string" && TRUSTED_WINDOWS_SIDS.has(owner))) || !rules || !rules.length) return false;
  let ownerAllowed = false;
  for (const rawRule of rules) {
    const rule = record(rawRule);
    if (!rule || typeof rule.sid !== "string" || (rule.type !== "Allow" && rule.type !== "Deny")) return false;
    if (rule.type === "Allow") {
      if (rule.sid === me) ownerAllowed = true;
      else if (!TRUSTED_WINDOWS_SIDS.has(rule.sid)) {
        const rights = rule.rights;
        if (!executable || typeof rights !== "number" || !Number.isSafeInteger(rights) || rights < 0 || rights > 0xffffffff || rights & WINDOWS_EXECUTABLE_WRITE_RIGHTS) return false;
      }
      if (executable) ownerAllowed = true;
    }
  }
  return ownerAllowed;
}

const windowsAclInit = [
  "$ErrorActionPreference = 'Stop'",
  "[void][System.Reflection.Assembly]::Load('System.Web.Extensions, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35')",
  "$json = [System.Web.Script.Serialization.JavaScriptSerializer]::new()",
  "$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
].join("; ");
const windowsAclScript = [
  "$attr = [System.IO.File]::GetAttributes($p)",
  "if ($attr -band [System.IO.FileAttributes]::ReparsePoint) { throw 'link' }",
  "$acl = if ($attr -band [System.IO.FileAttributes]::Directory) { [System.IO.Directory]::GetAccessControl($p) } else { [System.IO.File]::GetAccessControl($p) }",
  "$owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value",
  "$rules = [System.Collections.Generic.List[hashtable]]::new()",
  "foreach ($rule in $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) { $rules.Add(@{ sid = $rule.IdentityReference.Value; type = $rule.AccessControlType.ToString(); rights = [int64]$rule.FileSystemRights }) }",
  "$info = @{ me = $me; owner = $owner; rules = $rules }",
].join("; ");
const ACL_REQUEST_MS = 10_000;
function windowsPowerShell(script: string) {
  const env: NodeJS.ProcessEnv = {}, runtime: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(path|systemroot|windir|psmodulepath|systemdrive|comspec|temp|tmp|programdata|allusersprofile|programfiles|commonprogramfiles|os|processor_architecture|pathext)$/i.test(key)) runtime[key.toUpperCase()] = value;
    else env[key] = value;
  }
  const root = runtime.SYSTEMROOT || runtime.WINDIR || "C:\\Windows", drive = root.slice(0, 2);
  const system = join(root, "System32"), shell = join(system, "WindowsPowerShell", "v1.0");
  const data = runtime.PROGRAMDATA || runtime.ALLUSERSPROFILE || `${drive}\\ProgramData`, programs = runtime.PROGRAMFILES || `${drive}\\Program Files`;
  return {
    file: join(shell, "powershell.exe"),
    args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-InputFormat", "Text", "-Command", `${windowsAclInit}; ${script}`],
    env: {
      ...env, SystemRoot: root, WINDIR: root, SystemDrive: drive, ComSpec: join(system, "cmd.exe"),
      PATH: `${system};${shell}`, PSModulePath: join(shell, "Modules"),
      ProgramData: data, ALLUSERSPROFILE: runtime.ALLUSERSPROFILE || data,
      ProgramFiles: programs, CommonProgramFiles: runtime.COMMONPROGRAMFILES || join(programs, "Common Files"),
      OS: runtime.OS || "Windows_NT", PROCESSOR_ARCHITECTURE: runtime.PROCESSOR_ARCHITECTURE || (process.arch === "arm64" ? "ARM64" : "AMD64"),
      PATHEXT: runtime.PATHEXT || ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC",
      TEMP: runtime.TEMP || tmpdir(), TMP: runtime.TMP || tmpdir(),
    },
  };
}
function warnWindowsAclFailure(error: ExecFileException, stderr: string, partial: string, phase = "single", timedOut = error.killed && error.signal === "SIGTERM") {
  const status = error.code ?? error.signal ?? "unknown";
  const preview = (value: string) => redactSecretsInText(value).split(/[\r\n{\\/]|\bS-1-/i, 1)[0].trim();
  const progress = timedOut ? `${phase}, ${Buffer.byteLength(partial)} stdout bytes ${preview(partial).slice(0, 120)}` : "";
  const detail = Buffer.from(`${progress} ${preview(stderr)}`.trim()).subarray(0, 920).toString("utf8");
  console.warn(`[antigravity] Windows ACL inspection ${timedOut ? "timed out" : "failed"} (exit ${status})${detail ? `: ${detail}` : ""}`);
}
function readWindowsAcl(path: string): Promise<WindowsAclInfo> {
  const { file, args, env } = windowsPowerShell("$p = $env:OPENBOT_ACL_PATH; " + windowsAclScript + "; [Console]::Out.WriteLine($json.Serialize($info))");
  return new Promise((resolveAcl, rejectAcl) => {
    execFile(file, args, {
      env: { ...env, OPENBOT_ACL_PATH: path }, windowsHide: true, timeout: 20_000, maxBuffer: 256 * 1024,
    }, (error, stdout, stderr) => {
      if (error) { warnWindowsAclFailure(error, stderr, stdout); rejectAcl(error); return; }
      try { resolveAcl(JSON.parse(stdout) as WindowsAclInfo); }
      catch (parseError) { rejectAcl(parseError); }
    }).stdin?.end();
  });
}

// Each request observes the current ACL, including the check after the credential read.
export async function withAntigravityProfileAcl<T>(paths: readonly string[], operation: (inspectAcl: (path: string) => Promise<WindowsAclInfo>) => Promise<T>, inspectAcl?: (path: string) => Promise<WindowsAclInfo>): Promise<T> {
  if (process.platform !== "win32" || inspectAcl) return operation(inspectAcl ?? readWindowsAcl);
  const script = [
    "$paths = $json.Deserialize($env:OPENBOT_ACL_PATHS, [string[]])",
    "while ($null -ne ($line = [Console]::ReadLine())) {",
    "if ($line -notmatch '^([0-9]+):([0-9]+)$') { throw 'path' }",
    "$request = [int]$Matches[1]; $index = [int]$Matches[2]",
    "if ($index -ge $paths.Count) { throw 'path' }",
    "$p = $paths[$index]",
    windowsAclScript,
    "$response = $json.Serialize(@{ id = $request; info = $info })",
    "[Console]::Out.WriteLine($response)",
    "[Console]::Out.Flush()",
    "}",
  ].join("; ");
  let pending: { id: number; resolve(info: WindowsAclInfo): void; reject(error: Error): void } | undefined;
  let closed = false, remainder = "", nextId = 0, failure: Error | undefined;
  let resolveExit!: (error: Error | null) => void;
  const exited = new Promise<Error | null>(resolve => { resolveExit = resolve; });
  const { file, args, env } = windowsPowerShell(script);
  let deadline: NodeJS.Timeout | undefined;
  let cancelled = false, timedOut = false, phase = "startup";
  const child = execFile(file, args, {
    env: { ...env, OPENBOT_ACL_PATHS: JSON.stringify(paths) }, windowsHide: true, timeout: 20_000, maxBuffer: 256 * 1024,
  }, (error, _stdout, stderr) => {
    clearTimeout(deadline);
    closed = true;
    if (error && !cancelled) warnWindowsAclFailure(error, stderr, remainder, phase, failure ? timedOut : undefined);
    if (remainder.length) failure ??= new Error("Invalid Antigravity ACL response.");
    pending?.reject(error ?? failure ?? new Error("Antigravity ACL inspection ended.")); pending = undefined;
    resolveExit(failure ?? error ?? null);
  });
  const armDeadline = () => {
    clearTimeout(deadline);
    deadline = setTimeout(() => {
      timedOut = true;
      failure ??= new Error("Antigravity ACL inspection timed out.");
      pending?.reject(failure); pending = undefined;
      child.kill();
    }, ACL_REQUEST_MS);
  };
  child.stdin!.on("error", error => { failure ??= error; child.kill(); });
  child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
    remainder += chunk;
    const end = remainder.indexOf("\n");
    if (end < 0) return;
    clearTimeout(deadline);
    const line = remainder.slice(0, end); remainder = remainder.slice(end + 1);
    const request = pending; pending = undefined;
    try {
      const response = record(JSON.parse(line));
      if (!request || remainder.length || response?.id !== request.id) throw new Error("Invalid Antigravity ACL response.");
      request.resolve(response.info as WindowsAclInfo);
    } catch {
      failure ??= new Error("Invalid Antigravity ACL response.");
      request?.reject(failure); child.kill();
    }
  });
  const inspect = (path: string): Promise<WindowsAclInfo> => {
    const index = paths.indexOf(path);
    if (failure || closed || pending || index < 0) return Promise.reject(failure ?? new Error("Antigravity ACL inspection unavailable."));
    return new Promise((resolveAcl, reject) => {
      const id = nextId++;
      phase = `request ${id}`;
      pending = { id, resolve: resolveAcl, reject };
      armDeadline();
      child.stdin!.write(`${id}:${index}\n`);
    });
  };
  try {
    const result = await operation(inspect);
    phase = "EOF";
    if (!closed) armDeadline();
    child.stdin!.end();
    const error = await exited;
    if (error) throw error;
    return result;
  } catch (error) {
    cancelled = !failure;
    child.kill();
    throw error;
  } finally {
    child.stdin!.end();
    await exited;
  }
}

export async function canonicalAntigravityProfileDirectory(path: string, create = false): Promise<string> {
  const directory = resolve(path), components = [directory], checked: [string, Stats][] = [];
  while (dirname(components[0]) !== components[0]) components.unshift(dirname(components[0]));
  for (const component of components) {
    const stat = await fs.lstat(component).catch(error => { if (error?.code === "ENOENT") return undefined; throw error; });
    if (!stat) break;
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("A canonical private Antigravity CLI profile is required.");
    checked.push([component, stat]);
  }
  const [existing, before] = checked[checked.length - 1], canonical = await fs.realpath(existing);
  for (const [component, expected] of [...checked, [canonical, before] as const]) {
    const stat = await fs.lstat(component);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.dev !== expected.dev || stat.ino !== expected.ino) throw new Error("A canonical private Antigravity CLI profile is required.");
  }
  let target = canonical;
  for (const component of components.slice(checked.length)) {
    target = join(canonical, relative(existing, component));
    if (create) {
      await fs.mkdir(target, { mode: 0o700 }).catch(error => { if (error?.code !== "EEXIST") throw error; });
      const stat = await fs.lstat(target);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("A canonical private Antigravity CLI profile is required.");
    }
  }
  return target;
}
async function canonicalTokenPath(path: string): Promise<string> {
  const token = resolve(path), cli = basename(token) === "antigravity-oauth-token" && basename(dirname(token)) === "antigravity-cli" && basename(dirname(dirname(token))) === ".gemini";
  const home = cli ? dirname(dirname(dirname(token))) : dirname(dirname(token));
  return join(await canonicalAntigravityProfileDirectory(home), relative(home, token));
}

export async function antigravityPrivateStat(path: string, directory: boolean, boundary = false, inspectAcl = readWindowsAcl) {
  const stat = await fs.lstat(path);
  if ((directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024) || stat.isSymbolicLink()) throw new Error("Private Antigravity profile unavailable.");
  if (process.platform === "win32") {
    const info = await inspectAcl(path).catch(() => undefined);
    if (!isWindowsAclPrivate(info)) throw new Error("Private Antigravity profile unavailable.");
  } else if (!process.getuid || stat.uid !== process.getuid() || stat.mode & (directory && !boundary ? 0o022 : 0o077)) {
    throw new Error("Private Antigravity profile unavailable.");
  }
  if (await fs.realpath(path) !== path) throw new Error("Canonical Antigravity profile required.");
  return stat;
}
export async function antigravityExecutableTrusted(path: string, stat: Stats, inspectAcl = readWindowsAcl): Promise<boolean> {
  if (!stat.isFile()) return false;
  if (process.platform === "win32") return isWindowsAclPrivate(await inspectAcl(path).catch(() => undefined), true);
  return !!process.getuid && !(stat.mode & 0o022) && (stat.uid === 0 || stat.uid === process.getuid());
}
export async function antigravityPrivateRead(path: string, inspectAcl = readWindowsAcl): Promise<string> {
  const before = await antigravityPrivateStat(path, false, false, inspectAcl), handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const held = await handle.stat();
    if (held.dev !== before.dev || held.ino !== before.ino || held.size > 1024 * 1024) throw new Error("Antigravity credential changed.");
    const buffer = Buffer.alloc(1024 * 1024 + 1), bytes = await handle.read(buffer, 0, buffer.length, 0);
    if (bytes.bytesRead > 1024 * 1024) throw new Error("Antigravity credential exceeds its bound.");
    const raw = buffer.subarray(0, bytes.bytesRead).toString("utf8"), after = await antigravityPrivateStat(path, false, false, inspectAcl);
    if (after.dev !== held.dev || after.ino !== held.ino || after.mtimeMs !== held.mtimeMs || after.size !== Buffer.byteLength(raw)) throw new Error("Antigravity credential changed.");
    return raw;
  } finally { await handle.close(); }
}
async function privateJson(path: string, inspectAcl = readWindowsAcl): Promise<{ raw: string; value: Record<string, unknown> }> {
  const raw = await antigravityPrivateRead(path, inspectAcl), value = record(JSON.parse(raw));
  if (!value) throw new Error("Antigravity credential unavailable.");
  return { raw, value };
}
function cachedIdentity(value: unknown): AntigravityIdentity | undefined {
  if (typeof value !== "string" || value.length > 254) return;
  const [local, domain, extra] = value.split("@");
  if (extra !== undefined || !local || !domain || local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..") || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(local) || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(domain)) return;
  return { email: value, method: "login" };
}
async function credentials(tokenPath: string, inspectAcl?: (path: string) => Promise<WindowsAclInfo>) {
  const cliProfile = basename(tokenPath) === "antigravity-oauth-token" && basename(dirname(tokenPath)) === "antigravity-cli" && basename(dirname(dirname(tokenPath))) === ".gemini";
  const home = cliProfile ? dirname(dirname(dirname(tokenPath))) : dirname(dirname(tokenPath));
  const cliToken = antigravityTokenPath(home, true);
  if (process.platform === "win32") await fs.lstat(cliToken);
  const directories = [home, dirname(tokenPath), join(home, ".gemini"), join(home, ".gemini", "antigravity-cli")];
  return withAntigravityProfileAcl([...directories, cliToken, tokenPath], async inspect => {
    await antigravityPrivateStat(home, true, true, inspect);
    for (const directory of directories.slice(1)) await antigravityPrivateStat(directory, true, false, inspect);
    const cli = await privateJson(cliToken, inspect);
    const acp = cliProfile ? cli : await privateJson(tokenPath, inspect);
    const token = record(cli.value.token), refresh = cliProfile ? token?.refresh_token : acp.value.refresh_token;
    if (!text(refresh) || !text(token?.refresh_token) || token.refresh_token !== refresh || cli.value.auth_method !== "consumer") throw new Error("Matching Antigravity CLI sign-in unavailable.");
    const account = cachedIdentity(cli.value.id_token_email);
    return { home, account, fingerprint: createHash("sha256").update(acp.raw).update("\0").update(cli.raw).digest("hex") };
  }, inspectAcl);
}
async function executable(options: AntigravityMetadataOptions, home: string) {
  const roots = [home, resolve(DATA_DIR, "providers", "antigravity")];
  if (basename(dirname(home)) === "antigravity") roots.push(dirname(home));
  const forbidden = roots.concat(await Promise.all(roots.map(root => fs.realpath(root).catch(() => root))));
  const trusted = (path: string) => serverMayRunFrom(path) && !forbidden.some(root => under(path, root));
  const environment = options.environment ?? process.env, safeDirectories: string[] = [];
  for (const directory of serverPath(environment.PATH ?? augmentedPath()).split(delimiter)) {
    if (!isAbsolute(directory) || !trusted(directory)) continue;
    try { if (trusted(await fs.realpath(directory))) safeDirectories.push(directory); } catch {}
  }
  const path = safeDirectories.join(delimiter);
  const names = options.executable ? [options.executable] : path.split(delimiter).filter(isAbsolute).map(directory => join(directory, process.platform === "win32" ? "agy.exe" : "agy"));
  for (const name of names) {
    if (!isAbsolute(name) || !trusted(name)) continue;
    try {
      const file = await fs.realpath(name), stat = await fs.stat(file);
      if (!trusted(file) || !await antigravityExecutableTrusted(file, stat, options.inspectWindowsAcl)) continue;
      await fs.access(file, constants.X_OK);
      return { file, identity: JSON.stringify([file, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.mode]), path };
    } catch {}
  }
  throw new Error("Antigravity CLI unavailable.");
}
function environment(home: string, path: string, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const key of ["SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "LANG", "LC_ALL", "SSL_CERT_FILE", "SSL_CERT_DIR"]) if (base[key]) result[key] = base[key];
  Object.assign(result, { PATH: path, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"), XDG_CACHE_HOME: join(home, ".cache"), XDG_STATE_HOME: join(home, ".local", "state"), XDG_RUNTIME_DIR: join(home, ".runtime"), DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent", DBUS_SYSTEM_BUS_ADDRESS: "unix:path=/nonexistent", AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true", BROWSER: process.platform === "win32" ? "NUL" : "/bin/false", CI: "1" });
  return result;
}
function processGroupStopped(pid: number | undefined): boolean {
  if (process.platform === "win32" || !pid || !Number.isInteger(pid) || pid <= 1) return true;
  try {
    process.kill(-pid, 0);
    return process.platform === "linux" && linuxGroupOnlyExited(pid);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}
function runCli(state: State, file: string, env: NodeJS.ProcessEnv, home: string, timeoutMs: number, release: () => void): Promise<string | undefined> {
  return new Promise(resolveResult => {
    let stopped = false, failed = false, closed = false, code: number | null = null;
    let stdoutBytes = 0, stderrBytes = 0, retirement: Promise<void> | undefined, attempted = false;
    const output: Buffer[] = [];
    let child: ReturnType<typeof spawnCli>;
    try { child = spawnCli(file, ["usage", "--json"], { cwd: home, env, box: false, stdio: ["ignore", "pipe", "pipe"] }); }
    catch { release(); resolveResult(undefined); return; }
    let closedNow!: () => void;
    const pipesClosed = new Promise<void>(resolve => { closedNow = resolve; });
    const retire = (): Promise<void> => {
      if (retirement) return retirement;
      const pending = (async () => {
      const treeStopped = await killCliTree(child, process.platform === "win32" ? 2_000 : process.platform === "linux" ? 1_000 : 250).catch(() => false);
      let drain: NodeJS.Timeout | undefined;
      await Promise.race([pipesClosed, new Promise<void>(resolve => { drain = setTimeout(resolve, process.platform === "linux" ? 500 : 250); })]);
      clearTimeout(drain); clearTimeout(timeout);
      let safe = treeStopped && closed && processGroupStopped(child.pid);
      if (!safe && treeStopped && closed && process.platform === "linux") {
        const deadline = Date.now() + 500;
        do {
          await new Promise(resolve => setTimeout(resolve, Math.min(25, Math.max(0, deadline - Date.now()))));
          safe = processGroupStopped(child.pid);
        } while (!safe && Date.now() < deadline);
      }
      if (safe || closed) { child.stdout.destroy(); child.stderr.destroy(); }
      if (safe) { state.running.delete(running); if (!state.running.size) state.unconfirmed = false; release(); }
      else state.unconfirmed = true;
      resolveResult(!safe || failed || stopped || !closed || code !== 0 ? undefined : Buffer.concat(output).toString("utf8"));
      if (!safe) throw new Error("Antigravity CLI tree retirement could not be verified.");
      })();
      retirement = pending;
      void pending.catch(() => { if (retirement === pending) retirement = undefined; });
      return pending;
    };
    const beginRetirement = () => { if (!attempted) { attempted = true; void retire().catch(() => {}); } };
    const stop = () => { stopped = true; attempted = true; return retire(); };
    const running: Running = { child, stop }; state.running.add(running);
    child.stdout.on("data", (chunk: Buffer) => { stdoutBytes += chunk.length; if (stdoutBytes > MAX_BYTES) void stop().catch(() => {}); else output.push(chunk); });
    child.stderr.on("data", (chunk: Buffer) => { stderrBytes += chunk.length; if (stderrBytes > MAX_BYTES) void stop().catch(() => {}); });
    child.once("error", () => { failed = true; });
    child.once("exit", beginRetirement);
    child.once("close", exitCode => { closed = true; code = exitCode; closedNow(); beginRetirement(); });
    const timeout = setTimeout(() => { void stop().catch(() => {}); }, Math.min(Math.max(timeoutMs, 10), 15_000)); timeout.unref();
  });
}
async function stopState(state: State): Promise<void> { await Promise.all([...state.running].map(run => run.stop())); }

function retireState(path: string, state: State): Promise<void> {
  state.epoch++; state.entry = undefined;
  if (!state.running.size) return Promise.resolve();
  const retained = retiring.get(path) ?? new Set<State>();
  retained.add(state); retiring.set(path, retained);
  return stopState(state).then(() => { retained.delete(state); if (!retained.size && retiring.get(path) === retained) retiring.delete(path); });
}

async function retirementTokenPath(tokenPath: string): Promise<string> {
  const path = resolve(tokenPath);
  if (states.has(path) || retiring.has(path) || paused.has(path)) return path;
  for (const [key, state] of states) if (state.tokenPaths.has(path)) return key;
  for (const [key, held] of retiring) if ([...held].some(state => state.tokenPaths.has(path))) return key;
  return canonicalTokenPath(path).catch(() => path);
}

/** Revokes metadata work before the owning profile's authentication files are removed or replaced. */
export async function invalidateAntigravityMetadata(tokenPath: string): Promise<void> {
  const admissions = [...pendingAdmissions], requested = resolve(tokenPath);
  for (const admission of admissions) admission.revoked.add(requested);
  const path = await retirementTokenPath(requested), state = states.get(path);
  for (const admission of admissions) admission.revoked.add(path);
  const owned = new Set([...(state ? [state] : []), ...retiring.get(path) ?? []]);
  await Promise.all([...owned].map(held => retireState(path, held)));
}

export async function pauseAntigravityMetadata(tokenPath: string): Promise<() => void> {
  const path = await retirementTokenPath(tokenPath); paused.set(path, (paused.get(path) ?? 0) + 1);
  let released = false;
  const resume = () => { if (released) return; released = true; const count = (paused.get(path) ?? 1) - 1; if (count) paused.set(path, count); else paused.delete(path); };
  try { await invalidateAntigravityMetadata(path); }
  catch (error) { resume(); throw error; }
  return resume;
}

export async function antigravityMetadata(tokenPath: string, options: AntigravityMetadataOptions = {}): Promise<AntigravityMetadata | undefined> {
  const requested = resolve(tokenPath), admission = { revoked: new Set<string>() };
  pendingAdmissions.add(admission);
  const path = await canonicalTokenPath(requested).catch(() => undefined), now = options.now ?? Date.now;
  pendingAdmissions.delete(admission);
  if (!path || admission.revoked.has(requested) || admission.revoked.has(path)) return;
  if (paused.has(path) || retiring.has(path) || options.current?.() === false) return;
  let state = states.get(path), retirement: Promise<void> | undefined;
  if (!state) {
    const oldest = states.size >= 128 ? states.keys().next().value : undefined, evicted = oldest ? states.get(oldest) : undefined;
    if (oldest && evicted) retirement = retireState(oldest, evicted);
    if (oldest) states.delete(oldest);
    state = { epoch: 0, running: new Set(), tokenPaths: new Set() }; states.set(path, state);
  }
  state.tokenPaths.add(resolve(tokenPath));
  const held = state, epoch = held.epoch;
  const deliver = async (entry: Entry) => {
    const result = await entry.result;
    if (held.epoch !== epoch || held.entry !== entry || states.get(path) !== held || paused.has(path) || options.current?.() === false) return;
    if (!result) return undefined;
    try {
      const live = await credentials(path, options.inspectWindowsAcl), liveCommand = await executable(options, live.home);
      if (JSON.stringify([live.home, liveCommand.identity, live.fingerprint]) !== entry.key) {
        if (held.entry === entry && held.epoch === epoch) held.entry = undefined;
        return undefined;
      }
      return live.account ? { ...result, account: live.account } : { usage: result.usage };
    } catch {
      if (held.entry === entry && held.epoch === epoch) held.entry = undefined;
      return undefined;
    }
  };
  try {
    await retirement;
    if (held.unconfirmed || held.epoch !== epoch || states.get(path) !== held || paused.has(path) || options.current?.() === false) return;
    const before = await credentials(path, options.inspectWindowsAcl), command = await executable(options, before.home);
    if (held.unconfirmed || held.epoch !== epoch || states.get(path) !== held || paused.has(path) || options.current?.() === false) return;
    const key = JSON.stringify([before.home, command.identity, before.fingerprint]), cached = held.entry;
    if (cached?.key === key && cached.expires > now()) return deliver(cached);
    if (cached && cached.key !== key) { await stopState(held); if (held.epoch !== epoch || paused.has(path) || options.current?.() === false) return; }
    if (held.entry?.key === key && held.entry.expires > now()) return deliver(held.entry);
    const entry: Entry = { key, expires: Infinity, result: Promise.resolve(undefined) }; held.entry = entry;
    entry.result = (async () => {
      const deadline = Date.now() + Math.min(Math.max(options.timeoutMs ?? 10_000, 10), 15_000);
      const current = () => !held.unconfirmed && held.epoch === epoch && held.entry === entry && states.get(path) === held && !paused.has(path) && options.current?.() !== false;
      const release = await childSlot(deadline, current); if (!release) return;
      let launched = false;
      try {
        const admitted = await credentials(path, options.inspectWindowsAcl), admittedCommand = await executable(options, before.home);
        if (!current() || before.fingerprint !== admitted.fingerprint || command.identity !== admittedCommand.identity) return;
        launched = true;
        const output = await runCli(held, command.file, environment(before.home, command.path, options.environment ?? process.env), before.home, Math.max(1, deadline - Date.now()), release);
        const after = await credentials(path, options.inspectWindowsAcl), currentCommand = await executable(options, before.home);
        if (!current()) return;
        if (before.fingerprint !== after.fingerprint || command.identity !== currentCommand.identity) {
          // A CLI credential refresh revokes this result and still observes the negative-cache interval.
          entry.key = JSON.stringify([after.home, currentCommand.identity, after.fingerprint]); return;
        }
        const usage = output === undefined ? undefined : parseAntigravityCliUsage(JSON.parse(output));
        return usage ? { usage, ...(after.account ? { account: after.account } : {}) } : undefined;
      } finally { if (!launched) release(); }
    })().catch(() => undefined).then(result => {
      entry.expires = now() + (result ? 300_000 : 60_000); return result;
    });
    return deliver(entry);
  } catch {
    await stopState(held); if (held.entry && held.epoch === epoch) held.entry = undefined;
    return;
  }
}

export async function antigravityAccount(tokenPath: string, options?: AntigravityMetadataOptions): Promise<AntigravityIdentity | undefined> {
  return (await antigravityMetadata(tokenPath, options))?.account;
}
