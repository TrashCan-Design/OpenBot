import { providerSafeInputSchema } from "./mcp-tool-schema.ts";
import { schemaBytes } from "./tool-schema-profile.ts";

type Json = Record<string, unknown>;
export type ListedTool = { name: string; description?: string; inputSchema?: unknown };
export const BUILTIN_TOOL_BYTES = 16_000;
export const TOOL_BYTES_ENV = "OMB_TOOL_BYTES";
export const TOOL_BYTES_HEADER = "x-omb-tool-bytes";

export function readShare(value: unknown): number | undefined {
  return typeof value === "string" && /^\d{1,7}$/.test(value) ? Number(value) : undefined;
}

export function builtinToolEnv(env: Record<string, string> = {}) {
  return { ...env, [TOOL_BYTES_ENV]: String(Math.min(readShare(env[TOOL_BYTES_ENV]) ?? BUILTIN_TOOL_BYTES, BUILTIN_TOOL_BYTES)) };
}

export function builtinSchemaBudget(envelopeBytes: number) {
  return Math.max(4_000, BUILTIN_TOOL_BYTES - envelopeBytes);
}

export function definitionListBytes(tools: readonly ListedTool[]) {
  return tools.reduce((sum, t) => sum + schemaBytes({ name: t.name, description: t.description ?? "", parameters: t.inputSchema ?? { type: "object" } }), 0);
}

const record = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const maps = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]);
const slots = new Set(["additionalProperties", "items", "contains", "propertyNames", "not", "if", "then", "else", "unevaluatedProperties", "unevaluatedItems"]);
const annotations = new Set(["examples", "example", "$comment", "title"]);
const protectedTools = new Set(["message_person", "post_to_room", "vm_exec", "add_mcp_server", "request_credential", "request_sign_in", "fill_login", "coordinate_bots", "attach_file",
  "publish_page", "unpublish_page", "open_bot_browser", "verify_visible_page", "get_shared_desktop_status", "get_window_state",
  "get_desktop_state", "create_options_card", "ask_user", "tool_result_read", "call_tool", "describe_tool", "search_tools"]);

function cut(text: string, limit: number) {
  if (text.length <= limit) return text;
  const prefix = text.slice(0, limit - 1);
  const sentence = prefix.lastIndexOf(". ");
  if (sentence >= limit / 2) return prefix.slice(0, sentence + 1);
  return prefix.replace(/\s+\S*$/, "").replace(/[\ud800-\udbff]$/, "") + "…";
}

function compact(schema: unknown, chars: number, gemini: boolean): unknown {
  if (!record(schema)) return schema;
  if (["allOf", "anyOf", "oneOf"].some(k => Array.isArray(schema[k]))) {
    const branches = [schema.allOf, schema.anyOf, schema.oneOf].flat().filter(record);
    if (schema.type === "object" || schema.properties || branches.some(s => s.type === "object" || s.properties)) {
      return compact(providerSafeInputSchema(schema), chars, gemini);
    }
    const values = branches.filter(s => s.type !== "null");
    if (values.length === 1) {
      const base = Object.fromEntries(Object.entries(schema).filter(([k]) => !["allOf", "anyOf", "oneOf"].includes(k)));
      return compact({ ...base, ...values[0] }, chars, gemini);
    }
  }
  const entries: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(schema)) {
    if (annotations.has(key)) continue;
    if (key === "description" && typeof value === "string") {
      if (chars) entries.push([key, cut(value, chars)]);
    } else if (maps.has(key) && record(value)) {
      entries.push([key, Object.fromEntries(Object.entries(value).map(([name, node]) => [name, compact(node, chars, gemini)]))]);
    } else if (slots.has(key) && record(value)) entries.push([key, compact(value, chars, gemini)]);
    else if ((key === "prefixItems" || key === "items") && Array.isArray(value)) entries.push([key, value.map(v => compact(v, chars, gemini))]);
    else if (key === "const") {
      if (!("enum" in schema) && (!gemini || typeof value === "string")) entries.push(["enum", [value]]);
    } else if (key === "format" || key === "oneOf" || key === "anyOf" || key === "allOf") continue;
    else if (gemini && key === "enum" && Array.isArray(value) && value.some(v => typeof v !== "string")) continue;
    else entries.push([key, value]);
  }
  const result = Object.fromEntries(entries);
  if (gemini && result.type === "array" && !("items" in result)) result.items = { type: "string" };
  return result;
}

// Only the advertised copy is shortened. Dispatch still checks the original schema and permissions.
export function fitDefinitions<T extends ListedTool>(tools: readonly T[], budget: number, gemini = false) {
  const before = definitionListBytes(tools);
  let bytes = before;
  let listed = [...tools];
  for (const [parameters, description] of [[Infinity, Infinity], [160, 512], [96, 320], [48, 200], [0, 120], [0, 64]] as const) {
    listed = tools.map(tool => {
      const keep = protectedTools.has(tool.name);
      return {
        ...tool,
        ...(typeof tool.description === "string" && !keep ? { description: cut(tool.description, description) } : {}),
        ...(tool.inputSchema === undefined ? {} : { inputSchema: compact(providerSafeInputSchema(tool.inputSchema), keep ? Infinity : parameters, gemini) }),
      };
    });
    bytes = definitionListBytes(listed);
    if (bytes <= budget) break;
  }
  return { tools: listed, before, bytes, fits: bytes <= budget };
}

export function fitListResult(result: unknown, budget?: number) {
  if (budget === undefined || !record(result) || !Array.isArray(result.tools) ||
    !result.tools.every(t => record(t) && typeof t.name === "string")) return result;
  const fit = fitDefinitions(result.tools, budget, true);
  if (!fit.fits) console.warn(`[mcp] ${fit.bytes} bytes exceed the ${budget}-byte share. All tool names retained.`);
  return { ...result, tools: fit.tools };
}
