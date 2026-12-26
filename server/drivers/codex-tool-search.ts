import { canUseMcpServer } from "../../shared/tool-scope.ts";
import type { SendTurnInput } from "../contracts.ts";
import { menuShares, OPTIONAL_MENU_CHARS } from "../mcp-tool-menu.ts";
import { modelContextWindow } from "../model-context-window.ts";

const optional = ["data", "highlevel", "device", "phone"] as const;

export function codexToolSearch(turn: SendTurnInput, window?: number) {
  const mounts = turn.integrations;
  const custom = mounts?.custom ?? {};
  const eligible = [...optional.filter(name => mounts?.[name]), ...Object.keys(custom)]
    .filter(name => canUseMcpServer(turn.toolScope, name));
  const shares = menuShares(eligible, window ?? modelContextWindow(turn.model));
  return (name: string, server: unknown) => {
    const share = shares.get(name);
    if (share === undefined) return undefined;
    const known = (Object.hasOwn(custom, name) && custom[name] === server)
      || optional.some(key => key === name && mounts?.[key] === server);
    return known ? Math.min(share, OPTIONAL_MENU_CHARS) : undefined;
  };
}
