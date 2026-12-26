// Custom MCP servers reach codex as `-c mcp_servers.<name>.…` overrides, which codex merges into a
// same-named config.toml table; a stdio command over a remote `url` is "invalid configuration" and kills
// the turn, so a colliding server mounts under a name of its own.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseToml } from "../toml-lite.ts";
import { codexHome } from "./codex-identity.ts";
import { codexCliOverrides } from "./codex-process.ts";

const HEADER = /^[ \t]*\[[ \t]*mcp_servers[ \t]*\.[ \t]*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([A-Za-z0-9_-]+))[ \t]*[.\]]/gm;

export function mcpServerNamesInToml(toml: string): Set<string> {
  const names = new Set<string>();
  try {
    const servers = parseToml(toml).mcp_servers;
    if (isRecord(servers)) for (const name of Object.keys(servers)) names.add(name);
    return names;
  } catch {}
  for (const match of toml.matchAll(HEADER)) {
    const name = match[1] !== undefined ? match[1].replace(/\\(.)/g, "$1") : match[2] ?? match[3];
    if (name) names.add(name);
  }
  return names;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function codexConfigMcpServerNames(env: Record<string, string | undefined>, cli = "codex"): Set<string> {
  const home = codexHome(env);
  let text = "";
  try {
    if (home) text = readFileSync(join(home, "config.toml"), "utf8");
  } catch {}
  const names = mcpServerNamesInToml(text);
  const { overrides } = codexCliOverrides(cli);
  for (let index = 1; index < overrides.length; index += 2) {
    for (const name of mcpServerNamesInToml(overrides[index]!)) names.add(name);
  }
  return names;
}

export function mountedMcpServerName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  let candidate = `${name}_openmausbot`;
  for (let i = 2; taken.has(candidate); i++) candidate = `${name}_openmausbot${i}`;
  return candidate;
}

/** Disable literal config keys before mounting per-turn servers. Codex splits CLI paths at every dot, so a whole-table override preserves literal names; it must precede the per-mount CLI overrides. */
export function codexMcpDisableArgs(names: ReadonlySet<string>): string[] {
  if ([...names].some((name) => !/^[A-Za-z0-9_-]+$/.test(name))) {
    const tables = [...names].map((name) => `${JSON.stringify(name)} = { enabled = false }`).join(", ");
    return ["-c", `mcp_servers={ ${tables} }`];
  }
  return [...names].flatMap((name) => ["-c", `mcp_servers.${name}.enabled=false`]);
}
