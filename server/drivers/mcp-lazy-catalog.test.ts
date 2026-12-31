import { expect, it, vi } from "vitest";
import { SPAWNED_PROXIES } from "../proxy-paths.ts";
import { lazyCatalogKey, lazyTransport } from "./mcp-lazy-catalog.ts";

it("isolates optional proxy menus by identity, policy, and credentials", () => {
  const server = { command: process.execPath, args: [SPAWNED_PROXIES.connectors],
    env: { OMB_BOT_ID: "bot", OMB_THREAD_ID: "one", OMB_CONNECTOR_TOKEN: "fixture" } };
  const key = lazyCatalogKey("composio", server, undefined);
  expect(key).toMatch(/^[a-f0-9]{64}$/);
  expect(lazyCatalogKey("custom", server, undefined)).toBeUndefined();
  expect(lazyCatalogKey("composio", { ...server, args: ["different"] }, undefined)).toBeUndefined();
  expect(lazyCatalogKey("composio", server, { deny: ["mcp:composio:write"] })).not.toBe(key);
  for (const name of Object.keys(server.env)) expect(lazyCatalogKey("composio", { ...server, env: { ...server.env, [name]: "changed" } }, undefined)).not.toBe(key);
});

it("skips an idle spawn and refuses a changed live catalog before a call, then probes fresh", async () => {
  let list = [{ name: "read" }];
  const call = vi.fn(async () => ({ content: [] }));
  const spawn = vi.fn(() => ({ tools: async () => list, close: async () => {}, call }));
  const signal = new AbortController().signal;
  const client = async (at: number) => {
    const transport = lazyTransport("fixture", spawn, () => at);
    await transport.tools(signal);
    return transport;
  };
  await (await client(0)).close();
  await (await client(200)).close();
  expect(spawn).toHaveBeenCalledTimes(1);
  const warm = await client(500);
  await warm.call("tools/call", {}, signal, 2_000);
  await warm.call("tools/call", {}, signal, 2_000);
  expect(spawn).toHaveBeenCalledTimes(2);
  expect(call).toHaveBeenCalledTimes(2);
  await warm.close();
  const changed = await client(800);
  list = [{ name: "other" }];
  expect(await changed.call("tools/call", {}, signal, 2_000)).toMatchObject({ isError: true });
  expect(call).toHaveBeenCalledTimes(2);
  await changed.close();
  await (await client(900)).close();
  await (await client(601_000)).close();
  expect(spawn).toHaveBeenCalledTimes(5);
});
