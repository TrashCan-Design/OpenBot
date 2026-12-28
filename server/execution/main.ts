import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { ExecutionAdmission } from "./admission.ts";
import { ExecutionStore } from "./job-store.ts";
import { executionProfile } from "./policy.ts";
import { PrimaryPresence } from "./placement.ts";
import { primaryDeviceStatus } from "../tailscale.ts";
import type { ProviderInstance } from "../contracts.ts";
import { withExecution, type ExecutionHooks } from "./provider.ts";

export function createMainExecution(dataDir: string, embedded: boolean, hooks: ExecutionHooks & { singleOwner(): boolean }) {
  const profile = executionProfile(process.env, process.platform, embedded);
  if (!profile) return;
  const device = process.env.OPENBOT_PRIMARY_DEVICE_ID?.trim();
  if (profile === "primary" && !device) throw new Error("Set OPENBOT_PRIMARY_DEVICE_ID before enabling laptop-only execution");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const store = new ExecutionStore(join(dataDir, "runtime.db"));
  const presence = new PrimaryPresence();
  const admission = new ExecutionAdmission(store, minutes =>
    profile === "serial" ? "unconfigured" : hooks.singleOwner() ? presence.state(Date.now(), minutes) : "unknown");
  let closed = false;
  let timer: NodeJS.Timeout | undefined;
  async function poll(id: string) {
    const observation = await primaryDeviceStatus(id).catch(() => "unknown" as const);
    if (closed) return;
    presence.observe(observation, Date.now());
    admission.wake();
    timer = setTimeout(() => void poll(id), 10_000);
    timer.unref();
  }
  if (profile === "primary" && device) void poll(device);
  return {
    admission,
    routineDispatched: (id: string) => store.dispatched(id),
    wrap: (instance: ProviderInstance) => withExecution(instance, admission, hooks),
    close() {
      closed = true;
      clearTimeout(timer);
      admission.close();
    },
  };
}
