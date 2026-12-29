// @vitest-environment happy-dom
import { createElement } from "react";
import { act } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";

const fixture = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/state/store", () => ({ api: fixture.api }));
import { LaptopDataPreview } from "./LaptopDataPreview";

const choice = { target: "a".repeat(64), label: "Local Orders" };
const catalog = { tables: [{ name: "orders", rowCount: 2, columns: [{ name: "id", type: "INTEGER" }] }] };
const page = { ...catalog, page: { columns: catalog.tables[0]!.columns, rows: [[1], [2]], rowCount: 2, offset: 0 } };
const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setTimeout(resolve, 0)); };

afterEach(() => {
  flushSync(() => root.render(null));
  fixture.api.mockReset();
});

it("shows only a granted local catalog and hides rows on disconnect", async () => {
  setLocale("en");
  fixture.api.mockImplementation((_path, init: RequestInit) =>
    Promise.resolve(JSON.parse(String(init.body)).table ? page : catalog));
  flushSync(() => root.render(createElement(LaptopDataPreview, { botId: "bot-1", choices: [choice], connected: true })));
  flushSync(() => host.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());
  await act(settle);
  const dialog = document.querySelector<HTMLElement>('[data-testid="laptop-data-preview"]')!;
  expect(dialog.textContent).toContain("orders");
  flushSync(() => dialog.querySelector<HTMLButtonElement>('nav button')!.click());
  await act(settle);
  expect(dialog.textContent).toContain("2 rows");
  expect(fixture.api.mock.calls.map(([path, init]) => [path, JSON.parse(init.body)])).toEqual([
    ["/api/bots/bot-1/data/laptop-preview", { botId: "bot-1", target: choice.target }],
    ["/api/bots/bot-1/data/laptop-preview", { botId: "bot-1", target: choice.target, table: "orders", offset: 0 }],
  ]);
  flushSync(() => root.render(createElement(LaptopDataPreview, { botId: "bot-1", choices: [choice], connected: false })));
  expect(document.querySelector('[data-testid="laptop-data-preview"]')).toBeNull();
});
