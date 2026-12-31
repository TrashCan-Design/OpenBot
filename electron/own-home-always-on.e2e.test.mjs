import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { launchOwnHomeFixture } from "../scripts/testing/own-home-fixture.ts";

const laptop = vi.hoisted(() => ({ ready: true }));
vi.mock("./own-home-main.mjs", async (original) => {
  const real = await original();
  return { ...real, installOwnHome: deps => real.installOwnHome({ ...deps, laptopReady: async () => laptop.ready }) };
});

it.skipIf(process.platform !== "linux")("a paired always-on server receives work without laptop credentials or active schedules", async () => {
  const fx = await launchOwnHomeFixture();
  try {
    const commands = join(fx.root, "server-1", "Applications", "Tailscale.app", "Contents", "MacOS");
    mkdirSync(commands, { recursive: true });
    const status = { BackendState: "Running", Self: { ID: "main", Online: true }, Peer: { pc: { ID: "laptop", Online: true } } };
    writeFileSync(join(commands, "Tailscale"), `#!/bin/sh\necho '${JSON.stringify(status)}'\n`, { mode: 0o700 });
    const main = await fx.addServer("Main", { OPENBOT_ALWAYS_ON: "1", OPENBOT_PRIMARY_DEVICE_ID: "laptop" });
    const { local } = fx;
    const bot = (await local("POST", "/api/bots", { name: "Desk" })).body.bot;
    const notes = "/api/bots/" + bot.id + "/tasks/" + bot.threadId + "/private-notes";
    const desktopNote = { text: "retained desktop note", revision: null };
    expect((await local("PUT", notes, desktopNote)).status).toBe(200);
    const group = (await local("POST", "/api/groups", { name: "Project", memberIds: [bot.id] })).body.group;
    const room = "/api/groups/" + group.id;
    const thread = room + "/tasks/" + group.threadId;
    const plan = (await local("PUT", room + "/plan", { revision: null, text: "Preserve this room plan" })).body;
    expect(plan.revision).toEqual(expect.any(String));
    expect((await local("PATCH", thread, { closed: true })).status).toBe(200);
    const snapshot = { v: 1, room: group.id, members: [bot.id] };
    const read = "/api/cloud-send/room-state";
    expect((await local("POST", read, { ...snapshot, origin: main.base })).status).toBe(403);
    const login = { site: "example.test", username: "desk-user", password: "fixture-local-password", bots: [bot.id] };
    expect((await local("POST", "/api/logins", login)).status).toBe(201);
    expect((await local("PATCH", "/api/config", { openrouter: { key: "sk-or-v1-local-example" } })).status).toBe(200);
    const created = await local("POST", "/api/routines", { name: "Report", prompt: "Report.", botId: bot.id,
      schedule: { type: "interval", everyMinutes: 1440, anchorAt: Date.now() + 3_600_000 }, durationMinutes: 15 });
    const routine = created.body.routine ?? created.body;
    expect(routine.enabled).toBe(true);
    const workspace = join("workspaces", bot.id);
    mkdirSync(join(fx.desktopDataDir, workspace, ".ssh"), { recursive: true });
    writeFileSync(join(fx.desktopDataDir, workspace, ".ssh", "id_rsa"), "fixture-private");
    writeFileSync(join(fx.desktopDataDir, workspace, "report.txt"), "fixture-report");

    expect((await main.as("GET", "/api/config")).body.serverExecution).toBe(true);
    fx.beforeJournalWrite = (value) => {
      if (value?.phase === "final") laptop.ready = false;
    };
    await fx.main.start(main.place.id);
    await fx.main.kick();
    expect(fx.main.journal()).toMatchObject({ phase: "final", retryAt: expect.any(Number) });
    expect(fx.main.away()).toBe(false);
    expect((await local("GET", "/api/move/freeze")).body.frozen).toBe(true);
    expect((await main.as("GET", "/api/routines")).body.routines).toContainEqual(expect.objectContaining({ id: routine.id, enabled: false }));
    await fx.relaunch();
    await fx.main.kick();
    expect(fx.main.journal()).toMatchObject({ phase: "final" });
    expect((await local("GET", "/api/move/freeze")).body.frozen).toBe(true);
    fx.beforeJournalWrite = (value) => {
      if (value?.phase === "switch") laptop.ready = false;
    };
    laptop.ready = true;
    await fx.main.retry();
    expect(fx.main.journal()).toMatchObject({ phase: "switch", holdFrozen: true, retryAt: expect.any(Number) });
    expect(fx.main.home()).toBe(null);
    expect(fx.main.away()).toBe(false);
    expect(fx.spies.opened).toEqual([]);
    expect(fx.spies.lent).toEqual([]);
    expect((await local("GET", "/api/move/freeze")).body).toMatchObject({ frozen: true, cloud: main.base });
    await fx.relaunch();
    await fx.main.kick();
    expect(fx.main.home()).toBe(null);
    fx.beforeJournalWrite = null;
    laptop.ready = true;
    await fx.main.retry();
    expect(fx.main.view()).toMatchObject({ phase: "done", freshAuth: true, counts: { bots: 1, logins: 0, routines: 1 }, omitted: { logins: 1 } });
    expect(fx.spies.opened).toEqual([main.base]);
    expect((await main.as("POST", room + "/plan", {})).body).toEqual(plan);
    expect((await main.as("POST", read, snapshot)).body.closed).toEqual([group.threadId]);
    expect((await main.as("POST", read, { ...snapshot, members: ["different"] })).status).toBe(409);
    expect((await main.as("POST", read, { ...snapshot, plan })).status).toBe(200);
    expect((await main.as("POST", read, { ...snapshot, plan: { ...plan, text: "conflict" } })).status).toBe(409);
    expect((await main.as("POST", room + "/plan", {})).body).toEqual(plan);
    expect(readFileSync(join(fx.root, "own-home-send.json"), "utf8")).not.toContain(plan.text);
    expect((await main.as("POST", notes, {})).body.text).toBe("");
    await expect(fx.main.copyNotes(async () => true)).rejects.toThrow("Link this computer");
    const devices = "/api/owner-devices";
    const { environmentId } = (await main.as("POST", devices, { action: "status" })).body;
    expect((await main.as("POST", devices, { action: "initialize", revision: null, environmentId, confirmed: true })).body.linked).toBe(true);
    expect(await fx.main.copyNotes(async () => false)).toBeNull();
    expect((await main.as("POST", notes, {})).body.text).toBe("");
    const approve = async review => {
      expect(review).toEqual({ count: 1, origin: main.base });
      return true;
    };
    expect(await fx.main.copyNotes(approve)).toEqual({ verified: 1, skipped: 0 });
    const movedNote = (await main.as("POST", notes, {})).body;
    expect(movedNote.text).toBe(desktopNote.text);
    expect(await fx.main.copyNotes(approve)).toEqual({ verified: 1, skipped: 0 });
    expect((await main.as("PUT", notes, { revision: movedNote.revision, text: "changed on Main" })).status).toBe(200);
    expect(await fx.main.copyNotes(approve)).toEqual({ verified: 0, skipped: 1 });
    expect((await main.as("POST", notes, {})).body.text).toBe("changed on Main");
    expect(readFileSync(join(fx.root, "own-home-send.json"), "utf8")).not.toContain(desktopNote.text);
    expect(fx.main.view().omitted.connections).toBeGreaterThanOrEqual(1);
    expect(fx.main.view().omitted.paused).toBeGreaterThanOrEqual(1);
    expect(fx.main.view().omitted.credentialFiles).toBeGreaterThanOrEqual(1);
    expect((await main.as("GET", "/api/logins")).body.logins).toEqual([]);
    expect((await local("GET", "/api/logins")).body.logins).toEqual([expect.objectContaining({ username: login.username })]);
    expect((await local("GET", "/api/move/freeze")).body.frozen).toBe(true);
    expect((await main.as("GET", "/api/routines")).body.routines).toContainEqual(expect.objectContaining({ id: routine.id, enabled: false }));
    expect(readFileSync(join(main.dataDir, workspace, "report.txt"), "utf8")).toBe("fixture-report");
    expect(existsSync(join(main.dataDir, workspace, ".ssh", "id_rsa"))).toBe(false);
    expect(readFileSync(join(main.dataDir, "config.json"), "utf8")).not.toContain("sk-or-v1-local-example");
    expect(readFileSync(join(fx.root, "own-home-send.json"), "utf8")).not.toContain(login.username);
    await fx.relaunch();
    expect(fx.main.view()).toMatchObject({ phase: "done", freshAuth: true, omitted: { logins: 1 } });
    await expect(fx.main.restoreDesktop(async () => true)).rejects.toThrow();
    const saved = (await main.as("GET", "/api/execution")).body;
    expect((await main.as("PUT", "/api/execution", { revision: saved.revision,
      policy: { ...saved.policy, paused: true, agyEnabled: false } })).status).toBe(200);
    expect(await fx.main.restoreDesktop(async () => false)).toBe(false);
    expect((await local("GET", "/api/move/freeze")).body.frozen).toBe(true);
    writeFileSync(join(main.dataDir, workspace, "report.txt"), "newer work on Main");
    writeFileSync(join(main.dataDir, workspace, "new.csv"), "new work");
    const row = { id: "after-cutover", at: Date.now(), role: "user", kind: "text", text: "Returned from Main", parentId: null };
    const sent = await main.as("POST", "/api/cloud-send/chats", {
      v: 1, dataDir: main.dataDir, conversations: [{ bot: bot.id, threadId: bot.threadId, task: null, rows: [row], leaf: row.id, sent: true }],
    });
    expect(sent.body.accepted, JSON.stringify(sent)).toContain(bot.threadId);
    expect(await fx.main.restoreDesktop(async () => fx.root)).toBe(true);
    const copy = fx.main.journal().returnCopy;
    expect(copy.added).toBe(1);
    expect(copy.restored).toBe(1);
    expect(readFileSync(join(fx.desktopDataDir, workspace, "new.csv"), "utf8")).toBe("new work");
    const returned = await local("GET", "/api/cloud-send/chats/rows?thread=" + bot.threadId);
    expect(returned.body.rows.filter(item => item.id === row.id)).toHaveLength(1);
    const index = JSON.parse(readFileSync(join(copy.directory, "index.json"), "utf8"));
    const report = index.files.find(item => item.path.endsWith("/report.txt"));
    expect(report.conflict).toBe(true);
    expect(readFileSync(join(copy.directory, report.name), "utf8")).toBe("newer work on Main");
    expect(readFileSync(join(fx.desktopDataDir, workspace, "report.txt"), "utf8")).toBe("fixture-report");
    expect((await local("GET", "/api/move/freeze")).body.frozen).toBe(false);
    expect((await local("GET", "/api/routines")).body.routines).toContainEqual(expect.objectContaining({ id: routine.id, enabled: false }));
    expect((await main.as("POST", "/api/bots", { name: "Blocked" })).status).toBe(409);
    await fx.relaunch();
    expect(fx.main.home()).toBe(null);
    expect((await local("GET", "/api/move/freeze")).body.frozen).toBe(false);
  } finally {
    await fx.close();
  }
}, 180_000);
