import type { Message } from "./store.ts";

export function pruneScreenFrames(messages: Message[], keep = 4): Message[] {
  const pruned: Message[] = [];
  let seen = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.kind !== "screen" || !message.png) continue;
    seen++;
    if (seen <= keep) continue;
    const patch = { ...message, png: undefined };
    messages[i] = patch;
    pruned.push(patch);
  }
  return pruned;
}

export function insertAfter(previous: Message[], full: Message) {
  const messages = [...previous, full];
  const pruned = full.kind === "screen" ? pruneScreenFrames(messages) : [];
  const children: Message[] = [];
  for (let i = 0; i < previous.length; i++) {
    const message = messages[i]!;
    if (message.parentId !== full.parentId) continue;
    const patch = { ...message, parentId: full.id };
    messages[i] = patch;
    children.push(patch);
  }
  return { messages, pruned, children };
}
