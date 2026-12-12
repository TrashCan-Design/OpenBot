import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function browserSocketDirectory(env: NodeJS.ProcessEnv): string {
  const home = (process.platform === "win32" ? env.USERPROFILE : env.HOME) || homedir();
  const base = env.AGENT_BROWSER_SOCKET_DIR || (env.XDG_RUNTIME_DIR ? join(env.XDG_RUNTIME_DIR, "agent-browser") : join(home, ".agent-browser"));
  const namespace = env.AGENT_BROWSER_NAMESPACE;
  return namespace ? join(base, "namespaces", namespace, "run") : base;
}

function socketIdentity(env: NodeJS.ProcessEnv): string {
  const home = env.HOME || homedir();
  let canonicalHome = resolve(home);
  try { canonicalHome = realpathSync(home); } catch {}
  return JSON.stringify([process.getuid?.(), canonicalHome, env.XDG_RUNTIME_DIR || ""]);
}

export function shortBrowserSocketDirectory(env: NodeJS.ProcessEnv): string {
  return `/tmp/ob-${createHash("sha256").update(socketIdentity(env)).digest().subarray(0, 16).toString("base64url")}`;
}

export function browserSocketEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (process.platform === "win32") return env;
  const directory = shortBrowserSocketDirectory(env);
  if (env.AGENT_BROWSER_SOCKET_DIR && env.AGENT_BROWSER_SOCKET_DIR !== directory) return env;
  const socket = join(browserSocketDirectory(env), `${env.AGENT_BROWSER_SESSION || "default"}.sock`);
  // agent-browser 0.37.0 rejects Unix socket paths longer than 103 bytes.
  if (!env.AGENT_BROWSER_SOCKET_DIR && Buffer.byteLength(socket) <= 103) return env;
  try { mkdirSync(directory, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const entry = lstatSync(directory);
  if (!entry.isDirectory() || entry.uid !== process.getuid?.() || (entry.mode & 0o077) !== 0) {
    throw new Error("The browser socket directory is not private to this account.");
  }
  const identityFile = join(directory, "identity");
  const identity = socketIdentity(env);
  try { writeFileSync(identityFile, identity, { flag: "wx", mode: 0o600 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const saved = lstatSync(identityFile);
  if (!saved.isFile() || saved.nlink !== 1 || saved.uid !== process.getuid?.() || (saved.mode & 0o077) !== 0 || readFileSync(identityFile, "utf8") !== identity) {
    throw new Error("The browser socket directory belongs to another workspace.");
  }
  return { ...env, AGENT_BROWSER_SOCKET_DIR: directory };
}

export function browserSocketEnvironments(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv[] {
  if (process.platform === "win32") return [env];
  const directory = shortBrowserSocketDirectory(env);
  if (env.AGENT_BROWSER_SOCKET_DIR && env.AGENT_BROWSER_SOCKET_DIR !== directory) return [env];
  const legacy = { ...env };
  delete legacy.AGENT_BROWSER_SOCKET_DIR;
  const managed = { ...env, AGENT_BROWSER_SOCKET_DIR: directory };
  if (existsSync(directory)) browserSocketEnv(managed);
  const candidates = [env, legacy, ...(existsSync(directory) ? [managed] : [])];
  return candidates.filter((candidate, index) => candidates.findIndex((other) => browserSocketDirectory(other) === browserSocketDirectory(candidate)) === index);
}
