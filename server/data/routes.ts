// Every error is `{ error: DataError }`.
import type { ServerResponse } from "node:http";
import { z } from "zod";

import { DATA_LIMITS, type DataError, type DataErrorCode } from "../../shared/data-surface.ts";
import { dataPreviewInput } from "../../shared/data-preview.ts";
import { PASS, type RouteContext, type RouteHandler } from "../routes/table.ts";
import { savedSheet } from "./saved-sheet.ts";
import type { DataPreviewBridge } from "./preview.ts";
import type { DataSheetRegistry } from "./sheet.ts";
import { cancelCardRun, exportData, renderCard, resultRelation, showCard, toDataError, type DataContext } from "./tools.ts";
import { DataFailure, type ChartCompiler, type ChartRenderer, type DataEngine, type VegaLiteValidator } from "./types.ts";

export interface DataRouteDeps {
  bot(id: string): { id: string; cwd?: string } | null | undefined;
  engine: Pick<DataEngine, "unavailable" | "forBot" | "metadataOnly">;
  preview?: DataPreviewBridge;
  sheets: Pick<DataSheetRegistry, "for">;
  compileChart: ChartCompiler;
  validateVegaLite: VegaLiteValidator;
  renderer: ChartRenderer;
  exportRoots(bot: { id: string; cwd?: string }): string[];
}

const ROUTE = /^\/api\/bots\/([\w-]+)\/data(?:\/(.+))?$/;
const CARD_ID = /^c_\d+$/;
const identifier = z.string().min(1).max(300);
const cardId = z.string().regex(CARD_ID);
const chartSpec = z.object({
  type: z.enum(["bar", "line", "area", "scatter", "histogram", "pie", "heatmap"]),
  x: z.string().max(200),
  y: z.string().max(200).optional(),
  color: z.string().max(200).optional(),
  agg: z.enum(["count", "sum", "avg", "min", "max", "median"]).optional(),
  sort: z.enum(["x", "-x", "y", "-y"]).optional(),
  limit: z.number().int().min(1).max(1000).optional(),
  stack: z.boolean().optional(),
  timeUnit: z.enum(["hour", "day", "week", "month", "quarter", "year"]).optional(),
  bins: z.number().int().min(2).max(500).optional(),
  size: z.string().max(200).optional(),
}).strict();
const pageBody = z.object({
  table: identifier.optional(),
  cardId: cardId.optional(),
  offset: z.number().int().min(0),
  limit: z.number().int().min(1).max(DATA_LIMITS.pageSize),
  sort: z.object({ column: z.string().max(300), direction: z.enum(["asc", "desc"]) }).strict().optional(),
  filter: z.string().max(200).optional(),
  filterColumn: identifier.optional(),
}).strict();
const runBody = z.object({
  sql: z.string().max(100_000),
  cardId: cardId.optional(),
  title: z.string().max(200).optional(),
  chart: chartSpec.optional(),
  vegaLite: z.record(z.string(), z.unknown()).optional(),
  live: z.boolean().optional(),
}).strict();
const cancelBody = z.object({ cardId }).strict();
const cardPatch = z.object({ title: z.string().min(1).max(200).optional(), pinned: z.boolean().optional() }).strict();
const exportBody = z.object({
  cardId: cardId.optional(),
  table: identifier.optional(),
  format: z.enum(["csv", "parquet", "xlsx", "png", "svg"]),
}).strict();

export function dataErrorStatus(code: DataErrorCode): number {
  switch (code) {
    case "invalid_input": return 400;
    case "card_not_found": case "table_not_found": case "source_not_found": return 404;
    case "write_refused": case "cancelled": return 409;
    case "engine_unavailable": case "timeout": return 503;
    default: return 422;
  }
}

