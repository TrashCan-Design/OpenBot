import { describe, expect, it, vi } from "vitest";
import { browserRecipientDataDir, browserRecipientOwnerId } from "../browser-profile-scope.ts";
import { perBotLocalVmTarget } from "../container-computer.ts";
import { TurnResources, type TurnOwner } from "../turn-resources.ts";
import { ComputerControl } from "../computer-control.ts";
import type { BotRecord } from "../store.ts";
import type { Audience } from "../audience.ts";
import type { DualBrowserContext } from "./dual-browser.ts";
import type { AppConfig } from "../config.ts";
import { assertProfileDesktopMembers, assertProfileDesktopAudience, createProfileDesktopAdmission, createProfileDesktopLifecycle, nativeProfileForBot, profileControlMembers, profileDesktop, profileDesktopIsWatched, profileDesktopMutationBusy, profileResourceIsChanging, profileTeamThreadAuthorized, runProfileDesktopAction } from "./browser-profile-desktop.ts";

const config: AppConfig = { browserEngine: { engine: "dual" }, browserProfiles: [{ id: "shared", name: "Shared" }, { id: "other", name: "Other" }, { id: "personal", name: "Personal", browser: "chrome" }], vps: { sshAlias: "linux-host" } };

describe("shared browser desktop ownership", () => {
  it("authorizes only team tasks or actual team-group members", () => {
    expect(profileTeamThreadAuthorized("a", "team", true)).toBe(true);
    expect(profileTeamThreadAuthorized("a", "team", false, ["a", "b"])).toBe(true);
    expect(profileTeamThreadAuthorized("a", "team", false, ["b"])).toBe(false);
    for (const audience of ["private", "member", ""]) {
      expect(profileTeamThreadAuthorized("a", audience, true, ["a"])).toBe(false);
    }
  });
  it("keeps the same private physical target after a member leaves, without using either member's workspace", () => {
    const a = { id: "alice-bot", browserProfile: "shared" }, b = { id: "bob-bot", browserProfile: "shared" };
    const first = profileDesktop(config, "/tmp/openbot-data", a)!, next = profileDesktop(config, "/tmp/openbot-data", b)!;
    expect(first).toEqual(next);
    const scope = { botId: a.id, profile: first.profile };
    expect(first.target).toEqual(perBotLocalVmTarget(browserRecipientOwnerId(scope), browserRecipientDataDir("/tmp/openbot-data", scope)));
    expect(first.target.workspaceDir).not.toContain(a.id);
    expect(first.target.workspaceDir).not.toContain(b.id);
    expect(profileDesktop(config, "/tmp/openbot-data", { ...b, browserProfile: "other" })?.resource).not.toBe(first.resource);
    expect(() => assertProfileDesktopMembers(config, "/tmp/openbot-data", b, [b])).not.toThrow();
  });
  it("does not reinterpret guest, disabled, missing, legacy or own-Chrome profiles", () => {
    for (const bot of [{ id: "bot" }, { id: "bot", browserProfile: "guest" }, { id: "bot", browserProfile: "missing" }, { id: "bot", browserProfile: "personal" }, { id: "bot", browserProfile: "shared", browser: false }]) expect(nativeProfileForBot(config, bot)).toBeUndefined();
    expect(nativeProfileForBot({ ...config, browserEngine: { engine: "chrome" } }, { id: "bot", browserProfile: "shared" })).toBeUndefined();
  });
  it("binds VPS claims and leases to the alias and durable profile owner regardless of bot desktop mode", () => {
    const a = { id: "alice", browserProfile: "shared", cloudBackend: "vps" as const, vpsDesktopMode: "shared" as const };
    const b = { id: "bob", browserProfile: "shared", cloudBackend: "vps" as const, vpsDesktopMode: "per-bot" as const };
    const first = profileDesktop(config, "/tmp/data", a)!;
    expect(first.resource).toBe(`computer:vps:linux-host:${first.ownerId}`);
    expect(first.controlKey).toBe(first.resource);
    expect(profileDesktop(config, "/tmp/data", b)?.resource).toBe(first.resource);
    expect(() => assertProfileDesktopMembers(config, "/tmp/data", a, [a, b])).not.toThrow();
    expect(() => assertProfileDesktopMembers(config, "/tmp/data", a, [a, { ...b, vpsAlias: "another-host" }])).toThrow(/same Linux desktop/);
    expect(() => assertProfileDesktopMembers(config, "/tmp/data", a, [a, { ...b, cloudBackend: undefined }])).toThrow(/same Linux desktop/);
    expect(profileDesktop(config, "/tmp/data", { ...b, vpsAlias: "another-host" })?.controlKey).not.toBe(first.controlKey);
  });
});


