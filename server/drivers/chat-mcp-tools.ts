import { trajectorySink, captureResult, surfaceFor } from "../trajectories/capture.ts";
import { imageSafeText } from "../image-text.ts";
// Per-turn MCP transport for the Chat Completions runtime: approval is the caller's, and only
// registered, schema-validated calls arrive here.
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { stripControlPlaneEnv } from "../config.ts";
import type { SendTurnInput } from "../contracts.ts";
import { augmentedPath } from "../env-path.ts";
import { CommandSlot } from "../mcp-command-slot.ts";
import { mcpCommandEnvironment } from "../mcp-environment.ts";
import { AGENTS_TOOL_ALIASES } from "../../shared/agents-tool-names.ts";
import { bridgedCallTarget, unbridgedServer } from "./agents-bridge.ts";
import { chatImage, type ChatImagePart } from "./chat-images.ts";
import { lazyCatalogKey, lazyTransport, type ChatTransport } from "./mcp-lazy-catalog.ts";
import { DIRECTORY_SIZE, menuShares, needsDirectory, OPTIONAL_MENU_CHARS } from "../mcp-tool-menu.ts";
import { builtinSchemaBudget, definitionListBytes, fitDefinitions } from "../tool-list-budget.ts";
import { CALL_TOOL, LISTED_TOOLS_MAX, SEARCH_TOOL, ToolDirectory, directoryCallTarget, isDirectoryTool } from "../mcp-directory.ts";
import { AppObserver, modelVisible, withUiExtension } from "../mcp-app-observer.ts";
import { appMountFor, mcpStdioServer } from "../mcp-gate-config.ts";
import { REMOTE_MCP_STARTUP_MS, remoteMcpSpec } from "../mcp-http.ts";
import { cachedToolCheck } from "../mcp-schema-validator.ts";
import { fitToolList } from "../mcp-tool-schema.ts";
import { DESKTOP_DISCOVERY, listsComputerTool } from "../computer-tool-list.ts";
import { capToolList, shareToolBudget } from "../tool-count-limit.ts";
import type { ToolSchemaProfile } from "../tool-schema-profile.ts";
import { allowsTool, canUseMcpServer, parseToolScope, type ToolScope } from "../../shared/tool-scope.ts";
import { OWN_APPS_SERVER } from "../../shared/own-apps.ts";

export interface ChatToolDefinition {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}
export interface ChatToolResult { text: string; ok: boolean; images?: ChatImagePart[] }
/** How a call is shown and granted. A grant names the exact tool on the server as launched; the
 * person's own computer never gets a session-wide one. */
export interface ChatToolCallView { title: string; /** mcp__<server>__<tool>: the name a saved grant knows it by. */ permissionTool?: string; input: Record<string, unknown>; ask: boolean; grant?: string }
/** A dispatched operation may already have taken effect: never retry it through a new round. */
export class ChatToolSessionError extends Error {}
export class UnverifiedChatStopError extends ChatToolSessionError {}
export interface SkippedChatMcpServer { server: string; reason: string }
/** A built-in server that listed only its first `listed` of `of` tools, so the turn fits the model's tool limit. */
export interface TrimmedChatMcpServer { server: string; listed: number; of: number }
export interface ChatToolSession {
  definitions: ChatToolDefinition[];
  skipped: SkippedChatMcpServer[];
  trimmed: TrimmedChatMcpServer[];
  validate(name: string, args: unknown): void;
  /** Directory reads and OpenBot's own agents server need no card; call_tool shows the tool it runs. */
  view(name: string, args: Record<string, unknown>): ChatToolCallView;
  execute(name: string, args: Record<string, unknown>, signal: AbortSignal, itemId?: string): Promise<ChatToolResult>;
  close(): Promise<void>;
}

type Server = { command: string; args: string[]; env: Record<string, string> };
type RegisteredTool = { client: ChatTransport; server: string; launch: string; builtInBrowser: boolean; agents: boolean; hostComputer: boolean; name: string; schema: (args: unknown) => boolean; searched: boolean; directory?: ToolDirectory };
function deferredValidator(schema: Record<string, unknown>) {
  let validator: ReturnType<typeof cachedToolCheck> | null | undefined;
  return (args: unknown) => {
    if (validator === undefined) {
      try { validator = cachedToolCheck(schema); }
      catch { validator = null; }
    }
    return validator !== null && validator(args) === true;
  };
}

