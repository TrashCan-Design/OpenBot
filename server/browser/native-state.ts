import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import * as fs from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";

import { loadEncryptedVault, validateBrowserAuthVault, type BotAuthVault, type VaultCookie } from "./auth-vault.ts";

/** Physical authority must bind the actual guest, profile, connection generation and audience, independently of a caller's turn. */
export interface NativeStateScope {
  readonly namespace: "obscura";
  readonly dataDir: string;
  readonly botId: string;
  readonly session: string;
  readonly threadId: string;
  readonly guestId: string;
  readonly connectionId: string;
  readonly assertCurrent: () => void;
}

/** These paths refer to verified host tools; no ambient PATH lookup or shell is used. */
export interface NativeProfileAclTools { readonly setfacl: string; readonly getfacl: string }

/** Only the already-bound native MCP connection may flush this fresh profile; assertCurrent validates its physical generation. */
export interface NativeStateFlush {
  readonly connectionId: string;
  readonly profileDirectory: string;
  readonly assertCurrent: () => void;
  readonly call: (name: "browser_set_storage_state", args: { state: Record<string, never> }) => Promise<unknown>;
  /** Invalidates pending/future RPC and aborts only the captured native generation, without protocol-close flush, reconnect or replay. */
  readonly invalidateOwned: () => void | Promise<void>;
  /** Absolute admission budget, including readback. In-flight filesystem I/O is awaited rather than detached or falsely canceled. */
  readonly timeoutMs?: number;
}

export class NativeProfileStateError extends Error {
  readonly code: "INVALID" | "STALE" | "PRIVATE" | "REFUSED" | "UNCERTAIN" | "MISMATCH";
  readonly requiresEscalation: boolean;
  constructor(code: NativeProfileStateError["code"], message: string) { super(message); this.name = "NativeProfileStateError"; this.code = code; this.requiresEscalation = code === "MISMATCH"; }
}

type NativeCookie = Omit<VaultCookie, "expires"> & { expires: number | null };
interface OriginState { origin: string; entries: [string, string][] }
interface NativeState { cookies: NativeCookie[]; origins: OriginState[] }
interface BoundNativeFlush {
  identity: NativeStateFlush;
  call: NativeStateFlush["call"];
  check: () => void;
  invalidate: NativeStateFlush["invalidateOwned"];
  timeoutMs: number;
}
const MAX_BYTES = 16 * 1024 * 1024;
const runFile = promisify(execFile);
const opaque = /^[A-Za-z0-9_.-]{1,256}$/;

function current(check: () => void): void {
  let result: unknown;
  try { result = check(); } catch { throw new NativeProfileStateError("STALE", "Native profile authority is no longer current."); }
  if (result !== undefined) {
    void Promise.resolve(result).catch(() => {});
    throw new NativeProfileStateError("STALE", "Native profile authorization must validate synchronously.");
  }
}

function bounded<T>(work: () => Promise<T> | T, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([Promise.resolve().then(work), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new NativeProfileStateError("UNCERTAIN", "Native profile operation exceeded its deadline.")), timeoutMs); })]).finally(() => clearTimeout(timer));
}

function webUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new NativeProfileStateError("INVALID", "Native state requires a valid web target."); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new NativeProfileStateError("INVALID", "Native state requires an authenticated web target.");
  return url;
}

/** Obscura 0.2.8 persists origin storage under an ASCII prefix and a 64-bit FNV-1a suffix. */
export function nativeStorageFilename(origin: string): string {
  if (webUrl(origin).origin !== origin) throw new NativeProfileStateError("INVALID", "Native storage requires an exact canonical origin.");
  let hash = 0xcbf29ce484222325n;
  for (const byte of Buffer.from(origin)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return `${origin.slice(0, 48).replace(/[^A-Za-z0-9.]/g, "_")}-${hash.toString(16).padStart(16, "0")}.json`;
}

function targetState(vault: BotAuthVault | null, url: URL): NativeState {
  const normalized = validateBrowserAuthVault(vault ?? { version: 1, updatedAt: 0, cookies: [], localStorageByOrigin: {} });
  const cookies = normalized.cookies.filter((cookie) => {
    const host = cookie.domain.replace(/^\./, "");
    const domain = cookie.hostOnly ? host === url.hostname : host === url.hostname || url.hostname.endsWith(`.${host}`);
    const path = url.pathname === cookie.path || url.pathname.startsWith(cookie.path.endsWith("/") ? cookie.path : `${cookie.path}/`);
    return domain && path && (!cookie.secure || url.protocol === "https:") && (cookie.expires <= 0 || cookie.expires > Date.now() / 1000);
  }).map((cookie) => ({ ...cookie, expires: cookie.expires <= 0 ? null : cookie.expires }));
  return { cookies, origins: [{ origin: url.origin, entries: Object.entries(normalized.localStorageByOrigin[url.origin] ?? {}).sort(([a], [b]) => compare(a, b)) }] };
}

function compare(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }

function canonicalState(state: NativeState): string {
  const cookies = state.cookies.map((cookie) => [cookie.name, cookie.value, cookie.domain.replace(/^\./, ""), cookie.path, cookie.expires, cookie.httpOnly, cookie.secure, cookie.sameSite ?? "Lax", cookie.hostOnly]);
  cookies.sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b)));
  return JSON.stringify({ cookies, origins: state.origins.map((row) => ({ origin: row.origin, entries: [...row.entries].sort(([a], [b]) => compare(a, b)) })).sort((a, b) => compare(a.origin, b.origin)) });
}

function identity(a: BigIntStats, b: BigIntStats): boolean { return a.dev === b.dev && a.ino === b.ino && a.uid === b.uid; }
function privateEntry(stat: BigIntStats, directory: boolean): void {
  if ((directory ? !stat.isDirectory() : !stat.isFile()) || stat.uid !== BigInt(process.getuid!()) || Number(stat.mode & 0o777n) !== (directory ? 0o700 : 0o600) || !directory && stat.nlink !== 1n) {
    throw new NativeProfileStateError("PRIVATE", "Native authentication profiles require private owned regular entries.");
  }
}

async function checked<T>(guard: () => void, work: () => Promise<T>): Promise<T> { guard(); const value = await work(); guard(); return value; }

async function trustedTool(file: string, guard: () => void): Promise<void> {
  if (!isAbsolute(file) || await checked(guard, () => fs.realpath(file)) !== file) throw new NativeProfileStateError("PRIVATE", "Native ACL tools require verified absolute paths.");
  const stat = await checked(guard, () => fs.lstat(file));
  if (!stat.isFile() || stat.uid !== 0 || stat.mode & 0o022) throw new NativeProfileStateError("PRIVATE", "Native ACL tools must be root-owned and immutable to other users.");
}

async function acl(tools: NativeProfileAclTools, directory: string, sanitize: boolean, guard: () => void, remainingMs: () => number): Promise<void> {
  await Promise.all([trustedTool(tools.setfacl, guard), trustedTool(tools.getfacl, guard)]);
  const options = () => ({ timeout: Math.min(2000, Math.max(1, Math.floor(remainingMs()))), maxBuffer: 8192, env: { LANG: "C", LC_ALL: "C" }, windowsHide: true });
  if (sanitize) await checked(guard, () => runFile(tools.setfacl, ["--remove-all", "--remove-default", "--physical", "--", directory], options()));
  const { stdout } = await checked(guard, () => runFile(tools.getfacl, ["--omit-header", "--numeric", "--absolute-names", "--", directory], options()));
  if (stdout.trim().split("\n").sort().join("\n") !== ["user::rwx", "group::---", "other::---"].sort().join("\n")) throw new NativeProfileStateError("PRIVATE", "Native profile ACLs must grant only their owner access.");
}

