import { describe, expect, it, vi } from "vitest";
import { cancelChannelMessage, queueChannelMessage, trackChannelDelivery } from "./channel-queue.ts";
import { CLOSED_ROOM_THREAD } from "./group-task-state.ts";
import { createRoomAccess } from "./host/room-access.ts";
import { closeMessageDb } from "./message-db.ts";
import { RegistrySaveError } from "./registry-save.ts";
import { createChannelRoutes, type ChannelRouteDeps } from "./routes/channels.ts";
import type { RouteContext } from "./routes/table.ts";
import { Store } from "./store.ts";

const selection = () => ({ instanceId: "fixture", model: "fixture" });

function fixture() {
  const store = new Store(selection);
  const bot = store.createBot({ name: "Cedar" });
  const room = store.createGroup("Planning", [bot.id]);
  const { threadId } = room;
  const line = store.appendMessage(threadId, { role: "user", kind: "text", text: "Initial plan" });
  const other = store.createGroupTask(room.id, "Other", false)!;
  return { store, bot, room, threadId, line, other };
}

describe("closing a room thread", () => {
  it("rejects writes at persistence time, preserves original bytes, and reopens only by explicit owner choice", () => {
    const { store, bot, room, threadId, line, other } = fixture();
    const before = structuredClone(store.messagesFor(threadId));
    const closed = store.patchGroupTask(room.id, threadId, { closed: true })!;
    expect(closed.closedAt).toBeTypeOf("number");
    const access = createRoomAccess({ store });
    const member = { threadId, botId: bot.id, groupId: room.id };
    expect(access.roomRootProblem(member)).toBe(CLOSED_ROOM_THREAD);
    expect(access.roomTalks(bot, room)).toEqual({ ok: false, problem: "closed" });
    expect(access.roomHandoffProblem(member)).toBe(CLOSED_ROOM_THREAD);
    expect(access.roomHandoffProblem({ ...member, threadId: other.threadId }, member)).toBe(CLOSED_ROOM_THREAD);
    const outsider = store.createBot({ name: "Oak" });
    const target = { ...member, botId: outsider.id };
    expect(access.roomHandoffTarget(target)).toEqual(target);
    expect(access.roomHandoffProblem(target)).toBe(CLOSED_ROOM_THREAD);
    expect(access.roomHandoffProblem({ ...member, threadId: other.threadId })).toBeUndefined();
    store.switchGroupTask(room.id, other.threadId);
    store.appendMessage(other.threadId, { role: "user", kind: "text", text: "Unrelated" });
    expect(access.roomTalks(bot, room)).toEqual({ ok: true });
    expect(access.roomRootProblem(member)).toBe(CLOSED_ROOM_THREAD);
    closeMessageDb();
    const restarted = new Store(selection);
    expect(restarted.groupTaskByThread(room.id, threadId)?.closedAt).toBe(closed.closedAt);
    const changes = vi.fn();
    restarted.onChange(changes);
    const post = { role: "bot", kind: "text", text: "Late post" } as const;
    const writes = [
      () => restarted.appendMessage(threadId, post),
      () => restarted.insertMessageAfter(threadId, line.id, post),
      () => restarted.branchMessage(threadId, line.id, "Edited"),
      () => restarted.patchMessage(threadId, line.id, { text: "Edited" }),
      () => restarted.setActiveLeaf(threadId, line.id),
      () => restarted.importTranscript(threadId, [], null, []),
    ];
    for (const write of writes) expect(write).toThrow(CLOSED_ROOM_THREAD);
    expect(changes).not.toHaveBeenCalled();
    expect(restarted.messagesFor(threadId)).toEqual(before);
    restarted.patchGroupTask(room.id, threadId, { closed: false });
    restarted.appendMessage(threadId, post);
    closeMessageDb();
    const reopened = new Store(selection);
    expect(reopened.groupTaskByThread(room.id, threadId)?.closedAt).toBeUndefined();
    expect(reopened.messagesFor(threadId)).toEqual([...before, expect.objectContaining(post)]);
  });

  it("does not change write access when saving a close or reopen fails", () => {
    const { store, room, threadId } = fixture();
    const save = vi.spyOn(store as unknown as { saveGroups(): void }, "saveGroups");
    const fail = () => { throw new Error("Disk full"); };
    const change = (closed: boolean) => store.patchGroupTask(room.id, threadId, { closed });
    save.mockImplementationOnce(fail);
    expect(() => change(true)).toThrow(RegistrySaveError);
    store.appendMessage(threadId, { role: "user", kind: "text", text: "Still open" });
    change(true);
    save.mockImplementationOnce(fail);
    expect(() => change(false)).toThrow(RegistrySaveError);
    expect(() => store.appendMessage(threadId, { role: "user", kind: "text", text: "Still closed" })).toThrow(CLOSED_ROOM_THREAD);
  });

  it("keeps queued, steering, held, scheduled, delegated and waiting work open", async () => {
    const { store, room, threadId, line } = fixture();
    const operations = new Set<{ cancelled: boolean; threadId: string }>();
    const routines = {
      listRoutines: vi.fn((): unknown[] => []), listRuns: vi.fn((): unknown[] => []),
    };
    const deps = {
      store, desktopManaged: true, cloudThreadRefusal: () => null, routines: () => routines,
      canCloseRoomThread: vi.fn(() => true), hasPendingRoomSchedule: vi.fn(() => false), roomWorkPending: vi.fn(() => false),
      groupTurnOperations: new Map([[room.id, operations]]), groupThreadIsWorking: () => false,
      phoneSecretSubmissions: { hasThread: () => false },
    };
    const route = createChannelRoutes(deps as unknown as ChannelRouteDeps);
    const close = async (status: number, auth: object = { kind: "loopback" }, closed = true) => {
      const json = vi.fn();
      await route({
        path: "/api/groups/" + room.id + "/tasks/" + threadId, method: "PATCH", json, readBody: async () => ({ closed }),
        auth,
      } as unknown as RouteContext);
      expect(json).toHaveBeenCalledWith(undefined, status, expect.anything());
      expect(store.groupTaskByThread(room.id, threadId)?.closedAt !== undefined).toBe(status === 200 && closed);
    };
    await close(403, { kind: "loopback", trust: "service", companionDevice: "phone" });
    await close(403, { kind: "session", scopes: ["admin"], session: { token: true } });
    deps.canCloseRoomThread.mockReturnValueOnce(false);
    await close(403);
    deps.hasPendingRoomSchedule.mockReturnValueOnce(true);
    await close(409);
    routines.listRuns.mockReturnValueOnce([{ sourceThreadId: threadId, status: "waiting" }]);
    await close(409);
    routines.listRoutines.mockReturnValueOnce([{ sourceThreadId: threadId, enabled: true }]);
    await close(409);
    deps.roomWorkPending.mockReturnValueOnce(true);
    await close(409);
    operations.add({ threadId, cancelled: true });
    await close(409);
    operations.clear();
    const pending = queueChannelMessage(room.id, threadId, "Pending");
    await close(409);
    cancelChannelMessage(room.id, pending.id);
    const finish = trackChannelDelivery({ threadId, groupId: room.id, items: [] });
    await close(409);
    finish();
    store.patchGroup(room.id, { heldMessages: { [room.memberIds[0]]: [{ threadId, messageId: line.id }] } });
    await close(409);
    store.patchGroup(room.id, { heldMessages: {} });
    const card = { title: "Allow?", options: ["Yes", "No"], subtitle: "", requestId: "test-approval", tool: "write" };
    const request = store.appendMessage(threadId, { role: "bot", kind: "options", card });
    await close(409);
    store.patchMessage(threadId, request.id, { card: { ...card, dismissed: true } });
    await close(200, { kind: "loopback", companionDevice: "phone" });
    await close(200, { kind: "loopback", companionDevice: "phone" }, false);
    await close(200);
  });
});
