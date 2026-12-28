import { z } from "zod";
import type { VisibleSet } from "../bot-visibility.ts";
import { conversationDocuments } from "../message-db.ts";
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
  visible(auth: RequestAuth): Pick<VisibleSet, "bot" | "thread" | "group">;
}

export function createConversationDocumentRoutes(deps: Dependencies): RouteHandler {
  return async ({ method, path, req, res, auth, json, readBody }) => {
    const room = path.match(/^\/api\/groups\/([\w-]+)\/plan$/);
    const chat = path.match(/^\/api\/bots\/([\w-]+)\/tasks\/([\w-]+)\/private-notes$/);
    if ((!room && !chat) || (method !== "POST" && method !== "PUT")) return PASS;
    res.setHeader("Cache-Control", "private, no-store");
    const unavailable = () => json(res, 404, { error: "Document unavailable" });
    const body = method === "PUT" ? draftSchema.safeParse(await readBody(req, 100_000)) : null;
    if (!deps.supported() || !ownerOrAdmin(auth)) return unavailable();
    if (auth.kind === "session" ? auth.session.token || !deps.live(auth.session.id) : !deps.desktopManaged || auth.companionDevice) return unavailable();
    const visible = deps.visible(auth);
    const group = room && deps.store.group(room[1]);
    const bot = chat && deps.store.bot(chat[1]);
    if (room && (!group || group.dm || !visible.group(group.id))) return unavailable();
    if (chat && (!bot || bot.hidden || !visible.bot(bot.id) || !deps.store.taskByThread(bot.id, chat[2]) || !visible.thread(chat[2]))) return unavailable();
    const key = room ? { kind: "plan" as const, id: room[1] }
      : { kind: "notes" as const, id: chat![2], person: auth.kind === "session" ? deps.actorKey(auth) : "desktop-owner" };
    if (!body) return json(res, 200, conversationDocuments.read(key));
    if (!body.success) return json(res, 400, { error: "Invalid document" });
    const result = conversationDocuments.save(key, body.data);
    if (!result) return json(res, 409, { error: "Document changed" });
    return json(res, 200, result);
  };
}
