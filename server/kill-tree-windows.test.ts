import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock("node:child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  execFile: mocks.execFile,
}));

import { endCliTree, killCliTree } from "./procs.ts";

function child(): ChildProcess {
  return Object.assign(new EventEmitter(), {
    pid: 12345,
    exitCode: null,
    signalCode: null,
    kill: vi.fn(),
  }) as unknown as ChildProcess;
}

// Models Windows events on every host; CI's real Windows fixtures exercise actual processes.
beforeEach(() => vi.stubGlobal("process", { ...process, platform: "win32" }));
afterEach(() => { mocks.execFile.mockReset(); vi.unstubAllGlobals(); });

describe("Windows killCliTree", () => {
  it("keeps the root's input open until taskkill has retired the tree", async () => {
    const end = vi.fn();
    const proc = Object.assign(child(), { stdin: { end } });
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
      Object.assign(proc, { exitCode: 1 });
      proc.emit("exit", 1);
      callback(null);
      return {};
    });
    await expect(endCliTree(proc, 0)).resolves.toBe(true);
    expect(end).not.toHaveBeenCalled();
    expect(mocks.execFile).toHaveBeenCalledOnce();
  });

  it("lets a leaf finish protocol cleanup on EOF without targeting its retired PID", async () => {
    const proc = child();
    const end = vi.fn(() => queueMicrotask(() => {
      Object.assign(proc, { exitCode: 0 });
      proc.emit("exit", 0);
    }));
    Object.assign(proc, { stdin: { end } });
    await expect(endCliTree(proc, 100, "leaf")).resolves.toBe(true);
    expect(end).toHaveBeenCalledOnce();
    expect(mocks.execFile).not.toHaveBeenCalled();
  });

  it("escalates a leaf that ignores EOF and preserves a failed stop", async () => {
    const proc = child();
    const end = vi.fn();
    Object.assign(proc, { stdin: { end } });
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
      callback(new Error("denied"));
      return {};
    });
    await expect(endCliTree(proc, 10, "leaf")).resolves.toBe(false);
    expect(end).toHaveBeenCalledBefore(mocks.execFile);
    expect(proc.listenerCount("exit")).toBe(0);
  });

  it("accepts successful taskkill after a confirmed exit without waiting for pipe closure", async () => {
    const proc = child();
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
      queueMicrotask(() => { Object.assign(proc, { exitCode: 0 }); callback(null, "", ""); });
      return {} as ChildProcess;
    });

    await expect(killCliTree(proc, 50)).resolves.toBe(true);
    expect(proc.listenerCount("exit")).toBe(0);
    expect(proc.listenerCount("close")).toBe(0);
  });

  it("does not resolve just because taskkill succeeded before the child exit", async () => {
    const proc = child();
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
      queueMicrotask(() => callback(null, "", ""));
      return {} as ChildProcess;
    });
    const finished = vi.fn();
    const stopped = killCliTree(proc, 1000).then(finished);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(finished).not.toHaveBeenCalled();
    Object.assign(proc, { exitCode: 0 });
    proc.emit("exit", 0, null);
    await stopped;
    expect(finished).toHaveBeenCalledWith(true);
    expect(proc.listenerCount("exit")).toBe(0);
    expect(proc.listenerCount("close")).toBe(0);
  });

  it("reports uncertainty if taskkill succeeds but no exit is observed", async () => {
    const proc = child();
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
      queueMicrotask(() => callback(null, "", ""));
      return {} as ChildProcess;
    });
    await expect(killCliTree(proc, 10)).resolves.toBe(false);
    expect(proc.listenerCount("exit")).toBe(0);
    expect(proc.listenerCount("close")).toBe(0);
  });

  it("still reports a genuine taskkill timeout", async () => {
    mocks.execFile.mockImplementation(() => ({} as ChildProcess));

    await expect(killCliTree(child(), 10)).resolves.toBe(false);
  });

  it("waits for taskkill completion when the root exits first", async () => {
    const proc = child();
    let complete!: (error: Error | null) => void;
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => { complete = callback; return {}; });
    const finished = vi.fn();
    const stop = killCliTree(proc).then(finished);
    Object.assign(proc, { exitCode: 0 });
    proc.emit("exit", 0, null);
    proc.emit("close", 0, null);
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();
    complete(null);
    await stop;
    expect(finished).toHaveBeenCalledWith(true);
    expect(mocks.execFile.mock.calls[0]?.[1]).toEqual(["/PID", "12345", "/T", "/F"]);
  });

  it("retains failed tree cleanup after root exit without retrying the retired PID", async () => {
    const proc = child();
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
      queueMicrotask(() => {
        Object.assign(proc, { exitCode: 0 });
        proc.emit("exit", 0, null);
        callback(new Error("partial taskkill"), "", "");
      });
      return {};
    });
    await expect(killCliTree(proc)).resolves.toBe(false);
    await expect(killCliTree(proc)).resolves.toBe(false);
    expect(mocks.execFile).toHaveBeenCalledTimes(1);
    expect(proc.kill).not.toHaveBeenCalled();
  });

  it("does not report a root-only fallback as successful tree cleanup", async () => {
    const proc = child();
    vi.mocked(proc.kill).mockImplementation(() => { Object.assign(proc, { exitCode: 0 }); proc.emit("exit", 0, null); return true; });
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
      queueMicrotask(() => callback(new Error("taskkill unavailable"), "", ""));
      return {};
    });
    await expect(killCliTree(proc)).resolves.toBe(false);
    expect(proc.kill).toHaveBeenCalledTimes(1);
  });

  it("does not taskkill an already exited root or invalid PID", async () => {
    for (const pid of [1, process.pid, -1, 1.5]) {
      await expect(killCliTree(Object.assign(child(), { pid }))).resolves.toBe(false);
    }
    await expect(killCliTree(Object.assign(child(), { exitCode: 0 }))).resolves.toBe(true);
    expect(mocks.execFile).not.toHaveBeenCalled();
  });


  it("shares concurrent attempts and retries failure only while the root remains live", async () => {
    const proc = child();
    let complete!: (error: Error | null) => void;
    mocks.execFile.mockImplementation((_file, _args, _options, callback) => { complete = callback; return {}; });
    const first = killCliTree(proc);
    expect(killCliTree(proc)).toBe(first);
    complete(new Error("denied"));
    await expect(first).resolves.toBe(false);
    const second = killCliTree(proc);
    expect(second).not.toBe(first);
    Object.assign(proc, { exitCode: 0 });
    complete(null);
    await expect(second).resolves.toBe(true);
    expect(mocks.execFile).toHaveBeenCalledTimes(2);
  });

});
