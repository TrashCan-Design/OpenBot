import { chmod, link, mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import * as os from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as procs from "../procs.ts";
import { antigravityExecutableTrusted, isWindowsAclPrivate, type WindowsAclInfo } from "./antigravity-account.ts";
import { antigravityProfileAuthenticated, inspectAntigravityRuntime, prepareAntigravityProfile } from "./antigravity-acp.ts";
import { resolveAntigravityRuntime, type AntigravityRuntime } from "./antigravity-runtime.ts";

const folders: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await Promise.all(folders.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

async function fixture() {
  const directory = await mkdtemp(join(await realpath(os.tmpdir()), "omb-agy-security-")); folders.push(directory);
  const executablePath = join(directory, "agy");
  await writeFile(executablePath, `#!${process.execPath}
const rl = require('node:readline').createInterface({input:process.stdin});
rl.on('line', line => { const request = JSON.parse(line); process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result:{protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.26'},agentCapabilities:{loadSession:true,sessionCapabilities:{resume:{}},auth:{logout:{}}},authMethods:[{id:'oauth-personal'}]}})+'\\n'); });
`, { mode: 0o700 });
  const runtime: AntigravityRuntime = { executablePath, harnessPath: executablePath, source: "override", version: null, kind: "cli" };
  return { directory, runtime, profile: () => prepareAntigravityProfile({ instanceId: "fixture", runtime, profileDirectory: join(directory, "profile"), baseEnv: {} }) };
}

describe.skipIf(process.platform === "win32")("isolated Antigravity credential and probe security", () => {
  it("canonicalizes a symlinked system temporary parent before creating the private verification leaf", async () => {
    const f = await fixture(), target = join(f.directory, "private-tmp"), alias = join(f.directory, "var-tmp");
    await mkdir(target, { mode: 0o700 }); await symlink(target, alias, "dir");
    vi.stubEnv("TMPDIR", alias);
    const spawn = vi.spyOn(procs, "spawnCli");
    await expect(inspectAntigravityRuntime(f.runtime)).resolves.toBe("1.5.26");
    const cwd = spawn.mock.calls[0][2].cwd;
    expect(String(cwd).startsWith(join(target, "openbot-antigravity-verify-"))).toBe(true);
    await expect(stat(String(cwd))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["symlink", "hardlink", "public-token", "public-home", "linked-parent"])("rejects %s credentials in the authentication readiness check", async kind => {
    const f = await fixture(), profile = await f.profile();
    await writeFile(profile.tokenPath, "synthetic", { mode: 0o600 });
    expect(await antigravityProfileAuthenticated(profile)).toBe(true);
    if (kind === "public-token") await chmod(profile.tokenPath, 0o644);
    if (kind === "public-home") await chmod(profile.directory, 0o755);
    if (kind === "hardlink") await link(profile.tokenPath, join(f.directory, "other-token"));
    if (kind === "symlink") {
      await rm(profile.tokenPath); const token = join(f.directory, "foreign-token");
      await writeFile(token, "synthetic", { mode: 0o600 }); await symlink(token, profile.tokenPath);
    }
    if (kind === "linked-parent") {
      await rm(join(profile.directory, ".gemini"), { recursive: true });
      const foreign = join(f.directory, "foreign"); await mkdir(join(foreign, "antigravity-cli"), { recursive: true, mode: 0o700 });
      await writeFile(join(foreign, "antigravity-cli", "antigravity-oauth-token"), "synthetic", { mode: 0o600 });
      await symlink(foreign, join(profile.directory, ".gemini"), "dir");
    }
    expect(await antigravityProfileAuthenticated(profile)).toBe(false);
  });

  it("recovers after sixteen uncertain probes only when their exact process trees can be retired", async () => {
    const fixtures = await Promise.all(Array.from({ length: 17 }, fixture));
    const originalSpawn = procs.spawnCli;
    let active = 0, maximum = 0;
    const spawn = vi.spyOn(procs, "spawnCli").mockImplementation((...args) => {
      const child = originalSpawn(...args); active++; maximum = Math.max(maximum, active);
      child.once("close", () => { active--; }); return child;
    });
    const kill = vi.spyOn(procs, "killCliTree").mockResolvedValue(false);
    let now = Date.now(); vi.spyOn(Date, "now").mockImplementation(() => now);
    for (const f of fixtures.slice(0, 16)) await expect(resolveAntigravityRuntime(f.runtime.executablePath, { PATH: "" }, f.directory)).rejects.toThrow(/Install official/);
    const last = fixtures[16], resolveLast = () => resolveAntigravityRuntime(last.runtime.executablePath, { PATH: "" }, last.directory);
    await expect(resolveLast()).rejects.toThrow(/Install official/); expect(spawn).toHaveBeenCalledTimes(16);
    now += 60_001;
    await expect(resolveLast()).rejects.toThrow(/Install official/); expect(spawn).toHaveBeenCalledTimes(16);
    kill.mockRestore(); now += 60_001;
    const results = await Promise.all(Array.from({ length: 8 }, resolveLast));
    for (const result of results) expect(result).toMatchObject({ kind: "cli", version: "1.5.26" });
    expect(spawn).toHaveBeenCalledTimes(17); expect(active).toBe(0); expect(maximum).toBeLessThanOrEqual(16);
  }, 30_000);

  it("does not quarantine failures before a verification child was created", async () => {
    const fixtures = await Promise.all(Array.from({ length: 17 }, fixture));
    const spawn = vi.spyOn(procs, "spawnCli");
    vi.stubEnv("TMPDIR", join(fixtures[0].directory, "missing-tmp-parent"));
    for (const f of fixtures.slice(0, 16)) await expect(resolveAntigravityRuntime(f.runtime.executablePath, { PATH: "" }, f.directory)).rejects.toThrow(/Install official/);
    expect(spawn).not.toHaveBeenCalled(); vi.unstubAllEnvs();
    const f = fixtures[16];
    await expect(resolveAntigravityRuntime(f.runtime.executablePath, { PATH: "" }, f.directory)).resolves.toMatchObject({ kind: "cli", version: "1.5.26" });
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});

describe("platform-injected Windows ACL policy (native Windows unqualified)", () => {
  const me = "S-1-5-21-1-2-3-1001";
  const privateAcl: WindowsAclInfo = { me, owner: me, rules: [{ sid: me, type: "Allow" }, { sid: "S-1-5-18", type: "Allow" }] };
  it("allows trusted system executable ownership while keeping credentials owned by the current user", () => {
    const system = { ...privateAcl, owner: "S-1-5-18" };
    expect(isWindowsAclPrivate(system, true)).toBe(true); expect(isWindowsAclPrivate(system)).toBe(false);
    expect(isWindowsAclPrivate({ ...system, rules: [...system.rules, { sid: "S-1-1-0", type: "Allow" }] }, true)).toBe(false);
    const readable = { ...system, rules: [{ sid: "S-1-5-32-545", type: "Allow", rights: 0x1200a9 }] };
    expect(isWindowsAclPrivate(readable, true)).toBe(true); expect(isWindowsAclPrivate(readable)).toBe(false);
    for (const right of [2, 4, 16, 64, 256, 65_536, 262_144, 524_288, 0x10000000, 0x40000000, 0x02000000]) {
      expect(isWindowsAclPrivate({ ...readable, rules: [{ ...readable.rules[0], rights: 0x1200a9 | right }] }, true)).toBe(false);
    }
  });
  it("checks profiles, tokens and executables without getuid and fails closed when native ACL inspection fails", async () => {
    const f = await fixture(), profile = await f.profile(), info = await stat(f.runtime.executablePath);
    await writeFile(profile.tokenPath, "synthetic", { mode: 0o600 });
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    vi.spyOn(process, "getuid", "get").mockReturnValue(undefined);
    const inspect = vi.fn(async () => privateAcl);
    expect(await antigravityExecutableTrusted(f.runtime.executablePath, info, inspect)).toBe(true);
    expect(await antigravityProfileAuthenticated(profile, inspect)).toBe(true);
    await expect(prepareAntigravityProfile({ instanceId: "fixture", runtime: f.runtime, profileDirectory: profile.directory, platform: "linux", inspectWindowsAcl: inspect })).resolves.toMatchObject({ directory: profile.directory });
    expect(inspect.mock.calls.length).toBeGreaterThanOrEqual(9);
    const denied = async () => ({ ...privateAcl, rules: [...privateAcl.rules, { sid: "S-1-5-32-545", type: "Allow" }] });
    const unavailable = async (): Promise<WindowsAclInfo> => { throw new Error("ACL unavailable"); };
    for (const inspectWindowsAcl of [denied, unavailable]) {
      expect(await antigravityExecutableTrusted(f.runtime.executablePath, info, inspectWindowsAcl)).toBe(false);
      expect(await antigravityProfileAuthenticated(profile, inspectWindowsAcl)).toBe(false);
      await expect(prepareAntigravityProfile({ instanceId: "fixture", runtime: f.runtime, profileDirectory: profile.directory, inspectWindowsAcl })).rejects.toThrow(/Private Antigravity/);
    }
    const tokenOnlyDenied = async (path: string) => path === profile.tokenPath ? denied() : privateAcl;
    expect(await antigravityProfileAuthenticated(profile, tokenOnlyDenied)).toBe(false);
    await expect(prepareAntigravityProfile({ instanceId: "fixture", runtime: f.runtime, profileDirectory: profile.directory, inspectWindowsAcl: tokenOnlyDenied })).rejects.toThrow(/Private Antigravity CLI credentials/);
  });
});