function chatToolName(server: string, tool: string): string {
  return `${server}_${tool}`.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64) || "mcp_tool";
}
const STARTUP_MS = 8_000;
const DEFAULT_CALL_MS = 10 * 60_000;
const FRAME_BYTES = 2 * 1024 * 1024;
const OUTPUT_BYTES = 50 * 1024;
const TOOL_COUNT = 128;
/** ask_user, which the runtime lists after the MCP tools. */
const RUNTIME_TOOLS = 1;
const MCP_TOOL_COUNT = TOOL_COUNT - RUNTIME_TOOLS;
const MAX_PAGES = 100;
const SCHEMA_BYTES = 64 * 1024;
const CATALOG_BYTES = 1024 * 1024;
const MAX_FRAMES = 10_000;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function aborted(): Error { return new Error("MCP operation cancelled"); }
class McpRequestRefused extends Error {}

/** A chat-runtime bot's tools never get the operator's control-plane secrets; the entry's own env is applied last. */
export function chatMcpEnvironment(serverEnv: Record<string, string>, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source, PATH: augmentedPath() };
  stripControlPlaneEnv(env);
  return mcpCommandEnvironment(env, serverEnv);
}

export class ChatMcpClient {
  private readonly frameBytes: number;
  private readonly slot = new CommandSlot();
  private child: ChildProcessWithoutNullStreams;
  private buffer = "";
  private bufferedBytes = 0;
  private nextId = 1;
  private frames = 0;
  private closed = false;
  private uncertain = false;
  private closing?: Promise<void>;
  private pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();

