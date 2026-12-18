import { describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm, lstat, chmod, mkdir, symlink } from "node:fs/promises";
import { createServer, createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const { vpsRunnerHook } = vi.hoisted(() => ({ vpsRunnerHook: { fn: null as null | ((command: string, args: string[], env: NodeJS.ProcessEnv, options: { input?: string; timeoutMs?: number; termGraceMs?: number } | undefined, actual: (command: string, args: string[], env: NodeJS.ProcessEnv, options?: { input?: string; timeoutMs?: number; termGraceMs?: number }) => Promise<{ stdout: string; stderr: string }>) => Promise<{ stdout: string; stderr: string }>) } }));
vi.mock("../vps-tunnel.ts", async () => {
  const actual = await vi.importActual<typeof import("../vps-tunnel.ts")>("../vps-tunnel.ts");
  return {
    ...actual,
    runVpsCommand: (command: string, args: string[], env: NodeJS.ProcessEnv, options?: { input?: string; timeoutMs?: number; termGraceMs?: number }) =>
      vpsRunnerHook.fn ? vpsRunnerHook.fn(command, args, env, options, actual.runVpsCommand) : actual.runVpsCommand(command, args, env, options),
  };
});

import { nativeGuestIsSafe, createNativeBrowserProvider, qutebrowserRuntimeSpec, qutebrowserGuestPrograms, openPrivateGuestProxy, approvedNativeController, waitForNativeProfileDesktopReady, provisionNativeProfileGuest } from "./native-browser.ts";
import { spawnCli, killCliTree } from "../procs.ts";
import { perBotLocalVmTarget, OPENBOT_MANAGED_LABEL, OPENBOT_DRIVER_LABEL, OPENBOT_BASE_IMAGE_LABEL, OPENBOT_IMAGE_LAYER_LABEL, OPENBOT_WORKSPACE_LABEL, OPENBOT_TARGET_LABEL, BASE_IMAGE_DIGEST, CUA_DRIVER_VERSION, IMAGE, IMAGE_LAYER_VERSION, MANAGED_LABEL, DRIVER_LABEL, BASE_IMAGE_LABEL, IMAGE_LAYER_LABEL, managedImageDockerfile, type CommandRunner } from "../container-computer.ts";
import { browserRecipientDataDir, browserRecipientOwnerId, prepareBrowserRecipientDataDir } from "../browser-profile-scope.ts";
import { nativeAuthBotDirectory } from "../browser/native-state.ts";
import { browserAuthVaultBotDirectory } from "../browser/auth-vault.ts";
import { qutebrowserProfileMount, vpsBrowserProfileMount } from "../vps-browser-profile.ts";
import { OPENBOT_VPS_MANAGED_LABEL, OPENBOT_VPS_CONTAINER_LABEL, OPENBOT_VPS_VIEWER_LABEL, vpsContainerName } from "../vps-computer.ts";

const context = { botId: "fixture", session: "bot-fixture", threadId: "fixture-thread", dataDir: "/fixture" };
const run = promisify(execFile);
function fixture() {
  const target = perBotLocalVmTarget(context.botId, context.dataDir, "linux");
  const labels = { [OPENBOT_MANAGED_LABEL]: "1", [OPENBOT_DRIVER_LABEL]: CUA_DRIVER_VERSION, [OPENBOT_BASE_IMAGE_LABEL]: BASE_IMAGE_DIGEST, [OPENBOT_IMAGE_LAYER_LABEL]: IMAGE_LAYER_VERSION, [OPENBOT_WORKSPACE_LABEL]: "1", [OPENBOT_TARGET_LABEL]: target.label };
  const image = { Id: `sha256:${"b".repeat(64)}`, Config: { Labels: labels } };
  const detail = { Id: "a".repeat(64), Image: image.Id, State: { Running: true }, Config: { Labels: labels }, NetworkSettings: { Networks: { bridge: {} }, Ports: {} }, HostConfig: { NetworkMode: "bridge", Privileged: false, CapDrop: ["ALL"], CapAdd: ["SETUID", "SETGID"], IpcMode: "private", CgroupnsMode: "private" }, Mounts: [
    { Type: "bind", Source: target.workspaceDir, Destination: "/home/cua/workspace", RW: true },
    { Type: "bind", Source: target.quteProfile!.source, Destination: target.quteProfile!.destination, RW: true },
  ] };
  return { detail, image, target };
}

function readinessFixture(socketAt: number, healthyAt: number) {
  const f = fixture(), calls: { args: string[]; at: number; timeout: number }[] = [];
  const runner: CommandRunner = async (command, args, timeout = 10_000) => {
    calls.push({ args, at: performance.now(), timeout });
    if (command === "/usr/bin/which") { if (args[0] === "docker") return { stdout: "/usr/bin/docker" }; throw new Error("not installed"); }
    if (command !== "docker") throw new Error("Unexpected fixture runtime");
    if (args[0] === "info") return { stdout: "29.9.2" };
    if (args[0] === "image") return { stdout: JSON.stringify([f.image]) };
    if (args[0] === "inspect") return { stdout: JSON.stringify([{ ...f.detail, Config: { ...f.detail.Config, Image: IMAGE } }]) };
    if (args.includes("--version")) return { stdout: `cua-driver ${CUA_DRIVER_VERSION}` };
    if (args.includes("status")) { if (performance.now() < socketAt) throw new Error("socket unavailable"); return { stdout: "running" }; }
    if (args.includes("health_report")) return { stdout: JSON.stringify({ schema_version: "1", overall: performance.now() >= healthyAt ? "ok" : "error", checks: [] }) };
    if (args.includes("tail")) return { stdout: "" };
    throw new Error(`Unexpected fixture command: ${args.join(" ")}`);
  };
  return { ...f, calls, runner };
}

describe("native profile desktop cold readiness", () => {
  it("waits beyond 15 seconds for both the actual driver status and a valid health report", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const f = readinessFixture(20_000, 27_000); let ready = false;
      const pending = waitForNativeProfileDesktopReady(f.runner, f.target, () => {}).then(() => { ready = true; });
      await vi.advanceTimersByTimeAsync(15_000); expect(ready).toBe(false);
      await vi.advanceTimersByTimeAsync(10_000); expect(ready).toBe(false);
      expect(f.calls.some(call => call.args.includes("health_report"))).toBe(true);
      await vi.advanceTimersByTimeAsync(10_000); await pending;
      expect(ready).toBe(true);
      expect(f.calls.filter(call => call.args.includes("health_report")).at(-1)!.at).toBeGreaterThanOrEqual(27_000);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("fails at the 60 second deadline even when a listening driver keeps returning unhealthy reports", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const f = readinessFixture(0, Infinity);
      const failure = expect(waitForNativeProfileDesktopReady(f.runner, f.target, () => {})).rejects.toThrow("within 60 seconds");
      await vi.runAllTimersAsync(); await failure;
      expect(performance.now()).toBe(60_000);
      expect(f.calls.filter(call => call.args.includes("health_report")).length).toBeGreaterThan(1);
      expect(f.calls.every(call => call.timeout > 0 && call.timeout <= 60_000 - call.at)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("caps a slow health command to the remaining readiness budget", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const f = readinessFixture(0, Infinity), healthTimeouts: number[] = [];
      const runner: CommandRunner = async (command, args, timeout) => {
        if (!args.includes("health_report")) return f.runner(command, args, timeout);
        healthTimeouts.push(timeout!);
        await new Promise(resolve => setTimeout(resolve, timeout));
        throw new Error("health command timed out");
      };
      const failure = expect(waitForNativeProfileDesktopReady(runner, f.target, () => {})).rejects.toThrow("within 60 seconds");
      await vi.runAllTimersAsync(); await failure;
      expect(performance.now()).toBe(60_000);
      expect(healthTimeouts.at(-1)).toBeLessThan(15_000);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("rechecks cancellation immediately after an awaited retry interval", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const f = readinessFixture(Infinity, Infinity); let live = true;
      const failure = expect(waitForNativeProfileDesktopReady(f.runner, f.target, () => { if (!live) throw new Error("cancelled"); })).rejects.toThrow("cancelled");
      await vi.advanceTimersByTimeAsync(0); const count = f.calls.length; live = false;
      await vi.advanceTimersByTimeAsync(500); await failure;
      expect(f.calls.length).toBe(count); expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("rejects a healthy result from a stale generation before any further guest command", async () => {
    const f = readinessFixture(0, 0); let live = true, resolve!: () => void, entered!: () => void;
    const gate = new Promise<void>(done => { resolve = done; }), started = new Promise<void>(done => { entered = done; });
    const runner: CommandRunner = async (command, args, timeout) => {
      const result = await f.runner(command, args, timeout);
      if (args.includes("health_report")) { entered(); await gate; }
      return result;
    };
    const failure = expect(waitForNativeProfileDesktopReady(runner, f.target, () => { if (!live) throw new Error("generation changed"); })).rejects.toThrow("generation changed");
    await started; live = false; resolve(); await failure;
    expect(f.calls.at(-1)!.args).toContain("health_report");
  });

  it.skipIf(process.platform !== "linux" || process.arch !== "x64")("forwards stdin Dockerfile input when provisioning a cold VPS profile desktop", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "openbot-native-vps-prov-"));
    await chmod(dataDir, 0o700);
    const profile = { profileId: "work", partitionId: "p-vps-cold" };
    const ownerId = browserRecipientOwnerId({ botId: "profile", profile });
    const containerName = vpsContainerName(ownerId);
    const cfg = { vps: { sshAlias: "prod-vps", browserDataDir: "/var/lib/openbot-vps" } };
    const mount = vpsBrowserProfileMount(cfg, ownerId)!;
    const imageId = `sha256:${"d".repeat(64)}`;
    let built = false, created = false;
    const buildInputs: (string | undefined)[] = [];
    vpsRunnerHook.fn = async (command, args, env, options, actual) => {
      if (command === "ssh") {
        return { stdout: JSON.stringify({ source: mount.source, owner: 1000 }), stderr: "" };
      }
      if (command !== "/usr/bin/docker" && command !== "/usr/local/bin/docker") {
        return actual(command, args, env, options);
      }
      if (args.includes("info")) return { stdout: JSON.stringify("daemon-vps-1"), stderr: "" };
      if (args.includes("image") && args.includes("inspect")) {
        if (!built) throw new Error(`No such image: ${IMAGE}`);
        return { stdout: JSON.stringify([{ Id: imageId, Config: { Labels: { [MANAGED_LABEL]: "1", [DRIVER_LABEL]: CUA_DRIVER_VERSION, [BASE_IMAGE_LABEL]: BASE_IMAGE_DIGEST, [IMAGE_LAYER_LABEL]: IMAGE_LAYER_VERSION } } }]), stderr: "" };
      }
      if (args.includes("pull")) return { stdout: "pulled\n", stderr: "" };
      if (args.includes("build")) {
        buildInputs.push(options?.input);
        built = true;
        return { stdout: "built\n", stderr: "" };
      }
      if (args.includes("inspect")) {
        if (!created) throw new Error(`No such object: ${containerName}`);
        return {
          stdout: JSON.stringify([{
            Id: "e".repeat(64),
            Image: imageId,
            State: { Running: true },
            Config: {
              Image: IMAGE,
              Env: ["VNC_PW=secret1234"],
              Labels: {
                [OPENBOT_VPS_MANAGED_LABEL]: "1", [OPENBOT_VPS_CONTAINER_LABEL]: containerName, [OPENBOT_VPS_VIEWER_LABEL]: "1",
                [MANAGED_LABEL]: "1", [DRIVER_LABEL]: CUA_DRIVER_VERSION, [BASE_IMAGE_LABEL]: BASE_IMAGE_DIGEST, [IMAGE_LAYER_LABEL]: IMAGE_LAYER_VERSION,
              },
            },
            HostConfig: { NetworkMode: "bridge", Privileged: false, CapDrop: ["ALL"], CapAdd: ["SETUID", "SETGID"], IpcMode: "private", CgroupnsMode: "private", Binds: [], VolumesFrom: [], PortBindings: {}, PublishAllPorts: false },
            NetworkSettings: { Ports: {}, Networks: { bridge: { IPAddress: "172.17.0.9" } } },
            Mounts: [{ Type: "bind", Source: mount.source, Destination: mount.destination, RW: true }],
          }]),
          stderr: "",
        };
      }
      if (args.includes("run")) { created = true; return { stdout: containerName, stderr: "" }; }
      if (args.includes("exec")) {
        if (args.at(-1) === "--version") return { stdout: `cua-driver ${CUA_DRIVER_VERSION}`, stderr: "" };
        if (args.includes("status")) return { stdout: "running", stderr: "" };
        if (args.includes("health_report")) return { stdout: JSON.stringify({ schema_version: "1", overall: "ok", checks: [] }), stderr: "" };
        if (args.includes("get_desktop_state")) return { stdout: "{}", stderr: "" };
      }
      throw new Error(`Unexpected VPS command: ${command} ${args.join(" ")}`);
    };
    try {
      await provisionNativeProfileGuest({
        dataDir,
        profile,
        computer: "vps",
        cfg,
        vpsAlias: "prod-vps",
        vpsSsh: { path: process.env.PATH ?? "/usr/bin:/bin", configPath: "/tmp/ssh-cfg" },
      }, () => {});
      expect(buildInputs).toEqual([managedImageDockerfile()]);
    } finally {
      vpsRunnerHook.fn = null;
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "linux" || process.arch !== "x64")("enforces vmLifecycle capacity/registration and shares one 60s provisioning deadline across status, run, and readiness", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "openbot-native-vm-prov-"));
    await chmod(dataDir, 0o700);
    const profile = { profileId: "work", partitionId: "p-vm-cap" };
    const scope = { botId: "profile", profile };
    const ownerId = browserRecipientOwnerId(scope);
    const recipientDir = browserRecipientDataDir(dataDir, scope);
    const target = perBotLocalVmTarget(ownerId, recipientDir);
    const imageId = `sha256:${"f".repeat(64)}`;
    const events: string[] = [];
    let running = false, unhealthy = false, slowRun = false;
    let onRunEntered: (() => void) | undefined;

    vpsRunnerHook.fn = async (command, args, env, options, actual) => {
      if (command !== "/usr/bin/docker" && command !== "/usr/local/bin/docker") {
        return actual(command, args, env, options);
      }
      if (args[0] === "info") return { stdout: args.includes("{{json .ID}}") ? JSON.stringify("daemon-local-1") : "29.9.2", stderr: "" };
      if (args[0] === "image" && args[1] === "inspect") {
        return { stdout: JSON.stringify([{ Id: imageId, Config: { Labels: { [MANAGED_LABEL]: "1", [DRIVER_LABEL]: CUA_DRIVER_VERSION, [BASE_IMAGE_LABEL]: BASE_IMAGE_DIGEST, [IMAGE_LAYER_LABEL]: IMAGE_LAYER_VERSION } } }]), stderr: "" };
      }
      if (args[0] === "inspect") {
        if (!running) throw new Error("No such object");
        return {
          stdout: JSON.stringify([{
            Config: {
              Image: IMAGE,
              Env: ["VNC_PW=secret1234"],
              Labels: {
                [OPENBOT_MANAGED_LABEL]: "1", [OPENBOT_DRIVER_LABEL]: CUA_DRIVER_VERSION, [OPENBOT_BASE_IMAGE_LABEL]: BASE_IMAGE_DIGEST,
                [OPENBOT_IMAGE_LAYER_LABEL]: IMAGE_LAYER_VERSION, [OPENBOT_WORKSPACE_LABEL]: "1", [OPENBOT_TARGET_LABEL]: target.label,
              },
            },
            Image: imageId,
            State: { Running: true },
            HostConfig: { Privileged: false, CapDrop: ["ALL"], CapAdd: ["SETUID", "SETGID"], IpcMode: "private", CgroupnsMode: "private", PortBindings: {} },
            NetworkSettings: { Ports: {} },
            Mounts: [
              { Type: "bind", Source: target.workspaceDir, Destination: "/home/cua/workspace", RW: true },
              { Type: "bind", Source: target.quteProfile!.source, Destination: target.quteProfile!.destination, RW: true },
            ],
          }]),
          stderr: "",
        };
      }
      if (args[0] === "run") {
        events.push("run");
        onRunEntered?.();
        if (slowRun) await new Promise((resolve) => setTimeout(resolve, 35_000));
        running = true;
        return { stdout: target.containerName, stderr: "" };
      }
      if (args.includes("--version")) return { stdout: `cua-driver ${CUA_DRIVER_VERSION}`, stderr: "" };
      if (args.includes("status")) return { stdout: "running", stderr: "" };
      if (args.includes("health_report")) return { stdout: JSON.stringify({ schema_version: "1", overall: unhealthy ? "error" : "ok", checks: [] }), stderr: "" };
      if (args.includes("tail")) return { stdout: "", stderr: "" };
      throw new Error(`Unexpected local command: ${args.join(" ")}`);
    };

    try {
      await expect(provisionNativeProfileGuest({
        dataDir, profile, computer: "vm", cfg: {},
        vmLifecycle: {
          acquireProvision: () => { events.push("acquire"); return () => events.push("release"); },
          assertWithinMaxInstances: async () => { events.push("check-max"); throw new Error("max instances reached"); },
          noteTarget: () => events.push("note"),
        },
      }, () => {})).rejects.toThrow("max instances reached");
      expect(events).toEqual(["acquire", "check-max", "release"]);

      events.length = 0;
      await provisionNativeProfileGuest({
        dataDir, profile, computer: "vm", cfg: {},
        vmLifecycle: {
          acquireProvision: () => { events.push("acquire"); return () => events.push("release"); },
          assertWithinMaxInstances: async () => { events.push("check-max"); },
          noteTarget: (noted) => events.push(`note:${noted.key}`),
        },
      }, () => {});
      expect(events).toEqual(["acquire", "check-max", "run", "release", `note:${target.key}`]);

      running = false; unhealthy = true; slowRun = true;
      const runEntered = new Promise<void>((resolve) => { onRunEntered = resolve; });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      const base = performance.now();
      const failure = expect(provisionNativeProfileGuest({ dataDir, profile, computer: "vm", cfg: {} }, () => {})).rejects.toThrow("within 60 seconds");
      await runEntered;
      await vi.runAllTimersAsync();
      await failure;
      expect(performance.now() - base).toBe(60_000);
    } finally {
      vi.useRealTimers();
      vpsRunnerHook.fn = null;
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});

describe("native guest admission", () => {
  it("accepts only the exact bot's image, private network and two scoped mounts", () => {
    const { detail, image, target } = fixture();
    expect(nativeGuestIsSafe(detail, image, context, target)).toBe(true);
    const oldLabels = { ...detail.Config.Labels, [OPENBOT_IMAGE_LAYER_LABEL]: "8" };
    expect(nativeGuestIsSafe({ ...detail, Config: { Labels: oldLabels } }, { ...image, Config: { Labels: oldLabels } }, context, target)).toBe(false);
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
  it.skipIf(process.platform !== "linux")("refuses successful profile purge acknowledgement while its workspace is retained and completes a retry", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "openbot-profile-purge-"));
    const profile = { profileId: "retained", partitionId: "p-retained" };
    const provider = createNativeBrowserProvider({ cfg: {}, botComputer: () => "off", localTarget: () => { throw new Error("unexpected local target lookup"); }, obscuraCandidates: ["/nonexistent/openbot-fixture-obscura"] });
    try {
      const directory = await prepareBrowserRecipientDataDir(dataDir, { botId: "profile", profile }, () => {});
      const workspace = join(directory, "workspace");
      let deep = workspace;
      await mkdir(workspace, { mode: 0o700 });
      for (let depth = 0; depth < 40; depth++) { deep = join(deep, "d"); await mkdir(deep, { mode: 0o700 }); }
      await writeFile(join(deep, "work"), "retained", { mode: 0o600 });
      await writeFile(join(directory, ".browser-auth-key"), "secret", { mode: 0o600 });
      await expect(provider.purgeProfile!(dataDir, profile, () => {})).rejects.toThrow("workspace was retained; profile cleanup remains pending");
      await expect(lstat(join(directory, ".browser-auth-key"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(join(deep, "work"), "utf8")).toBe("retained");
      await rm(workspace, { recursive: true });
      await provider.purgeProfile!(dataDir, profile, () => {});
      await expect(lstat(directory)).rejects.toMatchObject({ code: "ENOENT" });
    } finally { await rm(dataDir, { recursive: true, force: true }); }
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

it.skipIf(process.platform !== "linux")("reconciles a confirmed exited or partial owner without adopting a paused live process", async () => {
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

it.skipIf(process.platform === "win32")("closes the real private proxy and buffered sockets when its input pipe closes", async () => {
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

it.skipIf(process.platform === "win32")("refuses unclaimed guest egress without destroying the physical helper and admits a later authorized actor", async () => {
  let authorized = false, received = 0;
  const peers = new Set<import("node:net").Socket>(), server = createServer(socket => { peers.add(socket); socket.on("data", bytes => { received += bytes.length; socket.write(bytes); }); socket.on("error", () => {}); socket.once("close", () => peers.delete(socket)); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); const address = server.address(); if (!address || typeof address === "string") throw new Error("Fixture gate did not listen.");
  const child = spawnCli("/usr/bin/python3", ["-I", "-u", "-c", qutebrowserGuestPrograms.proxy], { stdio: ["pipe", "pipe", "pipe"], box: false });
  const proxy = await openPrivateGuestProxy(child, address.port, () => {}, () => { if (!authorized) throw new Error("actor has no claim"); });
  const denied = createConnection({ host: "127.0.0.1", port: proxy.port }); denied.on("error", () => {});
  let admitted: import("node:net").Socket | undefined;
  try {
    denied.write("must-not-reach-gate"); await expect.poll(() => denied.destroyed, { timeout: 2000 }).toBe(true);
    expect(received).toBe(0); expect(proxy.alive()).toBe(true);
    authorized = true; admitted = createConnection({ host: "127.0.0.1", port: proxy.port }); admitted.on("error", () => {});
    const response = new Promise<string>(resolve => admitted!.once("data", bytes => resolve(bytes.toString()))); admitted.write("new-actor");
    expect(await response).toBe("new-actor"); expect(received).toBe(9); expect(proxy.alive()).toBe(true);
    authorized = false; admitted.write("refused-after-revocation"); await expect.poll(() => admitted!.destroyed, { timeout: 2000 }).toBe(true);
    expect(received).toBe(9); expect(proxy.alive()).toBe(true);
  } finally { denied.destroy(); admitted?.destroy(); await proxy.close(); for (const peer of peers) peer.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); }
});


it("resolves native routes with the captured thread while preserving one-argument providers", async () => {
  const computer = vi.fn((_id: string, thread?: string) => thread === "selected-task" ? "vm" : "vps"), localTarget = vi.fn(() => perBotLocalVmTarget("fixture"));
  const provider = createNativeBrowserProvider({ cfg: {}, botComputer: computer, localTarget, obscuraCandidates: ["/missing/openbot-obscura"] });
  const selected = { ...context, threadId: "selected-task" };
  await expect(provider.resolve("obscura", selected)).rejects.toMatchObject({ retryable: false });
  expect(computer).toHaveBeenCalledWith(context.botId, selected.threadId);
  expect(localTarget).toHaveBeenCalledWith(context.botId, selected.threadId);
  const legacy = createNativeBrowserProvider({ cfg: {}, botComputer: () => "vm", localTarget, obscuraCandidates: ["/missing/openbot-obscura"] });
  await expect(legacy.resolve("obscura", selected)).rejects.toMatchObject({ retryable: false });
});


it.each(["win32", "darwin"] as const)("purges only provably absent native state on %s through bot and session cleanup", async (platform) => {
  const dataDir = await mkdtemp(join(tmpdir(), "openbot-native-cleanup-portable-"));
  const scope = { ...context, dataDir };
  const provider = createNativeBrowserProvider({ cfg: {}, botComputer: () => "off", localTarget: () => { throw new Error("Unexpected local desktop lookup"); }, vpsSsh: { path: "", configPath: null } });
  const paths = [nativeAuthBotDirectory(dataDir, scope.botId), browserAuthVaultBotDirectory(dataDir, scope.botId), qutebrowserProfileMount(scope.botId, dataDir).source];
  const foreign = join(dataDir, "foreign");
  await mkdir(foreign); await writeFile(join(foreign, "state"), "keep foreign state");
  vi.stubGlobal("process", { ...process, platform });
  try {
    await provider.purgeBot!(dataDir, scope.botId, () => {});
    await provider.purge!(scope, () => {});
    await expect(provider.purgeBot!(dataDir, scope.botId, () => { throw new Error("Cleanup authority expired"); })).rejects.toThrow("Cleanup authority expired");
    for (const path of paths) {
      await mkdir(path, { recursive: true });
      await writeFile(join(path, "state"), "keep native state");
      await expect(provider.purgeBot!(dataDir, scope.botId, () => {})).rejects.toThrow("verified Linux cleanup");
      await expect(provider.purge!(scope, () => {})).rejects.toThrow("verified Linux cleanup");
      expect(await readFile(join(path, "state"), "utf8")).toBe("keep native state");
      await rm(path, { recursive: true });
      await symlink(foreign, path, "junction");
      await expect(provider.purgeBot!(dataDir, scope.botId, () => {})).rejects.toThrow("verified Linux cleanup");
      expect(await readFile(join(foreign, "state"), "utf8")).toBe("keep foreign state");
      await rm(path);
      await writeFile(path, "keep foreign file");
      await expect(provider.purgeBot!(dataDir, scope.botId, () => {})).rejects.toThrow("verified Linux cleanup");
      expect(await readFile(path, "utf8")).toBe("keep foreign file");
      await rm(path);
    }
    await provider.purgeBot!(dataDir, scope.botId, () => {});
    await provider.purge!(scope, () => {});
  } finally { vi.unstubAllGlobals(); await rm(dataDir, { recursive: true, force: true }); }
});
