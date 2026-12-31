import { describe, expect, it, vi } from "vitest";
import { EventEmitter, once } from "node:events";
import { createConnection } from "node:net";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));
vi.mock("node:child_process", async () => ({
  ...(await vi.importActual<typeof import("node:child_process")>("node:child_process")),
  spawn: spawnMock,
}));

import {
  BASE_IMAGE,
  BASE_IMAGE_DIGEST,
  BASE_IMAGE_LABEL,
  CUA_DRIVER_VERSION,
  DRIVER_LABEL,
  DISPLAY,
  IMAGE_LAYER_LABEL,
  IMAGE_LAYER_VERSION,
  MANAGED_LABEL,
} from "./container-computer.ts";
import { PIDS_LIMIT } from "./container-limits.ts";
import type { AppConfig } from "./config.ts";
import {
  OPENBOT_VPS_CONTAINER_LABEL,
  OPENBOT_VPS_ENVIRONMENT_LABEL,
  OPENBOT_VPS_MANAGED_LABEL,
  OPENBOT_VPS_VIEWER_LABEL,
  VPS_CONTAINER_LABEL,
  VPS_ENVIRONMENT_LABEL,
  VPS_IMAGE,
  VPS_MANAGED_LABEL,
  VPS_VIEWER_LABEL,
  vpsComputerAction,
  vpsComputerJoin,
  vpsDesktopConnection,
  closeVpsDesktopTunnel,
  closeAllVpsDesktopTunnels,
  vpsComputerScreenshot,
  vpsComputerStatus,
  vpsComputerMcp,
  vpsContainerMcpArgs,
  vpsContainerName,
  vpsContainerRunArgs,
  vpsDockerArgs,
  vpsLifecycleBusy,
  vpsSshTunnelArgs,
  vpsStartsForTurn,
  vpsUnavailableHint,
  inspectVpsForAuto,
  reuseVps,
  replaceSharedVpsComputer,
  stopOutdatedSharedVps,
  type VpsCommandRunner,
} from "./vps-computer.ts";

const BOT_ID = "bot-1234-abcd";
const CONFIG: AppConfig = { vps: { sshAlias: "production-vps" } };
const IMAGE_ID = `sha256:${"a".repeat(64)}`;
const CONTAINER_ID = "b".repeat(64);
const screenshot = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(600),
  Buffer.from("IEND", "ascii"),
]);
const hasPillow = (() => {
  if (process.platform === "win32") return false;
  try { execFileSync("python3", ["-I", "-c", "from PIL import Image"], { stdio: "ignore" }); return true; }
  catch { return false; }
})();

function fixture({
  botId = BOT_ID,
  image = true,
  container = true,
  running = true,
  managed = true,
  mounts = false,
  publicPorts = false,
  publishAllPorts = false,
  actualPorts,
  deviceRequests = false,
  networkMode = "default",
  containerImageId = IMAGE_ID,
  inspectedImageId = IMAGE_ID,
  rebuiltImageId,
  containerId = CONTAINER_ID,
  privileged = false,
  pidMode = "",
  ipcMode,
  capAdd = ["CAP_SETUID", "CAP_SETGID"],
  screenshotValid = true,
  screenshotCaptureFails = false,
  desktopProbeFails = false,
  securityOpt = [],
  memory = 4 * 1024 * 1024 * 1024,
  hostBytes = 8 * 1024 * 1024 * 1024,
  restartPolicyName = "unless-stopped",
  hostConfig = {},
  cgroupnsMode,
  imageLabelsMatch = true,
  environmentId = null,
  containerLabels,
}: {
  botId?: string;
  image?: boolean;
  container?: boolean;
  running?: boolean;
  managed?: boolean;
  mounts?: boolean;
  publicPorts?: boolean;
  publishAllPorts?: boolean;
  actualPorts?: Record<string, unknown[] | null>;
  deviceRequests?: boolean;
  networkMode?: string;
  containerImageId?: string;
  inspectedImageId?: string;
  rebuiltImageId?: string;
  containerId?: string;
  privileged?: boolean;
  pidMode?: string;
  ipcMode?: string;
  capAdd?: string[];
  screenshotValid?: boolean;
  screenshotCaptureFails?: boolean;
  desktopProbeFails?: boolean;
  securityOpt?: string[];
  memory?: number;
  hostBytes?: number;
  restartPolicyName?: string;
  hostConfig?: Record<string, unknown>;
  cgroupnsMode?: string;
  imageLabelsMatch?: boolean;
  environmentId?: string | null;
  containerLabels?: Record<string, string>;
} = {}) {
  const name = vpsContainerName(botId);
  const provisioningArgs = vpsContainerRunArgs(name);
  const argValue = (flag: string) => {
    const index = provisioningArgs.indexOf(flag);
    if (index >= 0) return provisioningArgs[index + 1] ?? "";
    return provisioningArgs.find((arg) => arg.startsWith(`${flag}=`))?.slice(flag.length + 1) ?? "";
  };
  const calls: Array<{ args: string[]; options?: { input?: string; timeoutMs?: number } }> = [];
  const state = { image, container, running, imageLabelsMatch, inspectedImageId, containerImageId, containerId };
  const runner: VpsCommandRunner = async (args, options) => {
    calls.push({ args, options });
    const command = args[2];
    if (command === "info") return { stdout: `${hostBytes}\n`, stderr: "" };
    if (command === "image") {
      // The real daemon phrases a clean absence this way; anything else reads as a transport failure.
      if (!state.image) throw new Error(`Error: No such image: ${VPS_IMAGE}`);
      return {
        stdout: JSON.stringify([{
          Config: { Labels: state.imageLabelsMatch ? {
             [MANAGED_LABEL]: "1",
             [DRIVER_LABEL]: CUA_DRIVER_VERSION,
             [BASE_IMAGE_LABEL]: BASE_IMAGE_DIGEST,
             [IMAGE_LAYER_LABEL]: IMAGE_LAYER_VERSION,
          } : { [MANAGED_LABEL]: "0" } },
          Id: state.inspectedImageId,
        }]),
        stderr: "",
      };
    }
    if (command === "inspect") {
      if (!state.container) throw new Error(`Error: No such object: ${name}`);
      return {
        stdout: JSON.stringify([{
          Config: {
            Image: state.image ? VPS_IMAGE : "old-image",
            Env: [`VNC_PW=${argValue("VNC_PW") || "viewer-secret"}`],
            Labels: containerLabels ?? {
              [VPS_MANAGED_LABEL]: managed ? "1" : "0",
              [VPS_CONTAINER_LABEL]: managed ? name : "other-container",
              [MANAGED_LABEL]: "1",
              [DRIVER_LABEL]: CUA_DRIVER_VERSION,
              [BASE_IMAGE_LABEL]: BASE_IMAGE_DIGEST,
              [IMAGE_LAYER_LABEL]: IMAGE_LAYER_VERSION,
              [VPS_VIEWER_LABEL]: "1",
              ...(environmentId ? { [VPS_ENVIRONMENT_LABEL]: environmentId } : {}),
            },
          },
           Id: state.containerId,
          Image: state.image ? state.containerImageId : "old-image-id",
          HostConfig: {
            Binds: mounts ? ["/host:/container"] : [],
            VolumesFrom: [],
            NetworkMode: networkMode,
            PortBindings: publicPorts ? { "6901/tcp": [{ HostIp: "0.0.0.0" }] } : {},
            PublishAllPorts: publishAllPorts,
            Memory: memory,
            MemorySwap: 4 * 1024 * 1024 * 1024,
            NanoCpus: 2_000_000_000,
            PidsLimit: 512,
            CapDrop: ["ALL"],
            CapAdd: capAdd,
            Privileged: privileged,
            PidMode: pidMode,
            IpcMode: ipcMode ?? argValue("--ipc"),
            UTSMode: "",
            ShmSize: 512 * 1024 * 1024,
            Devices: [],
            DeviceRequests: deviceRequests ? [{ Driver: "nvidia" }] : [],
            SecurityOpt: securityOpt,
            UsernsMode: "",
            CgroupnsMode: cgroupnsMode ?? argValue("--cgroupns"),
            OomKillDisable: false,
            AutoRemove: false,
            RestartPolicy: { Name: restartPolicyName, MaximumRetryCount: 0 },
            ...hostConfig,
          },
          NetworkSettings: {
            Ports: actualPorts,
            Networks: { [networkMode === "default" ? "bridge" : networkMode]: { IPAddress: "172.17.0.5" } },
          },
          Mounts: mounts ? [{ Source: "/host", Destination: "/container" }] : [],
          State: { Running: state.running, Status: state.running ? "running" : "exited" },
        }]),
        stderr: "",
      };
    }
    if (command === "exec") {
      if (screenshotCaptureFails && args.includes("--screenshot-out-file")) throw new Error("capture failed");
      if (args.includes("openbot-preview")) return { stdout: screenshotValid ? screenshot.toString("base64") : "not-an-image", stderr: "" };
      if (args.includes("tail")) {
        return { stdout: "X display :1 did not become ready within 45 seconds\n", stderr: "" };
      }
      if (args.at(-1) === "--version") {
        if (desktopProbeFails) throw new Error("driver unavailable");
        return { stdout: `cua-driver ${CUA_DRIVER_VERSION}\n`, stderr: "" };
      }
      if (args.includes("status")) return { stdout: "running\n", stderr: "" };
      if (args.includes("health_report")) {
        return { stdout: JSON.stringify({ schema_version: "1", overall: "ok", checks: [] }), stderr: "" };
      }
      if (args.includes("get_desktop_state")) return { stdout: "{}\n", stderr: "" };
      return { stdout: "{}\n", stderr: "" };
    }
    if (command === "pull") return { stdout: "pulled\n", stderr: "" };
    if (command === "build") {
      state.image = true;
      state.imageLabelsMatch = true;
      state.inspectedImageId = rebuiltImageId ?? state.inspectedImageId;
      expect(options?.input).toContain(`FROM ${BASE_IMAGE}`);
      return { stdout: "built\n", stderr: "" };
    }
    if (command === "run") {
      state.container = true;
      state.running = true;
      state.containerImageId = args.at(-1) ?? state.containerImageId;
      return { stdout: `${name}\n`, stderr: "" };
    }
    if (command === "start") {
      state.running = true;
      return { stdout: `${name}\n`, stderr: "" };
    }
    if (command === "stop") {
      state.running = false;
      return { stdout: `${name}\n`, stderr: "" };
    }
    if (command === "rm") {
      state.container = false;
      state.running = false;
      return { stdout: `${name}\n`, stderr: "" };
    }
    throw new Error(`unexpected Docker command ${command}`);
  };
  return { calls, runner, state, name };
}

