#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const engine = process.argv[1]!;
const command = process.argv[2];
const session = process.env.AGENT_BROWSER_SESSION ?? "default";
const stateFile = `${engine}.sessions.json`;
const sessions = (): string[] => existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : [];
const reply = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
appendFileSync(`${engine}.log`, `${session} ${command}\n`);

if (command === "--version") console.log("agent-browser 0.37.0");
else if (command === "session" && process.argv[3] === "list") reply({ success: true, data: { sessions: sessions() } });
else if (command === "open") {
  writeFileSync(stateFile, JSON.stringify([...new Set([...sessions(), session])]));
  reply({ success: true });
} else if (command === "close") {
  writeFileSync(stateFile, JSON.stringify(sessions().filter(name => name !== session)));
  reply({ success: true });
} else if (command === "set" && process.argv[3] === "viewport") {
  reply({ success: true, data: { width: Number(process.argv[4]), height: Number(process.argv[5]) } });
} else if (command === "mcp") {
  let initialized = false;
  createInterface({ input: process.stdin }).on("line", line => {
    const frame = JSON.parse(line) as { id?: number; method: string; params?: { protocolVersion?: string; name?: string } };
    const result = (value: unknown) => reply({ jsonrpc: "2.0", id: frame.id, result: value });
    const error = (code: number, message: string) => reply({ jsonrpc: "2.0", id: frame.id, error: { code, message } });
    if (frame.method === "initialize") {
      result({ protocolVersion: frame.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "synthetic-browser", version: "1" } });
    } else if (frame.method === "notifications/initialized") initialized = true;
    else if (frame.id !== undefined && !initialized) error(-32002, "Initialize the browser fixture first.");
    else if (frame.method === "tools/list") result({ tools: [{ name: "agent_browser_tab_list", description: "List the synthetic session's tabs.", inputSchema: { type: "object", properties: {}, additionalProperties: false } }] });
    else if (frame.method === "tools/call" && frame.params?.name === "agent_browser_tab_list") {
      result({ content: [{ type: "text", text: JSON.stringify({ tool: frame.params.name, session, tabs: [] }) }] });
    } else if (frame.id !== undefined) error(-32601, "Unsupported browser fixture request.");
  });
} else {
  reply({ success: false, error: "Unsupported browser fixture command." });
  process.exitCode = 1;
}
