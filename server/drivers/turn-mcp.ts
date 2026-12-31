import { DIRECTORY_SIZE, menuShares, OPTIONAL_MENU_CHARS } from "../mcp-tool-menu.ts";
import { modelContextWindow } from "../model-context-window.ts";
import { builtinToolEnv, TOOL_BYTES_ENV, TOOL_BYTES_HEADER } from "../tool-list-budget.ts";
// The stdio MCP servers a turn hands an agent (harness proxies and the person's own), shared by the ACP
// family and Muse Code so the owner's tool selection applies alike.
import type { SendTurnInput } from "../contracts.ts";
import { canUseMcpServer } from "../../shared/tool-scope.ts";
import { DESKTOP_DISCOVERY } from "../computer-tool-list.ts";
import { harnessMcpTokenEnv } from "../harness-mcp-token.ts";
import { appMountFor, gateServer, mcpStdioServer, type AppMount } from "../mcp-gate-config.ts";
import { AGENTS_ENV_HEADER, OWN_MCP_HTTP_PATH } from "../routes/own-mcp-http-path.ts";
import { TOOL_SCHEMA_PROFILE_ENV, toolSchemaProfileFor, type ToolSchemaProfileId } from "../tool-schema-profile.ts";
import { AGENTS_MCP_ENV } from "./agents-mcp-env.ts";
import { OWN_APPS_SERVER } from "../../shared/own-apps.ts";
import { shareToolBudget, TOOL_LIMIT_ENV, TOOL_LIMIT_HEADER } from "../tool-count-limit.ts";
import { agentsToolList } from "./agents-mcp.ts";

