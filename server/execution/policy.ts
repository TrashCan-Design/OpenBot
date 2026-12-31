import {
  DEFAULT_EXECUTION_POLICY, EXECUTION_LIMITS, validExecutionLimit,
  type ExecutionPolicy, type RoutineExecution,
} from "../../shared/execution-policy.ts";

export function parseExecutionPolicy(input: unknown): ExecutionPolicy | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const keys = Object.keys(DEFAULT_EXECUTION_POLICY);
  if (Object.keys(input).length !== keys.length || !keys.every(key => Object.hasOwn(input, key))) return null;
  const policy = input as ExecutionPolicy;
  if (typeof policy.paused !== "boolean" || typeof policy.agyEnabled !== "boolean") return null;
  for (const key of Object.keys(EXECUTION_LIMITS) as Array<keyof typeof EXECUTION_LIMITS>) {
    if (!validExecutionLimit(key, policy[key])) return null;
  }
  return { ...policy };
}

export function effectivePolicy(policy: ExecutionPolicy, routine?: { timeoutMinutes?: number; execution?: RoutineExecution }): ExecutionPolicy {
  const result = parseExecutionPolicy({
    ...policy, ...routine?.execution, executionMinutes: routine?.timeoutMinutes ?? policy.executionMinutes,
    paused: policy.paused, agyEnabled: policy.agyEnabled,
  });
  if (!result) throw new Error("Invalid execution settings");
  return result;
}

export function executionProfile(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, embedded: boolean): "serial" | "primary" | "server" | null {
  if (embedded || platform !== "linux" || (env.OPENBOT_CLOUD_ROLE ?? env.OMB_CLOUD_ROLE)) return null;
  const primary = env.OPENBOT_ALWAYS_ON === "1";
  const serverOnly = env.OPENBOT_SERVER_ONLY === "1";
  if (serverOnly && (!primary || env.OPENBOT_PRIMARY_DEVICE_ID || env.OPENBOT_PRIMARY_WORKER_KEY)) {
    throw new Error("Server-only execution requires OPENBOT_ALWAYS_ON=1 and no primary device or worker key");
  }
  const limit = env.OPENBOT_MAX_CONCURRENT_TURNS ?? env.OMB_MAX_CONCURRENT_TURNS;
  if (!primary && (!limit || limit === "0")) return null;
  if (limit !== undefined && limit !== "1") throw new Error("Single-step execution requires OPENBOT_MAX_CONCURRENT_TURNS=1");
  return serverOnly ? "server" : primary ? "primary" : "serial";
}
