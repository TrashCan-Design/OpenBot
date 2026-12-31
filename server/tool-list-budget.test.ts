import { expect, it } from "vitest";
import { DATA_TOOLS } from "./data/tools.ts";
import { builtinSchemaBudget, fitDefinitions, fitListResult, TOOL_BYTES_ENV, TOOL_BYTES_HEADER } from "./tool-list-budget.ts";
import { menuChars, menuShares, needsDirectory } from "./mcp-tool-menu.ts";
import { agentsToolList } from "./drivers/agents-mcp.ts";
import { withDeferMarks, ALWAYS_LOAD_META, DEFER_TOOLS_ENV } from "./drivers/agents-claude-defer.ts";
import { antigravityServers, DATA_TOOL_BYTES, eagerAntigravity } from "./drivers/session-tool-budget.ts";
import { allowsTool, canUseMcpServer } from "../shared/tool-scope.ts";
import { excludeToolGroup } from "../shared/tool-groups.ts";
import { harnessMcpTokenEnv } from "./harness-mcp-token.ts";

it("fits the fork's actual catalog without removing tools or changing their dispatch contracts", () => {
  const input = { OMB_BOT_ID: "a" };
  const { available } = agentsToolList(input);
  const fitted = fitDefinitions(available, 32_000, true);
  expect(fitted.fits).toBe(true);
  expect(fitted.bytes).toBeLessThan(fitted.before);
  const bounded = agentsToolList({ ...input, [TOOL_BYTES_ENV]: "32000" });
  expect(bounded.listed).toEqual(fitted.tools);
  expect(bounded.available).toEqual(available);
  expect(bounded.listed.map(t => t.name)).toEqual(available.map(t => t.name));
  expect(JSON.stringify(fitted.tools.map(t => t.inputSchema))).not.toMatch(/"(oneOf|anyOf|allOf|const|format)":/);
});

it("keeps nested fields, literal field names and common requirements in the advertised copy", () => {
  const inputSchema = { type: "object", allOf: [{ required: ["item"], properties: { item: {
    anyOf: [
      { type: "object", properties: { format: { const: "csv" } }, required: ["format"] },
      { type: "object", properties: { value: { type: "string", format: "uri" } } },
    ],
  } } }] };
  const tool = { name: "request_credential", description: "keep ".repeat(100), inputSchema };
  const result = fitDefinitions([tool], 1, true);
  expect(result.fits).toBe(false);
  expect(result.tools[0]).toMatchObject({ description: tool.description, inputSchema: { type: "object", required: ["item"], properties: {
    item: { type: "object", properties: { format: { enum: ["csv"] }, value: { type: "string" } } },
  } } });
  expect(inputSchema).toHaveProperty("allOf");
  expect(fitListResult(tool, 2)).toBe(tool);
});

it("defers Claude tools only on the marked mount, preserving core calls and metadata", () => {
  const tools = ["coordinate_bots", "list_bots", "create_options_card", "message_person", "tool_result_read", "other"].map(name => ({ name, _meta: { value: true } }));
  const mark = { value: true, [ALWAYS_LOAD_META]: false };
  expect(withDeferMarks(tools, true).map(t => t._meta)).toEqual([...tools.slice(0, 5).map(t => t._meta), mark]);
  expect(withDeferMarks(tools, false)[0]?._meta).toEqual(mark);
  const { listed, available } = agentsToolList({ [DEFER_TOOLS_ENV]: "1" });
  expect(listed.find(t => t.name === "session_search")).toMatchObject({ _meta: { [ALWAYS_LOAD_META]: false } });
  expect(available.find(t => t.name === "session_search")).not.toHaveProperty("_meta.anthropic/alwaysLoad");
});

it("splits a bounded menu across eligible servers and retains small lists directly", () => {
  expect(menuChars(10_000)).toBe(4_000);
  expect(menuChars(1_000_000)).toBe(100_000);
  const share = menuShares(["a", "b"], 10_000).get("a")!;
  expect(share).toBe(2_000);
  expect(needsDirectory([{ name: "a" }], share)).toBe(false);
  expect(needsDirectory([{ name: "a", description: "x".repeat(2_000) }], share)).toBe(true);
  expect(needsDirectory([{ name: "call_tool" }], share)).toBe(true);
});

it("reserves schema space even for a large direct chat wrapper", () => {
  expect(builtinSchemaBudget(1_000)).toBe(15_000);
  expect(builtinSchemaBudget(16_001)).toBe(4_000);
});

it("weights Data by the serialized catalog that the proxy lists", () => {
  expect(DATA_TOOL_BYTES).toBe(Buffer.byteLength(JSON.stringify(DATA_TOOLS)));
});

it("shares the eager Antigravity budget and caps built-ins on lazy clients", () => {
  const native = { name: "Antigravity ACP Server", version: "1.5.25" };
  const lazy = { ...native, version: "1.5.26" };
  const standalone = { name: "antigravity-acp", version: "1.4.3" };
  const turn = { threadId: "t", text: "x" };
  const computer = { name: "computer", command: "node", args: ["harness-mcp-proxy.js", "computer"],
    env: [{ name: "OMB_HARNESS_URL", value: "http://127.0.0.1:1234" }, { name: harnessMcpTokenEnv("computer"), value: "fixture" }] };
  const servers = [computer, { name: "custom", command: "custom", args: [], env: [] }];
  expect(antigravityServers(servers, standalone, turn)).toBe(servers);
  expect(eagerAntigravity(lazy)).toBe(false);
  expect(eagerAntigravity({ ...native, version: "2.0.0" })).toBe(false);
  const [first, second] = antigravityServers(servers, native, turn);
  if (!first || !("headers" in first) || !second || !("env" in second)) throw new Error("expected local HTTP and gated stdio");
  expect(first.url).toMatch(/^http:\/\/127\.0\.0\.1:1234\//);
  const a = Number(first.headers.find(h => h.name === TOOL_BYTES_HEADER)?.value);
  const b = Number(second.env.find(p => p.name === TOOL_BYTES_ENV)?.value);
  expect(a + b).toBeLessThanOrEqual(55_000);
  expect(a + b).toBeGreaterThan(54_990);
  expect(antigravityServers(servers, lazy, turn)[0]).toMatchObject({
    headers: expect.arrayContaining([{ name: TOOL_BYTES_HEADER, value: "16000" }]),
  });
  expect(servers[1]?.env).toEqual([]);
});

it("group shortcuts preserve existing restrictions and do not affect the computer", () => {
  const deny = excludeToolGroup(excludeToolGroup(["mcp:agents:post_to_room"], "data"), "pages");
  expect(excludeToolGroup(deny, "data")).toEqual(deny);
  expect(canUseMcpServer({ deny }, "data")).toBe(false);
  expect(canUseMcpServer({ deny }, "computer")).toBe(true);
  for (const name of ["post_to_room", "publish_page", "show_html", "update_html"]) expect(allowsTool({ deny }, { kind: "mcp", server: "agents", name })).toBe(false);
});
