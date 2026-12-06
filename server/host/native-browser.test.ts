import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm, lstat } from "node:fs/promises";
import { createServer, createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { nativeGuestIsSafe, createNativeBrowserProvider, qutebrowserRuntimeSpec, qutebrowserGuestPrograms, openPrivateGuestProxy, approvedNativeController } from "./native-browser.ts";
import { spawnCli, killCliTree } from "../procs.ts";
import { perBotLocalVmTarget, OPENBOT_MANAGED_LABEL, OPENBOT_DRIVER_LABEL, OPENBOT_BASE_IMAGE_LABEL, OPENBOT_IMAGE_LAYER_LABEL, OPENBOT_WORKSPACE_LABEL, OPENBOT_TARGET_LABEL, BASE_IMAGE_DIGEST, CUA_DRIVER_VERSION } from "../container-computer.ts";

const context = { botId: "fixture", session: "bot-fixture", threadId: "fixture-thread", dataDir: "/fixture" };
const run = promisify(execFile);
function fixture() {
  const target = perBotLocalVmTarget(context.botId, context.dataDir);
  const labels = { [OPENBOT_MANAGED_LABEL]: "1", [OPENBOT_DRIVER_LABEL]: CUA_DRIVER_VERSION, [OPENBOT_BASE_IMAGE_LABEL]: BASE_IMAGE_DIGEST, [OPENBOT_IMAGE_LAYER_LABEL]: "8", [OPENBOT_WORKSPACE_LABEL]: "1", [OPENBOT_TARGET_LABEL]: target.label };
  const image = { Id: `sha256:${"b".repeat(64)}`, Config: { Labels: labels } };
  const detail = { Id: "a".repeat(64), Image: image.Id, State: { Running: true }, Config: { Labels: labels }, NetworkSettings: { Networks: { bridge: {} }, Ports: {} }, HostConfig: { NetworkMode: "bridge", Privileged: false, CapDrop: ["ALL"], CapAdd: ["SETUID", "SETGID"], IpcMode: "private", CgroupnsMode: "private" }, Mounts: [
    { Type: "bind", Source: target.workspaceDir, Destination: "/home/cua/workspace", RW: true },
    { Type: "bind", Source: target.quteProfile!.source, Destination: target.quteProfile!.destination, RW: true },
  ] };
  return { detail, image, target };
}

describe("native guest admission", () => {
  it("accepts only the exact bot's image, private network and two scoped mounts", () => {
    const { detail, image, target } = fixture();
    expect(nativeGuestIsSafe(detail, image, context, target)).toBe(true);
    for (const NetworkMode of ["host", "container:foreign", "none", "malicious-network"]) expect(nativeGuestIsSafe({ ...detail, HostConfig: { ...detail.HostConfig, NetworkMode } }, image, context, target)).toBe(false);
    expect(nativeGuestIsSafe({ ...detail, Mounts: [...detail.Mounts, { Type: "bind", Source: "/", Destination: "/host", RW: true }] }, image, context, target)).toBe(false);
    expect(nativeGuestIsSafe(detail, image, { ...context, botId: "foreign" }, target)).toBe(false);
    expect(nativeGuestIsSafe({ ...detail, Image: `sha256:${"c".repeat(64)}` }, image, context, target)).toBe(false);
    expect(nativeGuestIsSafe({ ...detail, HostConfig: { ...detail.HostConfig, PortBindings: { "6901/tcp": [] } } }, image, context, target)).toBe(false);
    expect(nativeGuestIsSafe({ ...detail, HostConfig: { ...detail.HostConfig, PublishAllPorts: true } }, image, context, target)).toBe(false);
    expect(nativeGuestIsSafe({ ...detail, NetworkSettings: { Networks: { bridge: {}, foreign: {} }, Ports: {} } }, image, context, target)).toBe(false);
    expect(nativeGuestIsSafe({ ...detail, NetworkSettings: { Networks: { bridge: {} }, Ports: { "9222/tcp": [{ HostPort: "12345" }] } } }, image, context, target)).toBe(false);
  });
  it("does not admit a writable profile from another host path or another guest destination", () => {
    const { detail, image, target } = fixture();
    for (const change of [{ Source: "/foreign" }, { Destination: "/home/cua/workspace/private" }, { RW: false }, { Type: "volume" }]) {
      expect(nativeGuestIsSafe({ ...detail, Mounts: [detail.Mounts[0], { ...detail.Mounts[1], ...change }] }, image, context, target)).toBe(false);
    }
  });
  it("reports missing prerequisites without starting or registering an invented client", async () => {
    const provider = createNativeBrowserProvider({ cfg: {}, botComputer: () => "off", localTarget: () => { throw new Error("unexpected local target lookup"); }, obscuraCandidates: ["/nonexistent/openbot-fixture-obscura"] });
    expect(provider.status?.().activeBackends).toEqual([]);
    await expect(provider.resolve("obscura", context)).rejects.toMatchObject({ retryable: false });
    expect(qutebrowserRuntimeSpec({ command: "openbot-qutebrowser-native", args: ["unregistered"], env: { AGENT_BROWSER_NAMESPACE: "qutebrowser", AGENT_BROWSER_SESSION: context.session } })).toBeUndefined();
    expect(provider.status?.().activeBackends).toEqual([]);
  });
});

it("rejects an unapproved explicit controller and a symlink substitution", async () => {
  const directory = await mkdtemp(join(tmpdir(), "openbot-controller-policy-")), previous = process.env.OPENBOT_AGENT_BROWSER_PATH;
  try {
    process.env.OPENBOT_AGENT_BROWSER_PATH = "/usr/bin/true";
    expect(approvedNativeController()).toBeNull();
    const { symlink } = await import("node:fs/promises"); await symlink("/usr/bin/true", join(directory, "controller"));
    process.env.OPENBOT_AGENT_BROWSER_PATH = join(directory, "controller");
    expect(approvedNativeController()).toBeNull();
  } finally { if (previous === undefined) delete process.env.OPENBOT_AGENT_BROWSER_PATH; else process.env.OPENBOT_AGENT_BROWSER_PATH = previous; await rm(directory, { recursive: true, force: true }); }
});

it("reconciles a confirmed exited or partial owner without adopting a paused live process", async () => {
  const profile = await mkdtemp(join(tmpdir(), "openbot-profile-owner-")), owner = join(profile, ".openbot-owner");
  const child = spawnCli("/usr/bin/python3", ["-I", "-u", "-c", "import os,json,time; print(json.dumps({'pid':os.getpid(),'start':open('/proc/self/stat').read().rsplit(')',1)[1].split()[19]}),flush=True); time.sleep(60)"], { stdio: ["pipe", "pipe", "pipe"], box: false });
  try {
    const identity = await new Promise<{ pid: number; start: string }>((resolve, reject) => { child.once("error", reject); child.stdout.once("data", bytes => resolve(JSON.parse(bytes.toString()))); });
    await writeFile(join(profile, "retained"), "authentication", { mode: 0o600 });
    await writeFile(owner, JSON.stringify({ launcherPid: identity.pid, launcherStart: identity.start }), { mode: 0o600 });
    child.kill("SIGSTOP");
    await expect(run("/usr/bin/python3", ["-I", "-c", qutebrowserGuestPrograms.owner, profile])).rejects.toThrow();
    expect(child.exitCode).toBeNull();
    child.kill("SIGCONT"); expect(await killCliTree(child, 1000)).toBe(true);
    await run("/usr/bin/python3", ["-I", "-c", qutebrowserGuestPrograms.owner, profile]);
    await expect(lstat(owner)).rejects.toMatchObject({ code: "ENOENT" });
    await writeFile(owner, '{"pid":', { mode: 0o600 });
    await run("/usr/bin/python3", ["-I", "-c", qutebrowserGuestPrograms.owner, profile]);
    await expect(lstat(owner)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(profile, "retained"), "utf8")).toBe("authentication");
  } finally { child.kill("SIGCONT"); await killCliTree(child, 1000); await rm(profile, { recursive: true, force: true }); }
});

it("closes the real private proxy and buffered sockets when its input pipe closes", async () => {
  const sockets = new Set<import("node:net").Socket>();
  const server = createServer(socket => { sockets.add(socket); socket.on("data", bytes => socket.write(bytes)); socket.on("error", () => {}); socket.once("close", () => sockets.delete(socket)); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); if (!address || typeof address === "string") throw new Error("Fixture gate did not listen.");
  const child = spawnCli("/usr/bin/python3", ["-I", "-u", "-c", qutebrowserGuestPrograms.proxy], { stdio: ["pipe", "pipe", "pipe"], box: false });
  const proxy = await openPrivateGuestProxy(child, address.port, () => {}), client = createConnection({ host: "127.0.0.1", port: proxy.port }); client.on("error", () => {});
  try {
    await new Promise<void>(resolve => client.once("connect", resolve));
    client.write(Buffer.alloc(128 * 1024, 1)); child.stdin.end();
    await expect.poll(() => proxy.alive(), { timeout: 3000 }).toBe(false);
    await proxy.close(); expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    expect(() => proxy.check()).toThrow();
  } finally { client.destroy(); await proxy.close(); for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
