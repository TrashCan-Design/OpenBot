import type { StdioMcpSpec } from "../contracts.ts";
import { resolveCliSpawn } from "../env-path.ts";
import { tomlInlineTable } from "./codex-process.ts";

export const CODEX_COMPUTER_FAILED = "Codex couldn't connect to this bot's computer tools. No prompt was sent. Check the computer connection, then retry.";

export function resolveCodexMcpServer(server: StdioMcpSpec, env: Record<string, string | undefined>): StdioMcpSpec {
  return { ...server, ...resolveCliSpawn(server.command, server.args, { ...env, ...server.env }) };
}

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

// Codex CLI 0.179.0 replaces the CLI override table on thread/start and thread/resume.
// A new table must also disable inherited servers, including keys with literal dots.
export function codexThreadMcpExclusions(config: unknown, selected: ReadonlyMap<string, StdioMcpSpec>, declared: ReadonlySet<string>, scoped: boolean) {
  const catalog = record(record(config)?.mcp_servers);
  const inherited = Object.entries(catalog ?? {}).filter(([name]) => !selected.has(name));
  if (!scoped && inherited.every(([, entry]) => record(entry)?.enabled === false)) return;
  const names = new Set([...declared, ...inherited.map(([name]) => name)]);
  return Object.fromEntries([...names].map(name => [name, { enabled: false }]));
}

export function assertCodexMcpRegistration(
  config: unknown,
  selected: ReadonlyMap<string, StdioMcpSpec>,
  approvals: ReadonlyMap<string, McpApprovalMode>,
  scoped: boolean,
  computerMount?: string,
  disabled?: ReadonlySet<string>,
): void {
  const catalog = record(record(config)?.mcp_servers);
  for (const name of disabled ?? []) {
    if (catalog && Object.hasOwn(catalog, name) && record(catalog[name])?.enabled !== false) {
      throw new Error("Codex kept an inherited MCP server enabled. Check the Codex MCP configuration. No prompt was sent.");
    }
  }
  for (const [name, expected] of selected) {
    const actual = record(catalog?.[name]);
    if (!actual || actual.enabled === false || actual.command !== expected.command || actual.url != null
      || JSON.stringify(actual.args ?? []) !== JSON.stringify(expected.args)
      || !Array.isArray(actual.env_vars)
      || JSON.stringify([...actual.env_vars].sort()) !== JSON.stringify(Object.keys(expected.env).sort())
      || (approvals.get(name) !== "prompt" && actual.default_tools_approval_mode !== approvals.get(name))) {
      const tools = name === computerMount ? "computer tools" : "MCP tools";
      throw new Error(`Codex did not register this bot's ${tools} correctly. Check the Codex MCP configuration, then retry. No prompt was sent.`);
    }
  }
  if (!scoped) return;
  if (!catalog) throw new Error("Codex could not confirm its selected MCP configuration. No prompt was sent.");
  for (const [name, entry] of Object.entries(catalog)) {
    const actual = record(entry);
    if (actual?.enabled === false) continue;
    if (!selected.has(name) || actual?.default_tools_approval_mode !== (approvals.get(name) ?? "prompt")
      || (actual.env != null && (!record(actual.env) || Object.keys(actual.env).length > 0))
      || (actual.tools != null && (!record(actual.tools) || Object.keys(actual.tools).length > 0))) {
      throw new Error("Codex has an MCP server outside the selected configuration. Disable native MCP entries for this account before using tool selection. No prompt was sent.");
    }
  }
}

/** Codex's default for one MCP server's tools (openai/codex#17843): "auto"
 * runs without asking only tools the server marks read-only, "approve" runs
 * every tool without asking, "prompt" asks for each call. */
export type McpApprovalMode = "approve" | "auto" | "prompt";

export function mountMcpServer(
  appServerArgs: string[],
  env: Record<string, string | undefined>,
  name: string,
  server: StdioMcpSpec,
  approval: McpApprovalMode = "auto",
  /** Written into the mount's own `env` table: its process gets them, Codex's command shell does not. */
  literalEnv: Record<string, string> = {},
  written: Set<string> = new Set(),
): void {
  const prefix = `mcp_servers.${name}`;
  Object.assign(env, server.env);
  for (const name of Object.keys(server.env)) written.add(name);
  appServerArgs.push(
    "-c", `${prefix}.command=${JSON.stringify(server.command)}`,
    "-c", `${prefix}.args=${JSON.stringify(server.args)}`,
    // argv carries names only, so credentials never appear in process listings.
    "-c", `${prefix}.env_vars=${JSON.stringify(Object.keys(server.env))}`,
  );
  if (Object.keys(literalEnv).length) appServerArgs.push("-c", `${prefix}.env=${tomlInlineTable(literalEnv)}`);
  if (approval !== "prompt") appServerArgs.push("-c", `${prefix}.default_tools_approval_mode="${approval}"`);
}
