import { chmod, mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { distrustHomePrograms } from "../bot-box/program-trust.ts";
import * as procs from "../procs.ts";
import { AntigravityAcpClient, AntigravityAuthController, antigravityProfileDirectory, removeAntigravityProfile } from "./antigravity-acp.ts";
import { antigravityAccount, antigravityMetadata, invalidateAntigravityMetadata, isWindowsAclPrivate, parseAntigravityCliUsage, pauseAntigravityMetadata } from "./antigravity-account.ts";

vi.mock("node:fs/promises", async importOriginal => ({ ...await importOriginal<typeof import("node:fs/promises")>() }));

const folders: string[] = [], tokens: string[] = [];
const reply = { status: "SUCCESS", num_turns: 0, command: { name: "usage", data: { groups: [{ name: "Gemini Models", buckets: [
  { id: "unused", name: "unused", window: "5h", remaining_fraction: 0.75, reset_time: "2026-12-07T00:00:00Z" },
  { window: "weekly", remaining_fraction: 0.25, reset_time: "1970-01-01T00:00:00Z" },
] }] } }, response: "must not escape", conversation_id: "must not escape", usage: { input_tokens: 999 } };
const cliSource = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), home = process.env.HOME;
const file = name => path.join(home, name);
let calls = 0; try { calls = Number(fs.readFileSync(file('calls'), 'utf8')); } catch {}
fs.writeFileSync(file('calls'), String(calls + 1));
fs.writeFileSync(file('observed.json'), JSON.stringify({ pid: process.pid, args: process.argv.slice(2), home, path: process.env.PATH, profile: process.env.USERPROFILE, config: process.env.XDG_CONFIG_HOME, dbus: process.env.DBUS_SESSION_BUS_ADDRESS, forced: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, secrets: ['GEMINI_API_KEY','GOOGLE_APPLICATION_CREDENTIALS','AGY_ACCOUNT','SSH_AUTH_SOCK','TEST_SECRET'].filter(name => process.env[name]) }));
const command = JSON.parse(fs.readFileSync(file('command.json'), 'utf8'));
if (command.refresh) { const token = file('.gemini/antigravity-cli/antigravity-oauth-token'), cached = JSON.parse(fs.readFileSync(token, 'utf8')); cached.token.access_token = 'synthetic-refreshed'; fs.writeFileSync(token, JSON.stringify(cached)); }
if (command.resist) process.on('SIGTERM', () => {});
if (command.descendant) require('node:child_process').spawn(process.execPath, ['-e', "const fs=require('node:fs');process.on('SIGTERM',()=>{});fs.writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000)", file('descendant')], { stdio: 'ignore' });
if (command.holdPipe) require('node:child_process').spawn(process.execPath, ['-e', "const fs=require('node:fs');fs.writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000)", file('holdpipe')], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] }).unref();
const output = () => { if (command.overflow) process.stderr.write('secret'.repeat(20000)); else if (command.invalid) process.stdout.write('private invalid output'); else process.stdout.write(fs.readFileSync(file('reply.json'))); };
if (command.wait || command.resist) { fs.writeFileSync(file('entered'), ''); const timer = setInterval(() => { if (fs.existsSync(file('release'))) { clearInterval(timer); output(); } }, 10); }
else output();
`;
async function fixture(instanceId?: string) {
  const base = await mkdtemp(join(tmpdir(), "omb-agy-cli-")); folders.push(base);
  const home = instanceId ? antigravityProfileDirectory(instanceId, base) : join(base, "profile"); await mkdir(home, { recursive: true, mode: 0o700 }); await chmod(home, 0o700);
  const acp = join(home, "antigravity-acp"), cli = join(home, ".gemini", "antigravity-cli");
  await mkdir(acp, { mode: 0o700 }); await mkdir(cli, { recursive: true, mode: 0o700 });
  const bin = join(base, "bin"); await mkdir(bin, { mode: 0o700 });
  const tokenPath = join(acp, "acp_token.json"), cliToken = join(cli, "antigravity-oauth-token"), executable = join(bin, "agy"); tokens.push(tokenPath);
  const refresh = "synthetic-refresh", credentials = { client_id: "synthetic-client", client_secret: "synthetic-secret", refresh_token: refresh };
  const cached = { auth_method: "consumer", id_token_email: "fixture@example.test", token: { refresh_token: refresh, access_token: "synthetic-access" } };
  await writeFile(tokenPath, JSON.stringify(credentials), { mode: 0o600 }); await writeFile(cliToken, JSON.stringify(cached), { mode: 0o600 });
  await writeFile(executable, cliSource, { mode: 0o700 });
  await writeFile(join(home, "command.json"), "{}"); await writeFile(join(home, "reply.json"), JSON.stringify(reply));
  const count = async () => Number(await readFile(join(home, "calls"), "utf8").catch(() => "0"));
  return { base, home, bin, tokenPath, cliToken, executable, credentials, cached, count, options: { executable, environment: { PATH: process.env.PATH, TEST_SECRET: "private", GEMINI_API_KEY: "private", AGY_ACCOUNT: "ambient", SSH_AUTH_SOCK: "private" } },
    command: (value: object) => writeFile(join(home, "command.json"), JSON.stringify(value)),
    release: () => writeFile(join(home, "release"), ""),
    entered: () => expect.poll(() => readFile(join(home, "entered"), "utf8").then(() => true, () => false), { timeout: 5000 }).toBe(true),
  };
}
afterEach(async () => { await Promise.all(tokens.splice(0).map(invalidateAntigravityMetadata)); await Promise.all(folders.splice(0).map(path => rm(path, { recursive: true, force: true }))); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Antigravity CLI protocol", () => {
  it("accepts only known zero-turn quota fields and drops raw response and token usage", () => {
    const parsed = parseAntigravityCliUsage(reply)!;
    expect(parsed.groups[0].windows).toEqual([{ window: "5h", remainingFraction: 0.75, resetsAt: "2026-12-07T00:00:00.000Z" }, { window: "weekly", remainingFraction: 0.25, resetsAt: null }]);
    expect(JSON.stringify(parsed)).not.toContain("must not escape"); expect(JSON.stringify(parsed)).not.toContain("999");
    for (const patch of [{ status: "ERROR" }, { status: "success" }, { num_turns: 1 }, { command: { name: "prompt", data: reply.command.data } }]) expect(parseAntigravityCliUsage({ ...reply, ...patch })).toBeUndefined();
  });
  it.each(["fraction", "window", "reset", "duplicate", "group"])("rejects malformed %s without invented quota", change => {
    const value = structuredClone(reply);
    if (change === "fraction") value.command.data.groups[0].buckets[0].remaining_fraction = 1.1;
    if (change === "window") value.command.data.groups[0].buckets[0].window = "unknown";
    if (change === "reset") value.command.data.groups[0].buckets[0].reset_time = "not a date";
    if (change === "duplicate") value.command.data.groups[0].buckets.push(value.command.data.groups[0].buckets[0]);
    if (change === "group") value.command.data.groups[0].name = "private@example.test";
    expect(parseAntigravityCliUsage(value)).toBeUndefined();
  });
});

describe.skipIf(process.platform === "win32")("private CLI metadata child", () => {
  it("binds embedded ACP metadata to its exact private CLI profile without requiring a second sign-in file", async () => {
    const f = await fixture(); tokens.push(f.cliToken); await rm(join(f.home, "antigravity-acp"), { recursive: true });
    const [first, second] = await Promise.all([antigravityMetadata(f.cliToken, f.options), antigravityMetadata(f.cliToken, f.options)]);
    expect(first).toEqual({ account: { email: "fixture@example.test", method: "login" }, usage: parseAntigravityCliUsage(reply) });
    expect(second).toEqual(first); expect(await f.count()).toBe(1);
    await rm(f.cliToken); expect(await antigravityMetadata(f.cliToken, f.options)).toBeUndefined(); expect(await f.count()).toBe(1);
  });

  it.each([false, true])("shares metadata admission and revocation across non-link profile aliases (CLI: %s)", async cli => {
    const f = await fixture(), alias = join(f.base, "PROFIL~1"), canonicalToken = cli ? f.cliToken : f.tokenPath;
    const aliasToken = cli ? join(alias, ".gemini", "antigravity-cli", "antigravity-oauth-token") : join(alias, "antigravity-acp", "acp_token.json");
    const originalLstat = fs.lstat, originalRealpath = fs.realpath;
    vi.spyOn(fs, "lstat").mockImplementation(((path, options) => originalLstat(String(path) === alias ? f.home : path, options)) as typeof fs.lstat);
    vi.spyOn(fs, "realpath").mockImplementation(((path) => originalRealpath(String(path) === alias ? f.home : path)) as typeof fs.realpath);
    const token = await readFile(f.tokenPath, "utf8"), cliToken = await readFile(f.cliToken, "utf8");
    const first = await antigravityMetadata(aliasToken, f.options);
    expect(first?.account?.email).toBe("fixture@example.test");
    expect(await antigravityMetadata(canonicalToken, f.options)).toEqual(first);
    expect(await f.count()).toBe(1);
    expect(JSON.parse(await readFile(join(f.home, "observed.json"), "utf8"))).toMatchObject({ home: f.home, profile: f.home });
    const resume = await pauseAntigravityMetadata(aliasToken);
    try { expect(await antigravityMetadata(canonicalToken, f.options)).toBeUndefined(); }
    finally { resume(); }
    expect(await antigravityMetadata(canonicalToken, f.options)).toEqual(first);
    expect(await f.count()).toBe(2);
    await invalidateAntigravityMetadata(aliasToken);
    expect(await antigravityMetadata(canonicalToken, f.options)).toEqual(first);
    expect(await f.count()).toBe(3);
    expect(await readFile(f.tokenPath, "utf8")).toBe(token); expect(await readFile(f.cliToken, "utf8")).toBe(cliToken);
    await invalidateAntigravityMetadata(aliasToken); await f.command({ wait: true });
    const pending = antigravityMetadata(aliasToken, f.options); await f.entered();
    const retired = join(f.base, "retired-profile"); await rename(f.home, retired); await symlink(retired, f.home, "dir");
    expect(await antigravityMetadata(aliasToken, f.options)).toBeUndefined();
    await invalidateAntigravityMetadata(aliasToken);
    expect(await pending).toBeUndefined(); expect(await f.count()).toBe(4);
  });

  it("retires embedded CLI metadata before deleting its owning account profile", async () => {
    const f = await fixture("embedded-removal"); tokens.push(f.cliToken); await f.command({ wait: true });
    const pending = antigravityMetadata(f.cliToken, f.options); await f.entered();
    await removeAntigravityProfile("embedded-removal", f.base);
    expect(await pending).toBeUndefined(); await expect(readFile(f.cliToken)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses a bot-writable executable and a trusted-directory symlink into it", async () => {
    const f = await fixture(), trusted = await mkdtemp(join(tmpdir(), "omb-agy-trusted-")); folders.push(trusted);
    const untrusted = join(f.home, "agy"); await writeFile(untrusted, cliSource, { mode: 0o700 });
    const linked = join(trusted, "agy"); await symlink(untrusted, linked);
    distrustHomePrograms(f.home);
    try {
      expect(await antigravityMetadata(f.tokenPath, { ...f.options, executable: untrusted })).toBeUndefined();
      expect(await antigravityMetadata(f.tokenPath, { ...f.options, executable: linked })).toBeUndefined();
      expect(await f.count()).toBe(0);
    } finally { distrustHomePrograms(null); }
  });
  it("skips nonexecutable candidates rather than hiding an executable later on PATH", async () => {
    const f = await fixture(), first = await mkdtemp(join(tmpdir(), "omb-agy-not-executable-")); folders.push(first);
    await writeFile(join(first, "agy"), "not executable", { mode: 0o600 });
    const result = await antigravityMetadata(f.tokenPath, { environment: { PATH: `${first}:${f.bin}:${process.env.PATH}` } });
    expect(result?.account).toEqual({ email: "fixture@example.test", method: "login" });
    expect(await f.count()).toBe(1);
  });
  it("denies private-profile programs and helper PATH even inside an otherwise trusted data directory", async () => {
    const f = await fixture("private-programs"), malicious = join(f.home, "agy"), linked = join(f.bin, "linked-agy"), linkedDirectory = join(f.base, "linked-profile");
    await writeFile(malicious, cliSource, { mode: 0o700 }); await symlink(malicious, linked); await symlink(f.home, linkedDirectory);
    distrustHomePrograms(f.base, [f.base]);
    try {
      expect((await antigravityMetadata(f.tokenPath, f.options))?.account).toBeDefined();
      for (const candidate of [malicious, linked]) expect(await antigravityMetadata(f.tokenPath, { ...f.options, executable: candidate })).toBeUndefined();
      const result = await antigravityMetadata(f.tokenPath, { ...f.options, environment: { PATH: `${f.home}:${linkedDirectory}:${process.env.PATH}` } });
      expect(result?.usage).toBeDefined();
      const observed = JSON.parse(await readFile(join(f.home, "observed.json"), "utf8")); expect(observed.args).toEqual(["usage", "--json"]);
      expect(observed.path.split(":" )).not.toContain(f.home); expect(observed.path.split(":" )).not.toContain(linkedDirectory);
      expect(await f.count()).toBe(2);
    } finally { distrustHomePrograms(null); }
  });
  it("coalesces real child invocations, caches for five minutes, and returns only validated matching cached email", async () => {
    const f = await fixture(); let now = 1000;
    vi.stubGlobal("fetch", () => { throw new Error("Application Google API calls are forbidden"); });
    const options = { ...f.options, now: () => now };
    const [first, second] = await Promise.all([antigravityMetadata(f.tokenPath, options), antigravityMetadata(f.tokenPath, options)]);
    expect(first).toEqual(second); expect(first?.account).toEqual({ email: "fixture@example.test", method: "login" }); expect(await f.count()).toBe(1);
    now += 299_999; expect(await antigravityAccount(f.tokenPath, options)).toEqual(first?.account); expect(await f.count()).toBe(1);
    now++; expect(await antigravityMetadata(f.tokenPath, options)).toEqual(first); expect(await f.count()).toBe(2);
    const observed = JSON.parse(await readFile(join(f.home, "observed.json"), "utf8"));
    expect(observed).toMatchObject({ args: ["usage", "--json"], home: f.home, profile: f.home, config: join(f.home, ".config"), dbus: "unix:path=/nonexistent", forced: "1", secrets: [] });
    expect(await readFile(f.tokenPath, "utf8")).toBe(JSON.stringify(f.credentials));
  });
  it("accepts CLI-created readonly directory modes inside the private home without changing credential permissions", async () => {
    const f = await fixture(); await chmod(join(f.home, ".gemini"), 0o754); await chmod(join(f.home, ".gemini", "antigravity-cli"), 0o754);
    expect((await antigravityMetadata(f.tokenPath, f.options))?.account).toBeDefined();
    await chmod(f.home, 0o754); expect(await antigravityMetadata(f.tokenPath, f.options)).toBeUndefined();
  });
  it.each(["missing", "mismatch", "symlink", "permissions"])("never executes an ambient CLI account for %s private credentials", async change => {
    const f = await fixture();
    if (change === "missing") await rm(f.cliToken);
    if (change === "mismatch") await writeFile(f.cliToken, JSON.stringify({ ...f.cached, token: { refresh_token: "different" } }));
    if (change === "symlink") { await rm(f.cliToken); await symlink(f.tokenPath, f.cliToken); }
    if (change === "permissions") await chmod(f.cliToken, 0o644);
    expect(await antigravityMetadata(f.tokenPath, f.options)).toBeUndefined(); expect(await f.count()).toBe(0);
  });
  it.each(["invalid", "overflow", "timeout"])("bounds %s child failure and negatively caches it for one minute", async kind => {
    const f = await fixture(); let now = 1000;
    await f.command(kind === "timeout" ? { resist: true } : { [kind]: true });
    const options = { ...f.options, timeoutMs: kind === "timeout" ? 150 : 2000, now: () => now };
    expect(await antigravityMetadata(f.tokenPath, options)).toBeUndefined();
    expect(await antigravityMetadata(f.tokenPath, options)).toBeUndefined(); expect(await f.count()).toBe(1);
    now += 60_000;
    await f.command({});
    expect((await antigravityMetadata(f.tokenPath, { ...f.options, now: options.now }))?.usage).toBeDefined();
    expect(await f.count()).toBe(2);
  });
  it.each(["credential", "runtime", "revocation"])("discards a delayed CLI result after %s changes", async kind => {
    const f = await fixture(); await f.command({ wait: true });
    const pending = antigravityMetadata(f.tokenPath, f.options); await f.entered();
    if (kind === "credential") await writeFile(f.tokenPath, JSON.stringify({ ...f.credentials, refresh_token: "changed" }));
    if (kind === "runtime") await writeFile(f.executable, cliSource + "\n// changed\n");
    if (kind === "revocation") await invalidateAntigravityMetadata(f.tokenPath);
    await f.release(); expect(await pending).toBeUndefined();
  });
  it("withholds a CLI credential refresh and keeps the negative interval for its verified new credentials", async () => {
    const f = await fixture(); let now = 1000;
    await f.command({ refresh: true }); const options = { ...f.options, now: () => now };
    expect(await antigravityMetadata(f.tokenPath, options)).toBeUndefined(); expect(await f.count()).toBe(1);
    await f.command({}); now += 59_999;
    expect(await antigravityMetadata(f.tokenPath, options)).toBeUndefined(); expect(await f.count()).toBe(1);
    now++; expect((await antigravityMetadata(f.tokenPath, options))?.account).toEqual({ email: "fixture@example.test", method: "login" }); expect(await f.count()).toBe(2);
  });
  it("awaits resistant child retirement and blocks fresh work through credential deletion", async () => {
    const f = await fixture(); await f.command({ resist: true });
    const pending = antigravityMetadata(f.tokenPath, f.options); await f.entered();
    const resume = await pauseAntigravityMetadata(f.tokenPath);
    try { expect(await pending).toBeUndefined(); await rm(f.cliToken); expect(await antigravityMetadata(f.tokenPath, f.options)).toBeUndefined(); expect(await f.count()).toBe(1); }
    finally { resume(); }
    expect(await antigravityMetadata(f.tokenPath, f.options)).toBeUndefined();
  });
  it.skipIf(process.platform !== "linux")("retires a TERM-resistant descendant after its leader closes independent pipes", async () => {
    const f = await fixture(); await f.command({ wait: true, descendant: true });
    const pending = antigravityMetadata(f.tokenPath, f.options); await f.entered();
    await expect.poll(() => readFile(join(f.home, "descendant"), "utf8").catch(() => "")).not.toBe("");
    const pid = Number(await readFile(join(f.home, "descendant"), "utf8"));
    const resume = await pauseAntigravityMetadata(f.tokenPath);
    try {
      expect(await pending).toBeUndefined();
      const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
      expect(stat ? ["Z", "X"].includes(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0]) : true).toBe(true);
      await rm(f.home, { recursive: true });
    } finally { resume(); }
  });
  it.skipIf(process.platform !== "linux").each([false, true])("requires final Linux group death proof after a disappearing snapshot (remains unverified: %s)", async remainsUnverified => {
    const f = await fixture(), kill = procs.killCliTree, signal = process.kill;
    let retiredPid: number | undefined, probes = 0;
    const retirement = vi.spyOn(procs, "killCliTree").mockImplementation(async (child, timeout) => {
      const stopped = await kill(child, timeout);
      if (stopped) retiredPid = child.pid;
      return stopped;
    });
    const probe = vi.spyOn(process, "kill").mockImplementation((pid, value) => {
      if (pid === -Number(retiredPid) && value === 0 && (remainsUnverified || probes++ === 0)) return true;
      return signal(pid, value);
    });
    const snapshot = vi.spyOn(procs, "linuxGroupOnlyExited").mockReturnValue(false);
    try {
      const result = await antigravityMetadata(f.tokenPath, f.options);
      expect(snapshot).toHaveBeenCalled();
      if (remainsUnverified) {
        expect(result).toBeUndefined();
        await expect(pauseAntigravityMetadata(f.tokenPath)).rejects.toThrow("retirement could not be verified");
        expect(await antigravityMetadata(f.tokenPath, f.options)).toBeUndefined();
        expect(await f.count()).toBe(1);
      } else {
        expect(result?.usage).toBeDefined();
        expect(probes).toBeGreaterThan(1);
      }
    } finally {
      retirement.mockRestore(); probe.mockRestore(); snapshot.mockRestore();
      await invalidateAntigravityMetadata(f.tokenPath);
    }
  });
  it.each(["retained", "evicted", "paused"])("quarantines an unverified %s tree without consuming another account's slot and allows explicit cleanup", async kind => {
    const f = await fixture(), other = await fixture(); let now = 1000, injected = false;
    await f.command({ resist: true });
    const options = { ...f.options, timeoutMs: kind === "retained" ? 500 : 15_000, now: () => now };
    const pending = antigravityMetadata(f.tokenPath, options); await f.entered();
    const { pid } = JSON.parse(await readFile(join(f.home, "observed.json"), "utf8"));
    const kill = procs.killCliTree;
    const retirement = vi.spyOn(procs, "killCliTree").mockImplementation((child, timeout) => {
      if (child.pid === pid && !injected) { injected = true; return Promise.resolve(false); }
      return kill(child, timeout);
    });
    try {
      if (kind === "paused") await expect(pauseAntigravityMetadata(f.tokenPath)).rejects.toThrow("retirement could not be verified");
      if (kind === "evicted") for (let i = 0; i < 128; i++) await antigravityMetadata(join(f.home, `quarantine-${i}`, "antigravity-acp", "acp_token.json"), f.options);
      expect(await pending).toBeUndefined(); expect(injected).toBe(true); expect(await f.count()).toBe(1);
      expect(() => process.kill(pid, 0)).not.toThrow();
      now += 60_001;
      expect(await antigravityMetadata(f.tokenPath, options)).toBeUndefined(); expect(await antigravityMetadata(f.tokenPath, options)).toBeUndefined(); expect(await f.count()).toBe(1);
      expect((await antigravityMetadata(other.tokenPath, other.options))?.usage).toBeDefined(); expect(await other.count()).toBe(1);
      if (kind === "paused") {
        const resume = await pauseAntigravityMetadata(f.tokenPath);
        try { expect(await antigravityMetadata(f.tokenPath, options)).toBeUndefined(); expect(await f.count()).toBe(1); }
        finally { resume(); }
      } else await invalidateAntigravityMetadata(f.tokenPath);
      expect(() => process.kill(pid, 0)).toThrow();
      await f.command({});
      expect((await antigravityMetadata(f.tokenPath, options))?.usage).toBeDefined(); expect(await f.count()).toBe(2);
      const a = await fixture(), b = await fixture(); await a.command({ wait: true }); await b.command({ wait: true });
      const first = antigravityMetadata(a.tokenPath, a.options), second = antigravityMetadata(b.tokenPath, b.options);
      await Promise.all([a.entered(), b.entered()]); await Promise.all([a.release(), b.release()]);
      expect((await first)?.usage).toBeDefined(); expect((await second)?.usage).toBeDefined();
    } finally { retirement.mockRestore(); await invalidateAntigravityMetadata(f.tokenPath); }
  });
  it("does not deliver a coalesced result to a caller whose scope was revoked", async () => {
    const f = await fixture(); await f.command({ wait: true }); let current = true;
    const first = antigravityMetadata(f.tokenPath, f.options); await f.entered();
    const second = antigravityMetadata(f.tokenPath, { ...f.options, current: () => current });
    current = false; await f.release(); expect((await first)?.account).toBeDefined(); expect(await second).toBeUndefined(); expect(await f.count()).toBe(1);
  });
  it("bounds the profile cache and retires evicted scope results", async () => {
    const f = await fixture(); await antigravityMetadata(f.tokenPath, f.options);
    for (let i = 0; i < 128; i++) await antigravityMetadata(join(f.home, `missing-${i}`, "antigravity-acp", "acp_token.json"), f.options);
    await antigravityMetadata(f.tokenPath, f.options); expect(await f.count()).toBe(2);
  });
  it("retires and awaits the exact metadata child before deleting a supported managed profile", async () => {
    const f = await fixture("removed-account"); await f.command({ resist: true });
    const pending = antigravityMetadata(f.tokenPath, f.options); await f.entered();
    const { pid } = JSON.parse(await readFile(join(f.home, "observed.json"), "utf8"));
    await removeAntigravityProfile("removed-account", f.base);
    expect(await pending).toBeUndefined(); expect(() => process.kill(pid, 0)).toThrow();
    await expect(readFile(f.tokenPath)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it.each(["success", "failure", "cancel-startup", "cancel-waiting", "expiry", "unverified-retirement"])("holds metadata until the %s authentication process actually retires", async kind => {
    const f = await fixture(), controller = new AntigravityAuthController(), auth = join(f.bin, "auth-acp");
    await writeFile(auth, `#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path'),rl=require('node:readline').createInterface({input:process.stdin}),home=process.cwd(),kind=${JSON.stringify(kind)};