async function privateWrite(file: string, value: unknown, guard: () => void, created?: (stat: BigIntStats) => void): Promise<void> {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
  if (bytes.length > MAX_BYTES) throw new NativeProfileStateError("INVALID", "Native profile state exceeds its size limit.");
  guard(); const handle = await fs.open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { const opened = await handle.stat({ bigint: true }); privateEntry(opened, false); created?.(opened); guard(); await checked(guard, () => handle.chmod(0o600)); await checked(guard, () => handle.writeFile(bytes)); await checked(guard, () => handle.sync()); privateEntry(await checked(guard, () => handle.stat({ bigint: true })), false); }
  finally { await handle.close(); }
}

async function removeOwnedFile(directory: string, name: string, expected: BigIntStats | undefined, guard?: () => void): Promise<void> {
  guard?.();
  const file = join(directory, name);
  let actual: BigIntStats;
  try { actual = await fs.lstat(file, { bigint: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT" && !expected) return; throw error; }
  guard?.();
  if (!expected || !identity(expected, actual)) throw new NativeProfileStateError("STALE", "Native profile cleanup file identity changed.");
  privateEntry(actual, false);
  await fs.unlink(file);
  guard?.();
}

async function readJson(file: string, guard: () => void): Promise<{ value: unknown; stat: BigIntStats; bytes: Buffer }> {
  guard(); const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    guard(); const before = await checked(guard, () => handle.stat({ bigint: true })); privateEntry(before, false);
    if (before.size > BigInt(MAX_BYTES)) throw new NativeProfileStateError("INVALID", "Native profile state exceeds its size limit.");
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let size = 0;
    while (size < bytes.length) { const read = await checked(guard, () => handle.read(bytes, size, bytes.length - size, size)); if (!read.bytesRead) break; size += read.bytesRead; }
    const after = await checked(guard, () => handle.stat({ bigint: true })); privateEntry(after, false);
    if (!identity(before, after) || before.size !== after.size || before.mtimeNs !== after.mtimeNs || size !== Number(before.size)) throw new NativeProfileStateError("UNCERTAIN", "Native profile changed during readback.");
    let value: unknown;
    try { value = JSON.parse(bytes.subarray(0, size).toString("utf8")); }
    catch { throw new NativeProfileStateError("INVALID", "Native profile returned invalid JSON."); }
    return { value, stat: after, bytes: bytes.subarray(0, size) };
  } finally { await handle.close(); }
}

/** A fresh, target-only profile. It never exports raw Obscura state or dispatches page mutations. */
export interface PreparedNativeAuthProfile {
  readonly directory: string;
  readonly lockFd: number;
  readonly hydratedCookies: number;
  readonly connectionId: string;
  bindProcess(process: Omit<NativeProfileProcess, "device" | "inode">, current: () => void): Promise<void>;
  /** Verifies initial hydration, not later auth export. Client callbacks bind permanently; each call requires fresh synchronous caller authority across all sensitive awaits. */
  flushAndVerify(client: NativeStateFlush, assertOperationCurrent: () => void): Promise<void>;
  /** Releases the host descriptor; the authenticated lifecycle owner retains responsibility for guest/process/profile cleanup. */
  close(): Promise<void>;
}

function capturedScope(scope: NativeStateScope): NativeStateScope {
  if (!scope || typeof scope !== "object") throw new NativeProfileStateError("INVALID", "Invalid native profile authority.");
  const { namespace, dataDir, botId, session, threadId, guestId, connectionId, assertCurrent } = scope;
  if (namespace !== "obscura" || typeof dataDir !== "string" || !dataDir || typeof assertCurrent !== "function" ||
    typeof botId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(botId) ||
    typeof session !== "string" || !/^[A-Za-z0-9_.-]{1,96}$/.test(session) ||
    ![threadId, guestId, connectionId].every((value) => typeof value === "string" && opaque.test(value))) throw new NativeProfileStateError("INVALID", "Invalid native profile authority.");
  return { namespace, dataDir, botId, session, threadId, guestId, connectionId, assertCurrent: assertCurrent.bind(scope) };
}

export interface NativeProfileProcess {
  pid: number;
  started: string;
  executable: string;
  args: string[];
  device: string;
  inode: string;
}

export function nativeAuthBotDirectory(dataDir: string, botId: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(botId)) throw new NativeProfileStateError("INVALID", "Invalid native profile bot.");
  return join(resolve(dataDir), `native-auth-${createHash("sha256").update(JSON.stringify(["obscura", botId])).digest("hex")}`);
}

export function nativeAuthSessionDirectory(dataDir: string, botId: string, session: string): string {
  if (!/^[A-Za-z0-9_.-]{1,96}$/.test(session)) throw new NativeProfileStateError("INVALID", "Invalid native profile session.");
  return join(nativeAuthBotDirectory(dataDir, botId), createHash("sha256").update(JSON.stringify(["obscura", session])).digest("hex"));
}

/** Linux flock locks survive the helper because inherited descriptors share one open file description. */
export async function claimNativeProfileLock(fd: number, guard: () => void): Promise<boolean> {
  await trustedTool("/usr/bin/flock", guard); guard();
  const child = spawn("/usr/bin/flock", ["--nonblock", "--exclusive", "3"], { stdio: ["ignore", "ignore", "ignore", fd], env: { PATH: "/usr/bin:/bin" }, shell: false });
  const code = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill("SIGKILL"); }, 2000);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", result => { clearTimeout(timer); resolve(result); });
  });
  guard();
  if (code !== 0 && code !== 1) throw new NativeProfileStateError("UNCERTAIN", "Native lifetime lock admission failed.");
  return code === 0;
}

async function createProfileLock(recipient: RecipientDirectory, name: string, guard: () => void): Promise<fs.FileHandle> {
  await recipient.verify(); guard();
  const path = `/proc/self/fd/${recipient.fd}/${name}.lock`, handle = await fs.open(path, "wx+", 0o600);
  try {
    const stat = await checked(guard, () => handle.stat({ bigint: true })); privateEntry(stat, false);
    if (!await claimNativeProfileLock(handle.fd, guard)) throw new NativeProfileStateError("STALE", "The native profile lifetime is already held.");
    const named = await checked(guard, () => fs.lstat(path, { bigint: true })); privateEntry(named, false);
    if (!identity(stat, named)) throw new NativeProfileStateError("STALE", "Native lifetime lock identity changed.");
    return handle;
  } catch (error) { await handle.close(); throw error; }
}

async function initializeProfileLock(lock: fs.FileHandle, profile: BigIntStats, guard: () => void): Promise<void> {
  const held = await checked(guard, () => lock.stat({ bigint: true })); privateEntry(held, false);
  await checked(guard, () => lock.writeFile(JSON.stringify({ version: 1, device: String(profile.dev), inode: String(profile.ino), lockDevice: String(held.dev), lockInode: String(held.ino) })));
  await checked(guard, () => lock.sync());
}

