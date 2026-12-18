import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { PassThrough, Writable, type Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { spawnMock, stopMock } = vi.hoisted(() => ({ spawnMock: vi.fn(), stopMock: vi.fn() }));

vi.mock("node:child_process", async () => ({
  ...(await vi.importActual<typeof import("node:child_process")>("node:child_process")),
  spawn: spawnMock,
}));
vi.mock("./procs.ts", async () => ({
  ...(await vi.importActual<typeof import("./procs.ts")>("./procs.ts")),
  killCliTree: stopMock,
}));

import { defaultRunner } from "./vps-computer.ts";
import { resolveCliSpawn } from "./env-path.ts";

type FakeChild = EventEmitter & {
  stdin: Writable;
  stdout: PassThrough;
  stderr: PassThrough;
  kill: ReturnType<typeof vi.fn>;
};

function reportedPid(stdout: Readable): Promise<number> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stdout.off("data", reported);
      reject(new Error("SSH-like helper did not report its pid"));
    }, 5_000);
    const reported = (chunk: Buffer) => {
      clearTimeout(timer);
      const pid = Number(String(chunk).trim());
      if (!Number.isSafeInteger(pid) || pid <= 1) reject(new Error("Invalid SSH-like helper pid"));
      else resolve(pid);
    };
    stdout.once("data", reported);
  });
}

function linuxIdentity(pid: number): { state: string; group: number; start: string } | null {
  let stat: string;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch (error) {
    if (["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const [state] = fields;
  const group = Number(fields[2]);
  const start = fields[19];
  if (!state || !Number.isInteger(group) || !start) throw new Error("Unreadable Linux process identity");
  return { state, group, start };
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
  if (process.platform !== "linux") return true;
  const identity = linuxIdentity(pid);
  return identity !== null && !["Z", "X"].includes(identity.state);
}

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdin = new Writable({ write: (_chunk, _encoding, callback) => callback() });
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = vi.fn(() => true);
  spawnMock.mockReturnValue(child);
  return child;
}

describe("default VPS command runner", () => {
  beforeEach(() => {
    spawnMock.mockReset();
    stopMock.mockReset().mockResolvedValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("collects output and resolves after the child closes", async () => {
    const child = fakeChild();
    const result = defaultRunner(["info"], { input: "request" });

    child.stdout.write("out");
    child.stderr.write("err");
    child.emit("close", 0, null);

    await expect(result).resolves.toEqual({ stdout: "out", stderr: "err" });
    const resolved = resolveCliSpawn("docker", ["info"]);
    expect(spawnMock).toHaveBeenCalledWith(resolved.command, resolved.args, {
      shell: false,
      env: expect.objectContaining({ PATH: expect.any(String) }),
      stdio: ["pipe", "pipe", "pipe"],
      ...(process.platform === "win32" ? { windowsHide: true } : { detached: true }),
    });
  });

  it("turns stdin EPIPE into a rejected command instead of an unhandled error", async () => {
    const child = fakeChild();
    const result = defaultRunner(["build", "-"], { input: "Dockerfile" });

    child.stdin.emit("error", new Error("write EPIPE"));

    await expect(result).rejects.toThrow("Docker-over-SSH stdin failed: write EPIPE");
    expect(stopMock).toHaveBeenCalledWith(child, 5_000);
    expect(child.stdin.destroyed && child.stdout.destroyed && child.stderr.destroyed).toBe(true);
    child.emit("close", 1, null);
  });

  it("waits for owned-tree cleanup after timeout even when Docker closes first", async () => {
    vi.useFakeTimers();
    const child = fakeChild();
    let finishCleanup!: () => void;
    stopMock.mockReturnValue(new Promise<void>((resolve) => { finishCleanup = resolve; }));
    let settled = false;
    const result = defaultRunner(["info"], { timeoutMs: 100 });
    void result.then(() => { settled = true; }, () => { settled = true; });
    const rejection = expect(result).rejects.toThrow("Docker-over-SSH command timed out");

    await vi.advanceTimersByTimeAsync(100);
    expect(stopMock).toHaveBeenCalledWith(child, 5_000);
    child.emit("close", null, "SIGTERM");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(settled).toBe(false);
    finishCleanup();
    await rejection;
    expect(child.stdout.destroyed && child.stderr.destroyed).toBe(true);
  });

  it.skipIf(process.platform === "win32").each(["normal", "timeout", "stdin"])("stops real SSH-like grandchildren after %s without stopping an unrelated master", async (failure) => {
    const { spawn: realSpawn } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    const { killCliTree: realStop } = await vi.importActual<typeof import("./procs.ts")>("./procs.ts");
    stopMock.mockImplementation(realStop);
    const idle = "setInterval(() => {}, 1000)";
    const helperCode = `process.on('SIGTERM', () => {}); ${failure === "normal" ? "process.once('SIGUSR2', () => process.exit(0));" : ""} console.log(process.pid); ${idle}`;
    const dockerCode = `const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(helperCode)}], { stdio: ['ignore', 'inherit', 'inherit'] }); ${failure === "normal" ? "c.once('close', () => process.exit(0))" : idle}`;
    let docker!: ChildProcess;
    spawnMock.mockImplementation((_command, _args, options) => {
      docker = realSpawn(process.execPath, ["-e", dockerCode], options);
      return docker;
    });
    const master = realSpawn(process.execPath, ["-e", idle], { detached: true, stdio: "ignore" });
    const masterClosed = new Promise<void>((resolve) => master.once("close", () => resolve()));
    let helper = 0;
    const result = defaultRunner(["info"], { timeoutMs: failure === "timeout" ? 1_000 : 20_000 });
    const completed = failure === "normal" ? expect(result).resolves.toMatchObject({ stderr: "" }) : expect(result).rejects.toThrow(failure === "timeout" ? "command timed out" : "stdin failed");
    try {
      helper = await reportedPid(docker.stdout!);
      expect(running(helper)).toBe(true);
      const identity = process.platform === "linux" ? linuxIdentity(helper) : null;
      if (process.platform === "linux") expect(identity?.group).toBe(docker.pid);
      if (failure === "stdin") docker.stdin!.emit("error", new Error("write EPIPE"));
      if (failure === "normal") process.kill(helper, "SIGUSR2");
      await completed;
      expect(running(helper)).toBe(false);
      if (process.platform === "linux") {
        const stopped = linuxIdentity(helper);
        if (stopped) {
          expect(stopped).toMatchObject({ start: identity!.start, group: docker.pid });
          expect(["Z", "X"]).toContain(stopped.state);
        }
      }
      expect(docker.exitCode !== null || docker.signalCode !== null).toBe(true);
      expect(docker.stdin!.destroyed && docker.stdout!.destroyed && docker.stderr!.destroyed).toBe(true);
      expect(running(master.pid!)).toBe(true);
      if (failure === "normal") expect(stopMock).not.toHaveBeenCalled();
      else await expect(stopMock.mock.results.at(-1)?.value).resolves.toBe(true);
      spawnMock.mockImplementation((_command, _args, options) => realSpawn(process.execPath, ["-e", "console.log('recovered')"], options));
      await expect(defaultRunner(["info"], { timeoutMs: 2_000 })).resolves.toMatchObject({ stdout: "recovered\n" });
    } finally {
      await realStop(docker, 0);
      if (helper && running(helper)) process.kill(helper, "SIGKILL");
      if (master.pid && running(master.pid)) master.kill("SIGKILL");
      await masterClosed;
    }
  }, 15_000);
});
