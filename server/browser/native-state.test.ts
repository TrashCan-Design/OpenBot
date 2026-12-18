import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readdirSync, renameSync, symlinkSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { saveEncryptedVault, type BotAuthVault } from "./auth-vault.ts";
import { NativeProfileStateError, nativeStorageFilename, prepareNativeAuthProfile, prepareEmptyNativeProfile, nativeAuthBotDirectory, nativeAuthSessionDirectory, purgeNativeAuthProfiles, claimNativeProfileLock, type NativeStateFlush, type NativeStateScope, type PreparedNativeAuthProfile } from "./native-state.ts";

vi.mock("node:fs/promises", async (importOriginal) => ({ ...await importOriginal<typeof import("node:fs/promises")>() }));

const runFile = promisify(execFile);
const tools = { setfacl: "/usr/bin/setfacl", getfacl: "/usr/bin/getfacl" };
const target = "https://login.example.com/account/read", origin = "https://login.example.com";
const success = { content: [{ type: "text", text: "Restored 0 web storage entries; processed 0 cookie entries." }] };

describe.skipIf(process.platform !== "linux")("host-only Obscura native profile state", () => {
  let directory: string, dataDir: string, key: Buffer, scope: NativeStateScope, valid: boolean, handles: PreparedNativeAuthProfile[], vault: BotAuthVault;
  beforeEach(async () => {
    directory = await fs.mkdtemp(join(tmpdir(), "openbot-native-state-"));
    await fs.chmod(directory, 0o700);
    dataDir = join(directory, "data"); await fs.mkdir(dataDir, { mode: 0o700 });
    key = randomBytes(32); valid = true; handles = [];
    scope = { namespace: "obscura", dataDir, botId: "recipient-A", session: "session-1", threadId: "thread-1", guestId: "guest-1", connectionId: "generation-1", assertCurrent() { if (!valid) throw new Error("revoked"); } };
    vault = { version: 1, updatedAt: 1, cookies: [
      { name: "__Host-session", value: "private-host", domain: "login.example.com", path: "/", expires: 0, httpOnly: true, secure: true, sameSite: "Lax", hostOnly: true },
      { name: "same", value: "private-path", domain: ".example.com", path: "/account", expires: 4102444800, httpOnly: false, secure: true, sameSite: "Strict", hostOnly: false },
      { name: "same", value: "private-root", domain: ".example.com", path: "/", expires: 0, httpOnly: true, secure: true, sameSite: "None", hostOnly: false },
      { name: "expired", value: "old", domain: "login.example.com", path: "/", expires: 1, httpOnly: false, secure: false, hostOnly: true },
      { name: "other", value: "secret-other", domain: "other.example.com", path: "/", expires: 0, httpOnly: true, secure: true, hostOnly: true },
      { name: "prefix", value: "wrong-path", domain: "login.example.com", path: "/acc", expires: 0, httpOnly: false, secure: false, hostOnly: true },
    ], localStorageByOrigin: { [origin]: { token: "private-origin" }, "https://other.example.com": { token: "secret-other-origin" } } };
    await saveEncryptedVault(dataDir, scope.botId, key, vault, scope.session);
  });
  afterEach(async () => { vi.restoreAllMocks(); for (const handle of handles) await handle.close(); await fs.rm(directory, { recursive: true, force: true }); });
  async function prepare(nextScope = scope, url = target) { const profile = await prepareNativeAuthProfile(nextScope, key, url, tools, scope.assertCurrent.bind(scope)); handles.push(profile); return profile; }
  function flush(profile: PreparedNativeAuthProfile, client: NativeStateFlush) { return profile.flushAndVerify(client, scope.assertCurrent.bind(scope)); }
  async function cookies(profile: PreparedNativeAuthProfile): Promise<Record<string, unknown>[]> { return JSON.parse(await fs.readFile(join(profile.directory, "cookies.json"), "utf8")); }
  async function encryptedVaultFile() { const root = join(dataDir, "auth-vault"), scoped = join(root, (await fs.readdir(root))[0]); return join(scoped, (await fs.readdir(scoped))[0]); }
  function profileEntriesSync(): string[] {
    const result: string[] = [];
    try {
      for (const bot of readdirSync(dataDir).filter(name => /^native-auth-[a-f0-9]{64}$/.test(name))) {
        for (const session of readdirSync(join(dataDir, bot)).filter(name => /^[a-f0-9]{64}$/.test(name))) {
          for (const name of readdirSync(join(dataDir, bot, session))) {
            if (/^(?:state|empty)-[a-f0-9-]{36}(?:\.backup-[a-f0-9-]{36})?$/.test(name)) result.push(join(bot, session, name));
          }
        }
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    return result;
  }
  function writer(profile: PreparedNativeAuthProfile, action?: (cookies: Record<string, unknown>[]) => Promise<void>): NativeStateFlush {
    let active = true;
    const authority = scope.assertCurrent.bind(scope);
    const assertCurrent = () => { authority(); if (!active) throw new Error("closed native generation"); };
    return { connectionId: scope.connectionId, profileDirectory: profile.directory, assertCurrent, invalidateOwned() { active = false; },
      async call(name, args) {
        assertCurrent();
        expect(name).toBe("browser_set_storage_state"); expect(args).toEqual({ state: {} });
        const value = await cookies(profile);
        if (action) await action(value);
        else { const temporary = join(profile.directory, "cookies.pending"); await fs.writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" }); await fs.rename(temporary, join(profile.directory, "cookies.json")); }
        return success;
      },
    };
  }

  it("writes complete matching cookies, including same-name paths, and only the exact target origin", async () => {
    const profile = await prepare(), stored = await cookies(profile);
    expect(stored).toEqual(vault.cookies.slice(0, 3).map((cookie) => ({ ...cookie, expires: cookie.expires <= 0 ? null : cookie.expires })));
    expect(profile.hydratedCookies).toBe(3);
    const names = await fs.readdir(join(profile.directory, "localStorage"));
    expect(names).toEqual([nativeStorageFilename(origin)]);
    expect(JSON.parse(await fs.readFile(join(profile.directory, "localStorage", names[0]), "utf8"))).toEqual({ origin, entries: Object.entries(vault.localStorageByOrigin[origin]).sort(([a], [b]) => a.localeCompare(b)) });
    const raw = await fs.readFile(join(profile.directory, "cookies.json"), "utf8");
    expect(raw).not.toContain("secret-other"); expect(raw).not.toContain("wrong-path"); expect(raw).not.toContain('"expired"');
    expect((await fs.stat(profile.directory)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(join(profile.directory, "cookies.json"))).mode & 0o777).toBe(0o600);
  });

  it("never seeds a different audience or a restarted guest from the same bot's profile", async () => {
    const first = await prepare(); expect(first.hydratedCookies).toBe(3);
    for (const session of ["other-audience", "guest-restarted"]) {
      const profile = await prepare({ ...scope, session, threadId: `thread-${session}`, connectionId: `connection-${session}` });
      expect(await cookies(profile)).toEqual([]);
      const names = await fs.readdir(join(profile.directory, "localStorage"));
      expect(JSON.parse(await fs.readFile(join(profile.directory, "localStorage", names[0]), "utf8")).entries).toEqual([]);
    }
  });

  it("supports an owned 0755 app data root while retaining private profile/store entries", async () => {
    await fs.chmod(dataDir, 0o755);
    const profile = await prepare();
    expect((await fs.stat(dataDir)).mode & 0o777).toBe(0o755);
    expect((await fs.stat(profile.directory)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(join(dataDir, "auth-vault"))).mode & 0o777).toBe(0o700);
    expect((await fs.stat(join(profile.directory, "cookies.json"))).mode & 0o777).toBe(0o600);
  });
  it("refuses a symbolic-link data root before reading or seeding native credentials", async () => {
    const alias = join(directory, "data-alias"); await fs.symlink(dataDir, alias);
    await expect(prepare({ ...scope, dataDir: alias })).rejects.toMatchObject({ code: "PRIVATE" });
  });
  it.each([0o775, 0o777])("refuses a data root writable by another user (%o)", async mode => {
    await fs.chmod(dataDir, mode);
    await expect(prepare()).rejects.toMatchObject({ code: "PRIVATE" });
  });

  it("creates an empty private bootstrap without reading or copying the existing authentication Vault", async () => {
    const profile = await prepareEmptyNativeProfile(scope, tools, scope.assertCurrent);
    try {
      await profile.verifyEmpty(scope.assertCurrent);
      expect(JSON.parse(await fs.readFile(join(profile.directory, "cookies.json"), "utf8"))).toEqual([]);
      expect(await fs.readdir(join(profile.directory, "localStorage"))).toEqual([]);
      expect((await fs.stat(profile.directory)).mode & 0o777).toBe(0o700);
      expect((await fs.stat(join(profile.directory, "cookies.json"))).mode & 0o777).toBe(0o600);
      await fs.writeFile(join(profile.directory, "cookies.json"), JSON.stringify([{ name: "foreign" }]), { mode: 0o600 });
      await expect(profile.verifyEmpty(scope.assertCurrent)).rejects.toMatchObject({ code: "MISMATCH" });
    } finally { await profile.close(); }
  });

  it("closes both bootstrap descriptors even when one close reports a failure", async () => {
    const open = fs.open; let root: fs.FileHandle | undefined;
    vi.spyOn(fs, "open").mockImplementation(async (name, ...options) => {
      const handle = await open(name, ...options);
      if (String(name) === dataDir) root = handle;
      if (/\/empty-[a-f0-9-]{36}$/.test(String(name))) {
        const close = handle.close.bind(handle);
        handle.close = async () => { await close(); throw new Error("fixture descriptor close failure"); };
      }
      return handle;
    });
    const profile = await prepareEmptyNativeProfile(scope, tools, scope.assertCurrent);
    await expect(profile.close()).rejects.toMatchObject({ code: "UNCERTAIN" });
    expect(root).toBeDefined(); await expect(root!.stat()).rejects.toMatchObject({ code: "EBADF" });
    await profile.close();
  });

  it("purges discoverable plaintext and interrupted backups after restart only for the requested bot/session", async () => {
    const first = await prepare(), second = await prepare({ ...scope, session: "other-audience", connectionId: "other-generation" });
    const foreign = await prepare({ ...scope, botId: "other-bot", connectionId: "foreign-generation" });
    expect((await fs.stat(nativeAuthBotDirectory(dataDir, scope.botId))).mode & 0o777).toBe(0o700);
    expect((await fs.stat(nativeAuthSessionDirectory(dataDir, scope.botId, scope.session))).mode & 0o777).toBe(0o700);
    const backup = `${first.directory}.backup-${randomUUID()}`;
    await fs.mkdir(backup, { mode: 0o700 }); await fs.writeFile(join(backup, "cookies.json"), "[]", { mode: 0o600 });
    const anonymous = join(dataDir, `native-auth-${"a".repeat(64)}-${randomUUID()}`); await fs.mkdir(anonymous, { mode: 0o700 });
    await fs.writeFile(join(anonymous, "legacy-plaintext"), "unattributable", { mode: 0o600 });
    for (const profile of handles) await profile.close(); handles = [];
    const retire = vi.fn(async () => {});
    await purgeNativeAuthProfiles(dataDir, scope.botId, scope.session, scope.assertCurrent, retire);
    await expect(fs.stat(first.directory)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.stat(backup)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await fs.stat(second.directory)).isDirectory()).toBe(true); expect((await fs.stat(foreign.directory)).isDirectory()).toBe(true);
    await purgeNativeAuthProfiles(dataDir, scope.botId, undefined, scope.assertCurrent, retire);
    await expect(fs.stat(nativeAuthBotDirectory(dataDir, scope.botId))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await fs.stat(foreign.directory)).isDirectory()).toBe(true);
    expect(await fs.readFile(join(anonymous, "legacy-plaintext"), "utf8")).toBe("unattributable");
  });

  it("keeps an inherited lifetime lock after the server's descriptors close and refuses an unknown live owner", async () => {
    const profile = await prepare();
    const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: ["ignore", "ignore", "ignore", profile.lockFd] });
    await new Promise<void>((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
    try {
      const childLock = await fs.stat(`/proc/${child.pid}/fd/3`), named = await fs.stat(`${profile.directory}.lock`);
      expect([childLock.dev, childLock.ino]).toEqual([named.dev, named.ino]);
      await profile.close(); handles = [];
      const probe = await fs.open(`${profile.directory}.lock`, "r+");
      try { expect(await claimNativeProfileLock(probe.fd, scope.assertCurrent)).toBe(false); } finally { await probe.close(); }
      const retire = vi.fn(async () => {});
      await expect(purgeNativeAuthProfiles(dataDir, scope.botId, scope.session, scope.assertCurrent, retire)).rejects.toThrow(/unknown live lifetime owner/);
      expect(retire).not.toHaveBeenCalled(); expect((await fs.stat(profile.directory)).isDirectory()).toBe(true);
    } finally {
      const exited = new Promise<void>(resolve => { if (child.exitCode !== null || child.signalCode !== null) resolve(); else child.once("exit", () => resolve()); });
      child.kill("SIGKILL"); await exited;
    }
    await purgeNativeAuthProfiles(dataDir, scope.botId, scope.session, scope.assertCurrent, async () => {});
    await expect(fs.stat(profile.directory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("removes a partial process record only after its independent lifetime lock proves no live holder", async () => {
    const profile = await prepare(); await profile.close(); handles = [];
    await fs.writeFile(`${profile.directory}.owner`, '{"pid":', { mode: 0o600 });
    const retire = vi.fn(async (_directory: string, owner: unknown) => { expect(owner).toBeUndefined(); });
    await purgeNativeAuthProfiles(dataDir, scope.botId, scope.session, scope.assertCurrent, retire);
    expect(retire).toHaveBeenCalledOnce(); await expect(fs.stat(profile.directory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["symlink", "replaced-lock", "unknown-entry", "foreign-owner", "stale"])("preserves plaintext when scoped cold purge encounters %s", async kind => {
    const profile = await prepare(), before = await fs.readFile(join(profile.directory, "cookies.json")); await profile.close(); handles = [];
    const outside = join(directory, "outside"); await fs.writeFile(outside, "retained-outside", { mode: 0o600 });
    if (kind === "symlink") { await fs.unlink(`${profile.directory}.lock`); await fs.symlink(outside, `${profile.directory}.lock`); }
    if (kind === "replaced-lock") { const record = await fs.readFile(`${profile.directory}.lock`); await fs.rename(`${profile.directory}.lock`, `${profile.directory}.retained-lock`); await fs.writeFile(`${profile.directory}.lock`, record, { mode: 0o600 }); await fs.unlink(`${profile.directory}.retained-lock`); }
    if (kind === "unknown-entry") await fs.writeFile(join(nativeAuthSessionDirectory(dataDir, scope.botId, scope.session), "unrelated"), "retained", { mode: 0o600 });
    const uid = process.getuid!(); if (kind === "foreign-owner") vi.spyOn(process, "getuid").mockReturnValue(uid + 1);
    if (kind === "stale") valid = false;
    await expect(purgeNativeAuthProfiles(dataDir, scope.botId, scope.session, scope.assertCurrent, async () => {})).rejects.toThrow();
    vi.restoreAllMocks(); expect(await fs.readFile(join(profile.directory, "cookies.json"))).toEqual(before);
    expect(await fs.readFile(outside, "utf8")).toBe("retained-outside");
  });

  it("uses the actual pinned native FNV filename format and rejects noncanonical origins", () => {
    expect(nativeStorageFilename("http://127.0.0.1:12345")).toBe("http___127.0.0.1_12345-906dfb20edabab99.json");
    for (const value of ["https://EXAMPLE.com", "https://example.com/", "https://example.com/path", "file:///private", "https://user:secret@example.com"]) expect(() => nativeStorageFilename(value)).toThrow();
  });

  it("removes only the new root's inherited default/access ACL before native descendants exist", async () => {
    await runFile(tools.setfacl, ["--default", "--modify", "u::rwx,g::rwx,o::rwx", "--", dataDir]);
    const before = await runFile(tools.getfacl, ["--omit-header", "--", dataDir]); expect(before.stdout).toContain("default:");
    const profile = await prepare();
    const acl = await runFile(tools.getfacl, ["--omit-header", "--", profile.directory]); expect(acl.stdout).not.toContain("default:");
    const inherited = join(profile.directory, "native-write"); await fs.writeFile(inherited, "private", { mode: 0o600 });
    expect((await fs.stat(inherited)).mode & 0o777).toBe(0o600); await fs.unlink(inherited);
    expect((await runFile(tools.getfacl, ["--omit-header", "--", dataDir])).stdout).toBe(before.stdout);
  });

  it("verifies a real fresh atomic cookie replacement, preserves full origin state and removes successful backup", async () => {
    const profile = await prepare(), file = join(profile.directory, "cookies.json"), before = await fs.stat(file);
    await flush(profile, writer(profile));
    expect((await fs.stat(file)).ino).not.toBe(before.ino); expect(profileEntriesSync().filter((name) => name.includes(".backup-"))).toEqual([]);
    expect(await cookies(profile)).toEqual(vault.cookies.slice(0, 3).map((cookie) => ({ ...cookie, expires: cookie.expires <= 0 ? null : cookie.expires })));
  });

  it("rejects false success on unchanged inode, preserves exact private backup and forbids any replay", async () => {
    const profile = await prepare(), raw = await fs.readFile(join(profile.directory, "cookies.json")); let calls = 0;
    const client = writer(profile, async () => { calls++; });
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "UNCERTAIN" });
    expect(calls).toBe(1); expect(await fs.readFile(join(profile.directory, "cookies.json"))).toEqual(raw);
    const backups = profileEntriesSync().filter((name) => name.includes(".backup-")); expect(backups).toHaveLength(1);
    expect(await fs.readFile(join(dataDir, backups[0], "cookies.json"))).toEqual(raw);
    expect((await fs.stat(join(dataDir, backups[0], "cookies.json"))).mode & 0o777).toBe(0o600);
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "STALE" }); expect(calls).toBe(1);
  });

  it.each(["value", "domain", "path", "httpOnly", "secure", "sameSite", "hostOnly", "expires"])("rejects a fresh persisted cookie with changed %s", async (field) => {
    const profile = await prepare();
    const client = writer(profile, async (value) => {
      value[1][field] = { value: "different", domain: ".evil.example", path: "/", httpOnly: true, secure: false, sameSite: "Lax", hostOnly: true, expires: 4202444800 }[field];
      const temporary = join(profile.directory, "cookies.pending"); await fs.writeFile(temporary, JSON.stringify(value), { mode: 0o600 }); await fs.rename(temporary, join(profile.directory, "cookies.json"));
    });
    await expect(flush(profile, client)).rejects.toThrow();
  });

  it.each(["wrong-origin", "duplicate-key", "wrong-filename", "missing-hostOnly", "unexpected-file", "symlink", "hardlink", "nonprivate"])("refuses %s before native flush dispatch", async (scenario) => {
    const profile = await prepare(), cookieFile = join(profile.directory, "cookies.json"), store = join(profile.directory, "localStorage", nativeStorageFilename(origin));
    if (scenario === "wrong-origin") await fs.writeFile(store, JSON.stringify({ origin: "https://evil.example", entries: [] }));
    if (scenario === "duplicate-key") await fs.writeFile(store, JSON.stringify({ origin, entries: [["token", "a"], ["token", "b"]] }));
    if (scenario === "wrong-filename") await fs.rename(store, join(profile.directory, "localStorage", "different.json"));
    if (scenario === "missing-hostOnly") { const value = await cookies(profile); delete value[0].hostOnly; await fs.writeFile(cookieFile, JSON.stringify(value)); }
    if (scenario === "unexpected-file") await fs.writeFile(join(profile.directory, "unowned"), "private", { mode: 0o600 });
    if (scenario === "symlink") { await fs.unlink(cookieFile); await fs.symlink(join(directory, "other"), cookieFile); }
    if (scenario === "hardlink") await fs.link(cookieFile, join(directory, "other"));
    if (scenario === "nonprivate") await fs.chmod(cookieFile, 0o644);
    let dispatched = false; const client = writer(profile, async () => { dispatched = true; });
    await expect(flush(profile, client)).rejects.toThrow(); expect(dispatched).toBe(false);
  });

  it("checks live scope and connection before work and around native await; revoked results cannot pass", async () => {
    const profile = await prepare();
    await expect(flush(profile, { ...writer(profile), connectionId: "other-generation" })).rejects.toMatchObject({ code: "STALE" });
    await expect(flush(profile, { ...writer(profile), profileDirectory: dataDir })).rejects.toMatchObject({ code: "STALE" });
    const client = writer(profile, async () => { valid = false; });
    await expect(flush(profile, client)).rejects.toThrow();
    valid = true; await expect(flush(profile, client)).rejects.toMatchObject({ code: "STALE" });
  });

  it("rejects an asynchronous scope validator before creating any native profile", async () => {
    await expect(prepare({ ...scope, assertCurrent: (() => Promise.resolve()) as () => void })).rejects.toMatchObject({ code: "STALE" });
    expect(profileEntriesSync().filter((name) => name.startsWith("native-auth-"))).toEqual([]);
  });

  it.each(["botId", "session", "threadId", "guestId", "connectionId", "dataDir"].flatMap((field) =>
    [undefined, null, 7].map((value) => ({ field, value }))))("refuses non-string $field=$value before creating plaintext", async ({ field, value }) => {
    await expect(prepare({ ...scope, [field]: value })).rejects.toMatchObject({ code: "INVALID", message: "Invalid native profile authority." });
    expect(profileEntriesSync().filter((name) => name.startsWith("native-auth-"))).toEqual([]);
  });

  it("captures the authorized scope without trusting later mutable field/method substitutions", async () => {
    const profile = await prepare(); Object.assign(scope, { botId: "other", assertCurrent() {} }); valid = false;
    await expect(flush(profile, writer(profile))).rejects.toMatchObject({ code: "STALE", message: "Native profile authority is no longer current." });
  });

  it("copies the encryption key before the first authority callback can mutate the input buffer", async () => {
    const original = Buffer.from(key); let mutated = false;
    const profile = await prepare({ ...scope, assertCurrent() { scope.assertCurrent(); if (!mutated) { mutated = true; key.fill(0); } } });
    expect(mutated).toBe(true); expect(key.equals(original)).toBe(false); expect(profile.hydratedCookies).toBe(3);
    expect(await cookies(profile)).toEqual(vault.cookies.slice(0, 3).map((cookie) => ({ ...cookie, expires: cookie.expires <= 0 ? null : cookie.expires })));
  });

  it("never treats corrupt or unavailable Vault state as empty, and rejects missing tools without leaving partial plaintext", async () => {
    const file = await encryptedVaultFile();
    const original = await fs.readFile(file); await fs.writeFile(file, Buffer.alloc(31));
    await expect(prepare()).rejects.toThrow(); expect(profileEntriesSync().filter((name) => name.startsWith("native-auth-"))).toEqual([]);
    await fs.writeFile(file, original);
    await expect(prepareNativeAuthProfile(scope, key, target, { ...tools, setfacl: "/does-not-exist" }, scope.assertCurrent.bind(scope))).rejects.toThrow();
    expect(profileEntriesSync().filter((name) => name.startsWith("native-auth-"))).toEqual([]);
  });

  it("keeps separate bot/session/connection profiles unique and excludes secure cookies from HTTP", async () => {
    const first = await prepare(), second = await prepare({ ...scope, connectionId: "generation-2" }), otherBot = await prepare({ ...scope, botId: "recipient-B" });
    expect(new Set([first.directory, second.directory, otherBot.directory]).size).toBe(3); expect(await cookies(otherBot)).toEqual([]);
    const http = await prepare(scope, "http://login.example.com/account/read"); expect(await cookies(http)).toEqual([]);
    expect(JSON.parse(await fs.readFile(join(http.directory, "localStorage", nativeStorageFilename("http://login.example.com")), "utf8"))).toEqual({ origin: "http://login.example.com", entries: [] });
  });

  it("distinguishes definite native refusal and uncertain transport rejection without retrying either", async () => {
    const profile = await prepare(); let count = 0;
    let active = true;
    const client: NativeStateFlush = { connectionId: scope.connectionId, profileDirectory: profile.directory, assertCurrent() { scope.assertCurrent(); if (!active) throw new Error("closed"); }, invalidateOwned() { active = false; }, async call() { if (!active) throw new Error("closed"); count++; return { isError: true, content: [{ type: "text", text: "secret-refusal-detail" }] }; } };
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "REFUSED", message: "Native profile flush was refused." });
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "STALE" }); expect(count).toBe(1);
    const another = await prepare(), broken: NativeStateFlush = { ...client, profileDirectory: another.directory, async call() { throw new Error("secret-transport-detail"); } };
    await expect(flush(another, broken)).rejects.toMatchObject({ code: "UNCERTAIN", message: "Native profile flush outcome is uncertain; replay is forbidden." });
  });

  it.each([
    ["null", null], ["undefined", undefined], ["boolean", true], ["number", 1], ["string", "private invalid acknowledgement"],
    ["array", []], ["result-array", [success]], ["missing-content", {}], ["null-content", { content: null }],
    ["invalid-error-type", { isError: "true", content: success.content }], ["invalid-error-number", { isError: 1, content: success.content }],
    ["malformed-refusal", { isError: true, content: null }], ["malformed-refusal-text", { isError: true, content: [{ type: "text", text: 4 }] }],
    ["invalid-content", { isError: false, content: "private invalid content" }], ["empty-success", { isError: false, content: [] }],
    ["wrong-success", { isError: false, content: [{ type: "text", text: "private wrong acknowledgement" }] }],
    ["unexpected-image", { content: [{ type: "image", data: "AA==", mimeType: "image/png" }] }],
  ])("invalidates the original generation for malformed %s after dispatch", async (_name, result) => {
    const profile = await prepare(), base = writer(profile), before = await fs.readFile(join(profile.directory, "cookies.json")); let calls = 0, invalidations = 0;
    const encryptedFile = await encryptedVaultFile(), encrypted = await fs.readFile(encryptedFile);
    const client: NativeStateFlush = { ...base, async call() { base.assertCurrent(); calls++; return result; }, invalidateOwned() { invalidations++; return base.invalidateOwned(); } };
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "UNCERTAIN", message: "Native profile flush returned an unsupported acknowledgement." });
    expect(calls).toBe(1); expect(invalidations).toBe(1);
    await expect(client.call("browser_set_storage_state", { state: {} })).rejects.toThrow("closed native generation");
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "STALE" }); expect(calls).toBe(1); expect(invalidations).toBe(1);
    const backup = profileEntriesSync().find((name) => name.includes(".backup-"))!;
    expect(await fs.readFile(join(dataDir, backup, "cookies.json"))).toEqual(before); expect(await fs.readFile(encryptedFile)).toEqual(encrypted);
  });

  it.each([[], [{ type: "text", text: "private definite refusal" }]])("keeps valid explicit refusals distinct from uncertain acknowledgements %#", async (...content) => {
    const profile = await prepare(), base = writer(profile); let calls = 0, invalidations = 0;
    const client: NativeStateFlush = { ...base, async call() { calls++; return { isError: true, content }; }, invalidateOwned() { invalidations++; return base.invalidateOwned(); } };
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "REFUSED", message: "Native profile flush was refused." });
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "STALE" }); expect(calls).toBe(1); expect(invalidations).toBe(0);
  });

  it("refuses concurrent verification and close during a dispatched flush", async () => {
    const profile = await prepare(); let complete!: () => void, dispatched!: () => void;
    const admitted = new Promise<void>((resolve) => { dispatched = resolve; }), pending = new Promise<void>((resolve) => { complete = resolve; });
    const client = writer(profile, async () => { dispatched(); await pending; });
    const first = flush(profile, client); await admitted;
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "STALE" }); await expect(profile.close()).rejects.toMatchObject({ code: "STALE" });
    complete(); await expect(first).rejects.toMatchObject({ code: "UNCERTAIN" });
  });

  it("invalidates pending and future calls on a real timeout and prevents late writes", async () => {
    const profile = await prepare(), file = join(profile.directory, "cookies.json"), before = await fs.readFile(file);
    let active = true, dispatches = 0, invalidations = 0, finish!: () => void, rejectPending!: (reason: Error) => void;
    const client: NativeStateFlush = { connectionId: scope.connectionId, profileDirectory: profile.directory, timeoutMs: 1000,
      assertCurrent() { if (!active) throw new Error("private closed reason"); },
      call() {
        if (!active) return Promise.reject(new Error("closed generation")); dispatches++;
        return new Promise((resolve, reject) => { rejectPending = reject; finish = () => { if (active) resolve(success); }; });
      },
      invalidateOwned() { active = false; invalidations++; rejectPending(new Error("closed pending request")); },
    };
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "UNCERTAIN" });
    finish(); await expect(client.call("browser_set_storage_state", { state: {} })).rejects.toThrow("closed generation");
    expect(dispatches).toBe(1); expect(invalidations).toBe(1); expect(await fs.readFile(file)).toEqual(before);
  });

  it("sanitizes an invalidation failure and leaves recovery state instead of replaying", async () => {
    const profile = await prepare(), base = writer(profile, async () => {});
    const client: NativeStateFlush = { ...base, invalidateOwned() { throw new Error("secret teardown details"); } };
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "UNCERTAIN", message: "Native profile generation invalidation did not complete; recovery is required." });
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "STALE" });
    expect(profileEntriesSync().filter((name) => name.includes(".backup-"))).toHaveLength(1);
  });

  it("cleans an exclusively owned root when authorization is canceled immediately after mkdir", async () => {
    const canceled = { ...scope, assertCurrent() { if (profileEntriesSync().some((name) => name.startsWith("native-auth-"))) throw new Error("secret claim revoked"); } };
    await expect(prepare(canceled)).rejects.toMatchObject({ code: "STALE", message: "Native profile authority is no longer current." });
    expect(profileEntriesSync().filter((name) => name.startsWith("native-auth-"))).toEqual([]);
  });

  it("cleans a partial private backup if admission is revoked before native dispatch", async () => {
    const canceled = { ...scope, assertCurrent() { if (profileEntriesSync().some((name) => name.includes(".backup-"))) throw new Error("secret revoked claim"); } };
    const profile = await prepare(canceled); let calls = 0;
    await expect(flush(profile, writer(profile, async () => { calls++; }))).rejects.toMatchObject({ code: "STALE" });
    expect(calls).toBe(0); expect(profileEntriesSync().filter((name) => name.includes(".backup-"))).toEqual([]);
  });

  it("cleans only its original empty storage root when admission expires immediately after storage mkdir", async () => {
    const canceled = { ...scope, assertCurrent() {
      const profile = profileEntriesSync().find((name) => name.startsWith("native-auth-"));
      if (profile && existsSync(join(dataDir, profile, "localStorage"))) throw new Error("private canceled authority");
    } };
    await expect(prepare(canceled)).rejects.toMatchObject({ code: "STALE" });
    expect(profileEntriesSync().filter((name) => name.startsWith("native-auth-"))).toEqual([]);
  });

  it.each(["profile", "storage"])("refuses a replaced %s directory without touching its replacement", async (which) => {
    const profile = await prepare();
    const original = which === "profile" ? profile.directory : join(profile.directory, "localStorage");
    await fs.rename(original, join(directory, `original-${which}`)); await fs.mkdir(original, { mode: 0o700 });
    await fs.writeFile(join(original, "sentinel"), "unrelated replacement", { mode: 0o600 });
    await expect(flush(profile, writer(profile))).rejects.toMatchObject({ code: "STALE" });
    expect(await fs.readFile(join(original, "sentinel"), "utf8")).toBe("unrelated replacement");
  });

  it("requires a valid encryption key and refuses a writable data root before creating plaintext", async () => {
    await expect(prepareNativeAuthProfile(scope, Buffer.alloc(31), target, tools, scope.assertCurrent.bind(scope))).rejects.toThrow();
    await fs.chmod(dataDir, 0o777); await expect(prepare()).rejects.toMatchObject({ code: "PRIVATE" });
    expect(profileEntriesSync().filter((name) => name.startsWith("native-auth-"))).toEqual([]);
  });

  it("keeps a captured native receiver and invalidation method after caller mutation", async () => {
    const profile = await prepare(); let invoked = 0, invalidated = 0;
    const base = writer(profile, async () => { invoked++; });
    const client: NativeStateFlush & { receiver: string } = { ...base, receiver: "original", async call(name, args) {
      expect(this.receiver).toBe("original");
      Object.assign(this, { call() { throw new Error("replacement method"); }, invalidateOwned() { throw new Error("replacement cleanup"); } });
      return base.call(name, args);
    }, invalidateOwned() { expect(this.receiver).toBe("original"); invalidated++; base.invalidateOwned(); } };
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "UNCERTAIN" }); expect(invoked).toBe(1); expect(invalidated).toBe(1);
  });

  it("keeps the first valid native methods across healthy flushes on the same client object", async () => {
    const profile = await prepare(), base = writer(profile); let originals = 0, substituted = 0, originalChecks = 0, originalAborts = 0;
    const client = { ...base, receiver: "original", async call(name: "browser_set_storage_state", args: { state: Record<string, never> }) {
      expect(this.receiver).toBe("original"); originals++; return base.call(name, args);
    }, assertCurrent() { expect(this.receiver).toBe("original"); originalChecks++; base.assertCurrent(); }, invalidateOwned() { originalAborts++; return base.invalidateOwned(); } };
    await flush(profile, client);
    Object.assign(client, { call() { substituted++; throw new Error("rebound transport"); }, assertCurrent() { substituted++; throw new Error("rebound authority"); }, invalidateOwned() { substituted++; throw new Error("rebound cleanup"); } });
    await flush(profile, client);
    expect(originals).toBe(2); expect(substituted).toBe(0); expect(originalChecks).toBeGreaterThan(1); expect(originalAborts).toBe(0);
    Object.assign(client, { connectionId: "other-generation" });
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "STALE" }); expect(originals).toBe(2); expect(substituted).toBe(0);
  });

  it("replaces expired caller authority without replacing the physical channel or its captured methods", async () => {
    let prepareTurn = true, firstTurn = true, secondTurn = true;
    const profile = await prepareNativeAuthProfile(scope, key, target, tools, () => { if (!prepareTurn) throw new Error("expired prepare turn"); }); handles.push(profile);
    prepareTurn = false;
    const client = writer(profile), first = () => { if (!firstTurn) throw new Error("expired first turn"); };
    await profile.flushAndVerify(client, first); firstTurn = false;
    await expect(profile.flushAndVerify(client, first)).rejects.toMatchObject({ code: "STALE" });
    await profile.flushAndVerify(client, () => { if (!secondTurn) throw new Error("expired second turn"); });
    secondTurn = false;
    valid = false;
    await expect(profile.flushAndVerify(client, () => {})).rejects.toMatchObject({ code: "STALE" });
  });

  it("does not let a refused caller bind the profile to an unadmitted client", async () => {
    const profile = await prepare(); let dispatches = 0;
    const rejected = writer(profile, async () => { dispatches++; });
    await expect(profile.flushAndVerify(rejected, () => { throw new Error("revoked caller"); })).rejects.toMatchObject({ code: "STALE" });
    expect(dispatches).toBe(0);
    await profile.flushAndVerify(writer(profile), () => {});
  });

  it("checks fresh caller authority throughout backup I/O and permits a new operation after pre-dispatch revocation", async () => {
    const profile = await prepare(); let revoked = false, dispatches = 0;
    const base = writer(profile), client: NativeStateFlush = { ...base, async call(name, args) { dispatches++; return base.call(name, args); } };
    await expect(profile.flushAndVerify(client, () => {
      const backup = profileEntriesSync().find((name) => name.includes(".backup-"));
      if (backup && existsSync(join(dataDir, backup, "cookies.json"))) revoked = true;
      if (revoked) throw new Error("caller revoked during I/O");
    })).rejects.toMatchObject({ code: "STALE" });
    expect(revoked).toBe(true); expect(dispatches).toBe(0);
    expect(profileEntriesSync().filter((name) => name.includes(".backup-"))).toEqual([]);
    await profile.flushAndVerify(client, () => {}); expect(dispatches).toBe(1);
  });

  it("invalidates the owned physical generation when only the fresh caller is revoked after dispatch", async () => {
    const profile = await prepare(); let caller = true, aborted = 0, dispatches = 0;
    const base = writer(profile), client: NativeStateFlush = { ...base, async call(name, args) { dispatches++; const result = await base.call(name, args); caller = false; return result; }, invalidateOwned() { aborted++; base.invalidateOwned(); } };
    await expect(profile.flushAndVerify(client, () => { if (!caller) throw new Error("revoked caller"); })).rejects.toMatchObject({ code: "STALE" });
    expect(aborted).toBe(1); expect(dispatches).toBe(1);
    await expect(profile.flushAndVerify(client, () => {})).rejects.toMatchObject({ code: "STALE" }); expect(dispatches).toBe(1);
  });

  it("rejects stale physical generations even with fresh caller authority", async () => {
    let generation = "physical-1";
    const original = { ...scope, assertCurrent() { scope.assertCurrent(); if (generation !== "physical-1") throw new Error("new physical generation"); } };
    const profile = await prepare(original); const client = writer(profile);
    await profile.flushAndVerify(client, () => {}); generation = "physical-2";
    await expect(profile.flushAndVerify(client, () => {})).rejects.toMatchObject({ code: "STALE" });
  });

  it("requires synchronous operation authority for prepare and every flush", async () => {
    const asynchronous = (() => Promise.resolve()) as () => void;
    await expect(prepareNativeAuthProfile(scope, key, target, tools, asynchronous)).rejects.toMatchObject({ code: "STALE" });
    expect(profileEntriesSync().filter((name) => name.startsWith("native-auth-"))).toEqual([]);
    await expect(prepareNativeAuthProfile(scope, key, target, tools, undefined as unknown as () => void)).rejects.toMatchObject({ code: "INVALID" });
    const profile = await prepare(), client = writer(profile);
    await expect(profile.flushAndVerify(client, asynchronous)).rejects.toMatchObject({ code: "STALE" });
    await expect(profile.flushAndVerify(client, undefined as unknown as () => void)).rejects.toMatchObject({ code: "INVALID" });
    await profile.flushAndVerify(client, () => {});
  });

  it("requires escalation when the native flush drops a required full cookie tuple", async () => {
    const profile = await prepare();
    await expect(flush(profile, writer(profile, async (value) => {
      value.splice(1, 1); const pending = join(profile.directory, "cookies.pending");
      await fs.writeFile(pending, JSON.stringify(value), { mode: 0o600 }); await fs.rename(pending, join(profile.directory, "cookies.json"));
    }))).rejects.toMatchObject({ code: "MISMATCH", requiresEscalation: true });
  });

  it("accepts Obscura 0.2.8 domain-dot canonicalization while retaining explicit domain scope", async () => {
    const profile = await prepare();
    await flush(profile, writer(profile, async (value) => {
      for (const cookie of value) cookie.domain = (cookie.domain as string).replace(/^\./, "");
      const pending = join(profile.directory, "cookies.pending");
      await fs.writeFile(pending, JSON.stringify(value), { mode: 0o600 }); await fs.rename(pending, join(profile.directory, "cookies.json"));
    }));
    expect((await cookies(profile))[1].hostOnly).toBe(false);
  });

  it("accepts Obscura 0.2.8's effective Lax default for an omitted SameSite", async () => {
    delete vault.cookies[0].sameSite; await saveEncryptedVault(dataDir, scope.botId, key, vault, scope.session);
    const profile = await prepare();
    await flush(profile, writer(profile, async (value) => {
      value[0].sameSite = "Lax"; const pending = join(profile.directory, "cookies.pending");
      await fs.writeFile(pending, JSON.stringify(value), { mode: 0o600 }); await fs.rename(pending, join(profile.directory, "cookies.json"));
    }));
  });

  it("does not let inferred host-only normalization hide a false persisted flag on a dotless domain", async () => {
    const profile = await prepare();
    await expect(flush(profile, writer(profile, async (value) => {
      value[0].hostOnly = false; const pending = join(profile.directory, "cookies.pending");
      await fs.writeFile(pending, JSON.stringify(value), { mode: 0o600 }); await fs.rename(pending, join(profile.directory, "cookies.json"));
    }))).rejects.toMatchObject({ code: "MISMATCH", requiresEscalation: true });
  });

  it("sanitizes malformed target and profile JSON without exposing credential text", async () => {
    await expect(prepare(scope, "secret-invalid-target")).rejects.toMatchObject({ code: "INVALID", message: "Native state requires a valid web target." });
    const profile = await prepare(); await fs.writeFile(join(profile.directory, "cookies.json"), "secret-invalid-cookie-json");
    await expect(flush(profile, writer(profile))).rejects.toMatchObject({ code: "INVALID", message: "Native profile returned invalid JSON." });
  });

  it.each(["symlink", "directory"])("refuses initial storage %s replacement without writing or deleting unrelated state", async (replacement) => {
    const outside = join(directory, "unrelated-initial"), retained = join(directory, "original-initial");
    await fs.mkdir(outside, { mode: 0o700 }); const sentinel = join(outside, "sentinel"); await fs.writeFile(sentinel, "unrelated private sentinel", { mode: 0o600 });
    const originalSentinel = await fs.stat(sentinel), encryptedFile = await encryptedVaultFile(), encrypted = await fs.readFile(encryptedFile);
    let replaced = false, unrelatedPath = outside;
    const guarded = { ...scope, assertCurrent() {
      scope.assertCurrent();
      if (replaced) return;
      const name = profileEntriesSync().find((name) => name.startsWith("native-auth-"));
      if (!name) return;
      const profile = join(dataDir, name), storage = join(profile, "localStorage");
      if (existsSync(join(profile, "cookies.json")) && existsSync(storage)) {
        replaced = true; renameSync(storage, retained);
        if (replacement === "symlink") symlinkSync(outside, storage);
        else { renameSync(outside, storage); unrelatedPath = storage; }
      }
    } };
    await expect(prepare(guarded)).rejects.toThrow(); expect(replaced).toBe(true);
    expect(await fs.readFile(join(unrelatedPath, "sentinel"), "utf8")).toBe("unrelated private sentinel");
    expect((await fs.stat(join(unrelatedPath, "sentinel"))).ino).toBe(originalSentinel.ino);
    expect(existsSync(join(unrelatedPath, nativeStorageFilename(origin)))).toBe(false);
    expect(await fs.readFile(encryptedFile)).toEqual(encrypted);
  });

  it("never follows a replaced backup storage symlink to delete an unrelated origin file", async () => {
    const profile = await prepare(), outside = join(directory, "unrelated"); await fs.mkdir(outside, { mode: 0o700 });
    const filename = nativeStorageFilename(origin), sentinel = join(outside, filename); await fs.writeFile(sentinel, "unrelated private sentinel", { mode: 0o600 });
    const identity = await fs.stat(sentinel); let aborted = 0;
    const base = writer(profile, async (value) => {
      const backup = profileEntriesSync().find((name) => name.includes(".backup-"))!;
      const storage = join(dataDir, backup, "localStorage"); await fs.rename(storage, join(directory, "retained-backup-storage")); await fs.symlink(outside, storage);
      const pending = join(profile.directory, "cookies.pending"); await fs.writeFile(pending, JSON.stringify(value), { mode: 0o600 }); await fs.rename(pending, join(profile.directory, "cookies.json"));
    });
    const invalidate = base.invalidateOwned.bind(base); const client: NativeStateFlush = { ...base, invalidateOwned() { aborted++; return invalidate(); } };
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "STALE" });
    expect(await fs.readFile(sentinel, "utf8")).toBe("unrelated private sentinel");
    expect((await fs.stat(sentinel)).ino).toBe(identity.ino); expect(aborted).toBe(1);
    expect(await fs.readFile(join(directory, "retained-backup-storage", filename))).toEqual(await fs.readFile(join(profile.directory, "localStorage", filename)));
  });

  it.each(["root-symlink", "root-directory", "storage-directory"])("refuses replaced backup %s without deleting the unrelated sentinel", async (replacement) => {
    const profile = await prepare(), filename = nativeStorageFilename(origin); let aborted = 0, retained = "", sentinel = "", before: Awaited<ReturnType<typeof fs.stat>>;
    const base = writer(profile, async (value) => {
      const backup = join(dataDir, profileEntriesSync().find((name) => name.includes(".backup-"))!);
      const replaced = replacement === "storage-directory" ? join(backup, "localStorage") : backup;
      retained = join(directory, "retained-original"); await fs.rename(replaced, retained);
      const unrelated = replacement === "root-symlink" ? join(directory, "unrelated-root") : replaced;
      await fs.mkdir(unrelated, { mode: 0o700 });
      if (replacement === "root-symlink") await fs.symlink(unrelated, replaced);
      const storage = replacement === "storage-directory" ? unrelated : join(unrelated, "localStorage");
      if (replacement !== "storage-directory") await fs.mkdir(storage, { mode: 0o700 });
      sentinel = join(storage, filename); await fs.writeFile(sentinel, "unrelated private sentinel", { mode: 0o600 }); before = await fs.stat(sentinel);
      const pending = join(profile.directory, "cookies.pending"); await fs.writeFile(pending, JSON.stringify(value), { mode: 0o600 }); await fs.rename(pending, join(profile.directory, "cookies.json"));
    });
    const invalidate = base.invalidateOwned.bind(base); const client: NativeStateFlush = { ...base, invalidateOwned() { aborted++; return invalidate(); } };
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "STALE" });
    expect(await fs.readFile(sentinel, "utf8")).toBe("unrelated private sentinel"); expect((await fs.stat(sentinel)).ino).toBe(before!.ino); expect(aborted).toBe(1);
    const retainedOrigin = replacement === "storage-directory" ? join(retained, filename) : join(retained, "localStorage", filename);
    expect(await fs.readFile(retainedOrigin)).toEqual(await fs.readFile(join(profile.directory, "localStorage", filename)));
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "STALE" }); expect(aborted).toBe(1);
  });

  it.each(["cookies", "origin"])("preserves unrelated %s files swapped into the backup before cleanup", async (replacement) => {
    const profile = await prepare(), unrelated = join(directory, "unrelated-file"), retained = join(directory, "original-backup-file");
    await fs.writeFile(unrelated, "unrelated private sentinel", { mode: 0o600 }); const before = await fs.stat(unrelated); let replacementPath = "", aborted = 0;
    const base = writer(profile, async (value) => {
      const backup = join(dataDir, profileEntriesSync().find((name) => name.includes(".backup-"))!);
      replacementPath = replacement === "cookies" ? join(backup, "cookies.json") : join(backup, "localStorage", nativeStorageFilename(origin));
      await fs.rename(replacementPath, retained); await fs.rename(unrelated, replacementPath);
      const pending = join(profile.directory, "cookies.pending"); await fs.writeFile(pending, JSON.stringify(value), { mode: 0o600 }); await fs.rename(pending, join(profile.directory, "cookies.json"));
    });
    const client: NativeStateFlush = { ...base, invalidateOwned() { aborted++; return base.invalidateOwned(); } };
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "STALE" });
    expect(await fs.readFile(replacementPath, "utf8")).toBe("unrelated private sentinel"); expect((await fs.stat(replacementPath)).ino).toBe(before.ino); expect(aborted).toBe(1);
    const expected = replacement === "cookies" ? join(profile.directory, "cookies.json") : join(profile.directory, "localStorage", nativeStorageFilename(origin));
    expect(await fs.readFile(retained)).toEqual(await fs.readFile(expected));
  });

  it("expires the absolute budget during real backup I/O without dispatching native work", async () => {
    let armed = false, elapsed = 0, observedBackup = false, dispatches = 0;
    const realNow = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => realNow() + elapsed);
    const profile = await prepare({ ...scope, assertCurrent() {
      scope.assertCurrent();
      if (armed && !observedBackup) {
        const backup = profileEntriesSync().find((name) => name.includes(".backup-"));
        if (backup && existsSync(join(dataDir, backup, "cookies.json"))) { observedBackup = true; elapsed += 20_000; }
      }
    } });
    armed = true;
    const client: NativeStateFlush = { ...writer(profile, async () => { dispatches++; }), timeoutMs: 15_000 };
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "UNCERTAIN" });
    expect(observedBackup).toBe(true); expect(dispatches).toBe(0); expect(profileEntriesSync().filter((name) => name.includes(".backup-"))).toEqual([]);
  });

  it("refuses native dispatch when a synchronous admission validator consumes the remaining absolute budget", async () => {
    let elapsed = 0, expireOnNextScope = false, dispatches = 0, observedBackup = false;
    const realNow = performance.now.bind(performance); vi.spyOn(performance, "now").mockImplementation(() => realNow() + elapsed);
    const profile = await prepare({ ...scope, assertCurrent() {
      scope.assertCurrent();
      if (expireOnNextScope) { expireOnNextScope = false; elapsed += 20_000; }
    } });
    const base = writer(profile, async () => { dispatches++; });
    const client: NativeStateFlush = { ...base, assertCurrent() {
      base.assertCurrent();
      const backup = profileEntriesSync().find((name) => name.includes(".backup-"));
      if (backup && existsSync(join(dataDir, backup, "localStorage", nativeStorageFilename(origin)))) { observedBackup = true; expireOnNextScope = true; }
    } };
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "UNCERTAIN" });
    expect(observedBackup).toBe(true); expect(dispatches).toBe(0);
  });

  it("expires after a real native reply before accepting persisted state and aborts once without replay", async () => {
    const profile = await prepare(), raw = await fs.readFile(join(profile.directory, "cookies.json")); let elapsed = 0, calls = 0, aborted = 0;
    const realNow = performance.now.bind(performance); vi.spyOn(performance, "now").mockImplementation(() => realNow() + elapsed);
    const base = writer(profile, async (value) => {
      calls++; const pending = join(profile.directory, "cookies.pending");
      await fs.writeFile(pending, JSON.stringify(value), { mode: 0o600 }); await fs.rename(pending, join(profile.directory, "cookies.json")); elapsed += 20_000;
    });
    const invalidate = base.invalidateOwned.bind(base); const client: NativeStateFlush = { ...base, invalidateOwned() { aborted++; return invalidate(); } };
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "UNCERTAIN" });
    expect(calls).toBe(1); expect(aborted).toBe(1);
    const backup = profileEntriesSync().find((name) => name.includes(".backup-"))!;
    expect(await fs.readFile(join(dataDir, backup, "cookies.json"))).toEqual(raw);
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "STALE" }); expect(calls).toBe(1); expect(aborted).toBe(1);
  });

  it("treats an unacknowledged peer rejection carrying REFUSED as uncertain and aborts once", async () => {
    const profile = await prepare(); let calls = 0, aborted = 0;
    const base = writer(profile), client: NativeStateFlush = { ...base, async call() { calls++; throw new NativeProfileStateError("REFUSED", "untrusted peer rejection"); }, invalidateOwned() { aborted++; base.invalidateOwned(); } };
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "UNCERTAIN" });
    expect(calls).toBe(1); expect(aborted).toBe(1);
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "STALE" }); expect(calls).toBe(1);
  });

  it.each(["caller", "physical", "deadline", "close-error"])("rejects %s changes while final backup descriptor closes are pending", async (failure) => {
    const profile = await prepare(); let caller = true, elapsed = 0, calls = 0, aborted = 0, closed = 0, release!: () => void, started!: () => void;
    const blocked = new Promise<void>((resolve) => { started = resolve; }), resume = new Promise<void>((resolve) => { release = resolve; });
    const now = performance.now.bind(performance); vi.spyOn(performance, "now").mockImplementation(() => now() + elapsed);
    const open = fs.open;
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await open(...args), name = await fs.readlink(`/proc/self/fd/${handle.fd}`);
      if (name.includes(".backup-") && (await handle.stat()).isDirectory()) {
        const close = handle.close.bind(handle);
        handle.close = async () => { closed++; if (name.endsWith("/localStorage")) { started(); await resume; } await close(); if (failure === "close-error" && name.endsWith("/localStorage")) throw new Error("private close details"); };
      }
      return handle;
    });
    const base = writer(profile), client: NativeStateFlush = { ...base, async call(name, args) { calls++; return base.call(name, args); }, invalidateOwned() { aborted++; base.invalidateOwned(); } };
    const pending = profile.flushAndVerify(client, () => { if (!caller) throw new Error("revoked caller"); });
    const rejected = expect(pending).rejects.toMatchObject({ code: failure === "deadline" || failure === "close-error" ? "UNCERTAIN" : "STALE" });
    await blocked;
    if (failure === "caller") caller = false;
    if (failure === "physical") valid = false;
    if (failure === "deadline") elapsed += 20_000;
    release(); await rejected;
    expect(closed).toBe(2); expect(calls).toBe(1); expect(aborted).toBe(1);
    valid = true; caller = true;
    await expect(flush(profile, client)).rejects.toMatchObject({ code: "STALE" }); expect(calls).toBe(1);
  });

  it("does not change permissions on a directory swapped in before opening the backup", async () => {
    const profile = await prepare(), outside = join(directory, "foreign-backup"), retained = join(directory, "owned-backup");
    await fs.mkdir(outside, { mode: 0o750 }); await fs.writeFile(join(outside, "sentinel"), "unrelated", { mode: 0o600 });
    await runFile(tools.setfacl, ["--modify", "u:65534:r-x,m::r-x", "--", outside]);
    const original = (await runFile(tools.getfacl, ["--omit-header", "--numeric", "--", outside])).stdout;
    const open = fs.open; let replacement = "", calls = 0;
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      if (String(args[0]).includes(".backup-") && !replacement) { replacement = String(args[0]); await fs.rename(replacement, retained); await fs.rename(outside, replacement); }
      return open(...args);
    });
    await expect(flush(profile, writer(profile, async () => { calls++; }))).rejects.toThrow();
    expect(calls).toBe(0); expect((await fs.stat(replacement)).mode & 0o777).toBe(0o750);
    expect((await runFile(tools.getfacl, ["--omit-header", "--numeric", "--", replacement.replace("/proc/self/", `/proc/${process.pid}/`)])).stdout).toBe(original);
    expect(await fs.readFile(join(replacement, "sentinel"), "utf8")).toBe("unrelated");
  });

  it("does not write decrypted root A authentication into a root B replacement", async () => {
    const other = join(directory, "root-B"), retained = join(directory, "root-A"); await fs.mkdir(other, { mode: 0o700 });
    await saveEncryptedVault(other, scope.botId, key, { ...vault, cookies: vault.cookies.map((cookie) => ({ ...cookie, value: "root-B-only" })) }, scope.session);
    const open = fs.open; let rotated = false;
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await open(...args);
      if (String(args[0]).endsWith(".state.json.enc") && !rotated) {
        const read = handle.readFile.bind(handle);
        handle.readFile = (async (...readArgs: Parameters<typeof handle.readFile>) => { const bytes = await read(...readArgs); await fs.rename(dataDir, retained); await fs.rename(other, dataDir); rotated = true; return bytes; }) as typeof handle.readFile;
      }
      return handle;
    });
    const result = await prepare().then(() => undefined, (error: unknown) => error);
    expect(rotated).toBe(true); expect(profileEntriesSync().filter((name) => name.startsWith("native-auth-"))).toEqual([]);
    expect(result).toBeInstanceOf(Error);
  });

  it.each([false, true])("compares distinct Unicode storage keys by code unit after reordering, changed=%s", async (changed) => {
    vault.localStorageByOrigin[origin] = { "é": "composed", "e\u0301": "decomposed" }; await saveEncryptedVault(dataDir, scope.botId, key, vault, scope.session);
    const profile = await prepare(), file = join(profile.directory, "localStorage", nativeStorageFilename(origin)), base = writer(profile);
    const client: NativeStateFlush = { ...base, async call(name, args) {
      const value = JSON.parse(await fs.readFile(file, "utf8")); value.entries.reverse(); if (changed) value.entries[0][1] = "different";
      await fs.writeFile(file, JSON.stringify(value)); return base.call(name, args);
    } };
    if (changed) await expect(flush(profile, client)).rejects.toMatchObject({ code: "MISMATCH" });
    else await flush(profile, client);
  });
});
