import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { liveCardKind } from "../../shared/live-approval.ts";
import type { OwnerDevicePreview, SelectedSend } from "../../shared/owner-devices.ts";
import type { RoomSchedule, RoomScheduleList } from "../../shared/room-schedule.ts";
import { writeFileAtomic } from "../atomic.ts";
import type { VisibleSet } from "../bot-visibility.ts";
import { channelDeliveryPending } from "../channel-queue.ts";
import type { AppConfig } from "../config.ts";
import { requestNeedsInput } from "../guarded-requests.ts";
import type { ViewerIdentity } from "../host/visibility-host.ts";
import { messageTextRefusal } from "../message-text.ts";
import type { DeviceLinks } from "../owner/device-links.ts";
import { personKey } from "../person-key.ts";
import { ownerOrAdmin } from "../request-auth.ts";
import { isStopCommand, stopWordPlacement } from "../room-holds.ts";
import { MAX_DATE_MS } from "../routine-intervals.ts";
import type { SessionRegistry } from "../sessions.ts";
import { assertWithinBudget } from "../spend.ts";
import { roomResponders, type BotRecord, type GroupRecord, type Store } from "../store.ts";
import type { ChannelRouteDeps } from "./channels.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface RoomScheduleDeps {
  store: Pick<Store, "group" | "groupTaskByThread" | "bot" | "messagesFor" | "onChange">;
  cfg: Pick<AppConfig, "budgets">;
  dataDir: string;
  sessions: Pick<SessionRegistry, "isLive" | "list">;
  ownerDevices?: DeviceLinks;
  desktopManaged: boolean;
  supported(): boolean;
  lastRestore?: string;
  roomSetupPending(group: GroupRecord): boolean;
  roomFeedsBot(group: GroupRecord, bot: BotRecord): boolean;
  roomAudienceConflict(ids: readonly string[]): string | null;
  groupThreadIsWorking(groupId: string, threadId: string): boolean;
  unattendedDispatchState(id: string): "ready" | "busy" | "missing";
  startGroupTurn: ChannelRouteDeps["startGroupTurn"];
  visible(auth: ViewerIdentity): Pick<VisibleSet, "bot" | "group" | "thread">;
}

const key = z.string().regex(/^[\w-]{1,128}$/);
const uuid = z.string().uuid();
const ids = z.array(key).min(1).max(256);
const payload = {
  id: uuid,
  at: z.number().int().positive().max(MAX_DATE_MS),
  text: z.string().trim().min(1).max(20_000).refine(text => !messageTextRefusal(text)),
  memberIds: ids,
  responderIds: ids,
};
const confirmed = { ...payload, confirmed: z.literal(true) };
const ownerKey = z.string().regex(/^owner:[\da-f-]{36}$/);
const request = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }).strict(),
  z.object({ action: z.literal("list") }).strict(),
  z.object({ action: z.literal("schedule"), ...confirmed }).strict(),
  z.object({ action: z.literal("confirm"), ...confirmed, revision: uuid }).strict(),
  z.object({ action: z.literal("edit"), ...confirmed, revision: uuid }).strict(),
  z.object({ action: z.literal("cancel"), id: uuid, revision: uuid }).strict(),
]);
const record = z.object({
  ...payload, revision: uuid, groupId: key, threadId: key,
  status: z.enum(["pending", "review", "uncertain"]),
  session: key.nullable(), audience: z.string().regex(/^[a-f0-9]{64}$/),
  transferred: z.object({
    owner: ownerKey,
    author: z.object({ id: key, name: z.string().max(80) }).strict(),
  }).strict().optional(),
  uncertainOwner: ownerKey.optional(),
}).strict().refine(row => !row.uncertainOwner || row.status === "uncertain");
const LIMIT = 128;
const journal = z.object({
  version: z.literal(1), restore: z.string().optional(), schedules: z.array(record).max(LIMIT), transaction: uuid.optional(),
}).strict();
type Entry = z.infer<typeof record>;

function publicSchedule({ id, revision, at, text, memberIds, responderIds, status }: Entry): RoomSchedule {
  return { id, revision, at, text, memberIds, responderIds, status };
}

