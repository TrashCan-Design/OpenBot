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

interface Dependencies {
  store: Pick<Store, "group" | "taskByThread" | "bot">;
  desktopManaged: boolean;
  supported(): boolean;
  live(id: string): boolean;
  actorKey(auth: Extract<RequestAuth, { kind: "session" }>): string;
  ownerDevices?: DeviceLinks;
  visible(auth: RequestAuth): Pick<VisibleSet, "bot" | "thread" | "group">;
}

export function createConversationDocumentRoutes(deps: Dependencies): RouteHandler {
  return async ({ method, path, req, res, auth, json, readBody }) => {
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
