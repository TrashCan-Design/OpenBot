import { chmod, lstat, mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { browserAuthRecipient, browserRecipientDataDir, browserRecipientOwnerId, browserRecipientVaultId, browserRoutingKey, captureBrowserProfileData, prepareBrowserRecipientDataDir, withBrowserProfileDataLock } from "./browser-profile-scope.ts";
import { prepareLocalBrowserProfile, qutebrowserProfileMount } from "./vps-browser-profile.ts";
import { loadEncryptedVault, saveEncryptedVault } from "./browser/auth-vault.ts";

const folders: string[] = [], run = promisify(execFile);
const first = { botId: "bot-a", profile: { profileId: "work", partitionId: "p-work" } };
const second = { botId: "bot-b", profile: { ...first.profile } };
afterEach(async () => { await Promise.all(folders.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
async function root() { const path = await mkdtemp(join(tmpdir(), "openbot-profile-scope-")); folders.push(path); await chmod(path, 0o700); return path; }

describe("browser recipient identity", () => {
  it("keeps default bots separate while named profile members share one durable recipient", () => {
    expect(browserAuthRecipient(first)).toEqual({ kind: "profile", id: "p-work" });
    expect(browserRecipientOwnerId(first)).toBe(browserRecipientOwnerId(second));
    expect(browserRecipientDataDir("/fixture", first)).toBe(browserRecipientDataDir("/fixture", second));
    expect(browserRecipientVaultId(first)).toBe("profile");
    expect(browserRecipientOwnerId({ botId: "bot-a" })).toBe("bot-a");
    expect(browserRecipientVaultId({ botId: "bot-a" })).toBe("bot-a");
    expect(browserRecipientDataDir("/fixture", { botId: "bot-a" })).not.toBe(browserRecipientDataDir("/fixture", first));
    expect(browserRecipientOwnerId({ ...first, profile: { profileId: "renamed", partitionId: "p-work" } })).toBe(browserRecipientOwnerId(first));
    expect(browserRecipientOwnerId({ ...first, profile: { ...first.profile, partitionId: "p-other" } })).not.toBe(browserRecipientOwnerId(first));
    expect(browserRoutingKey({ ...first, threadId: "thread-a" })).not.toBe(browserRoutingKey({ ...second, threadId: "thread-a" }));
    expect(browserRoutingKey({ botId: "bot-a", threadId: "thread-a" })).not.toBe(browserRoutingKey({ botId: "bot-b", threadId: "thread-a" }));
  });
  it("rejects invalid actor, partition and profile identities", () => {
    for (const scope of [{ botId: "../bot" }, { ...first, profile: { ...first.profile, partitionId: "../profile" } }, { ...first, profile: { ...first.profile, profileId: "\0" } }]) expect(() => browserAuthRecipient(scope)).toThrow(/identity/);
  });
});

describe.skipIf(process.platform !== "linux")("private shared recipient storage", () => {
  it("creates private canonical directories without inherited default ACL access", async () => {
    const dataDir = await root();
    await run("/usr/bin/setfacl", ["-m", "d:u::rwx,d:g::r-x,d:o::r--", dataDir]);
    const directory = await prepareBrowserRecipientDataDir(dataDir, first, () => {});
    expect(directory).toBe(browserRecipientDataDir(dataDir, first));
    expect((await lstat(directory)).mode & 0o777).toBe(0o700);
    expect((await run("/usr/bin/getfacl", ["-cpn", directory])).stdout.trim().split("\n").sort()).toEqual(["group::---", "other::---", "user::rwx"]);
    await expect(prepareBrowserRecipientDataDir(dataDir, second, () => {})).resolves.toBe(directory);
  });
  it("shares encrypted state between profile members while keeping other profiles and default bots separate", async () => {
    const dataDir = await root(), shared = await prepareBrowserRecipientDataDir(dataDir, first, () => {});
    const other = { ...first, profile: { ...first.profile, partitionId: "p-other" } };
    const otherDir = await prepareBrowserRecipientDataDir(dataDir, other, () => {});
    const vault = { version: 1 as const, updatedAt: Date.now(), cookies: [], localStorageByOrigin: { "https://example.test": { session: "fixture-secret" } } };
    const key = Buffer.alloc(32, 7);
    await saveEncryptedVault(shared, browserRecipientVaultId(first), key, vault, "p-work");
    expect(await loadEncryptedVault(browserRecipientDataDir(dataDir, second), browserRecipientVaultId(second), key, undefined, "p-work")).toEqual(vault);
    expect(await loadEncryptedVault(otherDir, browserRecipientVaultId(other), key, undefined, "p-work")).toBeNull();
    expect(await loadEncryptedVault(dataDir, "bot-a", key, undefined, "p-work")).toBeNull();
    const encrypted = (await readdir(join(shared, "auth-vault"), { recursive: true })).filter(name => name.endsWith(".enc"));
    expect(encrypted).toHaveLength(1);
    expect((await readFile(join(shared, "auth-vault", encrypted[0]))).includes(Buffer.from("fixture-secret"))).toBe(false);
  });
  it("refuses unsafe existing directories and symbolic recipient parents", async () => {
    const dataDir = await root(), parent = join(dataDir, "browser-profiles");
    await mkdir(parent, { mode: 0o755 });
    await expect(prepareBrowserRecipientDataDir(dataDir, first, () => {})).rejects.toThrow(/private/);
    await rm(parent, { recursive: true });
    const foreign = await root(); await symlink(foreign, parent);
    await expect(prepareBrowserRecipientDataDir(dataDir, first, () => {})).rejects.toThrow(/private/);
    expect((await lstat(parent)).isSymbolicLink()).toBe(true);
  });
  it("rejects cancellation and changed recipient membership across asynchronous preparation", async () => {
    const dataDir = await root();
    await expect(prepareBrowserRecipientDataDir(dataDir, first, () => { throw new Error("cancelled"); })).rejects.toThrow(/cancelled/);
    const mutable = { ...first, profile: { ...first.profile } }; let calls = 0;
    await expect(prepareBrowserRecipientDataDir(dataDir, mutable, () => { if (++calls === 2) mutable.profile.partitionId = "p-other"; })).rejects.toThrow(/authority changed/);
  });
});


function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
async function removeProfile(dataDir: string, scope = first) {
  return withBrowserProfileDataLock(dataDir, scope.profile, () => {}, async lock => {
    const captured = await captureBrowserProfileData(lock, () => {});
    try { return await captured.remove(() => {}); } finally { await captured.close(); }
  });
}

describe.skipIf(process.platform !== "linux")("explicit shared recipient cleanup", () => {
  it("deletes only the captured profile workspace, binding and key while another member alone retains them", async () => {
    const dataDir = await root(), directory = await prepareBrowserRecipientDataDir(dataDir, first, () => {});
    const sibling = await prepareBrowserRecipientDataDir(dataDir, { ...first, profile: { ...first.profile, partitionId: "p-sibling" } }, () => {});
    await mkdir(join(directory, "workspace"), { mode: 0o700 });
    await writeFile(join(directory, "workspace", "work"), "private-work", { mode: 0o600 });
    await writeFile(join(directory, ".physical-browser.json"), "binding", { mode: 0o600 });
    await writeFile(join(directory, ".browser-auth-key"), "key", { mode: 0o600 });
    await writeFile(join(sibling, "retained"), "sibling", { mode: 0o600 });
    await writeFile(join(dataDir, "default-bot"), "default", { mode: 0o600 });
    await prepareBrowserRecipientDataDir(dataDir, second, () => {});
    expect(await readFile(join(directory, ".physical-browser.json"), "utf8")).toBe("binding");
    await removeProfile(dataDir);
    await expect(lstat(directory)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(sibling, "retained"), "utf8")).toBe("sibling");
    expect(await readFile(join(dataDir, "default-bot"), "utf8")).toBe("default");
  });
  it("deletes the exact quiesced Qutebrowser mount with its provisioned cua ACL while keeping the binding private", async () => {
    const dataDir = await root(), directory = await prepareBrowserRecipientDataDir(dataDir, first, () => {});
    const mount = qutebrowserProfileMount(browserRecipientOwnerId(first), directory);
    await prepareLocalBrowserProfile(mount.source);
    expect((await lstat(mount.source)).mode & 0o777).toBe(0o770);
    expect((await run("/usr/bin/getfacl", ["-cpn", mount.source])).stdout).toContain("user:1000:rwx");
    await writeFile(join(directory, ".physical-browser.json"), "binding", { mode: 0o600 });
    await removeProfile(dataDir);
    await expect(lstat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it.each(["wrong-path", "wrong-type", "foreign-grant", "foreign-group", "nonempty", "foreign-owner", "unsafe-binding", "unsafe-parent"])("preserves the profile binding when a provisioned qute mount has %s", async change => {
    const dataDir = await root(), directory = await prepareBrowserRecipientDataDir(dataDir, first, () => {});
    const mount = qutebrowserProfileMount(browserRecipientOwnerId(first), directory), binding = join(directory, ".physical-browser.json");
    await prepareLocalBrowserProfile(mount.source); await writeFile(binding, "retained-binding", { mode: 0o600 });
    if (change === "wrong-path") await rename(mount.source, `${mount.source}-other`);
    if (change === "wrong-type") { await rm(mount.source, { recursive: true }); await writeFile(mount.source, "unexpected", { mode: 0o600 }); }
    if (change === "foreign-grant") await run("/usr/bin/setfacl", ["-m", "u:65534:r-x", mount.source]);
    if (change === "foreign-group") await run("/usr/bin/setfacl", ["-m", "g:65534:rwx", mount.source]);
    if (change === "nonempty") await writeFile(join(mount.source, "unpurged-state"), "retained", { mode: 0o600 });
    if (change === "foreign-owner") await run("sudo", ["-n", "chown", "65534:65534", mount.source]);
    if (change === "unsafe-binding") await chmod(binding, 0o660);
    if (change === "unsafe-parent") await chmod(join(directory, "qutebrowser-profiles"), 0o750);
    await expect(removeProfile(dataDir)).rejects.toThrow();
    expect(await readFile(binding, "utf8")).toBe("retained-binding");
    if (change === "nonempty") expect(await readFile(join(mount.source, "unpurged-state"), "utf8")).toBe("retained");
  });
  it("keeps originally absent storage absent and rejects storage created after capture", async () => {
    const dataDir = await root();
    await removeProfile(dataDir);
    expect(await readdir(dataDir)).toEqual([]);
    await withBrowserProfileDataLock(dataDir, first.profile, () => {}, async lock => {
      const captured = await captureBrowserProfileData(lock, () => {});
      try {
        const directory = await prepareBrowserRecipientDataDir(dataDir, first, () => {});
        await expect(captured.remove(() => {})).rejects.toThrow(/absent.*replaced/);
        expect((await lstat(directory)).isDirectory()).toBe(true);
      } finally { await captured.close(); }
    });
  });
  it("preserves both replacement storage and the original binding when the captured inode changes", async () => {
    const dataDir = await root(), directory = await prepareBrowserRecipientDataDir(dataDir, first, () => {});
    await writeFile(join(directory, ".physical-browser.json"), "old-binding", { mode: 0o600 });
    await withBrowserProfileDataLock(dataDir, first.profile, () => {}, async lock => {
      const captured = await captureBrowserProfileData(lock, () => {});
      try {
        await rename(directory, `${directory}-old`);
        await mkdir(directory, { mode: 0o700 });
        await writeFile(join(directory, "replacement"), "untouched", { mode: 0o600 });
        await expect(captured.remove(() => {})).rejects.toThrow(/changed/);
        expect(await readFile(join(`${directory}-old`, ".physical-browser.json"), "utf8")).toBe("old-binding");
        expect(await readFile(join(directory, "replacement"), "utf8")).toBe("untouched");
      } finally { await captured.close(); }
    });
  });
  it("does not treat disappearance of a captured recipient as original absence", async () => {
    const dataDir = await root(), directory = await prepareBrowserRecipientDataDir(dataDir, first, () => {});
    await withBrowserProfileDataLock(dataDir, first.profile, () => {}, async lock => {
      const captured = await captureBrowserProfileData(lock, () => {});
      try { await rm(directory, { recursive: true }); await expect(captured.remove(() => {})).rejects.toMatchObject({ code: "ENOENT" }); }
      finally { await captured.close(); }
    });
  });
  it("preflights symbolic descendants before deleting any file or the physical binding", async () => {
    const dataDir = await root(), directory = await prepareBrowserRecipientDataDir(dataDir, first, () => {}), foreign = await root();
    await writeFile(join(foreign, "retained"), "foreign", { mode: 0o600 });
    await writeFile(join(directory, ".physical-browser.json"), "binding", { mode: 0o600 });
    await writeFile(join(directory, "ordinary"), "untouched", { mode: 0o600 });
    await symlink(foreign, join(directory, "linked"));
    await expect(removeProfile(dataDir)).rejects.toThrow(/privately owned/);
    expect(await readFile(join(directory, ".physical-browser.json"), "utf8")).toBe("binding");
    expect(await readFile(join(directory, "ordinary"), "utf8")).toBe("untouched");
    expect(await readFile(join(foreign, "retained"), "utf8")).toBe("foreign");
  });
  it("refuses real foreign ownership and unrelated ACL entries without deleting the binding", async () => {
    const dataDir = await root(), directory = await prepareBrowserRecipientDataDir(dataDir, first, () => {});
    await writeFile(join(directory, ".physical-browser.json"), "binding", { mode: 0o600 });
    const foreign = join(directory, "foreign"); await writeFile(foreign, "foreign", { mode: 0o600 });
    await run("sudo", ["-n", "chown", "65534:65534", foreign]);
    expect((await lstat(foreign)).uid).toBe(65534);
    await expect(removeProfile(dataDir)).rejects.toThrow(/privately owned/);
    expect(await readFile(join(directory, ".physical-browser.json"), "utf8")).toBe("binding");
    await rm(foreign);
    await run("/usr/bin/setfacl", ["-m", "u:65534:r--,m::---", directory]);
    await expect(removeProfile(dataDir)).rejects.toThrow(/ACL/);
    expect(await readFile(join(directory, ".physical-browser.json"), "utf8")).toBe("binding");
  });
  it("cancels before cleanup and refuses captures outside their active transaction", async () => {
    const dataDir = await root(), directory = await prepareBrowserRecipientDataDir(dataDir, first, () => {});
    await writeFile(join(directory, ".physical-browser.json"), "binding", { mode: 0o600 });
    let stale!: Parameters<typeof captureBrowserProfileData>[0];
    await withBrowserProfileDataLock(dataDir, first.profile, () => {}, async lock => {
      stale = lock; const captured = await captureBrowserProfileData(lock, () => {});
      try { await expect(captured.remove(() => { throw new Error("cancelled"); })).rejects.toThrow(/cancelled/); }
      finally { await captured.close(); }
    });
    await expect(captureBrowserProfileData(stale, () => {})).rejects.toThrow(/active/);
    expect(await readFile(join(directory, ".physical-browser.json"), "utf8")).toBe("binding");
  });
  it("restores the original binding in the same held recipient if authority expires during final removal", async () => {
    const dataDir = await root(), directory = await prepareBrowserRecipientDataDir(dataDir, first, () => {}), binding = join(directory, ".physical-browser.json");
    await writeFile(binding, "retained-binding", { mode: 0o600 });
    await withBrowserProfileDataLock(dataDir, first.profile, () => {}, async lock => {
      const captured = await captureBrowserProfileData(lock, () => {});
      try {
        await expect(captured.remove(() => { if (!existsSync(binding)) throw new Error("authority expired"); })).rejects.toThrow(/authority expired/);
        expect(await readFile(binding, "utf8")).toBe("retained-binding");
        expect((await lstat(binding)).mode & 0o777).toBe(0o600);
      } finally { await captured.close(); }
    });
  });
  it("serializes delete then recreate for one canonical partition while unrelated partitions proceed", async () => {
    const dataDir = await root(), directory = await prepareBrowserRecipientDataDir(dataDir, first, () => {});
    const entered = deferred(), finish = deferred(), order: string[] = [];
    const deletion = withBrowserProfileDataLock(dataDir, first.profile, () => {}, async lock => {
      const captured = await captureBrowserProfileData(lock, () => {});
      try { entered.resolve(); await finish.promise; await captured.remove(() => {}); order.push("deleted"); }
      finally { await captured.close(); }
    });
    await entered.promise;
    const creation = withBrowserProfileDataLock(join(dataDir, "."), { ...first.profile, profileId: "renamed" }, () => {}, async () => {
      order.push("created"); await prepareBrowserRecipientDataDir(dataDir, second, () => {});
    });
    await withBrowserProfileDataLock(dataDir, { ...first.profile, partitionId: "independent" }, () => {}, async () => { order.push("independent"); });
    expect(order).toEqual(["independent"]);
    finish.resolve(); await Promise.all([deletion, creation]);
    expect(order).toEqual(["independent", "deleted", "created"]);
    expect((await lstat(directory)).isDirectory()).toBe(true);
  });
  it("rejects a symlinked data root before accepting a transaction", async () => {
    const dataDir = await root(), aliasRoot = await root(), alias = join(aliasRoot, "alias");
    await symlink(dataDir, alias);
    await expect(withBrowserProfileDataLock(alias, first.profile, () => {}, async () => "unexpected")).rejects.toThrow(/canonical/);
    expect(await readdir(dataDir)).toEqual([]);
  });
  it("separates secret-state cleanup from workspace files so >1,024 workspace entries, symlinks, and mode diffs never block profile deletion", async () => {
    const dataDir = await root(), directory = await prepareBrowserRecipientDataDir(dataDir, first, () => {});
    const external = await root();
    await writeFile(join(external, "retained"), "outside", { mode: 0o600 });
    await mkdir(join(directory, "auth-vault"), { mode: 0o700 });
    await writeFile(join(directory, "auth-vault", "session.enc"), "ciphertext", { mode: 0o600 });
    await writeFile(join(directory, ".physical-browser.json"), "binding", { mode: 0o600 });
    const home = join(directory, "vm-homes", "guest-home");
    await mkdir(home, { recursive: true, mode: 0o700 });
    await symlink(external, join(home, "linked-dir"));
    await writeFile(join(home, "public-mode.txt"), "readable", { mode: 0o644 });
    const readonlySub = join(home, "ro-sub");
    await mkdir(readonlySub, { mode: 0o700 });
    await writeFile(join(readonlySub, "file"), "inside-ro", { mode: 0o600 });
    await chmod(readonlySub, 0o500);
    for (let batch = 0; batch < 12; batch++) {
      const sub = join(home, `batch-${batch}`);
      await mkdir(sub, { mode: 0o700 });
      await Promise.all(Array.from({ length: 100 }, (_, i) => writeFile(join(sub, `f-${i}`), "x", { mode: 0o644 })));
    }
    await removeProfile(dataDir);
    await expect(lstat(directory)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(external, "retained"), "utf8")).toBe("outside");
  });
  it("bounds descriptors in deep workspaces, cleans secrets, preserves the binding and completes a later retry", async () => {
    const dataDir = await root(), directory = await prepareBrowserRecipientDataDir(dataDir, first, () => {});
    const workspace = join(directory, "workspace"), binding = join(directory, ".physical-browser.json");
    await mkdir(workspace, { mode: 0o700 });
    let deep = workspace;
    for (let depth = 0; depth < 80; depth++) { deep = join(deep, "d"); await mkdir(deep, { mode: 0o700 }); }
    await writeFile(join(deep, "work"), "retained-work", { mode: 0o600 });
    await writeFile(binding, "verified-binding", { mode: 0o600 });
    await writeFile(join(directory, ".browser-auth-key"), "secret-key", { mode: 0o600 });
    await mkdir(join(directory, "auth-vault"), { mode: 0o700 });
    await writeFile(join(directory, "auth-vault", "state.enc"), "encrypted-state", { mode: 0o600 });
    const baseline = readdirSync(`/proc/${process.pid}/fd`).length;
    let maximum = baseline;
    await withBrowserProfileDataLock(dataDir, first.profile, () => {}, async lock => {
      const captured = await captureBrowserProfileData(lock, () => {});
      try {
        expect(await captured.remove(() => { maximum = Math.max(maximum, readdirSync(`/proc/${process.pid}/fd`).length); })).toEqual({ removed: false, workspaceRetained: true });
      } finally { await captured.close(); }
    });
    expect(maximum - baseline).toBeLessThanOrEqual(42);
    expect(readdirSync(`/proc/${process.pid}/fd`).length).toBeLessThanOrEqual(baseline);
    expect(await readdir(directory)).toEqual([".physical-browser.json", "workspace"]);
    expect(await readFile(binding, "utf8")).toBe("verified-binding");
    expect(await readFile(join(deep, "work"), "utf8")).toBe("retained-work");
    await rm(workspace, { recursive: true });
    expect(await removeProfile(dataDir)).toEqual({ removed: true, workspaceRetained: false });
    await expect(lstat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("retains inaccessible workspace ownership while cleaning secrets and retries after permissions are restored", async () => {
    const dataDir = await root(), directory = await prepareBrowserRecipientDataDir(dataDir, first, () => {});
    const workspace = join(directory, "workspace"), inaccessible = join(workspace, "foreign"), binding = join(directory, ".physical-browser.json");
    await mkdir(inaccessible, { recursive: true, mode: 0o700 });
    await writeFile(join(inaccessible, "work"), "retained-work", { mode: 0o600 });
    await writeFile(binding, "verified-binding", { mode: 0o600 });
    await writeFile(join(directory, ".browser-auth-key"), "secret", { mode: 0o600 });
    await run("sudo", ["-n", "chown", "65534:65534", inaccessible]);
    try {
      expect(await removeProfile(dataDir)).toEqual({ removed: false, workspaceRetained: true });
      expect(await readFile(binding, "utf8")).toBe("verified-binding");
      await expect(lstat(join(directory, ".browser-auth-key"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally { await run("sudo", ["-n", "chown", `${process.getuid!()}:${process.getgid!()}`, inaccessible]); }
    expect(await removeProfile(dataDir)).toEqual({ removed: true, workspaceRetained: false });
    await expect(lstat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("keeps FIFO ownership through a cancelled waiter and releases failed transactions", async () => {
    const dataDir = await root(), entered = deferred(), finish = deferred(), order: string[] = []; let live = true;
    const firstRun = withBrowserProfileDataLock(dataDir, first.profile, () => {}, async () => { entered.resolve(); await finish.promise; order.push("first"); });
    await entered.promise;
    const cancelled = withBrowserProfileDataLock(dataDir, first.profile, () => { if (!live) throw new Error("cancelled"); }, async () => { order.push("unexpected"); });
    const failure = expect(cancelled).rejects.toThrow(/cancelled/);
    const last = withBrowserProfileDataLock(dataDir, first.profile, () => {}, async () => { order.push("last"); throw new Error("fixture failure"); });
    const lastFailure = expect(last).rejects.toThrow(/fixture failure/);
    live = false; expect(order).toEqual([]); finish.resolve();
    await Promise.all([firstRun, failure, lastFailure]);
    expect(order).toEqual(["first", "last"]);
    await expect(withBrowserProfileDataLock(dataDir, first.profile, () => {}, async () => "released")).resolves.toBe("released");
  });
});
