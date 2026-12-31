import { rolloutMark, readRollout, ROLLOUT_SCAN_MAX_BYTES, type RolloutMark } from "./codex-unsupported-calls.ts";

type SearchEvent = { itemId: string; itemType: "tool" } & (
  | { type: "item.started"; title: "tool_search" }
  | { type: "item.completed"; ok: boolean }
);
type SearchItem = { type: string; execution?: string; id?: string; call_id?: string; callId?: string; status?: string };

const types = new Set(["toolSearch", "toolSearchCall", "tool_search", "tool_search_call", "tool_search_output"]);
export const isCodexSearch = (type: unknown) => typeof type === "string" && types.has(type);

export class CodexSearchEvents {
  private emit: (event: SearchEvent) => void;
  private seen = new Map<string, string>();
  private completed = new Set<string>();
  private position?: RolloutMark;
  private remaining = ROLLOUT_SCAN_MAX_BYTES;

  constructor(emit: (event: SearchEvent) => void) {
    this.emit = emit;
  }

  track(path: unknown) {
    const mark = rolloutMark(path);
    this.position = mark ?? (typeof path === "string" && path ? { path, offset: 0 } : undefined);
    return mark;
  }

  observe(item: SearchItem, started = false) {
    const key = item.call_id ?? item.callId ?? item.id;
    if (!isCodexSearch(item.type) || typeof key !== "string" || !key || this.completed.has(key)) return;
    let itemId = this.seen.get(key);
    if (!itemId && item.type === "tool_search_output") return;
    if (!itemId) {
      itemId = `codex-search-${this.seen.size + 1}`;
      this.seen.set(key, itemId);
      this.emit({ type: "item.started", itemType: "tool", itemId, title: "tool_search" });
    }
    const failed = ["failed", "declined", "cancelled", "incomplete"].includes(item.status ?? "");
    if (started || (item.type === "tool_search_call" && item.execution === "client" && !failed)) return;
    this.completed.add(key);
    this.emit({ type: "item.completed", itemType: "tool", itemId, ok: !failed });
  }

  // Codex 0.179.0 omits tool search from ThreadItem, and resumed threads do not emit raw response items.
  scan(turnId: string | null) {
    if (!this.position || !turnId || !this.remaining) return;
    const chunk = readRollout(this.position, this.remaining);
    if (!chunk) return;
    const end = chunk.bytes.lastIndexOf(10) + 1;
    if (!end) {
      if (chunk.bytes.length === this.remaining) this.remaining = 0;
      return;
    }
    this.position = { path: this.position.path, offset: chunk.from + end };
    this.remaining -= end;
    const bytes = chunk.bytes.subarray(0, end);
    for (let at = bytes.indexOf('"tool_search_'); at >= 0;) {
      const start = bytes.lastIndexOf(10, at) + 1;
      const newline = bytes.indexOf(10, at);
      at = bytes.indexOf('"tool_search_', newline + 1);
      let record;
      try {
        record = JSON.parse(bytes.toString("utf8", start, newline));
      } catch { continue; }
      const item = record?.payload;
      if (record?.type === "response_item" && item?.internal_chat_message_metadata_passthrough?.turn_id === turnId) this.observe(item);
    }
  }
}