function profileBot(id: string, profile = "shared"): BotRecord {
  return { id, threadId: `${id}-thread`, name: id, title: "", description: "", notifications: true, color: "teal", unread: false,
    modelSelection: { instanceId: "fixture", model: "fixture" }, createdAt: 1, resumeCursors: {}, browserProfile: profile };
}
function signal() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
function profileFixture() {
  const cfg = structuredClone(config), a = profileBot("a"), b = profileBot("b"), dataDir = "/fixture";
  const bots = new Map([[a.id, a], [b.id, b]]), resources = new TurnResources(), controls = new ComputerControl();
  const generations = new Map([[a.threadId, "generation-a"], [b.threadId, "generation-b"]]);
  const audiences = new Map<string, Audience>([[a.threadId, "team"], [b.threadId, "team"]]);
  const threads = new Map([[a.id, new Set([a.threadId])], [b.id, new Set([b.threadId])]]);
  const bindings = new Map<string, { generation: string; resource: string }>(), bindEntered = signal();
  const binding = { wait: undefined as Promise<void> | undefined };
  const physical = profileDesktop(cfg, dataDir, a)!, session = (bot: BotRecord) => `session-${bot.browserProfile}`;
  const context = (bot: BotRecord): DualBrowserContext => ({ botId: bot.id, threadId: bot.threadId, dataDir, session: session(bot), profile: nativeProfileForBot(cfg, bot)! });
  const owner = (bot: BotRecord): TurnOwner => ({ threadId: bot.threadId, generation: generations.get(bot.threadId)! });
  const admission = createProfileDesktopAdmission({ config: cfg, dataDir, bot: id => bots.get(id), bots: () => [...bots.values()],
    localTarget: id => perBotLocalVmTarget(id, dataDir), desktopOwner: bot => bot.id,
    controlHeld: bot => controls.snapshot(profileDesktop(cfg, dataDir, bot)?.controlKey ?? bot.id).held,
    browserHeld: key => controls.snapshot(`browser:${key}`).held, personHeld: key => controls.snapshot(key).held,
    threadAuthorized: (bot, thread) => threads.get(bot.id)?.has(thread) === true, session,
    busy: () => false, admission: { resources, generations, audienceOf: thread => audiences.get(thread) ?? "member:private",
      boundComputer: turn => { const bound = bindings.get(turn.threadId); return bound?.generation === turn.generation ? bound.resource : undefined; },
      bind: async (turn, resource) => { if (!resources.claim(resource, turn)) throw new Error("desktop occupied"); bindings.set(turn.threadId, { generation: turn.generation, resource }); bindEntered.resolve(); await binding.wait; },
    },
  });
  return { cfg, dataDir, a, b, bots, resources, controls, generations, audiences, threads, bindings, binding, bindEntered, physical, session, context, owner, admission };
}

