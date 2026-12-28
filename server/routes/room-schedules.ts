import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { liveCardKind } from "../../shared/live-approval.ts";
import type { RoomSchedule } from "../../shared/room-schedule.ts";
import { writeFileAtomic } from "../atomic.ts";
import type { VisibleSet } from "../bot-visibility.ts";
import { channelDeliveryPending } from "../channel-queue.ts";
import type { AppConfig } from "../config.ts";
import { requestNeedsInput } from "../guarded-requests.ts";
import type { ViewerIdentity } from "../host/visibility-host.ts";
import { messageTextRefusal } from "../message-text.ts";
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
const request = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }).strict(),
  z.object({ action: z.literal("list") }).strict(),
  z.object({ action: z.literal("schedule"), ...confirmed }).strict(),
  z.object({ action: z.literal("confirm"), ...confirmed, revision: uuid }).strict(),
  z.object({ action: z.literal("cancel"), id: uuid, revision: uuid }).strict(),
]);
const record = z.object({
  ...payload, revision: uuid, groupId: key, threadId: key,
  status: z.enum(["pending", "review", "uncertain"]),
  session: key.nullable(), audience: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const LIMIT = 128;
const journal = z.object({ version: z.literal(1), restore: z.string().optional(), schedules: z.array(record).max(LIMIT) }).strict();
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
  try {
    const disk = journal.parse(JSON.parse(readFileSync(file, "utf8")));
    if (new Set(disk.schedules.map(row => row.id)).size !== disk.schedules.length) throw new Error("duplicate schedule");
    rows = disk.schedules.map(row => row.status === "pending" && disk.restore !== lastRestore ? review(row) : row);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") unreadable = true;
  }

  function save(next: Entry[]) {
    if (unreadable) return false;
    try {
      writeFileAtomic(file, JSON.stringify({ version: 1, restore: lastRestore, schedules: next }), { mode: 0o600 });
      rows = next;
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
    const here = (row: Entry) => row.groupId === groupId && row.threadId === threadId && row.session === session;
    const list = () => json(res, 200, { schedules: rows.filter(here).map(publicSchedule) });
    if (input.action === "status") return json(res, 200, { review: rows.some(row => here(row) && row.status !== "pending") });
    if (input.action === "list") return list();
    const previous = rows.find(row => row.id === input.id);
    const conflict = () => json(res, 409, { error: "Check the scheduled time, room members and responder before confirming" });
    if (input.action === "schedule") {
      if (previous || rows.length >= LIMIT) return conflict();
    } else {
      if (!previous || !here(previous) || previous.revision !== input.revision) return conflict();
      if (input.action === "cancel") return update(previous) ? list() : failed();
      if (previous.status !== "review" || previous.text !== input.text || !sameIds(previous.responderIds, input.responderIds)) return conflict();
    }
    const audience = target(group, threadId, input);
    if (!audience || input.at <= Date.now() || store.messagesFor(threadId).some(m => m.sendId === "scheduled-" + input.id)) return conflict();
    const { id, text, memberIds, responderIds, at } = input;
    const entry: Entry = { id, text, memberIds, responderIds, at, session, audience, groupId, threadId, status: "pending", revision: randomUUID() };
    return (previous ? update(previous, entry) : save([...rows, entry])) ? list() : failed();
  };

  function tick(now: number, catchUp: number) {
    if (unreadable || !rows.length || !deps.supported()) return;
    for (const row of rows) {
      if (!rows.includes(row)) continue;
      const identity = owner(row.session);
      const group = store.group(row.groupId);
      if (!identity || !group || !store.groupTaskByThread(row.groupId, row.threadId)) {
        update(row);
        continue;
      }
      if (row.status !== "pending" || row.at > now) continue;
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
            ? { id: personKey(identity.session), name: identity.session.email ?? identity.session.label } : undefined,
          trigger: { kind: "routine", routineId: sendId, runId: row.id },
        });
        update(claim);
      } catch {
        continue;
      }
    }
  }
  return { route, tick, pending: (threadId: string) => rows.some(row => row.threadId === threadId) };
}
