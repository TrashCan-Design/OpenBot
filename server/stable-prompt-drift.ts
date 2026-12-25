import { createHash } from "node:crypto";
import { VOLATILE_SECTIONS, type PromptSection } from "./system-prompt.ts";

const prior = new Map<string, Map<string, string>>();

export function stableSectionsChanged(bot: string, thread: string, sections: readonly PromptSection[]): string[] {
  const key = JSON.stringify([bot, thread]);
  const current = new Map<string, string>();
  for (const part of sections) {
    if (VOLATILE_SECTIONS.has(part.id) || !/^[a-z0-9-]{1,48}$/.test(part.id)) continue;
    const previous = current.get(part.id) ?? "";
    current.set(part.id, createHash("sha256").update(previous).update(part.text).digest("hex"));
  }
  const before = prior.get(key);
  prior.delete(key);
  prior.set(key, current);
  if (prior.size > 500) prior.delete(prior.keys().next().value!);
  if (!before) return [];
  const changed = new Set([...before.keys(), ...current.keys()].filter(id => before.get(id) !== current.get(id)));
  const oldOrder = [...before.keys()].filter(id => !changed.has(id));
  [...current.keys()].filter(id => !changed.has(id)).forEach((id, i) => {
    if (oldOrder[i] !== id) changed.add(id);
  });
  return [...changed];
}