describe("shared profile actor admission", () => {
  it.each(["deleted", "reassigned"])("revokes a %s actor across every entrypoint while the surviving member retains the physical desktop", async change => {
    const f = profileFixture(), a = f.context(f.a), b = f.context(f.b), ownerA = f.owner(f.a), ownerB = f.owner(f.b);
    try {
      expect(f.resources.claim(`browser:${a.session}`, ownerA)).toBe(true);
      await f.admission.guestAdmit(a, () => {});
      f.admission.guestCurrent(a); f.admission.guestEgressCurrent(a); f.admission.guestExportCurrent(a);
      f.controls.take(`browser:${a.session}`); f.admission.guestViewerCurrent(a); f.controls.release(`browser:${a.session}`);
      if (change === "deleted") f.bots.delete(f.a.id); else f.a.browserProfile = "other";
      for (const check of [f.admission.guestCurrent, f.admission.guestEgressCurrent, f.admission.guestExportCurrent, f.admission.guestViewerCurrent]) expect(() => check(a)).toThrow(/actor or conversation/);
      for (const admit of [f.admission.guestAdmit, f.admission.guestViewerAdmit]) await expect(async () => admit(a, () => {})).rejects.toThrow(/actor or conversation/);
      expect(profileDesktop(f.cfg, f.dataDir, f.b)).toEqual(f.physical);
      expect(() => f.admission.guestEgressCurrent(b)).toThrow(/no current turn/);
      f.resources.release(ownerA); f.generations.delete(a.threadId);
      expect(f.resources.claim(`browser:${b.session}`, ownerB)).toBe(true);
      await f.admission.guestAdmit(b, () => {});
      expect(f.resources.owns(f.physical.resource, ownerB)).toBe(true);
      f.admission.guestCurrent(b); f.admission.guestEgressCurrent(b); f.admission.guestExportCurrent(b);
      f.controls.take(`browser:${b.session}`); f.admission.guestViewerCurrent(b); f.controls.release(`browser:${b.session}`);
    } finally { f.admission.closeAll(); f.controls.release(`browser:${a.session}`); }
  });
  it.each(["private", "wrong-thread", "wrong-session", "wrong-root"])("rejects %s before acquiring the shared physical resource", async change => {
    const f = profileFixture(), context = f.context(f.a);
    try {
      if (change === "private") f.audiences.set(context.threadId, "member:private");
      if (change === "wrong-thread") { context.threadId = f.b.threadId; }
      if (change === "wrong-session") context.session = "foreign-session";
      if (change === "wrong-root") context.dataDir = "/other";
      await expect(async () => f.admission.guestAdmit(context, () => {})).rejects.toThrow(/actor or conversation/);
      for (const check of [f.admission.guestCurrent, f.admission.guestEgressCurrent, f.admission.guestExportCurrent, f.admission.guestViewerCurrent]) expect(() => check(context)).toThrow(/actor or conversation/);
      expect(f.resources.holder(f.physical.resource)).toBeUndefined();
    } finally { f.admission.closeAll(); }
  });
  it("rechecks generation ownership and membership after awaited desktop binding", async () => {
    const f = profileFixture(), context = f.context(f.a), owner = f.owner(f.a), gate = signal();
    try {
      f.resources.claim(`browser:${context.session}`, owner); f.binding.wait = gate.promise;
      const pending = f.admission.guestAdmit(context, () => {});
      await f.bindEntered.promise; f.threads.get(f.a.id)!.delete(context.threadId);
      const failure = expect(pending).rejects.toThrow(/actor or conversation/); gate.resolve(); await failure;
      f.threads.get(f.a.id)!.add(context.threadId); f.binding.wait = undefined;
      await f.admission.guestAdmit(context, () => {});
      f.generations.set(context.threadId, "replacement-generation");
      expect(() => f.admission.guestCurrent(context)).toThrow(/no longer current/);
    } finally { f.admission.closeAll(); }
  });
  it("fans out controls only to deduplicated current members and derives watches/lifecycle from the same physical profile", () => {
    const f = profileFixture(), other = profileBot("other", "other"), disabled = { ...profileBot("disabled"), browser: false };
    const bots = [f.a, f.b, f.a, other, disabled];
    expect(profileControlMembers(f.cfg, f.dataDir, f.physical.controlKey, bots)).toEqual(["a", "b"]);
    expect(profileDesktopIsWatched(f.cfg, f.dataDir, f.a, bots, bot => bot.id === "b")).toBe(true);
    expect(profileResourceIsChanging(f.cfg, f.dataDir, f.physical.resource, bots, f.session, bot => bot.id === "b")).toBe(true);
    expect(profileResourceIsChanging(f.cfg, f.dataDir, `browser:${f.session(f.a)}`, bots, f.session, bot => bot.id === "b")).toBe(true);
    f.b.browserProfile = "other";
    expect(profileControlMembers(f.cfg, f.dataDir, f.physical.controlKey, bots)).toEqual(["a"]);
    expect(profileDesktopIsWatched(f.cfg, f.dataDir, f.a, bots, bot => bot.id === "b")).toBe(false);
    expect(profileResourceIsChanging(f.cfg, f.dataDir, f.physical.resource, bots, f.session, bot => bot.id === "b")).toBe(false);
    expect(() => assertProfileDesktopAudience(f.cfg, f.a, "team")).not.toThrow();
    expect(() => assertProfileDesktopAudience(f.cfg, f.a, "member:private")).toThrow(/only to team/);
    expect(() => assertProfileDesktopAudience(f.cfg, other, "member:private")).toThrow(/only to team/);
    expect(() => assertProfileDesktopAudience(f.cfg, { ...other, browserProfile: "personal" }, "member:private")).not.toThrow();
  });
});

