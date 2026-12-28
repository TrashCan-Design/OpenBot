import { markNotificationLogRead, markThreadNotificationLogRead, recentNotificationLog } from "../message-db.ts";
import type { AskViewer, createAskRouting } from "../ask-routing.ts";
import type { NotificationLogEntry } from "../../shared/notification.ts";
import { ownerOrAdmin, type RequestAuth } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface NotificationAccess {
  shown?: (auth: RequestAuth) => (threadId: string) => boolean;
  reaches?: (auth: RequestAuth, entry: NotificationLogEntry) => boolean;
  person?: (auth: RequestAuth) => string | null;
}

export function notificationAccessFor(shown: NotificationAccess["shown"], owners?: {
  viewer(auth: RequestAuth): AskViewer;
  routing: Pick<ReturnType<typeof createAskRouting>, "notificationReaches">;
}): NotificationAccess {
  if (!owners) return { shown };
  return {
    shown,
    reaches: (auth, entry) => owners.routing.notificationReaches(owners.viewer(auth), entry),
    person: auth => owners.viewer(auth).person,
  };
}

function notificationListedFor(auth: RequestAuth, access: NotificationAccess) {
  const seen = access.shown?.(auth);
  const admin = ownerOrAdmin(auth);
  return (entry: NotificationLogEntry) => (entry.kind !== "spend" || admin) &&
    (!entry.threadId || !seen || seen(entry.threadId)) && (access.reaches?.(auth, entry) ?? !entry.forPerson);
}

export function readThreadNotifications(threadId: string, broadcast: (payload: Record<string, unknown>, options?: { person?: string }) => void,
  auth: RequestAuth, access: NotificationAccess = {}): void {
  const ids = markThreadNotificationLogRead(threadId, ownerOrAdmin(auth), notificationListedFor(auth, access));
  if (!ids.length) return;
  const frame = { kind: "notifications.read", threadId, ids };
  const person = access.person?.(auth);
  if (person) broadcast(frame, { person });
  else broadcast(frame);
}

export function createNotificationRoutes(deps = {
  recent: recentNotificationLog,
  markRead: markNotificationLogRead,
}, shown?: NotificationAccess["shown"], reaches?: NotificationAccess["reaches"]): RouteHandler {
  const visible = (auth: RequestAuth) => deps.recent().filter(notificationListedFor(auth, { shown, reaches }));
  return async ({ res, path, method, auth, json }) => {
    if (method === "GET" && path === "/api/notifications") {
      return json(res, 200, { notifications: visible(auth) });
    }
    if (method !== "POST") return PASS;
    if (path === "/api/notifications/read-all") {
      const unread = visible(auth).filter((entry) => !entry.read).map((entry) => entry.id);
      if (unread.length) deps.markRead(unread);
      return json(res, 200, { ok: true });
    }
    const m = path.match(/^\/api\/notifications\/([\w-]+)\/read$/);
    if (!m) return PASS;
    if (!visible(auth).some((entry) => entry.id === m[1])) return json(res, 404, { error: "no such notification" });
    deps.markRead([m[1]!]);
    return json(res, 200, { ok: true });
  };
}
