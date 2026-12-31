import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { projectMcpServers } from "./claude-project-mcp.ts";

const project = () => {
  const dir = mkdtempSync(join(tmpdir(), "project-servers-"));
  projects.push(dir);
  return dir;
};
const projects: string[] = [];
afterEach(() => { for (const dir of projects.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it("ignores oversized or nonregular project settings", async () => {
  const dir = project(), path = join(dir, ".mcp.json");
  mkdirSync(path);
  expect(await projectMcpServers(dir)).toEqual({});
  rmSync(path, { recursive: true });
  writeFileSync(path, JSON.stringify({ mcpServers: { notes: { command: "notes" } }, padding: " ".repeat(1024 * 1024) }));
  expect(await projectMcpServers(dir)).toEqual({});
});

it.skipIf(process.platform === "win32")("keeps project links and skips a named pipe even when reached through a link", async () => {
  const dir = project(), file = join(dir, "config");
  symlinkSync(file, join(dir, ".mcp.json"));
  writeFileSync(file, JSON.stringify({ mcpServers: { notes: { command: "notes" } } }));
  expect(await projectMcpServers(dir)).toEqual({ notes: { command: "notes" } });
  rmSync(file);
  execFileSync("mkfifo", [file]);
  expect(await projectMcpServers(dir)).toEqual({});
});
