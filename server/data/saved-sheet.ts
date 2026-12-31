import type { DataSheet } from "../../shared/data-surface.ts";

export function savedSheet(sheet: DataSheet, message: string): DataSheet & { readOnly: true } {
  return {
    ...sheet,
    readOnly: true,
    cards: sheet.cards.map(card => {
      if (card.kind === "text" || (!card.result && card.status === "failed")) return card;
      return { ...card, result: null, status: "failed", error: { code: "engine_unavailable", message } };
    }),
  };
}
