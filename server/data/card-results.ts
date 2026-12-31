import { randomUUID } from "node:crypto";

import { DATA_RESULTS_SCHEMA } from "../../shared/data-surface.ts";
import { DataFailure, ResultNameTaken, type BotDatabase, type RunOptions } from "./types.ts";

type Claim = { name: string; automatic: boolean };
const writes = new WeakMap<BotDatabase, Set<Claim>>();

export async function materialiseQuery(database: BotDatabase, sql: string, name: string | (() => string), options: RunOptions) {
  const pending = writes.get(database) ?? new Set<Claim>();
  writes.set(database, pending);
  for (;;) {
    const target = typeof name === "string" ? name : name();
    const conflict = Array.from(pending).find(write => write.name === target);
    if (conflict && typeof name !== "string") continue;
    if (conflict?.automatic) throw new DataFailure({ code: "invalid_input", message: "An automatic query is using that result name." });
    const claim = { name: target, automatic: typeof name !== "string" };
    pending.add(claim);
    try {
      return await database.materialise(sql, target, { ...options, createOnly: claim.automatic });
    } catch (error) {
      if (!claim.automatic || !(error instanceof ResultNameTaken)) throw error;
    } finally {
      pending.delete(claim);
    }
  }
}

export async function newCardResult(database: BotDatabase, id: string): Promise<string> {
  if (!Array.from(writes.get(database) ?? []).some(write => write.name === id)) {
    try {
      await database.resolveTable(`${DATA_RESULTS_SCHEMA}.${id}`);
    } catch (error) {
      if (error instanceof DataFailure && error.error.code === "table_not_found") return id;
      throw error;
    }
  }
  return `${id}_${randomUUID().replaceAll("-", "")}`;
}