type RecipientDirectory = { directory: string; fd: number; verify(): Promise<void>; close(): Promise<void> };
async function openRecipient(root: fs.FileHandle, dataDir: string, botId: string, session: string, tools: NativeProfileAclTools, guard: () => void, remaining: () => number): Promise<RecipientDirectory> {
  const entries: { parent: fs.FileHandle; handle: fs.FileHandle; name: string; stat: BigIntStats }[] = [];
  const directory = nativeAuthSessionDirectory(dataDir, botId, session);
  const names = [basename(dirname(directory)), basename(directory)];
  try {
    let parent = root;
    for (const name of names) {
      const path = `/proc/self/fd/${parent.fd}/${name}`; let created = false;
      guard(); try { await fs.mkdir(path, { mode: 0o700 }); created = true; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      guard(); const stat = await fs.lstat(path, { bigint: true }); privateEntry(stat, true);
      const handle = await fs.open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      entries.push({ parent, handle, name, stat }); guard();
      privateEntry(await handle.stat({ bigint: true }), true);
      if (!identity(stat, await handle.stat({ bigint: true }))) throw new NativeProfileStateError("STALE", "Native recipient directory changed.");
      await acl(tools, `/proc/${process.pid}/fd/${handle.fd}/.`, created, guard, remaining); parent = handle;
    }
    const verify = async () => {
      for (const entry of entries) {
        const held = await checked(guard, () => entry.handle.stat({ bigint: true })), named = await checked(guard, () => fs.lstat(`/proc/self/fd/${entry.parent.fd}/${entry.name}`, { bigint: true }));
        privateEntry(held, true); privateEntry(named, true);
        if (!identity(entry.stat, held) || !identity(entry.stat, named)) throw new NativeProfileStateError("STALE", "Native recipient directory changed.");
        await acl(tools, `/proc/${process.pid}/fd/${entry.handle.fd}/.`, false, guard, remaining);
      }
    };
    await verify();
    return { directory, fd: parent.fd, verify, async close() {
      const closed = await Promise.allSettled(entries.map(entry => Promise.resolve().then(() => entry.handle.close())));
      if (closed.some(result => result.status === "rejected")) throw new NativeProfileStateError("UNCERTAIN", "Native recipient descriptor cleanup failed.");
    } };
  } catch (error) { await Promise.allSettled(entries.map(entry => entry.handle.close())); throw error; }
}

function processRecord(value: unknown): NativeProfileProcess {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new NativeProfileStateError("PRIVATE", "Invalid native process ownership record.");
  const row = value as NativeProfileProcess;
  if (Object.keys(row).sort().join(",") !== "args,device,executable,inode,pid,started" || !Number.isSafeInteger(row.pid) || row.pid <= 1 || !/^[0-9]{1,32}$/.test(row.started) || !isAbsolute(row.executable) || row.executable.length > 4096 || !Array.isArray(row.args) || row.args.length > 24 || row.args.some(arg => typeof arg !== "string" || arg.includes("\0") || arg.length > 4096) || !/^[0-9]{1,32}$/.test(row.device) || !/^[0-9]{1,32}$/.test(row.inode)) throw new NativeProfileStateError("PRIVATE", "Invalid native process ownership record.");
  return { ...row, args: [...row.args] };
}

async function bindProfileProcess(recipient: RecipientDirectory, name: string, stat: BigIntStats, process: Omit<NativeProfileProcess, "device" | "inode">, guard: () => void): Promise<void> {
  const record = processRecord({ ...process, device: String(stat.dev), inode: String(stat.ino) });
  await recipient.verify();
  await privateWrite(`/proc/self/fd/${recipient.fd}/${name}.owner`, record, guard, () => {});
  await recipient.verify(); guard();
}

export async function prepareNativeAuthProfile(scope: NativeStateScope, key32: Buffer, targetUrl: string, tools: NativeProfileAclTools, assertOperationCurrent: () => void): Promise<PreparedNativeAuthProfile> {
  if (process.platform !== "linux" || !process.getuid) throw new NativeProfileStateError("INVALID", "Native profile ACL verification requires the qualified Linux host.");
  if (!Buffer.isBuffer(key32) || key32.length !== 32) throw new NativeProfileStateError("INVALID", "Native profile requires a 32-byte encryption key.");
  const key = Buffer.from(key32);
  const { dataDir, botId, session, connectionId, assertCurrent } = capturedScope(scope);
  const check = assertCurrent.bind(scope), capturedTools = Object.freeze({ setfacl: tools.setfacl, getfacl: tools.getfacl });
  if (typeof assertOperationCurrent !== "function") throw new NativeProfileStateError("INVALID", "Native profile requires current operation authority.");
  let operationCheck: (() => void) | undefined = assertOperationCurrent;
  let clientBinding: BoundNativeFlush | undefined;
  let operationDeadline: number | undefined = performance.now() + 15_000;
  const remainingMs = () => operationDeadline === undefined ? 2000 : Math.max(1, operationDeadline - performance.now());
  const assertDeadline = () => { if (operationDeadline !== undefined && performance.now() >= operationDeadline) throw new NativeProfileStateError("UNCERTAIN", "Native profile operation exceeded its absolute deadline."); };
  const guard = () => {
    assertDeadline(); current(check); assertDeadline();
    if (operationCheck) { current(operationCheck); assertDeadline(); }
    if (clientBinding) { current(clientBinding.check); assertDeadline(); }
  };
  guard();
  if ((await checked(guard, () => fs.lstat(dataDir))).isSymbolicLink()) throw new NativeProfileStateError("PRIVATE", "Native profile data directory must not be a symbolic link.");
  const canonicalData = await checked(guard, () => fs.realpath(dataDir)); guard();
  const target = webUrl(targetUrl);
  guard(); const root = await fs.open(canonicalData, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  let rootStat: BigIntStats, expected: NativeState, expectedText: string;
  try {
    guard(); rootStat = await checked(guard, () => root.stat({ bigint: true }));
    if (!rootStat.isDirectory() || rootStat.uid !== BigInt(process.getuid()) || rootStat.mode & 0o022n) throw new NativeProfileStateError("PRIVATE", "Native profile data directory must be owned and non-writable by other users.");
    const vault = await loadEncryptedVault(canonicalData, botId, key, { botId, session, dataDir: canonicalData, root, assertCurrent: guard }); guard();
    if (!identity(rootStat, await checked(guard, () => fs.lstat(canonicalData, { bigint: true })))) throw new NativeProfileStateError("STALE", "Native profile data directory identity changed.");
    expected = targetState(vault, target); expectedText = canonicalState(expected);
    if (Buffer.byteLength(JSON.stringify(expected)) > MAX_BYTES) throw new NativeProfileStateError("INVALID", "Native profile state exceeds its size limit.");
  } catch (error) { await root.close(); guard(); throw error; }
  let recipient: RecipientDirectory;
  try { recipient = await openRecipient(root, canonicalData, botId, session, capturedTools, guard, remainingMs); }
  catch (error) { await root.close(); throw error; }
  const name = `state-${randomUUID()}`;
  const directory = join(recipient.directory, name), anchored = `/proc/self/fd/${recipient.fd}/${name}`;
  let profile: fs.FileHandle | undefined, initialStore: fs.FileHandle | undefined, lock: fs.FileHandle | undefined, closed = false, failed = false, busy = false;
  let createdIdentity: BigIntStats | undefined, storeIdentity: BigIntStats | undefined;
  const initialFiles = new Map<string, BigIntStats>();
  try {
    lock = await createProfileLock(recipient, name, guard);
    guard(); await fs.mkdir(anchored, { mode: 0o700 });
    createdIdentity = await fs.lstat(anchored, { bigint: true }); privateEntry(createdIdentity, true);
    profile = await fs.open(anchored, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    guard(); const original = await checked(guard, () => profile!.stat({ bigint: true })); privateEntry(original, true);
    if (!identity(createdIdentity, original)) throw new NativeProfileStateError("STALE", "Native profile directory identity changed.");
    await initializeProfileLock(lock, original, guard);
    guard();
    const profilePath = `/proc/self/fd/${profile.fd}`;
    const assertProfile = async () => {
      guard(); await recipient.verify();
      if (closed || failed || !profile) throw new NativeProfileStateError("STALE", "Native profile authority has ended.");
      const now = await checked(guard, () => fs.lstat(anchored, { bigint: true })); guard(); privateEntry(now, true);
      if (!identity(original, now) || !identity(rootStat, await checked(guard, () => fs.lstat(canonicalData, { bigint: true })))) throw new NativeProfileStateError("STALE", "Native profile directory identity changed.");
      guard();
    };
    await acl(capturedTools, `/proc/${process.pid}/fd/${profile.fd}/.`, true, guard, remainingMs); await assertProfile();
    guard(); await fs.mkdir(join(profilePath, "localStorage"), { mode: 0o700 });
    const originalStore = await fs.lstat(join(profilePath, "localStorage"), { bigint: true }); privateEntry(originalStore, true);
    storeIdentity = originalStore;
    guard(); initialStore = await fs.open(join(profilePath, "localStorage"), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    const assertInitialStore = async () => {
      await assertProfile();
      if (!identity(originalStore, await checked(guard, () => fs.lstat(join(profilePath, "localStorage"), { bigint: true }))) ||
        !identity(originalStore, await checked(guard, () => initialStore!.stat({ bigint: true })))) throw new NativeProfileStateError("STALE", "Native initial storage directory identity changed.");
    };
    await assertInitialStore();
    await privateWrite(join(profilePath, "cookies.json"), expected.cookies, guard, (stat) => { initialFiles.set("cookies.json", stat); }); await assertInitialStore();
    await privateWrite(`/proc/self/fd/${initialStore.fd}/${nativeStorageFilename(target.origin)}`, expected.origins[0], guard, (stat) => { initialFiles.set("origin", stat); }); await assertInitialStore();
    await checked(guard, () => profile!.sync()); await assertProfile();
    const snapshot = async () => {
      await assertProfile(); await acl(capturedTools, `/proc/${process.pid}/fd/${profile!.fd}/.`, false, guard, remainingMs); await assertProfile();
      const names = (await checked(guard, () => fs.readdir(profilePath))).sort(); await assertProfile();
      if (names.join("\0") !== "cookies.json\0localStorage") throw new NativeProfileStateError("PRIVATE", "Native profile contains unexpected entries.");
      const stores = join(profilePath, "localStorage"), storeStat = await checked(guard, () => fs.lstat(stores, { bigint: true })); privateEntry(storeStat, true);
      if (!identity(originalStore, storeStat)) throw new NativeProfileStateError("STALE", "Native storage directory identity changed.");
      guard(); const store = await fs.open(stores, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try {
      guard(); if (!identity(storeStat, await checked(guard, () => store.stat({ bigint: true })))) throw new NativeProfileStateError("STALE", "Native storage directory changed.");
      const storePath = `/proc/self/fd/${store.fd}`;
      const originNames = await checked(guard, () => fs.readdir(storePath));
      if (originNames.length !== 1 || originNames[0] !== nativeStorageFilename(target.origin)) throw new NativeProfileStateError("MISMATCH", "Native profile storage origins changed.");
      const cookie = await readJson(join(profilePath, "cookies.json"), guard), origin = await readJson(join(storePath, originNames[0]), guard);
      if (cookie.bytes.length + origin.bytes.length > MAX_BYTES) throw new NativeProfileStateError("INVALID", "Native profile state exceeds its size limit.");
      if (!Array.isArray(cookie.value) || !origin.value || typeof origin.value !== "object" || Array.isArray(origin.value) || Object.keys(origin.value).sort().join(",") !== "entries,origin") throw new NativeProfileStateError("MISMATCH", "Native profile returned malformed state.");
      const row = origin.value as Record<string, unknown>;
      if (row.origin !== target.origin || !Array.isArray(row.entries) || row.entries.some((pair) => !Array.isArray(pair) || pair.length !== 2 || pair.some((value) => typeof value !== "string")) || new Set(row.entries.map((pair) => pair[0])).size !== row.entries.length) throw new NativeProfileStateError("MISMATCH", "Native profile storage origin or entries changed.");
      let parsed: BotAuthVault;
      try { parsed = validateBrowserAuthVault({ version: 1, updatedAt: 0, cookies: cookie.value.map((value: unknown) => {
        if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, "hostOnly") || typeof (value as Record<string, unknown>).hostOnly !== "boolean") throw new NativeProfileStateError("MISMATCH", "Native profile omitted cookie isolation properties.");
        const item = value as Record<string, unknown>; return { ...item, domain: item.hostOnly === false && typeof item.domain === "string" ? `.${item.domain.replace(/^\./, "")}` : item.domain, expires: item.expires === null ? 0 : item.expires };
      }), localStorageByOrigin: { [target.origin]: Object.fromEntries(row.entries) } }); }
      catch { throw new NativeProfileStateError("MISMATCH", "Native profile changed the persisted authentication schema."); }
      const rawState = { cookies: cookie.value as NativeCookie[], origins: [{ origin: target.origin, entries: row.entries as [string, string][] }] };
      if (canonicalState(rawState) !== expectedText) throw new NativeProfileStateError("MISMATCH", "Native profile changed the persisted authentication properties.");
      const actual = { cookies: parsed.cookies.map((item) => ({ ...item, expires: item.expires <= 0 ? null : item.expires })), origins: [{ origin: target.origin, entries: Object.entries(parsed.localStorageByOrigin[target.origin]) }] };
      if (canonicalState(actual) !== expectedText) throw new NativeProfileStateError("MISMATCH", "Native profile did not preserve complete target authentication state.");
      if (!identity(storeStat, await checked(guard, () => fs.lstat(stores, { bigint: true })))) throw new NativeProfileStateError("STALE", "Native storage directory changed.");
      await assertProfile(); return { ...cookie, originBytes: origin.bytes, originName: originNames[0] };
      } finally { await store.close(); }
    };
    await snapshot();
    await initialStore.close(); initialStore = undefined; guard();
    operationDeadline = undefined; operationCheck = undefined;
    return Object.freeze({ directory, lockFd: lock.fd, hydratedCookies: expected.cookies.length, connectionId,
      async flushAndVerify(client: NativeStateFlush, assertOperationCurrent: () => void) {
        if (busy) throw new NativeProfileStateError("STALE", "Native profile verification is already active.");
        if (typeof assertOperationCurrent !== "function") throw new NativeProfileStateError("INVALID", "Native profile requires current operation authority.");
        if (client.connectionId !== connectionId || client.profileDirectory !== directory || clientBinding && clientBinding.identity !== client) throw new NativeProfileStateError("STALE", "Native profile connection identity changed.");
        let binding = clientBinding;
        if (!binding) {
          const { timeoutMs = 15_000, call, assertCurrent: clientCurrent, invalidateOwned } = client;
          if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15_000) throw new NativeProfileStateError("INVALID", "Invalid native profile deadline.");
          if (![call, clientCurrent, invalidateOwned].every((value) => typeof value === "function")) throw new NativeProfileStateError("INVALID", "Invalid native profile transport authority.");
          binding = { identity: client, call: call.bind(client), check: clientCurrent.bind(client), invalidate: invalidateOwned.bind(client), timeoutMs };
        }
        const { call, check: clientCheck, invalidate, timeoutMs } = binding;
        busy = true; operationDeadline = performance.now() + timeoutMs; operationCheck = assertOperationCurrent;
        let dispatched = false, backupClosed = false;
        let backupPath: string | undefined, backupIdentity: BigIntStats | undefined, backupOrigin: string | undefined;
        let backup: fs.FileHandle | undefined, backupStore: fs.FileHandle | undefined, backupStoreIdentity: BigIntStats | undefined;
        const backupFiles = new Map<string, BigIntStats>();
        const closeBackup = async () => {
          backupClosed = true;
          const results = await Promise.allSettled([Promise.resolve().then(() => backupStore?.close()), Promise.resolve().then(() => backup?.close())]);
          if (results.some((result) => result.status === "rejected")) throw new NativeProfileStateError("UNCERTAIN", "Native profile backup descriptor cleanup failed; recovery is required.");
        };
        const removeBackup = async (cleanup = false) => {
          const cleanupDeadline = performance.now() + 2000;
          const cleanupGuard = () => { if (performance.now() >= cleanupDeadline) throw new NativeProfileStateError("UNCERTAIN", "Native profile backup cleanup exceeded its deadline."); };
          const removeGuard = cleanup ? cleanupGuard : guard;
          removeGuard();
          if (!backupPath || !backupIdentity || !backupOrigin || !backup) return;
          if (!identity(backupIdentity, await checked(removeGuard, () => fs.lstat(backupPath!, { bigint: true })))) throw new NativeProfileStateError("STALE", "Native profile backup identity changed.");
          const backupRoot = `/proc/self/fd/${backup.fd}`;
          if (backupStore && backupStoreIdentity) {
            if (!identity(backupStoreIdentity, await checked(removeGuard, () => fs.lstat(join(backupRoot, "localStorage"), { bigint: true })))) throw new NativeProfileStateError("STALE", "Native profile backup storage identity changed.");
            await removeOwnedFile(`/proc/self/fd/${backupStore.fd}`, backupOrigin, backupFiles.get("origin"), removeGuard);
            if (!identity(backupStoreIdentity, await checked(removeGuard, () => fs.lstat(join(backupRoot, "localStorage"), { bigint: true })))) throw new NativeProfileStateError("STALE", "Native profile backup storage identity changed.");
            await checked(removeGuard, () => fs.rmdir(join(backupRoot, "localStorage")));
          }
          await removeOwnedFile(backupRoot, "cookies.json", backupFiles.get("cookies"), removeGuard);
          if (!identity(backupIdentity, await checked(removeGuard, () => fs.lstat(backupPath!, { bigint: true })))) throw new NativeProfileStateError("STALE", "Native profile backup identity changed.");
          await checked(removeGuard, () => fs.rmdir(backupPath!));
        };
        try {
          guard(); current(clientCheck); guard(); clientBinding ??= binding;
          const before = await snapshot(); current(clientCheck);
          const backupName = `${name}.backup-${randomUUID()}`;
          backupPath = `/proc/self/fd/${recipient.fd}/${backupName}`; backupOrigin = before.originName;
          guard(); await fs.mkdir(backupPath, { mode: 0o700 });
          backupIdentity = await fs.lstat(backupPath, { bigint: true }); privateEntry(backupIdentity, true);
          backup = await fs.open(backupPath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
          await assertProfile();
            const backupStat = await checked(guard, () => backup!.stat({ bigint: true }));
            if (!identity(backupIdentity, backupStat)) throw new NativeProfileStateError("STALE", "Native profile backup identity changed.");
            privateEntry(backupStat, true);
            await acl(capturedTools, `/proc/${process.pid}/fd/${backup.fd}/.`, true, guard, remainingMs); await assertProfile();
            guard(); await fs.mkdir(`/proc/self/fd/${backup.fd}/localStorage`, { mode: 0o700 });
            backupStore = await fs.open(`/proc/self/fd/${backup.fd}/localStorage`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
            backupStoreIdentity = await backupStore.stat({ bigint: true }); privateEntry(backupStoreIdentity, true); guard();
            await privateWrite(`/proc/self/fd/${backup.fd}/cookies.json`, before.bytes, guard, (stat) => { backupFiles.set("cookies", stat); });
            await privateWrite(`/proc/self/fd/${backupStore.fd}/${before.originName}`, before.originBytes, guard, (stat) => { backupFiles.set("origin", stat); });
            const savedCookie = await readJson(`/proc/self/fd/${backup.fd}/cookies.json`, guard), savedOrigin = await readJson(`/proc/self/fd/${backupStore.fd}/${before.originName}`, guard);
            if (!savedCookie.bytes.equals(before.bytes) || !savedOrigin.bytes.equals(before.originBytes)) throw new NativeProfileStateError("MISMATCH", "Native profile backup differs from its complete source state.");
            await checked(guard, () => backupStore!.sync()); await checked(guard, () => backup!.sync()); await assertProfile(); current(clientCheck);
            if (!identity(backupStat, await fs.lstat(backupPath, { bigint: true }))) throw new NativeProfileStateError("STALE", "Native profile backup identity changed.");
          const result = await bounded(async () => {
            guard(); current(clientCheck); guard(); dispatched = true;
            try { return await call("browser_set_storage_state", { state: {} }); }
            catch { throw new NativeProfileStateError("UNCERTAIN", "Native profile flush outcome is uncertain; replay is forbidden."); }
          }, Math.max(1, operationDeadline - performance.now()));
          current(clientCheck); await assertProfile();
          if (!result || typeof result !== "object" || Array.isArray(result)) throw new NativeProfileStateError("UNCERTAIN", "Native profile flush returned an unsupported acknowledgement.");
          const { content, isError } = result as Record<string, unknown>;
          if (isError !== undefined && typeof isError !== "boolean" || !Array.isArray(content) || content.some((item) => !item || typeof item !== "object" || Array.isArray(item) || item.type !== "text" || typeof item.text !== "string")) throw new NativeProfileStateError("UNCERTAIN", "Native profile flush returned an unsupported acknowledgement.");
          if (isError === true) throw new NativeProfileStateError("REFUSED", "Native profile flush was refused.");
          if (content.length !== 1 || content[0].text !== "Restored 0 web storage entries; processed 0 cookie entries.") throw new NativeProfileStateError("UNCERTAIN", "Native profile flush returned an unsupported acknowledgement.");
          const after = await snapshot(); current(clientCheck);
          if (identity(before.stat, after.stat)) throw new NativeProfileStateError("UNCERTAIN", "Native profile flush acknowledged without fresh persisted state.");
          await assertProfile();
          if (!identity(backupIdentity, await fs.lstat(backupPath, { bigint: true }))) throw new NativeProfileStateError("STALE", "Native profile backup identity changed.");
          await removeBackup();
          await closeBackup(); guard();
        } catch (error) {
          if (dispatched) failed = true;
          if (!dispatched) await removeBackup(true);
          if (dispatched && !(error instanceof NativeProfileStateError && error.code === "REFUSED")) {
            try { await bounded(invalidate, 2000); }
            catch { throw new NativeProfileStateError("UNCERTAIN", "Native profile generation invalidation did not complete; recovery is required."); }
          }
          if (dispatched && !(error instanceof NativeProfileStateError)) throw new NativeProfileStateError("UNCERTAIN", "Native profile flush outcome is uncertain; replay is forbidden.");
          throw error;
        } finally {
          try { if (!backupClosed) await closeBackup(); }
          finally { busy = false; operationDeadline = undefined; operationCheck = undefined; }
        }
      },
      async bindProcess(process: Omit<NativeProfileProcess, "device" | "inode">, operation: () => void) { await assertProfile(); await bindProfileProcess(recipient, name, original, process, () => { current(operation); guard(); }); await assertProfile(); },
      async close() {
        if (busy) throw new NativeProfileStateError("STALE", "Native profile verification is still active.");
        if (closed) return; closed = true;
        const closedHandles = await Promise.allSettled([profile!.close(), lock!.close(), recipient.close(), root.close()]);
        if (closedHandles.some(result => result.status === "rejected")) throw new NativeProfileStateError("UNCERTAIN", "Native profile descriptor cleanup failed.");
      },
    });
  } catch (error) {
    try {
      if (createdIdentity && profile && identity(createdIdentity, await fs.lstat(anchored, { bigint: true }))) {
        const base = `/proc/self/fd/${profile.fd}`, names = await fs.readdir(base);
        if (names.some((name) => name !== "cookies.json" && name !== "localStorage")) throw new NativeProfileStateError("STALE", "Native profile cleanup found unrelated entries.");
        if (storeIdentity) {
          if (!identity(storeIdentity, await fs.lstat(join(base, "localStorage"), { bigint: true }))) throw new NativeProfileStateError("STALE", "Native profile cleanup storage identity changed.");
          initialStore ??= await fs.open(join(base, "localStorage"), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
          if (!identity(storeIdentity, await initialStore.stat({ bigint: true }))) throw new NativeProfileStateError("STALE", "Native profile cleanup storage identity changed.");
          const storeBase = `/proc/self/fd/${initialStore.fd}`, filename = nativeStorageFilename(target.origin);
          if ((await fs.readdir(storeBase)).some((name) => name !== filename)) throw new NativeProfileStateError("STALE", "Native profile cleanup found unrelated storage.");
          await removeOwnedFile(storeBase, filename, initialFiles.get("origin"));
          if (!identity(storeIdentity, await fs.lstat(join(base, "localStorage"), { bigint: true }))) throw new NativeProfileStateError("STALE", "Native profile cleanup storage identity changed.");
          await fs.rmdir(join(base, "localStorage"));
        } else if (names.includes("localStorage")) throw new NativeProfileStateError("STALE", "Native profile cleanup cannot prove storage ownership.");
        await removeOwnedFile(base, "cookies.json", initialFiles.get("cookies.json"));
        if (identity(createdIdentity, await fs.lstat(anchored, { bigint: true }))) await fs.rmdir(anchored);
      }
      if (lock) await removeOwnedFile(`/proc/self/fd/${recipient.fd}`, `${name}.lock`, await lock.stat({ bigint: true }));
    } catch { /* A replaced entry is retained; cleanup must not hide the original refusal. */ }
    finally { await Promise.allSettled([initialStore?.close(), profile?.close(), lock?.close(), recipient.close(), root.close()]); }
    throw error;
  }
}


export interface PreparedEmptyNativeProfile {
  readonly directory: string;
  readonly lockFd: number;
  verifyEmpty(assertOperationCurrent: () => void): Promise<void>;
  bindProcess(process: Omit<NativeProfileProcess, "device" | "inode">, current: () => void): Promise<void>;
  close(): Promise<void>;
}

export async function prepareEmptyNativeProfile(scope: NativeStateScope, tools: NativeProfileAclTools, assertOperationCurrent: () => void): Promise<PreparedEmptyNativeProfile> {
  if (process.platform !== "linux" || !process.getuid) throw new NativeProfileStateError("INVALID", "Native profile ACL verification requires the qualified Linux host.");
  if (typeof assertOperationCurrent !== "function") throw new NativeProfileStateError("INVALID", "Native bootstrap requires current operation authority.");
  const captured = capturedScope(scope), capturedTools = { setfacl: tools.setfacl, getfacl: tools.getfacl }, until = performance.now() + 15_000;
  const guard = () => { current(captured.assertCurrent); current(assertOperationCurrent); if (performance.now() >= until) throw new NativeProfileStateError("UNCERTAIN", "Native bootstrap profile exceeded its deadline."); };
  guard();
  if ((await checked(guard, () => fs.lstat(captured.dataDir))).isSymbolicLink()) throw new NativeProfileStateError("PRIVATE", "Native profile data directory must not be a symbolic link.");
  const data = await checked(guard, () => fs.realpath(captured.dataDir));
  const root = await fs.open(data, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  let profile: fs.FileHandle | undefined, lock: fs.FileHandle | undefined, recipient: RecipientDirectory | undefined, closed = false;
  const name = `empty-${randomUUID()}`;
  let anchored = "", directory = "";
  let original: BigIntStats | undefined, cookiesIdentity: BigIntStats | undefined, storageIdentity: BigIntStats | undefined;
  try {
    const rootStat = await checked(guard, () => root.stat({ bigint: true }));
    if (!rootStat.isDirectory() || rootStat.uid !== BigInt(process.getuid()) || rootStat.mode & 0o022n) throw new NativeProfileStateError("PRIVATE", "Native bootstrap data root is not safely owned.");
    recipient = await openRecipient(root, data, captured.botId, captured.session, capturedTools, guard, () => until - performance.now());
    anchored = `/proc/self/fd/${recipient.fd}/${name}`; directory = join(recipient.directory, name);
    lock = await createProfileLock(recipient, name, guard);
    guard(); await fs.mkdir(anchored, { mode: 0o700 });
    original = await fs.lstat(anchored, { bigint: true }); privateEntry(original, true);
    await initializeProfileLock(lock, original, guard);
    profile = await fs.open(anchored, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    const base = `/proc/self/fd/${profile.fd}`;
    if (!identity(original, await checked(guard, () => profile!.stat({ bigint: true })))) throw new NativeProfileStateError("STALE", "Native bootstrap profile identity changed.");
    await acl(capturedTools, `/proc/${process.pid}/fd/${profile.fd}/.`, true, guard, () => until - performance.now());
    await privateWrite(join(base, "cookies.json"), [], guard, stat => { cookiesIdentity = stat; });
    guard(); await fs.mkdir(join(base, "localStorage"), { mode: 0o700 });
    storageIdentity = await fs.lstat(join(base, "localStorage"), { bigint: true }); privateEntry(storageIdentity, true); guard();
    const verifyEmpty = async (operation: () => void) => {
      const deadline = performance.now() + 15_000;
      const check = () => { if (closed || !profile) throw new NativeProfileStateError("STALE", "Native bootstrap profile is closed."); current(captured.assertCurrent); current(operation); if (performance.now() >= deadline) throw new NativeProfileStateError("UNCERTAIN", "Native bootstrap verification exceeded its deadline."); };
      check(); await recipient!.verify();
      if (!identity(rootStat, await checked(check, () => fs.lstat(data, { bigint: true }))) || !identity(original!, await checked(check, () => fs.lstat(anchored, { bigint: true })))) throw new NativeProfileStateError("STALE", "Native bootstrap root identity changed.");
      privateEntry(await checked(check, () => profile!.stat({ bigint: true })), true);
      await acl(capturedTools, `/proc/${process.pid}/fd/${profile!.fd}/.`, false, check, () => deadline - performance.now());
      if ((await checked(check, () => fs.readdir(base))).sort().join("\0") !== "cookies.json\0localStorage") throw new NativeProfileStateError("PRIVATE", "Native bootstrap contains unexpected entries.");
      privateEntry(await checked(check, () => fs.lstat(join(base, "localStorage"), { bigint: true })), true);
      if ((await checked(check, () => fs.readdir(join(base, "localStorage")))).length) throw new NativeProfileStateError("MISMATCH", "Native bootstrap contains origin storage.");
      const cookies = await readJson(join(base, "cookies.json"), check);
      if (!Array.isArray(cookies.value) || cookies.value.length) throw new NativeProfileStateError("MISMATCH", "Native bootstrap contains authentication state.");
    };
    await verifyEmpty(assertOperationCurrent); guard();
    return { directory, lockFd: lock.fd, verifyEmpty, async bindProcess(process: Omit<NativeProfileProcess, "device" | "inode">, operation: () => void) {
      await verifyEmpty(operation); await bindProfileProcess(recipient!, name, original!, process, () => { current(operation); guard(); }); await verifyEmpty(operation);
    }, async close() {
      if (closed) return;
      closed = true;
      const settled = await Promise.allSettled([Promise.resolve().then(() => profile!.close()), Promise.resolve().then(() => lock!.close()), Promise.resolve().then(() => recipient!.close()), Promise.resolve().then(() => root.close())]);
      if (settled.some(result => result.status === "rejected")) throw new NativeProfileStateError("UNCERTAIN", "Native bootstrap descriptor cleanup failed.");
    } };
  } catch (error) {
    if (original) {
      try {
        if (identity(original, await fs.lstat(anchored, { bigint: true }))) {
          if (profile) {
            const base = `/proc/self/fd/${profile.fd}`;
            if ((await fs.readdir(base)).some(entry => !["cookies.json", "localStorage"].includes(entry))) throw new NativeProfileStateError("STALE", "Native bootstrap cleanup found unrelated entries.");
            if (storageIdentity) {
              if (!identity(storageIdentity, await fs.lstat(join(base, "localStorage"), { bigint: true }))) throw new NativeProfileStateError("STALE", "Native bootstrap cleanup storage changed.");
              await fs.rmdir(join(base, "localStorage"));
            }
            await removeOwnedFile(base, "cookies.json", cookiesIdentity);
          }
          if (identity(original, await fs.lstat(anchored, { bigint: true }))) await fs.rmdir(anchored);
        }
      } catch {}
    }
    await Promise.allSettled([profile?.close(), lock?.close(), recipient?.close(), root.close()]); throw error;
  }
}


const profileName = /^(?:state|empty)-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const backupName = /^(?:state|empty)-[a-f0-9-]{36}\.backup-[a-f0-9-]{36}$/;
const storageName = /^[A-Za-z0-9._-]{1,48}-[a-f0-9]{16}\.json$/;
type RetireProfile = (directory: string, owner: NativeProfileProcess | undefined, current: () => void) => Promise<void>;

async function eraseProfile(parent: fs.FileHandle, name: string, expected: BigIntStats, verify: () => Promise<void>, guard: () => void, tools: NativeProfileAclTools): Promise<void> {
  const path = `/proc/self/fd/${parent.fd}/${name}`, handle = await fs.open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  let storage: fs.FileHandle | undefined;
  try {
    const held = await checked(guard, () => handle.stat({ bigint: true })); privateEntry(held, true);
    if (!identity(expected, held)) throw new NativeProfileStateError("STALE", "Native profile purge identity changed.");
    const check = async () => { await verify(); const named = await checked(guard, () => fs.lstat(path, { bigint: true })); privateEntry(named, true); if (!identity(expected, named)) throw new NativeProfileStateError("STALE", "Native profile purge identity changed."); };
    await check(); await acl(tools, `/proc/${process.pid}/fd/${handle.fd}/.`, false, guard, () => 2000);
    const base = `/proc/self/fd/${handle.fd}`, entries = await checked(guard, () => fs.readdir(base));
    if (entries.some(entry => !["cookies.json", "localStorage"].includes(entry))) throw new NativeProfileStateError("PRIVATE", "Native profile purge found unrelated entries.");
    const files: { parent: fs.FileHandle; name: string; stat: BigIntStats }[] = [];
    let storeStat: BigIntStats | undefined;
    if (entries.includes("cookies.json")) { const stat = await checked(guard, () => fs.lstat(join(base, "cookies.json"), { bigint: true })); privateEntry(stat, false); files.push({ parent: handle, name: "cookies.json", stat }); }
    if (entries.includes("localStorage")) {
      storeStat = await checked(guard, () => fs.lstat(join(base, "localStorage"), { bigint: true })); privateEntry(storeStat, true);
      storage = await fs.open(join(base, "localStorage"), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      if (!identity(storeStat, await storage.stat({ bigint: true }))) throw new NativeProfileStateError("STALE", "Native purge storage identity changed.");
      await acl(tools, `/proc/${process.pid}/fd/${storage.fd}/.`, false, guard, () => 2000);
      const names = await checked(guard, () => fs.readdir(`/proc/self/fd/${storage!.fd}`));
      if (names.length > 1000 || names.some(entry => !storageName.test(entry))) throw new NativeProfileStateError("PRIVATE", "Native profile purge found unrelated storage.");
      for (const entry of names) { const stat = await checked(guard, () => fs.lstat(`/proc/self/fd/${storage!.fd}/${entry}`, { bigint: true })); privateEntry(stat, false); files.push({ parent: storage, name: entry, stat }); }
    }
    for (const entry of files) {
      await check();
      if (storage && !identity(storeStat!, await checked(guard, () => fs.lstat(join(base, "localStorage"), { bigint: true })))) throw new NativeProfileStateError("STALE", "Native purge storage identity changed.");
      const file = `/proc/self/fd/${entry.parent.fd}/${entry.name}`, live = await checked(guard, () => fs.lstat(file, { bigint: true })); privateEntry(live, false);
      if (!identity(entry.stat, live)) throw new NativeProfileStateError("STALE", "Native purge file identity changed.");
      await checked(guard, () => fs.unlink(file));
    }
    await check();
    if (storage) { if (!identity(storeStat!, await checked(guard, () => fs.lstat(join(base, "localStorage"), { bigint: true })))) throw new NativeProfileStateError("STALE", "Native purge storage identity changed."); await checked(guard, () => fs.rmdir(join(base, "localStorage"))); }
    await check(); await checked(guard, () => fs.rmdir(path));
  } finally { await Promise.allSettled([storage?.close(), handle.close()]); }
}

/** Deletes only the scoped host plaintext namespace, after every target lifetime lock proves retirement. */
export async function purgeNativeAuthProfiles(dataDir: string, botId: string, session: string | undefined, assertCurrent: () => void, retire: RetireProfile, onlyProfile?: string): Promise<void> {
  if (process.platform !== "linux" || !process.getuid) throw new NativeProfileStateError("PRIVATE", "Native profile purge requires the qualified Linux host.");
  const guard = () => current(assertCurrent), tools = { setfacl: "/usr/bin/setfacl", getfacl: "/usr/bin/getfacl" };
  guard(); if (onlyProfile && !profileName.test(onlyProfile)) throw new NativeProfileStateError("PRIVATE", "Invalid native purge profile.");
  let dataStat: BigIntStats;
  try { dataStat = await fs.lstat(dataDir, { bigint: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  if (!dataStat.isDirectory() || dataStat.uid !== BigInt(process.getuid()) || dataStat.mode & 0o022n) throw new NativeProfileStateError("PRIVATE", "Native purge data root must be safely owned.");
  const data = await checked(guard, () => fs.realpath(dataDir)), botDirectory = nativeAuthBotDirectory(data, botId), root = await fs.open(data, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  let bot: fs.FileHandle | undefined;
  try {
    const verifyData = async () => { const held = await checked(guard, () => root.stat({ bigint: true })), named = await checked(guard, () => fs.lstat(data, { bigint: true })); if (!identity(dataStat, held) || !identity(dataStat, named) || named.mode & 0o022n || !named.isDirectory()) throw new NativeProfileStateError("STALE", "Native purge data root changed."); };
    await verifyData();
    try { bot = await fs.open(`/proc/self/fd/${root.fd}/${basename(botDirectory)}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    const botStat = await checked(guard, () => bot!.stat({ bigint: true })); privateEntry(botStat, true);
    const verifyBot = async () => { await verifyData(); const named = await checked(guard, () => fs.lstat(`/proc/self/fd/${root.fd}/${basename(botDirectory)}`, { bigint: true })); privateEntry(named, true); if (!identity(botStat, named)) throw new NativeProfileStateError("STALE", "Native purge bot recipient changed."); };
    await verifyBot(); await acl(tools, `/proc/${process.pid}/fd/${bot.fd}/.`, false, guard, () => 2000);
    const sessions = session === undefined ? await checked(guard, () => fs.readdir(`/proc/self/fd/${bot!.fd}`)) : [basename(nativeAuthSessionDirectory(data, botId, session))];
    if (sessions.length > 1000 || sessions.some(name => !/^[a-f0-9]{64}$/.test(name))) throw new NativeProfileStateError("PRIVATE", "Native purge found unrelated bot entries.");
    for (const recipient of sessions) {
      await verifyBot(); let held: fs.FileHandle;
      try { held = await fs.open(`/proc/self/fd/${bot.fd}/${recipient}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
      try {
        const recipientStat = await checked(guard, () => held.stat({ bigint: true })); privateEntry(recipientStat, true);
        const verify = async () => { await verifyBot(); const named = await checked(guard, () => fs.lstat(`/proc/self/fd/${bot!.fd}/${recipient}`, { bigint: true })); privateEntry(named, true); if (!identity(recipientStat, named)) throw new NativeProfileStateError("STALE", "Native purge session recipient changed."); };
        await verify(); await acl(tools, `/proc/${process.pid}/fd/${held.fd}/.`, false, guard, () => 2000);
        const entries = await checked(guard, () => fs.readdir(`/proc/self/fd/${held.fd}`)), bases = new Set<string>();
        if (entries.length > 1000) throw new NativeProfileStateError("PRIVATE", "Native profile purge exceeds its entry bound.");
        for (const name of entries) {
          const base = name.replace(/\.backup-[a-f0-9-]{36}$/, "").replace(/\.(?:lock|owner)$/, "");
          if (!profileName.test(base) || !(profileName.test(name) || backupName.test(name) || name === `${base}.owner` || name === `${base}.lock`)) throw new NativeProfileStateError("PRIVATE", "Native profile purge found unrelated recipient entries.");
          if (!onlyProfile || onlyProfile === base) bases.add(base);
        }
        for (const base of bases) {
          await verify(); const basePath = `/proc/self/fd/${held.fd}/${base}`, directory = join(botDirectory, recipient, base);
          let lock: fs.FileHandle | undefined;
          try {
            lock = await fs.open(`${basePath}.lock`, constants.O_RDWR | constants.O_NOFOLLOW);
            const lockStat = await checked(guard, () => lock!.stat({ bigint: true })); privateEntry(lockStat, false);
            const binding = await readJson(`${basePath}.lock`, guard), physical = binding.value as Record<string, unknown>;
            if (!physical || typeof physical !== "object" || Array.isArray(physical) || Object.keys(physical).sort().join(",") !== "device,inode,lockDevice,lockInode,version" || physical.version !== 1 || ![physical.device, physical.inode, physical.lockDevice, physical.lockInode].every(value => typeof value === "string" && /^[0-9]{1,32}$/.test(value)) || physical.lockDevice !== String(lockStat.dev) || physical.lockInode !== String(lockStat.ino) || !identity(lockStat, binding.stat)) throw new NativeProfileStateError("PRIVATE", "Native lifetime binding changed.");
            try { const present = await checked(guard, () => fs.lstat(basePath, { bigint: true })); privateEntry(present, true); if (String(present.dev) !== physical.device || String(present.ino) !== physical.inode) throw new NativeProfileStateError("STALE", "Native profile lifetime recipient changed."); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
            let owner: NativeProfileProcess | undefined, ownerStat: BigIntStats | undefined;
            try {
              ownerStat = await checked(guard, () => fs.lstat(`${basePath}.owner`, { bigint: true })); privateEntry(ownerStat, false);
              let record: Awaited<ReturnType<typeof readJson>> | undefined;
              try { record = await readJson(`${basePath}.owner`, guard); }
              catch (error) { if (!(error instanceof NativeProfileStateError && error.code === "INVALID")) throw error; }
              if (record) {
                if (!identity(ownerStat, record.stat)) throw new NativeProfileStateError("STALE", "Native process owner changed.");
                try { owner = processRecord(record.value); } catch (error) { if (!(error instanceof NativeProfileStateError && error.code === "PRIVATE")) throw error; }
              }
            } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
            if (owner && (owner.device !== physical.device || owner.inode !== physical.inode)) throw new NativeProfileStateError("PRIVATE", "Native process lifetime binding changed.");
            let acquired = await claimNativeProfileLock(lock.fd, guard);
            if (!acquired && !owner) throw new NativeProfileStateError("STALE", "Native profile has an unknown live lifetime owner.");
            await retire(directory, owner, guard); await verify();
            if (!acquired) acquired = await claimNativeProfileLock(lock.fd, guard);
            if (!acquired) throw new NativeProfileStateError("STALE", "Native profile lifetime remains held.");
            const namedLock = await checked(guard, () => fs.lstat(`${basePath}.lock`, { bigint: true })); privateEntry(namedLock, false);
            if (!identity(lockStat, namedLock)) throw new NativeProfileStateError("STALE", "Native purge lifetime lock changed.");
            const directories = entries.filter(name => name === base || name.startsWith(`${base}.backup-`));
            for (const name of directories) {
              const stat = await checked(guard, () => fs.lstat(`/proc/self/fd/${held.fd}/${name}`, { bigint: true })); privateEntry(stat, true);
              if (name === base && owner && (String(stat.dev) !== owner.device || String(stat.ino) !== owner.inode)) throw new NativeProfileStateError("STALE", "Native process profile identity changed.");
              await eraseProfile(held, name, stat, verify, guard, tools);
            }
            if (ownerStat) { const live = await checked(guard, () => fs.lstat(`${basePath}.owner`, { bigint: true })); privateEntry(live, false); if (!identity(ownerStat, live)) throw new NativeProfileStateError("STALE", "Native process owner record changed."); await checked(guard, () => fs.unlink(`${basePath}.owner`)); }
            await verify(); if (!identity(lockStat, await checked(guard, () => fs.lstat(`${basePath}.lock`, { bigint: true })))) throw new NativeProfileStateError("STALE", "Native purge lifetime lock changed.");
            await checked(guard, () => fs.unlink(`${basePath}.lock`));
          } finally { await lock?.close(); }
        }
        await verify(); if (!(await checked(guard, () => fs.readdir(`/proc/self/fd/${held.fd}`))).length) await checked(guard, () => fs.rmdir(`/proc/self/fd/${bot!.fd}/${recipient}`));
      } finally { await held.close(); }
    }
    await verifyBot(); if (!(await checked(guard, () => fs.readdir(`/proc/self/fd/${bot!.fd}`))).length) await checked(guard, () => fs.rmdir(`/proc/self/fd/${root.fd}/${basename(botDirectory)}`));
  } finally { await Promise.allSettled([bot?.close(), root.close()]); }
  guard();
}
