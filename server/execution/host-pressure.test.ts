import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { EngineMemory, type HostMemory } from "../engine-memory.ts";
import { constrainedMemory, lightweightLinux, linuxAdmissionBudget } from "./host-pressure.ts";

const MiB = 1024 * 1024;
const memory = (available: number): HostMemory => ({
  totalBytes: 1024 * MiB, availableBytes: available * MiB, swapFreeBytes: 4096 * MiB, oomKills: 0, fullStall10: 0,
});
const budget = { estimateBytes: 320 * MiB, reserveBytes: 192 * MiB };
const read = (files: Record<string, string>) => (path: string) => {
  const value = files[path];
  if (value === undefined) throw new Error("not mounted");
  return value;
};

describe("Linux installation flags", () => {
  it("enables pressure admission and the lightweight package independently and only on Linux", () => {
    const env = { OPENBOT_ENGINE_MEMORY: "1", OPENBOT_LIGHTWEIGHT: "1" };
    for (const platform of ["win32", "darwin"] as const) {
      expect(linuxAdmissionBudget(env, platform)).toBeUndefined();
      expect(lightweightLinux(env, platform)).toBe(false);
    }
    expect(linuxAdmissionBudget({ OPENBOT_LIGHTWEIGHT: "1" }, "linux")).toBeUndefined();
    expect(lightweightLinux({ OPENBOT_ENGINE_MEMORY: "1" }, "linux")).toBe(false);
    expect(linuxAdmissionBudget({ OMB_ENGINE_MEMORY: "1" }, "linux")).toEqual(budget);
    expect(lightweightLinux(env, "linux")).toBe(true);
    expect(linuxAdmissionBudget({ OMB_ENGINE_MEMORY: "1", OPENBOT_ENGINE_MEMORY: "0" }, "linux")).toBeUndefined();
    expect(lightweightLinux({ OMB_LIGHTWEIGHT: "1", OPENBOT_LIGHTWEIGHT: "0" }, "linux")).toBe(false);
  });

  it("bounds configuration and separates the engine estimate from system headroom", () => {
    const env = { OPENBOT_ENGINE_MEMORY: "1", OMB_ENGINE_ESTIMATE_MIB: "450", OPENBOT_ENGINE_ESTIMATE_MIB: "280", OMB_ENGINE_RESERVE_MIB: "144" };
    expect(linuxAdmissionBudget(env, "linux")).toEqual({ estimateBytes: 280 * MiB, reserveBytes: 144 * MiB });
    for (const value of ["0", "-1", "bogus", "64.25", "9999999"]) {
      expect(linuxAdmissionBudget({ ...env, OPENBOT_ENGINE_ESTIMATE_MIB: value, OPENBOT_ENGINE_RESERVE_MIB: value }, "linux")).toEqual(budget);
    }
  });
});

describe("Linux service memory", () => {
  it("takes the least headroom and highest stall across the host, service, and parent slice", () => {
    const files = {
      "/proc/self/cgroup": "0::/system.slice/openbot.service\n",
      "/sys/fs/cgroup/system.slice/openbot.service/memory.max": String(800 * MiB),
      "/sys/fs/cgroup/system.slice/openbot.service/memory.high": "max",
      "/sys/fs/cgroup/system.slice/openbot.service/memory.current": String(250 * MiB),
      "/sys/fs/cgroup/system.slice/openbot.service/memory.pressure": "full avg10=12.30 avg60=2.30 total=73",
      "/sys/fs/cgroup/system.slice/memory.max": "max",
      "/sys/fs/cgroup/system.slice/memory.high": String(900 * MiB),
      "/sys/fs/cgroup/system.slice/memory.current": String(750 * MiB),
      "/sys/fs/cgroup/system.slice/memory.pressure": "some avg10=31.21\nfull avg10=24.50",
    };
    expect(constrainedMemory(memory(700), read(files))).toMatchObject({
      totalBytes: 800 * MiB, availableBytes: 150 * MiB, fullStall10: 24.5,
    });
    expect(constrainedMemory({ ...memory(100), fullStall10: 40 }, read(files))).toMatchObject({
      availableBytes: 100 * MiB, fullStall10: 40,
    });
  });

  it("uses the mount root in a namespace and waits when a finite limit has unknown usage", () => {
    const files = { "/proc/self/cgroup": "0::/../../host", "/sys/fs/cgroup/memory.max": "1024" };
    expect(constrainedMemory(memory(450), read(files))).toBeNull();
    expect(constrainedMemory(memory(450), read({ ...files, "/sys/fs/cgroup/memory.current": "" }))).toBeNull();
    expect(constrainedMemory(memory(450), read({ ...files, "/sys/fs/cgroup/memory.current": "4096" })))
      .toMatchObject({ availableBytes: 0 });
    expect(constrainedMemory(memory(450), read({}))).toEqual(memory(450));
    expect(constrainedMemory(null, read({}))).toBeNull();
  });
});

