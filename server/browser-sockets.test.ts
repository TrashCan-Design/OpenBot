import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { browserSocketDirectory, browserSocketEnv, browserSocketEnvironments, shortBrowserSocketDirectory } from "./browser-sockets.ts";
import { memberAudience } from "./audience.ts";
import { audienceBrowserSuffix } from "./browser/audience.ts";
import { browserSessionId } from "./browser-engine.ts";
import { browserProfilePartitionId, parseConfigPatch, parseStoredConfig } from "./config.ts";

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0).reverse()) rmSync(directory, { recursive: true, force: true }); });
const fixture = () => {
  const home = mkdtempSync(join(tmpdir(), "omb-browser-sockets-"));
  directories.push(home);
  const env = { HOME: home, USERPROFILE: home, AGENT_BROWSER_SESSION: `bot-${"a".repeat(36)}--member-${"b".repeat(16)}` };
  directories.push(shortBrowserSocketDirectory(env));
  return env;
};

describe.skipIf(process.platform === "win32")("private browser socket directories", () => {
  it("fits the longest public and imported profile with a member audience", () => {
    const profile = { id: "p".repeat(40), name: "Longest profile" };
    const current = parseConfigPatch({ browserProfiles: [profile] }).browserProfiles![0]!;
    const imported = parseStoredConfig({ browserProfiles: [{ ...profile, partitionId: "q".repeat(40) }] }).browserProfiles![0]!;
    const suffix = audienceBrowserSuffix(memberAudience("member"));
    for (const value of [current, imported]) {
      const session = browserSessionId("", browserProfilePartitionId(value) + suffix);
      expect(session).toHaveLength(65);
      const env = { ...fixture(), AGENT_BROWSER_SESSION: session };
      expect(Buffer.byteLength(join(browserSocketDirectory(browserSocketEnv(env)), `${session}.sock`))).toBe(101);
    }
    expect(() => parseConfigPatch({ browserProfiles: [{ ...profile, id: "p".repeat(41) }] })).toThrow();
    expect(() => parseStoredConfig({ browserProfiles: [{ ...profile, partitionId: "q".repeat(41) }] })).toThrow();
  });

  it("keeps a member's logical session and fits its socket under a deep home", () => {
    const env = fixture();
    expect(Buffer.byteLength(join(browserSocketDirectory(env), `${env.AGENT_BROWSER_SESSION}.sock`))).toBeGreaterThan(103);
    const managed = browserSocketEnv(env);
    expect(managed.AGENT_BROWSER_SESSION).toBe(env.AGENT_BROWSER_SESSION);
    expect(Buffer.byteLength(join(browserSocketDirectory(managed), `${env.AGENT_BROWSER_SESSION}.sock`))).toBeLessThanOrEqual(103);
    expect(lstatSync(managed.AGENT_BROWSER_SOCKET_DIR!).mode & 0o777).toBe(0o700);
    expect(lstatSync(join(managed.AGENT_BROWSER_SOCKET_DIR!, "identity")).mode & 0o777).toBe(0o600);
    expect(browserSocketEnv(env)).toEqual(managed);
    expect(browserSocketEnvironments(managed).map(browserSocketDirectory)).toEqual([browserSocketDirectory(managed), browserSocketDirectory(env)]);
  });

  it("separates homes and retains legacy discovery without changing a caller's socket root", () => {
    const first = fixture(), second = fixture();
    const managed = browserSocketEnv(first);
    expect(browserSocketEnv(second).AGENT_BROWSER_SOCKET_DIR).not.toBe(managed.AGENT_BROWSER_SOCKET_DIR);
    expect(browserSocketEnvironments(first).map(browserSocketDirectory)).toContain(browserSocketDirectory(managed));
    const explicit = { ...first, AGENT_BROWSER_SOCKET_DIR: "/private/caller-sockets", AGENT_BROWSER_NAMESPACE: "work" };
    expect(browserSocketEnv(explicit)).toBe(explicit);
    expect(browserSocketEnvironments(explicit)).toEqual([explicit]);
    expect(browserSocketDirectory(explicit)).toBe("/private/caller-sockets/namespaces/work/run");
  });

  it("rejects symlinks, loose permissions and a different complete identity", () => {
    const env = fixture(), directory = shortBrowserSocketDirectory(env);
    symlinkSync(env.HOME, directory);
    expect(() => browserSocketEnv(env)).toThrow("not private");
    rmSync(directory);
    mkdirSync(directory, { mode: 0o755 });
    chmodSync(directory, 0o755);
    expect(() => browserSocketEnv(env)).toThrow("not private");
    chmodSync(directory, 0o700);
    writeFileSync(join(directory, "identity"), "another home", { mode: 0o600 });
    expect(() => browserSocketEnv(env)).toThrow("another workspace");
    expect(readFileSync(join(directory, "identity"), "utf8")).toBe("another home");
  });

  it("refuses a symbolic identity file without reading its target", () => {
    const env = fixture(), directory = shortBrowserSocketDirectory(env);
    mkdirSync(directory, { mode: 0o700 });
    const target = join(env.HOME, "kept");
    writeFileSync(target, "kept", { mode: 0o600 });
    symlinkSync(target, join(directory, "identity"));
    expect(() => browserSocketEnv(env)).toThrow("another workspace");
    expect(readFileSync(target, "utf8")).toBe("kept");
  });
});