  constructor(server: Server, computerUse = false) {
    this.frameBytes = computerUse ? 32 * 1024 * 1024 : FRAME_BYTES;
    try {
      // The desktop shell inherits Finder's bare PATH, where `npx`-style servers cannot find `node`.
      const started = this.slot.start({ command: server.command, args: server.args, env: chatMcpEnvironment(server.env) }, ["pipe", "pipe", "pipe"], "bot");
      if (!started.stdin || !started.stdout || !started.stderr) throw new Error("MCP server pipes did not open");
      this.child = started as ChildProcessWithoutNullStreams;
    } catch { throw new Error("MCP server could not start; check its command and installation"); }
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.onData(chunk));
    // Stderr may contain credentials; drain without recording or returning it.
    this.child.stderr.on("data", () => {});
    this.child.on("error", () => this.fail(new Error("MCP server could not start; check its command and installation")));
    this.child.on("exit", () => this.fail(new Error("MCP server exited before the session closed")));
    this.child.stdin.on("error", () => this.fail(new Error("MCP server input closed")));
  }

  isClosed(): boolean { return this.closed; }

  private fail(error: Error): void {
    if (this.closed) return;
    this.uncertain ||= this.pending.size > 0;
    this.closed = true;
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
    void this.close().catch(() => {});
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    // Read before the pending rejections below: only a call still in flight at entry is genuinely uncertain.
    const inFlight = this.uncertain || this.pending.size > 0;
    for (const entry of this.pending.values()) entry.reject(new Error("MCP session closed"));
    this.pending.clear();
    this.buffer = "";
    this.bufferedBytes = 0;
    // Windows reaps the tree via taskkill /T, which can exceed shorter budgets on a loaded machine;
    // elsewhere the budget is the TERM grace before KILL, not a verdict race, so it stays short.
    this.closing = this.slot.stop(process.platform === "win32" ? 15_000 : 5_000).then((stopped) => {
      if (stopped) return;
      if (!inFlight) {
        console.warn("chat-mcp: shutdown could not be confirmed within its budget; no call was in flight, so the turn outcome is unaffected");
        return;
      }
      throw new Error("MCP server shutdown could not be confirmed; execution outcome may be uncertain");
    });
    return this.closing;
  }

  private write(frame: unknown): void {
    if (this.closed || !this.child.stdin.writable || this.child.stdin.destroyed) throw new Error("MCP session closed");
    const encoded = JSON.stringify(frame) + "\n";
    if (Buffer.byteLength(encoded) > this.frameBytes) throw new Error("MCP request exceeds the frame limit");
    this.child.stdin.write(encoded);
  }

  private onData(chunk: string): void {
    if (this.closed) return;
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf("\n", offset);
      const part = chunk.slice(offset, newline < 0 ? undefined : newline);
      this.bufferedBytes += Buffer.byteLength(part);
      if (this.bufferedBytes > this.frameBytes) return this.fail(new Error("MCP response exceeds the frame limit"));
      this.buffer += part;
      if (newline < 0) return;
      const line = this.buffer;
      this.buffer = "";
      this.bufferedBytes = 0;
      offset = newline + 1;
      if (++this.frames > MAX_FRAMES) return this.fail(new Error("MCP session exceeded the response frame count limit"));
      if (!line.trim()) continue;
      let message: unknown;
      try { message = JSON.parse(line); }
      catch { return this.fail(new Error("MCP server returned invalid JSON")); }
      if (!object(message) || message.jsonrpc !== "2.0") return this.fail(new Error("MCP server returned an invalid RPC envelope"));
      if (typeof message.method === "string") {
        if (typeof message.id === "number" || typeof message.id === "string") {
          try { this.write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Client method not supported" } }); }
          catch { return this.fail(new Error("MCP server input closed")); }
        }
        continue;
      }
      if (typeof message.id !== "number") return this.fail(new Error("MCP server returned an invalid response ID"));
      const entry = this.pending.get(message.id);
      if (!entry) continue;
      this.pending.delete(message.id);
      if ("error" in message) entry.reject(new McpRequestRefused("MCP request failed; inspect the configured integration"));
      else if (!("result" in message)) entry.reject(new Error("MCP response has no result"));
      else entry.resolve(message.result);
    }
  }

  async call(method: string, params: unknown, signal: AbortSignal, timeout: number, keepOnRefusal = false): Promise<unknown> {
    if (signal.aborted) { await this.close(); throw aborted(); }
    if (this.closed) throw new Error("MCP session closed");
    const id = this.nextId++;
    this.slot.beginCall();
    try {
      return await new Promise((resolve, reject) => {
        const finish = (error?: Error, value?: unknown) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", cancel);
          this.pending.delete(id);
          if (error) { this.uncertain ||= !(error instanceof McpRequestRefused); reject(error); } else resolve(value);
        };
        const cancel = () => {
          try { this.write({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "Cancelled" } }); }
          catch {}
          finish(aborted());
        };
        const timer = setTimeout(() => finish(new Error("MCP request timed out; execution outcome may be uncertain")), timeout);
        timer.unref();
        signal.addEventListener("abort", cancel, { once: true });
        this.pending.set(id, { resolve: (value) => finish(undefined, value), reject: (error) => finish(error) });
        try { this.write({ jsonrpc: "2.0", id, method, params }); }
        catch { finish(new Error("MCP request could not be sent")); }
      });
    } catch (error) {
      if (!(keepOnRefusal && error instanceof McpRequestRefused)) await this.close();
      throw error;
    } finally {
      await this.slot.endCall();
    }
  }

  async tools(signal: AbortSignal, include: (tool: unknown) => boolean = () => true, startupMs = STARTUP_MS, observer?: AppObserver, directoryEligible = false): Promise<unknown[]> {
    const deadline = Date.now() + startupMs;
    const remaining = () => {
      if (Date.now() >= deadline) throw new Error("MCP startup timed out");
      return deadline - Date.now();
    };
    const handshake = { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "openbot-chat", version: "1" } };
    let initialized: unknown;
    if (observer?.mount.extension) {
      try { initialized = await this.call("initialize", withUiExtension(handshake), signal, remaining(), true); }
      catch (error) {
        if (!(error instanceof McpRequestRefused)) throw error;
        initialized = await this.call("initialize", handshake, signal, remaining());
      }
    } else {
      initialized = await this.call("initialize", handshake, signal, remaining());
    }
    if (!object(initialized)) throw new Error("MCP initialization returned an invalid result");
    observer?.initialized(initialized);
    if (signal.aborted) throw aborted();
    this.write({ jsonrpc: "2.0", method: "notifications/initialized" });
    const tools: unknown[] = [];
    const cursors = new Set<string>();
    let bytes = 0;
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result = await this.call("tools/list", cursor ? { cursor } : {}, signal, remaining());
      if (!object(result) || !Array.isArray(result.tools)) throw new Error("MCP tools/list returned an invalid result");
      observer?.listed(result);
      const visible = result.tools.filter((tool) => modelVisible(tool) && include(tool));
      bytes += Buffer.byteLength(JSON.stringify(visible));
      if (bytes > CATALOG_BYTES) throw new Error("MCP tool catalog exceeds the 1MB limit");
      tools.push(...visible);
      const limit = directoryEligible ? 2_048 : TOOL_COUNT;
      if (tools.length > limit) throw new Error("MCP tool count exceeds the " + limit + "-tool limit");
      if (result.nextCursor === undefined) return tools;
      if (typeof result.nextCursor !== "string" || !result.nextCursor || cursors.has(result.nextCursor)) throw new Error("MCP tools/list returned an invalid pagination cursor");
      cursors.add(result.nextCursor);
      cursor = result.nextCursor;
    }
    throw new Error("MCP tools/list exceeded the pagination limit");
  }
}

