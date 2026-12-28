import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createDataEngine, quoteIdentifier } from "./engine.ts";
import { dataRpc, type DataRpcDeps } from "./rpc.ts";
import { DataSheetStore } from "./sheet.ts";
import { validateVegaLite } from "./vega-lite-validator.ts";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });

async function harness() {
  const dir = mkdtempSync(join(tmpdir(), "omb-result-names-"));
  const engine = createDataEngine({ dataDir: join(dir, "data"), botFolder: (id) => join(dir, id) });
  cleanup.push(async () => { await engine.closeAll(); rmSync(dir, { recursive: true, force: true }); });
  const database = await engine.forBot("bot-1");
  const reopen = () => new DataSheetStore({ botId: "bot-1", dir, dropResult: name => database.dropResult(name) });
  const sheet = reopen();
  const deps: DataRpcDeps = {
    database, sheet,
    compileChart: () => { throw new Error("not a chart request"); }, validateVegaLite,
    renderer: { svg: async () => "<svg/>", png: async () => Buffer.alloc(0) },
    exportRoots: () => [dir], signal: new AbortController().signal, assertActive: () => {},
  };
  const call = (name: string, args: Record<string, unknown>) => dataRpc({ method: "tools/call", params: { name, arguments: args } }, deps);
  const rows = async (name: string) => (await database.run(`SELECT * FROM omb_results.${quoteIdentifier(name)}`, { connection: "panel" })).rows;
  return { call, database, sheet, rows, dir, reopen, deps };
}

