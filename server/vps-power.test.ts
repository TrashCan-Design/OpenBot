import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ComputerControl } from "./computer-control.ts";
import { UnverifiedStopError } from "./contracts.ts";
import type { ApprovalBus } from "./peer-approval.ts";
import "./server-line-packs.ts";
import { setConversationLanguage } from "./server-lines.ts";
import { SharedVpsSeat } from "./shared-vps-seat.ts";
import { SharedVpsJournal } from "./shared-vps-journal.ts";
import type { BotRecord, Message } from "./store.ts";
import { TurnResources } from "./turn-resources.ts";
import type { VpsComputerStatus } from "./vps-computer.ts";
import { powerGrant, type VpsPower } from "./vps-power.ts";
import { answerPowerAsk, cancelPowerAsks, prepareTurnVps } from "./vps-turn.ts";
import { wakeVpsHost } from "./execution/worker-wake.ts";
import { sharedVpsOwnerId, sharedVpsResource } from "./shared-vps.ts";

const alias = "approved-host", container = "a".repeat(64), botId = randomUUID();
const config = { vps: { sshAlias: alias } };
const desktop = sharedVpsOwnerId(alias);
const offline = { configured: true, sshAlias: alias, daemonUp: false, container: "missing" } as VpsComputerStatus;
const ready = { ...offline, ready: true, daemonUp: true, managed: true, imageMatches: true, image: true,
  container: "running", container_id: container, network: "private", mounts: "none", security: "hardened" } as VpsComputerStatus;

