import { expect, it } from "vitest";
import { DATA_TOOLS } from "../data/tools.ts";
import { ToolDirectory } from "../mcp-directory.ts";
import { needsDirectory } from "../mcp-tool-menu.ts";
import { BUILTIN_TOOL_BYTES, TOOL_BYTES_ENV } from "../tool-list-budget.ts";
import { agentsToolList } from "./agents-mcp.ts";
import { codexToolSearch } from "./codex-tool-search.ts";

const server = { command: "fixture", args: [], env: {} };
const turn = { threadId: "fixture", text: "Hello" };

it("defers Data definitions while keeping small menus direct and exact schemas available on demand", () => {
  const share = codexToolSearch({ ...turn, integrations: { data: server } })("data", server)!;
  expect(needsDirectory(DATA_TOOLS, share)).toBe(true);
  expect(needsDirectory([{ name: "read" }], share)).toBe(false);
  const directory = new ToolDirectory(DATA_TOOLS);
  const listed = directory.listed({ server: "data" });
  expect(listed.map(tool => tool.name)).toEqual(["search_tools", "describe_tool", "call_tool"]);
  expect(JSON.stringify(listed).length).toBeLessThan(JSON.stringify(DATA_TOOLS).length);
  for (const tool of DATA_TOOLS) {
    const { name, inputSchema } = tool;
    expect(JSON.parse(directory.describe({ name }).content[0]!.text)).toMatchObject({ name, inputSchema });
    expect(directory.call({ name })).toEqual({ name, arguments: {} });
  }
});

it("budgets only selected server instances and respects the aggregate share for small windows", () => {
  const notes = { ...server };
  const integrations = { data: server, custom: { notes } };
  const both = codexToolSearch({ ...turn, integrations }, 8_000);
  expect(both("data", server)).toBe(1_600);
  expect(both("notes", notes)).toBe(1_600);
  expect(both("notes", server)).toBeUndefined();
  const selected = codexToolSearch({ ...turn, integrations, toolScope: { allow: ["mcp:notes:read"] } }, 8_000);
  expect(selected("notes", notes)).toBe(3_200);
  expect(selected("data", server)).toBeUndefined();
});

it("reduces the direct Agents catalog without dropping tools", () => {
  const before = agentsToolList({ [TOOL_BYTES_ENV]: "32000" }).listed;
  const listed = agentsToolList({ [TOOL_BYTES_ENV]: String(BUILTIN_TOOL_BYTES) }).listed;
  expect(listed.map(tool => tool.name)).toEqual(before.map(tool => tool.name));
  expect(Buffer.byteLength(JSON.stringify(listed))).toBeLessThan(Buffer.byteLength(JSON.stringify(before)));
});
