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
  const before = new Map(previous?.map(part => [part.id, part.hash]));
  const current = new Map(receipt.sections?.map(part => [part.id, part.hash]));
  const retained = [...before.keys()].filter(id => current.has(id));
  const comparable = previous && receipt.sections && before.size === previous.length &&
    [...current.keys()].filter(id => before.has(id)).every((id, index) => retained[index] === id);
  const removed = [...before.keys()].filter(id => !current.has(id));
  const changed = comparable && parts ? parts.filter(part => before.get(part.id) !== current.get(part.id)) : undefined;
  let patch: string | undefined;
  const replaceable = ["availability", "active-routines", "recent"];
  if (send && !full && changed && (changed.length || removed.length) && removed.every(id => replaceable.includes(id)) &&
    changed.every(p => replaceable.includes(p.id) || (before.has(p.id) && ["device-place", "plan"].includes(p.id)))) {
    const note = "OpenBot context update. Replace only the following previous sections. All other instructions and restrictions still apply.\n" +
      [...removed.map(id => "[" + id + "] Cleared."), ...changed.map(p => "[" + p.id + "] " + p.text.trim())].join("\n");
    if (Buffer.byteLength(note) < Buffer.byteLength(volatile)) patch = note;
  }
  if (optimization) Object.assign(optimization.delivery, {
    context: !send ? "unchanged" : patch ? "delta" : volatile ? "full" : "cleared",
    sentContextBytes: send ? Buffer.byteLength(patch ?? volatile) : 0,
    changedSections: changed ? changed.length + removed.length : undefined,
  });
  return { receipt, patch };
}