const file=name=>path.join(home,name),reply=(request,error)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,...(error?{error:{message:'Fixture sign-in failure'}}:{result:{}})})+'\\n');
fs.writeFileSync(file('auth-pid'),String(process.pid));process.on('SIGTERM',()=>{});
rl.on('line',line=>{const request=JSON.parse(line);if(request.method==='initialize'){fs.writeFileSync(file('auth-entered'),'');if(kind!=='cancel-startup')reply(request);}
if(request.method==='authenticate'){if(kind==='success'||kind==='failure')reply(request,kind==='failure');else process.stderr.write('Open the following link to authenticate the ACP server: https://accounts.google.com/o/oauth2/v2/auth?response_type=code&state=fixture&redirect_uri=http%3A%2F%2F127.0.0.1%3A54321%2F\\n');}});
process.stdin.on('end',()=>{fs.writeFileSync(file('auth-closing'),'');const timer=setInterval(()=>{if(fs.existsSync(file('auth-release'))){clearInterval(timer);process.exit(0);}},10);});
`, { mode: 0o700 });
    const started = controller.start({ executablePath: auth, harnessPath: auth, source: "managed", version: "1.1.1" }, { directory: f.home, tokenPath: f.tokenPath, environment: { PATH: process.env.PATH } }).then(value => ({ value }), error => ({ error }));
    try {
      let operation: Promise<unknown> = started;
      if (kind === "cancel-startup") { await expect.poll(() => readFile(join(f.home, "auth-entered"), "utf8").then(() => true, () => false)).toBe(true); operation = controller.cancel(); }
      if (kind === "cancel-waiting" || kind === "expiry" || kind === "unverified-retirement") {
        const result = await started; expect(result).toHaveProperty("value.phase", "waiting");
        if (kind === "unverified-retirement") {
          const retirement = vi.spyOn(AntigravityAcpClient.prototype, "closeAndWait").mockResolvedValueOnce(false);
          await expect(controller.cancel()).rejects.toThrow("retirement could not be verified");
          expect(await antigravityMetadata(f.tokenPath, f.options)).toBeUndefined(); expect(await f.count()).toBe(0); retirement.mockRestore();
        }
        if (kind === "expiry") {
          vi.spyOn(Date, "now").mockReturnValue(Date.now() + 300_001);
          operation = controller.complete("value" in result ? result.value.flowId! : "", "unused").catch(error => ({ error }));
        } else operation = controller.cancel();
      }
      let settled = false; const finished = operation.finally(() => { settled = true; });
      await expect.poll(() => readFile(join(f.home, "auth-closing"), "utf8").then(() => true, () => false)).toBe(true);
      expect(settled).toBe(false); expect(await antigravityMetadata(f.tokenPath, f.options)).toBeUndefined(); expect(await f.count()).toBe(0);
      await writeFile(join(f.home, "auth-release"), ""); await finished;
      const result = await started;
      if (kind === "success") expect(result).toHaveProperty("value.phase", "succeeded");
      if (kind === "failure" || kind === "cancel-startup") expect(result).toHaveProperty("error");
      const pid = Number(await readFile(join(f.home, "auth-pid"), "utf8")); expect(() => process.kill(pid, 0)).toThrow();
      expect((await antigravityMetadata(f.tokenPath, f.options))?.account).toBeDefined(); expect(await f.count()).toBe(1);
    } finally { await writeFile(join(f.home, "auth-release"), ""); await controller.cancel(); }
  });
  it("stops metadata before auth starts and permits a fresh CLI result only after auth succeeds", async () => {
    const f = await fixture(); await f.command({ resist: true });
    const pending = antigravityMetadata(f.tokenPath, f.options); await f.entered();
    const executable = join(f.home, "auth-acp");
    await writeFile(executable, `#!/usr/bin/env node\nconst fs=require('node:fs'),path=require('node:path'),rl=require('node:readline').createInterface({input:process.stdin});\nrl.on('line',line=>{const request=JSON.parse(line); let result={}; if(request.method==='initialize')result={protocolVersion:1,agentInfo:{name:'antigravity-acp',version:'1.1.1'},agentCapabilities:{},authMethods:[{id:'oauth-personal'}]}; if(request.method==='authenticate'){const previous=JSON.parse(fs.readFileSync(path.join(process.cwd(),'observed.json'),'utf8'));let alive=true;try{process.kill(previous.pid,0)}catch{alive=false}fs.writeFileSync(path.join(process.cwd(),'auth-observed.json'),JSON.stringify({metadataAlive:alive}));}process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\\n')});\n`, { mode: 0o700 });
    const controller = new AntigravityAuthController();
    try {
      const started = await controller.start({ executablePath: executable, harnessPath: executable, source: "managed", version: "1.1.1" }, { directory: f.home, tokenPath: f.tokenPath, environment: { PATH: process.env.PATH } });
      expect(started.phase).toBe("succeeded"); expect(await pending).toBeUndefined();
      expect(JSON.parse(await readFile(join(f.home, "auth-observed.json"), "utf8"))).toEqual({ metadataAlive: false });
      await f.command({}); expect((await antigravityMetadata(f.tokenPath, f.options))?.account).toBeDefined(); expect(await f.count()).toBe(2);
    } finally { await controller.cancel(); }
  });
  it("releases the metadata pause if authentication cannot construct its process", async () => {
    const f = await fixture(), controller = new AntigravityAuthController();
    expect((await antigravityMetadata(f.tokenPath, f.options))?.account).toBeDefined();
    await expect(controller.start({ executablePath: f.home + "/invalid\0", harnessPath: f.executable, source: "managed", version: "1.1.1" }, { directory: f.home, tokenPath: f.tokenPath, environment: { PATH: process.env.PATH } })).rejects.toThrow();
    expect((await antigravityMetadata(f.tokenPath, f.options))?.account).toBeDefined(); expect(await f.count()).toBe(2);
  });
  it.each([false, true])("revokes metadata before its profile canonicalization completes (alias: %s)", async aliasCaller => {
    const f = await fixture(), alias = join(f.base, "PROFIL~1"), requestedHome = aliasCaller ? alias : f.home;
    const requestedToken = join(requestedHome, "antigravity-acp", "acp_token.json"), originalLstat = fs.lstat, originalRealpath = fs.realpath;
    let release!: () => void, entered!: () => void, held = false;
    const gate = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
    vi.spyOn(fs, "lstat").mockImplementation(((path, options) => originalLstat(String(path) === alias ? f.home : path, options)) as typeof fs.lstat);
    vi.spyOn(fs, "realpath").mockImplementation((async path => {
      if (String(path) === requestedHome && !held) { held = true; entered(); await gate; }
      return originalRealpath(String(path) === alias ? f.home : path);
    }) as typeof fs.realpath);
    const pending = antigravityMetadata(requestedToken, f.options);
    try { await started; await invalidateAntigravityMetadata(f.tokenPath); }
    finally { release(); }
    expect(await pending).toBeUndefined(); expect(await f.count()).toBe(0);
    expect((await antigravityMetadata(f.tokenPath, f.options))?.account).toBeDefined(); expect(await f.count()).toBe(1);
  });

  it("limits actual CLI children to two and never forks a queued revoked profile", async () => {
    const first = await fixture(), second = await fixture(), queued = await fixture();
    await first.command({ wait: true }); await second.command({ wait: true });
    const a = antigravityMetadata(first.tokenPath, first.options), b = antigravityMetadata(second.tokenPath, second.options);
    await Promise.all([first.entered(), second.entered()]);
    const c = antigravityMetadata(queued.tokenPath, queued.options);
    await invalidateAntigravityMetadata(queued.tokenPath);
    await Promise.all([first.release(), second.release()]);
    expect((await a)?.usage).toBeDefined(); expect((await b)?.usage).toBeDefined(); expect(await c).toBeUndefined(); expect(await queued.count()).toBe(0);
  });
  it("waits for an evicted resistant child before deleting its old profile", async () => {
    const f = await fixture(); await f.command({ resist: true });
    const pending = antigravityMetadata(f.tokenPath, f.options); await f.entered();
    const { pid } = JSON.parse(await readFile(join(f.home, "observed.json"), "utf8"));
    for (let i = 0; i < 127; i++) await antigravityMetadata(join(f.home, `fill-${i}`, "antigravity-acp", "acp_token.json"), f.options);
    const eviction = antigravityMetadata(join(f.home, "evict-old", "antigravity-acp", "acp_token.json"), f.options);
    const resume = await pauseAntigravityMetadata(f.tokenPath);
    try {
      expect(() => process.kill(pid, 0)).toThrow(); expect(await pending).toBeUndefined();
      await rm(f.home, { recursive: true }); expect(await antigravityMetadata(f.tokenPath, f.options)).toBeUndefined();
    } finally { resume(); }
    await eviction;
  });
  it.each(["bad identity", "a@http://example.test", "bad..dots@example.test", "x".repeat(65) + "@example.test"])("invalidates cached email and omits malformed cached identity: %s", async email => {
    const f = await fixture(); expect(await antigravityAccount(f.tokenPath, f.options)).toBeDefined();
    await writeFile(f.cliToken, JSON.stringify({ ...f.cached, id_token_email: email }));
    const result = await antigravityMetadata(f.tokenPath, f.options); expect(result?.usage).toBeDefined(); expect(result?.account).toBeUndefined(); expect(await f.count()).toBe(2);
  });
  it("revalidates live credentials before delivering a coalesced result and drops stale account on mismatch", async () => {
    const f = await fixture(); await f.command({ wait: true });
    const first = antigravityMetadata(f.tokenPath, f.options); await f.entered();
    const second = antigravityMetadata(f.tokenPath, f.options);
    await writeFile(f.tokenPath, JSON.stringify({ ...f.credentials, refresh_token: "rotated" }));
    await f.release();
    expect(await first).toBeUndefined();
    expect(await second).toBeUndefined();
  });
  it("quarantines on POSIX when a detached descendant keeps inherited pipes open past drain", async () => {
    const f = await fixture(); await f.command({ holdPipe: true });
    const result = await antigravityMetadata(f.tokenPath, f.options);
    expect(result).toBeUndefined();
    const pid = Number(await readFile(join(f.home, "holdpipe"), "utf8"));
    try {
      expect(await antigravityMetadata(f.tokenPath, f.options)).toBeUndefined();
      expect(await f.count()).toBe(1);
      await expect(pauseAntigravityMetadata(f.tokenPath)).rejects.toThrow("retirement could not be verified");
    } finally {
      try { process.kill(pid, "SIGKILL"); } catch {}
      await expect.poll(() => invalidateAntigravityMetadata(f.tokenPath).then(() => true, () => false), { timeout: 5_000 }).toBe(true);
    }
    await f.command({});
    expect((await antigravityMetadata(f.tokenPath, f.options))?.account).toEqual({ email: "fixture@example.test", method: "login" });
  });
});

