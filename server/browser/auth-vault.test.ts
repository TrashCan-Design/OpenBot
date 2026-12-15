import { existsSync, readdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, symlink, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { exportFromQutebrowserCdp, hydrateObscuraForUrl, loadEncryptedVault, deleteBrowserAuthVault, deleteBrowserAuthVaultBot, ObscuraHydrationCdp, requiresEscalation, saveEncryptedVault, SHARED_BROWSER_UA, validateBrowserAuthVault, type BotAuthVault, type QutebrowserCdpClient, type QutebrowserExportScope, type VaultCookie } from "./auth-vault.ts";

const resolutionSchedule = vi.hoisted((): { before?: (path: unknown) => Promise<void> | undefined } => ({}));
const readSchedule = vi.hoisted((): { open?: (path: unknown, work: () => Promise<FileHandle>) => Promise<FileHandle> } => ({}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, open: new Proxy(actual.open, { apply(target, receiver, args) { return readSchedule.open ? readSchedule.open(args[0], () => Reflect.apply(target, receiver, args)) : Reflect.apply(target, receiver, args); } }), realpath: new Proxy(actual.realpath, {
    apply(target, receiver, args) {
      const barrier = resolutionSchedule.before?.(args[0]);
      return barrier ? barrier.then(() => Reflect.apply(target, receiver, args)) : Reflect.apply(target, receiver, args);
    },
  }) };
});

const roots: string[] = [];
afterEach(async () => { resolutionSchedule.before = undefined; readSchedule.open = undefined; await Promise.all(roots.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))); });
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "openbot-auth-vault-"));
  roots.push(directory);
  return { directory, key: randomBytes(32), botId: "bot-fixture" };
}
const cookie = (patch: Partial<VaultCookie> = {}): VaultCookie => ({ name: "session", value: "synthetic-secret", domain: "example.com", path: "/", expires: 0, secure: true, httpOnly: true, ...patch });
const vault = (patch: Partial<BotAuthVault> = {}): BotAuthVault => ({ version: 1, updatedAt: 1, cookies: [cookie()], localStorageByOrigin: {}, ...patch });
async function vaultPath(directory: string): Promise<string> {
  const root = join(directory, "auth-vault"), entries = await readdir(root);
  const direct = entries.find(name => name.endsWith(".enc"));
  if (direct) return join(root, direct);
  const scoped = join(root, entries.find(name => name.startsWith("native-"))!);
  return join(scoped, (await readdir(scoped)).find(name => name.endsWith(".enc"))!);
}
function vaultEntryNames(directory: string): string[] {
  const root = join(directory, "auth-vault");
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => entry.isDirectory() && entry.name.startsWith("native-") ? readdirSync(join(root, entry.name)).map(name => `${entry.name}/${name}`) : [entry.name]);
}
type Call = { method: string; params: Record<string, unknown>; sessionId?: string };
type Tab = { id: string; url: string; entries: Record<string, string>; unreadable?: boolean; browserContextId?: string };
function qute(cookies: unknown[] = [cookie()], tabs: Tab[] = []) {
  const calls: Call[] = [];
  const client: QutebrowserCdpClient = { send: async (method, params = {}, sessionId) => {
    calls.push({ method, params, sessionId });
    if (method === "Network.getAllCookies") return { cookies };
    if (method === "Target.getTargets") return { targetInfos: tabs.map((tab) => ({ targetId: tab.id, type: "page", url: tab.url, browserContextId: tab.browserContextId })) };
    if (method === "Target.attachToTarget") {
      if (tabs.find((tab) => tab.id === params.targetId)?.unreadable) throw new Error("unattachable");
      return { sessionId: `session-${params.targetId}` };
    }
    if (method === "Runtime.evaluate") {
      const tab = tabs.find((value) => sessionId === `session-${value.id}`)!;
      return { result: { value: { origin: new URL(tab.url).origin, entries: tab.entries } } };
    }
    return {};
  } };
  return { client, calls };
}

function namedQute(tabs: Tab[] = [{ id: "anchor", url: "https://example.com", entries: { login: "normal" }, browserContextId: "normal-context" }]) {
  const browser = qute([cookie()], tabs), send = browser.client.send;
  browser.client.send = async (method, params = {}, sessionId) => {
    if (method === "Network.getAllCookies" && sessionId !== "session-anchor") throw new Error("Browser-root cookies cannot prove a named profile.");
    if (method !== "Target.getTargetInfo") return send(method, params, sessionId);
    browser.calls.push({ method, params, sessionId });
    if (!sessionId) return { targetInfo: { targetId: "browser-root", type: "browser" } };
    const tab = tabs.find((item) => sessionId === `session-${item.id}`);
    return { targetInfo: tab && { targetId: tab.id, type: "page", browserContextId: tab.browserContextId, url: tab.url } };
  };
  return { ...browser, tabs };
}
function exportScope(f: Awaited<ReturnType<typeof fixture>>, assertCurrent = () => {}): QutebrowserExportScope {
  return { botId: f.botId, session: "profile-session", dataDir: f.directory, targetId: "anchor", browserContextId: "normal-context", assertCurrent };
}
async function saveScopedVault(dataDir: string, botId: string, key: Buffer, value: BotAuthVault) { await saveEncryptedVault(dataDir, botId, key, value, "profile-session"); }
async function previousVault(f: Awaited<ReturnType<typeof fixture>>) {
  await saveEncryptedVault(f.directory, f.botId, f.key, vault({ localStorageByOrigin: { "https://example.com": { prior: "private" } } }), "profile-session");
  const file = await vaultPath(f.directory), bytes = await readFile(file);
  return { file, bytes };
}
function obscura(actual: unknown[] = []) {
  const calls: Call[] = [];
  const client = new ObscuraHydrationCdp({ send: async (method, params = {}, sessionId) => {
    calls.push({ method, params, sessionId });
    return method === "Network.getCookies" ? { cookies: actual } : {};
  } });
  return { client, calls };
}

describe("untrusted browser state validation", () => {
  it("copies complete validated state and keeps host-only/session boundaries", () => {
    const input = vault({ cookies: [cookie(), cookie({ name: "domain", domain: ".example.com", hostOnly: false, expires: 12345678900, sameSite: "Lax" })], localStorageByOrigin: { "https://example.com": { token: "private" } } });
    const parsed = validateBrowserAuthVault(input);
    expect(parsed).toEqual({ ...input, cookies: [cookie({ hostOnly: true }), input.cookies[1]] });
    input.cookies[0]!.value = "changed";
    input.localStorageByOrigin["https://example.com"]!.token = "changed";
    expect(parsed.cookies[0]!.value).toBe("synthetic-secret");
    expect(parsed.localStorageByOrigin["https://example.com"]!.token).toBe("private");
    expect(parsed.cookies[0]!.expires).toBe(0);
    expect(parsed.cookies[1]!.hostOnly).toBe(false);
  });

  it.each([
    { ...vault(), cookies: [cookie({ domain: ".com", hostOnly: false })] },
    { ...vault(), cookies: [cookie({ name: "__Host-session", domain: ".example.com" })] },
    { ...vault(), cookies: [cookie({ name: "__Secure-session", secure: false })] },
    { ...vault(), cookies: [cookie({ sameSite: "None", secure: false })] },
    { ...vault(), cookies: [{ ...cookie(), browserContextId: "foreign" }] },
    { ...vault(), cookies: [{ ...cookie(), expires: null }] },
    { ...vault(), localStorageByOrigin: { "https://example.com/path": { token: "private" } } },
    { ...vault(), localStorageByOrigin: { "https://user:secret@example.com": { token: "private" } } },
    { ...vault(), sessionStorage: {} },
    { ...vault(), version: 2 },
  ])("rejects invalid or unsupported state %#", (input) => {
    expect(() => validateBrowserAuthVault(input)).toThrow();
  });
});

