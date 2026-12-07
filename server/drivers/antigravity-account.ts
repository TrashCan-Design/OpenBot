import { createHash } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { augmentedPath } from "../env-path.ts";
import { serverMayRunFrom, serverPath } from "../bot-box/program-trust.ts";
import { under } from "../bot-box/plan.ts";
import { DATA_DIR } from "../config.ts";
import { killCliTree, spawnCli } from "../procs.ts";

export type AntigravityIdentity = { email: string; method: "login" };
export interface AntigravityCliUsage {
  groups: { name: string; windows: { window: "5h" | "weekly"; remainingFraction: number; resetsAt: string | null }[] }[];
}
export interface AntigravityMetadata { usage: AntigravityCliUsage; account?: AntigravityIdentity }
export interface AntigravityMetadataOptions { environment?: NodeJS.ProcessEnv; executable?: string; timeoutMs?: number; now?: () => number; current?: () => boolean }
interface Running { child: ChildProcess; stop(): Promise<void> }
interface Entry { key: string; expires: number; result: Promise<AntigravityMetadata | undefined> }
interface State { epoch: number; entry?: Entry; running: Set<Running>; unconfirmed?: boolean }
const states = new Map<string, State>();
const paused = new Map<string, number>();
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

async function privateStat(path: string, directory: boolean, boundary = false) {
  const stat = await fs.lstat(path);
  if ((directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024) || stat.isSymbolicLink() || process.getuid && (stat.uid !== process.getuid() || stat.mode & (directory && !boundary ? 0o022 : 0o077))) throw new Error("Private Antigravity profile unavailable.");
  if (await fs.realpath(path) !== path) throw new Error("Canonical Antigravity profile required.");
  return stat;
}
async function privateJson(path: string): Promise<{ raw: string; value: Record<string, unknown> }> {
  const before = await privateStat(path, false), handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const held = await handle.stat();
    if (held.dev !== before.dev || held.ino !== before.ino || held.size > 1024 * 1024) throw new Error("Antigravity credential changed.");
    const buffer = Buffer.alloc(1024 * 1024 + 1), bytes = await handle.read(buffer, 0, buffer.length, 0);
    if (bytes.bytesRead > 1024 * 1024) throw new Error("Antigravity credential exceeds its bound.");
    const raw = buffer.subarray(0, bytes.bytesRead).toString("utf8"), after = await privateStat(path, false);
    if (after.dev !== held.dev || after.ino !== held.ino || after.mtimeMs !== held.mtimeMs || after.size !== Buffer.byteLength(raw)) throw new Error("Antigravity credential changed.");
    const value = record(JSON.parse(raw)); if (!value) throw new Error("Antigravity credential unavailable.");
    return { raw, value };
  } finally { await handle.close(); }
}
function cachedIdentity(value: unknown): AntigravityIdentity | undefined {
  if (typeof value !== "string" || value.length > 254) return;
  const [local, domain, extra] = value.split("@");
  if (extra !== undefined || !local || !domain || local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..") || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(local) || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(domain)) return;
  return { email: value, method: "login" };
}
async function credentials(tokenPath: string) {
  const home = dirname(dirname(tokenPath));
  await privateStat(home, true, true);
  for (const directory of [dirname(tokenPath), join(home, ".gemini"), join(home, ".gemini", "antigravity-cli")]) await privateStat(directory, true);
  const acp = await privateJson(tokenPath), cli = await privateJson(join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"));
  const token = record(cli.value.token), refresh = acp.value.refresh_token;
  if (!text(refresh) || !text(token?.refresh_token) || token.refresh_token !== refresh || cli.value.auth_method !== "consumer") throw new Error("Matching Antigravity CLI sign-in unavailable.");
  const account = cachedIdentity(cli.value.id_token_email);
  return { home, account, fingerprint: createHash("sha256").update(acp.raw).update(cli.raw).digest("hex") };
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
      if (!trusted(file) || !stat.isFile() || process.getuid && (stat.mode & 0o022 || stat.uid !== 0 && stat.uid !== process.getuid())) continue;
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
      const treeStopped = await killCliTree(child, process.platform === "win32" ? 2_000 : 250).catch(() => false);
      let drain: NodeJS.Timeout | undefined;
      await Promise.race([pipesClosed, new Promise<void>(resolve => { drain = setTimeout(resolve, 250); })]);
      clearTimeout(drain); clearTimeout(timeout);
      // Windows cannot prove descendants are gone after their leader exited with inherited pipes still open.
      const safe = treeStopped && (process.platform !== "win32" || closed);
      child.stdout.destroy(); child.stderr.destroy();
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

/** Revokes metadata work before the owning profile's authentication files are removed or replaced. */
export async function invalidateAntigravityMetadata(tokenPath: string): Promise<void> {
  const path = resolve(tokenPath), state = states.get(path);
  const owned = new Set([...(state ? [state] : []), ...retiring.get(path) ?? []]);
  await Promise.all([...owned].map(held => retireState(path, held)));
}

export async function pauseAntigravityMetadata(tokenPath: string): Promise<() => void> {
  const path = resolve(tokenPath); paused.set(path, (paused.get(path) ?? 0) + 1);
  let released = false;
  const resume = () => { if (released) return; released = true; const count = (paused.get(path) ?? 1) - 1; if (count) paused.set(path, count); else paused.delete(path); };
  try { await invalidateAntigravityMetadata(path); }
  catch (error) { resume(); throw error; }
  return resume;
}

export async function antigravityMetadata(tokenPath: string, options: AntigravityMetadataOptions = {}): Promise<AntigravityMetadata | undefined> {
  const path = resolve(tokenPath), now = options.now ?? Date.now;
  if (paused.has(path) || retiring.has(path) || options.current?.() === false) return;
  let state = states.get(path), retirement: Promise<void> | undefined;
  if (!state) {
    const oldest = states.size >= 128 ? states.keys().next().value : undefined, evicted = oldest ? states.get(oldest) : undefined;
    if (oldest && evicted) retirement = retireState(oldest, evicted);
    if (oldest) states.delete(oldest);
    state = { epoch: 0, running: new Set() }; states.set(path, state);
  }
  const held = state, epoch = held.epoch;
  const deliver = async (entry: Entry) => {
    const result = await entry.result;
    return held.epoch === epoch && held.entry === entry && states.get(path) === held && !paused.has(path) && options.current?.() !== false ? result : undefined;
  };
  try {
    await retirement;
    if (held.unconfirmed || held.epoch !== epoch || states.get(path) !== held || paused.has(path) || options.current?.() === false) return;
    const before = await credentials(path), command = await executable(options, before.home);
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
        const admitted = await credentials(path), admittedCommand = await executable(options, before.home);
        if (!current() || before.fingerprint !== admitted.fingerprint || command.identity !== admittedCommand.identity) return;
        launched = true;
        const output = await runCli(held, command.file, environment(before.home, command.path, options.environment ?? process.env), before.home, Math.max(1, deadline - Date.now()), release);
        const after = await credentials(path), currentCommand = await executable(options, before.home);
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
