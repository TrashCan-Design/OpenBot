import { execFile, spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, lstat, symlink, writeFile, readFile, readdir, readlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { vpsBrowserProfileMount, vpsBrowserProfileSshArgs, prepareVpsBrowserProfileProgram, prepareLocalBrowserProfile, discoverGuestBrowserProfilesProgram, purgeGuestBrowserProfileProgram, retainedBrowserProfilesExist, retainedBrowserProfileProbeProgram, readNativeProfileBinding, saveNativeProfileBinding } from "./vps-browser-profile.ts";
import { qutebrowserGuestPrograms } from "./host/native-browser-guest.ts";
import { browserRecipientOwnerId, browserRecipientDataDir } from "./browser-profile-scope.ts";
const run = promisify(execFile);

describe("remote native profile planning", () => {
  it("requires an explicit remote base and never substitutes the server's local data root", () => {
    expect(vpsBrowserProfileMount({}, "bot")).toBeNull();
    expect(vpsBrowserProfileMount({ vps: { browserDataDir: "/remote/private" } }, "openbot-shared-desktop:seat")).toBeNull();
    const mount = vpsBrowserProfileMount({ vps: { browserDataDir: "/remote/private" } }, "bot")!;
    expect(mount.source).toMatch(/^\/remote\/private\/qutebrowser-profiles\/[a-f0-9]{64}$/);
    expect(mount.destination).toMatch(/^\/home\/cua\/.local\/share\/openbot-qute\/[a-f0-9]{64}$/);
    expect(vpsBrowserProfileMount({ vps: { browserDataDir: "/remote/other" } }, "bot")!.source).not.toBe(mount.source);
  });
  it("constructs one quoted SSH protocol command and rejects alias, base and mount escape attempts", () => {
    const base = "/remote/private", mount = vpsBrowserProfileMount({ vps: { browserDataDir: base } }, "bot")!;
    const args = vpsBrowserProfileSshArgs("fixture-vps", base, mount.source, "/fixture/ssh-config");
    expect(args.slice(0, 2)).toEqual(["-F", "/fixture/ssh-config"]);
    expect(args.at(-2)).toBe("fixture-vps");
    expect(args.at(-1)).toContain("python3 -I -c '");
    expect(args.at(-1)).toContain(`'${mount.source}'`);
    for (const alias of ["-oProxyCommand=id", "host;id", "ssh://host"]) expect(() => vpsBrowserProfileSshArgs(alias, base, mount.source)).toThrow();
    for (const source of [base, `${mount.source}/../foreign`, `/foreign/qutebrowser-profiles/${"a".repeat(64)}`]) expect(() => vpsBrowserProfileSshArgs("host", base, source)).toThrow();
  });
});

it.skipIf(process.platform !== "linux")("prepares the actual private filesystem and named guest ACL without widening other access", async () => {
  const base = await mkdtemp(join(tmpdir(), "openbot-vps-profile-"));
  try {
    const mount = vpsBrowserProfileMount({ vps: { browserDataDir: base } }, "fixture")!;
    const first = JSON.parse((await run("python3", ["-I", "-c", prepareVpsBrowserProfileProgram, base, mount.source])).stdout);
    const identity = await lstat(mount.source);
    expect(first).toEqual({ source: mount.source, owner: process.getuid!() });
    await run("python3", ["-I", "-c", prepareVpsBrowserProfileProgram, base, mount.source]);
    expect((await lstat(mount.source)).ino).toBe(identity.ino);
    const acl = (await run("/usr/bin/getfacl", ["-cpn", mount.source])).stdout;
    expect(acl).toContain("user:1000:rwx"); expect(acl).toContain("default:user:1000:rwx"); expect(acl).toContain("other::---");
    expect((await lstat(base)).mode & 0o077).toBe(0);
  } finally { await rm(base, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== "linux")("refuses symlinked or accessible remote roots before creating a profile", async () => {
  const directory = await mkdtemp(join(tmpdir(), "openbot-vps-unsafe-"));
  try {
    const actual = join(directory, "actual"), link = join(directory, "link"); await mkdir(actual); await symlink(actual, link);
    const source = vpsBrowserProfileMount({ vps: { browserDataDir: link } }, "bot")!.source;
    await expect(run("python3", ["-I", "-c", prepareVpsBrowserProfileProgram, link, source])).rejects.toThrow();
    const accessible = join(directory, "accessible"); await mkdir(accessible, { mode: 0o755 });
    await expect(run("python3", ["-I", "-c", prepareVpsBrowserProfileProgram, accessible, vpsBrowserProfileMount({ vps: { browserDataDir: accessible } }, "bot")!.source])).rejects.toThrow();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== "linux")("refuses local symlinks and foreign roots without changing their permissions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "openbot-local-private-"));
  try {
    const foreign = join(directory, "foreign"), parent = join(directory, "qutebrowser-profiles"), source = join(parent, "a".repeat(64));
    await mkdir(foreign, { mode: 0o755 }); await mkdir(parent, { mode: 0o700 }); await symlink(foreign, source);
    const before = await lstat(foreign);
    await expect(prepareLocalBrowserProfile(source)).rejects.toThrow();
    expect((await lstat(foreign)).mode).toBe(before.mode);
    expect((await lstat(source)).isSymbolicLink()).toBe(true);
    await expect(prepareLocalBrowserProfile(`/usr/qutebrowser-profiles/${"b".repeat(64)}`)).rejects.toThrow();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== "linux")("keeps a safely owned public data root unchanged while local plaintext profile parents stay private", async () => {
  const directory = await mkdtemp(join(tmpdir(), "openbot-local-data-root-"));
  try {
    const { chmod } = await import("node:fs/promises"); await chmod(directory, 0o755);
    const source = join(directory, "qutebrowser-profiles", "a".repeat(64));
    await prepareLocalBrowserProfile(source);
    expect((await lstat(directory)).mode & 0o777).toBe(0o755);
    expect((await lstat(join(directory, "qutebrowser-profiles"))).mode & 0o077).toBe(0);
    expect((await run("/usr/bin/getfacl", ["-cpn", source])).stdout).toContain("other::---");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== "linux")("discovers retained recipient markers after a restart and purges only the matched profile inode", async () => {
  const root = await mkdtemp(join(tmpdir(), "openbot-retained-profiles-")), bot = createHash("sha256").update("fixture").digest("hex"), session = "bot-retained-fixture";
  const profile = join(root, createHash("sha256").update(session).digest("hex"));
  try {
    await mkdir(profile, { mode: 0o700 });
    const { writeFile, readFile } = await import("node:fs/promises");
    await writeFile(join(profile, ".openbot-profile"), `openbot-qutebrowser-v1\n${bot}\n${session}\nteam\n`, { mode: 0o600 });
    await writeFile(join(profile, "private-cookie-state"), "authentication", { mode: 0o600 });
    await writeFile(join(root, "sibling-marker"), "retained", { mode: 0o600 });
    const profiles = JSON.parse((await run("/usr/bin/python3", ["-I", "-c", discoverGuestBrowserProfilesProgram, root, bot])).stdout);
    expect(profiles).toHaveLength(1); expect(profiles[0]).toMatchObject({ profile, session, record: null });
    await expect(run("/usr/bin/python3", ["-I", "-c", discoverGuestBrowserProfilesProgram, root, "f".repeat(64)])).rejects.toThrow();
    expect(await readFile(join(profile, "private-cookie-state"), "utf8")).toBe("authentication");
    await expect(run("/usr/bin/python3", ["-I", "-c", purgeGuestBrowserProfileProgram, profile, JSON.stringify({ ...profiles[0], profileInode: profiles[0].profileInode + 1 })])).rejects.toThrow();
    expect(await readFile(join(profile, "private-cookie-state"), "utf8")).toBe("authentication");
    await run("/usr/bin/python3", ["-I", "-c", purgeGuestBrowserProfileProgram, profile, JSON.stringify(profiles[0])]);
    await expect(lstat(profile)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(root, "sibling-marker"), "utf8")).toBe("retained");
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== "linux")("proves a missing or empty native recipient before requiring a desktop runtime", async () => {
  const base = await mkdtemp(join(tmpdir(), "openbot-native-absence-"));
  const mount = vpsBrowserProfileMount({ vps: { browserDataDir: base } }, "legacy-vps")!;
  try {
    expect(await retainedBrowserProfilesExist(mount.source)).toBe(false);
    await prepareLocalBrowserProfile(mount.source);
    expect(JSON.parse((await run("python3", ["-I", "-c", retainedBrowserProfileProbeProgram, base, mount.source, "", "remote"])).stdout)).toBe(false);
    const retained = join(mount.source, createHash("sha256").update("native-session").digest("hex"));
    await mkdir(retained, { mode: 0o700 });
    expect(await retainedBrowserProfilesExist(mount.source)).toBe(true);
    expect(await retainedBrowserProfilesExist(mount.source, "native-session")).toBe(true);
    expect(await retainedBrowserProfilesExist(mount.source, "sibling-session")).toBe(false);
    expect(JSON.parse((await run("python3", ["-I", "-c", retainedBrowserProfileProbeProgram, base, mount.source, "", "remote"])).stdout)).toBe(true);
  } finally { await rm(base, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== "linux")("refuses inaccessible or replaced native paths instead of declaring absence", async () => {
  const base = await mkdtemp(join(tmpdir(), "openbot-native-unknown-"));
  const source = vpsBrowserProfileMount({ vps: { browserDataDir: base } }, "fixture")!.source;
  try {
    await mkdir(join(base, "qutebrowser-profiles"), { mode: 0o700 });
    await symlink(join(base, "missing"), source);
    await expect(retainedBrowserProfilesExist(source)).rejects.toThrow();
    await rm(source); await prepareLocalBrowserProfile(source);
    await run("/usr/bin/setfacl", ["-m", "u:65534:rwx", source]);
    await expect(retainedBrowserProfilesExist(source)).rejects.toThrow();
  } finally { await rm(base, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== "linux")("discovers only the requested cold session while retaining even an invalid sibling marker", async () => {
  const root = await mkdtemp(join(tmpdir(), "openbot-session-purge-")), bot = createHash("sha256").update("fixture").digest("hex"), session = "reset-session";
  const profile = join(root, createHash("sha256").update(session).digest("hex")), sibling = join(root, "b".repeat(64));
  try {
    await mkdir(profile, { mode: 0o700 }); await mkdir(sibling, { mode: 0o700 });
    const { writeFile, readFile } = await import("node:fs/promises");
    await writeFile(join(profile, ".openbot-profile"), `openbot-qutebrowser-v1\n${bot}\n${session}\nteam\n`, { mode: 0o600 });
    await writeFile(join(sibling, ".openbot-profile"), "foreign marker", { mode: 0o600 });
    const found = JSON.parse((await run("python3", ["-I", "-c", discoverGuestBrowserProfilesProgram, root, bot, session])).stdout);
    expect(found).toHaveLength(1); expect(found[0].session).toBe(session);
    await run("python3", ["-I", "-c", purgeGuestBrowserProfileProgram, profile, JSON.stringify(found[0])]);
    expect(await readFile(join(sibling, ".openbot-profile"), "utf8")).toBe("foreign marker");
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== "linux")("normalizes inherited default access before private guest use instead of weakening retained cleanup", async () => {
  const base = await mkdtemp(join(tmpdir(), "openbot-inherited-profile-acl-"));
  const source = vpsBrowserProfileMount({ vps: { browserDataDir: base } }, "fixture")!.source;
  try {
    await run("/usr/bin/setfacl", ["-m", "d:u::rwx,d:g::r-x,d:o::rw-", base]);
    await mkdir(source, { recursive: true, mode: 0o700 });
    const inherited = (await run("/usr/bin/getfacl", ["-cpn", source])).stdout;
    expect((await lstat(source)).mode & 0o077).toBe(0);
    expect(inherited).toContain("default:group::r-x"); expect(inherited).toContain("default:other::rw-");
    await expect(retainedBrowserProfilesExist(source)).rejects.toThrow();
    await prepareLocalBrowserProfile(source);
    const prepared = (await run("/usr/bin/getfacl", ["-cpn", source])).stdout;
    expect(prepared).toContain("default:group::---"); expect(prepared).toContain("default:other::---");
    expect(await retainedBrowserProfilesExist(source)).toBe(false);
  } finally { await rm(base, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== "linux")("persists a private profile-owned physical binding independently of creator and refuses a different daemon", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "openbot-profile-binding-")), profile = { profileId: "work", partitionId: "shared-work" };
  const scope = { botId: "creator", profile }, binding = { version: 1 as const, partitionId: profile.partitionId, ownerId: browserRecipientOwnerId(scope), computer: "vps" as const, alias: "fixture-vps", remoteBase: "/srv/openbot-private", daemonId: "fixture-daemon" };
  try {
    expect(await readNativeProfileBinding(dataDir, profile, () => {})).toBeUndefined();
    await saveNativeProfileBinding(dataDir, profile, binding, () => {});
    expect(await readNativeProfileBinding(dataDir, profile, () => {})).toEqual(binding);
    const directory = browserRecipientDataDir(dataDir, { botId: "other-member", profile });
    expect(directory).toBe(browserRecipientDataDir(dataDir, scope));
    expect((await lstat(join(directory, ".physical-browser.json"))).mode & 0o077).toBe(0);
    await expect(saveNativeProfileBinding(dataDir, profile, { ...binding, daemonId: "other-daemon" }, () => {})).rejects.toThrow("bound to another desktop");
    expect(await readNativeProfileBinding(dataDir, { profileId: "other", partitionId: "other-work" }, () => {})).toBeUndefined();
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== "linux")("refuses replaced or partial physical binding records without touching a foreign file", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "openbot-profile-binding-refusal-")), profile = { profileId: "work", partitionId: "shared-work" };
  const binding = { version: 1 as const, partitionId: profile.partitionId, ownerId: browserRecipientOwnerId({ botId: "member", profile }), computer: "vm" as const, alias: null, remoteBase: null, daemonId: "fixture-daemon" };
  const { writeFile, readFile } = await import("node:fs/promises");
  try {
    await saveNativeProfileBinding(dataDir, profile, binding, () => {});
    const path = join(browserRecipientDataDir(dataDir, { botId: "member", profile }), ".physical-browser.json"), foreign = join(dataDir, "foreign");
    await writeFile(foreign, "foreign recipient", { mode: 0o600 }); await rm(path); await symlink(foreign, path);
    await expect(readNativeProfileBinding(dataDir, profile, () => {})).rejects.toThrow();
    expect(await readFile(foreign, "utf8")).toBe("foreign recipient");
    await rm(path); await writeFile(path, '{"version":', { mode: 0o600 });
    await expect(readNativeProfileBinding(dataDir, profile, () => {})).rejects.toThrow();
    expect(await readFile(foreign, "utf8")).toBe("foreign recipient");
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

it.each(["win32", "darwin"] as const)("proves local native absence on %s without requiring Linux tools and preserves retained state", async (platform) => {
  const base = await mkdtemp(join(tmpdir(), "openbot-native-portable-"));
  const source = join(base, "qutebrowser-profiles", "a".repeat(64));
  const { writeFile } = await import("node:fs/promises");
  vi.stubGlobal("process", { ...process, platform });
  try {
    expect(await retainedBrowserProfilesExist(source)).toBe(false);
    await mkdir(source, { recursive: true });
    expect(await retainedBrowserProfilesExist(source)).toBe(false);
    await writeFile(join(source, "retained-profile"), "native state");
    await expect(retainedBrowserProfilesExist(source)).rejects.toThrow("verified Linux cleanup");
    await rm(source, { recursive: true });
    await writeFile(source, "foreign file");
    await expect(retainedBrowserProfilesExist(source)).rejects.toThrow("verified Linux cleanup");
    await rm(source);
    await symlink(base, source, "junction");
    await expect(retainedBrowserProfilesExist(source)).rejects.toThrow("verified Linux cleanup");
  } finally { vi.unstubAllGlobals(); await rm(base, { recursive: true, force: true }); }
});


it.skipIf(process.platform !== "linux")("ignores a real unrelated non-dumpable daemon while refusing browser launchers and visible profile holders", async () => {
  const root = await mkdtemp(join(tmpdir(), "openbot-proc-permissions-")), session = "inactive-session", bot = "a".repeat(64);
  const profile = join(root, createHash("sha256").update(session).digest("hex")), owner = join(profile, ".openbot-owner");
  const executable = join(root, "host-daemon"), source = join(root, "daemon.c");
  const children: ReturnType<typeof spawn>[] = [];
  const start = async (command: string, args: string[], argv0?: string) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], ...(argv0 === undefined ? {} : { argv0 }) });
    children.push(child);
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", code => reject(new Error(`Daemon exited before readiness: ${code}`)));
      child.stdout!.once("data", () => resolve());
    });
    return child;
  };
  const stop = async (child: ReturnType<typeof spawn>) => {
    const exited = new Promise<void>(resolve => child.once("exit", () => resolve()));
    child.kill("SIGKILL"); await exited;
  };
  const discover = () => run("/usr/bin/python3", ["-I", "-c", discoverGuestBrowserProfilesProgram, root, bot, session]);
  const reconcile = () => run("/usr/bin/python3", ["-I", "-c", qutebrowserGuestPrograms.owner, profile]);
  const refuses = async () => {
    await expect(discover()).rejects.toThrow();
    await writeFile(owner, '{"pid":', { mode: 0o600 });
    await expect(reconcile()).rejects.toThrow();
    expect(await readFile(owner, "utf8")).toBe('{"pid":');
    await rm(owner);
  };
  try {
    await mkdir(profile, { mode: 0o700 });
    await writeFile(join(profile, ".openbot-profile"), `openbot-qutebrowser-v1\n${bot}\n${session}\nteam\n`, { mode: 0o600 });
    await writeFile(join(profile, "retained"), "authentication", { mode: 0o600 });
    await writeFile(source, `#include <sys/prctl.h>
#include <fcntl.h>
#include <stdio.h>
#include <unistd.h>
int main(int argc, char **argv) {
  if (argc > 2 && open(argv[2], O_RDONLY | O_DIRECTORY) < 0) return 1;
  if (argv[1][0] == '0' && prctl(PR_SET_DUMPABLE, 0) != 0) return 2;
  puts("ready"); fflush(stdout);
  for (;;) pause();
}
`);
    await run("cc", [source, "-o", executable]);
    const unrelated = await start(executable, ["0"]);
    expect((await lstat(`/proc/${unrelated.pid}`)).uid).toBe(process.getuid!());
    await expect(readdir(`/proc/${unrelated.pid}/fd`)).rejects.toMatchObject({ code: "EACCES" });
    await expect(readlink(`/proc/${unrelated.pid}/fd/0`)).rejects.toMatchObject({ code: "EACCES" });
    expect((JSON.parse((await discover()).stdout) as { profile: string }[]).map(row => row.profile)).toEqual([profile]);
    await writeFile(owner, '{"pid":', { mode: 0o600 }); await reconcile();
    await expect(lstat(owner)).rejects.toMatchObject({ code: "ENOENT" });
    await stop(unrelated);
    const launcher = await start("/usr/bin/python3", ["-u", "-c", "import ctypes,time; assert ctypes.CDLL(None).prctl(4,0,0,0,0)==0; print('ready',flush=True); time.sleep(60)"]);
    await expect(readdir(`/proc/${launcher.pid}/fd`)).rejects.toMatchObject({ code: "EACCES" });
    await refuses(); await stop(launcher);
    const unknown = await start(executable, ["0"], "");
    await refuses(); await stop(unknown);
    const holder = await start(executable, ["1", profile]);
    expect(await readlink(`/proc/${holder.pid}/fd/3`)).toBe(profile);
    await refuses(); await stop(holder);
    expect(await readFile(join(profile, "retained"), "utf8")).toBe("authentication");
  } finally {
    await Promise.all(children.filter(child => child.exitCode === null && child.signalCode === null).map(stop));
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