function sameIds(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function review(row: Entry): Entry {
  return { ...row, status: "review", revision: randomUUID() };
}

export function createRoomSchedules(deps: RoomScheduleDeps) {
  const { dataDir, store, sessions, lastRestore } = deps;
  const file = join(dataDir, "room-schedules.json");
  let rows: Entry[] = [];
  let unreadable = false;
  let lastTransaction: string | undefined;
  try {
    const disk = journal.parse(JSON.parse(readFileSync(file, "utf8")));
    if (new Set(disk.schedules.map(row => row.id)).size !== disk.schedules.length) throw new Error("duplicate schedule");
    rows = disk.schedules.map(row => row.status === "pending" && disk.restore !== lastRestore ? review(row) : row);
    if (disk.restore === lastRestore) lastTransaction = disk.transaction;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") unreadable = true;
  }

  function save(next: Entry[], transaction = lastTransaction) {
    if (unreadable) return false;
    try {
      writeFileAtomic(file, JSON.stringify({ version: 1, restore: lastRestore, schedules: next, transaction }), { mode: 0o600 });
      rows = next;
      lastTransaction = transaction;
      return true;
    } catch {
      return false;
    }
  }
  function update(row: Entry, replacement?: Entry) {
    return save(replacement ? rows.map(item => item === row ? replacement : item) : rows.filter(item => item !== row));
  }

  function owner(session: string | null): ViewerIdentity | null {
    if (session === null) return deps.desktopManaged ? { kind: "loopback", scopes: ["admin"] } : null;
    const current = sessions.isLive(session) && sessions.list().find(item => item.id === session);
    if (!current || !current.scopes.includes("admin") || current.token) return null;
    return { kind: "session", scopes: current.scopes, session: current };
  }
  function canSeeDestination(identity: ViewerIdentity, group: GroupRecord, threadId: string) {
    const visible = deps.visible(identity);
    return visible.group(group.id) && visible.thread(threadId) && group.memberIds.every(id => visible.bot(id));
  }
  function target(group: GroupRecord, threadId: string, post: Pick<RoomSchedule, "text" | "memberIds" | "responderIds">) {
    const task = store.groupTaskByThread(group.id, threadId);
    if (!task || task.closedAt !== undefined || group.dm || deps.roomSetupPending(group) ||
        !sameIds(group.memberIds, post.memberIds) || deps.roomAudienceConflict(group.memberIds) ||
        isStopCommand(post.text) || stopWordPlacement(post.text) === "adjacent") return null;
    const members = group.memberIds.map(id => store.bot(id)).filter((bot): bot is BotRecord => Boolean(bot && !bot.hidden));
    if (members.length !== group.memberIds.length || members.some(bot => !deps.roomFeedsBot(group, bot))) return null;
    const rule = group.defaultResponder.kind === "auto" ? { kind: "mentions" as const } : group.defaultResponder;
    const responders = roomResponders(post.text, members, rule);
    if (!responders.length || responders.some(bot => group.holds?.[bot.id]) ||
        !sameIds(responders.map(bot => bot.id), post.responderIds)) return null;
    const permissions = members.map(bot => [
      bot.id, bot.visibility, bot.approvalMode, bot.autoApprove, bot.alwaysAllow, bot.toolScope, bot.approvePeerComms,
      bot.peers, bot.connectorScopes, bot.connectorTools, bot.outbound, bot.mcpServers, bot.computer, bot.browser,
    ]);
    return createHash("sha256").update(JSON.stringify([group.audienceFloor, permissions])).digest("hex");
  }

  function canTransfer(row: Entry, group: GroupRecord) {
    return row.status === "pending" && row.at > Date.now() && target(group, row.threadId, row) === row.audience &&
      !store.messagesFor(row.threadId).some(message => message.sendId === "scheduled-" + row.id);
  }

  function previewTransfer(from: string, to: string): OwnerDevicePreview | null {
    const author = owner(from), recipient = owner(to);
    const linked = deps.ownerDevices?.sessionKey(from);
    if (unreadable || !deps.supported() || !author || !recipient || !linked ||
        from === to || deps.ownerDevices?.sessionKey(to) !== linked) return null;
    const requested = rows.filter(row => row.session === from);
    const schedules = requested.flatMap(row => {
      const { id, revision, groupId, threadId, text, at, status } = row;
      const group = store.group(groupId);
      const task = store.groupTaskByThread(groupId, threadId);
      if (!group || group.dm || !task ||
          (row.transferred && row.transferred.owner !== linked) ||
          !canSeeDestination(author, group, threadId) || !canSeeDestination(recipient, group, threadId)) return [];
      return [{
        id, revision, groupId, threadId, groupName: group.name, threadTitle: task.title ?? "",
        text, at, status, transferable: canTransfer(row, group),
      }];
    });
    const scheduleRevision = createHash("sha256").update(JSON.stringify([
      from, to, requested.map(row => [row.id, row.revision]), schedules.map(row => [row.id, row.transferable]),
    ])).digest("hex");
    return { scheduleRevision, schedules, hidden: requested.length - schedules.length };
  }

  function transfer(from: string, to: string, linked: string, selection: SelectedSend[], begin: () => string | undefined) {
    const author = owner(from);
    const recipient = owner(to);
    const selected = new Map(selection.map(item => [item.id, item.revision]));
    if (unreadable || !deps.supported() || author?.kind !== "session" || !recipient || from === to ||
        deps.ownerDevices?.sessionKey(from) !== linked || deps.ownerDevices.sessionKey(to) !== linked ||
        selected.size !== selection.length) return "conflict";
    const original = { id: personKey(author.session), name: author.session.label };
    const next = [...rows];
    for (const [id, revision] of selected) {
      const index = rows.findIndex(row => row.id === id);
      const row = rows[index];
      if (!row || row.revision !== revision || row.session !== from ||
          (row.transferred && row.transferred.owner !== linked)) return "conflict";
      const group = store.group(row.groupId);
      if (!group || !canSeeDestination(author, group, row.threadId) || !canSeeDestination(recipient, group, row.threadId) ||
          !canTransfer(row, group)) return "conflict";
      next[index] = {
        ...row, session: to, revision: randomUUID(),
        transferred: row.transferred ?? { owner: linked, author: original },
      };
    }
    const transaction = begin();
    if (!transaction) return "conflict";
    const retained = next.flatMap(row => {
      if (row.session !== from) return [row];
      if (row.status !== "uncertain") return [];
      return [{ ...row, uncertainOwner: linked }];
    });
    return save(retained, transaction) ? "ok" : "failed";
  }

  store.onChange(change => {
    if (!rows.length || unreadable) return;
    if (change.type === "thread.deleted") {
      const keep = rows.filter(row => row.threadId !== change.threadId);
      if (keep.length !== rows.length && !save(keep)) unreadable = true;
    } else if (change.type === "group") {
      const group = store.group(change.groupId);
      if (!group) return;
      const changed = rows.filter(row => row.status === "pending" && row.groupId === group.id && !sameIds(row.memberIds, group.memberIds));
      if (changed.length && !save(rows.map(row => changed.includes(row) ? review(row) : row))) unreadable = true;
    }
  });

  // POST even for listing drafts: desktop reads require the same authenticated renderer as confirmation.
  const route: RouteHandler = async ({ path, method, auth, req, res, json, readBody }) => {
    const match = /^\/api\/groups\/([\w-]+)\/tasks\/([\w-]+)\/schedules$/.exec(path);
    if (!match || method !== "POST") return PASS;
    if (!ownerOrAdmin(auth) || (auth.kind === "loopback" && auth.companionDevice)) {
      return json(res, 403, { error: "Owner access required" });
    }
    const body = request.safeParse(await readBody(req));
    const session = auth.kind === "session" ? auth.session.id : null;
    if (!deps.supported() || !owner(session)) return json(res, 403, { error: "Scheduling requires a live owner session" });
    const groupId = match[1]!, threadId = match[2]!;
    const group = store.group(groupId);
    if (!group || group.dm || !store.groupTaskByThread(groupId, threadId) ||
        !canSeeDestination(auth, group, threadId)) {
      return json(res, 404, { error: "No such room conversation" });
    }
    if (!body.success) return json(res, 400, { error: "Invalid room schedule" });
    const failed = () => json(res, 503, { error: "Cannot access room schedules" });
    if (unreadable) return failed();
    const input = body.data;
    const linked = deps.ownerDevices?.key(auth);
    const here = (row: Entry) => row.groupId === groupId && row.threadId === threadId &&
      (row.session === session || (!!linked && row.uncertainOwner === linked));
    const readable = (row: Entry) => {
      if (row.transferred && row.transferred.owner !== linked) return false;
      if (here(row)) return true;
      if (!linked || !row.session || row.groupId !== groupId || row.threadId !== threadId ||
          deps.ownerDevices?.sessionKey(row.session) !== linked) return false;
      const origin = owner(row.session);
      return !!origin && canSeeDestination(origin, group, threadId);
    };
    const list = () => json(res, 200, {
      canEdit: true,
      schedules: rows.filter(readable).map(row => here(row) ? publicSchedule(row) : { ...publicSchedule(row), readOnly: true }),
    } satisfies RoomScheduleList);
    if (input.action === "status") return json(res, 200, { review: rows.some(row => readable(row) && row.status !== "pending") });
    if (input.action === "list") return list();
    const previous = rows.find(row => row.id === input.id);
    const conflict = () => json(res, 409, { error: "Check the scheduled time, room members and responder before confirming" });
    if (input.action === "schedule") {
      if (previous || rows.length >= LIMIT) return conflict();
    } else {
      if (!previous || !here(previous) || !readable(previous) || previous.revision !== input.revision) return conflict();
      if (input.action === "cancel") return update(previous) ? list() : failed();
      if (previous.status === "uncertain") return conflict();
      if (input.action === "confirm" && (previous.status !== "review" ||
          previous.text !== input.text || !sameIds(previous.responderIds, input.responderIds))) return conflict();
    }
    const audience = target(group, threadId, input);
    if (!audience || input.at <= Date.now() || store.messagesFor(threadId).some(m => m.sendId === "scheduled-" + input.id)) return conflict();
    if (previous?.status === "pending" && previous.audience !== audience) {
      return update(previous, review(previous)) ? conflict() : failed();
    }
    const { id, text, memberIds, responderIds, at } = input;
    const entry: Entry = { id, text, memberIds, responderIds, at, session, audience, groupId, threadId, status: "pending", revision: randomUUID(),
      ...(previous?.transferred && { transferred: previous.transferred }) };
    return (previous ? update(previous, entry) : save([...rows, entry])) ? list() : failed();
  };

  function tick(now: number, catchUp: number) {
    if (unreadable || !rows.length || !deps.supported()) return;
    for (const row of rows) {
      if (!rows.includes(row)) continue;
      const identity = owner(row.session);
      const group = store.group(row.groupId);
      if (row.uncertainOwner && !identity && group && store.groupTaskByThread(row.groupId, row.threadId)) continue;
      if (!identity || !group || !store.groupTaskByThread(row.groupId, row.threadId)) {
        update(row);
        continue;
      }
      if (row.status !== "pending" || row.at > now) continue;
      if (row.transferred && (!row.session || deps.ownerDevices?.sessionKey(row.session) !== row.transferred.owner)) {
        update(row, review(row));
        continue;
      }
      const { groupId, threadId, text } = row;
      if (now - row.at > catchUp || !canSeeDestination(identity, group, threadId) || target(group, threadId, row) !== row.audience) {
        update(row, review(row));
        continue;
      }
      if (deps.groupThreadIsWorking(groupId, threadId) || channelDeliveryPending(threadId) ||
          row.responderIds.some(id => deps.unattendedDispatchState(id) !== "ready")) continue;
      const messages = store.messagesFor(threadId);
      const sendId = "scheduled-" + row.id;
      if (messages.some(m => m.sendId === sendId)) {
        update(row);
        continue;
      }
      if (messages.some(message => requestNeedsInput(message) || liveCardKind(message.card) !== null || message.goalRun?.status === "working")) continue;
      try { assertWithinBudget(deps.cfg, dataDir); } catch {
        update(row, review(row));
        continue;
      }
      // A death anywhere after this write must never repeat the room send, even when its receipt was lost.
      const claim: Entry = { ...row, status: "uncertain", revision: randomUUID() };
      if (!update(row, claim)) continue;
      try {
        deps.startGroupTurn(groupId, text, undefined, sendId, "chat", undefined, {
          threadId, sender: identity.kind === "session"
            ? row.transferred?.author ?? { id: personKey(identity.session), name: identity.session.email ?? identity.session.label } : undefined,
          trigger: { kind: "routine", routineId: sendId, runId: row.id },
        });
        update(claim);
      } catch {
        continue;
      }
    }
  }
  return {
    pauseForRollback() {
      if (unreadable || rows.some(row => row.status === "uncertain")) throw new Error("Check scheduled room sends before restoring this workspace");
      if (rows.some(row => row.status === "pending") && !save(rows.map(row => row.status === "pending" ? review(row) : row))) {
        throw new Error("Could not pause scheduled room sends");
      }
    },
    route, tick, pending: (threadId: string) => rows.some(row => row.threadId === threadId),
    previewTransfer, transfer, committed: (transaction: string) => unreadable ? undefined : lastTransaction === transaction,
  };
}
