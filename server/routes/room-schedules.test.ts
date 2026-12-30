import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { createDeviceLinks } from "../owner/device-links.ts";
import { personKey } from "../person-key.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { SessionRecord } from "../sessions.ts";
import type { StoreChange } from "../store.ts";
import { createRoomSchedules, type RoomScheduleDeps } from "./room-schedules.ts";
import type { RouteContext } from "./table.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "room-schedule-"));
  dirs.push(dataDir);
  const file = join(dataDir, "room-schedules.json");
  const room = { id: "team", threadId: "thread", defaultResponder: { kind: "member", botId: "bot" }, memberIds: ["bot", "other"] };
  const members = [{ id: "bot", name: "Dev" }, { id: "other", name: "Writer" }, { id: "new", name: "New" }];
  const thread = { threadId: "thread", closedAt: undefined as number | undefined };
  const messages: { sendId: string }[] = [];
  let listen: (event: StoreChange) => void;
  const live = { session: true, busy: false, visible: true, frozen: false, hidden: "", shared: false, replacement: true };
  const dispatch = vi.fn();
  const store = {
    onChange: (fn: typeof listen) => { listen = fn; },
    group: (id: string) => id === room.id ? room : undefined,
    bot: (id: string) => members.find(bot => bot.id === id),
    groupTaskByThread: (groupId: string, threadId: string) => groupId === room.id && threadId === thread.threadId ? thread : undefined,
    messagesFor: () => messages,
  };
  const auth: RequestAuth = { kind: "loopback", scopes: ["admin"] };
  const session: SessionRecord = { id: randomUUID(), label: "desktop", scopes: ["admin"], createdAt: 1, lastSeenAt: 1, expiresAt: Date.now() + 600_000, tokenHash: "0".repeat(64) };
  const paired: RequestAuth = { kind: "session", via: "bearer", scopes: session.scopes, session };
  const replacement = { ...paired, session: { ...session, id: randomUUID(), label: "phone" } };
  const sessions = {
    list: () => [...(live.session ? [session] : []), ...(live.replacement ? [replacement.session] : [])],
    isLive: (id: string) => id === session.id ? live.session : id === replacement.session.id && live.replacement,
    revoke: (id: string) => {
      if (id !== session.id) throw new Error("Unexpected revocation");
      live.session = false;
      return true;
    },
  };
  const devices = () => createDeviceLinks({
    dataDir, sessions, environmentId: "main", owner: () => !live.shared, supported: () => !live.shared && !live.frozen,
  });
  let ownerDevices: ReturnType<typeof devices> | undefined;
  const start = (lastRestore?: string) => createRoomSchedules({
    dataDir, cfg: {}, store, lastRestore, desktopManaged: true, ownerDevices,
    supported: () => !live.frozen, visible: () => ({
      group: () => live.visible && live.hidden !== "group",
      thread: () => live.visible && live.hidden !== "thread",
      bot: (id: string) => live.visible && live.hidden !== id,
    }),
    sessions,
    groupThreadIsWorking: () => live.busy, roomSetupPending: () => false, roomFeedsBot: () => live.visible, roomAudienceConflict: () => null,
    unattendedDispatchState: () => "ready", startGroupTurn: dispatch,
  } as unknown as RoomScheduleDeps);
  let schedules = start();
  const send = async (body: object, as: RequestAuth = auth, threadId = "thread") => {
    const json = vi.fn();
    await schedules.route({
      path: `/api/groups/team/tasks/${threadId}/schedules`, method: "POST", auth: as, readBody: async () => body, json,
    } as unknown as RouteContext);
    return { status: json.mock.calls[0]?.[1], entries: json.mock.calls[0]?.[2]?.schedules };
  };
  const at = Date.now() + 120_000;
  const create = { action: "schedule", id: randomUUID(), text: "@Dev status", memberIds: [...room.memberIds], responderIds: ["bot"], confirmed: true, at };
  function link() {
    ownerDevices = devices();
    ownerDevices.initialize(session.id);
    const challenge = ownerDevices.request(replacement.session.id)!;
    ownerDevices.approve(challenge.code);
    schedules = start();
    return ownerDevices;
  }
  function restart(restore?: string) {
    if (ownerDevices) ownerDevices = devices();
    schedules = start(restore);
    return ownerDevices?.recover(schedules.committed);
  }
  return {
    file, room, members, thread, send, create, paired, auth, dispatch, live, messages, replacement,
    restart, link, get schedules() { return schedules; },
    get pending() { return schedules.pending("thread"); },
    tick: (now = at) => schedules.tick(now, 12 * 60 * 60_000),
    change: () => listen({ type: "group", groupId: room.id }),
    remove: () => listen({ type: "thread.deleted", threadId: "thread" }),
  };
}

