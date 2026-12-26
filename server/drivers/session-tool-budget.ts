import { BUILTIN_TOOL_BYTES, readShare, TOOL_BYTES_ENV } from "../tool-list-budget.ts";
import type { AcpMcpServer } from "./turn-mcp.ts";
import type { SendTurnInput } from "../contracts.ts";
import { ownMcpOverHttp, withServerShare } from "./turn-mcp.ts";

// google-antigravity/antigravity-cli#1530. The native CLI before 1.5.26 evicts large ACP tools.
// The separate antigravity-acp runtime and newer native clients load tools lazily.
export const ANTIGRAVITY_CLI_TOOL_BUDGET = 55_000;
export const DATA_TOOL_BYTES = 6_293;
const estimates = new Map([["agents", 46_000], ["data", DATA_TOOL_BYTES], ["computer", 23_000], ["browser", 20_000]]);

export function eagerAntigravity(info: { name?: unknown; version?: unknown } | undefined) {
  if (info?.name !== "Antigravity ACP Server" || typeof info.version !== "string") return false;
  const version = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(info.version);
  return !!version && Number(version[1]) === 1 && (Number(version[2]) < 5 || (Number(version[2]) === 5 && Number(version[3]) < 26));
}

export function antigravityServers(servers: AcpMcpServer[], info: Parameters<typeof eagerAntigravity>[0], turn: SendTurnInput): AcpMcpServer[] {
  if (info?.name !== "Antigravity ACP Server") return servers;
  const eager = eagerAntigravity(info);
  const weights = servers.map(s => estimates.get(s.name) ?? 8_000);
  const total = weights.reduce((sum, n) => sum + n, 0);
  return servers.map((server, i) => {
    if (!("command" in server)) return server;
    const env = Object.fromEntries(server.env.map(pair => [pair.name, pair.value]));
    const custom = Object.hasOwn(turn.integrations?.custom ?? {}, server.name);
    if (!eager && custom) return server;
    const ceiling = eager ? Math.floor(ANTIGRAVITY_CLI_TOOL_BUDGET * weights[i]! / total) : BUILTIN_TOOL_BYTES;
    const share = Math.min(ceiling, readShare(env[TOOL_BYTES_ENV]) ?? ceiling);
    if (!custom) {
      const http = ownMcpOverHttp({ ...server, env: { ...env, [TOOL_BYTES_ENV]: String(share) } });
      if (http) return { type: "http", name: server.name, url: http.url, headers: Object.entries(http.headers).map(([name, value]) => ({ name, value })) };
    }
    const fitted = withServerShare({ ...server, env }, turn.threadId, { [TOOL_BYTES_ENV]: String(share) });
    return { ...fitted, env: Object.entries(fitted.env).map(([name, value]) => ({ name, value })) };
  });
}
