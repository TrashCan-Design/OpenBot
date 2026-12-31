import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertCodexMcpRegistration, resolveCodexMcpServer } from "./codex-mcp.ts";

describe("Codex MCP registration", () => {
  const mount = { command: "/fixture/node", args: ["/fixture/computer.mjs"], env: { COMPUTER_TOKEN: "private-fixture" } };
  const selected = new Map([["computer", mount]]);
  const approvals = new Map([["computer", "auto" as const]]);
  const entry = { command: mount.command, args: mount.args, env_vars: ["COMPUTER_TOKEN"], default_tools_approval_mode: "auto" };

  it.each([undefined, {}, { computer: { ...entry, enabled: false } }, { computer: { ...entry, command: "other" } },
    { computer: { ...entry, args: [] } }, { computer: { ...entry, env_vars: [] } }])("rejects a missing, disabled or altered mount before any prompt: %j", mcp_servers => {
    for (const scoped of [true, false]) {
      expect(() => assertCodexMcpRegistration({ mcp_servers }, selected, approvals, scoped)).toThrow("No prompt was sent");
    }
  });

  it("keeps selected approvals and credential isolation fail-closed", () => {
    expect(() => assertCodexMcpRegistration({ mcp_servers: { computer: entry } }, selected, approvals, true)).not.toThrow();
    expect(() => assertCodexMcpRegistration({ mcp_servers: { computer: { ...entry, default_tools_approval_mode: "approve" } } }, selected, approvals, true)).toThrow("did not register");
    for (const changed of [{ env: { TOKEN: "secret" } }, { tools: { click: {} } }]) {
      expect(() => assertCodexMcpRegistration({ mcp_servers: { computer: { ...entry, ...changed } } }, selected, approvals, true)).toThrow("outside the selected configuration");
    }
  });

  it("resolves a Windows npm stdio shim to its executable without a shell and preserves spaces and JSON arguments", () => {
    const directory = mkdtempSync(join(tmpdir(), "codex MCP windows "));
    const platform = process.platform;
    try {
      const executable = join(directory, "native.exe");
      const shim = join(directory, "computer.cmd");
      writeFileSync(executable, "fixture");
      writeFileSync(shim, '"%dp0%\\native.exe" %*\n');
      Object.defineProperty(process, "platform", { value: "win32", configurable: true });
      const server = { command: shim, args: ["mcp", '{"path":"C:\\\\Program Files\\\\fixture"}'], env: { COMPUTER_TOKEN: "fixture-secret" } };
      expect(resolveCodexMcpServer(server, { PATH: directory })).toEqual({ ...server, command: executable });
    } finally {
      Object.defineProperty(process, "platform", { value: platform, configurable: true });
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
