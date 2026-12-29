import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { DesktopDecision, DesktopStep } from "../../shared/execution-worker.ts";
import type { AppConfig } from "../config.ts";
import { UnverifiedStopError } from "../contracts.ts";
import { sharedVpsOwnerId, sharedVpsResource } from "../shared-vps.ts";
import type { SharedVpsSeat } from "../shared-vps-seat.ts";
import type { TurnOwner, TurnResources } from "../turn-resources.ts";
import { vpsComputerAction, type VpsComputerStatus } from "../vps-computer.ts";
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

export async function wakeDesktop({ status, alias, config, owner, seat, resources, current, step, signal }: Wake,
  start = vpsComputerAction): Promise<VpsComputerStatus> {
  const container = status.container_id;
  const active = () => !signal.aborted && current() && !seat.recovering(alias) && !seat.requested(alias);
  if (!active() || status.container !== "stopped" || status.sshAlias !== alias || !status.daemonUp || !status.managed ||
      !status.imageMatches || !status.image || status.network !== "private" || status.mounts !== "none" || status.security !== "hardened" ||
      !container || !/^[0-9a-f]{64}$/.test(container)) throw new Error("No eligible stopped desktop");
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
  let dispatched = false;
  let admitted = false;
  try {
    if (!active() || !resources.claim(resource, owner) || !seat.admitStart(alias, holder, operation, container)) {
      throw new Error("Desktop in use");
    }
    admitted = true;
    const ready = await start("start", config, sharedVpsOwnerId(alias), undefined, undefined, before => {
      if (dispatched || !active() || !resources.owns(resource, owner) || before.sshAlias !== alias || before.container_id !== container) return false;
      dispatched = true;
      return true;
    });
    if (!dispatched || !ready.ready || ready.sshAlias !== alias || ready.container_id !== container || !ready.managed || !ready.imageMatches) {
      throw new Error("Desktop startup could not be confirmed");
    }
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
