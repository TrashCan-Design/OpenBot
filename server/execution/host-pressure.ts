import { readFileSync } from "node:fs";
import { posix } from "node:path";
import type { HostMemory } from "../engine-memory.ts";

const MIB = 1024 * 1024;

export function lightweightLinux(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  return platform === "linux" && (env.OPENBOT_LIGHTWEIGHT ?? env.OMB_LIGHTWEIGHT) === "1";
}

export interface AdmissionBudget {
  estimateBytes: number;
  reserveBytes: number;
}

export function linuxAdmissionBudget(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): AdmissionBudget | undefined {
  if (platform !== "linux" || (env.OPENBOT_ENGINE_MEMORY ?? env.OMB_ENGINE_MEMORY) !== "1") return;
  const mib = (raw: string | undefined, fallback: number) => {
    const value = Number(raw);
    return (Number.isInteger(value) && value >= 64 && value <= 16384 ? value : fallback) * MIB;
  };
  return {
    estimateBytes: mib(env.OPENBOT_ENGINE_ESTIMATE_MIB ?? env.OMB_ENGINE_ESTIMATE_MIB, 320),
    reserveBytes: mib(env.OPENBOT_ENGINE_RESERVE_MIB ?? env.OMB_ENGINE_RESERVE_MIB, 192),
  };
}

/** Linux cgroup v2 applies the limits of all ancestors. MemAvailable can include
 * memory outside the service's group and memory.high can throttle before memory.max. */
export function constrainedMemory(host: HostMemory | null, read: (path: string) => string = path => readFileSync(path, "utf8")): HostMemory | null {
  if (!host) return null;
  const get = (path: string) => {
    try { return read(path).trim(); } catch { return undefined; }
  };
  const path = /^0::(\/.*)$/m.exec(get("/proc/self/cgroup") ?? "")?.[1];
  const root = "/sys/fs/cgroup";
  const { dirname, join } = posix;
  let group = path && !path.split("/").includes("..") ? join(root, path) : root;
  const result = { ...host };
  for (;;) {
    const limits = [get(join(group, "memory.max")), get(join(group, "memory.high"))]
      .filter((n): n is string => n !== undefined && /^\d+$/.test(n)).map(Number);
    if (limits.length) {
      const usage = get(join(group, "memory.current"));
      if (!usage || !/^\d+$/.test(usage)) return null;
      const current = Number(usage);
      const limit = Math.min(...limits);
      result.totalBytes = Math.min(result.totalBytes, limit);
      result.availableBytes = Math.min(result.availableBytes, Math.max(0, limit - current));
    }
    const full = /^full avg10=([\d.]+)/m.exec(get(join(group, "memory.pressure")) ?? "");
    if (full && Number.isFinite(Number(full[1]))) result.fullStall10 = Math.max(result.fullStall10 ?? 0, Number(full[1]));
    if (group === root) return result;
    group = dirname(group);
  }
}
