import { createHash } from "node:crypto";
import { z } from "zod";
import type { WorkerModel } from "../../shared/execution-worker.ts";
import { allowsTool, parseToolScope, type ToolScope } from "../../shared/tool-scope.ts";

export const DATA_DESCRIBE = "data_describe";
export const DATA_SELECTOR = "mcp:data:" + DATA_DESCRIBE;
export const DATA_ROWS = "data_rows";
export const ROW_SELECTOR = "mcp:data:" + DATA_ROWS;
const target = z.string().min(1).max(300);
const describeArgs = z.object({ target: target.optional() }).strict();
const rowArgs = z.object({ target, offset: z.number().int().min(0).max(1_000_000) }).strict();

export function dataArguments(name: string, args: unknown, paging: boolean) {
  if (name === DATA_DESCRIBE) return describeArgs.safeParse(args).data;
  if (name === DATA_ROWS && paging) return rowArgs.safeParse(args).data;
}

export function laptopDataScope(scope: unknown) {
  const parsed = parseToolScope(scope);
  if (!parsed.ok || !parsed.scope?.allow?.includes(DATA_SELECTOR)) return false;
  const selection = parsed.scope;
  return selection.allow!.every(selector => [DATA_SELECTOR, ROW_SELECTOR].includes(selector) &&
    allowsTool(selection, { kind: "mcp", server: "data", name: selector.slice("mcp:data:".length) }));
}

export function laptopDataTarget(bot: { id: string; toolScope?: ToolScope; computer?: string }, model: WorkerModel) {
  if (bot.computer !== "off" || !laptopDataScope(bot.toolScope)) return;
  const selectors = bot.toolScope?.allow?.includes(ROW_SELECTOR) ? [DATA_SELECTOR, ROW_SELECTOR] : [DATA_SELECTOR];
  return createHash("sha256").update(JSON.stringify([...selectors, bot.id, model.instanceId, model.driverKind, model.model])).digest("hex");
}