it("binds an explicitly confirmed text to its original room thread and sends it once through normal chat", async () => {
  const f = fixture();
  for (const patch of [{ confirmed: false }, { text: "" }, { at: 0 }, { mode: "goal" }, { text: "stop @Dev" }, { memberIds: ["bot"] }, { responderIds: ["other"] }]) {
    expect((await f.send({ ...f.create, ...patch })).status).toBeGreaterThanOrEqual(400);
  }
  expect(f.pending).toBe(false);
  expect((await f.send(f.create)).status).toBe(200);
  expect((await f.send(f.create)).status).toBe(409);
  expect(f.pending).toBe(true);
  f.room.threadId = "different";
  f.restart();
  f.tick(f.create.at - 1);
  f.live.busy = true;
  f.tick();
  expect(f.dispatch).not.toHaveBeenCalled();
  f.live.busy = false;
  f.tick();
  f.restart();
  f.tick();
  expect(f.dispatch).toHaveBeenCalledOnce();
  expect(f.dispatch).toHaveBeenCalledWith("team", "@Dev status", undefined, "scheduled-" + f.create.id, "chat", undefined,
    expect.objectContaining({ threadId: "thread", trigger: expect.objectContaining({ kind: "routine" }) }));
  expect(f.pending).toBe(false);
});

it("pauses on any roster change, even when reversed, and checks the actual recipients again on reconfirmation", async () => {
  const f = fixture();
  await f.send(f.create);
  f.room.memberIds.push("new");
  f.change();
  f.room.memberIds.pop();
  f.change();
  f.restart();
  f.tick();
  const [item] = (await f.send({ action: "list" })).entries;
  expect(item.status).toBe("review");
  expect(f.dispatch).not.toHaveBeenCalled();
  f.room.memberIds.push("new");
  const confirm = { ...f.create, action: "confirm", revision: item.revision, at: f.create.at + 20_000 };
  expect((await f.send(confirm)).status).toBe(409);
  expect((await f.send({ ...confirm, memberIds: f.room.memberIds })).status).toBe(200);
  f.tick(confirm.at);
  expect(f.dispatch).toHaveBeenCalledOnce();
});

it("replaces a pending send in place, rotating its revision and dispatching only the edited message after restart", async () => {
  const f = fixture();
  const [before] = (await f.send(f.create, f.paired)).entries;
  const edit = {
    ...f.create, action: "edit", revision: before.revision, text: "@Writer review", responderIds: ["other"], at: before.at + 60_000,
  };
  expect((await f.send({ ...edit, action: "confirm" }, f.paired)).status).toBe(409);
  const changed = await f.send(edit, f.paired);
  expect(changed.status).toBe(200);
  expect(changed.entries).toEqual([{ ...before, revision: expect.any(String), text: edit.text, responderIds: ["other"], at: edit.at }]);
  expect(changed.entries[0].revision).not.toBe(before.revision);
  expect((await f.send(edit, f.paired)).status).toBe(409);
  expect((await f.send({ action: "cancel", id: before.id, revision: before.revision }, f.paired)).status).toBe(409);
  f.restart();
  expect((await f.send({ action: "list" }, f.paired)).entries).toEqual(changed.entries);
  f.tick();
  expect(f.dispatch).not.toHaveBeenCalled();
  f.tick(edit.at);
  f.restart();
  f.tick(edit.at);
  expect(f.dispatch).toHaveBeenCalledOnce();
  expect(f.dispatch).toHaveBeenCalledWith("team", edit.text, undefined, "scheduled-" + before.id, "chat", undefined,
    expect.objectContaining({ threadId: "thread", sender: { id: personKey(f.paired.session), name: f.paired.session.label } }));
  expect((await f.send({ ...edit, revision: changed.entries[0].revision }, f.paired)).status).toBe(409);
});