export function trimmedToolsNotice(trimmed: readonly TrimmedChatMcpServer[]): string | undefined {
  if (!trimmed.length) return undefined;
  const servers = trimmed.map(({ server, listed, of }) => `"${server}" listed ${listed} of ${of} tools`).join(", ");
  return `${servers} to fit the model's ${TOOL_COUNT}-tool limit; the rest are left out of this turn.`;
}

function boundedText(value: string): string {
  const bytes = Buffer.from(value);
  if (bytes.length <= OUTPUT_BYTES) return value;
  let end = OUTPUT_BYTES;
  while ((bytes[end] & 0xc0) === 0x80) end -= 1;
  return `${bytes.subarray(0, end).toString()}\n[MCP result truncated at 50KB; request less output.]`;
}

/** Smaller models fill optional fields with "" instead of omitting them; for these a blank means omitted. */
const BUILT_IN_BROWSER_BLANK_MEANS_OMITTED: Record<string, readonly string[]> = {
  agent_browser_read: ["url"],
};

function omitBlankDefaults(builtInBrowser: boolean, tool: string, args: unknown) {
  if (!builtInBrowser || !object(args)) return;
  for (const field of BUILT_IN_BROWSER_BLANK_MEANS_OMITTED[tool] ?? []) {
    const value = args[field];
    if (typeof value === "string" && !value.trim()) delete args[field];
  }
}

