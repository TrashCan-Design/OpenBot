import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "./config.ts";
import { ComputerControl } from "./computer-control.ts";
import { TurnResources } from "./turn-resources.ts";
import { SharedVpsJournal } from "./shared-vps-journal.ts";
import { SharedVpsSeat } from "./shared-vps-seat.ts";
import { SharedVpsGateway } from "./shared-vps-gateway.ts";
import type { BotRecord } from "./store.ts";
import { sharedVpsOwnerId } from "./shared-vps.ts";
import { drainSharedVpsViewers, noSharedViewerConnected, recoverSharedVps } from "./shared-vps-host.ts";
const fake = vi.hoisted(() => ({ close: vi.fn(), status: vi.fn(), action: vi.fn(), runner: vi.fn() }));
vi.mock("./vps-computer.ts", async importOriginal => ({ ...await importOriginal<typeof import("./vps-computer.ts")>(), closeAllVpsDesktopTunnels: fake.close, vpsComputerStatus: fake.status, vpsComputerAction: fake.action, defaultRunner: fake.runner }));
const container = "a".repeat(64), alias = "gcp";
const config = { vps: { sshAlias: alias } } as AppConfig;
const gateways: SharedVpsGateway[] = [];
beforeEach(() => {
  let running = true;
  fake.status.mockImplementation(async () => ({ container_id: container, managed: true, ready: running, container: running ? "running" : "stopped" }));
  fake.runner.mockResolvedValue({ stdout: "", stderr: "" });
  fake.action.mockImplementation(async (action, _cfg, _owner, runner) => {
    await runner(["-H", `ssh://${alias}`, action, container], {});
    running = action !== "stop"; return fake.status();
  });
});
afterEach(async () => { await Promise.all(gateways.splice(0).map(gateway => gateway.close())); vi.resetAllMocks(); });
function fixture(target = container) {
  const journal = new SharedVpsJournal(); journal.add({ id: "abandoned", alias, owner: "bot:old-turn", target });
  const seat = new SharedVpsSeat(new TurnResources(), new ComputerControl(), () => {}, journal);
  const gateway = new SharedVpsGateway(seat, () => { throw new Error("Recovery must not dispatch tools"); }); gateways.push(gateway);
  return { seat, gateway };
}
describe("shared desktop recovery lifecycle", () => {
  it("stops and starts the same managed container without deleting files or publishing ports", async () => {
    const f = fixture(); await recoverSharedVps(f.gateway, f.seat, config, alias);
    expect(fake.runner.mock.calls.map(([args]) => args)).toEqual([["-H", "ssh://gcp", "stop", container], ["-H", "ssh://gcp", "start", container]]);
    expect(f.seat.unresolved(alias)).toEqual([]); expect(f.seat.recovering(alias)).toBe(false);
  });
  it("closes only this shared tunnel even when one of its viewers fails to disconnect", async () => {
    const bots = ["one", "two", "other"].map(id => ({ id, cloudBackend: "vps", vpsDesktopMode: "shared" } as BotRecord));
    const viewer = { drainForTarget: vi.fn().mockRejectedValueOnce(new Error("viewer")).mockResolvedValue(undefined) };
    await expect(drainSharedVpsViewers(alias, bots, bot => bot.id === "other" ? "elsewhere" : alias, viewer)).rejects.toThrow("disconnect");
    expect(viewer.drainForTarget.mock.calls).toEqual([["vps/one"], ["vps/two"]]);
    expect(fake.close.mock.calls).toEqual([[sharedVpsOwnerId(alias)]]);
  });
  it.each([true, false])("retries an uncertain tunnel close once and requires confirmation (closed %s)", async closed => {
    fake.close.mockRejectedValueOnce(new Error("uncertain"));
    if (closed) fake.close.mockResolvedValueOnce(undefined);
    else fake.close.mockRejectedValueOnce(new Error("still uncertain"));
    const result = drainSharedVpsViewers(alias, [], () => alias, { drainForTarget: vi.fn() });
    if (closed) await expect(result).resolves.toBeUndefined();
    else await expect(result).rejects.toThrow("disconnect");
    expect(fake.close.mock.calls).toEqual([[sharedVpsOwnerId(alias)], [sharedVpsOwnerId(alias)]]);
  });
  it("retains the recovery barrier when the stopped desktop fails to restart", async () => {
    const f = fixture();
    fake.runner.mockResolvedValueOnce({ stdout: "", stderr: "" }).mockRejectedValueOnce(new Error("restart failed"));
    await expect(recoverSharedVps(f.gateway, f.seat, config, alias)).rejects.toThrow("restart failed");
    expect(fake.runner).toHaveBeenCalledTimes(2);
    expect(f.seat.recovering(alias)).toBe(true);
    expect(f.seat.unresolved(alias).some(row => row.id === "abandoned")).toBe(true);
  });
  it("keeps the journal blocked if SSH fails before stop is confirmed", async () => {
    const f = fixture(); fake.runner.mockRejectedValue(new Error("SSH lost"));
    await expect(recoverSharedVps(f.gateway, f.seat, config, alias)).rejects.toThrow("SSH lost");
    expect(fake.runner).toHaveBeenCalledTimes(1); expect(f.seat.recovering(alias)).toBe(true); expect(f.seat.unresolved(alias).length).toBeGreaterThan(0);
  });
  it("refuses recovery of an identity different from the abandoned action", async () => {
    const f = fixture("b".repeat(64));
    await expect(recoverSharedVps(f.gateway, f.seat, config, alias)).rejects.toThrow("different container");
    expect(fake.runner).not.toHaveBeenCalled(); expect(f.seat.recovering(alias)).toBe(true);
  });
  it("rechecks identity before sending any lifecycle command", async () => {
    const f = fixture(); fake.status.mockResolvedValueOnce({ container_id: container, managed: true, ready: true, container: "running" }).mockResolvedValue({ container_id: "b".repeat(64), managed: true, ready: true, container: "running" });
    await expect(recoverSharedVps(f.gateway, f.seat, config, alias)).rejects.toThrow("identity changed");
    expect(fake.runner).not.toHaveBeenCalled(); expect(f.seat.recovering(alias)).toBe(true);
  });
});

it("reconciles only on a positive idle response from the verified managed guest", async () => {
  expect(await noSharedViewerConnected("other", config)).toBe(false);
  expect(await noSharedViewerConnected(alias, config)).toBe(false);
  expect(fake.runner).not.toHaveBeenCalled();
  fake.status.mockResolvedValue({ container_id: container, ready: true, managed: true, imageMatches: true });
  expect(await noSharedViewerConnected(alias, config)).toBe(false);
  fake.runner.mockResolvedValue({ stdout: "idle\n" });
  expect(await noSharedViewerConnected(alias, config)).toBe(true);
  expect(fake.runner).toHaveBeenCalledWith(["-H", "ssh://gcp", "exec", "-u", "cua", container, "/opt/venv/bin/python", "-I", "-c", expect.stringContaining("/proc/net")], { timeoutMs: 5_000 });
});
