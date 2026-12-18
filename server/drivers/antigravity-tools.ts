import type { AcpToolDeadline } from "./acp/tool-deadlines.ts";

export function antigravityToolDeadline(update: Record<string, unknown>): AcpToolDeadline | null {
  const meta = update._meta as Record<string, unknown> | undefined;
  // Antigravity ACP 1.4.3 announces native reads by title; rawInput contains only their arguments.
  if (meta?.mcp || meta?.is_mcp_tool_call || update.kind !== "read"
    || (update.title !== "Running view_file" && update.title !== "Running client_view_file")) return null;
  return {
    timeoutMs: 30_000,
    message: "Antigravity's file read exceeded 30 seconds. The turn was stopped; use a smaller text file or the image tools for screenshots.",
  };
}
