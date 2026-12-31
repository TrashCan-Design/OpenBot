import { useEffect, useState } from "react";
import { unlessRefused } from "@/lib/admin-scope";
import { api } from "@/state/api";
import type { BotQueuedMessage } from "../../shared/wire";

export interface MoveTarget {
  botId: string;
  threadId: string;
}

export function useQueueMoves(target: MoveTarget | undefined, items: BotQueuedMessage[]) {
  const expected = items.map(item => item.queueId);
  const path = target && items.length > 1 && !items.some(item => item.steering) ? `/api/bots/${target.botId}/queue/reorder` : undefined;
  const threadId = target?.threadId;
  const key = path && JSON.stringify([path, threadId, expected]);
  const [allowed, setAllowed] = useState<{ key: string; pairs: Map<string, string> }>();
  const [sending, setSending] = useState<string>();
  const [failed, setFailed] = useState<string>();

  useEffect(() => {
    if (!key || !path || !threadId) return;
    const controller = new AbortController();
    void unlessRefused("queue/reorder", () => api<{ threadId: string; pairs: [string, string][] }>(
      `${path}?threadId=${encodeURIComponent(threadId)}`, { signal: controller.signal, cache: "no-store" },
    ), null).then(result => {
      if (!controller.signal.aborted && result?.threadId === threadId && Array.isArray(result.pairs)) {
        setAllowed({ key, pairs: new Map(result.pairs) });
      }
    }).catch(() => {});
    return () => controller.abort();
  }, [key, path, threadId]);

  function canMove(index: number) {
    return index >= 0 && index + 1 < expected.length && allowed?.key === key &&
      allowed?.pairs.get(expected[index]) === expected[index + 1];
  }

  async function move(index: number) {
    if (!path || !key || !canMove(index) || sending === key) return;
    setSending(key);
    setFailed(undefined);
    try {
      const result = await api(path, { method: "PATCH", body: JSON.stringify({ threadId, expected, index }) });
      if (result?.ok !== true || result.threadId !== threadId) setFailed(key);
    } catch {
      setFailed(key);
    } finally {
      setSending(active => active === key ? undefined : active);
    }
  }

  return { canMove, move, sending: Boolean(key && sending === key), failed: Boolean(key && failed === key) };
}