describe("Windows credential privacy check", () => {
  it("allows only current SID ownership with no Users or Everyone access", () => {
    const me = "S-1-5-21-1000-2000-3000-1001";
    expect(isWindowsAclPrivate({
      me,
      owner: me,
      rules: [
        { sid: me, type: "Allow" },
        { sid: "S-1-5-18", type: "Allow" },
        { sid: "S-1-5-32-544", type: "Allow" },
      ],
    })).toBe(true);
    expect(isWindowsAclPrivate({ me, owner: me, rules: { sid: me, type: "Allow" } })).toBe(true);
    expect(isWindowsAclPrivate({ me, owner: "S-1-5-32-544", rules: [{ sid: me, type: "Allow" }] })).toBe(false);
    expect(isWindowsAclPrivate({ me, owner: me, rules: [{ sid: me, type: "Allow" }, { sid: "S-1-1-0", type: "Allow" }] })).toBe(false);
    expect(isWindowsAclPrivate({ me, owner: me, rules: [{ sid: me, type: "Allow" }, { sid: "S-1-5-32-545", type: "Allow" }] })).toBe(false);
    expect(isWindowsAclPrivate({ me, owner: me, rules: [{ sid: me, type: "Allow" }, { sid: "S-1-5-11", type: "Allow" }] })).toBe(false);
    expect(isWindowsAclPrivate({ me, owner: me, rules: [] })).toBe(false);
    expect(isWindowsAclPrivate(null)).toBe(false);
  });

  it("fails closed on win32 when ACL cannot be verified or grants Users/Everyone access", async () => {
    const f = await fixture();
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const getuid = Object.getOwnPropertyDescriptor(process, "getuid");
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    Object.defineProperty(process, "getuid", { value: undefined, configurable: true });
    try {
      expect(await antigravityMetadata(f.tokenPath, {
        ...f.options,
        inspectWindowsAcl: async () => { throw new Error("powershell unavailable"); },
      })).toBeUndefined();
      expect(await antigravityMetadata(f.tokenPath, {
        ...f.options,
        inspectWindowsAcl: async () => ({
          me: "S-1-5-21-1-2-3-1001",
          owner: "S-1-5-21-1-2-3-1001",
          rules: [{ sid: "S-1-5-21-1-2-3-1001", type: "Allow" }, { sid: "S-1-5-32-545", type: "Allow" }],
        }),
      })).toBeUndefined();
      expect(await f.count()).toBe(0);
    } finally {
      Object.defineProperty(process, "platform", platform);
      if (getuid) Object.defineProperty(process, "getuid", getuid);
    }
  });
});

it.skipIf(!process.env.OPENBOT_AGY_METADATA_SMOKE_TOKEN)("reads actual agy only from an explicitly qualified isolated matching profile", async () => {
  const tokenPath = process.env.OPENBOT_AGY_METADATA_SMOKE_TOKEN!;
  const result = await antigravityMetadata(tokenPath, { executable: process.env.OPENBOT_AGY_METADATA_SMOKE_BIN });
  expect(result?.usage.groups.length).toBeGreaterThan(0);
  await invalidateAntigravityMetadata(tokenPath);
}, 20_000);
