import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

import { audienceHomes } from "../engine-homes/layout.ts";

type Actor = { botId: string; threadId: string };
const OUTPUTS = ".fixture-engine-output";
const validId = (value: string) => /^[A-Za-z0-9_-]+$/.test(value);

export function fixtureEngineInputs(home: string): string {
  return join(home, "fixture-engine-inputs");
}

export function configureFixtureEngineOutputs(): void {
  const argv = process.argv.slice(2);
  const configPath = argv[argv.indexOf("--mcp-config") + 1];
  if (!argv.includes("--mcp-config") || !configPath) return;
  const agents = JSON.parse(readFileSync(configPath, "utf8")).mcpServers?.agents?.env;
  if (!agents?.OMB_BOT_ID || !agents?.OMB_THREAD_ID) throw new Error("Fixture engine has no conversation identity");
  const actor = { botId: agents.OMB_BOT_ID, threadId: agents.OMB_THREAD_ID };
  if (!validId(actor.botId) || !validId(actor.threadId)) throw new Error("Invalid fixture conversation identity");
  process.env.FAKE_CLAUDE_FIXTURE_ACTOR = JSON.stringify(actor);
  const dir = join(process.env.HOME ?? process.cwd(), OUTPUTS, actor.botId, actor.threadId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const key of ["FAKE_CLAUDE_DUMP", "FAKE_CLAUDE_TEXT_DUMP", "FAKE_CLAUDE_SHELL_LOG", "FAKE_CLAUDE_TEXT_LOG"]) {
    const file = process.env[key];
    if (file) process.env[key] = join(dir, basename(file));
  }
  if (process.env.FAKE_CLAUDE_ROOM_PLAN) {
    process.env.FAKE_CLAUDE_ROOM_EVIDENCE = join(dir, `${basename(process.env.FAKE_CLAUDE_ROOM_PLAN)}.evidence.jsonl`);
  }
}

function outputRoots(home: string): string[] {
  const data = join(home, ".openmausbot");
  const children = (dir: string): string[] => {
    try { return readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => join(dir, entry.name)); }
    catch { return []; }
  };
  return [home, ...audienceHomes(data), ...children(join(data, "workspaces")),
    ...children(join(data, "task-workspaces")).flatMap(children), ...children(join(data, "group-workspaces"))].map(dir => join(dir, OUTPUTS));
}

function outputPaths(home: string, name: string, actor: Partial<Actor>): string[] {
  if (basename(name) !== name || Object.values(actor).some(id => !validId(id))) throw new Error("Invalid fixture output selector");
  const dirs = (path: string) => {
    try { return readdirSync(path, { withFileTypes: true }).filter(entry => entry.isDirectory() && validId(entry.name)).map(entry => entry.name).sort(); }
    catch { return []; }
  };
  return outputRoots(home).flatMap(root => (actor.botId ? [actor.botId] : dirs(root)).flatMap(botId =>
    (actor.threadId ? [actor.threadId] : dirs(join(root, botId))).map(threadId => join(root, botId, threadId, name))));
}

export function fixtureOutputFile(home: string, name: string, actor: Actor): string {
  const paths = outputPaths(home, name, actor).filter(existsSync);
  if (paths.length > 1) throw new Error(`Ambiguous fixture output for ${actor.botId}/${actor.threadId}/${name}`);
  return paths[0] ?? join(home, OUTPUTS, actor.botId, actor.threadId, name);
}

export function clearFixtureOutput(home: string, name: string, actor: Actor): void {
  for (const path of outputPaths(home, name, actor)) rmSync(path, { force: true });
}

export function fixtureOutputRows<T extends Partial<Actor>>(home: string, name: string, actor: Partial<Actor> = {}): T[] {
  return outputPaths(home, name, actor).filter(existsSync).flatMap(path => {
    const parts = path.split(/[\\/]/);
    const threadId = parts.at(-2), botId = parts.at(-3);
    return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map(line => {
      const row = JSON.parse(line) as T;
      if (row.botId !== botId || row.threadId !== threadId) throw new Error(`Fixture output identity mismatch: ${name}`);
      return row;
    });
  });
}
