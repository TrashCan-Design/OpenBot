import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { DesktopDecision, DesktopStep } from "../../shared/execution-worker.ts";
import type { AppConfig } from "../config.ts";
import { UnverifiedStopError } from "../contracts.ts";
import { sharedVpsOwnerId, sharedVpsResource } from "../shared-vps.ts";
import type { SharedVpsSeat } from "../shared-vps-seat.ts";
import type { TurnOwner, TurnResources } from "../turn-resources.ts";
import { defaultRunner, inspectVpsForAuto, vpsComputerAction, type VpsCommandRunner, type VpsComputerStatus } from "../vps-computer.ts";
import type { VpsPower } from "../vps-power.ts";
import { START_DESKTOP } from "./laptop-desktop.ts";

interface Wake {
  status: VpsComputerStatus;
  alias: string;
  config: AppConfig;
  owner: TurnOwner;
  seat: SharedVpsSeat;
  resources: TurnResources;
  current(): boolean;
  step(request: DesktopStep): Promise<DesktopDecision>;
  signal: AbortSignal;
}

function eligible(status: VpsComputerStatus, alias: string, container: string) {
  return status.sshAlias === alias && status.daemonUp && status.managed && status.imageMatches && status.image &&
    status.network === "private" && status.mounts === "none" && status.security === "hardened" && status.container_id === container;
}

type Dispatch = (operation: string, active: () => boolean, begin: () => void) => Promise<VpsComputerStatus>;

async function approvedStart({ alias, owner, seat, resources, current, step, signal }: Wake, container: string,
  dispatch: Dispatch): Promise<VpsComputerStatus> {
  const active = () => !signal.aborted && current() && !seat.recovering(alias) && !seat.requested(alias);
  if (!active() || !/^[0-9a-f]{64}$/.test(container)) throw new Error("No eligible stopped desktop");
  const operation = randomUUID();
  let decision = await step({ action: "request", operation, name: START_DESKTOP, args: {}, container });
  for (let first = true; decision === "wait"; first = false) {
    if (!first) await delay(1000, undefined, { signal });
    if (!active()) throw new Error("Desktop access ended");
    decision = await step({ action: "claim", operation });
  }
  if (decision !== "allow") throw new Error("Desktop start was not approved");
  const resource = sharedVpsResource(alias);
  const holder = owner.threadId + ":" + owner.generation;
  const owns = () => active() && resources.owns(resource, owner);
  let dispatched = false;
  let admitted = false;
  try {
    if (!active() || !resources.claim(resource, owner) || !seat.admitStart(alias, holder, operation, container)) {
      throw new Error("Desktop in use");
    }
    admitted = true;
    const ready = await dispatch(operation, owns, () => {
      if (dispatched || !owns()) throw new Error("Desktop access ended");
      dispatched = true;
    });
    if (!dispatched || !ready.ready || !eligible(ready, alias, container)) throw new Error("Desktop startup could not be confirmed");
    seat.finish(alias, holder, operation, START_DESKTOP);
    admitted = false;
    if (await step({ action: "complete", operation, ok: true }) !== "received") throw new UnverifiedStopError();
    return ready;
  } catch (error) {
    if (admitted && dispatched) seat.block(alias);
    if (dispatched) throw new UnverifiedStopError();
    if (admitted) seat.finish(alias, holder, operation);
    if (await step({ action: "complete", operation, ok: false }) !== "received") throw new UnverifiedStopError();
    throw error;
  } finally {
    resources.releaseOne(resource, owner);
  }
}

export async function wakeDesktop(wake: Wake, start = vpsComputerAction): Promise<VpsComputerStatus> {
  const { status, alias, config } = wake;
  const container = status.container_id;
  if (status.container !== "stopped" || !container || !eligible(status, alias, container)) throw new Error("No eligible stopped desktop");
  return approvedStart(wake, container, async (_, active, begin) => {
    let issued = false;
    return start("start", config, sharedVpsOwnerId(alias), undefined, undefined, before => {
      if (issued || !active() || !eligible(before, alias, container)) return false;
      begin();
      issued = true;
      return true;
    });
  });
}

async function withinDeadline<T>(signal: AbortSignal, task: Promise<T>) {
  let abort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(new Error("VPS startup ended"));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  try { return await Promise.race([task, stopped]); }
  finally { signal.removeEventListener("abort", abort); }
}

export async function wakeVpsHost(wake: Wake, power: VpsPower,
  inspect = inspectVpsForAuto, start = vpsComputerAction, pollMs = 2500): Promise<VpsComputerStatus> {
  const { alias, status, config } = wake;
  if (!status.configured || status.daemonUp || status.sshAlias !== alias || !power.current()) {
    throw new Error("No eligible powered-off VPS");
  }
  const container = power.container;
  const desktop = sharedVpsOwnerId(alias);
  return approvedStart(wake, container, async (operation, active, begin) => {
    const deadline = Date.now() + 120_000;
    const signal = AbortSignal.any([wake.signal, AbortSignal.timeout(120_000)]);
    function allowed() {
      return !signal.aborted && Date.now() < deadline && active() && power.current();
    }
    const bounded: VpsCommandRunner = (args, options) => {
      const budget = deadline - Date.now() - 6_000;
      if (budget <= 0 || signal.aborted || !active()) throw new Error("VPS startup ended");
      return defaultRunner(args, { ...options, timeoutMs: Math.min(options?.timeoutMs ?? 10_000, budget) });
    };
    const call = (action: "start" | "status") => withinDeadline(signal, power.call(action, operation, signal));
    if (!allowed() || await call("status") !== "stopped" || !allowed()) {
      throw new Error("The provider did not confirm that the configured VPS is stopped");
    }
    begin();
    let state = await call("start");
    while (allowed()) {
      if (state === "running") {
        const found = await withinDeadline(signal, inspect(config, desktop, bounded));
        if (!allowed() || found.sshAlias !== alias) break;
        if (found.daemonUp) {
          if (!eligible(found, alias, container)) break;
          if (found.container === "running" && found.ready) return found;
          if (found.container === "stopped") {
            let issued = false;
            return withinDeadline(signal, start("start", config, desktop, bounded, undefined, before => {
              if (issued || !allowed() || before.container !== "stopped" || !eligible(before, alias, container)) return false;
              issued = true;
              return true;
            }));
          }
        }
      }
      await delay(pollMs, undefined, { signal });
      if (!allowed()) break;
      state = await call("status");
    }
    throw new Error("VPS readiness could not be confirmed");
  });
}
