import { expect, it } from "vitest";
import { compactWindow } from "./browser-compact.ts";
import { BrowserObservations } from "./browser-observations.ts";
import type { createSharedBrowser } from "./shared-vps-browser.ts";

const elements = Array.from({ length: 40 }, (_, i) => ({
  role: "button", label: "Option " + i, enabled: true, element_index: i, element_token: "token-" + i, in_web_content: true,
}));
const state = { window_id: 3, pid: 2, window_title: "Choices", elements, tree_markdown: elements.map(e => e.label).join("\n") };
const text = JSON.stringify(state);
const result = { content: [{ type: "text", text }] };
it("reduces repetitive window results without losing the current controls or touching explicit screenshots", () => {
  const compact = compactWindow(result) as typeof result;
  const output = compact.content[0]!.text;
  expect(output.length).toBeLessThan(text.length * 0.65);
  expect(output).toContain('"token-39"');
  expect(output).toContain('"Choices"');
  const image = { content: [...result.content, { type: "image", data: "fixture" }] };
  expect(compactWindow(image)).toBe(image);
});
it("admits only enabled foreground controls from the current window read", () => {
  const browser = { targets: () => true } as unknown as ReturnType<typeof createSharedBrowser>;
  const observations = new BrowserObservations();
  const args = { element_token: "token-3", delivery_mode: "foreground" };
  observations.prepare(browser, "owner", 1);
  observations.inspect(result, 1);
  expect(observations.permits(browser, "click", args)).toBe(true);
  expect(observations.permits(browser, "click", { ...args, element_token: "other" })).toBe(false);
  expect(observations.permitsElement("click", args, 2)).toBe(false);
  observations.inspect({ content: [...result.content, { type: "image", data: "fixture" }] }, 1);
  expect(observations.permits(browser, "click", { ...args, x: 10, y: 15 })).toBe(false);
  observations.dispatch("click", args);
  expect(observations.permits(browser, "click", args)).toBe(false);
});

it("keeps labels and token references on the default Cua markdown path", () => {
  const tree_markdown = Array.from({ length: 80 }, (_, i) => "            - [" + i + "] button Submit " + i).join("\n");
  const page = { content: [{ type: "text", text: "snapshot_id=s00000001\n" + tree_markdown }], structuredContent: { tree_markdown, snapshot_id: "s00000001" } };
  const output = compactWindow(page) as typeof page;
  expect(output.content[0]!.text.length).toBeLessThan(tree_markdown.length);
  expect(output.content[0]!.text).toContain("[79] button Submit 79");
});

it("retains sparse control state and avoids expanding unbounded column sets", () => {
  const rich = elements.map((e, i) => i === 39 ? { ...e, visible: false, checked: true, description: "Save draft" } : e);
  const input = (items: object[]) => ({ content: [{ type: "text", text: JSON.stringify({ ...state, elements: items }) }] });
  const page = input(rich);
  const output = (compactWindow(page) as typeof page).content[0]!.text;
  expect(output.length).toBeLessThan(page.content[0]!.text.length);
  const [columns, ...rows] = output.split("\n").slice(1 + elements.length).map(line => JSON.parse(line));
  expect(columns).not.toContain("parent_index");
  expect(Object.fromEntries(columns.map((key: string, i: number) => [key, rows.at(-1)[i]]))).toEqual(rich.at(-1));
  const wide = input(elements.map((e, i) => ({ ...e, ["field" + i]: true })));
  expect(compactWindow(wide)).toBe(wide);
});

it("keeps adjacent levels distinct on the markdown path", () => {
  const tree_markdown = ("   - [1] group\n    - [2] button\n").repeat(100);
  const page = { content: [{ type: "text", text: tree_markdown }], structuredContent: { tree_markdown } };
  const [parent, child] = (compactWindow(page) as typeof page).content[0]!.text.split("\n");
  expect(child!.indexOf("-")).toBeGreaterThan(parent!.indexOf("-"));
});

it("uses the latest structured controls over stale, hidden or disabled markdown targets", () => {
  const browser = { targets: () => true } as unknown as ReturnType<typeof createSharedBrowser>;
  const observations = new BrowserObservations();
  observations.prepare(browser, "owner", 1);
  const permits = (element_token: string) => observations.permits(browser, "click", { element_token, delivery_mode: "foreground" });
  const snapshot_id = "s00000001";
  const tree_markdown = "- [1] Hidden\n- [2] Disabled\n- [3] Continue";
  observations.inspect({ structuredContent: { snapshot_id, tree_markdown } }, 1);
  expect(permits(snapshot_id + ":1")).toBe(true);
  observations.inspect({ structuredContent: { snapshot_id, tree_markdown, elements: [
    { element_token: snapshot_id + ":1", visible: false },
    { element_token: snapshot_id + ":2", enabled: false },
    { element_token: snapshot_id + ":3", enabled: true },
  ] } }, 1);
  expect(permits(snapshot_id + ":1")).toBe(false);
  expect(permits(snapshot_id + ":2")).toBe(false);
  expect(permits(snapshot_id + ":3")).toBe(true);
  observations.inspect(result, 1);
  expect(permits(snapshot_id + ":3")).toBe(false);
});
