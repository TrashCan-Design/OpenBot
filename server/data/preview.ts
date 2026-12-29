import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { dataPreviewResult, type DataPreviewChoice, type DataPreviewInput, type DataPreviewResult } from "../../shared/data-preview.ts";
import { botFolder } from "../bot-folder.ts";
import type { RequestAuth } from "../request-auth.ts";
import { dataEngine, DATA_DB_FILE } from "./engine.ts";
import type { DataEngine } from "./types.ts";

export interface DataPreviewBridge {
  choices(auth: RequestAuth, botId: string): Array<Pick<DataPreviewChoice, "target" | "label">>;
  run(auth: RequestAuth, input: DataPreviewInput, signal: AbortSignal): Promise<DataPreviewResult>;
}

export function createDataPreview(deps: {
  bots(): Array<{ id: string; name?: string }>;
  engine?: Pick<DataEngine, "forBot" | "unavailable">;
  folder?: (botId: string) => string;
}) {
  const engine = deps.engine ?? dataEngine;
  const folder = deps.folder ?? botFolder;
  const choices = (): DataPreviewChoice[] => deps.bots().flatMap(bot => {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(bot.id)) return [];
    try {
      const file = join(folder(bot.id), DATA_DB_FILE);
      const stat = lstatSync(file);
      if (!stat.isFile()) return [];
      const path = realpathSync(file);
      const target = createHash("sha256").update(bot.id).update("\0").update(path).update("\0")
        .update(`${stat.dev}:${stat.ino}`).digest("hex");
      return [{ botId: bot.id, target, label: (bot.name?.trim() || bot.id).slice(0, 256) }];
    } catch { return []; }
  }).slice(0, 32);

  return {
    choices,
    async run(input: DataPreviewInput, signal: AbortSignal): Promise<DataPreviewResult> {
      signal.throwIfAborted();
      const offered = choices().some(choice => choice.botId === input.botId && choice.target === input.target);
      if (!offered || engine.unavailable()) throw new Error("Local Data preview is unavailable");
      const database = await engine.forBot(input.botId);
      const all = await database.listTables();
      const table = input.table && all.find(entry => entry.name === input.table);
      if (input.table && !table) throw new Error("Local Data table is unavailable");
      const columns = (items: typeof all[number]["columns"]) => items.slice(0, 32).map(({ name, type }) => ({ name, type }));
      const tables = all.slice(0, 32).map(entry => ({ name: entry.name, rowCount: entry.rowCount, columns: columns(entry.columns) }));
      const page = table ? await database.page(await database.resolveTable(table.name), {
        offset: input.offset ?? 0, limit: 20, signal,
      }) : undefined;
      signal.throwIfAborted();
      if (!choices().some(choice => choice.botId === input.botId && choice.target === input.target)) {
        throw new Error("Local Data preview changed");
      }
      const result = dataPreviewResult.parse({ tables, ...(page ? { page: {
        ...page, columns: columns(page.columns), rows: page.rows.map(row => row.slice(0, 32)),
      } } : {}) });
      if (Buffer.byteLength(JSON.stringify(result)) > 110_000) throw new Error("Local Data preview is too large");
      return result;
    },
  };
}