function mockTransport(runner: VpsCommandRunner): void {
  spawnMock.mockImplementation((_command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new Writable({ write: (_chunk, _encoding, callback) => callback() }),
      stdout: new PassThrough(), stderr: new PassThrough(),
      kill: () => true,
    });
    queueMicrotask(() => {
      void runner(args).then((output) => {
        child.stdout.end(output.stdout);
        child.stderr.end(output.stderr);
        child.emit("close", 0, null);
      }, (error: Error) => {
        child.stderr.end(error.message);
        child.emit("close", 1, null);
      });
    });
    return child;
  });
}

describe("VPS computer", () => {
  it("uses a deterministic, bot-id-derived managed container name", () => {
    expect(vpsContainerName(BOT_ID)).toBe(vpsContainerName(BOT_ID));
    expect(vpsContainerName(BOT_ID)).not.toBe(vpsContainerName("another-bot"));
    expect(vpsContainerName(BOT_ID)).toMatch(/^openbot-vps-[a-z0-9-]+$/);
  });

  it("passes the SSH target as one validated Docker argv value", () => {
    expect(vpsDockerArgs("production-vps", ["info"])).toEqual(["-H", "ssh://production-vps", "info"]);
    for (const alias of ["production-vps;touch", "ssh://production-vps", "-H", "--host=evil", "prod vps", "prod\n-v"] ) {
      expect(() => vpsDockerArgs(alias, ["info"])).toThrow(/alias/);
    }
    expect(() => vpsContainerMcpArgs("production-vps", "not a container")).toThrow(/connection/);
  });

  it("keeps the live desktop behind a validated loopback SSH forward", () => {
    const args = vpsSshTunnelArgs("production-vps", 45678, "172.17.0.5");
    expect(args).toContain("127.0.0.1:45678:172.17.0.5:6901");
    expect(args.at(-1)).toBe("production-vps");
    expect(args).toContain("ExitOnForwardFailure=yes");
    expect(vpsSshTunnelArgs("production-vps", 45678, "172.17.0.5", "/data/ssh/config").slice(0, 3)).toEqual(["-F", "/data/ssh/config", "-N"]);
    expect(vpsSshTunnelArgs("production-vps", 45678, "172.17.0.5", null)[0]).toBe("-N");
    expect(() => vpsSshTunnelArgs("production-vps", 80, "172.17.0.5")).toThrow(/port/);
    expect(() => vpsSshTunnelArgs("production-vps", 45678, "203.0.113.8")).toThrow(/private/);
  });

  it("checks a healthy shared desktop in two remote commands and fails closed on an incomplete probe", async () => {
    const botId = "openbot-shared-desktop:production-vps";
    const fake = fixture({ botId, memory: 6 * 1024 ** 3, hostConfig: { PidsLimit: PIDS_LIMIT } });
    const image = await fake.runner(["", "", "image", "inspect", VPS_IMAGE]);
    const detail = await fake.runner(["", "", "inspect", vpsContainerName(botId)]);
    const calls: string[][] = [];
    let result = "desktop-ready";
    const runner: VpsCommandRunner = async args => {
      calls.push(args.slice(2));
      if (args[2] === "inspect") return { stdout: JSON.stringify([...JSON.parse(image.stdout), ...JSON.parse(detail.stdout)]), stderr: "" };
      return { stdout: result, stderr: "" };
    };
    expect((await vpsComputerStatus(CONFIG, botId, runner)).ready).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(["inspect", VPS_IMAGE, vpsContainerName(botId)]);
    expect(calls[1]).toContain(CONTAINER_ID);
    expect(calls[1]).toContain("/opt/venv/bin/python");
    result = "";
    expect((await vpsComputerStatus(CONFIG, botId, runner)).ready).toBe(false);
    expect((await vpsComputerStatus(CONFIG, botId, fixture({ botId, container: false }).runner))).toMatchObject({ ready: false, image: true, container: "missing" });
  });

  it("reports a ready container only when image, labels, isolation, mounts, network, and Cua pass", async () => {
    const fake = fixture();
    const status = await vpsComputerStatus(CONFIG, BOT_ID, fake.runner);
    expect(status).toMatchObject({
      configured: true,
      daemonUp: true,
      image: true,
      imageMatches: true,
      managed: true,
      network: "private",
      mounts: "none",
      security: "hardened",
      desktopReady: true,
      ready: true,
      problem: null,
    });
    expect(fake.calls[0]?.args).toEqual(["-H", "ssh://production-vps", "image", "inspect", VPS_IMAGE]);
    expect(fake.calls.some(({ args }) => args[2] === "info")).toBe(false);
    const probes = fake.calls.filter(
      ({ args }) =>
        args[2] === "exec" &&
        (args.at(-1) === "--version" || args.includes("status") || args.includes("health_report") || args.includes("get_desktop_state")),
    );
    expect(probes).toHaveLength(4);
    expect(probes.every(({ args }) => args.includes(CONTAINER_ID))).toBe(true);
    expect(probes.every(({ args }) => !args.includes(fake.name))).toBe(true);
    expect(probes.every(({ args }) => args.includes(`DISPLAY=${DISPLAY}`))).toBe(true);
    expect(probes.every(({ args }) => args.includes("CUA_DRIVER_RS_TELEMETRY_ENABLED=0"))).toBe(true);
    expect(fake.calls.some(({ args }) => args.includes("openbot-preview"))).toBe(false);
    expect(fake.calls.some(({ args }) => args.includes("--screenshot-out-file"))).toBe(false);
  });

  it("recognizes a container created with primary OpenBot labels (com.openbot.*)", async () => {
    const name = vpsContainerName(BOT_ID);
    const fake = fixture({
      containerLabels: {
        [OPENBOT_VPS_MANAGED_LABEL]: "1",
        [OPENBOT_VPS_CONTAINER_LABEL]: name,
        [OPENBOT_VPS_VIEWER_LABEL]: "1",
        [MANAGED_LABEL]: "1",
        [DRIVER_LABEL]: CUA_DRIVER_VERSION,
        [BASE_IMAGE_LABEL]: BASE_IMAGE_DIGEST,
        [IMAGE_LAYER_LABEL]: IMAGE_LAYER_VERSION,
      },
    });
    const status = await vpsComputerStatus(CONFIG, BOT_ID, fake.runner);
    expect(status.managed).toBe(true);
    expect(status.imageMatches).toBe(true);
  });

  it.each([
    { Memory: 1024 ** 3, MemorySwap: 2 * 1024 ** 3, NanoCpus: 4_000_000_000, PidsLimit: 1024, ShmSize: 1024 ** 3, OomKillDisable: true },
    { Memory: 0, MemorySwap: -1, NanoCpus: 0, PidsLimit: -1, ShmSize: 64 * 1024 ** 2, OomKillDisable: null },
  ])("reuses a VPS container with operator-selected resources: %j", async (hostConfig) => {
    const fake = fixture({ hostConfig });
    expect(await vpsComputerStatus(CONFIG, BOT_ID, fake.runner)).toMatchObject({ security: "hardened", ready: true });
    expect((await vpsComputerAction("provision", CONFIG, BOT_ID, fake.runner)).ready).toBe(true);
    expect(fake.calls.some(({ args }) => ["rm", "run", "build", "pull"].includes(args[2]!))).toBe(false);
  });

  it("raises a VPS desktop made under the old 512 process cap in place, once, and leaves a chosen cap alone", async () => {
    const updates = (fake: ReturnType<typeof fixture>) => fake.calls.filter(({ args }) => args[2] === "update").map(({ args }) => args.slice(2));
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const old = fixture({ containerId: "d".repeat(64) });
    await vpsComputerStatus(CONFIG, BOT_ID, old.runner);
    await settle();
    await vpsComputerStatus(CONFIG, BOT_ID, old.runner);
    await settle();
    expect(updates(old)).toEqual([["update", "--pids-limit", String(PIDS_LIMIT), "d".repeat(64)]]);
    const chosen = fixture({ containerId: "e".repeat(64), hostConfig: { PidsLimit: 1024 } });
    await vpsComputerStatus(CONFIG, BOT_ID, chosen.runner);
    await settle();
    expect(updates(chosen)).toEqual([]);
  });

  it.each(["no", "always", "on-failure", "unless-stopped"])(
    "reuses a VPS container with operator-selected restart policy %s", async (restartPolicyName) => {
      const fake = fixture({ restartPolicyName });
      expect(await vpsComputerStatus(CONFIG, BOT_ID, fake.runner)).toMatchObject({ security: "hardened", ready: true });
      expect((await vpsComputerAction("provision", CONFIG, BOT_ID, fake.runner)).ready).toBe(true);
      expect(fake.calls.some(({ args }) => ["rm", "run"].includes(args[2]!))).toBe(false);
    },
  );

  it("refuses host mounts, public ports, and unowned containers", async () => {
    const mounted = await vpsComputerStatus(CONFIG, BOT_ID, fixture({ mounts: true }).runner);
    expect(mounted.ready).toBe(false);
    expect(mounted.mounts).toBe("unsafe");

    const publicPorts = await vpsComputerStatus(CONFIG, BOT_ID, fixture({ publicPorts: true }).runner);
    expect(publicPorts.ready).toBe(false);
    expect(publicPorts.network).toBe("unsafe");

    const actualPublished = await vpsComputerStatus(CONFIG, BOT_ID, fixture({ actualPorts: { "6901/tcp": [{ HostIp: "127.0.0.1", HostPort: "45000" }] } }).runner);
    expect(actualPublished.ready).toBe(false); expect(actualPublished.network).toBe("unsafe");
    const exposedOnly = await vpsComputerStatus(CONFIG, BOT_ID, fixture({ actualPorts: { "6901/tcp": null } }).runner);
    expect(exposedOnly.network).toBe("private");

    const publishedAll = await vpsComputerStatus(CONFIG, BOT_ID, fixture({ publishAllPorts: true }).runner);
    expect(publishedAll.ready).toBe(false);
    expect(publishedAll.network).toBe("unsafe");

    const devices = await vpsComputerStatus(CONFIG, BOT_ID, fixture({ deviceRequests: true }).runner);
    expect(devices.ready).toBe(false);
    expect(devices.security).toBe("unsafe");

    const sharedNetwork = await vpsComputerStatus(CONFIG, BOT_ID, fixture({ networkMode: "shared-net" }).runner);
    expect(sharedNetwork.ready).toBe(false);
    expect(sharedNetwork.network).toBe("unsafe");

    const hostNetwork = await vpsComputerStatus(CONFIG, BOT_ID, fixture({ networkMode: "host" }).runner);
    expect(hostNetwork.ready).toBe(false);
    expect(hostNetwork.network).toBe("unsafe");

    const privileged = await vpsComputerStatus(CONFIG, BOT_ID, fixture({ privileged: true }).runner);
    expect(privileged.ready).toBe(false);
    expect(privileged.security).toBe("unsafe");

    const hostNamespaces = await vpsComputerStatus(
      CONFIG,
      BOT_ID,
      fixture({ pidMode: "host", ipcMode: "host" }).runner,
    );
    expect(hostNamespaces.ready).toBe(false);
    expect(hostNamespaces.security).toBe("unsafe");

    const extraCapability = await vpsComputerStatus(
      CONFIG,
      BOT_ID,
      fixture({ capAdd: ["CAP_SETUID", "CAP_SETGID", "CAP_SYS_ADMIN"] }).runner,
    );
    expect(extraCapability.ready).toBe(false);
    expect(extraCapability.security).toBe("unsafe");

    const unsafeProfile = await vpsComputerStatus(
      CONFIG,
      BOT_ID,
      fixture({ securityOpt: ["seccomp=unconfined"], cgroupnsMode: "host" }).runner,
    );
    expect(unsafeProfile.ready).toBe(false);
    expect(unsafeProfile.security).toBe("unsafe");

    const autoRemove = await vpsComputerStatus(CONFIG, BOT_ID, fixture({ hostConfig: { AutoRemove: true } }).runner);
    expect(autoRemove.ready).toBe(false);
    expect(autoRemove.security).toBe("unsafe");

    const wrongImage = await vpsComputerStatus(CONFIG, BOT_ID, fixture({ containerImageId: "c".repeat(64) }).runner);
    expect(wrongImage.ready).toBe(false);
    expect(wrongImage.imageMatches).toBe(false);

    const malformedImageId = await vpsComputerStatus(CONFIG, BOT_ID, fixture({ inspectedImageId: "--help" }).runner);
    expect(malformedImageId.ready).toBe(false);
    expect(malformedImageId.image).toBe(false);

    const malformedContainerId = await vpsComputerStatus(CONFIG, BOT_ID, fixture({ containerId: "--help" }).runner);
    expect(malformedContainerId.ready).toBe(false);
    expect(malformedContainerId.container_id).toBeNull();

    const unowned = await vpsComputerStatus(CONFIG, BOT_ID, fixture({ managed: false }).runner);
    expect(unowned.ready).toBe(false);
    expect(unowned.managed).toBe(false);
  });

  it("lets explicit provisioning build and run the pinned container, but Auto only reuses", async () => {
    const auto = fixture({ image: false, container: false });
    expect(await reuseVps(CONFIG, BOT_ID, auto.runner)).toBeNull();
    expect(auto.calls.some(({ args }) => ["run", "start", "build", "pull"].includes(args[2]!))).toBe(false);

    const provision = fixture({ image: false, container: false });
    const status = await vpsComputerAction("provision", CONFIG, BOT_ID, provision.runner);
    expect(status.ready).toBe(true);
    const run = provision.calls.find(({ args }) => args[2] === "run")?.args ?? [];
    expect(run[run.indexOf("--memory") + 1]).toBe("4g");
    expect(run[run.indexOf("--memory-swap") + 1]).toBe("4g");
    const shared = fixture({ image: false, container: false });
    await vpsComputerAction("provision", CONFIG, "openbot-shared-desktop:production", shared.runner);
    const sharedRun = shared.calls.find(({ args }) => args[2] === "run")?.args ?? [];
    expect(sharedRun[sharedRun.indexOf("--memory") + 1]).toBe("6g");
    expect(sharedRun[sharedRun.indexOf("--memory-swap") + 1]).toBe("6g");
    const tight = fixture({ image: false, container: false, hostBytes: 7 * 1024 * 1024 * 1024 });
    await vpsComputerAction("provision", CONFIG, "openbot-shared-desktop:tight", tight.runner);
    const tightRun = tight.calls.find(({ args }) => args[2] === "run")?.args ?? [];
    expect(tightRun[tightRun.indexOf("--memory") + 1]).toBe("4g");
    expect(shared.calls.some(({ args }) => args[2] === "rm")).toBe(false);
    expect(run[run.indexOf("--pids-limit") + 1], "Firefox needs room for its threads").toBe(String(PIDS_LIMIT));
    expect(run).toContain("--ipc");
    expect(run[run.indexOf("--ipc") + 1]).toBe("private");
    expect(run).toContain("--cgroupns");
    expect(run[run.indexOf("--cgroupns") + 1]).toBe("private");
    expect(run.at(-1)).toBe(IMAGE_ID);
    expect(run.join(" ")).toContain(`--label ${OPENBOT_VPS_MANAGED_LABEL}=1`);
    expect(run.find((arg) => arg.startsWith(`${OPENBOT_VPS_ENVIRONMENT_LABEL}=`)))
      .toMatch(/^com\.openbot\.environment=[0-9a-f-]{36}$/i);
    expect(run.join(" ")).toContain(`--label ${OPENBOT_VPS_VIEWER_LABEL}=1`);
    expect(run.join(" ")).toContain(`--label ${VPS_MANAGED_LABEL}=1`);
    expect(run.find((arg) => arg.startsWith(`${VPS_ENVIRONMENT_LABEL}=`)))
      .toMatch(/^com\.openmausbot\.environment=[0-9a-f-]{36}$/i);
    expect(run.join(" ")).toContain(`--label ${IMAGE_LAYER_LABEL}=${IMAGE_LAYER_VERSION}`);
    expect(run.join(" ")).toContain(`--label ${VPS_VIEWER_LABEL}=1`);
    expect(run.join(" ")).toContain("--restart unless-stopped");
    expect(run).toContain("-e");
    expect(run.some((arg) => /^VNC_PW=[A-Za-z0-9_-]{8,}$/.test(arg))).toBe(true);
    expect(run).not.toContain("--mount");
    expect(run).not.toContain("-p");
    expect(provision.calls.some(({ args }) => args[2] === "build")).toBe(true);
  });

  it("uses the image id produced by a rebuild", async () => {
    const staleImageId = `sha256:${"b".repeat(64)}`;
    const provision = fixture({
      image: true,
      imageLabelsMatch: false,
      container: false,
      inspectedImageId: staleImageId,
      rebuiltImageId: IMAGE_ID,
    });

    const status = await vpsComputerAction("provision", CONFIG, BOT_ID, provision.runner);
    expect(status.ready).toBe(true);
    const run = provision.calls.find(({ args }) => args[2] === "run")?.args ?? [];
    expect(run.at(-1)).toBe(IMAGE_ID);
    expect(run.at(-1)).not.toBe(staleImageId);
  });

  it("starts and sleeps only the managed container, never the VPS", async () => {
    const start = fixture({ running: false });
    const started = await vpsComputerAction("start", CONFIG, BOT_ID, start.runner);
    expect(started.container).toBe("running");
    expect(start.calls.some(({ args }) => args[2] === "start")).toBe(true);
    expect(start.calls.some(({ args }) => ["rm", "system", "reboot", "shutdown"].includes(args[2]!))).toBe(false);

    const stop = fixture();
    const stopped = await vpsComputerAction("stop", CONFIG, BOT_ID, stop.runner);
    expect(stopped.container).toBe("stopped");
    expect(stop.calls.some(({ args }) => args[2] === "stop" && args[3] === CONTAINER_ID)).toBe(true);
    expect(stop.calls.some(({ args }) => ["rm", "system", "reboot", "shutdown"].includes(args[2]!))).toBe(false);
  });

  it("serializes concurrent provisioning for the same bot", async () => {
    const fake = fixture({ image: false, container: false });
    const results = await Promise.all([
      vpsComputerAction("provision", CONFIG, BOT_ID, fake.runner),
      vpsComputerAction("provision", CONFIG, BOT_ID, fake.runner),
    ]);
    expect(results.every((status) => status.ready)).toBe(true);
    expect(fake.calls.filter(({ args }) => args[2] === "run")).toHaveLength(1);
  });

  it("returns an already-ready provision after one fresh inspection", async () => {
    const fake = fixture();
    expect((await vpsComputerAction("provision", CONFIG, BOT_ID, fake.runner)).ready).toBe(true);
    expect(fake.calls.filter(({ args }) => args[2] === "image")).toHaveLength(1);
    expect(fake.calls.filter(({ args }) => args.includes("get_desktop_state"))).toHaveLength(1);
  });

  it("shares a slow provision instead of rejecting its second caller after five seconds", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fake = fixture({ image: false, container: false });
    const runner: VpsCommandRunner = async (args, options) => {
      if (args[2] === "build") await gate;
      return fake.runner(args, options);
    };
    const first = vpsComputerAction("provision", CONFIG, BOT_ID, runner);
    let secondFailure: unknown;
    const second = vpsComputerAction("provision", CONFIG, BOT_ID, runner).catch((error) => { secondFailure = error; return null; });
    try {
      await vi.advanceTimersByTimeAsync(6_000);
      expect(secondFailure).toBeUndefined();
      release();
      const results = await Promise.all([first, second]);
      expect(results[0]).toEqual(results[1]);
      expect(fake.calls.filter(({ args }) => args[2] === "run")).toHaveLength(1);
      expect(fake.calls.filter(({ args }) => args.includes("get_desktop_state"))).toHaveLength(1);
    } finally {
      release();
      await Promise.allSettled([first, second]);
      vi.useRealTimers();
    }
  });

  it.each(["provision", "auto"] as const)("waits through a normal slow preview before %s readiness", async (mode) => {
    vi.useFakeTimers();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fake = fixture();
    const runner: VpsCommandRunner = async (args, options) => {
      if (args.includes("--screenshot-out-file")) await gate;
      return fake.runner(args, options);
    };
    const preview = vpsComputerScreenshot(CONFIG, BOT_ID, runner);
    await vi.advanceTimersByTimeAsync(0);
    let failure: unknown;
    const readiness = (mode === "provision"
      ? vpsComputerAction("provision", CONFIG, BOT_ID, runner)
      : inspectVpsForAuto(CONFIG, BOT_ID, runner)).catch((error) => { failure = error; return null; });
    try {
      await vi.advanceTimersByTimeAsync(6_000);
      expect(failure).toBeUndefined();
      expect(vpsLifecycleBusy()).toBe(true);
      release();
      await preview;
      expect((await readiness)?.ready).toBe(true);
      expect(vpsLifecycleBusy()).toBe(false);
    } finally {
      release();
      await Promise.allSettled([preview, readiness]);
      vi.useRealTimers();
    }
  });

  it("shares one Auto inspection among turns that ask while it runs, never jumping a stop queued behind it", async () => {
    const config: AppConfig = { vps: { sshAlias: "burst-vps" } };
    const fake = fixture();
    let release!: () => void;
    let gate = new Promise<void>((resolve) => { release = resolve; });
    const runner: VpsCommandRunner = async (args, options) => {
      if (args[2] === "image") await gate;
      return fake.runner(args, options);
    };
    const inspections = () => fake.calls.filter(({ args }) => args[2] === "image").length;
    const burst = [1, 2, 3].map(() => inspectVpsForAuto(config, BOT_ID, runner));
    release();
    expect((await Promise.all(burst)).map((status) => status.ready)).toEqual([true, true, true]);
    expect(inspections()).toBe(1);

    gate = new Promise<void>((resolve) => { release = resolve; });
    const running = inspectVpsForAuto(config, BOT_ID, runner);
    const stop = vpsComputerAction("stop", config, BOT_ID, runner);
    const after = inspectVpsForAuto(config, BOT_ID, runner);
    release();
    expect((await running).ready).toBe(true);
    expect((await stop).container).toBe("stopped");
    expect(await after).toMatchObject({ ready: false, container: "stopped" });
  });

  it("keeps provisioning and readiness checks on the alias captured at operation start", async () => {
    const fake = fixture({ container: false });
    const config: AppConfig = { vps: { sshAlias: "original-vps" } };
    const runner: VpsCommandRunner = async (args, options) => {
      const result = await fake.runner(args, options);
      if (args[2] === "run") config.vps!.sshAlias = "replacement-vps";
      return result;
    };

    expect((await vpsComputerAction("provision", config, BOT_ID, runner)).ready).toBe(true);
    expect(fake.calls.some(({ args }) => args[2] === "run")).toBe(true);
    expect(fake.calls.every(({ args }) => args[1] === "ssh://original-vps")).toBe(true);
  });

  it("mounts the official Cua MCP server through the tiny remote exec bridge", () => {
    const connection = vpsComputerMcp(CONFIG, BOT_ID);
    expect(connection.command).toBe(process.execPath);
    expect(connection.args.slice(-2)).toEqual(["production-vps", vpsContainerName(BOT_ID)]);
    expect(connection.env).toEqual({ ELECTRON_RUN_AS_NODE: "1" });
    expect(vpsComputerMcp(CONFIG, BOT_ID, CONTAINER_ID).args.slice(-2)).toEqual(["production-vps", CONTAINER_ID]);
    expect(vpsComputerMcp(CONFIG, BOT_ID, CONTAINER_ID).env.OMB_VPS_RECONNECT).toBeUndefined();
    expect(vpsComputerMcp(CONFIG, BOT_ID, CONTAINER_ID, true).env.OMB_VPS_RECONNECT).toBe("1");
    expect(vpsContainerMcpArgs("production-vps", vpsContainerName(BOT_ID))).toEqual([
      "-H",
      "ssh://production-vps",
      "exec",
      "-i",
      "-u",
      "cua",
      "-e",
      "HOME=/home/cua",
      "-e",
      "DISPLAY=:1",
      "-e",
      "CUA_DRIVER_INSTALL_CHANNEL=python_package",
      "-e",
      "CUA_DRIVER_RS_TELEMETRY_ENABLED=0",
      vpsContainerName(BOT_ID),
      "/usr/local/libexec/openmausbot/cua-driver",
      "mcp",
      "--socket",
      "/run/user/1000/openmausbot-cua.sock",
    ]);
  });

  it("captures screenshots through Cua Driver and validates the returned image", async () => {
    const fake = fixture();
    const frame = await vpsComputerScreenshot(CONFIG, BOT_ID, fake.runner);
    expect(frame).toEqual({ png: screenshot.toString("base64"), format: "png" });
    expect(fake.calls.some(({ args }) => args.includes("get_desktop_state"))).toBe(true);
    const transfer = fake.calls.find(({ args }) => args.includes("openbot-preview"))!.args;
    expect(transfer.slice(2)).toEqual([
      "exec", "-u", "cua", "-e", "HOME=/home/cua", CONTAINER_ID,
      "sh", "-c", expect.stringContaining('quality=75'), "openbot-preview", "/tmp/openbot-vps-preview.png",
    ]);
    expect(transfer[transfer.indexOf("-c") + 1]).toContain("image.thumbnail((1280, 720))");
    expect(fake.calls.some(({ args }) => args.includes("rm") && args.includes("-f"))).toBe(true);

    await expect(vpsComputerScreenshot(CONFIG, BOT_ID, fixture({ screenshotValid: false }).runner)).rejects.toThrow(/incomplete/);

    const failedCapture = fixture({ screenshotCaptureFails: true });
    await expect(vpsComputerScreenshot(CONFIG, BOT_ID, failedCapture.runner)).rejects.toThrow(/capture failed/);
    expect(failedCapture.calls.some(({ args }) => args.includes("rm") && args.includes("-f"))).toBe(true);
  });

  it("strips the JPEG transfer prefix before validating or returning frame bytes", async () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(600), Buffer.from([0xff, 0xd9])]);
    const fake = fixture();
    const capture = (image: Buffer): VpsCommandRunner => async (args, options) => args.includes("openbot-preview")
      ? { stdout: `jpeg:${image.toString("base64")}`, stderr: "" }
      : fake.runner(args, options);
    const frame = await vpsComputerScreenshot(CONFIG, BOT_ID, capture(jpeg));
    expect(frame).toEqual({ png: jpeg.toString("base64"), format: "jpeg" });
    expect(Buffer.from(frame.png, "base64").equals(jpeg)).toBe(true);
    await expect(vpsComputerScreenshot(CONFIG, BOT_ID, capture(jpeg.subarray(0, -2)))).rejects.toMatchObject({ status: 502 });
    expect(fake.calls.filter(({ args }) => args.includes("rm") && args.includes("-f"))).toHaveLength(2);
  });

  it.skipIf(!hasPillow)("transfers real prefixed JPEG previews at quality 75, within 1280x720 without upscaling", async () => {
    const fake = fixture();
    await vpsComputerScreenshot(CONFIG, BOT_ID, fake.runner);
    const transfer = fake.calls.find(({ args }) => args.includes("openbot-preview"))!.args;
    // The exact in-container script with only the local Pillow interpreter and a disposable image swapped in; no Docker or SSH.
    const script = transfer[transfer.indexOf("-c") + 1].replace("/opt/venv/bin/python", "python3");
    const scratch = mkdtempSync(join(tmpdir(), "omb-vps-preview-image-"));
    try {
      for (const [width, height, expected] of [[2560, 1600, [1152, 720]], [1600, 2560, [450, 720]], [320, 200, [320, 200]]] as const) {
        const original = execFileSync("python3", ["-I", "-c", `from PIL import Image; import sys; Image.effect_noise((${width}, ${height}), 64).convert("RGBA").save(sys.stdout.buffer, format="PNG")`], { maxBuffer: 32 * 1024 * 1024 });
        const path = join(scratch, "preview.png");
        writeFileSync(path, original);
        const encoded = execFileSync("sh", ["-c", script, "openbot-preview", path], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
        expect(encoded.startsWith("jpeg:")).toBe(true);
        const jpeg = Buffer.from(encoded.slice(5), "base64");
        const decoded = execFileSync("python3", ["-I", "-c", [
          "from PIL import Image",
          "import io, json, sys",
          "image = Image.open(io.BytesIO(sys.stdin.buffer.read()))",
          "image.load()",
          "reference = io.BytesIO()",
          "Image.new('RGB', (1, 1)).save(reference, format='JPEG', quality=75)",
          "print(json.dumps(dict(format=image.format, size=image.size, mode=image.mode, quality75=image.quantization == Image.open(reference).quantization)))",
        ].join("\n")], { input: jpeg, encoding: "utf8" });
        expect(JSON.parse(decoded)).toEqual({ format: "JPEG", size: expected, mode: "RGB", quality75: true });
        expect(jpeg.length).toBeLessThan(original.length / 2);
        expect(readFileSync(path).equals(original)).toBe(true);
        const frame = await vpsComputerScreenshot(CONFIG, BOT_ID, async (args, options) => args.includes("openbot-preview")
          ? { stdout: encoded, stderr: "" }
          : fake.runner(args, options));
        expect(frame).toEqual({ png: encoded.slice(5), format: "jpeg" });
      }
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  });

  it.skipIf(process.platform === "win32")("falls back to the original PNG when conversion is unavailable or fails", async () => {
    const fake = fixture();
    await vpsComputerScreenshot(CONFIG, BOT_ID, fake.runner);
    const transfer = fake.calls.find(({ args }) => args.includes("openbot-preview"))!.args;
    const originalScript = transfer[transfer.indexOf("-c") + 1];
    const scratch = mkdtempSync(join(tmpdir(), "omb-vps-preview-fallback-"));
    try {
      const path = join(scratch, "preview.png");
      writeFileSync(path, screenshot);
      for (const interpreter of [join(scratch, "missing-python"), "false"]) {
        const script = originalScript.replace("/opt/venv/bin/python", interpreter);
        const encoded = execFileSync("sh", ["-c", script, "openbot-preview", path], { encoding: "utf8" });
        expect(encoded).toBe(screenshot.toString("base64"));
      }
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  });

  it("shares overlapping captures of the same target through cleanup", async () => {
    const fake = fixture();
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const capturing = new Promise<void>((resolve) => { entered = resolve; });
    const runner: VpsCommandRunner = async (args, options) => {
      if (args.includes("--screenshot-out-file")) { entered(); await gate; }
      return fake.runner(args, options);
    };
    const first = vpsComputerScreenshot(CONFIG, BOT_ID, runner);
    await capturing;
    const second = vpsComputerScreenshot(CONFIG, BOT_ID, runner);
    expect(vpsLifecycleBusy()).toBe(true);
    release();
    const frames = await Promise.all([first, second]);
    expect(frames[0]).toEqual(frames[1]);
    expect(fake.calls.filter(({ args }) => args.includes("--screenshot-out-file"))).toHaveLength(1);
    expect(fake.calls.filter(({ args }) => args.includes("openbot-preview"))).toHaveLength(1);
    expect(fake.calls.filter(({ args }) => args.includes("rm"))).toHaveLength(1);
    expect(vpsLifecycleBusy()).toBe(false);
  });

  it("pins the capture alias and never shares its frame with a different VPS", async () => {
    const cfg: AppConfig = { vps: { sshAlias: "first-preview-vps" } };
    const fake = fixture();
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const capturing = new Promise<void>((resolve) => { entered = resolve; });
    const runner: VpsCommandRunner = async (args, options) => {
      if (args[1] === "ssh://first-preview-vps" && args.includes("--screenshot-out-file")) { entered(); await gate; }
      return fake.runner(args, options);
    };
    const first = vpsComputerScreenshot(cfg, BOT_ID, runner);
    await capturing;
    cfg.vps!.sshAlias = "second-preview-vps";
    await vpsComputerScreenshot(cfg, BOT_ID, runner);
    release();
    await first;
    for (const alias of ["first-preview-vps", "second-preview-vps"]) {
      expect(fake.calls.filter(({ args }) => args[1] === `ssh://${alias}` && args.includes("--screenshot-out-file"))).toHaveLength(1);
      expect(fake.calls.filter(({ args }) => args[1] === `ssh://${alias}` && args.includes("openbot-preview"))).toHaveLength(1);
    }
  });

  it("bounds the complete slow preview, holds its lock through timed-out cleanup, and recovers", async () => {
    vi.useFakeTimers();
    try {
      const fake = fixture();
      const calls: Array<{ args: string[]; timeoutMs: number }> = [];
      const runner: VpsCommandRunner = async (args, options) => {
        const timeoutMs = options?.timeoutMs ?? 120_000;
        calls.push({ args, timeoutMs });
        if (args.includes("openbot-preview") || args.includes("rm")) {
          // Like defaultRunner: time out, terminate, then wait its 6s kill grace before settling.
          await new Promise((resolve) => setTimeout(resolve, timeoutMs + 6_000));
          throw new Error("Docker-over-SSH command timed out");
        }
        await new Promise((resolve) => setTimeout(resolve, args.includes("--screenshot-out-file") ? 4_000 : 2_000));
        return fake.runner(args, options);
      };
      const start = Date.now();
      let settled = false;
      const first = vpsComputerScreenshot(CONFIG, BOT_ID, runner).finally(() => { settled = true; });
      const rejected = expect(first).rejects.toMatchObject({ status: 504 });
      await vi.advanceTimersByTimeAsync(35_000);
      expect(calls.find(({ args }) => args.includes("openbot-preview"))?.timeoutMs).toBe(13_000);
      expect(calls.find(({ args }) => args.includes("rm"))?.timeoutMs).toBe(4_000);
      expect(vpsLifecycleBusy()).toBe(true);
      expect(settled).toBe(false);
      const joined = expect(vpsComputerScreenshot(CONFIG, BOT_ID, runner)).rejects.toMatchObject({ status: 504 });
      await vi.advanceTimersByTimeAsync(9_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await Promise.all([rejected, joined]);
      expect(Date.now() - start).toBe(45_000);
      expect(calls.filter(({ args }) => args.includes("--screenshot-out-file"))).toHaveLength(1);
      expect(vpsLifecycleBusy()).toBe(false);
      await expect(vpsComputerScreenshot(CONFIG, BOT_ID, fixture().runner)).resolves.toMatchObject({ format: "png" });
    } finally { vi.useRealTimers(); }
  });

  it("shares cold status work with a capture and refreshes cache after a slow frame, not before it", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    try {
      const fake = fixture();
      const cfg: AppConfig = { vps: { sshAlias: "cache-preview-vps" } };
      let entered!: () => void;
      const capturing = new Promise<void>((resolve) => { entered = resolve; });
      let captures = 0;
      // The real defaultRunner/cache path with only the child transport replaced; no real provider is reached.
      spawnMock.mockImplementation((_command: string, args: string[]) => {
        const child = Object.assign(new EventEmitter(), {
          stdin: new Writable({ write: (_chunk, _encoding, callback) => callback() }),
          stdout: new PassThrough(), stderr: new PassThrough(),
          kill: () => true,
        });
        queueMicrotask(() => {
          void (async () => {
            if (args.includes("--screenshot-out-file") && ++captures === 1) { entered(); await gate; }
            const output = await fake.runner(args);
            child.stdout.end(output.stdout);
            child.stderr.end(output.stderr);
            child.emit("close", 0, null);
          })().catch((error: Error) => {
            child.stderr.end(error.message);
            child.emit("close", 1, null);
          });
        });
        return child;
      });
      const frame = vpsComputerScreenshot(cfg, BOT_ID);
      await capturing;
      const status = vpsComputerStatus(cfg, BOT_ID);
      await vi.advanceTimersByTimeAsync(12_000);
      expect(fake.calls.filter(({ args }) => args[2] === "image")).toHaveLength(1);
      release();
      await expect(frame).resolves.toMatchObject({ format: "png" });
      await expect(status).resolves.toMatchObject({ ready: true });
      await vpsComputerScreenshot(cfg, BOT_ID);
      expect(captures).toBe(2);
      expect(fake.calls.filter(({ args }) => args[2] === "image")).toHaveLength(1);
      await vpsComputerAction("stop", cfg, BOT_ID);
      await expect(vpsComputerScreenshot(cfg, BOT_ID)).rejects.toThrow(/stopped|running/);
      expect(captures).toBe(2);
    } finally { release(); spawnMock.mockReset(); vi.useRealTimers(); }
  });

  it("shares status-first cold inspection with other polls and a preview", async () => {
    const cfg: AppConfig = { vps: { sshAlias: "status-first-vps" } };
    const fake = fixture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let entered!: () => void;
    const inspecting = new Promise<void>((resolve) => { entered = resolve; });
    mockTransport(async (args, options) => {
      if (args[2] === "image") { entered(); await gate; }
      return fake.runner(args, options);
    });
    const first = vpsComputerStatus(cfg, BOT_ID);
    await inspecting;
    const second = vpsComputerStatus(cfg, BOT_ID);
    const preview = vpsComputerScreenshot(cfg, BOT_ID);
    try {
      release();
      const results = await Promise.all([first, second, preview]);
      expect(results[0]).toMatchObject({ ready: true });
      expect(results[1]).toMatchObject({ ready: true });
      expect(results[2]).toMatchObject({ format: "png" });
      expect(fake.calls.filter(({ args }) => args[2] === "image")).toHaveLength(1);
    } finally {
      release();
      await Promise.allSettled([first, second, preview]);
      spawnMock.mockReset();
    }
  });

  it("keeps a preview bounded when an independently owned status poll is slower", async () => {
    vi.useFakeTimers();
    const cfg: AppConfig = { vps: { sshAlias: "slow-shared-status-vps" } };
    const fake = fixture();
    mockTransport(async (args, options) => {
      // Every command is healthy, but the full inspection outlasts the preview's budget.
      await new Promise((resolve) => setTimeout(resolve, 9_000));
      return fake.runner(args, options);
    });
    try {
      const status = vpsComputerStatus(cfg, BOT_ID);
      await vi.advanceTimersByTimeAsync(0);
      const preview = expect(vpsComputerScreenshot(cfg, BOT_ID)).rejects.toMatchObject({ status: 504 });
      await vi.advanceTimersByTimeAsync(35_000);
      await preview;
      expect(vpsLifecycleBusy()).toBe(false);
      await vi.advanceTimersByTimeAsync(20_000);
      expect((await status).ready).toBe(true);
      const refreshed = vpsComputerStatus(cfg, BOT_ID);
      await vi.advanceTimersByTimeAsync(55_000);
      expect((await refreshed).ready).toBe(true);
      expect(fake.calls.filter(({ args }) => args[2] === "image")).toHaveLength(2);
    } finally { spawnMock.mockReset(); vi.useRealTimers(); }
  });

  it("does not republish an old ready poll after stopping the container", async () => {
    const cfg: AppConfig = { vps: { sshAlias: "stale-status-vps" } };
    const fake = fixture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let entered!: () => void;
    const probing = new Promise<void>((resolve) => { entered = resolve; });
    let probes = 0;
    mockTransport(async (args, options) => {
      if (args.includes("get_desktop_state") && ++probes === 1) { entered(); await gate; }
      return fake.runner(args, options);
    });
    const stale = vpsComputerStatus(cfg, BOT_ID);
    await probing;
    try {
      expect((await vpsComputerAction("stop", cfg, BOT_ID)).container).toBe("stopped");
      release();
      expect((await stale).ready).toBe(true);
      expect(await vpsComputerStatus(cfg, BOT_ID)).toMatchObject({ ready: false, container: "stopped" });
    } finally {
      release();
      await stale;
      spawnMock.mockReset();
    }
  });

  it("invalidates a late startup poll only after provisioning finishes readiness", async () => {
    const cfg: AppConfig = { vps: { sshAlias: "startup-status-vps" } };
    const fake = fixture({ container: false });
    let releaseReady!: () => void;
    const readyGate = new Promise<void>((resolve) => { releaseReady = resolve; });
    let enteredReady!: () => void;
    const readiness = new Promise<void>((resolve) => { enteredReady = resolve; });
    let releasePoll!: () => void;
    const pollGate = new Promise<void>((resolve) => { releasePoll = resolve; });
    let enteredPoll!: () => void;
    const diagnosing = new Promise<void>((resolve) => { enteredPoll = resolve; });
    let probes = 0;
    mockTransport(async (args, options) => {
      if (args.includes("get_desktop_state")) {
        if (++probes === 1) { enteredReady(); await readyGate; }
        else if (probes === 2) throw new Error("desktop is still starting");
      }
      if (args.includes("tail")) { enteredPoll(); await pollGate; }
      return fake.runner(args, options);
    });
    const provision = vpsComputerAction("provision", cfg, BOT_ID);
    await readiness;
    const stale = vpsComputerStatus(cfg, BOT_ID);
    await diagnosing;
    try {
      releaseReady();
      expect((await provision).ready).toBe(true);
      releasePoll();
      expect((await stale).ready).toBe(false);
      expect((await vpsComputerStatus(cfg, BOT_ID)).ready).toBe(true);
    } finally {
      releaseReady();
      releasePoll();
      await Promise.allSettled([provision, stale]);
      spawnMock.mockReset();
    }
  });

  it("fails cleanly when no VPS alias is configured", async () => {
    await expect(vpsComputerAction("provision", {}, BOT_ID, fixture().runner)).rejects.toThrow(/not configured/);
  });

  it("attributes a transport failure to the link, never to a missing container", async () => {
    const fake = fixture();
    const flaky: VpsCommandRunner = async (args, options) => {
      if (args[2] === "inspect") throw new Error("ssh: connect to host production-vps port 22: Connection timed out");
      return fake.runner(args, options);
    };
    const status = await vpsComputerStatus(CONFIG, BOT_ID, flaky);
    expect(status.daemonUp).toBe(false);
    expect(status.ready).toBe(false);
    expect(status.problem).toMatch(/Docker over SSH failed while checking the VPS/);

    await expect(vpsComputerAction("provision", CONFIG, BOT_ID, flaky)).rejects.toThrow(/Docker over SSH failed/);
    expect(fake.calls.some(({ args }) => args[2] === "run")).toBe(false);

    const imageFlaky: VpsCommandRunner = async (args, options) => {
      if (args[2] === "image") throw new Error("kex_exchange_identification: read: Connection reset by peer");
      return fake.runner(args, options);
    };
    const imageStatus = await vpsComputerStatus(CONFIG, BOT_ID, imageFlaky);
    expect(imageStatus.daemonUp).toBe(false);
    expect(imageStatus.problem).toMatch(/Docker over SSH failed while checking the VPS/);
  });

  it.each(["image", "inspect"])("recovers one transient %s inspection failure without recreating the computer", async (command) => {
    const fake = fixture();
    let attempts = 0;
    const runner: VpsCommandRunner = async (args, options) => {
      if (args[2] === command && ++attempts === 1) throw new Error("Docker-over-SSH command timed out");
      return fake.runner(args, options);
    };
    expect((await vpsComputerAction("provision", CONFIG, BOT_ID, runner)).ready).toBe(true);
    expect(attempts).toBe(2);
    expect(fake.calls.every(({ args }) => ["image", "inspect", "exec"].includes(args[2]!))).toBe(true);
  });

  it("bounds inspection retries and never replays a failed lifecycle command", async () => {
    const unavailable = vi.fn(async () => { throw new Error("Docker-over-SSH command timed out"); });
    const status = await vpsComputerStatus(CONFIG, BOT_ID, unavailable);
    expect(unavailable).toHaveBeenCalledTimes(2);
    expect(status).toMatchObject({ ready: false, daemonUp: false });
    expect(status.problem).toContain("Check that the VPS is online");

    const fake = fixture({ running: false });
    let starts = 0;
    const runner: VpsCommandRunner = async (args, options) => {
      if (args[2] === "start") { starts++; throw new Error("Docker-over-SSH command timed out"); }
      return fake.runner(args, options);
    };
    await expect(vpsComputerAction("start", CONFIG, BOT_ID, runner)).rejects.toThrow("timed out");
    expect(starts).toBe(1);
  });

  it.each(["Permission denied (publickey)", "Host key verification failed", "No such image"])(
    "does not retry non-transient inspection errors: %s", async (message) => {
      const fake = fixture();
      let attempts = 0;
      const runner: VpsCommandRunner = async (args, options) => {
        if (args[2] === "image") { attempts++; throw new Error(message); }
        return fake.runner(args, options);
      };
      expect((await vpsComputerStatus(CONFIG, BOT_ID, runner)).ready).toBe(false);
      expect(attempts).toBe(1);
    },
  );

  it("removes a managed container even when its image is incompatible, then provisions fresh", async () => {
    const stale = fixture({ containerImageId: `sha256:${"c".repeat(64)}` });
    expect((await vpsComputerStatus(CONFIG, BOT_ID, stale.runner)).imageMatches).toBe(false);
    await expect(vpsComputerAction("provision", CONFIG, BOT_ID, stale.runner)).rejects.toThrow(/incompatible|unsafe/);

    const removed = await vpsComputerAction("remove", CONFIG, BOT_ID, stale.runner);
    expect(removed.container).toBe("missing");
    expect(stale.calls.some(({ args }) => args[2] === "rm" && args[3] === "-f" && args[4] === CONTAINER_ID)).toBe(true);

    const rebuilt = await vpsComputerAction("provision", CONFIG, BOT_ID, stale.runner);
    expect(rebuilt.ready).toBe(true);
  });

  it("never removes a container OpenBot did not create", async () => {
    const unowned = fixture({ managed: false });
    await expect(vpsComputerAction("remove", CONFIG, BOT_ID, unowned.runner)).rejects.toThrow(/did not create/);
    expect(unowned.calls.some(({ args }) => args[2] === "rm")).toBe(false);

    const foreign = fixture({ environmentId: "11111111-2222-4333-8444-555555555555" });
    expect((await vpsComputerStatus(CONFIG, BOT_ID, foreign.runner)).managed).toBe(false);
    await expect(vpsComputerAction("remove", CONFIG, BOT_ID, foreign.runner)).rejects.toThrow(/did not create/);
    expect(foreign.calls.some(({ args }) => args[2] === "rm")).toBe(false);

    const absent = fixture({ container: false });
    const afterMissing = await vpsComputerAction("remove", CONFIG, BOT_ID, absent.runner);
    expect(afterMissing.container).toBe("missing");
    expect(absent.calls.some(({ args }) => args[2] === "rm")).toBe(false);
  });

  it("surfaces the supervisor error log when the desktop probe fails", async () => {
    const fake = fixture({ desktopProbeFails: true });
    const status = await vpsComputerStatus(CONFIG, BOT_ID, fake.runner);
    expect(status.desktopReady).toBe(false);
    expect(status.desktop_error).toContain("did not become ready");
    expect(status.problem).toContain("desktop failed to start");
    expect(fake.calls.some(({ args }) => args[2] === "exec" && args.includes("tail"))).toBe(true);
  });

  it("waits for readiness with a cheap driver probe and backoff, not full re-inspections", async () => {
    vi.useFakeTimers();
    const timers = vi.spyOn(globalThis, "setTimeout");
    try {
      const fake = fixture({ container: false });
      let driverProbes = 0;
      const runner: VpsCommandRunner = async (args, options) => {
        if (args[2] === "exec" && args.includes("status")) {
          driverProbes += 1;
          if (driverProbes < 4) throw new Error("driver not up yet");
        }
        return fake.runner(args, options);
      };
      const pending = vpsComputerAction("provision", CONFIG, BOT_ID, runner);
      await vi.advanceTimersByTimeAsync(0);
      const poll = timers.mock.calls.findIndex(([, ms]) => ms === 500);
      expect(poll).toBeGreaterThanOrEqual(0);
      expect(timers.mock.results[poll].value.hasRef()).toBe(true);
      await vi.advanceTimersByTimeAsync(10_000);
      const status = await pending;
      expect(status.ready).toBe(true);
      const desktopCalls = fake.calls.filter(({ args }) => args.includes("get_desktop_state"));
      expect(desktopCalls).toHaveLength(1);
      const healthCalls = fake.calls.filter(({ args }) => args.includes("health_report"));
      expect(healthCalls).toHaveLength(1);
      expect(driverProbes).toBeGreaterThanOrEqual(4);
    } finally {
      timers.mockRestore();
      vi.useRealTimers();
    }
  });

  it("bounds readiness checks including slow desktop failures and final diagnostics", async () => {
    vi.useFakeTimers();
    try {
      const fake = fixture({ container: false });
      const desktopTimeouts: number[] = [];
      const runner: VpsCommandRunner = async (args, options) => {
        if (args.includes("get_desktop_state")) {
          const timeoutMs = options?.timeoutMs ?? 120_000;
          desktopTimeouts.push(timeoutMs);
          await new Promise((resolve) => setTimeout(resolve, timeoutMs + 6_000));
          throw new Error("Docker-over-SSH command timed out");
        }
        if (args.includes("tail")) await new Promise((resolve) => setTimeout(resolve, 10_000));
        return fake.runner(args, options);
      };
      const startedAt = Date.now();
      let finishedAt = Infinity;
      const pending = vpsComputerAction("provision", CONFIG, BOT_ID, runner).then((status) => {
        finishedAt = Date.now();
        return status;
      });
      await vi.advanceTimersByTimeAsync(120_000);
      const status = await pending;
      expect(status.ready).toBe(false);
      expect(status.daemonUp).toBe(true);
      expect(finishedAt - startedAt).toBeLessThanOrEqual(60_000);
      expect(desktopTimeouts).toHaveLength(2);
      expect(desktopTimeouts[1]).toBeLessThan(20_000);
      expect(vpsLifecycleBusy()).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it.each(["stop", "remove"] as const)("fails %s fast instead of queueing behind a long provision and drains the lock", async (action) => {
    vi.useFakeTimers();
    try {
      let releaseBuild!: () => void;
      const buildGate = new Promise<void>((resolve) => {
        releaseBuild = resolve;
      });
      const fake = fixture({ image: false, container: false });
      const slowRunner: VpsCommandRunner = async (args, options) => {
        if (args[2] === "build") await buildGate;
        return fake.runner(args, options);
      };
      const first = vpsComputerAction("provision", CONFIG, BOT_ID, slowRunner);
      // let the first action reach its (gated) docker build
      await vi.advanceTimersByTimeAsync(0);
      const second = vpsComputerAction(action, CONFIG, BOT_ID, slowRunner);
      const rejection = expect(second).rejects.toThrow(/being prepared/);
      await vi.advanceTimersByTimeAsync(5_000);
      await rejection;

      releaseBuild();
      await vi.advanceTimersByTimeAsync(10_000);
      const status = await first;
      expect(status.ready).toBe(true);
      expect(vpsLifecycleBusy()).toBe(false);
      expect((await inspectVpsForAuto(CONFIG, BOT_ID, fake.runner)).ready).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts the VPS for explicit Cloud, for opted-in Auto, and for every unattended run", () => {
    expect(vpsStartsForTurn({ wants: "cloud" })).toBe(true);
    expect(vpsStartsForTurn({ wants: undefined })).toBe(false);
    expect(vpsStartsForTurn({ wants: undefined, autoStartVps: true })).toBe(true);
    expect(vpsStartsForTurn({ wants: undefined, automationSource: "schedule" })).toBe(true);
    expect(vpsStartsForTurn({ wants: undefined, automationSource: "manual" })).toBe(true);
    expect(vpsStartsForTurn({ wants: "vm", automationSource: "schedule" })).toBe(false);
    expect(vpsStartsForTurn({ wants: "off", autoStartVps: true })).toBe(false);
  });

  it("names the one way on that fits what Auto's VPS check found", () => {
    const connection = "Check the VPS connection in Settings → API keys.";
    expect(vpsUnavailableHint({ reachable: true })).toBe("Open Computer and enable Start VPS automatically, or choose Cloud computer to start it manually.");
    expect(vpsUnavailableHint({ reachable: false })).toBe(connection);
    expect(vpsUnavailableHint({ autoStartVps: true, reachable: true })).toBe(connection);
    expect(vpsUnavailableHint({ autoStartVps: true })).toBe(connection);
    expect(vpsUnavailableHint({})).toBe("");
    expect(vpsUnavailableHint({ automationSource: "schedule" })).toMatch(/^This scheduled run tried to start the VPS computer/);
  });
});

describe("private VPS desktop bridge ownership", () => {
  it("retains multiple tabs and reclaims only the unused endpoint after reconnect grace", async () => {
    await vpsComputerJoin(CONFIG, BOT_ID, fixture().runner, true);
    const connection = (await vpsDesktopConnection(BOT_ID))!; expect(connection.password).toBeTruthy();
    try {
      const secondConnection = (await vpsDesktopConnection(BOT_ID))!;
      const first = connection.retain(), second = secondConnection.retain();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      first(); first(); await vi.advanceTimersByTimeAsync(30_001); expect(connection.live()).toBe(false); expect(secondConnection.live()).toBe(true);
      second(); await vi.advanceTimersByTimeAsync(15_000); const fresh = (await vpsDesktopConnection(BOT_ID))!, reconnected = fresh.retain();
      await vi.advanceTimersByTimeAsync(30_001); expect(fresh.live()).toBe(true);
      reconnected(); await vi.advanceTimersByTimeAsync(30_001); expect(fresh.live()).toBe(false);
      expect(await vpsDesktopConnection(BOT_ID)).toBeUndefined();
    } finally { vi.useRealTimers(); await closeAllVpsDesktopTunnels(); }
  });

  it("keeps remote tabs when the native owner closes and native use when a remote tab leaves", async () => {
    const runner = fixture().runner; await vpsComputerJoin(CONFIG, BOT_ID, runner, true);
    const connection = (await vpsDesktopConnection(BOT_ID))!, release = connection.retain();
    try {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await vpsComputerJoin(CONFIG, BOT_ID, runner); release();
      await vi.advanceTimersByTimeAsync(30_001); const fresh = (await vpsDesktopConnection(BOT_ID))!; expect(fresh.live()).toBe(true);
      const remote = fresh.retain(); expect(closeVpsDesktopTunnel(BOT_ID)).toEqual({ closed: false });
      expect(fresh.live()).toBe(true); remote(); await vi.advanceTimersByTimeAsync(30_001); expect(fresh.live()).toBe(false);
    } finally { vi.useRealTimers(); await closeAllVpsDesktopTunnels(); }
  });

  it("reinspects before reuse and revokes an endpoint when alias, immutable guest or caller authority changes", async () => {
    const cfg = { vps: { sshAlias: "first-vps" } }, first = fixture(); let authorized = true;
    const current = () => { if (!authorized) throw new Error("viewer revoked"); };
    try {
      await vpsComputerJoin(cfg, BOT_ID, first.runner, true, current); const old = (await vpsDesktopConnection(BOT_ID, current))!;
      const inspected = first.calls.filter(call => call.args[2] === "inspect").length;
      await vpsComputerJoin(cfg, BOT_ID, first.runner, true, current);
      expect(first.calls.filter(call => call.args[2] === "inspect").length).toBeGreaterThan(inspected);
      cfg.vps.sshAlias = "second-vps"; expect(old.live()).toBe(false);
      await vpsComputerJoin(cfg, BOT_ID, first.runner, true, current); const next = (await vpsDesktopConnection(BOT_ID, current))!;
      expect(old.live()).toBe(false); expect(next.live()).toBe(true);
      await vpsComputerJoin(cfg, BOT_ID, fixture({ containerId: "f".repeat(64) }).runner, true, current);
      expect(next.live()).toBe(false); const latest = (await vpsDesktopConnection(BOT_ID, current))!;
      authorized = false; expect(latest.live()).toBe(false); expect(() => latest.retain()).toThrow("revoked");
    } finally { await closeAllVpsDesktopTunnels(); }
  });

  it("concurrent joins retain one inspected immutable endpoint", async () => {
    const fake = fixture(); let release!: () => void, inspections = 0;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const runner: VpsCommandRunner = async (args, options) => { if (args[2] === "inspect" && ++inspections === 1) await gate; return fake.runner(args, options); };
    try {
      const first = vpsComputerJoin(CONFIG, BOT_ID, runner, true), second = vpsComputerJoin(CONFIG, BOT_ID, runner, false);
      const winner = await second; release(); expect(await first).toEqual(winner);
      expect((await vpsDesktopConnection(BOT_ID))?.live()).toBe(true);
    } finally { release(); await closeAllVpsDesktopTunnels(); }
  });
});

it("ends join publication independently from each later viewer lease", async () => {
  let publishing = true, firstLease = true, secondLease = true;
  const publish = () => { if (!publishing) throw new Error("HTTP response ended"); };
  const firstCurrent = () => { if (!firstLease) throw new Error("first lease ended"); };
  const secondCurrent = () => { if (!secondLease) throw new Error("second lease ended"); };
  try {
    await vpsComputerJoin(CONFIG, BOT_ID, fixture().runner, true, publish, () => {}); publishing = false;
    const first = (await vpsDesktopConnection(BOT_ID, firstCurrent))!, releaseFirst = first.retain();
    expect(first.live()).toBe(true);
    firstLease = false;
    const second = (await vpsDesktopConnection(BOT_ID, secondCurrent))!, releaseSecond = second.retain();
    expect(first.live()).toBe(false); expect(second.live()).toBe(true);
    releaseFirst(); expect(second.live()).toBe(true); secondLease = false; expect(second.live()).toBe(false); releaseSecond();
  } finally { await closeAllVpsDesktopTunnels(); }
});

describe("explicit shared VPS image replacement", () => {
  const sharedId = "openbot-shared-desktop:production-vps";
  const replacementId = "c".repeat(64);
  const newImageId = `sha256:${"d".repeat(64)}`;
  function replacementFixture(options: Parameters<typeof fixture>[0] = {}) {
    const fake = fixture({ image: false, botId: sharedId, containerImageId: `sha256:${"e".repeat(64)}`, rebuiltImageId: newImageId, ...options });
    const runner: VpsCommandRunner = async (args, commandOptions) => {
      const result = await fake.runner(args, commandOptions);
      if (args[2] === "run") {
        fake.state.containerId = replacementId;
        return { stdout: `${replacementId}\n`, stderr: "" };
      }
      return result;
    };
    return { ...fake, runner };
  }

  it.each([true, false])("recovers an obsolete desktop without starting or deleting it (running=%s)", async running => {
    const fake = replacementFixture({ running });
    await stopOutdatedSharedVps(CONFIG, CONTAINER_ID, fake.runner);
    expect(fake.calls.filter(({ args }) => ["stop", "start", "rm", "run"].includes(args[2]!)).map(({ args }) => args.slice(2)))
      .toEqual(running ? [["stop", CONTAINER_ID]] : []);
  });

  it("rejects recovery if ownership, identity or final stopped state cannot be verified", async () => {
    for (const options of [{ managed: false }, { containerId: replacementId }, { image: true, containerImageId: IMAGE_ID }]) {
      const fake = replacementFixture(options);
      await expect(stopOutdatedSharedVps(CONFIG, CONTAINER_ID, fake.runner)).rejects.toThrow("identity or image");
      expect(fake.calls.some(({ args }) => args[2] === "stop")).toBe(false);
    }
    const fake = replacementFixture();
    await expect(stopOutdatedSharedVps(CONFIG, CONTAINER_ID, async (args, options) => {
      if (args[2] === "inspect" && args[3] === CONTAINER_ID) return { stdout: JSON.stringify([{ Id: CONTAINER_ID, State: { Running: false, Status: "restarting" } }]), stderr: "" };
      return fake.runner(args, options);
    })).rejects.toThrow("not confirmed stopped");
  });

  it("builds and verifies before removing the exact old identity, then starts the pinned hardened shared desktop", async () => {
    const fake = replacementFixture({ image: false });
    const status = await replaceSharedVpsComputer(CONFIG, sharedId, CONTAINER_ID, () => {}, fake.runner);
    expect(status.ready).toBe(true);
    expect(status.container_id).toBe(replacementId);
    const commands = fake.calls.map(({ args }) => args[2]);
    expect(commands.indexOf("build")).toBeLessThan(commands.indexOf("rm"));
    expect(fake.calls.find(({ args }) => args[2] === "build")?.options?.input).toContain(`FROM ${BASE_IMAGE}`);
    expect(fake.calls.find(({ args }) => args[2] === "rm")?.args.slice(2)).toEqual(["rm", "-f", CONTAINER_ID]);
    const run = fake.calls.find(({ args }) => args[2] === "run")!.args;
    expect(run.at(-1)).toBe(newImageId);
    expect(run).toContain("ALL");
    expect(run).toContain("private");
    expect(run[run.indexOf("--memory") + 1]).toBe("6g");
    expect(run).not.toContain("--publish");
    expect(run).not.toContain("--mount");
  });

  it.each(["pull", "build"])("preserves the old cold desktop when %s fails without replaying", async (failure) => {
    const fake = replacementFixture({ image: false });
    let attempts = 0;
    const runner: VpsCommandRunner = (args, options) => {
      if (args[2] === failure) { attempts++; throw new Error("connection lost"); }
      return fake.runner(args, options);
    };
    await expect(replaceSharedVpsComputer(CONFIG, sharedId, CONTAINER_ID, () => {}, runner)).rejects.toThrow("connection lost");
    expect(attempts).toBe(1);
    expect(fake.state.container).toBe(true);
    expect(fake.calls.some(({ args }) => ["rm", "run", "stop"].includes(args[2]))).toBe(false);
  });

  it.each([
    { managed: false },
    { environmentId: "another-environment" },
    { containerId: "f".repeat(64) },
    { container: false },
    { image: true, containerImageId: IMAGE_ID },
  ])("refuses replacement of a mismatched or current desktop %j", async (options) => {
    const fake = replacementFixture(options);
    await expect(replaceSharedVpsComputer(CONFIG, sharedId, CONTAINER_ID, () => {}, fake.runner)).rejects.toThrow();
    expect(fake.calls.some(({ args }) => ["pull", "build", "rm", "run"].includes(args[2]))).toBe(false);
  });

  it("requires the shared desktop identity and full immutable confirmation", async () => {
    const fake = replacementFixture();
    for (const [bot, id] of [[BOT_ID, CONTAINER_ID], [sharedId, CONTAINER_ID.slice(0, 12)]]) {
      await expect(replaceSharedVpsComputer(CONFIG, bot, id, () => {}, fake.runner)).rejects.toThrow(/full container identity/);
    }
    expect(fake.calls).toHaveLength(0);
  });

  it.each(["identity", "image", "labels", "cancel"])("revalidates %s after the build before removal", async (change) => {
    const fake = replacementFixture();
    let canceled = false;
    const runner: VpsCommandRunner = async (args, options) => {
      const result = await fake.runner(args, options);
      if (args[2] === "build") {
        if (change === "identity") fake.state.containerId = "f".repeat(64);
        if (change === "image") fake.state.inspectedImageId = "unverified-image";
        if (change === "labels") fake.state.imageLabelsMatch = false;
        if (change === "cancel") canceled = true;
      }
      return result;
    };
    await expect(replaceSharedVpsComputer(CONFIG, sharedId, CONTAINER_ID, () => { if (canceled) throw new Error("stale request"); }, runner)).rejects.toThrow();
    expect(fake.state.container).toBe(true);
    expect(fake.calls.some(({ args }) => ["rm", "run"].includes(args[2]))).toBe(false);
  });

  it("checks the old identity again after memory discovery", async () => {
    const fake = replacementFixture();
    const runner: VpsCommandRunner = async (args, options) => {
      const result = await fake.runner(args, options);
      if (args[2] === "info") fake.state.containerId = "f".repeat(64);
      return result;
    };
    await expect(replaceSharedVpsComputer(CONFIG, sharedId, CONTAINER_ID, () => {}, runner)).rejects.toThrow(/identity changed/);
    expect(fake.calls.some(({ args }) => args[2] === "rm")).toBe(false);
  });

  it("finishes the authorized creation after removal even when the client disconnects", async () => {
    const fake = replacementFixture();
    let disconnected = false;
    const runner: VpsCommandRunner = async (args, options) => {
      const result = await fake.runner(args, options);
      if (args[2] === "rm") disconnected = true;
      return result;
    };
    const status = await replaceSharedVpsComputer(CONFIG, sharedId, CONTAINER_ID, () => { if (disconnected) throw new Error("client disconnected"); }, runner);
    expect(status.ready).toBe(true);
  });

  it.each(["rm", "run"])("does not replay an uncertain %s or perform a fallback", async (failure) => {
    const fake = replacementFixture();
    let attempts = 0;
    const runner: VpsCommandRunner = async (args, options) => {
      const result = await fake.runner(args, options);
      if (args[2] === failure) { attempts++; throw new Error("connection lost"); }
      return result;
    };
    await expect(replaceSharedVpsComputer(CONFIG, sharedId, CONTAINER_ID, () => {}, runner)).rejects.toThrow("connection lost");
    expect(attempts).toBe(1);
    if (failure === "rm") expect(fake.calls.some(({ args }) => args[2] === "run")).toBe(false);
  });

  it("rejects a changed replacement identity instead of claiming readiness", async () => {
    const fake = replacementFixture();
    const runner: VpsCommandRunner = async (args, options) => {
      const result = await fake.runner(args, options);
      if (args[2] === "run") fake.state.containerId = "f".repeat(64);
      return result;
    };
    await expect(replaceSharedVpsComputer(CONFIG, sharedId, CONTAINER_ID, () => {}, runner)).rejects.toThrow(/identity or image changed/);
  });

  it("reuses an already verified pinned image without a network pull or rebuild", async () => {
    const fake = replacementFixture({ image: true });
    expect((await replaceSharedVpsComputer(CONFIG, sharedId, CONTAINER_ID, () => {}, fake.runner)).ready).toBe(true);
    expect(fake.calls.some(({ args }) => ["pull", "build"].includes(args[2]))).toBe(false);
    expect(fake.calls.find(({ args }) => args[2] === "run")?.args.at(-1)).toBe(IMAGE_ID);
  });

  it("retains an old desktop when building restores its already correct image identity", async () => {
    const fake = replacementFixture({ containerImageId: newImageId });
    expect((await replaceSharedVpsComputer(CONFIG, sharedId, CONTAINER_ID, () => {}, fake.runner)).ready).toBe(true);
    expect(fake.calls.some(({ args }) => ["rm", "run"].includes(args[2]))).toBe(false);
  });

  it("refuses deletion if the pinned image changes during memory discovery", async () => {
    const fake = replacementFixture();
    const runner: VpsCommandRunner = async (args, options) => {
      const result = await fake.runner(args, options);
      if (args[2] === "info") fake.state.inspectedImageId = `sha256:${"f".repeat(64)}`;
      return result;
    };
    await expect(replaceSharedVpsComputer(CONFIG, sharedId, CONTAINER_ID, () => {}, runner)).rejects.toThrow(/image changed/);
    expect(fake.calls.some(({ args }) => args[2] === "rm")).toBe(false);
  });

  it("serializes a second explicit replacement and rejects its stale confirmation", async () => {
    const fake = replacementFixture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let entered!: () => void;
    const building = new Promise<void>((resolve) => { entered = resolve; });
    const runner: VpsCommandRunner = async (args, options) => {
      if (args[2] === "build") { entered(); await gate; }
      return fake.runner(args, options);
    };
    const first = replaceSharedVpsComputer(CONFIG, sharedId, CONTAINER_ID, () => {}, runner);
    await building;
    const second = replaceSharedVpsComputer(CONFIG, sharedId, CONTAINER_ID, () => {}, runner);
    const rejected = expect(second).rejects.toThrow(/identity changed/);
    release();
    expect((await first).ready).toBe(true);
    await rejected;
    expect(fake.calls.filter(({ args }) => args[2] === "rm")).toHaveLength(1);
    expect(fake.calls.filter(({ args }) => args[2] === "run")).toHaveLength(1);
  });
});

it.each([false, true])("inspects shared viewer identity in one call and rejects exposed ports (public %s)", async publicPorts => {
  const botId = "openbot-shared-desktop:production-vps";
  const fake = fixture({ botId, publicPorts });
  const runner = vi.fn<VpsCommandRunner>(async args => {
    expect(args.slice(2)).toEqual(["inspect", VPS_IMAGE, vpsContainerName(botId)]);
    const image = await fake.runner([...args.slice(0, 2), "image", "inspect", VPS_IMAGE]);
    const container = await fake.runner([...args.slice(0, 2), "inspect", vpsContainerName(botId)]);
    return { stdout: JSON.stringify([...JSON.parse(image.stdout), ...JSON.parse(container.stdout)]), stderr: "" };
  });
  try {
    const join = vpsComputerJoin(CONFIG, botId, runner, true);
    if (publicPorts) await expect(join).rejects.toThrow(/network|ports/);
    else await expect(join).resolves.toMatchObject({ state: "running" });
    expect(runner).toHaveBeenCalledTimes(1);
  } finally { await closeAllVpsDesktopTunnels(botId); }
});

it("rechecks a retained per-bot viewer in one bounded inspection and rejects a replaced guest", async () => {
  const fake = fixture();
  const audit: Array<{ args: string[]; timeout?: number }> = [];
  let connected = false;
  const runner: VpsCommandRunner = async (args, options) => {
    if (!connected) return fake.runner(args, options);
    audit.push({ args: args.slice(2), timeout: options?.timeoutMs });
    const image = await fake.runner([...args.slice(0, 2), "image", "inspect", VPS_IMAGE]);
    const guest = await fake.runner([...args.slice(0, 2), "inspect", vpsContainerName(BOT_ID)]);
    return { stdout: JSON.stringify([...JSON.parse(image.stdout), ...JSON.parse(guest.stdout)]), stderr: "" };
  };
  try {
    await vpsComputerJoin(CONFIG, BOT_ID, runner, true);
    const connection = (await vpsDesktopConnection(BOT_ID))!;
    const release = connection.retain();
    connected = true;
    fake.state.containerId = "e".repeat(64);
    const client = createConnection(connection.port, "127.0.0.1");
    try {
      await once(client, "close");
      expect(audit).toHaveLength(1);
      expect(audit[0]!.args).toEqual(["inspect", VPS_IMAGE, vpsContainerName(BOT_ID)]);
      expect(audit[0]!.timeout).toBeGreaterThan(2_000);
      expect(audit[0]!.timeout).toBeLessThanOrEqual(6_000);
    } finally { client.destroy(); release(); }
  } finally { await closeAllVpsDesktopTunnels(BOT_ID); }
});