function lifecycleFixture() {
  const f = profileFixture(), barrier = { threadId: "lifecycle", generation: "barrier" }, entered = signal(), closeGate = signal(), provisionGate = signal(), provisionEntered = signal();
  const events: string[] = [], provisioned: DualBrowserContext[] = []; let closeResult = true, provisionError: Error | undefined, live = true;
  const idle = () => {
    events.push("idle");
    if (f.resources.holder(f.physical.resource) || f.resources.holder(`browser:${f.session(f.a)}`) || f.controls.snapshot(f.physical.controlKey).held) throw new Error("desktop busy");
  };
  const current = () => { if (!live) throw new Error("cancelled"); };
  const lifecycle = createProfileDesktopLifecycle({ config: f.cfg, dataDir: f.dataDir, bot: id => f.bots.get(id), bots: () => [...f.bots.values()],
    authorized: (bot, thread) => f.threads.get(bot.id)?.has(thread) === true && f.audiences.get(thread) === "team", session: f.session,
    async provision(context, check) { events.push("provision"); provisioned.push(context); provisionEntered.resolve(); expect(context.profile).toEqual(f.physical.profile); expect(context.dataDir).toBe(f.dataDir); check(); await provisionGate.promise; check(); if (provisionError) throw provisionError; },
    idle,
    async close(_session, check, actor) { events.push("close"); expect(actor.id).toBe(f.a.id); check(); entered.resolve(); await closeGate.promise; check(); return closeResult; },
    claim(physical) { events.push("claim"); if (!f.resources.claim(physical.resource, barrier)) throw new Error("barrier occupied"); return () => { events.push("release"); f.resources.release(barrier); }; },
    async stop() { events.push("stop"); },
  });
  return { ...f, lifecycle, barrier, entered, closeGate, provisionGate, provisionEntered, provisioned, events, current,
    refuseClose() { closeResult = false; }, failProvision() { provisionError = new Error("provision failed"); }, cancel() { live = false; } };
}

