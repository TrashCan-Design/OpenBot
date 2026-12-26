import { LISTED_CHARS_MAX, searchesCatalog, type CatalogTool } from "./mcp-directory.ts";

export const DIRECTORY_SIZE = 3;
export const OPTIONAL_MENU_CHARS = 4_096;

export function menuChars(window?: number) {
  const tokens = window && Number.isFinite(window) && window > 0 ? window : 128_000;
  return Math.min(LISTED_CHARS_MAX, Math.floor(tokens * 0.1 * 4));
}

export function needsDirectory(tools: readonly CatalogTool[], chars: number) {
  return searchesCatalog(tools) || (tools.length > 0 && JSON.stringify(tools).length > chars);
}

export function menuShares(servers: readonly string[], window?: number) {
  const share = Math.floor(menuChars(window) / Math.max(1, servers.length));
  return new Map(servers.map(name => [name, share]));
}