export interface TurnStdioMcpServer {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** URL servers always go through OpenBot's remote proxy: agents' own MCP clients add capability
 * fields strict servers refuse. Under a schema profile OpenBot fits every tool list: its own proxies and gates read
 * the profile, and the person's stdio servers go through a gate. */
export function turnStdioMcpServers(turn: SendTurnInput, options: { schemaProfile?: ToolSchemaProfileId; toolBudget?: number; browserLookup?: boolean } = {}): TurnStdioMcpServer[] {
  const { schemaProfile, toolBudget } = options;
  const servers: TurnStdioMcpServer[] = [];
  const observedCommands = new Map<string, AppMount>();
  const mounts = turn.integrations;
  const optional = (["data", "highlevel", "device"] as const).filter(name => mounts?.[name] && canUseMcpServer(turn.toolScope, name));
  const shares = menuShares(optional, modelContextWindow(turn.model));
  const builtIns = new Set<TurnStdioMcpServer>();
  const add = (name: string, server: { command: string; args: string[]; env?: Record<string, string> } | undefined) => {
    if (!server) return;
    const args = server.args ?? [];
    const managed = args.some(arg => LIMITING_PROXY.test(arg));
    const mount = { name, command: server.command, args, env: managed ? builtinToolEnv(server.env) : { ...server.env } };
    builtIns.add(mount);
    servers.push(mount);
  };
  add("agents", turn.integrations?.agents);
  add("composio", turn.integrations?.composio);
  add(OWN_APPS_SERVER, turn.integrations?.composioOwn);
  add("browser", turn.integrations?.browser);
  add("data", turn.integrations?.data);
  add("highlevel", turn.integrations?.highlevel);
  add("device", turn.integrations?.device);
  const computer = turn.integrations?.localComputer;
  if (computer && options.browserLookup && turn.integrations?.browser && !turn.toolScope) {
    const gate = gateServer({ name: "computer", server: computer, threadId: turn.threadId, budget: 0,
      nodeEnv: { ELECTRON_RUN_AS_NODE: "1" }, schemaProfile,
      toolScope: { deny: [...DESKTOP_DISCOVERY].map(name => `mcp:computer:${name}`) } });
    if (!gate) throw new Error("Browser tool selection requires an MCP gate.");
    add("computer", gate);
  } else add("computer", computer);
  // User servers after the built-ins: a residual name collision keeps the built-in.
  for (const [name, server] of Object.entries(turn.integrations?.custom ?? {})) {
    if (servers.some((existing) => existing.name === name)) continue;
    const apps = appMountFor(name, turn);
    if (apps && !("url" in server)) observedCommands.set(name, apps);
    const stdio = "url" in server ? mcpStdioServer(server, { nodeEnv: { ELECTRON_RUN_AS_NODE: "1" }, ...(apps ? { apps } : {}) })
      : (apps || schemaProfile) && turn.toolScope === undefined
        ? gateServer({ name, server, threadId: turn.threadId, budget: 0, nodeEnv: { ELECTRON_RUN_AS_NODE: "1" }, ...(apps ? { apps } : {}), schemaProfile })
      : server;
    if (!stdio) continue;
    servers.push({ name, command: stdio.command, args: stdio.args ?? [], env: stdio.env ?? {} });
  }
  const profiled = (server: TurnStdioMcpServer) =>
    schemaProfile ? { ...server, env: { ...server.env, [TOOL_SCHEMA_PROFILE_ENV]: schemaProfile } } : server;
  const fitted = servers.filter(server => canUseMcpServer(turn.toolScope, server.name)).map(server => {
    const share = builtIns.has(server) ? shares.get(server.name) : undefined;
    if (share === undefined && turn.toolScope === undefined) return profiled(server);
    const apps = observedCommands.get(server.name);
    const gated = gateServer({ name: server.name, server: { command: server.command, args: server.args, env: server.env },
      threadId: turn.threadId, budget: 0, toolScope: turn.toolScope, nodeEnv: { ELECTRON_RUN_AS_NODE: "1" },
      searchChars: share === undefined ? undefined : Math.min(share, OPTIONAL_MENU_CHARS), apps, schemaProfile });
    if (!gated) throw new Error("Tool selection or discovery requires an MCP gate.");
    if (builtIns.has(server)) gated.env[TOOL_BYTES_ENV] = builtinToolEnv(server.env)[TOOL_BYTES_ENV];
    return { name: server.name, ...gated };
  });
  return toolBudget === undefined ? fitted : withToolShares(fitted, turn, toolBudget);
}

/** OpenBot's proxies and gates that cap their list at OMB_TOOL_LIMIT. */
const LIMITING_PROXY = /(?:^|[\\/])(?:agents-proxy|harness-mcp-proxy|local-computer-proxy|container-mcp|vps-container-mcp|connector-proxy|mcp-gate|mcp-remote-proxy)\.[jt]s$/;

/** Each server's share of `budget` tools in its environment, the agents server's whole list first; a server that would
 * not read its share goes behind a gate that does. */
function withToolShares(servers: TurnStdioMcpServer[], turn: SendTurnInput, budget: number): TurnStdioMcpServer[] {
  const agents = turn.integrations?.agents;
  const shares = shareToolBudget(servers.map((server) => server.name === "agents" && agents
    ? { name: server.name, tools: agentsToolList(agents.env).listed.length } : { name: server.name }), budget);
  return servers.map((server) => {
    const limit = shares.get(server.name) ?? 0;
    const fitted = withServerShare(server, turn.threadId, { [TOOL_LIMIT_ENV]: String(limit) });
    if (limit < DIRECTORY_SIZE && fitted.env.OMB_GATE_SEARCH_CHARS !== undefined) delete fitted.env.OMB_GATE_SEARCH_CHARS;
    return fitted;
  });
}

export function withServerShare(server: TurnStdioMcpServer, threadId: string, share: Record<string, string>): TurnStdioMcpServer {
  if (server.args.some((arg) => LIMITING_PROXY.test(arg))) return { ...server, env: { ...server.env, ...share } };
  const gated = gateServer({ name: server.name, server: { command: server.command, args: server.args, env: server.env },
      threadId, budget: 0, nodeEnv: { ELECTRON_RUN_AS_NODE: "1" }, limitsTools: true });
  if (!gated) throw new Error("A tool limit requires an MCP gate.");
  return { name: server.name, command: gated.command, args: gated.args, env: { ...gated.env, ...share } };
}

type NameValue = Array<{ name: string; value: string }>;
export type AcpMcpServer = { name: string; command: string; args: string[]; env: NameValue }
  | { type: "http"; name: string; url: string; headers: NameValue };

const HARNESS_KINDS = ["browser", "computer", "data", "highlevel", "device"] as const;

/** OpenBot's own server behind a stdio proxy, as its HTTP endpoint on this server; null for any other server (the
 * person's, or one wrapped in a tool-selection gate). */
export function ownMcpOverHttp(server: TurnStdioMcpServer): { url: string; headers: Record<string, string> } | null {
  const harness = server.env.OMB_HARNESS_URL;
  if (!harness || !/^http:\/\/127\.0\.0\.1:\d+$/.test(harness)) return null;
  const script = server.args.findIndex((arg) => /(?:^|[\\/])(?:harness-mcp-proxy|agents-proxy)\.[jt]s$/.test(arg));
  if (script < 0) return null;
  if (/agents-proxy\.[jt]s$/.test(server.args[script]!)) {
    const token = server.env.OMB_COMMS_TOKEN;
    if (!token) return null;
    const settings = Object.fromEntries(AGENTS_MCP_ENV.flatMap((key) => server.env[key] === undefined ? [] : [[key, server.env[key]]]));
    return { url: `${harness}${OWN_MCP_HTTP_PATH}agents`, headers: { authorization: `Bearer ${token}`,
      [AGENTS_ENV_HEADER]: Buffer.from(JSON.stringify(settings)).toString("base64url") } };
  }
  const kind = HARNESS_KINDS.find((candidate) => candidate === server.args[script + 1]);
  const token = kind && server.env[harnessMcpTokenEnv(kind)];
  const limit = server.env[TOOL_LIMIT_ENV];
  const share = server.env[TOOL_BYTES_ENV];
  return kind && token ? { url: `${harness}${OWN_MCP_HTTP_PATH}${kind}`,
    headers: { authorization: `Bearer ${token}`, ...(share ? { [TOOL_BYTES_HEADER]: share } : {}), ...(limit === undefined ? {} : { [TOOL_LIMIT_HEADER]: limit }) } } : null;
}

/** The turn's MCP servers as ACP session/new takes them. stdio is the baseline every ACP agent supports; an agent that
 * reaches servers by URL (`http`) gets OpenBot's own as endpoints of this server instead of a proxy process each.
 * `engine` is the driver kind, whose provider may limit each tool's schema; `toolBudget`, how many MCP tools the model's
 * provider takes in all. */
export function acpMcpServers(turn: SendTurnInput, options: { http?: boolean; engine?: string; toolBudget?: number } = {}): AcpMcpServer[] {
  const schemaProfile = toolSchemaProfileFor({ engine: options.engine })?.id;
  const browserLookup = options.engine === "antigravityAgent" && turn.browserLookup;
  return turnStdioMcpServers(turn, { schemaProfile, toolBudget: options.toolBudget, browserLookup }).map((server) => {
    const own = options.http ? ownMcpOverHttp(server) : null;
    const pairs = (record: Record<string, string>) => Object.entries(record).map(([name, value]) => ({ name, value: String(value) }));
    return own ? { type: "http", name: server.name, url: own.url, headers: pairs(own.headers) } : { ...server, env: pairs(server.env) };
  });
}