describe("encrypted Auth Vault transactions", () => {
  it("round-trips under private modes and replaces with fresh authenticated ciphertext", async () => {
    const f = await fixture(), value = vault({ localStorageByOrigin: { "https://example.com": { token: "private-token" } } });
    await saveEncryptedVault(f.directory, f.botId, f.key, value);
    const file = await vaultPath(f.directory), first = await readFile(file);
    expect(first.includes(Buffer.from("synthetic-secret"))).toBe(false);
    expect(first.includes(Buffer.from("private-token"))).toBe(false);
    expect(await loadEncryptedVault(f.directory, f.botId, f.key)).toEqual(vault({ ...value, cookies: [cookie({ hostOnly: true })] }));
    await saveEncryptedVault(f.directory, f.botId, f.key, value);
    expect((await readFile(file)).equals(first)).toBe(false);
    if (process.platform !== "win32") {
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect((await stat(join(f.directory, "auth-vault"))).mode & 0o777).toBe(0o700);
    }
  });

  it("returns null only for missing files, and rejects invalid keys and bot identities", async () => {
    const f = await fixture();
    expect(await loadEncryptedVault(f.directory, f.botId, f.key)).toBeNull();
    await expect(loadEncryptedVault(f.directory, f.botId, Buffer.alloc(31))).rejects.toThrow(/32-byte/);
    await expect(saveEncryptedVault(f.directory, "../escape", f.key, vault())).rejects.toThrow(/identity/);
    await expect(saveEncryptedVault(f.directory, "", f.key, vault())).rejects.toThrow(/identity/);
    await expect(saveEncryptedVault("\0", "../escape", f.key, vault())).rejects.toThrow(/identity/);
    await expect(loadEncryptedVault("\0", "../escape", f.key)).rejects.toThrow(/identity/);
    const browser = qute();
    await expect(exportFromQutebrowserCdp(browser.client, "\0", "../escape", f.key)).rejects.toThrow(/identity/);
    expect(browser.calls).toEqual([]);
  });

  it("does not alias bot IDs differing in case or punctuation", async () => {
    const f = await fixture();
    await Promise.all(["Bot-A", "bot-a", "bot_a"].map((id, index) => saveEncryptedVault(f.directory, id, f.key, vault({ updatedAt: index }))));
    expect(await readdir(join(f.directory, "auth-vault"))).toHaveLength(3);
    for (const [index, id] of ["Bot-A", "bot-a", "bot_a"].entries()) expect((await loadEncryptedVault(f.directory, id, f.key))?.updatedAt).toBe(index);
  });

  it("throws for wrong keys, truncation, corruption, and refuses to overwrite unreadable state", async () => {
    const f = await fixture();
    await saveEncryptedVault(f.directory, f.botId, f.key, vault());
    await expect(loadEncryptedVault(f.directory, f.botId, randomBytes(32))).rejects.toThrow();
    const file = await vaultPath(f.directory), original = await readFile(file);
    const corrupt = Buffer.from(original); corrupt[30] ^= 1;
    await writeFile(file, corrupt);
    await expect(loadEncryptedVault(f.directory, f.botId, f.key)).rejects.toThrow();
    const browser = qute();
    await expect(exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key)).rejects.toThrow();
    expect(browser.calls).toHaveLength(0);
    await expect(saveEncryptedVault(f.directory, f.botId, f.key, vault())).rejects.toThrow();
    expect(await readFile(file)).toEqual(corrupt);
    await writeFile(file, original.subarray(0, 20));
    await expect(loadEncryptedVault(f.directory, f.botId, f.key)).rejects.toThrow(/Invalid Auth Vault file/);
  });

  it("rejects invalid schemas, public suffixes, secure prefixes and unsafe origins before writing", async () => {
    const f = await fixture();
    for (const value of [
      vault({ version: 2 as 1 }), vault({ cookies: [cookie({ domain: ".com" })] }),
      vault({ cookies: [cookie({ domain: ".github.io" })] }), vault({ cookies: [cookie({ domain: "bad..example.com" })] }),
      vault({ cookies: [cookie({ name: "__Host-token", domain: ".example.com" })] }),
      vault({ cookies: [cookie({ name: "__Host-token", path: "/admin" })] }),
      vault({ cookies: [cookie({ name: "__Secure-token", secure: false })] }),
      vault({ cookies: [cookie({ sameSite: "None", secure: false })] }),
      vault({ cookies: [cookie({ value: "unsafe\r\nvalue" })] }),
      vault({ localStorageByOrigin: { "https://example.com/path": {} } }),
      vault({ localStorageByOrigin: { "file:///private": {} } }),
    ]) await expect(saveEncryptedVault(f.directory, f.botId, f.key, value)).rejects.toThrow();
    expect(await loadEncryptedVault(f.directory, f.botId, f.key)).toBeNull();
  });

  it("repairs permissive vault directory modes and rejects a symlink directory", async () => {
    const f = await fixture();
    await saveEncryptedVault(f.directory, f.botId, f.key, vault());
    await chmod(join(f.directory, "auth-vault"), 0o777);
    await saveEncryptedVault(f.directory, f.botId, f.key, vault());
    if (process.platform !== "win32") {
      expect((await stat(join(f.directory, "auth-vault"))).mode & 0o777).toBe(0o700);
      const other = await fixture();
      await symlink(join(f.directory, "auth-vault"), join(other.directory, "auth-vault"));
      await expect(saveEncryptedVault(other.directory, "other-bot", other.key, vault())).rejects.toThrow(/directory/);
    }
  });

  it("serializes concurrent writes and removes every unique temporary file", async () => {
    const f = await fixture();
    await Promise.all(Array.from({ length: 20 }, (_, updatedAt) => saveEncryptedVault(f.directory, f.botId, f.key, vault({ updatedAt }))));
    expect((await loadEncryptedVault(f.directory, f.botId, f.key))?.updatedAt).toBe(19);
    expect((await readdir(join(f.directory, "auth-vault"))).every((name) => name.endsWith(".enc"))).toBe(true);
  });

  it.each(["save", "load", "export"] as const)("keeps a delayed %s ahead of later same-recipient operations before canonical resolution", async (operation) => {
    const f = await fixture();
    await saveEncryptedVault(f.directory, f.botId, f.key, vault({ updatedAt: 0, localStorageByOrigin: { "https://example.com": { prior: "token" } } }));
    let release!: () => void, entered!: () => void, resolutions = 0;
    const blocked = new Promise<void>((done) => { release = done; }), started = new Promise<void>((done) => { entered = done; });
    resolutionSchedule.before = (path) => {
      if (path === f.directory && ++resolutions === 1) { entered(); return blocked; }
    };
    const browser = qute([], [{ id: "logout", url: "https://example.com", entries: {} }]);
    const first = operation === "save" ? saveEncryptedVault(f.directory, f.botId, f.key, vault({ updatedAt: 1 })) :
      operation === "load" ? loadEncryptedVault(f.directory, f.botId, f.key) : exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key);
    await started;
    const second = saveEncryptedVault(f.directory, f.botId, f.key, vault({ updatedAt: 2 }));
    const last = loadEncryptedVault(f.directory, f.botId, f.key);
    const admittedBeforeRelease = resolutions;
    try {
      release();
      const [initial, , final] = await Promise.all([first, second, last]);
      expect(admittedBeforeRelease).toBe(1);
      if (operation === "load") expect(initial).toMatchObject({ updatedAt: 0, localStorageByOrigin: { "https://example.com": { prior: "token" } } });
      if (operation === "export") expect(initial).toMatchObject({ cookies: [], localStorageByOrigin: {} });
      expect(final).toEqual(vault({ updatedAt: 2, cookies: [cookie({ hostOnly: true })] }));
      expect(await readdir(join(f.directory, "auth-vault"))).toHaveLength(1);
      expect(vaultEntryNames(f.directory).some((name) => name.endsWith(".tmp"))).toBe(false);
    } finally { release(); await Promise.allSettled([first, second, last]); }
  });

  it.each(["bot", "directory"] as const)("allows another %s to finish while one recipient's actual canonical resolution is held", async (separation) => {
    const f = await fixture(), other = separation === "directory" ? await fixture() : { ...f, botId: "other-bot" };
    let release!: () => void, entered!: () => void, held = false;
    const blocked = new Promise<void>((done) => { release = done; }), started = new Promise<void>((done) => { entered = done; });
    resolutionSchedule.before = (path) => {
      if (path === f.directory && !held) { held = true; entered(); return blocked; }
    };
    const pending = saveEncryptedVault(f.directory, f.botId, f.key, vault({ updatedAt: 1 }));
    await started;
    try {
      await saveEncryptedVault(other.directory, other.botId, other.key, vault({ updatedAt: 2 }));
      expect((await loadEncryptedVault(other.directory, other.botId, other.key))?.updatedAt).toBe(2);
    } finally { release(); await pending; }
    expect((await loadEncryptedVault(f.directory, f.botId, f.key))?.updatedAt).toBe(1);
    if (separation === "bot") expect(await readdir(join(f.directory, "auth-vault"))).toHaveLength(2);
  });

  it.skipIf(process.platform === "win32").each(["save", "load", "export"] as const)("releases %s admission after real ENOTDIR and recovers the exact same recipient", async (operation) => {
    const f = await fixture(), parent = join(f.directory, "blocked-parent"), directory = join(parent, "child");
    await writeFile(parent, "not a directory");
    const browser = qute();
    const failed = operation === "save" ? saveEncryptedVault(directory, f.botId, f.key, vault()) :
      operation === "load" ? loadEncryptedVault(directory, f.botId, f.key) : exportFromQutebrowserCdp(browser.client, directory, f.botId, f.key);
    await expect(failed).rejects.toMatchObject({ code: "ENOTDIR" });
    expect(browser.calls).toEqual([]);
    await rm(parent);
    await mkdir(directory, { recursive: true });
    await saveEncryptedVault(directory, f.botId, f.key, vault({ updatedAt: 3 }));
    expect((await loadEncryptedVault(directory, f.botId, f.key))?.updatedAt).toBe(3);
    expect((await readdir(join(directory, "auth-vault"))).every((name) => name.endsWith(".enc"))).toBe(true);
  });

  it("releases failed transactions so a later export can finish", async () => {
    const f = await fixture();
    await expect(exportFromQutebrowserCdp(qute([{ malformed: true }]).client, f.directory, f.botId, f.key)).rejects.toThrow();
    const expected = await exportFromQutebrowserCdp(qute().client, f.directory, f.botId, f.key);
    expect(await loadEncryptedVault(f.directory, f.botId, f.key)).toEqual(expected);
    expect(vaultEntryNames(f.directory).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("locks the full export transaction, including equivalent data directory aliases", async () => {
    const f = await fixture(), aliasRoot = await fixture(), alias = join(aliasRoot.directory, "alias");
    await symlink(f.directory, alias, "junction");
    let release!: () => void, entered!: () => void;
    const blocked = new Promise<void>((done) => { release = done; });
    const started = new Promise<void>((done) => { entered = done; });
    const first = qute([], [{ id: "1", url: "https://example.com", entries: { token: "stale" } }]);
    const send = first.client.send;
    first.client.send = async (...args) => { if (args[0] === "Network.getAllCookies") { entered(); await blocked; } return send(...args); };
    const exporting = exportFromQutebrowserCdp(first.client, f.directory, f.botId, f.key);
    await started;
    const second = qute([], [{ id: "1", url: "https://example.com", entries: {} }]);
    const clearing = exportFromQutebrowserCdp(second.client, alias, f.botId, f.key);
    await new Promise<void>((done) => setImmediate(done));
    expect(second.calls).toHaveLength(0);
    release(); await exporting; await clearing;
    expect((await loadEncryptedVault(f.directory, f.botId, f.key))?.localStorageByOrigin).toEqual({});
  });
});

describe("Qutebrowser export capability", () => {
  it("routes page evaluation via the third session argument and detaches every page", async () => {
    const f = await fixture(), browser = qute([cookie({ name: "__Host-token" }), { ...cookie({ name: "session-zero", expires: 100 }), session: true }, cookie({ name: "expired", expires: 1 })], [{ id: "z", url: "https://example.com/a", entries: { login: "saved" } }, { id: "a", url: "https://other.com", entries: { account: "other" } }]);
    const value = await exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key);
    expect(value.cookies).toHaveLength(2);
    expect(value.cookies.every((item) => item.hostOnly && item.expires === 0)).toBe(true);
    expect(value.localStorageByOrigin).toEqual({ "https://example.com": { login: "saved" }, "https://other.com": { account: "other" } });
    const evaluations = browser.calls.filter((call) => call.method === "Runtime.evaluate");
    expect(evaluations.map((call) => call.sessionId)).toEqual(["session-a", "session-z"]);
    expect(evaluations.every((call) => !("sessionId" in call.params))).toBe(true);
    expect(browser.calls.filter((call) => call.method === "Target.detachFromTarget").map((call) => call.params)).toEqual([{ sessionId: "session-a" }, { sessionId: "session-z" }]);
  });

  it("purges reachable empty origins, preserves unknown origins, and makes empty win across tabs", async () => {
    const f = await fixture();
    await saveEncryptedVault(f.directory, f.botId, f.key, vault({ localStorageByOrigin: { "https://example.com": { old: "token" }, "https://unknown.com": { keep: "token" } } }));
    const browser = qute([], [{ id: "a", url: "https://example.com", entries: {} }, { id: "b", url: "https://example.com/another", entries: { stale: "token" } }, { id: "c", url: "https://unknown.com", entries: {}, unreadable: true }]);
    const result = await exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key);
    expect(result.localStorageByOrigin).toEqual({ "https://unknown.com": { keep: "token" } });
  });

  it("does not import another browser context or partitioned cookies", async () => {
    const f = await fixture(), browser = qute([], [{ id: "other", url: "https://example.com", entries: { private: "token" }, browserContextId: "different-context" }]);
    expect((await exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key)).localStorageByOrigin).toEqual({});
    expect(browser.calls.some((call) => call.method === "Target.attachToTarget")).toBe(false);
    await expect(exportFromQutebrowserCdp(qute([{ ...cookie(), partitionKey: { topLevelSite: "https://example.com" } }]).client, f.directory, f.botId, f.key)).rejects.toThrow(/context/);
  });
});

