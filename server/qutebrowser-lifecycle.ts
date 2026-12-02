import { execFile } from "node:child_process";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, relative } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
type Identity = { start: string; parent: number; args: string[] };

async function identity(pid: number): Promise<Identity | null> {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (fields[0] === "Z" || fields[0] === "X") return null;
    const args = (await readFile(`/proc/${pid}/cmdline`, "utf8")).split("\0").filter(Boolean);
    return { start: fields[19], parent: Number(fields[1]), args };
  } catch (error) {
    if (["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}

export interface QutebrowserStopOps {
  same(pid: number, start: string): Promise<boolean>;
  signal(pid: number, signal: "SIGTERM" | "SIGKILL"): void;
  checkpoint(): Promise<void>;
  pause(ms: number): Promise<void>;
  now(): number;
}

export async function stopVerifiedQutebrowser(tree: ReadonlyMap<number, string>, pid: number, timeoutMs: number, ops: QutebrowserStopOps): Promise<void> {
  const start = tree.get(pid);
  if (!start || !await ops.same(pid, start)) return;
  ops.signal(pid, "SIGTERM");
  const deadline = ops.now() + Math.max(0, Math.min(3_000, timeoutMs));
  while (ops.now() < deadline && await ops.same(pid, start)) await ops.pause(Math.min(50, deadline - ops.now()));
  try { await ops.checkpoint(); }
  finally { for (const [child, born] of [...tree].reverse()) if (await ops.same(child, born)) ops.signal(child, "SIGKILL"); }
}

export async function checkpointQutebrowserProfile(profile: string, checkpoint: (database: string) => Promise<unknown> =
  (database) => run("sqlite3", [database, "PRAGMA wal_checkpoint(TRUNCATE);"], { timeout: 1_000, windowsHide: true })): Promise<void> {
  for (const name of ["data/webengine/Cookies", "data/webengine/Default/Cookies", "data/Cache/Cookies"]) {
    const database = join(profile, name);
    let details;
    try { details = await lstat(database); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (!details.isFile() || details.isSymbolicLink() || relative(profile, await realpath(database)).startsWith("..")) throw new Error("Invalid Qutebrowser cookie database.");
    await checkpoint(database);
  }
}

/** Linux host PIDs only; a guest PID must be stopped inside its verified container. */
export async function stopQutebrowser(pid: number, profileDir: string, timeoutMs = 3_000): Promise<void> {
  if (process.platform !== "linux") throw new Error("Qutebrowser shutdown requires a verified Linux process identity.");
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid || !isAbsolute(profileDir)) throw new Error("Invalid Qutebrowser process or profile.");
  const processIdentity = await identity(pid);
  if (!processIdentity) return;
  const profile = await realpath(profileDir);
  const args = processIdentity.args;
  const basedirIndex = args.indexOf("--basedir");
  const basedir = args.find((arg) => arg.startsWith("--basedir="))?.slice(10) ?? (basedirIndex >= 0 ? args[basedirIndex + 1] : undefined);
  if (!args.some((arg) => /^(?:qutebrowser|qutebrowser\.py)$/.test(basename(arg))) || !basedir || await realpath(basedir) !== profile) {
    throw new Error("The process does not own this Qutebrowser profile.");
  }
  const table = new Map<number, Identity>();
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const entry = await identity(Number(name));
    if (entry) table.set(Number(name), entry);
  }
  const tree = new Map([[pid, processIdentity.start]]);
  for (let added = true; added;) {
    added = false;
    for (const [child, entry] of table) if (tree.has(entry.parent) && !tree.has(child)) { tree.set(child, entry.start); added = true; }
  }
  await stopVerifiedQutebrowser(tree, pid, timeoutMs, {
    same: async (child, start) => {
      const current = await identity(child);
      return current?.start === start && JSON.stringify(current.args) === JSON.stringify((child === pid ? processIdentity : table.get(child))?.args);
    },
    signal: (child, signal) => { try { process.kill(child, signal); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; } },
    checkpoint: () => checkpointQutebrowserProfile(profile),
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now: Date.now,
  });
}
