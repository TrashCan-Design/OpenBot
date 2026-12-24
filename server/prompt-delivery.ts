import { createHash } from "node:crypto";
import type { TurnOptimization } from "./turn-optimization.ts";

export type SectionReceipt = { id: string; hash: string }[];

export function validSections(value: unknown): value is SectionReceipt {
  return Array.isArray(value) && value.length <= 64 && value.every(s => s && typeof s.id === "string" &&
    /^[a-z0-9-]{1,48}$/.test(s.id) && typeof s.hash === "string" && /^[a-f0-9]{64}$/.test(s.hash));
}

export function contextDelivery(optimization: TurnOptimization | undefined, volatile: string,
  previous: SectionReceipt | undefined, send: boolean, full: boolean) {
  const parts = optimization?.volatileParts;
  const aligned = parts && parts.map(p => p.text).join("") === volatile && new Set(parts.map(p => p.id)).size === parts.length;
  const sections = aligned ? parts.map(p => ({ id: p.id, hash: createHash("sha256").update(p.text).digest("hex") })) : undefined;
  const receipt = validSections(sections) ? { sections } : {};
  const comparable = aligned && sections && previous && sections.length === previous.length &&
    sections.every((part, index) => part.id === previous[index]?.id);
  const changed = comparable ? parts.filter((_, index) => sections![index]!.hash !== previous![index]!.hash) : undefined;
  let patch: string | undefined;
  if (send && !full && changed?.length && changed.every(p => ["availability", "active-routines", "device-place", "plan", "recent"].includes(p.id))) {
    const note = "OpenBot context update. Replace only the following previous sections. All other instructions and restrictions still apply.\n" +
      changed.map(p => "[" + p.id + "] " + p.text.trim()).join("\n");
    if (Buffer.byteLength(note) < Buffer.byteLength(volatile)) patch = note;
  }
  if (optimization) Object.assign(optimization.delivery, {
    context: !send ? "unchanged" : patch ? "delta" : volatile ? "full" : "cleared",
    sentContextBytes: send ? Buffer.byteLength(patch ?? volatile) : 0,
    changedSections: changed?.length,
  });
  return { receipt, patch };
}
