import { createHash } from "node:crypto";
import { isConnectedAppsServer } from "../../shared/own-apps.ts";
import { SPAWNED_PROXIES } from "../proxy-paths.ts";
import type { ChatMcpClient } from "./chat-mcp-tools.ts";

export type ChatTransport = Pick<ChatMcpClient, "tools" | "call" | "close">;

export function lazyCatalogKey(name: string, server: { command: string; args: string[]; env: Record<string, string> }, scope: unknown) {
  if (!isConnectedAppsServer(name) || server.command !== process.execPath || server.args[0] !== SPAWNED_PROXIES.connectors ||
    !server.env.OMB_BOT_ID || !server.env.OMB_THREAD_ID) return;
  return createHash("sha256").update(JSON.stringify([name, server, scope])).digest("hex");
}

const entries = new Map<string, { tools: unknown[]; expires: number }>();
const digest = (tools: unknown[]) => createHash("sha256").update(JSON.stringify(tools)).digest("hex");

export function lazyTransport(key: string, start: () => ChatTransport, now = Date.now): ChatTransport {
  let active: ChatTransport | undefined;
  let ready: Promise<boolean> | undefined;
  let closed = false;
  let verify: ((signal: AbortSignal) => Promise<boolean>) | undefined;
  return {
    async tools(signal, include, timeout) {
      if (closed || signal.aborted) throw new Error("MCP session closed");
      const cached = entries.get(key);
      if (cached && now() < cached.expires) {
        verify = async callSignal => {
          active = start();
          const current = await active.tools(callSignal, include, timeout);
          return digest(current) === digest(cached.tools);
        };
        return cached.tools;
      }
      entries.delete(key);
      active = start();
      const tools = await active.tools(signal, include, timeout);
      if (tools.length && !closed && !signal.aborted && Buffer.byteLength(JSON.stringify(tools)) <= 128 * 1024) {
        entries.set(key, { tools, expires: now() + 600_000 });
        if (entries.size > 64) entries.delete(entries.keys().next().value!);
      }
      return tools;
    },
    async call(method, params, signal, timeout) {
      try {
        if (closed || signal.aborted) throw new Error("MCP session closed");
        // A cached menu never authorizes execution. Check the live selection and schemas before dispatch.
        if (verify && !await (ready ??= verify(signal))) {
          entries.delete(key);
          return { isError: true, content: [{ type: "text", text: "Connected tools changed. The action was not performed. Start a new turn to refresh them." }] };
        }
        if (!active || closed || signal.aborted) throw new Error("MCP session closed");
        const result = await active.call(method, params, signal, timeout);
        if (!result || typeof result !== "object" || Reflect.get(result, "isError") || !Array.isArray(Reflect.get(result, "content"))) entries.delete(key);
        return result;
      } catch (error) {
        entries.delete(key);
        throw error;
      }
    },
    async close() {
      closed = true;
      await active?.close();
    },
  };
}
