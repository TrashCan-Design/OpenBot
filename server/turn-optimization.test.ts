import { NAVIGATION_OBSERVATION } from "./browser-tool-shape.ts";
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

it("shortens only the verified observation of a navigation and never collapses the action", () => {
  const o = options(), results = new ToolResults();
  const open = { method: "tools/call", params: { name: "agent_browser_open" } };
  const nav = [{ type: "text", text: "URL and page title" }, { type: "text", text: NAVIGATION_OBSERVATION }];
  const result = { content: [...nav, { type: "text", text: page }] };
  for (let i = 0; i < 2; i++) {
    const response = o.response(owner, open, { result }, results) as { result: typeof result };
    expect(response.result.content.slice(0, 2)).toEqual(nav);
    const preview = response.result.content[2]!.text;
    expect(preview).toContain("heading");
    expect(preview.length).toBeLessThan(3_300);
    const id = preview.match(/r-[0-9a-f-]{36}/)![0];
    expect(results.read(owner, id, 0)?.text).toBe(page);
  }
  expect(o.usage().optimization.results).toMatchObject({ shortened: 2, unchanged: 0 });
  expect(o.response(owner, open, { result }, results, "browser", false)).toEqual({ result });
  expect(o.response(owner, open, body(page), results)).toEqual(body(page));
});

it("records changed section IDs in isolation without saving prompt text in telemetry", () => {
  const id = { ...owner, threadId: randomUUID() };
  function run(before: string, after: string, threadId = id.threadId) {
    const sections = [before, after, "volatile"].map((text, i) => ({ id: ["bot", "rules", "memory"][i]!, label: "", text, bytes: text.length }));
    return new TurnOptimization("a", { stable: before + after, volatile: "volatile", sections }, true, undefined,
      { owner: { ...id, threadId }, results: new ToolResults() }).usage().optimization.delivery;
  }
  expect(run("first", "secret").stableSectionsChanged).toEqual([]);
  expect(run("first", "secret").stableSectionsChanged).toEqual([]);
  expect(run("second", "secret")).toEqual({ stableSectionsChanged: ["bot"] });
  expect(run("third", "secret", randomUUID()).stableSectionsChanged).toEqual([]);
});

it("preserves both halves when a fresh session has no combined prompt", () => {
  expect(splitSessionPrompt("safety", "\nplan", null, undefined, "work").text).toBe("safety\nplan\n\nwork");
});

it("includes cache reads once, with no cache claim for missing or impossible counters", () => {
  const o = options();
  expect(o.usage({ input: 256_317, cachedInput: 256_018 }).optimization.cache).toEqual({ uncachedInput: 299, hitPercent: 99.88 });
  expect(o.usage({ input: 120, cachedInput: 0 }).optimization.cache).toEqual({ uncachedInput: 120, hitPercent: 0 });
  for (const cachedInput of [121, undefined, -1, NaN]) expect(o.usage({ input: 120, cachedInput }).optimization).not.toHaveProperty("cache");
});

it("sends small explicit updates for added or removed availability but re-anchors changed instructions", () => {
  const split = (o: TurnOptimization, previous: ReturnType<typeof splitSessionPrompt>["receipt"] | null) => {
    const volatile = o.volatileParts.map(p => p.text).join("");
    return splitSessionPrompt("stable", volatile, previous, "stable" + volatile, "hello", false, 0, o);
  };
  const initial = split(options(), null);
  const more = options();
  more.volatileParts.push({ id: "availability", label: "Team", text: "busy", bytes: 4 });
  const added = split(more, initial.receipt);
  expect(added.text).toContain("[availability] busy");
  expect(added.text).not.toContain("private user notes");
  const cleared = split(options(), added.receipt);
  expect(cleared.text).toContain("[availability] Cleared.");
  more.volatileParts.push({ id: "skill-instructions", label: "Skill", text: "rules", bytes: 5 });
  expect(split(more, added.receipt).text).toContain("private user notes");
});

it("uses measured context pressure for live, expandable observations without hiding errors", () => {
  const opt = options();
  let now = 1;
  const results = new ToolResults(() => now);
  const read = (text: string, args = {}) => (opt.response(owner, { ...request, params: { ...request.params, arguments: args } },
    body(text), results) as ReturnType<typeof body>).result.content[0]!.text;
  const first = read(page);
  const id = first.match(/r-[0-9a-f-]{36}/)![0];
  opt.context.sample(71_000, 100_000);
  const other = read(page, { selector: "main" });
  expect(other.length).toBeLessThan(first.length);
  opt.context.sample(86_000);
  const again = read(page);
  expect(again).toContain("Matches an earlier saved observation");
  expect(again).toContain(id);
  expect(results.read(owner, id, 0)?.text).toBe(page);
  const latest = read(page, { selector: "article" });
  expect(latest.length).toBeLessThan(other.length);
  expect(latest).toContain("find_many");
  expect(read(page + " outcome is unknown")).toBe(page + " outcome is unknown");
  expect(read(page + " do not repeat")).toBe(page + " do not repeat");
  now += 3_600_001;
  expect(read(page)).not.toContain(id);
  opt.context.sample(40_000);
  expect(read(page, { selector: "next" }).length).toBe(first.length);
  expect(opt.usage().optimization.context).toMatchObject({ warnings: ["high_occupancy", "rapid_growth"],
    samples: 3, largestIncrease: 15_000, peakTokens: 86_000, lastTokens: 40_000 });
});

it("records only sizes and counts, keeping provider visibility distinct from supplied history", () => {
  const opt = options();
  opt.context.source("private", [{ text: "𐍈" }], 2);
  opt.context.sample(51_000);
  const request = { role: "user" as const, content: "private" };
  const messages = [{ role: "system" as const, content: "sys" }, { role: "user" as const, content: "earlier" }, request];
  opt.context.chat(messages, request);
  opt.context.chat([...messages, { role: "tool", content: "π" },
    { role: "user", content: [{ type: "image_url", image_url: { url: png } }] }], request);
  const metrics = opt.usage().optimization.context;
  expect(metrics).toMatchObject({
    supplied: { textBytes: 7, transcriptBytes: 4, images: 2 }, samples: 1, warnings: [],
    chatPasses: 2, lastChat: { bytes: { system: 3, user: 7, history: 7, tool: 2 }, images: 1 },
  });
  expect(JSON.stringify(metrics)).not.toMatch(/private|earlier|iVBOR/);
});

it("stabilizes the same thread's menu order without retaining definitions or restoring revoked tools", () => {
  const threadId = randomUUID();
  const mount = (names: string[], botId = "a", generation = "a") => {
    const run = new TurnOptimization(generation, { sections: [], stable: "", volatile: "" }, true,
      undefined, { owner: { botId, threadId, generation }, results: new ToolResults() });
    const defs = names.map(name => ({ function: { name, description: generation } }));
    run.pinTools(defs);
    expect(defs.every(d => d.function.description === generation)).toBe(true);
    return defs.map(d => d.function.name);
  };
  expect(mount(["one", "two"])).toEqual(["one", "two"]);
  expect(mount(["two", "one"], "a", "b")).toEqual(["one", "two"]);
  expect(mount(["two", "one"], "b")).toEqual(["two", "one"]);
  expect(mount(["two", "three"])).toEqual(["two", "three"]);
  expect(mount([])).toEqual([]);
});