export function createDataRoutes(deps: DataRouteDeps): RouteHandler {
  const replyError = (ctx: RouteContext, error: DataError) => ctx.json(ctx.res, dataErrorStatus(error.code), { error });
  const invalid = (message: string): DataError => ({ code: "invalid_input", message });

  /** Undefined means a 400 was already sent. */
  async function body<T>(ctx: RouteContext, schema: z.ZodType<T>): Promise<T | undefined> {
    let raw: unknown;
    try {
      raw = await ctx.readBody(ctx.req, 256_000);
    } catch (error) {
      replyError(ctx, invalid((error as Error).message || "The request body is not JSON."));
      return undefined;
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      replyError(ctx, invalid(parsed.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ")));
      return undefined;
    }
    return parsed.data;
  }

  return async (ctx) => {
    const match = ROUTE.exec(ctx.path);
    if (!match) return PASS;
    const { res, method } = ctx;
    res.setHeader("cache-control", "no-store");
    const bot = deps.bot(match[1]!);
    if (!bot) return replyError(ctx, { code: "source_not_found", message: "no such bot" });
    const rest = match[2] ?? "";
    const laptopPreviews = () => deps.preview?.choices(ctx.auth, bot.id) ?? [];
    if (rest === "laptop-preview" && method === "POST") {
      if (!deps.preview) return replyError(ctx, { code: "engine_unavailable", message: "Laptop Data preview is unavailable" });
      const input = await body(ctx, dataPreviewInput);
      if (!input) return;
      if (input.botId !== bot.id) return replyError(ctx, invalid("The preview bot does not match this route."));
      const abort = new AbortController();
      res.once("close", () => { if (!res.writableEnded) abort.abort(); });
      try { return ctx.json(res, 200, await deps.preview.run(ctx.auth, input, abort.signal)); }
      catch { return replyError(ctx, { code: "engine_unavailable", message: "Laptop Data preview is unavailable" }); }
    }
    const unavailable = deps.engine.unavailable();
    if (unavailable !== null && deps.engine.metadataOnly && !match[2] && method === "GET") {
      const sheet = savedSheet(deps.sheets.for(bot.id).sheet(), unavailable);
      return ctx.json(res, 200, { sheet, tables: [], executionAvailable: false, laptopPreviews: laptopPreviews() });
    }
    if (unavailable !== null) return replyError(ctx, { code: "engine_unavailable", message: unavailable });
    const [head, second, third] = rest.split("/");
    const abort = new AbortController();
    res.once("close", () => { if (!res.writableEnded) abort.abort(); });
    const database = await deps.engine.forBot(bot.id);
    const sheet = deps.sheets.for(bot.id);
    const context: DataContext = {
      database, sheet, compileChart: deps.compileChart, validateVegaLite: deps.validateVegaLite, renderer: deps.renderer,
      exportRoots: () => deps.exportRoots(bot), signal: abort.signal, connection: "panel", by: "person",
    };
    try {
      if (rest === "" && method === "GET") {
        return ctx.json(res, 200, { sheet: sheet.sheet(), tables: await database.listTables(), laptopPreviews: laptopPreviews() });
      }
      if (rest === "page" && method === "POST") {
        const input = await body(ctx, pageBody);
        if (!input) return;
        if (Boolean(input.table) === Boolean(input.cardId)) return replyError(ctx, invalid("Give exactly one of table or cardId."));
        let target: string;
        if (input.cardId) {
          const card = sheet.card(input.cardId);
          if (!card) return replyError(ctx, { code: "card_not_found", message: `No card ${input.cardId} on the sheet.` });
          if (!card.result) return replyError(ctx, invalid(`${card.id} has no result to page${card.error ? `: ${card.error.message}` : "."}`));
          target = resultRelation(card.result);
        } else {
          target = await database.resolveTable(input.table!);
        }
        return ctx.json(res, 200, await database.page(target, { offset: input.offset, limit: input.limit, sort: input.sort, filter: input.filter, filterColumn: input.filterColumn, signal: abort.signal }));
      }
      if (rest === "run" && method === "POST") {
        const input = await body(ctx, runBody);
        if (!input) return;
        const existing = input.cardId ? sheet.card(input.cardId) : undefined;
        const kind = input.chart || input.vegaLite || existing?.chart || existing?.vegaLite ? "chart" : "table";
        const result = await showCard(context, { id: input.cardId, title: input.title, sql: input.sql, kind, chart: input.chart, vegaLite: input.vegaLite, live: input.live });
        return ctx.json(res, 200, { card: sheet.card(result.id), result });
      }
      if (rest === "cancel" && method === "POST") {
        const input = await body(ctx, cancelBody);
        if (!input) return;
        const card = sheet.card(input.cardId);
        if (!card) return replyError(ctx, { code: "card_not_found", message: `No card ${input.cardId} on the sheet.` });
        cancelCardRun(sheet, card.id);
        const cancelled = card.status === "running"
          ? sheet.updateCard(card.id, { status: "failed", error: { code: "cancelled", message: "Cancelled from the Data tab." } })
          : card;
        return ctx.json(res, 200, { card: cancelled });
      }
      if (head === "cards" && second && CARD_ID.test(second)) {
        const card = sheet.card(second);
        if (!card) return replyError(ctx, { code: "card_not_found", message: `No card ${second} on the sheet.` });
        if (!third && method === "PATCH") {
          const patch = await body(ctx, cardPatch);
          if (!patch) return;
          return ctx.json(res, 200, { card: sheet.updateCard(card.id, patch) });
        }
        if (!third && method === "DELETE") {
          cancelCardRun(sheet, card.id);
          await sheet.removeCard(card.id);
          return ctx.json(res, 200, { ok: true });
        }
        if (third === "image" && method === "GET") {
          const query = ctx.url.searchParams;
          const format = query.get("format") === "svg" ? "svg" : "png";
          const width = Number(query.get("width"));
          const scale = Number(query.get("scale"));
          const image = await renderCard(context, card, format, {
            theme: query.get("theme") === "dark" ? "dark" : "light",
            width: Number.isFinite(width) && width >= 100 && width <= 4000 ? Math.trunc(width) : undefined,
            scale: Number.isFinite(scale) && scale >= 1 && scale <= 4 ? scale : undefined,
          });
          return sendImage(res, format, image);
        }
      }
      if (head === "tables" && second && third === "stats" && method === "GET") {
        const table = await database.resolveTable(decodeURIComponent(second));
        return ctx.json(res, 200, await database.stats(table, { signal: abort.signal }));
      }
      if (head === "tables" && second && third === "histogram" && method === "GET") {
        const column = ctx.url.searchParams.get("column");
        if (!column) return replyError(ctx, invalid("column is required."));
        const bins = Number(ctx.url.searchParams.get("bins"));
        const table = await database.resolveTable(decodeURIComponent(second));
        return ctx.json(res, 200, await database.histogram(table, column, { bins: Number.isInteger(bins) && bins >= 2 && bins <= 200 ? bins : undefined, signal: abort.signal }));
      }
      if (rest === "export" && method === "POST") {
        const input = await body(ctx, exportBody);
        if (!input) return;
        return ctx.json(res, 200, await exportData(context, { id: input.cardId, table: input.table, format: input.format }));
      }
      return replyError(ctx, { code: "invalid_input", message: `No ${method} ${ctx.path} route.` });
    } catch (error) {
      if (error instanceof DataFailure || abort.signal.aborted) return replyError(ctx, toDataError(error, undefined, abort.signal));
      throw error;
    }
  };
}

function sendImage(res: ServerResponse, format: "png" | "svg", image: string | Buffer): void {
  const bytes = typeof image === "string" ? Buffer.from(image, "utf8") : image;
  res.writeHead(200, { "content-type": format === "svg" ? "image/svg+xml; charset=utf-8" : "image/png", "content-length": bytes.length });
  res.end(bytes);
}
