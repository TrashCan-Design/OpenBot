import { z } from "zod";
import type { VisibleSet } from "../bot-visibility.ts";
import { conversationDocuments } from "../message-db.ts";
import type { DeviceLinks } from "../owner/device-links.ts";
import { ownerOrAdmin, type RequestAuth } from "../request-auth.ts";
import type { Store } from "../store.ts";
import { PASS, type RouteHandler } from "./table.ts";

const draftSchema = z.object({
  revision: z.string().uuid().nullable(),
  text: z.string().max(16_000).refine(value => !value.includes("\0") && !/[\uD800-\uDFFF]/u.test(value)),
}).strict();

const move = z.object({
  v: z.literal(1), room: z.string().regex(/^[\w-]{1,200}$/), members: z.array(z.string().regex(/^[\w-]{1,200}$/)).min(1).max(500),
  origin: z.string().max(2048).optional(),
  plan: draftSchema.extend({ revision: z.string().uuid() }).strict().optional(),
}).strict();

const address = { bot: z.string().regex(/^[\w-]{1,200}$/), thread: z.string().regex(/^[\w-]{1,200}$/) };
const notesMove = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list"), origin: z.string().min(1).max(2048) }).strict(),
  z.object({ action: z.literal("read"), origin: z.string().min(1).max(2048), ...address, revision: z.string().uuid(), confirmed: z.literal(true) }).strict(),
  z.object({ action: z.literal("import"), environmentId: z.string().min(1).max(256), ownerRevision: z.string().uuid(),
    ...address, confirmed: z.literal(true), note: draftSchema.extend({ revision: z.string().uuid() }).strict() }).strict(),
]);

interface Dependencies {
  frozenHome?(): string | null;
  receivesMove?(auth: RequestAuth): boolean;
  store: Pick<Store, "group" | "taskByThread" | "bot" | "botByThread">;
  desktopManaged: boolean;
  supported(): boolean;
  live(id: string): boolean;
  actorKey(auth: Extract<RequestAuth, { kind: "session" }>): string;
  ownerDevices?: DeviceLinks & { status(session: string): { environmentId: string; revision: string | null } };
  visible(auth: RequestAuth): Pick<VisibleSet, "bot" | "thread" | "group">;
}

