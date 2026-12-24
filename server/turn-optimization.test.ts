import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { TurnOptimization } from "./turn-optimization.ts";
import { ToolResults } from "./tool-results.ts";
import { imageSafeText } from "./image-text.ts";
import { syncCodexInstructions } from "./drivers/codex-instructions.ts";
import { splitSessionPrompt } from "./drivers/prompt-split.ts";

const owner = { botId: "test", threadId: "chat", generation: "a" };
function options(plan = "target", expandable = true) {
  const memory = "private user notes ".repeat(80);
  const sections = [{ id: "memory", text: memory }, { id: "plan", text: plan }].map(p => ({ ...p, label: p.id, bytes: p.text.length }));
  return new TurnOptimization("a", { sections, stable: "fixed", volatile: memory + plan }, expandable);
}
const request = { method: "tools/call", params: { name: "agent_browser_snapshot" } };
const png = "iVBORw0KGgo" + "A".repeat(40_153);
const body = (text: string) => ({ result: { content: [{ type: "text", text }] } });
const page = "heading\n" + "a".repeat(5000) + "\nCourses and links\nFee 1";

it("keeps images typed, strips image text before truncation and records sizes without content", () => {
  const o = options();
  const image = { type: "image", mimeType: "image/png", data: png };
  const result = { content: [image, { type: "text", text: "before " + JSON.stringify(image) + " after" }], structuredContent: { url: "data:image/png;base64," + png } };
  const out = o.response(owner, request, { result }, new ToolResults()) as { result: typeof result };
  expect(out.result.content[0]).toBe(image);
  expect(out.result.content[1]).toMatchObject({ text: expect.stringMatching(/before .*omitted.* after/) });
  expect(out.result.structuredContent.url).not.toContain("iVBOR");
  expect(o.usage().optimization.results).toMatchObject({ imageBlocks: 1, imageTextRemoved: 2 });
  expect(JSON.stringify(o.usage())).not.toMatch(/private user notes|iVBOR|target/);
  expect(imageSafeText("X".repeat(30_000))).toHaveLength(30_000);
});

it("provides scoped, searchable detail and reports only exact repeats and reliable line changes", () => {
  const o = options(), results = new ToolResults();
  const read = (text: string) => (o.response(owner, request, body(text), results) as ReturnType<typeof body>).result.content[0]!.text;
  const first = read(page);
  expect(first.length).toBeLessThan(page.length);
  const id = first.match(/r-[0-9a-f-]{36}/)![0];
  expect(results.read(owner, id, 0, "Courses")?.text).toContain("Courses and links");
  expect(results.read(owner, id, 0)?.text).toBe(page);
  expect(results.read({ ...owner, generation: "other" }, id, 0)).toBeNull();
  expect(results.read({ ...owner, botId: "other" }, id, 0)).toBeNull();
  expect(read(page)).toContain("Unchanged");
  expect(read(page.replace("Fee 1", "Fee 2"))).toContain("4: Fee 2");
  const failed = { result: { ...body(page).result, isError: true } };
  expect(o.response(owner, request, failed, results)).toEqual(failed);
  expect(read(page)).toEqual(expect.stringContaining("heading"));
  expect(options("test", false).response(owner, request, body(page), results)).toEqual(body(page));
});

it("uses section receipts only after Codex accepts the prompt and only for safe changes", async () => {
  const key = randomUUID();
  const sync = (opt: TurnOptimization, resume: boolean, mention = false) => syncCodexInstructions(key, "session", "fixed",
    opt.volatileParts.map(p => p.text).join(""), resume, async () => undefined, mention, opt);
  const first = await sync(options(), false);
  expect((await sync(options("new"), true)).patch).toBeUndefined();
  first.commitVolatile?.();
  expect((await sync(options(), true)).deliverVolatile).toBe(false);
  const next = await sync(options("new"), true);
  expect(next.patch).toContain("[plan] new");
  expect(next.patch).not.toContain("private user notes");
  expect((await sync(options("new"), true, true)).patch).toBeUndefined();
  const policy = options();
  policy.volatileParts[0]!.text = "changed";
  expect((await sync(policy, true)).patch).toBeUndefined();
});

it("re-anchors complete ACP context and clears removed sections", () => {
  const split = (o: TurnOptimization, previous: ReturnType<typeof splitSessionPrompt>["receipt"] | null, anchor = 0) =>
    splitSessionPrompt("stable", o.volatileParts.map(p => p.text).join(""), previous, "full instructions", "hello", false, anchor, o);
  const fresh = split(options(), null);
  expect(fresh.text).toContain("full instructions");
  const next = split(options("next"), fresh.receipt);
  expect(next.text).toContain("[plan] next");
  expect(split(options("again"), next.receipt, 1).text).toContain("full instructions");
  const cleared = options();
  cleared.volatileParts.splice(0);
  expect(split(cleared, next.receipt).text).toContain("cleared");
});

it("pages only scoped external snapshots and invalidates changes after a visual read", () => {
  const results = new ToolResults();
  const o = new TurnOptimization("a", { sections: [], stable: "", volatile: "" }, true, undefined, { owner, results });
  const read = (canRead: boolean) => (o.external("playwright", "browser_snapshot", {}, body(page).result, canRead) as ReturnType<typeof body>["result"]).content[0]!.text;
  expect(read(false)).toBe(page);
  expect(read(true)).toContain("tool_result_read");
  expect(read(true)).toContain("Unchanged");
  const mixed = { content: [{ type: "image", data: png }, ...body(page).result.content] };
  expect(o.external("playwright", "browser_snapshot", {}, mixed, true)).toEqual(mixed);
  expect(read(true)).toContain("heading");
  expect(o.external("other", "browser_snapshot", {}, body(page).result, true)).toEqual(body(page).result);
});

it("compares only consecutive observations of the same target with the same arguments", () => {
  const o = options(), results = new ToolResults();
  const read = (selector: string, text = page) => {
    const req = { ...request, params: { ...request.params, arguments: { selector } } };
    return (o.response(owner, req, body(text), results) as ReturnType<typeof body>).result.content[0]!.text;
  };
  expect(read("a")).toContain("heading");
  expect(read("b")).toContain("heading");
  expect(read("a", page.replace("Fee 1", "Fee 2"))).toContain("heading");
  expect(read("a")).toContain("4: Fee 1");
  expect(read("a")).toContain("Unchanged");
});
