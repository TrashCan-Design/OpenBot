// Short-lived overflow for agents tool results: authorize the live turn first; ownership is both bot and conversation.
import { createHash, randomUUID } from "node:crypto";
import { redactSecretsInText } from "../shared/redact.ts";

export const TOOL_RESULT_PREVIEW_CHARS = 16_000;
export const TOOL_RESULT_MAX_CHARS = 128 * 1024;
export const TOOL_RESULT_TTL_MS = 60 * 60_000;
const MAX_RESULTS = 128;
const MAX_RESULTS_PER_OWNER = 16;
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_OWNER_BYTES = 2 * 1024 * 1024;

export function toolResultPrefix(text: string, chars: number): string {
  const prefix = text.slice(0, chars);
  const last = prefix.charCodeAt(prefix.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? prefix.slice(0, -1) : prefix;
}

type Owner = { botId: string; threadId: string; generation?: string };
type SavedResult = Owner & { text: string; bytes: number; expiresAt: number; truncated: boolean };

export class ToolResults {
  private readonly results = new Map<string, SavedResult>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) { this.now = now; }

  private expire(): void {
    const now = this.now();
    for (const [id, result] of this.results) {
      if (result.expiresAt <= now) this.results.delete(id);
    }
  }

  save(owner: Owner, text: string, truncated = false, turnOnly = false) {
    this.expire();
    // Redact before taking the prefix, including a secret crossing its edge.
    const redacted = redactSecretsInText(text);
    const bounded = toolResultPrefix(redacted, TOOL_RESULT_MAX_CHARS);
    const result = { botId: owner.botId, threadId: owner.threadId, ...(turnOnly ? { generation: owner.generation } : {}), text: bounded, bytes: Buffer.byteLength(bounded),
      expiresAt: this.now() + TOOL_RESULT_TTL_MS, truncated: truncated || bounded.length < redacted.length };
    const id = `r-${randomUUID()}`;
    this.results.set(id, result);
    for (const ownOnly of [true, false]) {
      const entries = [...this.results].filter(([, entry]) => !ownOnly ||
        (entry.botId === owner.botId && entry.threadId === owner.threadId));
      let bytes = entries.reduce((sum, [, entry]) => sum + entry.bytes, 0);
      let count = entries.length;
      for (const [oldId, entry] of entries) {
        if (bytes <= (ownOnly ? MAX_OWNER_BYTES : MAX_BYTES) && count <= (ownOnly ? MAX_RESULTS_PER_OWNER : MAX_RESULTS)) break;
        this.results.delete(oldId);
        bytes -= entry.bytes;
        count--;
      }
    }
    return { id, length: bounded.length, truncated: result.truncated, expiresAt: result.expiresAt };
  }

  observation(owner: Owner, text: string, previous?: { id: string; digest: string }) {
    if (!owner.generation || text.length < 2_048 || text.length > TOOL_RESULT_MAX_CHARS) return;
    this.expire();
    const digest = createHash("sha256").update(text).digest("hex");
    const prior = previous && this.results.get(previous.id);
    const sameOwner = prior && prior.generation === owner.generation && prior.botId === owner.botId && prior.threadId === owner.threadId;
    const unchanged = !!sameOwner && previous?.digest === digest;
    const id = unchanged ? previous.id : this.save(owner, text, false, true).id;
    const saved = this.results.get(id)!;
    if (saved.truncated) return;
    const notice = '\n[Observation ' + id + '. Use tool_result_read with this id and find or offset for more detail this turn. Saved text expires under cache pressure or within one hour.]';
    let preview = toolResultPrefix(saved.text, 4_000);
    if (unchanged) preview = 'Unchanged since the last observation.';
    else if (sameOwner) {
      const before = prior.text.split("\n");
      const after = saved.text.split("\n");
      if (before.length === after.length && before.length < 4_000) {
        const changes = after.flatMap((line, index) => line === before[index] ? [] : [String(index + 1) + ': ' + line]);
        const update = changes.join("\n");
        if (update && update.length < 1_500) preview = 'Changed lines since the last observation (1-based):\n' + update;
      }
    }
    return { id, digest, text: preview === saved.text ? preview : preview + notice, unchanged };
  }

  read(owner: Owner, id: string, offset: number, find?: string) {
    this.expire();
    const result = this.results.get(id);
    if (!result || result.botId !== owner.botId || result.threadId !== owner.threadId || (result.generation && result.generation !== owner.generation)) return null;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > result.text.length) return null;
    if (find !== undefined) {
      if (!find.trim() || find.length > 120) return null;
      const hit = result.text.indexOf(find, offset);
      let start = hit < 0 ? result.text.length : Math.max(offset, hit - 240);
      if (result.text.charCodeAt(start) >= 0xdc00 && result.text.charCodeAt(start) <= 0xdfff) start--;
      const text = toolResultPrefix(result.text.slice(start), 1_200);
      return { id, text, offset: start, nextOffset: start + text.length, length: result.text.length,
        found: hit >= 0, truncated: result.truncated, expiresAt: result.expiresAt };
    }
    // A supplied offset may point to the low half of a surrogate pair.
    const char = result.text.charCodeAt(offset);
    const start = char >= 0xdc00 && char <= 0xdfff ? Math.max(0, offset - 1) : offset;
    const text = toolResultPrefix(result.text.slice(start), TOOL_RESULT_PREVIEW_CHARS);
    return { id, text, offset: start, nextOffset: start + text.length, length: result.text.length,
      truncated: result.truncated, expiresAt: result.expiresAt };
  }
}
