import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { basename } from "node:path";
import { stripLeakedSystemHarnessMessages } from "../../shared/system-message-guard.ts";
import { ATTACHMENTS_DIR, extensionForFileMime, extensionForMime, IMAGE_MAX_BYTES, saveFile, saveImageUpload } from "../attachments.ts";
import { withStoredAttachment } from "../attachment-containment.ts";
import { commandReceipt } from "../commands.ts";
import { mimeFor } from "../message-file.ts";
import { redactSecretsInText } from "../redact.ts";
import { conversationLanguage, serverLine } from "../server-lines.ts";
import type { Message, Store } from "../store.ts";
import type { AgyScope } from "./assignments.ts";
import type { AgyDelivery, AgyRef } from "./client.ts";
import { check, digest } from "./wire.ts";

export type ChatStore = Pick<Store, "bot" | "taskByThread" | "groupByThread" | "activePath" | "appendMessage">;
type Output = AgyDelivery["outputs"][number];
type Attachment = NonNullable<Message["attachments"]>[number];

export function sourceMessage(store: ChatStore, scope: Pick<AgyScope, "botId" | "threadId" | "requestId" | "routineRunId" | "handoff">) {
  const { botId, threadId, requestId } = scope;
  const bot = store.bot(botId);
  if (!bot || bot.hidden) return;
  const source = store.activePath(threadId).find(msg => msg.id === requestId);
  if (!source || source.kind !== "text" || source.requestCancelled) return;
  const assigned = source.role === "bot" && scope.handoff && scope.handoff.assignmentId !== scope.handoff.rootId &&
    source.roomRequest?.id === scope.handoff.assignmentId && source.roomRequest.phase === "request";
  if (source.role !== "user" && !assigned) return;
  const room = store.groupByThread(threadId);
  if (room) {
    if (!room.memberIds.includes(botId) || room.tasks?.some(task => task.threadId === threadId && task.closedAt !== undefined)) return;
  } else {
    const task = store.taskByThread(botId, threadId);
    if (!task || task.archivedAt !== undefined || task.closedBy || task.routineRunId !== (assigned ? undefined : scope.routineRunId)) return;
  }
  return source;
}

function uploadId(result: AgyDelivery, output: Output) {
  const hex = digest([result.ref.id, result.ref.digest, result.resultDigest, output.id]);
  return [hex.slice(0, 8), hex.slice(8, 12), "8" + hex.slice(13, 16), "8" + hex.slice(17, 20), hex.slice(20, 32)].join("-");
}

async function saveOutput(result: AgyDelivery, output: Output, guard: () => void): Promise<Attachment> {
  const id = uploadId(result, output);
  const name = basename(output.path);
  const mime = mimeFor(name);
  async function* chunks() {
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const chunk of output.open()) {
      guard();
      check((bytes += chunk.byteLength) <= output.size);
      hash.update(chunk);
      yield chunk;
    }
    check(bytes === output.size && hash.digest("hex") === output.sha256);
  }
  if (extensionForMime(mime)) {
    check(output.size <= IMAGE_MAX_BYTES);
    const bytes = Buffer.alloc(output.size);
    let offset = 0;
    for await (const chunk of chunks()) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    guard();
    const saved = await saveImageUpload(bytes, mime, id);
    return { kind: "image", path: saved.path, name, mime: saved.mime };
  }
  const saved = await saveFile(chunks(), name, mime, { uploadId: id, expectedBytes: output.size });
  return { kind: "file", path: saved.path, name: saved.name, mime: saved.mime };
}

export function supportedOutput(path: string) {
  const mime = mimeFor(path);
  return !!(extensionForMime(mime) || extensionForFileMime(mime));
}

async function verifyAttachment(attachment: Attachment, output: Output, guard: () => void) {
  check(await withStoredAttachment(ATTACHMENTS_DIR, attachment.path, output.size, async (handle, size) => {
    if (size !== output.size || !size) return false;
    const hash = createHash("sha256");
    for await (const chunk of handle.createReadStream({ start: 0, end: size - 1, autoClose: false })) {
      guard();
      hash.update(chunk);
    }
    if (process.platform === "linux") await handle.sync();
    return hash.digest("hex") === output.sha256;
  }));
}

function replyKey({ threadId, requestId }: AgyScope, ref: Pick<AgyRef, "id" | "digest">) {
  return { kind: "agy.reply", key: threadId + ":" + digest([ref.id, ref.digest, requestId]) };
}

function matchesReply(store: ChatStore, scope: AgyScope, saved: Message) {
  const message = store.activePath(scope.threadId).find(msg => msg.id === saved.id);
  return message?.role === "bot" && message.replyToId === scope.requestId &&
    saved.text === message.text && digest(saved.attachments ?? []) === digest(message.attachments ?? []);
}

export function committedReply(store: ChatStore, scope: AgyScope, ref: Pick<AgyRef, "id" | "digest">, id: string) {
  const { kind, key } = replyKey(scope, ref);
  const saved = commandReceipt<Message>(kind, key)?.result;
  return saved?.id === id && matchesReply(store, scope, saved);
}

export async function importReply(store: ChatStore, scope: AgyScope, result: AgyDelivery, guard: () => void, absent: boolean, previous?: string) {
  const { threadId, requestId, botId } = scope;
  const { kind, key } = replyKey(scope, result.ref);
  const receipt = commandReceipt<Message>(kind, key);
  if (previous) check(receipt?.result?.id === previous);
  if (receipt) check(receipt.result && matchesReply(store, scope, receipt.result));
  const attachments: Attachment[] = [];
  for (const output of result.outputs) {
    guard();
    attachments.push(await saveOutput(result, output, guard));
  }
  for (const [i, output] of result.outputs.entries()) await verifyAttachment(attachments[i]!, output, guard);
  if (attachments.length && process.platform === "linux") {
    const dir = await open(ATTACHMENTS_DIR, "r");
    try { await dir.sync(); } finally { await dir.close(); }
  }
  guard();
  let id: string;
  if (receipt) {
    id = receipt.result.id;
  } else {
    const bot = store.bot(botId)!;
    const from = store.groupByThread(threadId) ? { botId, name: bot.name, color: bot.color } : undefined;
    const language = conversationLanguage(threadId);
    const answer = redactSecretsInText(stripLeakedSystemHarnessMessages(result.text))
      .replace(/<(?=attached-(?:image|file)\b|!--omb-citation-)/gi, "&lt;");
    const text = absent ? serverLine(language, "server.agy.effectMissing") + "\n\n" + answer
      : result.partial ? serverLine(language, "server.agy.partial") + "\n\n" + answer : answer;
    check(text.trim() || attachments.length);
    id = store.appendMessage(threadId, {
      role: "bot", kind: "text", replyToId: requestId, text, ...(from ? { from } : {}),
      ...(scope.handoff ? { turnId: "agy-" + result.ref.id, turnTerminal: true, turnCompletedAt: Date.now(),
        turnSucceeded: !absent && !result.partial,
        ...(scope.handoff.assignmentId === scope.handoff.rootId ? { requestMessageId: requestId } : {}) } : {}),
      ...(attachments.length ? { attachments } : {}),
    }, { kind, key }).id;
  }
  const stored = store.activePath(threadId).find(msg => msg.id === id);
  check(stored?.role === "bot" && stored.replyToId === requestId);
  check(digest(stored.attachments ?? []) === digest(attachments));
  return id;
}
