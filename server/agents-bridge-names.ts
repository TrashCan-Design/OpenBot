// The name a call made through the agents tool bridge is read as. Imports no engine driver.
import { AGENTS_TOOL_ALIASES } from "../shared/agents-tool-names.ts";

import { bridgedCallTitle } from "./drivers/agents-bridge.ts";
import { catalogToolNames } from "./drivers/agents-catalog.ts";

/** Every catalog tool's name, whoever may call it, and every alias a call may still use. */
export const CATALOG_TOOL_NAMES: ReadonlySet<string> = new Set([...catalogToolNames(), ...Object.keys(AGENTS_TOOL_ALIASES)]);

/** A call's name with a bridged call read as the tool it ran. With `serverNamed`, only a title that names
 * the agents server is read: a bare `use_tool` on an engine that omits the server (Codex) could be any server's. */
export function bridgedCallName(title: string, input: unknown, options: { serverNamed?: boolean } = {}): string {
  return bridgedCallTitle(title, input, (name) => CATALOG_TOOL_NAMES.has(name), options.serverNamed !== true);
}