it("requires fresh review of a changed room and responder even for a previously approved post", async () => {
  const f = fixture();
  const [before] = (await f.send(f.create)).entries;
  f.room.memberIds.push("new");
  f.change();
  const [paused] = (await f.send({ action: "list" })).entries;
  const edit = { ...f.create, action: "edit", text: "@New check this", responderIds: ["new"], memberIds: f.room.memberIds, revision: paused.revision };
  expect((await f.send({ ...edit, revision: before.revision })).status).toBe(409);
  expect((await f.send({ ...edit, memberIds: before.memberIds })).status).toBe(409);
  expect((await f.send({ ...edit, responderIds: before.responderIds })).status).toBe(409);
  expect((await f.send({ ...edit, action: "confirm" })).status).toBe(409);
  expect((await f.send(edit)).entries).toMatchObject([{ id: before.id, status: "pending", text: edit.text, responderIds: ["new"] }]);
  f.tick();
  expect(f.dispatch).toHaveBeenCalledOnce();
  expect(f.dispatch.mock.calls[0]![1]).toBe(edit.text);
});

it("rejects an in-flight edit if delivery wins the race", async () => {
  const f = fixture();
  const [before] = (await f.send(f.create)).entries;
  const edit = f.send({ ...f.create, action: "edit", revision: before.revision, text: "@Dev changed", at: before.at + 60_000 });
  f.tick();
  expect((await edit).status).toBe(409);
  f.restart();
  f.tick(before.at + 60_000);
  expect(f.dispatch).toHaveBeenCalledOnce();
  expect(f.dispatch.mock.calls[0]![1]).toBe(before.text);
  expect(f.pending).toBe(false);
});

it("requires a new review if an edit would silently accept different bot permissions", async () => {
  const f = fixture();
  const [before] = (await f.send(f.create)).entries;
  const edit = { ...f.create, action: "edit", revision: before.revision, text: "@Dev changed" };
  Object.assign(f.members[0]!, { approvalMode: "full" });
  expect((await f.send(edit)).status).toBe(409);
  f.restart();
  f.tick();
  expect(f.dispatch).not.toHaveBeenCalled();
  const [held] = (await f.send({ action: "list" })).entries;
  expect(held).toEqual({ ...before, status: "review", revision: expect.any(String) });
  expect(held.revision).not.toBe(before.revision);
  expect((await f.send(edit)).status).toBe(409);
  expect((await f.send({ ...edit, revision: held.revision })).status).toBe(200);
  f.tick();
  expect(f.dispatch).toHaveBeenCalledOnce();
  expect(f.dispatch.mock.calls[0]![1]).toBe(edit.text);
});