it.skipIf(process.platform === "win32")("calls only the approved local helper and verifies instance, operation and revision", async () => {
  const dir = mkdtempSync(join(tmpdir(), "openbot-power-"));
  const path = join(dir, "provider");
  const file = join(dir, "power.json");
  const operation = randomUUID();
  const script = `#!/bin/sh
test "$#" = 2 && test "$1" = status && test "$2" = ${operation} && test -z "$HOME" || exit 3
echo '{"instance":"instance-id","operation":"${operation}","state":"stopped"}'
`;
  const plan = { alias, instance: "instance-id", bots: [botId], container, sha256: createHash("sha256").update(script).digest("hex") };
  const read = (name: string) => readFileSync(name);
  const signal = new AbortController().signal;
  try {
    expect(powerGrant(alias, botId, dir)).toBeUndefined();
    writeFileSync(path, script, { mode: 0o700 });
    writeFileSync(file, JSON.stringify(plan));
    expect(() => powerGrant(alias, botId, dir)).toThrow();
    expect(powerGrant("other", botId, dir, read)).toBeUndefined();
    expect(powerGrant(alias, randomUUID(), dir, read)).toBeUndefined();
    const grant = powerGrant(alias, botId, dir, read)!;
    expect(await grant.call("status", operation, signal)).toBe("stopped");
    await expect(grant.call("start", operation, signal)).rejects.toThrow("did not confirm");
    await expect(grant.call("status", randomUUID(), signal)).rejects.toThrow("did not confirm");
    writeFileSync(file, JSON.stringify({ ...plan, instance: "other" }));
    expect(grant.current()).toBe(false);
    await expect(powerGrant(alias, botId, dir, read)!.call("status", operation, signal)).rejects.toThrow("did not confirm");
    writeFileSync(file, JSON.stringify({ ...plan, command: "unexpected" }));
    expect(() => powerGrant(alias, botId, dir, read)).toThrow();
    writeFileSync(file, JSON.stringify(plan));
    writeFileSync(path, script + "\n");
    await expect(grant.call("status", operation, signal)).rejects.toThrow();
    expect(() => powerGrant(alias, botId, dir, read)).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function setup(journal?: SharedVpsJournal) {
  const resources = new TurnResources();
  const seat = new SharedVpsSeat(resources, new ComputerControl(), undefined, journal);
  const owner = { threadId: "thread", generation: "turn" };
  const bot = { id: botId, name: "Power test", computer: "cloud", cloudBackend: "vps", vpsDesktopMode: "shared",
    autoStartVps: true } as BotRecord;
  const messages: Message[] = [];
  const bus = { store: {
    projectBotForTask: () => bot, groupByThread: () => undefined, messagesFor: () => messages,
    appendMessage(_thread: string, message: Message) { message.id = randomUUID(); messages.push(message); return message; },
    patchMessage(_thread: string, id: string, patch: Partial<Message>) {
      return Object.assign(messages.find(row => row.id === id)!, patch);
    },
  } } as unknown as ApprovalBus;
  const turn = { owner, bot, resources, seat, current: vi.fn(() => true), bus, full: vi.fn(() => false) };
  const power: VpsPower = { container, current: () => true, call: vi.fn(async (action: "status" | "start") =>
    action === "status" ? "stopped" as const : "running" as const) };
  const inspect = vi.fn().mockResolvedValueOnce(offline).mockResolvedValue(ready);
  const start = vi.fn();
  const controller = new AbortController();
  const step = vi.fn(async () => "allow" as const).mockResolvedValueOnce("allow");
  const wake = { ...turn, config, status: offline, alias, step, signal: controller.signal };
  const run = () => prepareTurnVps(config, desktop, turn, () => power, inspect, start);
  return { turn, wake, messages, controller, resources, seat, power, inspect, start, run };
}

it("explains VPS charges and confirms startup in the conversation language", async () => {
  const f = setup();
  setConversationLanguage(id => id === f.turn.owner.threadId ? "de" : undefined);
  try {
    const result = f.run();
    await vi.waitFor(() => expect(f.messages[0]?.card?.requestId).toBeDefined());
    const card = f.messages[0].card!;
    expect(answerPowerAsk(card.requestId!, "allow")).toBe(true);
    await result;
    expect(card.title).toContain("starten?");
    expect(card.subtitle).toContain("Power test benötigt");
    expect(card.subtitle).toContain("Hostingkosten");
    expect(f.messages.at(-1)?.text).toContain("Desktop überprüft");
  } finally {
    cancelPowerAsks(f.turn.owner.threadId);
    setConversationLanguage(() => undefined);
  }
});

it.each(["allow", "deny", "cancel", "revoked", "disabled"])("Main routes a one-shot power approval and handles %s", async outcome => {
  const f = setup();
  const result = f.run();
  await vi.waitFor(() => expect(f.messages[0]?.card?.requestId).toBeDefined());
  const id = f.messages[0].card!.requestId!;
  expect(f.power.call).not.toHaveBeenCalled();
  if (outcome === "revoked") f.turn.bot.autoStartVps = false;
  if (outcome === "disabled") f.turn.bot.computer = "off";
  if (outcome === "cancel") cancelPowerAsks("thread");
  else expect(answerPowerAsk(id, outcome === "deny" ? "deny" : "allow")).toBe(true);
  expect(answerPowerAsk(id, "allow")).toBe(false);
  if (outcome === "allow") {
    expect(await result).toEqual(ready);
    expect(f.power.call).toHaveBeenCalledTimes(2);
    expect(f.messages.at(-1)?.text).toContain("verified");
  } else {
    await expect(result).rejects.toThrow();
    expect(f.power.call).not.toHaveBeenCalled();
  }
  expect(f.seat.unresolved(alias)).toHaveLength(0);
  expect(f.resources.free(sharedVpsResource(alias))).toBe(true);
  expect(f.start).not.toHaveBeenCalled();
});

it("Main preserves normal provisioning for opted-out bots, per-bot computers and absent hooks", async () => {
  const f = setup();
  const hook = vi.fn(() => undefined);
  for (const id of [botId, desktop]) await prepareTurnVps(config, id, f.turn, hook, f.inspect, f.start);
  f.turn.bot.autoStartVps = false;
  await prepareTurnVps(config, desktop, f.turn, hook, f.inspect, f.start);
  expect(hook).toHaveBeenCalledTimes(1);
  expect(f.inspect).not.toHaveBeenCalled();
  expect(f.start).toHaveBeenCalledTimes(3);
  expect(f.start).toHaveBeenLastCalledWith("provision", config, desktop);
});

it("a network error on a running server cannot authorize a reboot", async () => {
  const f = setup();
  f.turn.full.mockReturnValue(true);
  vi.mocked(f.power.call).mockResolvedValue("running");
  await expect(f.run()).rejects.toThrow("did not confirm");
  expect(f.power.call).toHaveBeenCalledTimes(1);
  expect(f.seat.needsRecovery(alias)).toBe(false);
  expect(f.seat.unresolved(alias)).toEqual([]);
});

it("polls a starting provider, then starts only the pinned, stopped, managed container", async () => {
  const f = setup();
  const before = { ...ready, ready: false, container: "stopped" as const };
  const step = vi.fn().mockResolvedValueOnce("allow").mockResolvedValue("received");
  vi.mocked(f.power.call).mockResolvedValueOnce("stopped").mockResolvedValueOnce("starting").mockResolvedValue("running");
  const inspect = vi.fn().mockResolvedValueOnce(offline).mockResolvedValue(before);
  const start = vi.fn(async (action, _cfg, id, _runner, _ssh, authorize) => {
    expect(action).toBe("start");
    expect(id).toBe(desktop);
    expect(authorize({ ...before, container_id: "c".repeat(64) })).toBe(false);
    expect(authorize(before)).toBe(true);
    expect(authorize(before)).toBe(false);
    return ready;
  });
  expect(await wakeVpsHost({ ...f.wake, step }, f.power, inspect, start, 1)).toEqual(ready);
  const calls = vi.mocked(f.power.call).mock.calls;
  expect(calls.map(call => call[0])).toEqual(["status", "start", "status", "status"]);
  expect(new Set(calls.map(call => call[1])).size).toBe(1);
  expect(start).toHaveBeenCalledTimes(1);
  expect(step).toHaveBeenLastCalledWith({ action: "complete", operation: calls[0][1], ok: true });
});

it.each(["changed", "revoked", "cancel", "takeover", "lost"])("retains the operation through restart after %s following dispatch", async fault => {
  const dir = mkdtempSync(join(tmpdir(), "openbot-power-journal-"));
  const file = join(dir, "operations.json");
  try {
    const f = setup(new SharedVpsJournal(file));
    vi.mocked(f.power.call).mockImplementation(async action => {
      if (action === "status") return "stopped";
      expect(f.seat.unresolved(alias)).toHaveLength(1);
      if (fault === "revoked") f.wake.current.mockReturnValue(false);
      if (fault === "cancel") f.controller.abort();
      if (fault === "takeover") f.resources.startWaiting(sharedVpsResource(alias), { threadId: "shared-vps-person:test", generation: "user" });
      if (fault === "lost") throw new Error("unknown result");
      return "running";
    });
    const inspect = vi.fn().mockResolvedValue({ ...ready, container_id: "e".repeat(64) });
    await expect(wakeVpsHost(f.wake, f.power, inspect, f.start, 1)).rejects.toBeInstanceOf(UnverifiedStopError);
    expect(f.start).not.toHaveBeenCalled();
    expect(f.seat.needsRecovery(alias)).toBe(true);
    const next = setup(new SharedVpsJournal(file));
    expect(next.seat.unresolved(alias)).toMatchObject([{ target: container }]);
    await expect(wakeVpsHost(next.wake, next.power, inspect, next.start, 1)).rejects.toThrow();
    expect(next.power.call).not.toHaveBeenCalled();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("a stalled provider is bounded by the dispatch deadline and cannot start again", async () => {
  const f = setup();
  const timeout = new AbortController();
  const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
  try {
    vi.mocked(f.power.call).mockResolvedValueOnce("stopped").mockImplementationOnce(() => new Promise(() => {}));
    const result = wakeVpsHost(f.wake, f.power, f.inspect, f.start);
    await vi.waitFor(() => expect(f.power.call).toHaveBeenCalledTimes(2));
    expect(timer).toHaveBeenCalledWith(120_000);
    timeout.abort();
    await expect(result).rejects.toBeInstanceOf(UnverifiedStopError);
    expect(f.seat.needsRecovery(alias)).toBe(true);
    expect(f.start).not.toHaveBeenCalled();
  } finally { timer.mockRestore(); }
});

it("rechecks the exact stopped instance before a provider-neutral start and refuses ambiguous status", async () => {
  const operation = randomUUID();
  const config = JSON.stringify({ status: "https://service.example/v2/servers/42", start: "https://service.example/v2/servers/42/actions",
    method: "POST", body: { action: "on" }, idField: "server.id", stateField: "server.status", stopped: ["off"], starting: ["busy"], running: ["on"] });
  const grant = powerGrant(alias, botId, "/power", path => Buffer.from(path.endsWith("power.json") ? JSON.stringify({
    alias, container, bots: [botId], transport: "https", instance: "42", sha256: createHash("sha256").update(config).digest("hex"),
  }) : path.endsWith(".token") ? "private" : config))!;
  let server = { id: 42, status: "off" };
  const http = vi.fn(async (_url: string, init: RequestInit) =>
    init.method === "POST" ? new Response(null, { status: 202 }) : Response.json({ server }));
  vi.stubGlobal("fetch", http);
  try {
    const start = () => grant.call("start", operation, AbortSignal.timeout(5000));
    expect(await start()).toBe("starting");
    expect(http.mock.calls[1]).toMatchObject(["https://service.example/v2/servers/42/actions", {
      redirect: "error", method: "POST", headers: { "Idempotency-Key": operation }, body: '{"action":"on"}',
    }]);
    server.status = "on";
    expect(await start()).toBe("running");
    server.status = "suspended";
    await expect(start()).rejects.toThrow("did not confirm");
    server = { id: 43, status: "off" };
    await expect(start()).rejects.toThrow("did not confirm");
    expect(http.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1);
  } finally { vi.unstubAllGlobals(); }
});