describe("verified named Qutebrowser export scope", () => {
  it("exports only the explicitly bound normal profile despite a same-origin private page", async () => {
    const f = await fixture(), browser = namedQute([
      { id: "0-private", url: "https://example.com", entries: { secret: "private-profile" }, browserContextId: "private-context" },
      { id: "anchor", url: "https://example.com", entries: { login: "normal" }, browserContextId: "normal-context" },
    ]);
    const result = await exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, exportScope(f));
    expect(result.cookies).toEqual([cookie({ hostOnly: true })]);
    expect(result.localStorageByOrigin).toEqual({ "https://example.com": { login: "normal" } });
    expect(await loadEncryptedVault(f.directory, f.botId, f.key, undefined, "profile-session")).toEqual(result);
    expect(JSON.stringify(result)).not.toContain("private-profile");
    expect(browser.calls.filter((call) => call.method === "Target.attachToTarget").map((call) => call.params.targetId)).toEqual(["anchor"]);
    expect(browser.calls.filter((call) => call.method === "Target.getTargetInfo").every((call) => Object.keys(call.params).length === 0)).toBe(true);
    expect(browser.calls.find((call) => call.method === "Runtime.evaluate")?.sessionId).toBe("session-anchor");
  });

  it.each(["targetId", "browserContextId", "assertCurrent"] as const)("rejects invalid required scope field %s before any CDP or write", async (field) => {
    const f = await fixture(), browser = namedQute();
    for (const invalid of field === "assertCurrent" ? [null, "validator"] : ["", "bad identity", "x".repeat(257), null]) {
      const scope = { ...exportScope(f), [field]: invalid } as QutebrowserExportScope;
      await expect(exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, scope)).rejects.toThrow(/scope/);
    }
    expect(browser.calls).toEqual([]);
    expect(existsSync(join(f.directory, "auth-vault"))).toBe(false);
  });

  it.each(["resolved", "rejected"])("refuses an asynchronous %s validator without unhandled rejection", async (kind) => {
    const f = await fixture(), browser = namedQute();
    const validate = async () => { if (kind === "rejected") throw new Error("stale async authority"); };
    await expect(exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, exportScope(f, validate))).rejects.toThrow(/synchronous/);
    await new Promise<void>((done) => setImmediate(done));
    expect(browser.calls).toEqual([]);
    expect(existsSync(join(f.directory, "auth-vault"))).toBe(false);
  });

  it("rejects another bot or canonical directory before CDP or recipient creation", async () => {
    const f = await fixture(), other = await fixture(), browser = namedQute();
    await expect(exportFromQutebrowserCdp(browser.client, f.directory, "other-bot", f.key, exportScope(f))).rejects.toThrow(/recipient/);
    await expect(exportFromQutebrowserCdp(browser.client, other.directory, f.botId, f.key, exportScope(f))).rejects.toThrow(/recipient/);
    expect(browser.calls).toEqual([]);
    expect(existsSync(join(f.directory, "auth-vault"))).toBe(false);
    expect(existsSync(join(other.directory, "auth-vault"))).toBe(false);
  });

  it("accepts equivalent canonical aliases without changing the recipient", async () => {
    const f = await fixture(), browser = namedQute();
    const result = await exportFromQutebrowserCdp(browser.client, join(f.directory, "."), f.botId, f.key, exportScope(f));
    expect(await loadEncryptedVault(f.directory, f.botId, f.key, undefined, "profile-session")).toEqual(result);
    if (process.platform !== "win32") {
      const other = await fixture(), alias = join(other.directory, "alias");
      await symlink(f.directory, alias);
      expect(await exportFromQutebrowserCdp(namedQute().client, alias, f.botId, f.key, exportScope(f))).toMatchObject({ localStorageByOrigin: result.localStorageByOrigin });
      expect(existsSync(join(other.directory, "auth-vault"))).toBe(false);
    }
  });

  it.each(["browser", "target", "context", "unsupported"])("refuses a %s endpoint proof and preserves the prior Vault", async (fault) => {
    const f = await fixture(), prior = await previousVault(f), browser = namedQute(), send = browser.client.send;
    browser.client.send = async (...args) => {
      if (args[0] !== "Target.getTargetInfo") return send(...args);
      if (fault === "unsupported") throw new Error("unsupported command");
      return { targetInfo: { type: fault === "browser" ? "browser" : "page", targetId: fault === "target" ? "wrong" : "anchor", browserContextId: fault === "context" ? "wrong" : "normal-context" } };
    };
    await expect(exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, exportScope(f))).rejects.toThrow(/identity|context/);
    expect(browser.calls.some((call) => call.method === "Network.getAllCookies")).toBe(false);
    expect(await readFile(prior.file)).toEqual(prior.bytes);
  });

  it.each(["missing", "duplicate", "conflicting", "malformed-id", "malformed-context", "malformed-url", "malformed-row", "not-array", "too-many"])("refuses %s page inventory without attaching or overwriting", async (fault) => {
    const f = await fixture(), prior = await previousVault(f), browser = namedQute(), send = browser.client.send;
    browser.client.send = async (...args) => {
      if (args[0] !== "Target.getTargets") return send(...args);
      const page = { type: "page", targetId: "anchor", browserContextId: "normal-context", url: "https://example.com" };
      const rows: unknown = fault === "missing" ? [] : fault === "duplicate" ? [page, page] : fault === "conflicting" ? [page, { ...page, browserContextId: "other" }] : fault === "malformed-id" ? [{ ...page, targetId: "" }] : fault === "malformed-context" ? [{ ...page, browserContextId: null }] : fault === "malformed-url" ? [{ ...page, url: null }] : fault === "malformed-row" ? [null, page] : fault === "not-array" ? {} : [page, ...Array.from({ length: 64 }, (_, index) => ({ ...page, targetId: `foreign-${index}`, browserContextId: "foreign" }))];
      return { targetInfos: rows };
    };
    await expect(exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, exportScope(f))).rejects.toThrow(/inventory|identity|anchor|tabs/);
    expect(browser.calls.some((call) => call.method === "Target.attachToTarget")).toBe(false);
    expect(await readFile(prior.file)).toEqual(prior.bytes);
  });

  it.each([false, true])("rejects context-bearing cookie records in scoped=%s mode", async (scoped) => {
    const f = await fixture(), prior = await previousVault(f), browser = namedQute(), send = browser.client.send;
    browser.client.send = async (...args) => args[0] === "Network.getAllCookies" ? { cookies: [{ ...cookie(), browserContextId: "normal-context" }] } : send(...args);
    await expect(exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, scoped ? exportScope(f) : undefined)).rejects.toThrow(/cookie context/);
    expect(await readFile(prior.file)).toEqual(prior.bytes);
  });

  it.each(["Target.getTargetInfo", "Network.getAllCookies", "Target.getTargets", "Target.attachToTarget", "Runtime.evaluate", "Target.detachFromTarget"])("refuses cancellation after %s and cleans an acquired attachment", async (method) => {
    const f = await fixture(), prior = await previousVault(f), browser = namedQute(), send = browser.client.send;
    let current = true;
    browser.client.send = async (...args) => { const result = await send(...args); if (args[0] === method) current = false; return result; };
    await expect(exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, exportScope(f, () => { if (!current) throw new Error("canceled"); }))).rejects.toThrow(/authority|identity/);
    if (["Target.attachToTarget", "Runtime.evaluate", "Target.detachFromTarget"].includes(method)) expect(browser.calls.filter((call) => call.method === "Target.detachFromTarget")).toHaveLength(1);
    expect(await readFile(prior.file)).toEqual(prior.bytes);
  });

  it("detaches on the captured original method after cancellation and client mutation", async () => {
    const f = await fixture(), prior = await previousVault(f), browser = namedQute(), send = browser.client.send;
    let current = true, replacementCalls = 0;
    browser.client.send = async (...args) => { const result = await send(...args); if (args[0] === "Target.attachToTarget") { current = false; browser.client.send = async () => { replacementCalls++; return {}; }; } return result; };
    await expect(exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, exportScope(f, () => { if (!current) throw new Error("canceled"); }))).rejects.toThrow(/authority/);
    expect(replacementCalls).toBe(0);
    expect(browser.calls.filter((call) => call.method === "Target.detachFromTarget")).toHaveLength(1);
    expect(await readFile(prior.file)).toEqual(prior.bytes);
  });

  it.each(["attachment", "after-read", "detach"])("aborts a %s identity or cleanup failure without committing", async (fault) => {
    const f = await fixture(), prior = await previousVault(f), browser = namedQute(), send = browser.client.send;
    let read = false;
    browser.client.send = async (...args) => {
      if (fault === "detach" && args[0] === "Target.detachFromTarget") { browser.calls.push({ method: args[0], params: args[1] ?? {} }); throw new Error("detach failed"); }
      const result = await send(...args);
      if (args[0] === "Runtime.evaluate") read = true;
      if (args[0] === "Target.getTargetInfo" && args[2] && (fault === "attachment" || read && fault === "after-read")) return { targetInfo: { targetId: "anchor", type: "page", browserContextId: "foreign" } };
      return result;
    };
    await expect(exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, exportScope(f))).rejects.toThrow(/context|detach/);
    expect(browser.calls.filter((call) => call.method === "Target.detachFromTarget")).toHaveLength(1);
    expect(await readFile(prior.file)).toEqual(prior.bytes);
  });

  it("preserves unreadable or changed origins, deletes readable empty origins, and lets empty win", async () => {
    const f = await fixture();
    await saveScopedVault(f.directory, f.botId, f.key, vault({ localStorageByOrigin: { "https://example.com": { stale: "token" }, "https://unknown.com": { keep: "token" }, "https://moved.com": { keep: "old" } } }));
    const browser = namedQute([
      { id: "anchor", url: "https://example.com", entries: {}, browserContextId: "normal-context" },
      { id: "later", url: "https://example.com/other", entries: { stale: "token" }, browserContextId: "normal-context" },
      { id: "unknown", url: "https://unknown.com", entries: {}, browserContextId: "normal-context" },
      { id: "moved", url: "https://moved.com", entries: { foreign: "value" }, browserContextId: "normal-context" },
    ]), send = browser.client.send;
    browser.client.send = async (...args) => {
      if (args[0] === "Runtime.evaluate" && args[2] === "session-unknown") throw new Error("unreadable page");
      if (args[0] === "Runtime.evaluate" && args[2] === "session-moved") return { result: { value: { origin: "https://foreign.com", entries: { foreign: "value" } } } };
      return send(...args);
    };
    const result = await exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, exportScope(f));
    expect(result.localStorageByOrigin).toEqual({ "https://unknown.com": { keep: "token" }, "https://moved.com": { keep: "old" } });
    expect(browser.calls.filter((call) => call.method === "Target.detachFromTarget")).toHaveLength(4);
  });

  it("rejects stale queued authority before CDP and captures scope fields and validator", async () => {
    const f = await fixture(), first = namedQute(), second = namedQute();
    let release!: () => void, entered!: () => void;
    const blocked = new Promise<void>((done) => { release = done; }), started = new Promise<void>((done) => { entered = done; }), send = first.client.send;
    first.client.send = async (...args) => { if (args[0] === "Network.getAllCookies") { entered(); await blocked; } return send(...args); };
    const saving = exportFromQutebrowserCdp(first.client, f.directory, f.botId, f.key, exportScope(f)); await started;
    const scope = { ...exportScope(f), revoked: false, assertCurrent() { if (this.revoked) throw new Error("revoked audience"); } };
    const pending = exportFromQutebrowserCdp(second.client, f.directory, f.botId, f.key, scope);
    const refused = expect(pending).rejects.toThrow(/authority/);
    let settled = false;
    void pending.then(() => { settled = true; }, () => { settled = true; });
    try {
      await new Promise<void>((done) => setImmediate(done));
      expect(settled).toBe(false);
      expect(second.calls).toEqual([]);
      scope.revoked = true; scope.assertCurrent = () => {}; scope.botId = "another-bot"; scope.targetId = "foreign";
      release();
      const saved = await saving;
      const committed = await readFile(await vaultPath(f.directory));
      await refused;
      expect(second.calls).toEqual([]);
      expect(await loadEncryptedVault(f.directory, f.botId, f.key, undefined, "profile-session")).toEqual(saved);
      expect(saved.cookies).toEqual([cookie({ hostOnly: true })]);
      expect(await readFile(await vaultPath(f.directory))).toEqual(committed);
      expect(await readdir(join(f.directory, "auth-vault"))).toHaveLength(1);
      expect(vaultEntryNames(f.directory).some((name) => name.endsWith(".tmp"))).toBe(false);
    } finally { release(); await Promise.allSettled([saving, pending, refused]); }
  });

  it("captures valid scope scalars before awaiting canonical-directory resolution", async () => {
    const f = await fixture(), browser = namedQute(), scope = { ...exportScope(f) };
    const pending = exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, scope);
    scope.botId = "foreign"; scope.dataDir = "/unrelated"; scope.targetId = "foreign"; scope.browserContextId = "private"; scope.assertCurrent = () => { throw new Error("replacement"); };
    expect((await pending).localStorageByOrigin).toEqual({ "https://example.com": { login: "normal" } });
  });

  it("retains receiver-owned authority and detaches after that receiver is revoked", async () => {
    const f = await fixture(), prior = await previousVault(f), browser = namedQute(), send = browser.client.send;
    const scope = { ...exportScope(f), revoked: false, assertCurrent() { if (this.revoked) throw new Error("receiver revoked"); } };
    browser.client.send = async (...args) => { const result = await send(...args); if (args[0] === "Target.attachToTarget") scope.revoked = true; return result; };
    await expect(exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, scope)).rejects.toThrow(/authority/);
    expect(browser.calls.filter((call) => call.method === "Target.detachFromTarget")).toHaveLength(1);
    expect(browser.calls.some((call) => call.method === "Runtime.evaluate")).toBe(false);
    expect(await readFile(prior.file)).toEqual(prior.bytes);
  });

  it("preserves closed non-anchor tabs as unknown only while the anchor remains verified", async () => {
    const f = await fixture();
    await saveScopedVault(f.directory, f.botId, f.key, vault({ localStorageByOrigin: { "https://unknown.com": { keep: "token" } } }));
    const browser = namedQute([
      { id: "anchor", url: "https://example.com", entries: {}, browserContextId: "normal-context" },
      { id: "closed", url: "https://unknown.com", entries: {}, browserContextId: "normal-context", unreadable: true },
    ]);
    expect((await exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, exportScope(f))).localStorageByOrigin).toEqual({ "https://unknown.com": { keep: "token" } });
    expect(browser.calls.filter((call) => call.method === "Target.detachFromTarget")).toHaveLength(1);
    expect(browser.calls.filter((call) => call.method === "Runtime.evaluate").map((call) => call.sessionId)).toEqual(["session-anchor"]);
  });

  it("does not hide a rebound anchor behind a non-anchor attachment failure", async () => {
    const f = await fixture(), prior = await previousVault(f), browser = namedQute([
      { id: "anchor", url: "https://example.com", entries: {}, browserContextId: "normal-context" },
      { id: "closed", url: "https://unknown.com", entries: {}, browserContextId: "normal-context" },
    ]), send = browser.client.send;
    let rebound = false;
    browser.client.send = async (...args) => {
      if (args[0] === "Target.attachToTarget" && args[1]?.targetId === "closed") { rebound = true; throw new Error("closed"); }
      if (rebound && args[0] === "Target.getTargetInfo") return { targetInfo: { type: "page", targetId: "anchor", browserContextId: "foreign" } };
      return send(...args);
    };
    await expect(exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, exportScope(f))).rejects.toThrow(/context/);
    expect(await readFile(prior.file)).toEqual(prior.bytes);
  });

  it.each(["", 7, null])("refuses malformed acquired session %s without reading or committing", async (sessionId) => {
    const f = await fixture(), prior = await previousVault(f), browser = namedQute(), send = browser.client.send;
    browser.client.send = async (...args) => args[0] === "Target.attachToTarget" ? { sessionId } : send(...args);
    await expect(exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, exportScope(f))).rejects.toThrow(/session/);
    expect(browser.calls.some((call) => call.method === "Runtime.evaluate")).toBe(false);
    expect(await readFile(prior.file)).toEqual(prior.bytes);
  });

  it.each(["attached-proof", "post-read-proof", "final-inventory", "final-proof"])("refuses revocation at %s with exact attachment cleanup", async (boundary) => {
    const f = await fixture(), prior = await previousVault(f), browser = namedQute(), send = browser.client.send;
    let attachedProofs = 0, inventories = 0, current = true;
    browser.client.send = async (...args) => {
      const result = await send(...args);
      if (args[0] === "Target.getTargets") inventories++;
      if (args[0] === "Target.getTargetInfo" && args[2]) attachedProofs++;
      if (boundary === "attached-proof" && attachedProofs === 1 || boundary === "post-read-proof" && attachedProofs === 2 || boundary === "final-inventory" && inventories === 2 || boundary === "final-proof" && inventories === 2 && args[0] === "Target.getTargetInfo") current = false;
      return result;
    };
    await expect(exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, exportScope(f, () => { if (!current) throw new Error("stale connection"); }))).rejects.toThrow(/authority|identity/);
    expect(browser.calls.filter((call) => call.method === "Target.detachFromTarget")).toHaveLength(1);
    expect(await readFile(prior.file)).toEqual(prior.bytes);
  });

  it("rejects an anchor missing from the final inventory after a successful read", async () => {
    const f = await fixture(), prior = await previousVault(f), browser = namedQute(), send = browser.client.send;
    let inventories = 0;
    browser.client.send = async (...args) => args[0] === "Target.getTargets" && ++inventories === 2 ? { targetInfos: [] } : send(...args);
    await expect(exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, exportScope(f))).rejects.toThrow(/anchor/);
    expect(browser.calls.filter((call) => call.method === "Target.detachFromTarget")).toHaveLength(1);
    expect(await readFile(prior.file)).toEqual(prior.bytes);
  });

  it("accepts the exact 64-page bound while excluding every foreign context", async () => {
    const f = await fixture(), browser = namedQute();
    browser.tabs.push(...Array.from({ length: 63 }, (_, index) => ({ id: `foreign-${index}`, browserContextId: "private", url: "https://example.com", entries: { private: "token" } })));
    expect((await exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, exportScope(f))).localStorageByOrigin).toEqual({ "https://example.com": { login: "normal" } });
    expect(browser.calls.filter((call) => call.method === "Target.attachToTarget")).toHaveLength(1);
  });

  it.each(["missing-anchor", "changed-context", "rebound-endpoint"])("refuses %s during private temp I/O even while caller authority stays live", async (fault) => {
    const f = await fixture(), prior = await previousVault(f), browser = namedQute(), send = browser.client.send;
    let shifted = false;
    const scope = exportScope(f, () => { if (vaultEntryNames(f.directory).some((name) => name.endsWith(".tmp"))) shifted = true; });
    browser.client.send = async (...args) => {
      if (shifted && args[0] === "Target.getTargets" && fault !== "rebound-endpoint") return { targetInfos: fault === "missing-anchor" ? [] : [{ targetId: "anchor", type: "page", browserContextId: "private", url: "https://example.com" }] };
      if (shifted && args[0] === "Target.getTargetInfo" && fault === "rebound-endpoint") return { targetInfo: { targetId: "foreign", type: "page", browserContextId: "normal-context" } };
      return send(...args);
    };
    await expect(exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, scope)).rejects.toThrow(/anchor|context/);
    expect(shifted).toBe(true);
    expect(await readFile(prior.file)).toEqual(prior.bytes);
    expect(vaultEntryNames(f.directory).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("refuses a canceled private temp write without replacing old ciphertext or leaving temp files", async () => {
    const f = await fixture(), prior = await previousVault(f), browser = namedQute();
    let sawTemporary = false;
    const scope = exportScope(f, () => { if (vaultEntryNames(f.directory).some((name) => name.endsWith(".tmp"))) { sawTemporary = true; throw new Error("claim revoked during private write"); } });
    await expect(exportFromQutebrowserCdp(browser.client, f.directory, f.botId, f.key, scope)).rejects.toThrow(/authority/);
    expect(sawTemporary).toBe(true);
    expect(await readFile(prior.file)).toEqual(prior.bytes);
    expect(vaultEntryNames(f.directory).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});

describe("native Vault audience recipients", () => {
  it("separates two sessions of the same bot and never falls back to its legacy Vault", async () => {
    const f = await fixture();
    await saveEncryptedVault(f.directory, f.botId, f.key, vault({ cookies: [cookie({ value: "legacy-token" })] }));
    for (const session of ["audience-A", "audience-B"]) await saveEncryptedVault(f.directory, f.botId, f.key, vault({ cookies: [cookie({ value: session })] }), session);
    expect((await loadEncryptedVault(f.directory, f.botId, f.key, undefined, "audience-A"))?.cookies[0].value).toBe("audience-A");
    expect((await loadEncryptedVault(f.directory, f.botId, f.key, undefined, "audience-B"))?.cookies[0].value).toBe("audience-B");
    expect(await loadEncryptedVault(f.directory, f.botId, f.key, undefined, "new-guest")).toBeNull();
    expect((await loadEncryptedVault(f.directory, f.botId, f.key))?.cookies[0].value).toBe("legacy-token");
  });
  it.skipIf(process.platform === "win32")("deletes only the captured session and preserves other sessions and its legacy Vault", async () => {
    const f = await fixture();
    await saveEncryptedVault(f.directory, f.botId, f.key, vault({ cookies: [cookie({ value: "legacy-token" })] }));
    for (const session of ["audience-A", "audience-B"]) await saveEncryptedVault(f.directory, f.botId, f.key, vault({ cookies: [cookie({ value: session })] }), session);
    await deleteBrowserAuthVault(f.directory, f.botId, "audience-A", () => {});
    expect(await loadEncryptedVault(f.directory, f.botId, f.key, undefined, "audience-A")).toBeNull();
    expect((await loadEncryptedVault(f.directory, f.botId, f.key, undefined, "audience-B"))?.cookies[0].value).toBe("audience-B");
    expect((await loadEncryptedVault(f.directory, f.botId, f.key))?.cookies[0].value).toBe("legacy-token");
  });
  it.skipIf(process.platform !== "linux")("binds a read scope's actual browser session and rejects a conflicting explicit recipient", async () => {
    const f = await fixture(); await saveEncryptedVault(f.directory, f.botId, f.key, vault(), "audience-A");
    const root = await open(f.directory, "r");
    try {
      const scope = { botId: f.botId, session: "audience-A", dataDir: f.directory, root, assertCurrent() {} };
      expect((await loadEncryptedVault(f.directory, f.botId, f.key, scope))?.cookies).toHaveLength(1);
      await expect(loadEncryptedVault(f.directory, f.botId, f.key, scope, "audience-B")).rejects.toThrow(/session changed/);
    } finally { await root.close(); }
  });
  it.skipIf(process.platform !== "linux")("purges every scoped session after restart without any active session registry and preserves other bots/legacy files", async () => {
    const f = await fixture();
    await saveEncryptedVault(f.directory, f.botId, f.key, vault({ cookies: [cookie({ value: "legacy" })] }));
    for (const session of ["closed-audience", "crashed-guest", "new-profile"]) await saveEncryptedVault(f.directory, f.botId, f.key, vault(), session);
    const nativeRoot = join(f.directory, "auth-vault", (await readdir(join(f.directory, "auth-vault"))).find(name => name.startsWith("native-"))!);
    const crashedFile = join(nativeRoot, (await readdir(nativeRoot))[0]);
    await writeFile(`${crashedFile}.42.11111111-1111-1111-1111-111111111111.tmp`, "incomplete ciphertext", { mode: 0o600 });
    await saveEncryptedVault(f.directory, "other-bot", f.key, vault(), "other-session");
    await deleteBrowserAuthVaultBot(f.directory, f.botId, () => {});
    await expect(readFile(`${crashedFile}.42.11111111-1111-1111-1111-111111111111.tmp`)).rejects.toMatchObject({ code: "ENOENT" });
    for (const session of ["closed-audience", "crashed-guest", "new-profile"]) expect(await loadEncryptedVault(f.directory, f.botId, f.key, undefined, session)).toBeNull();
    expect((await loadEncryptedVault(f.directory, f.botId, f.key))?.cookies[0].value).toBe("legacy");
    expect(await loadEncryptedVault(f.directory, "other-bot", f.key, undefined, "other-session")).not.toBeNull();
    await deleteBrowserAuthVaultBot(f.directory, f.botId, () => {});
  });
  it.skipIf(process.platform !== "linux")("refuses unrelated entries during restart cleanup before deleting any scoped state", async () => {
    const f = await fixture(); await saveEncryptedVault(f.directory, f.botId, f.key, vault(), "closed-session");
    const file = await vaultPath(f.directory), before = await readFile(file), unrelated = join(file, "..", "unrelated");
    await writeFile(unrelated, "retained", { mode: 0o600 });
    await expect(deleteBrowserAuthVaultBot(f.directory, f.botId, () => {})).rejects.toThrow(/unrelated/);
    expect(await readFile(file)).toEqual(before); expect(await readFile(unrelated, "utf8")).toBe("retained");
  });
  it.skipIf(process.platform === "win32")("refuses stale guest cleanup and preserves the exact encrypted recipient", async () => {
    const f = await fixture(); await saveEncryptedVault(f.directory, f.botId, f.key, vault(), "guest-A");
    const file = await vaultPath(f.directory), before = await readFile(file);
    await expect(deleteBrowserAuthVault(f.directory, f.botId, "guest-A", () => { throw new Error("stale"); })).rejects.toThrow(/stale/);
    expect(await readFile(file)).toEqual(before);
    await deleteBrowserAuthVault(f.directory, f.botId, "guest-A", () => {});
    await deleteBrowserAuthVault(f.directory, f.botId, "guest-A", () => {});
  });
});

describe("Obscura hydration capability", () => {
  it("refuses raw clients, unbound calls, retargeting, extra methods and arbitrary scripts", async () => {
    const f = await fixture(), browser = obscura(), scoped = browser.client.forTarget("https://example.com/account");
    await expect(browser.client.send("Network.enable")).rejects.toThrow(/target/);
    expect(() => scoped.forTarget("https://other.com")).toThrow(/cannot change/);
    for (const method of ["Network.getAllCookies", "Network.setExtraHTTPHeaders", "Runtime.enable", "Runtime.addBinding", "Runtime.evaluate", "Target.getTargets", "Target.getTargetInfo", "Debugger.enable", "Console.enable", "Profiler.enable"]) await expect(scoped.send(method)).rejects.toThrow(/refused/);
    await expect(scoped.send("Page.addScriptToEvaluateOnNewDocument", { worldName: "openbot_auth_vault", source: "steal()" })).rejects.toThrow(/refused/);
    await expect(scoped.send("Network.getCookies", { urls: ["https://other.com"] })).rejects.toThrow(/refused/);
    await expect(scoped.send("Network.getCookies", { urls: ["https://example.com/account"], browserContextId: "other" })).rejects.toThrow(/refused/);
    await expect(hydrateObscuraForUrl({ send: async () => ({}) } as unknown as ObscuraHydrationCdp, "https://example.com", f.directory, f.botId, f.key)).rejects.toThrow(/restricted/);
    expect(browser.calls).toHaveLength(0);
  });

  it("refuses cookie domain, path, origin and context widening", async () => {
    const browser = obscura(), scoped = browser.client.forTarget("https://sub.example.com/account/page");
    for (const row of [
      { ...cookie(), url: "https://other.com" }, cookie({ domain: "other.com" }),
      cookie({ domain: ".com" }), cookie({ domain: ".github.io" }),
      cookie({ path: "/administrator" }), { ...cookie({ domain: ".example.com" }), partitionKey: "another" },
      { ...cookie(), url: "https://sub.example.com/account/page" },
    ]) await expect(scoped.send("Network.setCookies", { cookies: [row] })).rejects.toThrow(/refused/);
    expect(browser.calls).toHaveLength(0);
  });

  it("hydrates only target-scoped domain/path cookies and uses the required isolated world", async () => {
    const f = await fixture();
    const accepted = cookie({ name: "domain-auth", domain: ".example.com", path: "/account", sameSite: "Lax" });
    await saveEncryptedVault(f.directory, f.botId, f.key, vault({ cookies: [accepted, cookie({ name: "__Host-auth" }), cookie({ name: "dotless" }), cookie({ name: "wrongpath", domain: ".example.com", path: "/accounting" }), cookie({ name: "expired", expires: 1 })], localStorageByOrigin: { "https://sub.example.com": { token: "\";globalThis.stolen=true;//" } } }));
    const browser = obscura([accepted]);
    expect(await hydrateObscuraForUrl(browser.client, "https://sub.example.com/account/page", f.directory, f.botId, f.key)).toEqual({ hydratedCookies: 1 });
    const set = browser.calls.find((call) => call.method === "Network.setCookies")!;
    expect(set.params.cookies).toEqual([{ name: "domain-auth", value: "synthetic-secret", domain: ".example.com", path: "/account", secure: true, httpOnly: true, sameSite: "Lax" }]);
    const script = browser.calls.find((call) => call.method === "Page.addScriptToEvaluateOnNewDocument")!;
    expect(script.params.worldName).toBe("openbot_auth_vault");
    expect(script.params.source).toContain('window.location.origin === "https://sub.example.com"');
    expect(browser.calls.find((call) => call.method === "Network.setUserAgentOverride")?.params).toEqual({ userAgent: SHARED_BROWSER_UA });
    expect(browser.calls.some((call) => call.method === "Network.setExtraHTTPHeaders")).toBe(false);
  });

  it("hydrates host-only session cookies with url and omits expires", async () => {
    const f = await fixture(), expected = cookie({ name: "__Host-auth" });
    await saveEncryptedVault(f.directory, f.botId, f.key, vault({ cookies: [expected] }));
    const browser = obscura([expected]);
    expect(await hydrateObscuraForUrl(browser.client, "https://example.com/account", f.directory, f.botId, f.key)).toEqual({ hydratedCookies: 1 });
    const sent = (browser.calls.find((call) => call.method === "Network.setCookies")!.params.cookies as Record<string, unknown>[])[0];
    expect(sent.url).toBe("https://example.com/account"); expect(sent).not.toHaveProperty("domain"); expect(sent).not.toHaveProperty("expires");
  });

  it("requires disposal instead of reusing a target with persistent hydration state", async () => {
    const f = await fixture(), calls: Call[] = [];
    await saveEncryptedVault(f.directory, f.botId, f.key, vault({ localStorageByOrigin: { "https://example.com": { token: "saved" } } }));
    const transport: QutebrowserCdpClient = { send: async (method, params = {}) => { calls.push({ method, params }); return method === "Network.getCookies" ? { cookies: [cookie()] } : {}; } };
    const first = new ObscuraHydrationCdp(transport);
    expect(await hydrateObscuraForUrl(first, "https://example.com", f.directory, f.botId, f.key)).toEqual({ hydratedCookies: 1 });
    await saveEncryptedVault(f.directory, f.botId, f.key, vault({ cookies: [], localStorageByOrigin: {} }));
    const before = calls.length;
    await expect(hydrateObscuraForUrl(first, "https://example.com", f.directory, f.botId, f.key)).rejects.toThrow(/fresh disposable/);
    await expect(hydrateObscuraForUrl(new ObscuraHydrationCdp(transport), "https://example.com", f.directory, f.botId, f.key)).rejects.toThrow(/fresh disposable/);
    await expect(hydrateObscuraForUrl(first.forTarget("https://example.com"), "https://example.com", f.directory, f.botId, f.key)).rejects.toThrow(/fresh disposable/);
    expect(calls).toHaveLength(before);
  });

  it("escalates when name matches but path, value, security, or domain does not", async () => {
    const f = await fixture(), expected = cookie({ domain: ".example.com", path: "/account" });
    await saveEncryptedVault(f.directory, f.botId, f.key, vault({ cookies: [expected] }));
    for (const actual of [[], [cookie({ domain: ".example.com", path: "/" })], [{ ...expected, value: "stale" }], [{ ...expected, secure: false }], [{ ...expected, domain: ".other.com" }]]) {
      const browser = obscura(actual);
      expect(await hydrateObscuraForUrl(browser.client, "https://example.com/account", f.directory, f.botId, f.key)).toEqual({ hydratedCookies: 0, requiresEscalation: true });
      expect(browser.calls.some((call) => call.method === "Network.setExtraHTTPHeaders")).toBe(false);
    }
  });

  it("never sends secure cookies over HTTP, and leaves a missing vault untouched", async () => {
    const f = await fixture(), browser = obscura();
    expect(await hydrateObscuraForUrl(browser.client, "https://example.com", f.directory, f.botId, f.key)).toEqual({ hydratedCookies: 0 });
    expect(browser.calls).toHaveLength(0);
    await saveEncryptedVault(f.directory, f.botId, f.key, vault());
    expect(await hydrateObscuraForUrl(browser.client, "http://example.com", f.directory, f.botId, f.key)).toEqual({ hydratedCookies: 0 });
    expect(browser.calls.some((call) => call.method === "Network.setCookies")).toBe(false);
  });

  it("recognizes authentication failures and login redirects without throwing for invalid URLs", () => {
    expect(requiresEscalation(401, "invalid")).toBe(true); expect(requiresEscalation(403, "https://example.com")).toBe(true);
    for (const path of ["/login", "/signin", "/sign-in", "/oauth/callback", "/auth"]) expect(requiresEscalation(200, `https://example.com${path}`)).toBe(true);
    expect(requiresEscalation(404, "https://example.com/author")).toBe(false); expect(requiresEscalation(200, "invalid")).toBe(false);
  });
});

describe.skipIf(process.platform !== "linux")("descriptor-bound encrypted Vault reads", () => {
  function bound(f: Awaited<ReturnType<typeof fixture>>, root: FileHandle, assertCurrent = () => {}) {
    return { botId: f.botId, dataDir: f.directory, root, assertCurrent };
  }
  function load(f: Awaited<ReturnType<typeof fixture>>, scope: unknown) { return Reflect.apply(loadEncryptedVault, undefined, [f.directory, f.botId, f.key, scope]) as ReturnType<typeof loadEncryptedVault>; }

  it("reads from the held root during transient foreign root rotation and leaves the borrowed handle open", async () => {
    const f = await fixture(), b = await fixture(), retained = join(f.directory, "..", "retained-" + randomBytes(8).toString("hex"));
    const aVault = vault({ localStorageByOrigin: { "https://example.com": { token: "root-A-only" } } });
    await saveEncryptedVault(f.directory, f.botId, f.key, aVault); await saveEncryptedVault(b.directory, f.botId, f.key, vault({ localStorageByOrigin: { "https://example.com": { token: "root-B-only" } } }));
    const handle = await open(f.directory, "r"); let rotated = false;
    readSchedule.open = async (path, work) => {
      if (!String(path).endsWith(".state.json.enc") || rotated) return work();
      rotated = true; await rename(f.directory, retained); await rename(b.directory, f.directory);
      try { return await work(); }
      finally { await rename(f.directory, b.directory); await rename(retained, f.directory); }
    };
    try { expect(await load(f, bound(f, handle))).toEqual(validateBrowserAuthVault(aVault)); expect(rotated).toBe(true); expect((await handle.stat()).isDirectory()).toBe(true); }
    finally { await handle.close(); }
  });

  it.each(["foreign-root", "wrong-bot", "wrong-directory", "closed-root", "fake-fd", "revoked", "async"])("rejects %s before opening encrypted state", async (scenario) => {
    const f = await fixture(), other = await fixture(); await saveEncryptedVault(f.directory, f.botId, f.key, vault());
    const handle = await open(scenario === "foreign-root" ? other.directory : f.directory, "r"); let reads = 0;
    const scope = bound(f, handle); if (scenario === "wrong-bot") scope.botId = "other-bot";
    if (scenario === "wrong-directory") scope.dataDir = other.directory;
    if (scenario === "closed-root") await handle.close();
    if (scenario === "fake-fd") scope.root = { fd: handle.fd } as FileHandle;
    if (scenario === "revoked") scope.assertCurrent = () => { throw new Error("private revoked reason"); };
    if (scenario === "async") scope.assertCurrent = (() => Promise.resolve()) as () => void;
    readSchedule.open = async (path, work) => { if (String(path).endsWith(".state.json.enc")) reads++; return work(); };
    try { await expect(load(f, scope)).rejects.toThrow(); expect(reads).toBe(0); }
    finally { await handle.close(); }
  });

  it("retains canonical transaction isolation with an aliased bound reader", async () => {
    const f = await fixture(), alias = join(f.directory, "..", "alias-" + randomBytes(8).toString("hex")); roots.push(alias); await symlink(f.directory, alias);
    await saveEncryptedVault(f.directory, f.botId, f.key, vault()); const handle = await open(f.directory, "r");
    let release!: () => void, entered!: () => void, armed = true;
    const blocked = new Promise<void>((resolve) => { entered = resolve; }), resume = new Promise<void>((resolve) => { release = resolve; });
    readSchedule.open = async (path, work) => { if (armed && String(path).endsWith(".tmp")) { armed = false; entered(); await resume; } return work(); };
    const next = vault({ cookies: [cookie({ value: "new-transaction" })] }), write = saveEncryptedVault(f.directory, f.botId, f.key, next); await blocked;
    const aliased = { ...f, directory: alias }, pending = load(aliased, bound(aliased, handle)); release();
    try { await write; expect(await pending).toEqual(validateBrowserAuthVault(next)); }
    finally { await handle.close(); }
  });
});