/** Under `schemaProfile` the model reads each tool's schema fitted to its provider; calls are still checked against the full one. */
export async function mountChatTools(integrations: SendTurnInput["integrations"], signal: AbortSignal, computerUse = false, toolScope?: ToolScope, callTimeoutMs: number = DEFAULT_CALL_MS,
  schemaProfile?: ToolSchemaProfile, browserLookup = false, optimization?: SendTurnInput["optimization"], contextWindow?: number, workerComputer?: ChatTransport,
  workerData?: ChatTransport, identity?: { threadId: string; turnId: string }): Promise<ChatToolSession> {
  const parsed = parseToolScope(toolScope);
  if (!parsed.ok) throw new Error(parsed.error);
  const scope = parsed.scope;
  const servers: Array<[string, Server | ChatTransport]> = [];
  const observers = new Map<string, AppObserver>();
  const searchable = new Set<string>();
  const eligible = (server: string) => scope === undefined || canUseMcpServer(scope, server);
  if (workerData) {
    if (integrations || workerComputer || !eligible("data")) throw new Error("Incompatible Data task");
    servers.push(["data", workerData]);
  }
  if (workerComputer) {
    if (integrations || !computerUse || !eligible("computer")) throw new Error("Incompatible desktop task");
    servers.push(["computer", workerComputer]);
  }
  if (computerUse && integrations?.localComputer && eligible("computer")) servers.push(["computer", integrations.localComputer]);
  if (computerUse && integrations?.browser && eligible("browser")) servers.push(["browser", integrations.browser]);
  // Security: a selection matches the name in the call, so with one the agents server is never bridged.
  const agentsServer = integrations?.agents && scope !== undefined ? unbridgedServer(integrations.agents) : integrations?.agents;
  if (agentsServer && eligible("agents")) servers.push(["agents", agentsServer]);
  const directCount = servers.length;
  if (integrations?.composio && eligible("composio")) servers.push(["composio", integrations.composio]);
  if (integrations?.composioOwn && eligible(OWN_APPS_SERVER)) servers.push([OWN_APPS_SERVER, integrations.composioOwn]);
  const coreCount = servers.length;
  if (integrations?.data && eligible("data")) servers.push(["data", integrations.data]);
  if (integrations?.highlevel && eligible("highlevel")) servers.push(["highlevel", integrations.highlevel]);
  if (integrations?.device && eligible("device")) servers.push(["device", integrations.device]);
  const builtIns = servers.length;
  const builtInNames = new Set(servers.map(([name]) => name));
  const configuredServers = Object.entries(integrations?.custom ?? {}).filter(([name]) => eligible(name) && !builtInNames.has(name));
  const sharesByName = menuShares([
    ...servers.slice(coreCount).map(([name]) => name),
    ...configuredServers.map(([name]) => name),
  ], contextWindow);
  let beforeBytes = 2;
  let deferredServers = 0;
  const besideBrowser = !!workerComputer || servers.some(([, descriptor]) => descriptor === integrations?.browser);
  for (const [name, server] of configuredServers) {
    const remote = remoteMcpSpec(server) !== undefined;
    const apps = appMountFor(name, { integrations });
    if (apps && !remote) observers.set(name, new AppObserver(apps));
    const stdio = mcpStdioServer(server, { nodeEnv: { ELECTRON_RUN_AS_NODE: "1" }, ...(remote ? { directory: { name, chars: sharesByName.get(name), ...(scope ? { toolScope: scope } : {}) } } : {}), ...(apps && remote ? { apps } : {}) });
    if (!stdio) throw new Error("MCP server configuration is invalid");
    if (remote) searchable.add(name);
    servers.push([name, { command: stdio.command, args: stdio.args ?? [], env: stdio.env ?? {} }]);
  }
  if (servers.length > 32) throw new Error("MCP server count exceeds the 32-server limit");
  const clients: ChatTransport[] = [];
  const skippable = new Set(configuredServers.map(([name]) => name));
  const skipped: SkippedChatMcpServer[] = [];
  const trimmed: TrimmedChatMcpServer[] = [];
  const started = new Map<string, ChatTransport>();
  let closed = false;
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closing) return closing;
    closed = true;
    signal.removeEventListener("abort", cancel);
    closing = Promise.allSettled(clients.map((client) => client.close())).then((results) => {
      if (results.some((result) => result.status === "rejected")) throw new UnverifiedChatStopError("MCP server shutdown could not be confirmed; execution outcome may be uncertain");
    });
    return closing;
  };
  const cancel = () => { void close().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  const definitions: ChatToolDefinition[] = [];
  const registered = new Map<string, RegisteredTool>();
  try {
    if (signal.aborted) throw aborted();
    // Concurrent starts, consumed in config order so names and collision suffixes stay stable.
    const mounts = await Promise.allSettled(servers.map(async ([name, descriptor], index) => {
      if (signal.aborted || closed) throw aborted();
      const connect = (server: Server) => {
        const cacheKey = index < builtIns ? lazyCatalogKey(name, server, scope) : undefined;
        const start = () => new ChatMcpClient(server, computerUse);
        return cacheKey ? lazyTransport(cacheKey, start) : start();
      };
      const client = "command" in descriptor ? connect(descriptor) : descriptor;
      clients.push(client);
      started.set(name, client);
      const computer = descriptor === integrations?.localComputer || descriptor === workerComputer;
      const keeps = (tool: unknown) => !computer || !object(tool) || typeof tool.name !== "string" ||
        (listsComputerTool(tool.name, besideBrowser) && !(browserLookup && besideBrowser && !scope && DESKTOP_DISCOVERY.has(tool.name)));
      const include = (tool: unknown) => keeps(tool) && (scope === undefined || (object(tool) && typeof tool.name === "string"
        && ((searchable.has(name) && isDirectoryTool(tool.name)) || allowsTool(scope, { kind: "mcp", server: name, name: tool.name }))));
      const tools = await client.tools(signal, include, searchable.has(name) ? REMOTE_MCP_STARTUP_MS : STARTUP_MS, observers.get(name), index >= coreCount);
      if (!tools.length && scope === undefined && descriptor === integrations?.localComputer) throw new Error("The Local VM listed no tools");
      // Harness mounts are known by descriptor, never by a name a configured server could claim. A grant
      // hashes the descriptor (no credential kept); machine bridges mint a bearer per turn, so theirs last a turn.
      const launch = descriptor === workerComputer || descriptor === workerData ? "worker" : createHash("sha256").update(JSON.stringify(descriptor)).digest("hex");
      return { name, client, launch, builtInBrowser: descriptor === integrations?.browser, agents: descriptor === agentsServer,
        hostComputer: descriptor === integrations?.localComputer && integrations?.localComputer?.scope === "local-computer", tools };
    }));
    const reserved = mounts.map((mount, index) => {
      if (index < directCount || index >= builtIns || mount.status !== "fulfilled" || !mount.value.tools.length) return 0;
      return index < coreCount ? Math.min(DIRECTORY_SIZE, mount.value.tools.length) : DIRECTORY_SIZE;
    });
    let remaining = reserved.reduce<number>((sum, count) => sum + count, 0);
    const shares = shareToolBudget(mounts.flatMap((mount, index) => index < directCount && mount.status === "fulfilled"
      ? [{ name: String(index), tools: mount.value.tools.length, agents: mount.value.agents }] : [])
      .sort((a, b) => Number(b.agents) - Number(a.agents)), MCP_TOOL_COUNT - remaining);
    for (const [index, mount] of mounts.entries()) {
      remaining -= reserved[index]!;
      const configured = servers[index]![0];
      if (signal.aborted || closed) throw aborted();
      const skip = async (error: unknown) => {
        const reason = error instanceof Error ? error.message : "MCP server failed to start";
        skipped.push({ server: configured, reason });
        console.warn(`chat-mcp: skipping MCP server "${configured}" for this turn: ${reason}`);
        await started.get(configured)?.close();
      };
      if (mount.status === "rejected") {
        if (!skippable.has(configured)) throw mount.reason;
        await skip(mount.reason);
        continue;
      }
      const { name: server, client, launch, builtInBrowser, agents, hostComputer, tools: offered } = mount.value;
      const tools = capToolList(offered, shares.get(String(index)));
      if (tools.length < offered.length) {
        trimmed.push({ server, listed: tools.length, of: offered.length });
        console.warn(`chat-mcp: "${server}" listed ${tools.length} of ${offered.length} tools to fit the model's ${TOOL_COUNT}-tool limit`);
      }
      const staged: Array<{ tool: RegisteredTool; definition: ChatToolDefinition }> = [];
      try {
        const originalNames = new Set<string>();
        const stagedNames = new Set<string>();
        for (const tool of tools) {
          if (!object(tool) || typeof tool.name !== "string" || !tool.name.trim() || originalNames.has(tool.name)) throw new Error("MCP server advertised an invalid or duplicate tool name");
          originalNames.add(tool.name);
          if (index < directCount && definitions.length + staged.length >= MCP_TOOL_COUNT) throw new Error("MCP tool count exceeds the 128-tool limit");
          if (!object(tool.inputSchema) || tool.inputSchema.type !== "object") throw new Error("MCP tools require an object input schema");
          if (Buffer.byteLength(JSON.stringify(tool.inputSchema)) > SCHEMA_BYTES) throw new Error("MCP tool schema exceeds the 64KB limit");
          let schema: RegisteredTool["schema"];
          const defer = index >= coreCount && !searchable.has(server) && tools.length > LISTED_TOOLS_MAX;
          try { schema = defer ? deferredValidator(tool.inputSchema) : cachedToolCheck(tool.inputSchema); }
          catch { skipped.push({ server, reason: `Tool ${tool.name} schema could not be validated; other valid tools remain available` }); continue; }
          const [listed] = schemaProfile ? fitToolList([tool], schemaProfile, (line) => console.warn(`chat-mcp: ${server}: ${line}`)) : [tool];
          if (!object(listed) || !object(listed.inputSchema)) continue;
          const parameters = { ...listed.inputSchema };
          const constraints: Record<string, unknown> = {};
          if (computerUse) {
            for (const key of ["anyOf", "oneOf", "allOf", "not"]) {
              if (key in parameters) { constraints[key] = parameters[key]; delete parameters[key]; }
            }
          }
          const description = (typeof listed.description === "string" ? listed.description : "Configured MCP tool") +
            (Object.keys(constraints).length ? " Additional argument constraints (validated before execution): " + JSON.stringify(constraints) : "");
          const base = chatToolName(server, tool.name);
          let name = base;
          const taken = (candidate: string) => registered.has(candidate) || stagedNames.has(candidate);
          for (let index = 2; taken(name); index += 1) { const suffix = `_${index}`; name = base.slice(0, 64 - suffix.length) + suffix; }
          stagedNames.add(name);
          staged.push({ tool: { client, server, launch, builtInBrowser, agents, hostComputer, name: tool.name, schema, searched: searchable.has(server) },
            definition: { type: "function", function: { name, description, parameters } } });
        }
        const original = staged.map(entry => ({ name: entry.tool.name, description: entry.definition.function.description, inputSchema: entry.definition.function.parameters }));
        const rawBytes = Buffer.byteLength(JSON.stringify(staged.map(entry => entry.definition))) - 2;
        const chars = sharesByName.get(server);
        const menuLimit = index < builtIns ? Math.min(chars ?? Infinity, OPTIONAL_MENU_CHARS) : chars;
        const crowded = staged.length > DIRECTORY_SIZE && definitions.length + staged.length + remaining > MCP_TOOL_COUNT;
        const optional = index >= directCount && !searchable.has(server) && staged.length > 0;
        if (optional && (crowded || (index >= coreCount && needsDirectory(original, menuLimit ?? 0)))) {
          const validators = new Map(staged.map(entry => [entry.tool.name, entry.tool.schema]));
          const directory = new ToolDirectory(original, {
            check: (tool, args) => validators.get(tool.name)?.(args) ? undefined : ["Arguments do not match the original input schema."],
          });
          staged.length = 0;
          for (const entry of directory.listed({ server })) {
            const method = String(entry.name);
            const parameters = entry.inputSchema as Record<string, unknown>;
            const name = chatToolName(server, method);
            if (registered.has(name)) throw new Error("MCP directory name collision");
            staged.push({ tool: { client, server, launch, builtInBrowser, agents, hostComputer, name: method, schema: cachedToolCheck(parameters), searched: true, directory },
              definition: { type: "function", function: { name, description: String(entry.description), parameters } } });
          }
        } else if (index < coreCount && original.length && (agents || builtInBrowser || server === "computer")) {
          const envelope = rawBytes + 2 - definitionListBytes(original);
          const fit = fitDefinitions(original, agents ? 32_000 : builtinSchemaBudget(envelope));
          staged.forEach((entry, i) => {
            entry.definition.function.description = fit.tools[i]!.description;
            entry.definition.function.parameters = fit.tools[i]!.inputSchema;
          });
        }
        if (definitions.length + staged.length > MCP_TOOL_COUNT) throw new Error("MCP tool count exceeds the 128-tool limit");
        if (Buffer.byteLength(JSON.stringify([...definitions, ...staged.map((entry) => entry.definition)])) > CATALOG_BYTES) throw new Error("MCP tool catalog exceeds the 1MB limit");
        if (staged.some(entry => entry.tool.searched && entry.tool.name === CALL_TOOL)) deferredServers++;
        if (rawBytes) beforeBytes += rawBytes + (beforeBytes === 2 ? 0 : 1);
      } catch (error) {
        if (!skippable.has(server)) throw error;
        await skip(error);
        continue;
      }
      for (const { tool, definition } of staged) {
        registered.set(definition.function.name, tool);
        definitions.push(definition);
      }
      if (!staged.length && tools.length) await client.close();
      // Unlisted, so a call by an alias in an earlier tool call reaches the agents server, which runs it as its action
      // tool; the server holds it to that tool's full schema.
      if (agents) {
        for (const [alias, { tools: targets }] of Object.entries(AGENTS_TOOL_ALIASES)) {
          const listed = staged.find((entry) => targets.includes(entry.tool.name));
          const name = chatToolName(server, alias);
          if (listed && !registered.has(name)) registered.set(name, { ...listed.tool, name: alias, schema: cachedToolCheck({ type: "object" }) });
        }
      }
    }
    if (workerData && !registered.has(chatToolName("data", "data_describe"))) throw new Error("Laptop Data unavailable");
    if (workerComputer && !registered.has(chatToolName("computer", "get_desktop_state"))) throw new Error("Shared desktop unavailable");
    if (signal.aborted || closed) throw aborted();
  } catch (error) { await close(); throw error; }
  if (optimization) optimization.delivery.toolMenu = {
    beforeBytes, listedBytes: Buffer.byteLength(JSON.stringify(definitions)), searched: deferredServers,
  };
  const target = (tool: { name: string; searched: boolean }, args: unknown) => tool.searched ? directoryCallTarget(tool.name, args) : tool.name;
  const validate = (name: string, args: unknown) => {
    if (closed || signal.aborted) throw new ChatToolSessionError("MCP session closed");
    const tool = registered.get(name);
    if (!tool) throw new Error("The requested tool was not advertised for this turn");
    const inner = object(args) ? args.arguments ?? {} : {};
    const excluded = (runs: string | undefined, runArgs: unknown = args ?? {}) => scope !== undefined && runs !== undefined
      && !allowsTool(scope, { kind: "mcp", server: tool.server, name: runs }, runArgs);
    // A directory mistake ran nothing and must not end the turn as a failed call.
    const directory = tool.searched && isDirectoryTool(tool.name);
    // Security: should a bridged agents server answer here, use_tool is also judged by the tool it names.
    if (!directory && (excluded(tool.name) || (tool.agents && excluded(bridgedCallTarget(tool.name, args), inner)))) throw new Error("Tool selection excludes this tool");
    omitBlankDefaults(tool.builtInBrowser, tool.name, args);
    if (!object(args) || (!directory && !tool.schema(args))) throw new Error("Tool arguments do not match the advertised input schema; use its required fields and types");
    if (tool.searched && excluded(target(tool, args), inner)) throw new Error("Tool selection excludes this tool");
  };
  const canRead = [...registered.values()].some(t => t.agents && t.name === "tool_result_read");
  const view = (name: string, args: Record<string, unknown>): ChatToolCallView => {
    const tool = registered.get(name);
    const runs = tool ? target(tool, args) : name;
    if (runs === undefined || tool?.agents || (workerComputer && tool?.client === workerComputer) || (workerData && tool?.client === workerData)) return { title: name, input: args, ask: false };
    const grant = tool && !tool.hostComputer ? JSON.stringify([tool.server, tool.launch, runs]) : undefined, permissionTool = tool ? `mcp__${tool.server}__${runs}` : undefined;
    if (!tool?.searched || tool.name !== CALL_TOOL) return { title: name, permissionTool, input: args, ask: true, ...(grant ? { grant } : {}) };
    return { title: chatToolName(tool.server, runs), permissionTool, input: object(args.arguments) ? args.arguments : {}, ask: true, ...(grant ? { grant } : {}) };
  };
  return {
    definitions, skipped, trimmed, validate, view, close,
    async execute(name, args, callSignal, itemId) {
      validate(name, args);
      if (callSignal.aborted) { await close(); throw aborted(); }
      const tool = registered.get(name)!;
      try {
        let method = tool.name;
        let input = args;
        if (tool.directory) {
          const answer = method === SEARCH_TOOL ? { answer: await tool.directory.search(args) }
            : method === CALL_TOOL ? tool.directory.call(args) : { answer: tool.directory.describe(args) };
          if ("answer" in answer) return { text: boundedText(imageSafeText(answer.answer.content.map(part => part.text).join("\n"))), ok: !answer.answer.isError };
          method = answer.name;
          input = answer.arguments;
        }
        const run = () => tool.client.call("tools/call", { name: method, arguments: input }, AbortSignal.any([signal, callSignal]), callTimeoutMs);
        const recorder = trajectorySink();
        const raw = recorder && identity && !tool.agents && !tool.builtInBrowser && (!tool.hostComputer || tool.client === workerComputer)
          ? await captureResult(recorder, { ...identity, itemId, tool: method, arguments: input,
            surface: tool.client === workerComputer ? "cua" : surfaceFor(method) }, run) : await run();
        if (signal.aborted || callSignal.aborted) throw aborted();
        const result = optimization && object(raw) ? optimization.external(tool.server, method, input, raw, canRead) : raw;
        if (!object(result) || !Array.isArray(result.content) || (result.isError !== undefined && typeof result.isError !== "boolean")) throw new Error("MCP tool returned an invalid result; execution outcome may be uncertain");
        observers.get(tool.server)?.returned({ name: method, arguments: input }, result);
        const parts: string[] = [];
        const images: ChatImagePart[] = [];
        let unsupported = 0;
        for (const item of result.content) {
          if (!object(item) || typeof item.type !== "string" || (item.type === "text" && typeof item.text !== "string")) throw new Error("MCP tool returned invalid content; execution outcome may be uncertain");
          if (item.type === "text") parts.push(imageSafeText(item.text as string));
          else if (computerUse && item.type === "image") images.push(chatImage(item));
          else unsupported += 1;
        }
        if (result.structuredContent !== undefined) {
          const structured = imageSafeText(JSON.stringify(result.structuredContent));
          if (!parts.includes(structured)) parts.push(structured);
        }
        if (unsupported) parts.unshift(`[${unsupported} unsupported MCP content item(s) omitted. The operation may have taken effect, but its full result cannot be represented; inspect its state before retrying.]`);
        return { text: boundedText(parts.join("\n") || (images.length ? "Screenshot captured." : "(empty result)")), ok: result.isError !== true && unsupported === 0,
          ...(images.length ? { images } : {}) };
      } catch (error) {
        await close();
        throw new ChatToolSessionError(error instanceof Error ? error.message : "MCP transport failed; execution outcome may be uncertain");
      }
    },
  };
}
