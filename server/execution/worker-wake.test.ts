import { expect, it, vi } from "vitest";
import type { DesktopStep } from "../../shared/execution-worker.ts";
import type { AppConfig } from "../config.ts";
import { ComputerControl } from "../computer-control.ts";
import { UnverifiedStopError } from "../contracts.ts";
import { SharedVpsSeat } from "../shared-vps-seat.ts";
import { TurnResources } from "../turn-resources.ts";
import type { VpsComputerStatus } from "../vps-computer.ts";
import { wakeDesktop } from "./worker-wake.ts";

function fixture() {
  const alias = "test";
  const resources = new TurnResources(), seat = new SharedVpsSeat(resources, new ComputerControl());
  const status = { sshAlias: alias, daemonUp: true, image: true, imageMatches: true, managed: true,
    container: "stopped", container_id: "a".repeat(64), network: "private", mounts: "none", security: "hardened",
  } as VpsComputerStatus;
  const step = vi.fn(async (s: DesktopStep) => s.action === "request" ? "wait" as const :
    s.action === "claim" ? "allow" as const : "received" as const);
  return { status, config: {} as AppConfig, alias, seat, resources, step, current: () => true,
    signal: new AbortController().signal, owner: { threadId: "thread", generation: "generation" } };
}

it("confirms startup against the original desktop and releases the seat", async () => {
  const f = fixture();
  const result = await wakeDesktop(f, async (action, _, id, _runner, _ssh, authorize) => {
    expect(action).toBe("start");
    expect(id).toBe("openbot-shared-desktop:test");
    expect(authorize!(f.status)).toBe(true);
    expect(authorize!(f.status)).toBe(false);
    return { ...f.status, container: "running", ready: true };
  });
  expect(result.ready).toBe(true);
  expect(f.step).toHaveBeenLastCalledWith(expect.objectContaining({ action: "complete", ok: true }));
  expect(f.seat.unresolved(f.alias)).toHaveLength(0);
  expect(f.seat.currentOwner(f.alias)).toBeNull();
});

it.each([{ network: "unsafe" }, { imageMatches: false }, { managed: false }, { container: "missing" },
  { mounts: "unsafe" }, { security: "unsafe" }, { sshAlias: "other" }])("rejects ineligible desktop %j", async patch => {
  const f = fixture();
  Object.assign(f.status, patch);
  const start = vi.fn();
  await expect(wakeDesktop(f, start)).rejects.toThrow("No eligible");
  expect(start).not.toHaveBeenCalled();
  expect(f.step).not.toHaveBeenCalled();
});

it("refuses a replacement at dispatch and reports that nothing was started", async () => {
  const f = fixture();
  await expect(wakeDesktop(f, async (_action, _cfg, _id, _runner, _ssh, authorize) => {
    expect(authorize!({ ...f.status, container_id: "b".repeat(64) })).toBe(false);
    throw new Error("changed");
  })).rejects.toThrow("changed");
  expect(f.step).toHaveBeenLastCalledWith(expect.objectContaining({ action: "complete", ok: false }));
  expect(f.seat.unresolved(f.alias)).toHaveLength(0);
});

it("holds an unconfirmed startup through transport loss", async () => {
  const f = fixture();
  await expect(wakeDesktop(f, async (_action, _cfg, _id, _runner, _ssh, authorize) => {
    expect(authorize!(f.status)).toBe(true);
    throw new Error("transport lost");
  })).rejects.toBeInstanceOf(UnverifiedStopError);
  expect(f.step).toHaveBeenCalledTimes(2);
  expect(f.seat.needsRecovery(f.alias)).toBe(true);
  expect(f.seat.unresolved(f.alias)).toHaveLength(1);
});