it("retains the original schedule when an edit cannot be approved or saved", async () => {
  const f = fixture();
  const [before] = (await f.send(f.create, f.paired)).entries;
  const edit = { ...f.create, action: "edit", text: "@Dev revised", revision: before.revision };
  for (const patch of [{ confirmed: false }, { text: "" }, { revision: undefined }, { readOnly: false }]) {
    expect((await f.send({ ...edit, ...patch }, f.paired)).status).toBe(400);
  }
  for (const patch of [{ at: Date.now() - 1 }, { text: "stop @Dev" }, { memberIds: ["bot"] }, { responderIds: ["other"] }]) {
    expect((await f.send({ ...edit, ...patch }, f.paired)).status).toBe(409);
  }
  f.live.session = false;
  expect((await f.send(edit, f.paired)).status).toBe(403);
  f.live.session = true;
  f.thread.closedAt = Date.now();
  expect((await f.send(edit, f.paired)).status).toBe(409);
  f.thread.closedAt = undefined;
  f.live.hidden = "other";
  expect((await f.send(edit, f.paired)).status).toBe(404);
  f.live.hidden = "";
  f.messages.push({ sendId: "scheduled-" + before.id });
  expect((await f.send(edit, f.paired)).status).toBe(409);
  f.messages.pop();
  rmSync(f.file);
  mkdirSync(f.file);
  expect((await f.send(edit, f.paired)).status).toBe(503);
  expect((await f.send({ action: "list" }, f.paired)).entries).toEqual([before]);
});

it("limits editing to the current authority and invalidates transfer previews when a send changes", async () => {
  const f = fixture(), devices = f.link();
  const from = f.paired.session, to = f.replacement.session.id, key = devices.key(f.paired)!;
  const [before] = (await f.send(f.create, f.paired)).entries;
  const preview = f.schedules.previewTransfer(from.id, to)!;
  const edit = { ...f.create, action: "edit", text: "@Dev revised", revision: before.revision };
  expect((await f.send({ action: "list" }, f.replacement)).entries).toEqual([{ ...before, readOnly: true }]);
  expect((await f.send(edit, f.replacement)).status).toBe(409);
  const [updated] = (await f.send(edit, f.paired)).entries;
  expect(f.schedules.previewTransfer(from.id, to)!.scheduleRevision).not.toBe(preview.scheduleRevision);
  const begin = () => devices.beginRetirement(from.id);
  expect(f.schedules.transfer(from.id, to, key, [before], begin)).toBe("conflict");
  expect(f.schedules.transfer(from.id, to, key, [updated], begin)).toBe("ok");
  f.restart();
  const [transferred] = (await f.send({ action: "list" }, f.replacement)).entries;
  const next = { ...edit, text: "@Dev final", revision: transferred.revision };
  expect((await f.send({ ...next, revision: updated.revision }, f.replacement)).status).toBe(409);
  f.live.shared = true;
  expect((await f.send(next, f.replacement)).status).toBe(409);
  f.live.shared = false;
  expect((await f.send(next, f.replacement)).status).toBe(200);
  f.restart();
  f.tick();
  expect(f.dispatch).toHaveBeenCalledOnce();
  expect(f.dispatch.mock.calls[0]![1]).toBe(next.text);
  expect(f.dispatch.mock.calls[0]![6].sender).toEqual({ id: personKey(from), name: from.label });
});

it("rechecks recipient permissions and waits for an owner decision if a grant changed", async () => {
  const f = fixture();
  await f.send(f.create);
  Object.assign(f.members[0]!, { approvalMode: "full" });
  f.tick();
  expect(f.dispatch).not.toHaveBeenCalled();
  expect((await f.send({ action: "list" })).entries[0].status).toBe("review");
});

it.each(["group", "thread", "bot", "other"])("rechecks the sender's visibility of %s before dispatch", async hidden => {
  const f = fixture();
  expect((await f.send(f.create, f.paired)).status).toBe(200);
  f.live.hidden = hidden;
  f.tick();
  expect(f.dispatch).not.toHaveBeenCalled();
  f.live.hidden = "";
  f.restart();
  f.tick();
  expect(f.dispatch).not.toHaveBeenCalled();
});

