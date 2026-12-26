import { execFile } from "node:child_process";
import { constants, realpathSync } from "node:fs";
import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

export interface BrowserProfileIdentity { readonly profileId: string; readonly partitionId: string }
export interface BrowserRecipientScope { readonly botId: string; readonly profile?: BrowserProfileIdentity }
export type BrowserAuthRecipient = { readonly kind: "bot"; readonly id: string } | { readonly kind: "profile"; readonly id: string };

const run = promisify(execFile);
const id = /^[A-Za-z0-9_.-]{1,128}$/;
const botId = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const session = /^[A-Za-z0-9_.-]{1,96}$/;

export function browserAuthRecipient(scope: BrowserRecipientScope): BrowserAuthRecipient {
  if (!scope || !botId.test(scope.botId)) throw new Error("Invalid browser actor identity.");
  if (!scope.profile) return { kind: "bot", id: scope.botId };
  if (!id.test(scope.profile.profileId) || !session.test(scope.profile.partitionId)) throw new Error("Invalid shared browser profile identity.");
  return { kind: "profile", id: scope.profile.partitionId };
}

function profileDigest(partition: string): string {
  return createHash("sha256").update(JSON.stringify(["openbot-browser-profile-v1", partition])).digest("hex");
}

export function browserRecipientOwnerId(scope: BrowserRecipientScope): string {
  const recipient = browserAuthRecipient(scope);
  return recipient.kind === "bot" ? recipient.id : `openbot-browser-profile-${profileDigest(recipient.id)}`;
}

/** The legacy Vault bot key is confined to the recipient's own data root. */
export function browserRecipientVaultId(scope: BrowserRecipientScope): string {
  const recipient = browserAuthRecipient(scope);
  return recipient.kind === "bot" ? recipient.id : "profile";
}

export function browserRoutingKey(scope: BrowserRecipientScope & { readonly threadId: string }): string {
  if (typeof scope.threadId !== "string" || !scope.threadId || scope.threadId.length > 256) throw new Error("Invalid browser routing actor.");
  const recipient = browserAuthRecipient(scope);
  return JSON.stringify([scope.botId, recipient.kind, recipient.kind === "bot" ? scope.threadId : profileDigest(recipient.id)]);
}

export function browserRecipientDataDir(dataDir: string, scope: BrowserRecipientScope): string {
  if (typeof dataDir !== "string" || !dataDir || dataDir.includes("\0")) throw new Error("Invalid browser data root.");
  const recipient = browserAuthRecipient(scope);
  return recipient.kind === "bot" ? resolve(dataDir) : join(resolve(dataDir), "browser-profiles", profileDigest(recipient.id));
}