describe("shared desktop lifecycle transactions", () => {
  it.each(["new-turn", "human", "cancelled", "config", "authorization"])("aborts %s arriving during awaited close before claiming or provisioning", async change => {
    const f = lifecycleFixture(), pending = f.lifecycle.action(f.a, "start", f.current);
    await f.entered.promise;
    expect(f.events.slice(0, 3)).toEqual(["idle", "close", "idle"]); expect(f.events).not.toContain("claim");
    if (change === "new-turn") expect(f.resources.claim(f.physical.resource, { threadId: "new", generation: "new" })).toBe(true);
    if (change === "human") f.controls.take(f.physical.controlKey);
    if (change === "cancelled") f.cancel();
    if (change === "config") f.cfg.browserEngine = { engine: "chrome" };
    if (change === "authorization") f.threads.get(f.a.id)!.delete(f.a.threadId);
    const failure = expect(pending).rejects.toThrow(); f.closeGate.resolve(); await failure;
    expect(f.events).not.toContain("claim"); expect(f.events).not.toContain("provision");
    f.controls.release(f.physical.controlKey); f.admission.closeAll();
  });
  it("refuses an unverified close without acquiring the lifecycle barrier", async () => {
    const f = lifecycleFixture(); f.refuseClose(); const pending = f.lifecycle.action(f.a, "start", f.current);
    await f.entered.promise; const failure = expect(pending).rejects.toMatchObject({ status: 409 }); f.closeGate.resolve(); await failure;
    expect(f.events).not.toContain("claim"); expect(f.resources.holder(f.physical.resource)).toBeUndefined(); f.admission.closeAll();
  });
  it("holds the physical barrier during provisioning and releases it when provisioning fails", async () => {
    const f = lifecycleFixture(); f.failProvision(); const pending = f.lifecycle.action(f.a, "start", f.current);
    await f.entered.promise; f.closeGate.resolve();
    await f.provisionEntered.promise;
    expect(f.events).toContain("provision"); expect(f.resources.owns(f.physical.resource, f.barrier)).toBe(true);
    expect(f.resources.claim(f.physical.resource, { threadId: "new", generation: "new" })).toBe(false);
    const failure = expect(pending).rejects.toThrow("provision failed"); f.provisionGate.resolve(); await failure;
    expect(f.events.at(-1)).toBe("release"); expect(f.resources.holder(f.physical.resource)).toBeUndefined(); f.admission.closeAll();
  });
  it("prepares an explicit task with a captured physical target and rechecks membership during the awaited provision", async () => {
    const f = lifecycleFixture(), task = "a-selected-task"; f.threads.get(f.a.id)!.add(task); f.audiences.set(task, "team");
    const pending = f.lifecycle.prepare(f.a, task, f.current);
    await f.provisionEntered.promise; expect(f.provisioned[0]).toMatchObject({ botId: f.a.id, threadId: task, profile: f.physical.profile, dataDir: f.dataDir }); f.threads.get(f.a.id)!.delete(task);
    const failure = expect(pending).rejects.toThrow(/assignment changed/); f.provisionGate.resolve(); await failure;
    expect(f.events).not.toContain("close"); expect(f.events).not.toContain("claim"); f.admission.closeAll();
  });
  it("releases a claimed action barrier even when the action itself rejects", async () => {
    const resources = new TurnResources(), owner = { threadId: "lifecycle", generation: "barrier" }, events: string[] = [];
    await expect(runProfileDesktopAction({ current() { events.push("current"); }, idle() { events.push("idle"); }, async close(check) { check(); events.push("closed"); return true; },
      claim() { expect(resources.claim("desktop", owner)).toBe(true); events.push("claim"); return () => { resources.release(owner); events.push("release"); }; },
      async run(check) { check(); expect(resources.owns("desktop", owner)).toBe(true); throw new Error("stop failed"); },
    })).rejects.toThrow("stop failed");
    expect(events.indexOf("closed")).toBeLessThan(events.indexOf("claim")); expect(events.at(-1)).toBe("release"); expect(resources.holder("desktop")).toBeUndefined();
  });
});


