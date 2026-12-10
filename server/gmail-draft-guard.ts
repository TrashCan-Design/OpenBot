import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import type { ConnectorCall } from "../shared/outbound.ts";
import { writeFileAtomic } from "./atomic.ts";

type Request = { botId: string; threadId: string; generation: string; roomHandoffId?: string; connectorsFor?: string };
type Node = { rootId: string; botId: string; threadId: string };
const MAX_RECEIPTS = 16_384;
function canonical(value: unknown, depth = 0, seen = new Set<object>()): unknown {
  if (!value || typeof value !== "object") return value;
  if (depth >= 64 || seen.has(value)) throw new Error("Could not safely fingerprint this Gmail draft. No draft was created.");
  seen.add(value);
  const result = Array.isArray(value) ? value.map(item => canonical(item, depth + 1, seen))
    : Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key], depth + 1, seen)]));
  seen.delete(value);
  return result;
}
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export class GmailDraftGuard {
  private receipts = new Set<string>();
  private readable = true;

  private readonly deps: { file: string; node(id: string): Node | undefined; directGeneration(threadId: string): string | undefined };

  constructor(deps: { file: string; node(id: string): Node | undefined; directGeneration(threadId: string): string | undefined }) {
    this.deps = deps;
    try {
      const values: unknown = JSON.parse(readFileSync(deps.file, "utf8"));
      if (!Array.isArray(values) || values.length > MAX_RECEIPTS || values.some(value => typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))) throw new Error("Invalid draft receipt file");
      this.receipts = new Set(values);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.readable = false;
    }
  }

  reserve(request: Request, account: unknown, calls: readonly ConnectorCall[]): void {
    const drafts = calls.filter(call => call.slug.replace(/^mcp__(?:composio|own_apps)__/, "") === "GMAIL_CREATE_EMAIL_DRAFT");
    if (!drafts.length) return;
    if (!this.readable) throw new Error("The saved Gmail draft receipts could not be read. No draft was created.");
    const node = this.deps.node(request.roomHandoffId ?? request.generation);
    const root = node && this.deps.node(node.rootId);
    const credentials = record(account);
    const identity = credentials.url ? { url: credentials.url, token: credentials.token } : { apiKey: credentials.apiKey, userId: credentials.userId };
    const scope = {
      root: node?.rootId ?? this.deps.directGeneration(request.threadId) ?? request.generation,
      bot: root?.botId ?? request.botId, thread: root?.threadId ?? request.threadId,
      person: request.connectorsFor, account: identity,
    };
    const keys = drafts.map(call => {
      const args = record(call.arguments);
      const thread = typeof args.thread_id === "string" && args.thread_id.trim() ? args.thread_id.trim() : null;
      return hash([scope, args.connected_account_id ?? null, thread ?? hash(args)]);
    });
    if (new Set(keys).size !== keys.length || keys.some(key => this.receipts.has(key))) {
      throw new Error("A Gmail draft for this conversation was already attempted by this request. Update the existing draft instead of creating another.");
    }
    if (this.receipts.size + keys.length > MAX_RECEIPTS) throw new Error("The Gmail draft receipt limit was reached. No draft was created.");
    const next = new Set([...this.receipts, ...keys]);
    writeFileAtomic(this.deps.file, JSON.stringify([...next]), { mode: 0o600 });
    this.receipts = next;
  }
}
