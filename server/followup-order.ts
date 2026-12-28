import type { DatabaseSync } from "node:sqlite";
import type { FollowupPayload } from "./chat-followup-types.ts";

export function writeChatFollowupOrder(connection: DatabaseSync, ids: readonly string[]): void {
  const update = connection.prepare("UPDATE chat_followups SET payload = json_set(payload, '$.queuePosition', ?) WHERE id = ? AND status = 'pending'");
  ids.forEach((id, position) => update.run(position, id));
}

export function reorderPendingBotFollowups(writeFollowups: (write: (connection: DatabaseSync) => void) => void, botId: string, threadId: string,
  order: (items: Array<FollowupPayload & { messageId: string }>) => string[] | null): boolean {
  let changed = false;
  writeFollowups((connection) => {
    const rows = connection.prepare(`SELECT id, payload FROM chat_followups
      WHERE kind = 'bot' AND owner_id = ? AND thread_id = ? AND status = 'pending'
      ORDER BY COALESCE(json_extract(payload, '$.queuePosition'), 0), rowid`).all(botId, threadId) as Array<{ id: string; payload: string }>;
    const ids = order(rows.map(row => ({ ...JSON.parse(row.payload), messageId: row.id })));
    if (!ids) return;
    writeChatFollowupOrder(connection, ids);
    changed = true;
  });
  return changed;
}