describe("self-hosted engine admission", () => {
  it("reserves startup memory even on the first turn, without counting disk swap", async () => {
    let host = memory(511);
    let now = 0;
    const gate = new EngineMemory({ enabled: true, admissionBudget: budget, read: () => host, now: () => now });
    const signal = new AbortController().signal;
    const first = vi.fn(), second = vi.fn();
    const a = gate.admit("one", signal, first);
    expect(first).toHaveBeenCalledOnce();
    expect(first.mock.calls[0]![0]).not.toMatch(/Cloud/);
    host = memory(512);
    gate.turnEnded("unrelated");
    expect(await a).toBe(true);
    now += 120_000;
    const b = gate.admit("two", signal, second);
    expect(second).toHaveBeenCalledOnce();
    gate.turnEnded("one");
    expect(await b).toBe(true);
    gate.turnEnded("two");
    expect(gate.busy()).toBe(0);
  });

  it("accepts cancellation while notifying about an anticipated browser launch", async () => {
    const gate = new EngineMemory({ enabled: true, admissionBudget: budget, read: () => memory(600) });
    gate.useBrowsers({ starts: () => true, running: () => false, stopped: vi.fn(), reclaimUnused: vi.fn() });
    const stop = new AbortController();
    expect(await gate.admit("one", stop.signal, () => stop.abort())).toBe(false);
    expect(gate.busy()).toBe(0);
  });

  it("keeps a blocked request cancellable during high pressure and unreadable memory", async () => {
    for (const host of [{ ...memory(900), fullStall10: 25 }, null]) {
      const gate = new EngineMemory({ enabled: true, admissionBudget: budget, read: () => host });
      const stop = new AbortController();
      const pending = gate.admit("one", stop.signal, () => {});
      expect(gate.headroom()).toBe(0.1);
      stop.abort();
      expect(await pending).toBe(false);
      expect(gate.busy()).toBe(0);
    }
  });

  it("does not reclaim idle or active processes or close browsers under pressure", async () => {
    const host = { ...memory(90), fullStall10: 99 };
    const signal = vi.fn(), reclaimUnused = vi.fn();
    let now = 1_800_000_000_000;
    const gate = new EngineMemory({ enabled: true, admissionBudget: budget, read: () => host, signal, now: () => now });
    gate.useBrowsers({ starts: () => false, running: () => false, stopped: vi.fn(), reclaimUnused });
    const child = Object.assign(new EventEmitter(), { pid: 1234 });
    gate.within("work", () => gate.track(child as unknown as ChildProcess));
    gate.tick();
    gate.turnStarted("work");
    gate.tick();
    now += 120_000;
    gate.tick();
    expect(gate.stallCause("work", "timeout")).toContain("Memory was low");
    expect(signal).not.toHaveBeenCalled();
    expect(reclaimUnused).not.toHaveBeenCalled();
    host.oomKills = 1;
    child.emit("exit", null, "SIGKILL");
    expect(gate.stopText("work")).toBeNull();
    gate.turnEnded("work");
  });
});