it("never redirects a message if a name starts addressing a different bot", async () => {
  const f = fixture();
  await f.send(f.create);
  f.members[0]!.name = "Changed";
  f.members[1]!.name = "Dev";
  f.tick();
  expect(f.dispatch).not.toHaveBeenCalled();
  const [item] = (await f.send({ action: "list" })).entries;
  expect(item.status).toBe("review");
  const confirm = { ...f.create, action: "confirm", revision: item.revision, responderIds: ["other"] };
  expect((await f.send(confirm)).status).toBe(409);
  expect((await f.send({ action: "cancel", id: item.id, revision: item.revision })).entries).toEqual([]);
  expect(f.pending).toBe(false);
});

it("records uncertainty before dispatch, never retries an uncertain send and refuses a stale cancellation", async () => {
  const f = fixture();
  const [item] = (await f.send(f.create)).entries;
  let claimed: string | undefined;
  f.dispatch.mockImplementation(() => {
    claimed = JSON.parse(readFileSync(f.file, "utf8")).schedules[0].status;
    throw new Error("lost receipt");
  });
  f.tick();
  expect(claimed).toBe("uncertain");
  f.restart();
  f.tick();
  f.restart();
  f.tick();
  expect(f.dispatch).toHaveBeenCalledOnce();
  expect((await f.send({ action: "cancel", id: item.id, revision: item.revision })).status).toBe(409);
  const [uncertain] = (await f.send({ action: "list" })).entries;
  expect(uncertain.status).toBe("uncertain");
  expect((await f.send({ ...f.create, action: "confirm", revision: uncertain.revision })).status).toBe(409);
  expect((await f.send({ ...f.create, action: "edit", text: "@Dev retry", revision: uncertain.revision })).status).toBe(409);
  f.tick();
  expect(f.dispatch).toHaveBeenCalledOnce();
});

it("blocks a closed or hidden destination and never lets unauthenticated scripts or another owner access the schedule", async () => {
  const f = fixture();
  expect((await f.send(f.create, { ...f.auth, trust: "service" } as RequestAuth)).status).toBe(403);
  expect((await f.send(f.create, { ...f.auth, companionDevice: "d" } as RequestAuth)).status).toBe(403);
  f.thread.closedAt = Date.now();
  expect((await f.send(f.create)).status).toBe(409);
  f.thread.closedAt = undefined;
  f.live.visible = false;
  expect((await f.send(f.create)).status).toBe(404);
  f.live.visible = true;
  expect((await f.send(f.create, f.paired)).status).toBe(200);
  expect((await f.send({ action: "list" })).entries).toEqual([]);
  f.live.session = false;
  f.tick();
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(f.pending).toBe(false);
});

it.each(["closed", "gone", "revoked", "restore", "too late", "already sent", "storage unavailable", "malformed state"] as const)(
  "never dispatches when the target or evidence is unsafe (%s)", async scenario => {
    const f = fixture();
    await f.send(f.create);
    switch (scenario) {
      case "closed": f.thread.closedAt = Date.now(); break;
      case "gone": f.remove(); break;
      case "revoked": f.live.visible = false; break;
      case "restore": f.restart("imported"); break;
      case "too late": f.tick(f.create.at + 24 * 60 * 60_000); break;
      case "already sent": f.messages.push({ sendId: "scheduled-" + f.create.id }); break;
      case "storage unavailable": rmSync(f.file); mkdirSync(f.file); break;
      case "malformed state": writeFileSync(f.file, "{}"); f.restart(); break;
    }
    f.tick();
    expect(f.dispatch).not.toHaveBeenCalled();
  },
);

it.each(["before", "after"] as const)("recovers a stop %s transfer commit and preserves the original sender", async point => {
  const f = fixture(), devices = f.link();
  const from = f.paired.session, to = f.replacement.session.id;
  const [item] = (await f.send(f.create, f.paired)).entries;
  if (point === "before") devices.beginRetirement(from.id);
  else expect(f.schedules.transfer(from.id, to, devices.key(f.paired)!, [item], () => devices.beginRetirement(from.id))).toBe("ok");
  expect(f.restart()).toBe(true);
  expect(f.live.session).toBe(point === "before");
  f.tick();
  f.restart();
  f.tick();
  expect(f.dispatch).toHaveBeenCalledOnce();
  expect(f.dispatch.mock.calls[0]![6].sender).toEqual({ id: personKey(from), name: from.label });
});

