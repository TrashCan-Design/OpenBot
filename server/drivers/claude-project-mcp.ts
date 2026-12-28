import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";

/** `<cwd>/.mcp.json`, forwarded verbatim because --strict-mcp-config stops the CLI reading it.
 * A malformed file is ignored. */
export async function projectMcpServers(cwd: string): Promise<Record<string, unknown>> {
  const limit = 1024 * 1024;
  let parsed: unknown;
  try {
    const file = await open(join(cwd, ".mcp.json"), constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NONBLOCK));
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > limit) return {};
      const data = Buffer.alloc(stat.size + 1);
      let read = 0;
      while (read < data.length) {
        const { bytesRead } = await file.read(data, read, data.length - read);
        if (!bytesRead) break;
        read += bytesRead;
      }
      if (read !== stat.size) return {};
      parsed = JSON.parse(data.toString("utf8", 0, read));
    } finally {
      await file.close();
    }
  } catch {
    return {};
  }
  const servers = (parsed as { mcpServers?: unknown } | null)?.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) return {};
  const out: Record<string, unknown> = {};
  for (const [name, server] of Object.entries(servers as Record<string, unknown>)) {
    if (server && typeof server === "object" && !Array.isArray(server)) out[name] = server;
  }
  return out;
}
