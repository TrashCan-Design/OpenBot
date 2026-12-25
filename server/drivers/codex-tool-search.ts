import { canUseMcpServer } from "../../shared/tool-scope.ts";
import type { SendTurnInput } from "../contracts.ts";
import { menuShares } from "../mcp-tool-menu.ts";
import { modelContextWindow } from "../model-context-window.ts";

export function codexToolSearch(turn: SendTurnInput, window?: number) {
  const custom = turn.integrations?.custom ?? {};
  const eligible = Object.keys(custom).filter(name => canUseMcpServer(turn.toolScope, name));
  const shares = menuShares(eligible, window ?? modelContextWindow(turn.model));
  return (name: string, server: unknown) => Object.hasOwn(custom, name) && custom[name] === server ? shares.get(name) : undefined;
}
