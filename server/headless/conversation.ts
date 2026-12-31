import { stripVTControlCharacters } from "node:util";
import { redactSecretsInText } from "../../shared/redact.ts";
import { stripLeakedSystemHarnessMessages } from "../../shared/system-message-guard.ts";
import type { WireMessage } from "../../shared/wire.ts";
import { splitTranscriptAttachments } from "../../src/lib/composer-attachments.ts";
import { readToken, type HeadlessClient } from "./client.ts";
import { usageError } from "./args.ts";
import type { VerbContext } from "./context.ts";

export function conversationTarget(ctx: VerbContext, named: string[]): string | null {
  if (!ctx.flags.conversation) return null;
  if (named.length !== 1 || !/^[\w-]{1,128}$/.test(named[0]) ||
      ["job", "kind", "screens", "json", "jsonl", "until-settled"].some(key => ctx.flags[key] !== undefined)) {
    throw usageError("events --conversation needs one --thread ID and plain text output");
  }
  if (!readToken(ctx.flags, ctx.env)) throw usageError("events --conversation requires --token-file or OPENBOT_TOKEN");
  return named[0];
}

function display(text: string): string {
  return redactSecretsInText(stripVTControlCharacters(text).replace(/[\p{Cc}\p{Bidi_Control}]/gu, " ")).trim();
}

export function conversationView(client: HeadlessClient, threadId: string, print: (line: string) => void, signal: AbortSignal) {
  const seen = new Map<string, string>();
  function line(message: WireMessage) {
    if (message.kind !== "text" || !message.text || !message.id || !["bot", "user"].includes(message.role)) return;
    const author = message.role === "user" ? "You" : display(message.from?.name ?? "Bot");
    const text = display(message.role === "user" ? splitTranscriptAttachments(message.text, false, false).display
      : stripLeakedSystemHarnessMessages(message.text));
    if (!text || seen.get(message.id) === text) return;
    print(`${author} · ${text}`);
    seen.set(message.id, text);
    if (seen.size > 100) seen.delete(seen.keys().next().value!);
  }
  async function snapshot() {
    const response = await client.raw(`/api/threads/${threadId}/messages?limit=30`, { signal, redirect: "error" });
    if (!response.ok) throw Object.assign(new Error("Cannot read this conversation"), { status: response.status });
    const page = await response.json() as { messages: WireMessage[]; activeLeafId?: string | null };
    if (!page.activeLeafId) return page.messages.forEach(line);
    const map = new Map(page.messages.map(message => [message.id, message]));
    const branch: WireMessage[] = [];
    let current = map.get(page.activeLeafId);
    while (current) {
      branch.push(current);
      map.delete(current.id);
      current = current.parentId ? map.get(current.parentId) : undefined;
    }
    branch.reverse().forEach(line);
  }
  return async (frame: Record<string, unknown>) => {
    if (frame.kind === "hello") return snapshot();
    if (frame.threadId !== threadId) return;
    if (frame.kind === "thread") return snapshot();
    if (frame.kind === "message" || frame.kind === "message.patch") {
      if (frame.message && typeof frame.message === "object") line(frame.message as WireMessage);
    }
  };
}