export async function prepareBrowserRecipientDataDir(dataDir: string, scope: BrowserRecipientScope, current: () => void): Promise<string> {
  const recipient = browserAuthRecipient(scope), actor = scope.botId, profileId = scope.profile?.profileId;
  const check = () => {
    current();
    const live = browserAuthRecipient(scope);
    if (scope.botId !== actor || scope.profile?.profileId !== profileId || live.kind !== recipient.kind || live.id !== recipient.id) throw new Error("The shared browser recipient authority changed.");
  };
  check();
  const directory = browserRecipientDataDir(dataDir, scope);
  if (recipient.kind === "bot") return directory;
  if (process.platform !== "linux") throw new Error("Native browser profiles require a Linux host.");
  const rootPath = resolve(dataDir), canonical = await fs.realpath(rootPath); check();
  if (canonical !== rootPath) throw new Error("The shared browser data root must be canonical.");
  const root = await fs.open(rootPath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  const entries: { parent: fs.FileHandle; handle: fs.FileHandle; name: string; dev: bigint; ino: bigint }[] = [];
  let failure: { error: unknown } | undefined;
  try {
    const before = await root.stat({ bigint: true }); check();
    if (before.uid !== BigInt(process.getuid!()) || before.mode & 0o022n) throw new Error("The shared browser data root is not privately controlled.");
    let parent = root;
    for (const name of ["browser-profiles", profileDigest(recipient.id)]) {
      check(); const path = `/proc/${process.pid}/fd/${parent.fd}/${name}`; let created = false;
      try { await fs.mkdir(path, { mode: 0o700 }); created = true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      check();
      const named = await fs.lstat(path, { bigint: true }); check();
      if (!named.isDirectory() || named.uid !== before.uid || named.mode & 0o077n) throw new Error("The shared browser recipient directory is not private.");
      const handle = await fs.open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      entries.push({ parent, handle, name, dev: named.dev, ino: named.ino });
      check();
      const held = await handle.stat({ bigint: true }); check();
      if (held.dev !== named.dev || held.ino !== named.ino) throw new Error("The shared browser recipient changed.");
      const pinned = `/proc/${process.pid}/fd/${handle.fd}/.`;
      if (created) { await run("/usr/bin/setfacl", ["-b", "-k", "-m", "u::rwx,g::---,o::---", pinned], { timeout: 2000, env: { PATH: "/usr/bin:/bin" } }); check(); }
      const { stdout } = await run("/usr/bin/getfacl", ["-cpn", pinned], { timeout: 2000, env: { PATH: "/usr/bin:/bin" } }); check();
      if (stdout.trim().split("\n").sort().join("\n") !== ["group::---", "other::---", "user::rwx"].join("\n")) throw new Error("The shared browser recipient has unrelated ACL access.");
      parent = handle;
    }
    for (const entry of entries) {
      const held = await entry.handle.stat({ bigint: true }); check();
      const named = await fs.lstat(`/proc/${process.pid}/fd/${entry.parent.fd}/${entry.name}`, { bigint: true }); check();
      if (!named.isDirectory() || named.uid !== before.uid || named.mode & 0o077n || held.dev !== entry.dev || held.ino !== entry.ino || named.dev !== entry.dev || named.ino !== entry.ino) throw new Error("The shared browser recipient changed.");
    }
    const rootNamed = await fs.lstat(rootPath, { bigint: true }); check();
    if (!rootNamed.isDirectory() || rootNamed.dev !== before.dev || rootNamed.ino !== before.ino || rootNamed.uid !== before.uid || rootNamed.mode & 0o022n) throw new Error("The shared browser data root changed.");
  } catch (error) { failure = { error }; }
  const closed = await Promise.allSettled([...entries.map(entry => Promise.resolve().then(() => entry.handle.close())), Promise.resolve().then(() => root.close())]);
  const cleanupErrors = closed.flatMap(result => result.status === "rejected" ? [result.reason] : []);
  if (cleanupErrors.length) throw new AggregateError([...(failure ? [failure.error] : []), ...cleanupErrors], "Shared browser recipient descriptor cleanup failed.");
  if (failure) throw failure.error;
  check();
  return directory;
}

export interface BrowserProfileDataLock { readonly dataDir: string; readonly profile: BrowserProfileIdentity }
export type BrowserProfileDataRemoval = { removed: true; workspaceRetained: false } | { removed: false; workspaceRetained: true };
export interface CapturedBrowserProfileData { remove(current: () => void): Promise<BrowserProfileDataRemoval>; close(): Promise<void> }
const profileTransactions = new Map<string, Promise<void>>();
const activeTransactions = new WeakMap<BrowserProfileDataLock, () => void>();

export async function withBrowserProfileDataLock<T>(dataDir: string, profile: BrowserProfileIdentity, current: () => void, run: (lock: BrowserProfileDataLock) => Promise<T>): Promise<T> {
  const authority = { ...profile }, scope = { botId: "profile", profile: authority };
  browserAuthRecipient(scope);
  const check = () => { current(); if (profile.profileId !== authority.profileId || profile.partitionId !== authority.partitionId) throw new Error("The shared browser recipient authority changed."); };
  check(); const canonical = realpathSync(resolve(dataDir)); check();
  if (canonical !== resolve(dataDir)) throw new Error("The shared browser data root must be canonical.");
  const key = JSON.stringify([canonical, authority.partitionId]), previous = profileTransactions.get(key);
  let release!: () => void;
  const pending = new Promise<void>(done => { release = done; });
  profileTransactions.set(key, pending);
  const lock = Object.freeze({ dataDir: canonical, profile: Object.freeze(authority) });
  try {
    await previous; check(); activeTransactions.set(lock, check);
    const result = await run(lock); check(); return result;
  } finally {
    activeTransactions.delete(lock); release();
    if (profileTransactions.get(key) === pending) profileTransactions.delete(key);
  }
}

interface PinnedProfileEntry { parent?: PinnedProfileEntry; name: string; handle: fs.FileHandle; dev: bigint; ino: bigint; mode: bigint; uid: bigint; mount: string; directory: boolean }
const descriptorPath = (entry: PinnedProfileEntry) => `/proc/${process.pid}/fd/${entry.handle.fd}`;
const entryPath = (entry: PinnedProfileEntry) => entry.parent ? `${descriptorPath(entry.parent)}/${entry.name}` : entry.name;

// The provider must quiesce guest processes and mounts before remove(). Node cannot
// unlink conditionally by inode; unconfined same-UID writers are outside this boundary.
export async function captureBrowserProfileData(lock: BrowserProfileDataLock, current: () => void): Promise<CapturedBrowserProfileData> {
  const transaction = activeTransactions.get(lock);
  if (!transaction || process.platform !== "linux") throw new Error("Shared browser cleanup requires an active Linux profile transaction.");
  let removalAuthority: (() => void) | undefined;
  const check = () => { current(); removalAuthority?.(); transaction(); if (!activeTransactions.has(lock)) throw new Error("The shared browser profile transaction ended."); };
  const handles: fs.FileHandle[] = [];
  const checked = async <T>(work: Promise<T>): Promise<T> => { const result = await work; check(); return result; };
  const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
  const quteMountName = createHash("sha256").update(browserRecipientOwnerId({ botId: "profile", profile: lock.profile })).digest("hex");
  const mount = async (handle: fs.FileHandle, guard = check) => {
    const info = await fs.readFile(`/proc/${process.pid}/fdinfo/${handle.fd}`, "utf8"); guard();
    const value = /^mnt_id:\s+(\d+)$/m.exec(info)?.[1];
    if (!value) throw new Error("The shared browser directory mount identity is unavailable.");
    return value;
  };
  const open = async (name: string, parent?: PinnedProfileEntry, privateRoot = false): Promise<PinnedProfileEntry> => {
    check(); const path = parent ? `${descriptorPath(parent)}/${name}` : name;
    const named = await checked(fs.lstat(path, { bigint: true }));
    const quiescedQuteMount = parent?.name === "qutebrowser-profiles" && parent.parent === recipient && name === quteMountName;
    if (quiescedQuteMount && !named.isDirectory()) throw new Error("The shared browser Qutebrowser mount is not a directory.");
    if ((!named.isDirectory() && !named.isFile()) || named.uid !== BigInt(process.getuid!()) || named.mode & (privateRoot ? 0o077n : quiescedQuteMount ? 0o007n : 0o022n) || quiescedQuteMount && parent.mode & 0o077n || named.isFile() && named.nlink !== 1n) throw new Error("The shared browser cleanup entry is not privately owned.");
    let handle: fs.FileHandle;
    try { handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | (named.isDirectory() ? constants.O_DIRECTORY : 0)); }
    catch (error) { if (missing(error)) throw new Error("The shared browser cleanup entry changed.", { cause: error }); throw error; }
    handles.push(handle); check();
    const held = await checked(handle.stat({ bigint: true })), mountId = await mount(handle);
    if (held.dev !== named.dev || held.ino !== named.ino || held.mode !== named.mode || held.uid !== named.uid || parent && (held.dev !== parent.dev || mountId !== parent.mount)) throw new Error("The shared browser cleanup entry or mount changed.");
    if (privateRoot || quiescedQuteMount) {
      const { stdout } = await checked(run("/usr/bin/getfacl", ["-cpn", `/proc/${process.pid}/fd/${handle.fd}/.`], { timeout: 2000, env: { PATH: "/usr/bin:/bin" } }));
      const expected = ["group::---", "other::---", "user::rwx"];
      if (quiescedQuteMount) expected.push("user:1000:rwx", "mask::rwx", "default:user::rwx", "default:user:1000:rwx", "default:group::---", "default:mask::rwx", "default:other::---");
      if (stdout.trim().split("\n").sort().join("\n") !== expected.sort().join("\n")) throw new Error("The shared browser recipient has unrelated ACL access.");
      if (quiescedQuteMount && (await checked(fs.readdir(`/proc/${process.pid}/fd/${handle.fd}`))).length) throw new Error("The shared browser Qutebrowser mount was not fully purged.");
    }
    return { parent, name, handle, dev: held.dev, ino: held.ino, mode: held.mode, uid: held.uid, mount: mountId, directory: held.isDirectory() };
  };
  const verify = async (entry: PinnedProfileEntry, guard = check): Promise<void> => {
    if (entry.parent) { await verify(entry.parent, guard); guard(); }
    guard(); const held = await entry.handle.stat({ bigint: true }); guard();
    const named = await fs.lstat(entryPath(entry), { bigint: true }); guard();
    const mountId = await mount(entry.handle, guard); guard();
    if (held.dev !== entry.dev || held.ino !== entry.ino || named.dev !== entry.dev || named.ino !== entry.ino || named.uid !== entry.uid || named.mode !== entry.mode || mountId !== entry.mount) throw new Error("The shared browser cleanup entry changed.");
  };
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    const results = await Promise.allSettled(handles.map(handle => handle.close()));
    const errors = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
    if (errors.length) throw new AggregateError(errors, "Shared browser cleanup descriptor release failed.");
  };
  let root: PinnedProfileEntry, parent: PinnedProfileEntry | undefined, recipient: PinnedProfileEntry | undefined;
  const digest = profileDigest(lock.profile.partitionId);
  try {
    root = await open(lock.dataDir);
    if (!root.directory) throw new Error("The shared browser data root is not a directory.");
    try { parent = await open("browser-profiles", root, true); }
    catch (error) { if (!missing(error)) throw error; }
    if (parent) {
      try { recipient = await open(digest, parent, true); }
      catch (error) { if (!missing(error)) throw error; }
    }
    if (parent && !parent.directory || recipient && !recipient.directory) throw new Error("The shared browser cleanup root is not a directory.");
    await verify(recipient ?? parent ?? root);
  } catch (error) {
    try { await close(); } catch (cleanup) { throw new AggregateError([error, cleanup], "Shared browser cleanup capture failed."); }
    throw error;
  }
  let removed = false;
  return {
    close,
    async remove(authority) {
      removalAuthority = authority;
      const guard = () => { check(); if (closed) throw new Error("The shared browser cleanup capture closed."); };
      guard(); if (removed) return { removed: true, workspaceRetained: false };
      if (!recipient) {
        await verify(parent ?? root); guard();
        if (!parent) {
          try { parent = await open("browser-profiles", root, true); }
          catch (error) { if (missing(error)) { guard(); removed = true; return { removed: true, workspaceRetained: false }; } throw error; }
        }
        try { await checked(fs.lstat(`${descriptorPath(parent)}/${digest}`)); }
        catch (error) { if (missing(error)) { guard(); removed = true; return { removed: true, workspaceRetained: false }; } throw error; }
        throw new Error("The absent shared browser recipient was replaced.");
      }
      const captured = recipient, entries: PinnedProfileEntry[] = [], workspaceRoots: PinnedProfileEntry[] = [];
      const workspaceDirNames = new Set(["vm-homes", "workspace"]);
      const inspect = async (directory: PinnedProfileEntry, depth: number): Promise<void> => {
        guard(); await verify(directory); guard();
        const names = await checked(fs.readdir(descriptorPath(directory))); guard();
        if (depth > 32 || entries.length + names.length > 1024) throw new Error("The shared browser cleanup tree exceeds its safety bound.");
        for (const name of names) {
          guard();
          if (depth === 0 && workspaceDirNames.has(name)) {
            const workspaceRoot = await open(name, directory); guard();
            if (!workspaceRoot.directory) throw new Error("The shared browser cleanup entry is not privately owned.");
            workspaceRoots.push(workspaceRoot);
            continue;
          }
          const entry = await open(name, directory); guard(); entries.push(entry);
          if (entry.directory) await inspect(entry, depth + 1);
        }
      };
      await inspect(captured, 0);
      const binding = entries.find(entry => entry.parent === captured && entry.name === ".physical-browser.json");
      let bindingBytes: Buffer | undefined;
      if (binding) {
        if (binding.directory || (await checked(binding.handle.stat())).size > 4096) throw new Error("The shared browser physical binding is invalid.");
        bindingBytes = await checked(binding.handle.readFile()); guard();
      }
      for (const entry of [...entries].reverse().filter(entry => entry !== binding)) {
        guard(); await verify(entry); guard();
        await checked(entry.directory ? fs.rmdir(entryPath(entry)) : fs.unlink(entryPath(entry))); guard();
      }
      const workspaceUnavailable = (error: unknown) => ["EACCES", "EPERM", "EROFS", "EMFILE", "ENFILE"].includes((error as NodeJS.ErrnoException).code ?? "");
      const streamDeleteWorkspace = async (directory: PinnedProfileEntry, depth = 0): Promise<boolean> => {
        guard(); await verify(directory); guard();
        if (depth >= 32) return false;
        const names = await checked(fs.readdir(descriptorPath(directory))); guard();
        let allRemoved = true;
        for (let offset = 0; offset < names.length; offset += 64) {
          const batch = names.slice(offset, offset + 64);
          for (const name of batch) {
            guard(); await verify(directory); guard();
            const childPath = `${descriptorPath(directory)}/${name}`;
            let named: Awaited<ReturnType<typeof fs.lstat>>;
            try { named = await checked(fs.lstat(childPath, { bigint: true })); }
            catch (error) { if (missing(error)) continue; throw error; }
            if (named.isDirectory()) {
              let childHandle: fs.FileHandle;
              try {
                childHandle = await fs.open(childPath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
              } catch (error) {
                guard();
                if (missing(error)) continue;
                if (workspaceUnavailable(error)) { allRemoved = false; continue; }
                throw error;
              }
              let childEmpty = false;
              try {
                guard();
                let held = await checked(childHandle.stat({ bigint: true }));
                const childMount = await mount(childHandle, guard);
                if (held.dev !== named.dev || held.ino !== named.ino || held.dev !== directory.dev || childMount !== directory.mount) throw new Error("The shared browser cleanup entry or mount changed.");
                if (held.uid === BigInt(process.getuid!()) && (held.mode & 0o700n) !== 0o700n) {
                  await checked(childHandle.chmod(Number(held.mode & 0o777n) | 0o700));
                  held = await checked(childHandle.stat({ bigint: true }));
                }
                const subEntry: PinnedProfileEntry = { parent: directory, name, handle: childHandle, dev: held.dev, ino: held.ino, mode: held.mode, uid: held.uid, mount: childMount, directory: true };
                childEmpty = await streamDeleteWorkspace(subEntry, depth + 1);
              } finally {
                await childHandle.close();
              }
              guard();
              if (childEmpty) {
                try { await checked(fs.rmdir(childPath)); }
                catch (error) { if (!missing(error)) { if (workspaceUnavailable(error)) allRemoved = false; else throw error; } }
              } else {
                allRemoved = false;
              }
            } else {
              try { await checked(fs.unlink(childPath)); }
              catch (error) { if (!missing(error)) { if (workspaceUnavailable(error)) allRemoved = false; else throw error; } }
            }
          }
        }
        return allRemoved;
      };
      let workspaceRetained = false;
      for (const workspaceRoot of workspaceRoots) {
        try {
          const empty = await streamDeleteWorkspace(workspaceRoot);
          guard(); await verify(workspaceRoot); guard();
          if (empty) {
            try { await checked(fs.rmdir(entryPath(workspaceRoot))); }
            catch (error) { if (!missing(error)) { if (workspaceUnavailable(error)) workspaceRetained = true; else throw error; } }
          } else {
            workspaceRetained = true;
          }
        } catch (error) {
          if (workspaceUnavailable(error)) workspaceRetained = true;
          else throw error;
        }
      }
      guard(); await verify(captured); guard();
      if (workspaceRetained) return { removed: false, workspaceRetained: true };
      let bindingRemoved = false;
      try {
        if (binding) { await verify(binding); guard(); await fs.unlink(entryPath(binding)); bindingRemoved = true; guard(); }
        await fs.rmdir(entryPath(captured));
        removed = true; guard();
        return { removed: true, workspaceRetained: false };
      } catch (error) {
        if (bindingRemoved && !removed && bindingBytes) {
          try {
            await verify(captured, () => {});
            const file = await fs.open(`${descriptorPath(captured)}/.physical-browser.json`, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
            try { await file.writeFile(bindingBytes); await file.sync(); } finally { await file.close(); }
          } catch (restoration) { throw new AggregateError([error, restoration], "Shared browser physical binding restoration failed."); }
        }
        throw error;
      }
    },
  };
}
