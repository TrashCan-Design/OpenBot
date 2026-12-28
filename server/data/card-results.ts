import { randomUUID } from "node:crypto";

import { DATA_RESULTS_SCHEMA } from "../../shared/data-surface.ts";
import { DataFailure, type BotDatabase, type RunOptions } from "./types.ts";

const writes = new WeakMap<BotDatabase, Set<{ name: string }>>();

export async function materialiseQuery(database: BotDatabase, sql: string, name: string, options: RunOptions) {
  if (!/^c_\d+$/.test(name)) return database.materialise(sql, name, options);
  const pending = writes.get(database) ?? new Set<{ name: string }>();
  writes.set(database, pending);
  const claim = { name };
  pending.add(claim);
  try {
    return await database.materialise(sql, name, options);
  } finally {
    pending.delete(claim);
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
