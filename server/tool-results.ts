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

export const actionWarning = /outcome (?:is )?(?:unknown|uncertain)|(?:unknown|uncertain) outcome|not performed|unconfirmed|do not (?:repeat|retry|replay)/i;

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

  observation(owner: Owner, text: string, previous?: { id: string; digest: string },
    limit = 3_000, earlier?: (digest: string) => string | undefined) {
    if (!owner.generation || text.length < 2_048 || text.length > TOOL_RESULT_MAX_CHARS) return;
    this.expire();
    const digest = createHash("sha256").update(text).digest("hex");
    const prior = previous && this.results.get(previous.id);
    const sameOwner = prior && prior.generation === owner.generation && prior.botId === owner.botId && prior.threadId === owner.threadId;
    const unchanged = !!sameOwner && previous?.digest === digest;
    const candidate = !unchanged && earlier?.(digest);
    const existing = candidate && this.get(owner, candidate, 0);
    const reused = existing && existing.generation === owner.generation && existing.text === redactSecretsInText(text);
    const id = unchanged ? previous.id : reused && candidate ? candidate : this.save(owner, text, false, true).id;
    const saved = this.results.get(id)!;
    if (saved.truncated) return;
    const notice = '\n[Observation ' + id + '. Use tool_result_read with this id and find, find_many or offset for more detail this turn. Saved text expires under cache pressure or within one hour.]';
    let preview = toolResultPrefix(saved.text, limit);
    if (unchanged) preview = 'Unchanged since the last observation.';
    else if (reused) preview = 'Matches an earlier saved observation.';
    else if (sameOwner) {
      const before = prior.text.split("\n");
      const after = saved.text.split("\n");
      if (before.length === after.length && before.length < 4_000) {
        const changes = after.flatMap((line, index) => line === before[index] ? [] : [String(index + 1) + ': ' + line]);
        const update = changes.join("\n");
        if (update && update.length < Math.min(limit, 1_500)) preview = 'Changed lines since the last observation (1-based):\n' + update;
      }
    }
    return { id, digest, text: preview === saved.text ? preview : preview + notice, unchanged: unchanged || !!reused };
  }

  lookup(owner: Owner, id: string, offset: number, terms: readonly string[]) {
    if (terms.length < 2) return this.read(owner, id, offset, terms[0]);
    if (terms.length > 6) return null;
    const result = this.get(owner, id, offset);
    if (!result || terms.some(term => !term.trim() || term.length > 120)) return null;
    const firstOffsets = terms.map(term => {
      const hit = result.text.indexOf(term, offset);
      return hit < 0 ? null : hit;
    });
    const ranges: { start: number; end: number }[] = [];
    for (const at of firstOffsets.filter(hit => hit !== null).sort((a, b) => a - b)) {
      let start = Math.max(offset, at - 120);
      if (start && /[\uDC00-\uDFFF]/.test(result.text.charAt(start))) start--;
      const end = Math.min(start + 600, result.text.length);
      const prior = ranges.at(-1);
      if (prior && prior.end >= start) prior.end = end;
      else ranges.push({ start, end });
    }
    const passages = ranges.map(({ start, end }) => ({ offset: start, text: toolResultPrefix(result.text.slice(start, end), end - start) }));
    return { id, firstOffsets, passages, truncated: result.truncated };
  }

  private get(owner: Owner, id: string, offset: number) {
    this.expire();
    const result = this.results.get(id);
    if (!result || result.botId !== owner.botId || result.threadId !== owner.threadId || (result.generation && result.generation !== owner.generation)) return null;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > result.text.length) return null;
    return result;
  }

  read(owner: Owner, id: string, offset: number, find?: string) {
    const result = this.get(owner, id, offset);
    if (!result) return null;
    if (find !== undefined) {
      if (!find.trim() || find.length > 120) return null;
      const hit = result.text.indexOf(find, offset);
      let start = hit < 0 ? result.text.length : Math.max(offset, hit - 240);
      if (start && result.text.charCodeAt(start) >= 0xdc00 && result.text.charCodeAt(start) <= 0xdfff) start--;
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