export function createConversationDocumentRoutes(deps: Dependencies): RouteHandler {
  return async ({ method, path, req, res, auth, json, readBody }) => {
    if (method === "POST" && path === "/api/cloud-send/desktop-notes") {
      res.setHeader("Cache-Control", "private, no-store");
      const parsed = notesMove.safeParse(await readBody(req, 100_000));
      const denied = () => json(res, 403, { error: "Linked owner move required" });
      if (!parsed.success || !deps.supported() || !ownerOrAdmin(auth)) return denied();
      const input = parsed.data;
      const view = deps.visible(auth);
      const owner = (thread: string) => {
        const bot = deps.store.botByThread(thread);
        if (bot && !bot.hidden && deps.store.taskByThread(bot.id, thread) && view.bot(bot.id) && view.thread(thread)) return bot.id;
      };
      if (input.action === "import") {
        const person = deps.ownerDevices?.key(auth);
        if (!person || auth.kind !== "session" || !deps.receivesMove?.(auth)) return denied();
        const status = deps.ownerDevices!.status(auth.session.id);
        if (status.environmentId !== input.environmentId || status.revision !== input.ownerRevision) return denied();
        if (owner(input.thread) !== input.bot) return json(res, 409, { error: "Conversation unavailable" });
        const key = { kind: "notes" as const, id: input.thread, person };
        const previous = conversationDocuments.read(key);
        if (previous.revision === null) conversationDocuments.save(key, { text: input.note.text, revision: null });
        const result = conversationDocuments.read(key);
        if (!result.revision || result.text !== input.note.text) return json(res, 409, { error: "Note conflict" });
        return json(res, 200, { thread: input.thread, sourceRevision: input.note.revision, revision: result.revision });
      }
      if (auth.kind !== "loopback" || !deps.desktopManaged || auth.trust === "service" || auth.companionDevice ||
          input.origin !== deps.frozenHome?.()) return denied();
      if (input.action === "list") {
        const notes = conversationDocuments.desktopNoteIndex().flatMap(item => {
          const bot = owner(item.thread);
          return bot ? [{ ...item, bot }] : [];
        });
        return json(res, 200, { v: 1, notes });
      }
      if (owner(input.thread) !== input.bot) return denied();
      const note = conversationDocuments.read({ kind: "notes", id: input.thread, person: "desktop-owner" });
      if (note.revision !== input.revision) return json(res, 409, { error: "Note changed" });
      return json(res, 200, { thread: input.thread, note });
    }
    if (method === "POST" && path === "/api/cloud-send/room-state") {
      res.setHeader("Cache-Control", "private, no-store");
      const input = move.safeParse(await readBody(req, 150_000));
      if (!input.success) return json(res, 400, { error: "Invalid room transfer" });
      const { room, members, plan, origin } = input.data;
      const local = auth.kind === "loopback" && deps.desktopManaged && !auth.companionDevice && auth.trust !== "service" &&
        !!origin && origin === deps.frozenHome?.() && !plan;
      const paired = auth.kind === "session" && auth.via !== "ticket" && !auth.session.token && deps.live(auth.session.id) &&
        !origin && deps.receivesMove?.(auth);
      if (!deps.supported() || !ownerOrAdmin(auth) || (!local && !paired)) return json(res, 403, { error: "Owner move required" });
      const group = deps.store.group(room);
      const visible = deps.visible(auth);
      if (!group || group.dm || !visible.group(room) || group.memberIds.length !== members.length ||
          new Set(members).size !== members.length || members.some(id => !visible.bot(id) || !group.memberIds.includes(id))) {
        return json(res, 409, { error: "Review room membership before moving" });
      }
      const tasks = group.tasks ?? [];
      if (tasks.some(task => !visible.thread(task.threadId))) return json(res, 403, { error: "Room unavailable" });
      const key = { kind: "plan" as const, id: room };
      if (plan) {
        const current = conversationDocuments.read(key);
        if (current.revision === null) conversationDocuments.save(key, { text: plan.text, revision: null }, plan.revision);
        const saved = conversationDocuments.read(key);
        if (saved.revision !== plan.revision || saved.text !== plan.text) return json(res, 409, { error: "Room plan changed" });
      }
      return json(res, 200, { v: 1, room, plan: conversationDocuments.read(key),
        closed: tasks.filter(task => task.closedAt !== undefined).map(task => task.threadId).sort() });
    }
    const room = path.match(/^\/api\/groups\/([\w-]+)\/plan$/);
    const chat = path.match(/^\/api\/bots\/([\w-]+)\/tasks\/([\w-]+)\/private-notes(?:\/(device|import))?$/);
    if ((!room && !chat) || (method !== "POST" && method !== "PUT")) return PASS;
    res.setHeader("Cache-Control", "private, no-store");
    const unavailable = () => json(res, 404, { error: "Document unavailable" });
    const operation = chat?.[3];
    if (operation && method !== "POST") return unavailable();
    const copy = operation === "import"
      ? z.object({ revision: z.string().uuid(), confirmed: z.literal(true) }).strict().safeParse(await readBody(req, 1024))
      : null;
    const body = method === "PUT" ? draftSchema.safeParse(await readBody(req, 100_000)) : null;
    if (!deps.supported() || !ownerOrAdmin(auth)) return unavailable();
    if (auth.kind === "session" ? auth.session.token || !deps.live(auth.session.id) : !deps.desktopManaged || auth.companionDevice) return unavailable();
    const visible = deps.visible(auth);
    const group = room && deps.store.group(room[1]);
    const bot = chat && deps.store.bot(chat[1]);
    if (room && (!group || group.dm || !visible.group(group.id))) return unavailable();
    if (chat && (!bot || bot.hidden || !visible.bot(bot.id) || !deps.store.taskByThread(bot.id, chat[2]) || !visible.thread(chat[2]))) return unavailable();
    const person = auth.kind === "session" ? deps.actorKey(auth) : "desktop-owner";
    const linked = chat ? deps.ownerDevices?.key(auth) : undefined;
    if (operation && !linked) return unavailable();
    const key = room ? { kind: "plan" as const, id: room[1] }
      : { kind: "notes" as const, id: chat![2], person: linked ?? person };
    if (operation && key.kind === "notes") {
      const previous = conversationDocuments.read({ ...key, person });
      if (!copy) return json(res, 200, previous);
      if (!copy.success) return json(res, 400, { error: "Confirm the device note revision" });
      const saved = previous.revision === copy.data.revision &&
        conversationDocuments.save(key, { revision: null, text: previous.text });
      if (!saved) return json(res, 409, { error: "Document changed" });
      return json(res, 200, saved);
    }
    if (!body) {
      const saved = conversationDocuments.read(key);
      if (linked && key.kind === "notes") {
        const device = conversationDocuments.read({ ...key, person });
        return json(res, 200, { ...saved, linked: true, deviceNoteAvailable: !!device.revision });
      }
      return json(res, 200, saved);
    }
    if (!body.success) return json(res, 400, { error: "Invalid document" });
    const result = conversationDocuments.save(key, body.data);
    if (!result) return json(res, 409, { error: "Document changed" });
    return json(res, 200, result);
  };
}