it.each(["closed", "changed", "hidden", "already sent", "revoked", "shared", "stale"] as const)(
  "declines a selected send after its authority or target changes (%s)", async condition => {
    const f = fixture(), devices = f.link();
    const from = f.paired.session.id, to = f.replacement.session.id, key = devices.key(f.paired)!;
    const [item] = (await f.send(f.create, f.paired)).entries;
    expect(f.schedules.previewTransfer(from, to)?.schedules[0]?.transferable).toBe(true);
    switch (condition) {
      case "closed": f.thread.closedAt = Date.now(); break;
      case "changed": Object.assign(f.members[0]!, { approvalMode: "full" }); break;
      case "hidden": f.live.hidden = "other"; break;
      case "already sent": f.messages.push({ sendId: "scheduled-" + item.id }); break;
      case "revoked": f.live.replacement = false; break;
      case "shared": f.live.shared = true; break;
      case "stale": item.revision = randomUUID(); break;
    }
    expect(f.schedules.transfer(from, to, key, [item], () => devices.beginRetirement(from))).toBe("conflict");
    expect(f.live.session).toBe(true);
    if (condition === "hidden") expect(f.schedules.previewTransfer(from, to)).toMatchObject({ schedules: [], hidden: 1 });
    if (condition === "shared") {
      expect(devices.key(f.paired)).toBeUndefined();
      expect((await f.send({ action: "list" }, f.replacement)).entries).toEqual([]);
    }
  },
);

it("keeps an unresolved receipt visible and never authorizes it again on a replacement device", async () => {
  const f = fixture(), devices = f.link();
  const from = f.paired.session.id, to = f.replacement.session.id, key = devices.key(f.paired)!;
  await f.send(f.create, f.paired);
  f.dispatch.mockImplementation(() => { throw new Error("receipt lost"); });
  f.tick();
  const [uncertain] = f.schedules.previewTransfer(from, to)!.schedules;
  expect(uncertain).toMatchObject({ status: "uncertain", transferable: false });
  const begin = () => devices.beginRetirement(from);
  expect(f.schedules.transfer(from, to, key, [uncertain], begin)).toBe("conflict");
  expect(f.schedules.transfer(from, to, key, [], begin)).toBe("ok");
  f.restart();
  f.tick();
  expect(f.dispatch).toHaveBeenCalledOnce();
  const { id, revision } = uncertain;
  expect((await f.send({ action: "list" }, f.replacement)).entries).toMatchObject([{ id, status: "uncertain" }]);
  expect((await f.send({ ...f.create, action: "edit", revision }, f.replacement)).status).toBe(409);
  expect((await f.send({ action: "cancel", id, revision }, f.replacement)).entries).toEqual([]);
  expect((await f.send({ ...f.create, action: "edit", revision }, f.replacement)).status).toBe(409);
});

it("pauses a transferred message if linked access ends before its scheduled time", async () => {
  const f = fixture(), devices = f.link();
  const from = f.paired.session.id, to = f.replacement.session.id;
  const [item] = (await f.send(f.create, f.paired)).entries;
  expect(f.schedules.transfer(from, to, devices.key(f.paired)!, [item], () => devices.beginRetirement(from))).toBe("ok");
  f.restart();
  f.live.shared = true;
  f.tick();
  expect((await f.send({ action: "list" }, f.replacement)).entries).toEqual([]);
  f.live.shared = false;
  f.tick();
  expect(f.dispatch).not.toHaveBeenCalled();
  expect((await f.send({ action: "list" }, f.replacement)).entries).toMatchObject([{ status: "review" }]);
});