describe("named native profile mutation guard", () => {
  it.each(["native-session", "reservation", "human-control", "member-task"])("blocks mutation while %s is live and clears only when it stops", source => {
    const f = profileFixture(), sessions = new Set<string>(), tasks = new Set<string>();
    const busy = () => profileDesktopMutationBusy(f.cfg, f.dataDir, "shared", [...f.bots.values()], {
      sessionLive: partition => sessions.has(partition), resourceBusy: resource => !f.resources.free(resource), controlHeld: key => f.controls.snapshot(key).held, memberBusy: bot => tasks.has(bot.id),
    });
    expect(busy()).toBe(false);
    if (source === "native-session") sessions.add(f.physical.profile.partitionId);
    if (source === "reservation") expect(f.resources.claim(f.physical.resource, f.owner(f.b))).toBe(true);
    if (source === "human-control") f.controls.acquireLease(f.physical.controlKey, "member-b", { armed: true });
    if (source === "member-task") tasks.add(f.b.id);
    expect(busy()).toBe(true);
    sessions.clear(); tasks.clear(); f.resources.release(f.owner(f.b)); f.controls.releaseLease(f.physical.controlKey, "member-b");
    expect(busy()).toBe(false); f.admission.closeAll();
  });
  it("retains the profile control barrier after its last actor leaves and leaves legacy profiles unaffected", () => {
    const f = profileFixture(), owner = f.owner(f.a);
    const deps = { sessionLive: () => false, resourceBusy: (resource: string) => !f.resources.free(resource), controlHeld: (key: string) => f.controls.snapshot(key).held, memberBusy: () => false };
    try {
      f.controls.acquireLease(f.physical.controlKey, "departed-member", { armed: true });
      expect(profileDesktopMutationBusy(f.cfg, f.dataDir, "shared", [], deps)).toBe(true);
      expect(profileDesktopMutationBusy(f.cfg, f.dataDir, "personal", [], deps)).toBe(false);
      f.controls.releaseLease(f.physical.controlKey, "departed-member");
      expect(f.resources.claim(f.physical.resource, owner)).toBe(true);
      expect(profileDesktopMutationBusy(f.cfg, f.dataDir, "shared", [], deps)).toBe(true);
      f.resources.release(owner);
      expect(profileDesktopMutationBusy(f.cfg, f.dataDir, "shared", [], deps)).toBe(false);
      expect(profileDesktopMutationBusy({ ...f.cfg, browserEngine: { engine: "chrome" } }, f.dataDir, "shared", [...f.bots.values()], { ...deps, sessionLive: () => true, memberBusy: () => true })).toBe(false);
    } finally { f.controls.release(f.physical.controlKey); f.resources.release(owner); f.admission.closeAll(); }
  });
});


it("blocks orphan VPS profile mutations through actual control-change observations until release or expiry", () => {
  vi.useFakeTimers();
  const f = profileFixture(), holds = new Set<string>(), owner = f.physical.ownerId, key = `computer:vps:linux-host:${owner}`;
  const controls = new ComputerControl((resource, snapshot) => { if (resource.startsWith("computer:vps:")) { if (snapshot.held) holds.add(resource); else holds.delete(resource); } });
  const busy = () => profileDesktopMutationBusy(f.cfg, f.dataDir, "shared", [], { sessionLive: () => false, resourceBusy: resource => !f.resources.free(resource),
    controlHeld: resource => controls.snapshot(resource).held, controlOwnerHeld: id => [...holds].some(resource => resource.endsWith(`:${id}`) && controls.snapshot(resource).held), memberBusy: () => false });
  try {
    controls.acquireLease(`${key}-different`, "unrelated", { armed: true }); expect(busy()).toBe(false);
    controls.acquireLease(key, "orphan-vps", { armed: true }); expect(busy()).toBe(true);
    vi.advanceTimersByTime(60_000); expect(holds.size).toBe(0); expect(busy()).toBe(false);
    controls.acquireLease(key, "next", { armed: true }); expect(busy()).toBe(true);
    controls.releaseLease(key, "next"); expect(busy()).toBe(false);
  } finally { controls.release(key); controls.release(`${key}-different`); f.admission.closeAll(); vi.useRealTimers(); }
});
