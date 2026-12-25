// Claude Code 2.1.285+ honors per-tool deferral on an always-loaded server. Older clients ignore the metadata.
export const DEFER_TOOLS_ENV = "OMB_AGENTS_DEFER_TOOLS";
export const ALWAYS_LOAD_META = "anthropic/alwaysLoad";
const direct = new Set(["tool_result_read", "list_bots", "message_person", "create_options_card"]);

export function claudeAgentsMount<T extends { env?: Record<string, string> }>(server: T) {
  return { ...server, alwaysLoad: true, env: { ...server.env, [DEFER_TOOLS_ENV]: "1" } };
}

export function withDeferMarks<T extends { name: string; _meta?: Record<string, unknown> }>(tools: readonly T[], chief: boolean): T[] {
  return tools.map(tool => direct.has(tool.name) || (chief && tool.name === "coordinate_bots")
    ? tool : { ...tool, _meta: { ...tool._meta, [ALWAYS_LOAD_META]: false } });
}
