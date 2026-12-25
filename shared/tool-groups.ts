/** Convenience selections for the built-in groups available in this fork. */
export const OPTIONAL_TOOL_GROUPS = {
  data: ["mcp:data:*"],
  pages: ["mcp:agents:show_html", "mcp:agents:update_html", "mcp:agents:publish_page", "mcp:agents:unpublish_page"],
} as const;

export function excludeToolGroup(denied: readonly string[], group: keyof typeof OPTIONAL_TOOL_GROUPS): string[] {
  return [...new Set([...denied, ...OPTIONAL_TOOL_GROUPS[group]])];
}
