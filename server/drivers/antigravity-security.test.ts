import { chmod, link, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import * as fs from "node:fs/promises";
import { execFile } from "node:child_process";
import * as childProcess from "node:child_process";
import * as os from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as procs from "../procs.ts";
import { antigravityMetadata, antigravityExecutableTrusted, antigravityPrivateRead, antigravityPrivateStat, isWindowsAclPrivate, withAntigravityProfileAcl, type WindowsAclInfo } from "./antigravity-account.ts";
import { antigravityProfileAuthenticated, inspectAntigravityRuntime, prepareAntigravityProfile } from "./antigravity-acp.ts";
import { resolveAntigravityRuntime, type AntigravityRuntime } from "./antigravity-runtime.ts";

vi.mock("node:child_process", async importOriginal => ({ ...await importOriginal<typeof import("node:child_process")>() }));
vi.mock("node:fs/promises", async importOriginal => ({ ...await importOriginal<typeof import("node:fs/promises")>() }));

const folders: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); await Promise.all(folders.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

async function fixture() {
  const directory = await mkdtemp(join(await realpath(os.tmpdir()), "omb-agy-security-")); folders.push(directory);
  const executablePath = join(directory, "agy");
  await writeFile(executablePath, `#!${process.execPath}
const rl = require('node:readline').createInterface({input:process.stdin});
rl.on('line', line => { const request = JSON.parse(line); process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result:{protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.26'},agentCapabilities:{loadSession:true,sessionCapabilities:{resume:{}},auth:{logout:{}}},authMethods:[{id:'oauth-personal'}]}})+'\\n'); });
`, { mode: 0o700 });
  const runtime: AntigravityRuntime = { executablePath, harnessPath: executablePath, source: "override", version: null, kind: "cli" };
  return { directory, runtime, profile: (inspectWindowsAcl?: (path: string) => Promise<WindowsAclInfo>) => prepareAntigravityProfile({ instanceId: "fixture", runtime, profileDirectory: join(directory, "profile"), baseEnv: {}, inspectWindowsAcl }) };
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

  it.each(["profile", "parent"])("rejects a linked %s before private profile creation", async kind => {
    const f = await fixture(), foreign = join(f.directory, "foreign"), alias = join(f.directory, "alias");
    await mkdir(foreign, { mode: 0o755 }); await symlink(foreign, alias, "dir");
    const before = await stat(foreign), profileDirectory = kind === "profile" ? alias : join(alias, "missing-profile");
    await expect(prepareAntigravityProfile({ instanceId: "fixture", runtime: f.runtime, profileDirectory })).rejects.toThrow(/canonical private/);
    expect((await stat(foreign)).mode).toBe(before.mode);
    await expect(stat(join(foreign, "missing-profile"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([false, true])("rejects an ancestor replaced during canonicalization before foreign profile mutation (missing: %s)", async missing => {
    const f = await fixture(), parent = join(f.directory, "parent"), retired = join(f.directory, "retired"), foreign = join(f.directory, "foreign");
    await mkdir(parent, { mode: 0o700 }); await mkdir(foreign, { mode: 0o755 });
    if (!missing) await mkdir(join(parent, "profile"), { mode: 0o700 });
    const originalRealpath = fs.realpath; let foreignProfileMode: number | undefined;
    vi.spyOn(fs, "realpath").mockImplementation((async path => {
      if (String(path) === (missing ? parent : join(parent, "profile"))) {
        await rename(parent, retired); await symlink(foreign, parent, "dir");
        if (!missing) { await mkdir(join(foreign, "profile"), { mode: 0o755 }); foreignProfileMode = (await stat(join(foreign, "profile"))).mode; }
      }
      return originalRealpath(path);
    }) as typeof fs.realpath);
    const before = await stat(foreign);
    await expect(prepareAntigravityProfile({ instanceId: "fixture", runtime: f.runtime, profileDirectory: join(parent, "profile") })).rejects.toThrow(/canonical private/);
    expect((await stat(foreign)).mode).toBe(before.mode);
    if (missing) await expect(stat(join(foreign, "profile"))).rejects.toMatchObject({ code: "ENOENT" });
    else expect((await stat(join(foreign, "profile"))).mode).toBe(foreignProfileMode);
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
  it("canonicalizes a non-link profile alias before enforcing exact private paths", async () => {
    const f = await fixture(), original = await f.profile(async () => privateAcl), alias = join(f.directory, "PROFIL~1");
    await writeFile(original.tokenPath, "synthetic", { mode: 0o600 });
    const originalLstat = fs.lstat, originalRealpath = fs.realpath;
    vi.spyOn(fs, "lstat").mockImplementation(((path, options) => originalLstat(String(path) === alias ? original.directory : path, options)) as typeof fs.lstat);
    vi.spyOn(fs, "realpath").mockImplementation(((path) => originalRealpath(String(path) === alias ? original.directory : path)) as typeof fs.realpath);
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const profile = await prepareAntigravityProfile({ instanceId: "fixture", runtime: f.runtime, profileDirectory: alias, platform: "linux", baseEnv: {}, inspectWindowsAcl: async () => privateAcl });
    expect(profile.directory).toBe(original.directory);
    expect(profile.tokenPath).toBe(original.tokenPath);
    expect(profile.environment).toMatchObject({ HOME: original.directory, USERPROFILE: original.directory, GEMINI_HOME: original.directory });
    expect(await antigravityProfileAuthenticated(profile, async () => privateAcl)).toBe(true);
    await expect(antigravityPrivateStat(alias, true, true, async () => privateAcl)).rejects.toThrow(/Canonical/);
    expect(await readFile(original.tokenPath, "utf8")).toBe("synthetic");
  });

  function aclWorker(profile: { tokenPath: string }, change = "", timeoutMs?: number) {
    const originalExecFile = childProcess.execFile, children: childProcess.ChildProcess[] = [], inputs: { mock: { calls: unknown[][] } }[] = [];
    const source = `const fs = require('node:fs'), paths = JSON.parse(process.env.OPENBOT_ACL_PATHS);
const rl = require('node:readline').createInterface({input:process.stdin}); let tokenChecks = 0;
rl.on('line', line => {
  const [id, index] = line.split(':').map(Number), path = paths[index], token = path === ${JSON.stringify(profile.tokenPath)};
  if (token) tokenChecks++;
  let acl = ${JSON.stringify(privateAcl)};
  ${change}
  process.stdout.write(JSON.stringify({id,info:acl})+'\\n');
});`;
    const spawn = vi.spyOn(childProcess, "execFile").mockImplementation(((file: string, args: readonly string[], options: childProcess.ExecFileOptions, callback: (error: childProcess.ExecFileException | null, stdout: string | Buffer, stderr: string | Buffer) => void) => {
      expect(String(file)).toMatch(/WindowsPowerShell/);
      expect(args.at(-1)).toContain("[System.IO.File]::GetAccessControl($p)");
      expect(args.at(-1)).toContain("[System.IO.Directory]::GetAccessControl($p)");
      expect(args.at(-1)).toContain("[System.IO.FileAttributes]::ReparsePoint");
      expect(options).toMatchObject({ timeout: 20_000, maxBuffer: 256 * 1024 });
      const once = `process.stdin.on("end", () => { ${change} console.log(JSON.stringify(${JSON.stringify(privateAcl)})); }).resume();`;
      const child = originalExecFile(process.execPath, ["-e", options.env?.OPENBOT_ACL_PATH ? once : source], { ...options, ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }) }, callback);
      inputs.push(vi.spyOn(child.stdin!, "write"));
      children.push(child); return child;
    }) as typeof childProcess.execFile);
    return { spawn, children, requests: () => inputs.flatMap(input => input.mock.calls.map(call => Number(String(call[0]).trim().split(':')[1]))) };
  }

  it("runs both ACL inspectors with system paths and redirected text pipes in a sealed server", async () => {
    const f = await fixture(), profile = await f.profile(async () => privateAcl), worker = aclWorker(profile);
    if (process.platform !== "win32") vi.stubEnv("Path", "sealed");
    vi.stubEnv("PATH", "sealed");
    vi.stubEnv("WINDIR", undefined);
    for (const key of ["PSMODULEPATH", "COMSPEC", "SYSTEMDRIVE"]) vi.stubEnv(key, "sealed");
    vi.stubEnv("TEMP", undefined);
    vi.stubEnv("TMP", undefined);
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    await antigravityPrivateStat(profile.directory, true);
    await withAntigravityProfileAcl([profile.directory], inspect => inspect(profile.directory));
    expect(worker.spawn).toHaveBeenCalledTimes(2);
    for (const [file, args, options] of worker.spawn.mock.calls) {
      const { env } = options as childProcess.ExecFileOptions;
      const system = join(env!.SystemRoot!, "System32"), shell = join(system, "WindowsPowerShell", "v1.0");
      expect(file).toBe(join(shell, "powershell.exe"));
      expect(env!.WINDIR).toBe(env!.SystemRoot);
      expect(env!.PATH).toBe(`${system};${shell}`);
      expect(env!.PSModulePath).toBe(join(shell, "Modules"));
      expect(env!.SystemDrive).toBe(env!.SystemRoot!.slice(0, 2));
      expect(env!.ComSpec).toBe(join(system, "cmd.exe"));
      expect([env!.TEMP, env!.TMP]).toEqual([os.tmpdir(), os.tmpdir()]);
      expect(Object.keys(env!).filter(key => /^(path|psmodulepath|systemdrive|comspec)$/i.test(key)).sort()).toEqual(["ComSpec", "PATH", "PSModulePath", "SystemDrive"]);
      expect(args).toEqual(expect.arrayContaining(["-InputFormat", "Text"]));
      expect(args!.at(-1)).not.toContain("OutputEncoding");
    }
    expect(process.env.PATH).toBe("sealed");
  });

  it.each(["single", "worker"])("reports a %s ACL process failure once with bounded, redacted stderr", async kind => {
    const f = await fixture(), profile = await f.profile(async () => privateAcl);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    aclWorker(profile, `process.stderr.write("module failure Bearer synthetic-private-token " + "x".repeat(${kind === "single" ? 0 : 2048}) + "\\r\\nsecond line", () => process.exit(23)); return;`);
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    if (kind === "single") await expect(antigravityPrivateStat(profile.directory, true)).rejects.toThrow(/Private/);
    else expect(await antigravityProfileAuthenticated(profile)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    const message = warn.mock.calls[0].join(" ");
    expect(message).toContain("exit 23");
    expect(message).toContain("module failure");
    expect(message).not.toMatch(/synthetic-private-token|second line|[\r\n]/);
    expect(Buffer.byteLength(message)).toBeLessThanOrEqual(1024);
  });

  it.each(["request", "EOF"])("retires an ACL worker stalled on %s before the process deadline", async stage => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const tokenPath = "synthetic-token", worker = aclWorker({ tokenPath }, stage === "request" ? "return;" : "rl.on('close', () => setInterval(() => {}, 1000));");
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const operation = withAntigravityProfileAcl([tokenPath], async inspect => {
        const response = inspect(tokenPath);
        if (stage === "EOF") await response;
        setImmediate(() => vi.advanceTimersByTime(10_000));
        return response;
      });
      await expect(operation).rejects.toThrow(/ACL inspection timed out/);
      expect(worker.children[0].killed).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it.each([false, true])("kills an ACL worker that ignores EOF after an operation fails (pending request: %s)", async pendingRequest => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const tokenPath = "synthetic-token", failure = new Error("Synthetic operation failure");
    const worker = aclWorker({ tokenPath }, "rl.on('close', () => setInterval(() => {}, 1000)); if (tokenChecks > 1) return;");
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    let rejected: Promise<unknown> | undefined;
    const operation = withAntigravityProfileAcl([tokenPath], async inspect => {
      await inspect(tokenPath);
      if (pendingRequest) rejected = inspect(tokenPath).then(() => { throw new Error("Unexpected ACL response"); }, error => error);
      throw failure;
    });
    await expect(operation).rejects.toBe(failure);
    if (pendingRequest) expect(await rejected).toBeInstanceOf(Error);
    expect(worker.children[0].signalCode).toBe("SIGTERM");
    expect(warn).not.toHaveBeenCalled();
  }, 10_000);

  it.each(["cli", "acp"])("checks %s readiness with one bounded ACL process and fresh token ACLs before and after reading", async kind => {
    const f = await fixture(), profile = await f.profile(async () => privateAcl);
    if (kind === "acp") profile.tokenPath = join(profile.directory, "antigravity-acp", "acp_token.json");
    await writeFile(profile.tokenPath, "synthetic", { mode: 0o600 });
    const worker = aclWorker(profile);
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    expect(await antigravityProfileAuthenticated(profile)).toBe(true);
    expect(worker.spawn).toHaveBeenCalledTimes(1);
    expect(worker.requests()).toEqual(kind === "cli" ? [0, 1, 2, 3, 3] : [0, 1, 2, 2]);
    expect(worker.children[0].exitCode).toBe(0);
    expect(await readFile(profile.tokenPath, "utf8")).toBe("synthetic");
  });

  it.each([false, true])("prepares a profile with one ACL process when a token exists: %s", async exists => {
    const f = await fixture(), profile = await f.profile(async () => privateAcl);
    if (exists) await writeFile(profile.tokenPath, "synthetic", { mode: 0o600 });
    const worker = aclWorker(profile);
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    await expect(f.profile()).resolves.toMatchObject({ directory: profile.directory });
    expect(worker.spawn).toHaveBeenCalledTimes(1);
    expect(worker.requests()).toEqual(exists ? [0, 1, 2, 3] : [0, 1, 2]);
    expect(worker.children[0].exitCode).toBe(0);
  });

  it("skips metadata ACL workers without a CLI token and still verifies ACP sign-in", async () => {
    const f = await fixture(), profile = await f.profile(async () => privateAcl), tokenPath = join(profile.directory, "antigravity-acp", "acp_token.json");
    await writeFile(tokenPath, "{}", { mode: 0o600 });
    const worker = aclWorker(profile);
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    expect(await antigravityMetadata(profile.tokenPath)).toBeUndefined();
    expect(await antigravityMetadata(tokenPath)).toBeUndefined();
    expect(worker.spawn).not.toHaveBeenCalled();
    expect(await antigravityProfileAuthenticated({ ...profile, tokenPath })).toBe(true);
    expect(worker.requests()).toEqual([0, 1, 2, 2]);
  });

  it("batches fresh CLI and ACP credential checks before refusing unmatched metadata sign-ins", async () => {
    const f = await fixture(), profile = await f.profile(async () => privateAcl), tokenPath = join(profile.directory, "antigravity-acp", "acp_token.json");
    await writeFile(profile.tokenPath, JSON.stringify({ auth_method: "consumer", token: { refresh_token: "synthetic-cli" } }), { mode: 0o600 });
    await writeFile(tokenPath, JSON.stringify({ refresh_token: "synthetic-other" }), { mode: 0o600 });
    const worker = aclWorker(profile);
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    expect(await antigravityMetadata(tokenPath)).toBeUndefined();
    expect(worker.spawn).toHaveBeenCalledTimes(1);
    expect(worker.requests()).toEqual([0, 1, 2, 3, 4, 4, 5, 5]);
    expect(worker.children[0].exitCode !== null || worker.children[0].signalCode !== null).toBe(true);
  });

  it.each([
    ["owner", "if (token && tokenChecks === 2) acl.owner = 'S-1-5-18';"],
    ["DACL", "if (token && tokenChecks === 2) acl.rules.push({sid:'S-1-1-0',type:'Allow'});"],
    ["identity", "if (token && tokenChecks === 1) { fs.renameSync(path,path+'.retired'); fs.writeFileSync(path,'synthetic'); }"],
    ["hardlink", "if (token && tokenChecks === 1) fs.linkSync(path,path+'.other');"],
    ["exit after valid responses", "process.exitCode = 1;"],
    ["native failure", "if (token && tokenChecks === 2) process.exit(1);"],
    ["output overflow", "if (token) { process.stdout.write('x'.repeat(256*1024+1)); return; }"],
    ["timeout", "if (token) return;"],
    ["malformed output", "if (token) { process.stdout.write('invalid\\n'); return; }"],
    ["stale response", "if (token && tokenChecks === 2) { process.stdout.write(JSON.stringify({id:id-1,info:acl})+'\\n'); return; }"],
    ["trailing output", "if (token && tokenChecks === 2) rl.on('close',()=>process.stdout.write('invalid'));"],
    ["unsolicited output", "if (token && tokenChecks === 2) rl.on('close',()=>process.stdout.write(JSON.stringify({id,info:acl})+'\\n'));"],
    ["extra output", "if (token) { process.stdout.write(JSON.stringify({id,info:acl})+'\\n'+JSON.stringify({id,info:acl})+'\\n'); return; }"],
  ])("rejects a changed %s during the scoped readiness check and retires its ACL process", async (_kind, change) => {
    const f = await fixture(), profile = await f.profile(async () => privateAcl);
    await writeFile(profile.tokenPath, "synthetic", { mode: 0o600 });
    const worker = aclWorker(profile, change, _kind === "timeout" ? 250 : undefined);
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    expect(await antigravityProfileAuthenticated(profile)).toBe(false);
    expect(worker.spawn).toHaveBeenCalledTimes(1);
    expect(worker.children[0].exitCode !== null || worker.children[0].signalCode !== null).toBe(true);
  });

  it("rejects credential content changed after the held read and retires its ACL process", async () => {
    const f = await fixture(), profile = await f.profile(async () => privateAcl);
    await writeFile(profile.tokenPath, "synthetic", { mode: 0o600 });
    const originalLstat = fs.lstat; let tokenStats = 0;
    vi.spyOn(fs, "lstat").mockImplementation((async (path, options) => {
      if (String(path) === profile.tokenPath && ++tokenStats === 2) await writeFile(profile.tokenPath, "different-content");
      return originalLstat(path, options);
    }) as typeof fs.lstat);
    const worker = aclWorker(profile);
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    expect(await antigravityProfileAuthenticated(profile)).toBe(false);
    expect(worker.spawn).toHaveBeenCalledTimes(1);
    expect(worker.children[0].exitCode !== null || worker.children[0].signalCode !== null).toBe(true);
  });

  it("fails closed when the ACL process cannot be spawned", async () => {
    const f = await fixture(), profile = await f.profile(async () => privateAcl);
    await writeFile(profile.tokenPath, "synthetic", { mode: 0o600 });
    vi.spyOn(childProcess, "execFile").mockImplementation(() => { throw new Error("Spawn unavailable"); });
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    expect(await antigravityProfileAuthenticated(profile)).toBe(false);
  });

  it("does not retain ACL decisions between readiness checks", async () => {
    const f = await fixture(), profile = await f.profile(async () => privateAcl);
    await writeFile(profile.tokenPath, "synthetic", { mode: 0o600 });
    const worker = aclWorker(profile);
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    expect(await antigravityProfileAuthenticated(profile)).toBe(true);
    await rm(profile.tokenPath);
    expect(await antigravityProfileAuthenticated(profile)).toBe(false);
    expect(worker.spawn).toHaveBeenCalledTimes(2);
    expect(worker.children[0].exitCode).toBe(0);
    expect(worker.children[1].exitCode !== null || worker.children[1].signalCode !== null).toBe(true);
  });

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
    const f = await fixture(), profile = await f.profile(async () => privateAcl), info = await stat(f.runtime.executablePath);
    await writeFile(profile.tokenPath, "synthetic", { mode: 0o600 });
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    vi.stubGlobal("process", { ...process, getuid: undefined });
    expect(process.getuid).toBeUndefined();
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

interface NativeAclSnapshot extends WindowsAclInfo { sddl: string }

function sddlForRestoreComparison(sddl: string): string {
  // Windows records automatic DACL inheritance as AI separately from ACEs and protection: https://learn.microsoft.com/windows/win32/secauthz/security-descriptor-string-format
  return sddl.replace(/^([^()]*)D:AI\(/, "$1D:(");
}

describe("native Windows ACL restore comparison", () => {
  const sddl = "O:SYG:BAD:(D;OICI;FW;;;WD)(OA;ID;FR;11111111-1111-1111-1111-111111111111;;SY)(A;;FA;;;BA)";
  it("accepts only the added auto-inherited marker on an otherwise identical unprotected DACL", () => {
    expect(sddlForRestoreComparison(sddl.replace("D:(", "D:AI("))).toBe(sddlForRestoreComparison(sddl));
  });
  it.each([
    ["owner", sddl.replace("O:SY", "O:BA")], ["group", sddl.replace("G:BA", "G:SY")],
    ["ACE type", sddl.replace("(D;", "(A;")], ["ACE flags", sddl.replace(";OICI;", ";CI;")],
    ["rights", sddl.replace(";FW;", ";FR;")], ["trustee", sddl.replace(";;;WD)", ";;;AU)")],
    ["object GUID", sddl.replace("11111111-", "22222222-")],
    ["ACE order", sddl.replace("(A;;FA;;;BA)", "").replace("D:(", "D:(A;;FA;;;BA)(")],
    ["protected DACL", sddl.replace("D:(", "D:P(")], ["inheritance request", sddl.replace("D:(", "D:AR(")],
    ["protected auto-inherited DACL", sddl.replace("D:(", "D:PAI(")],
  ])("retains a difference in %s", (_difference, changed) => {
    expect(sddlForRestoreComparison(changed)).not.toBe(sddlForRestoreComparison(sddl));
  });
  it("preserves SACL markers and D:AI text inside conditional ACEs", () => {
    const conditional = 'O:SYG:BAD:(XA;;FR;;;WD;(@User.note == "D:AI("))S:AI(AU;SA;FR;;;WD)';
    expect(sddlForRestoreComparison(conditional)).toBe(conditional);
  });
});

async function nativeWindowsAcl(path: string, action: "read" | "private" | "grant" | "restore", rights = "", sddl = ""): Promise<NativeAclSnapshot> {
  const powershell = join(process.env.SystemRoot || process.env.WINDIR || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$path = $env:OPENBOT_TEST_ACL_PATH",
    "$directory = [System.IO.Directory]::Exists($path)",
    "$acl = if ($directory) { [System.IO.Directory]::GetAccessControl($path) } else { [System.IO.File]::GetAccessControl($path) }",
    "$sections = [System.Security.AccessControl.AccessControlSections]'Access,Owner,Group'",
    "$sddl = $acl.GetSecurityDescriptorSddlForm($sections)",
    "$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User",
    "if ($env:OPENBOT_TEST_ACL_ACTION -eq 'private') { " +
      "$acl.SetAccessRuleProtection($true, $false); " +
      "@($acl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier])) | ForEach-Object { $acl.RemoveAccessRuleSpecific($_) }; " +
      "$acl.SetOwner($me); " +
      "$inherit = if ($directory) { [System.Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit' } else { [System.Security.AccessControl.InheritanceFlags]::None }; " +
      "$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($me, [System.Security.AccessControl.FileSystemRights]::FullControl, $inherit, [System.Security.AccessControl.PropagationFlags]::None, [System.Security.AccessControl.AccessControlType]::Allow)) " +
      "} elseif ($env:OPENBOT_TEST_ACL_ACTION -eq 'grant') { " +
      "$users = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-32-545'); " +
      "$rights = [System.Security.AccessControl.FileSystemRights]$env:OPENBOT_TEST_ACL_RIGHTS; " +
      "$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($users, $rights, [System.Security.AccessControl.AccessControlType]::Allow)) " +
      "} elseif ($env:OPENBOT_TEST_ACL_ACTION -eq 'restore') { $acl.SetSecurityDescriptorSddlForm($env:OPENBOT_TEST_ACL_SDDL, $sections) " +
      "} elseif ($env:OPENBOT_TEST_ACL_ACTION -ne 'read') { throw 'Unsupported fixture ACL action' }",
    "if ($env:OPENBOT_TEST_ACL_ACTION -ne 'read') { if ($directory) { [System.IO.Directory]::SetAccessControl($path, $acl) } else { [System.IO.File]::SetAccessControl($path, $acl) } }",
    "$current = if ($directory) { [System.IO.Directory]::GetAccessControl($path) } else { [System.IO.File]::GetAccessControl($path) }",
    "$rules = @($current.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object { @{ sid = $_.IdentityReference.Value; type = $_.AccessControlType.ToString(); rights = [int64]$_.FileSystemRights } })",
    "@{ sddl = $sddl; me = $me.Value; owner = $current.GetOwner([System.Security.Principal.SecurityIdentifier]).Value; rules = $rules } | ConvertTo-Json -Compress -Depth 4",
  ].join("; ");
  const { stdout } = await promisify(execFile)(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, OPENBOT_TEST_ACL_PATH: path, OPENBOT_TEST_ACL_ACTION: action, OPENBOT_TEST_ACL_RIGHTS: rights, OPENBOT_TEST_ACL_SDDL: sddl },
    windowsHide: true, timeout: 20_000, maxBuffer: 256 * 1024,
  });
  return JSON.parse(stdout) as NativeAclSnapshot;
}

async function withNativeWindowsAclFixture(run: (fixture: { directory: string; protect(path: string): Promise<void> }) => Promise<void>) {
  const directory = await mkdtemp(join(await realpath(os.tmpdir()), "omb-agy-native-acl-"));
  vi.stubEnv("PSModulePath", join(directory, "unavailable-modules"));
  const originals = new Map<string, string>();
  const protect = async (path: string) => {
    if (!originals.has(path)) originals.set(path, (await nativeWindowsAcl(path, "read")).sddl);
    await nativeWindowsAcl(path, "private");
  };
  const restore = async (path: string) => {
    const sddl = originals.get(path);
    expect(sddl).toBeDefined();
    await nativeWindowsAcl(path, "restore", "", sddl!);
    expect(sddlForRestoreComparison((await nativeWindowsAcl(path, "read")).sddl)).toBe(sddlForRestoreComparison(sddl!));
  };
  const errors: unknown[] = [];
  try {
    await protect(directory);
    await run({ directory, protect });
  } catch (error) {
    errors.push(error);
  } finally {
    for (const path of [...originals.keys()].reverse()) {
      try { await restore(path); } catch (error) { errors.push(error); }
    }
    try { await rm(directory, { recursive: true, force: true }); } catch (error) { errors.push(error); }
    try { await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" }); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, "Native Windows ACL fixture failed");
}

async function nativeWindowsProfile(directory: string, protect: (path: string) => Promise<void>) {
  const executablePath = join(directory, "agy.exe"), profileDirectory = join(directory, "profile");
  await writeFile(executablePath, "synthetic executable; never launched");
  for (const path of [profileDirectory, join(profileDirectory, ".gemini"), join(profileDirectory, ".gemini", "antigravity-cli")]) {
    await mkdir(path);
    await protect(path);
  }
  const runtime: AntigravityRuntime = { executablePath, harnessPath: executablePath, source: "override", version: null, kind: "cli" };
  const input = { instanceId: "native-windows-fixture", runtime, profileDirectory, baseEnv: {} };
  const profile = await prepareAntigravityProfile(input);
  await writeFile(profile.tokenPath, "synthetic-token");
  await protect(profile.tokenPath);
  return { executablePath, input, profile };
}

describe.skipIf(process.platform !== "win32")("native Windows Antigravity ACL guards", () => {
  it("authenticates an ACP profile in a minimal child server environment", () => withNativeWindowsAclFixture(async ({ directory, protect }) => {
    const parent = join(directory, "antigravity-acp"), tokenPath = join(parent, "acp_token.json");
    await mkdir(parent);
    await protect(parent);
    await writeFile(tokenPath, "{}");
    await protect(tokenPath);
    const original = process.env;
    try {
      process.env = { HOME: directory, USERPROFILE: directory, SystemRoot: original.SystemRoot };
      expect(await antigravityProfileAuthenticated({ directory, tokenPath, environment: {} })).toBe(true);
    } finally { process.env = original; }
  }), 60_000);

  it.each([1, 3])("selects exact Unicode paths from a %s-path native ACL worker", count => withNativeWindowsAclFixture(async ({ directory, protect }) => {
    const paths = Array.from({ length: count }, (_, index) => join(directory, `synthetic-é-私-${index}`));
    for (const path of paths) { await writeFile(path, "synthetic"); await protect(path); }
    await withAntigravityProfileAcl(paths, async inspect => {
      for (const path of paths) expect(isWindowsAclPrivate(await inspect(path))).toBe(true);
      const last = paths.at(-1)!;
      const original = await nativeWindowsAcl(last, "grant", "ReadData");
      expect(isWindowsAclPrivate(await inspect(last))).toBe(false);
      for (const path of paths.slice(0, -1)) expect(isWindowsAclPrivate(await inspect(path))).toBe(true);
      await nativeWindowsAcl(last, "restore", "", original.sddl);
      expect(isWindowsAclPrivate(await inspect(last))).toBe(true);
    });
  }), 60_000);

  it("accepts a private profile and reads only its synthetic credentials through the native inspector", () => withNativeWindowsAclFixture(async ({ directory, protect }) => {
    const { executablePath, profile } = await nativeWindowsProfile(directory, protect);
    expect(await antigravityProfileAuthenticated(profile)).toBe(true);
    expect(await antigravityPrivateRead(profile.tokenPath)).toBe("synthetic-token");
    expect(await antigravityExecutableTrusted(executablePath, await stat(executablePath))).toBe(true);
  }), 60_000);

  it.each([
    { target: "profile", rights: "ReadAndExecute" },
    { target: "profile", rights: "WriteData" },
    { target: "token", rights: "ReadData" },
    { target: "token", rights: "WriteData" },
  ])("rejects untrusted $rights access to a $target and accepts the restored private ACL", ({ target, rights }) => withNativeWindowsAclFixture(async ({ directory, protect }) => {
    const { input, profile } = await nativeWindowsProfile(directory, protect);
    expect(await antigravityProfileAuthenticated(profile)).toBe(true);
    const path = target === "profile" ? profile.directory : profile.tokenPath;
    const acl = await nativeWindowsAcl(path, "grant", rights);
    expect(acl.rules).toContainEqual(expect.objectContaining({ sid: "S-1-5-32-545", type: "Allow" }));
    expect(await antigravityProfileAuthenticated(profile)).toBe(false);
    await expect(prepareAntigravityProfile(input)).rejects.toThrow(/Private Antigravity/);
    if (target === "token") await expect(antigravityPrivateRead(profile.tokenPath)).rejects.toThrow(/Private Antigravity/);
    await nativeWindowsAcl(path, "restore", "", acl.sddl);
    expect(await antigravityProfileAuthenticated(profile)).toBe(true);
  }), 60_000);

  it.each([
    { rights: "ReadAndExecute", trusted: true },
    { rights: "WriteData", trusted: false },
    { rights: "Delete", trusted: false },
    { rights: "ChangePermissions", trusted: false },
  ])("evaluates native executable $rights permissions as trusted=$trusted", ({ rights, trusted }) => withNativeWindowsAclFixture(async ({ directory, protect }) => {
    const executablePath = join(directory, "agy.exe");
    await writeFile(executablePath, "synthetic executable; never launched");
    await protect(executablePath);
    expect(await antigravityExecutableTrusted(executablePath, await stat(executablePath))).toBe(true);
    const acl = await nativeWindowsAcl(executablePath, "grant", rights);
    expect(acl.rules).toContainEqual(expect.objectContaining({ sid: "S-1-5-32-545", type: "Allow" }));
    expect(await antigravityExecutableTrusted(executablePath, await stat(executablePath))).toBe(trusted);
    await nativeWindowsAcl(executablePath, "restore", "", acl.sddl);
    expect(await antigravityExecutableTrusted(executablePath, await stat(executablePath))).toBe(true);
  }), 60_000);
});