describe("explicit data_sql result names", () => {
  it("skips existing query results and reserves automatic names across restart", async () => {
    const { call, rows, reopen, deps, database } = await harness();
    await call("data_sql", { sql: "SELECT 11", name: "q_1" });
    expect(await call("data_sql", { sql: "SELECT 22" })).toMatchObject({ structuredContent: { table: "omb_results.q_2" } });
    await database.close();
    deps.sheet = reopen();
    expect(await call("data_sql", { sql: "SELECT 33 WHERE FALSE" })).toMatchObject({ structuredContent: { table: "omb_results.q_3", rowCount: 0 } });
    expect(await rows("q_1")).toEqual([[11]]);
    expect(await rows("q_2")).toEqual([[22]]);
    expect(reopen().nextResultName()).toBe("q_4");
  });

  it("skips an explicit query still writing its named result", async () => {
    const { call, rows, database } = await harness();
    const create = database.materialise.bind(database);
    let release!: () => void, started!: () => void;
    const running = new Promise<void>(resolve => { started = resolve; });
    const pause = new Promise<void>(resolve => { release = resolve; });
    database.materialise = async (sql, name, options) => {
      if (sql === "SELECT 11") { started(); await pause; }
      return create(sql, name, options);
    };
    const named = call("data_sql", { sql: "SELECT 11", name: "q_1" });
    await running;
    try {
      expect(await call("data_sql", { sql: "SELECT 22" })).toMatchObject({ structuredContent: { table: "omb_results.q_2" } });
    } finally { release(); await named; }
    expect(await rows("q_1")).toEqual([[11]]);
    expect(await rows("q_2")).toEqual([[22]]);
  });

  it.each(["edit", "remove"])("preserves the old result when metadata cannot commit a card %s", async operation => {
    const { call, sheet, rows, dir, reopen } = await harness();
    await call("data_show", { kind: "table", sql: "SELECT 66" });
    const original = structuredClone(sheet.card("c_1")!);
    const file = join(dir, "sheet.json");
    renameSync(file, file + ".old");
    mkdirSync(file);
    try {
      if (operation === "remove") await expect(sheet.removeCard("c_1")).rejects.toThrow();
      else expect(await call("data_show", { id: "c_1", sql: "SELECT 77" })).toMatchObject({
        isError: true, structuredContent: { code: "sql_error", sql: "SELECT 77", message: expect.stringContaining("sheet.json") },
      });
    } finally {
      rmSync(file, { recursive: true });
      renameSync(file + ".old", file);
    }
    expect(sheet.card("c_1")).toEqual(original);
    await sheet.addCard({ kind: "text", title: "New", by: "person" });
    expect(reopen().card("c_1")).toEqual(original);
    expect(await rows(original.result!)).toEqual([[66]]);
  });

  it("keeps a named result when the next card has the same id", async () => {
    const { call, sheet, rows } = await harness();
    await call("data_sql", { sql: "SELECT 11 AS value", name: "C_1" });
    expect(await call("data_show", { kind: "table", sql: "SELECT 22 AS value" })).not.toHaveProperty("isError");
    const result = sheet.card("c_1")!.result!;
    expect(await rows("c_1")).toEqual([[11]]);
    expect(await rows(result)).toEqual([[22]]);
    expect(await call("data_sql", { sql: "SELECT 33 AS value", name: "c_1" })).not.toHaveProperty("isError");
    expect(await rows("c_1")).toEqual([[33]]);
    expect(await rows(result)).toEqual([[22]]);
  });

  it("reserves a named result while its query is waiting to write", async () => {
    const { call, database, sheet, rows } = await harness();
    const materialise = database.materialise.bind(database);
    let reached!: () => void, release!: () => void;
    const pending = new Promise<void>(resolve => { reached = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    database.materialise = async (sql, name, options) => {
      if (sql === "SELECT 11 AS value") { reached(); await resume; }
      return materialise(sql, name, options);
    };
    const query = call("data_sql", { sql: "SELECT 11 AS value", name: "c_1" });
    await pending;
    try {
      expect(await call("data_show", { kind: "table", sql: "SELECT 22 AS value" })).not.toHaveProperty("isError");
    } finally {
      release();
      await query;
    }
    expect(await rows("c_1")).toEqual([[11]]);
    expect(await rows(sheet.card("c_1")!.result!)).toEqual([[22]]);
  });

  it("does not drop a named result on first chart validation failure", async () => {
    const { call, rows } = await harness();
    await call("data_sql", { sql: "SELECT 11 AS value", name: "c_1" });
    const failed = await call("data_show", {
      kind: "chart", sql: "SELECT 22 AS value", vegaLite: { mark: "bar", usermeta: { embedOptions: { actions: true } } },
    });
    expect(failed).toMatchObject({ isError: true, structuredContent: { code: "spec_invalid" } });
    expect(await rows("c_1")).toEqual([[11]]);
  });

  it("does not replace a displayed card's backing table through the name option", async () => {
    const { call, sheet, rows } = await harness();
    await call("data_show", { kind: "table", sql: "SELECT 11 AS value" });
    const card = sheet.card("c_1")!;
    const refused = await call("data_sql", { sql: "SELECT 22 AS value", name: "C_1" });
    expect(await rows(card.result!)).toEqual([[11]]);
    expect(refused).toMatchObject({ isError: true, structuredContent: { code: "invalid_input" } });
    expect(sheet.card(card.id)).toEqual(card);
  });

  it("protects the replacement table of an edited card as well as its original name", async () => {
    const { call, sheet, rows } = await harness();
    await call("data_show", { kind: "table", sql: "SELECT 1 AS value" });
    await call("data_show", { id: "c_1", sql: "SELECT 11 AS value" });
    const resultName = sheet.card("c_1")!.result!;
    const refused = await call("data_sql", { sql: "SELECT 22 AS value", name: resultName });
    expect(await rows(resultName)).toEqual([[11]]);
    expect(refused).toMatchObject({ isError: true, structuredContent: { code: "invalid_input" } });
  });

  it("keeps a first result intact while its card is still becoming ready", async () => {
    const { call, database, sheet, rows } = await harness();
    const materialise = database.materialise.bind(database);
    let reached!: () => void, release!: () => void, held = false;
    const created = new Promise<void>((resolve) => { reached = resolve; });
    const continueReady = new Promise<void>((resolve) => { release = resolve; });
    database.materialise = async (sql, name, options) => {
      const result = await materialise(sql, name, options);
      if (name === "c_1" && !held) { held = true; reached(); await continueReady; }
      return result;
    };
    const showing = call("data_show", { kind: "table", sql: "SELECT 11 AS value" });
    await created;
    let refused;
    try { refused = await call("data_sql", { sql: "SELECT 22 AS value", name: "c_1" }); }
    finally { release(); }
    expect(await showing).not.toHaveProperty("isError");
    expect(await rows("c_1")).toEqual([[11]]);
    expect(refused).toMatchObject({ isError: true, structuredContent: { code: "invalid_input" } });
    expect(sheet.card("c_1")).toMatchObject({ status: "ready", sql: "SELECT 11 AS value" });
  });

  it.each(["q_1", "c_1"])("keeps an existing unowned named result %s replaceable", async (name) => {
    const { call, rows } = await harness();
    expect(await call("data_sql", { sql: "SELECT 11 AS value", name })).not.toHaveProperty("isError");
    expect(await call("data_sql", { sql: "SELECT 22 AS value", name })).not.toHaveProperty("isError");
    expect(await rows(name)).toEqual([[22]]);
  });

  it("keeps ordinary named results replaceable and automatic allocations available", async () => {
    const { call, rows } = await harness();
    for (const name of ["totals", "q_summary", "c_sales"]) {
      expect(await call("data_sql", { sql: "SELECT 11 AS value", name })).not.toHaveProperty("isError");
      expect(await call("data_sql", { sql: "SELECT 22 AS value", name })).not.toHaveProperty("isError");
      expect(await rows(name)).toEqual([[22]]);
    }
    expect(await call("data_sql", { sql: "SELECT 1" })).toMatchObject({ structuredContent: { table: "omb_results.q_1" } });
  });
});
