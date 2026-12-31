import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { DATA_DB_FILE } from "./engine.ts";
import { createDataPreview } from "./preview.ts";
import { FakeDataDatabase } from "../testing/fake-data-database.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function previewFixture() {
  const dir = mkdtempSync(join(tmpdir(), "omb-data-preview-"));
  dirs.push(dir);
  writeFileSync(join(dir, DATA_DB_FILE), "fixture");
  const database = new FakeDataDatabase("bot-1");
  database.tables.set("orders", { columns: [{ name: "id", type: "INTEGER" }], rows: [[1], [2]] });
  const preview = createDataPreview({ bots: () => [{ id: "bot-1", name: "Orders" }], folder: () => dir,
    engine: { unavailable: () => null, forBot: async () => database } });
  return { preview, database, dir };
}

describe("local Data preview", () => {
  it("lists only an existing bot database and reads a named table without SQL input", async () => {
    const { preview, database } = previewFixture();
    const [choice] = preview.choices();
    expect(choice).toMatchObject({ botId: "bot-1", label: "Orders" });
    const catalog = await preview.run({ botId: "bot-1", target: choice!.target }, new AbortController().signal);
    expect(catalog.tables).toMatchObject([{ name: "orders", rowCount: 2 }]);
    expect(catalog.page).toBeUndefined();
    const page = await preview.run({ botId: "bot-1", target: choice!.target, table: "orders" }, new AbortController().signal);
    expect(page.page?.rows).toEqual([[1], [2]]);
    expect(database.calls.some(call => call.method === "run")).toBe(false);
  });

  it("rejects stale targets, missing tables and revoked local files", async () => {
    const { preview, dir } = previewFixture();
    const [choice] = preview.choices();
    await expect(preview.run({ botId: "bot-1", target: "0".repeat(64) }, new AbortController().signal)).rejects.toThrow();
    await expect(preview.run({ botId: "bot-1", target: choice!.target, table: "missing" }, new AbortController().signal)).rejects.toThrow();
    rmSync(join(dir, DATA_DB_FILE));
    expect(preview.choices()).toEqual([]);
    await expect(preview.run({ botId: "bot-1", target: choice!.target }, new AbortController().signal)).rejects.toThrow();
  });
});
