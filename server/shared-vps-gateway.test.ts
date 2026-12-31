import { BrowserTurns } from "./browser-work.ts";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComputerControl } from "./computer-control.ts";
import { TurnResources } from "./turn-resources.ts";
import { SharedVpsCheckpoints } from "./shared-vps-checkpoints.ts";
import { SharedVpsSeat } from "./shared-vps-seat.ts";
import { SharedVpsJournal } from "./shared-vps-journal.ts";
import { SharedVpsGateway, type SharedVpsBackend } from "./shared-vps-gateway.ts";
import { createSharedBrowser, desktopBrowserTool, verifyPageTool } from "./shared-vps-browser.ts";
import { sharedVpsResource } from "./shared-vps.ts";
import { CUA_DRIVER_041_LINUX_TOOLS } from "./testing/cua-driver-tools.ts";
import { capToolList } from "./tool-count-limit.ts";

const target = { alias: "gcp", container: "a".repeat(64) };
const resource = sharedVpsResource(target.alias);
const screen = { content: [{ type: "image", data: "fixture", mimeType: "image/png" }] };
const dirs: string[] = [];
const gateways: SharedVpsGateway[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(gateways.splice(0).map(gateway => gateway.close())); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture(call?: SharedVpsBackend["call"], file?: string, extraTools: unknown[] = []) {
  const resources = new TurnResources(), seat = new SharedVpsSeat(resources, new ComputerControl(), () => {}, new SharedVpsJournal(file));
  const calls: string[] = [];
  const backend: SharedVpsBackend = {
    tools: async () => [...extraTools, ...["click", "get_desktop_state", "list_windows", "list_apps"].map(name => ({ name, inputSchema: { type: "object", additionalProperties: false } }))],
    call: async (method, params, signal, timeout) => {
      calls.push((params as { name: string }).name);
      return call ? call(method, params, signal, timeout) : { content: [{ type: "image", data: "fixture", mimeType: "image/png" }] };
    }, close: async () => {},
  };
  const gateway = new SharedVpsGateway(seat, () => backend); gateways.push(gateway);
  const owner = (id: string) => {
    const record = { threadId: id, generation: "turn" }; let active = true;
    return { record, stop: () => { active = false; resources.release(record); }, caller: {
      owner: `${id}:turn`, active: () => active, claim: async () => { if (!resources.claim(resource, record)) throw new Error("Busy"); },
    } };
  };
  const rpc = (caller: ReturnType<typeof owner>["caller"], name: string, id: string | number = 1) => gateway.rpc(target, caller, { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: {} } });
  return { gateway, seat, resources, owner, rpc, calls };
}

describe("server-owned shared desktop", () => {
  it("prepares a fresh owner observation without launching or admitting a second turn", async () => {
    const f = fixture(), a = f.owner("a"), b = f.owner("b");
    const run = vi.fn(async () => ({ stdout: JSON.stringify({ pid: 123, start: "77", window: 456, profileDevice: 1, profileInode: 2 }), stderr: "" }));
    const openBrowser = createSharedBrowser({ ...target, botId: "a", session: "own", prompt: "Open the site", notify: vi.fn() }, run);
    const prepare = (caller: typeof a.caller, options = {}) => f.gateway.rpc({ ...target, openBrowser, ...options }, caller, {
      jsonrpc: "2.0", method: "tools/call", id: 1, params: { name: "open_bot_browser", arguments: { prepare_only: true } },
    });
    const status = () => f.rpc(a.caller, "get_shared_desktop_status");
    await expect(status()).resolves.toMatchObject({ content: [{ text: expect.stringContaining("Controller: none. Input for this turn: no control") }] });
    await expect(prepare(a.caller, { temporaryProfile: true })).resolves.toMatchObject({ isError: true });
    for (const name of ["open_bot_browser", "get_desktop_state"]) {
      await expect(prepare(a.caller, { toolScope: { deny: ["mcp:computer:" + name] } })).resolves.toMatchObject({ isError: true });
    }
    expect(f.calls).toEqual([]);
    await f.rpc(a.caller, "get_desktop_state");
    expect(f.seat.currentOwner("gcp")).toBeNull();
    await expect(prepare(a.caller)).resolves.toMatchObject({ content: expect.arrayContaining(screen.content) });
    await expect(status()).resolves.toMatchObject({ content: [{ text: expect.stringContaining("Controller: bot. Input for this turn: ready") }] });
    const claim = vi.spyOn(b.caller, "claim");
    await expect(prepare(b.caller)).resolves.toMatchObject({ isError: true });
    expect(claim).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(f.calls).toEqual(["get_desktop_state", "get_desktop_state"]);
    await expect(f.gateway.rpc({ ...target, openBrowser }, a.caller, {
      jsonrpc: "2.0", method: "tools/call", id: 2, params: { name: "open_bot_browser" },
    })).resolves.toMatchObject({ content: [{ text: expect.stringContaining("window_id 456") }] });
    expect(run).toHaveBeenCalledOnce();
  });

  it("discards preparation when the turn ends during capture", async () => {
    let complete!: (value: typeof screen) => void;
    const f = fixture(() => new Promise(resolve => { complete = resolve; })), a = f.owner("a");
    const openBrowser = createSharedBrowser({ ...target, botId: "a", session: "own", prompt: "Open the site", notify: vi.fn() }, vi.fn());
    const prepare = f.gateway.rpc({ ...target, openBrowser }, a.caller, {
      jsonrpc: "2.0", method: "tools/call", id: 1, params: { name: "open_bot_browser", arguments: { prepare_only: true } },
    });
    await vi.waitFor(() => expect(f.calls).toEqual(["get_desktop_state"]));
    a.stop();
    complete(screen);
    await expect(prepare).rejects.toThrow("turn ended");
    expect(f.seat.currentOwner("gcp")).toBeNull();
    expect(f.seat.needsRecovery("gcp")).toBe(false);
  });

  it("keeps the visible browser workflow within a capped computer list, scoped to the current turn", async () => {
    const f = fixture(), a = f.owner("a"), b = f.owner("b");
    const claim = vi.spyOn(a.caller, "claim");
    const tools = vi.fn(async () => [...CUA_DRIVER_041_LINUX_TOOLS, "open_bot_browser", "verify_visible_page"].map(name => ({ name })));
    const gateway = new SharedVpsGateway(f.seat, () => ({ tools, call: vi.fn(), close: async () => {} }));
    gateways.push(gateway);
    const openBrowser = createSharedBrowser({ ...target, botId: "a", session: "own", prompt: "Open the site", notify: vi.fn() }, vi.fn());
    const list = async (caller: typeof a.caller, browser?: typeof openBrowser) => {
      const result = await gateway.rpc({ ...target, openBrowser: browser }, caller, { jsonrpc: "2.0", method: "tools/list", id: 1 });
      return (result as { tools: { name: string }[] }).tools;
    };
    const available = await list(a.caller, openBrowser);
    expect(capToolList(available, 5)).toEqual([
      expect.objectContaining({ name: "get_shared_desktop_status" }), { name: "get_desktop_state" },
      desktopBrowserTool, { name: "get_window_state" }, verifyPageTool,
    ]);
    expect(capToolList(available, 10).map(tool => tool.name)).toEqual(expect.arrayContaining(["bring_to_front", "click", "type_text", "press_key", "hotkey"]));
    const restricted = await list(b.caller);
    expect(restricted.map(tool => tool.name)).not.toContain("open_bot_browser");
    expect(restricted.map(tool => tool.name)).not.toContain("verify_visible_page");
    expect(available).toHaveLength(restricted.length + 2);
    expect(tools).toHaveBeenCalledTimes(1);
    expect(claim).not.toHaveBeenCalled();
  });

  it.each(["open_bot_browser", "verify_visible_page"])("explains a restricted %s without claiming the desktop", async name => {
    const f = fixture(), { caller } = f.owner("a");
    const claim = vi.spyOn(caller, "claim");
    const openBrowser = createSharedBrowser({ ...target, botId: "a", session: "own", prompt: "Open the site", notify: vi.fn() }, vi.fn());
    const scoped = { ...target, openBrowser, toolScope: { deny: [`mcp:computer:${name}`] } };
    const list = await f.gateway.rpc(scoped, caller, { jsonrpc: "2.0", method: "tools/list", id: 1 });
    expect(list).not.toMatchObject({ tools: expect.arrayContaining([expect.objectContaining({ name })]) });
    for (const tool of ["get_shared_desktop_status", name]) {
      const result = await f.gateway.rpc(scoped, caller, { jsonrpc: "2.0", method: "tools/call", id: 2, params: { name: tool } });
      expect(result).toMatchObject({ content: [{ text: expect.stringContaining(`tool selection excludes ${name}`) }] });
      if (tool === name) expect(result).toHaveProperty("isError", true);
    }
    expect(claim).not.toHaveBeenCalled();
  });

  it("lists status before the chat handshake expires even when driver discovery hangs", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture(), a = f.owner("a");
      const gateway = new SharedVpsGateway(f.seat, () => ({ tools: () => new Promise(() => {}), call: vi.fn(), close: async () => {} }));
      gateways.push(gateway);
      const list = gateway.rpc(target, a.caller, { jsonrpc: "2.0", method: "tools/list", id: 1 });
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(list).resolves.toMatchObject({ tools: [{ name: "get_shared_desktop_status" }] });
      const status = await gateway.rpc(target, a.caller, { jsonrpc: "2.0", method: "tools/call", id: 2, params: { name: "get_shared_desktop_status" } });
      expect(status).toMatchObject({ content: [{ text: expect.stringContaining("No desktop driver connection") }] });
    } finally { vi.useRealTimers(); }
  });

  it("retains local diagnostics when the driver cannot list tools and restores tools after reconnect", async () => {
    const f = fixture(), a = f.owner("a");
    const claim = vi.spyOn(a.caller, "claim");
    const tools = vi.fn().mockRejectedValueOnce(new Error("private transport details")).mockResolvedValue([{ name: "click" }]);
    const gateway = new SharedVpsGateway(f.seat, () => ({ tools, call: vi.fn(), close: async () => {} }));
    gateways.push(gateway);
    const list = () => gateway.rpc(target, a.caller, { jsonrpc: "2.0", method: "tools/list", id: 1 });
    await expect(list()).resolves.toMatchObject({ tools: [{ name: "get_shared_desktop_status" }] });
    const status = () => gateway.rpc(target, a.caller, { jsonrpc: "2.0", method: "tools/call", id: 2, params: { name: "get_shared_desktop_status" } });
    await expect(status()).resolves.toMatchObject({ content: [{ text: expect.stringContaining("No desktop driver connection") }] });
    await expect(list()).resolves.toMatchObject({ tools: [{ name: "get_shared_desktop_status" }, { name: "click" }] });
    await expect(status()).resolves.toMatchObject({ content: [{ text: expect.not.stringContaining("No desktop driver connection") }] });
    expect(claim).not.toHaveBeenCalled();
  });

  it.each(["list_windows", "list_apps"])("serializes %s without persisting a crash barrier", async name => {
    const dir = mkdtempSync(join(tmpdir(), "openbot-discovery-")); dirs.push(dir);
    const file = join(dir, "ops.json");
    let complete!: (value: unknown) => void;
    const f = fixture(async (_, params) => (params as { name: string }).name === name
      ? new Promise(resolve => { complete = resolve; }) : screen, file);
    const a = f.owner("a"), b = f.owner("b");
    await a.caller.claim();
    expect(await f.rpc(a.caller, name)).toHaveProperty("isError", true);
    await f.rpc(a.caller, "get_desktop_state");
    const pending = f.rpc(a.caller, name);
    await vi.waitFor(() => expect(f.calls).toContain(name));
    expect(await f.rpc(a.caller, "click")).toHaveProperty("isError", true);
    a.stop();
    await expect(b.caller.claim()).rejects.toThrow("Busy");
    expect(fixture(undefined, file).seat.recovering(target.alias)).toBe(false);
    complete({ content: [] });
    await expect(pending).rejects.toThrow("ended");
    await expect(b.caller.claim()).resolves.toBeUndefined();
  });

  it.each([false, true])("pins interrupted viewer recovery to the verified container across restart (legacy retry %s)", async legacy => {
    const dir = mkdtempSync(join(tmpdir(), "openbot-viewer-")); dirs.push(dir);
    const file = join(dir, "ops.json"), journal = new SharedVpsJournal(file);
    const alias = target.alias;
    journal.add({ id: "viewer", alias, owner: `shared-vps-person:${alias}:loopback:fixture`, target: "" });
    if (legacy) journal.add({ id: `recover:${alias}`, alias, owner: "recovery", target: "" });
    const f = fixture(undefined, file);
    await expect(f.gateway.recover(target, async () => { throw new Error("start failed"); })).rejects.toThrow("start failed");
    const retry = fixture(undefined, file), stop = vi.fn(async () => {});
    expect(retry.seat.unresolved(alias)).toContainEqual(expect.objectContaining({ owner: "recovery", target: target.container }));
    await expect(retry.gateway.recover({ alias, container: "b".repeat(64) }, stop)).rejects.toThrow("different container");
    expect(stop).not.toHaveBeenCalled();
    await retry.gateway.recover(target, stop);
    expect(retry.seat.recovering(alias)).toBe(false);
  });

  it("keeps batch execution and driver upkeep out of the shared tool catalog", async () => {
    const seat = new SharedVpsSeat(new TurnResources(), new ComputerControl());
    const tools = ["click", "run_script", "run_steps", "get_config", "get_desktop_state"].map(name => ({ name }));
    const gateway = new SharedVpsGateway(seat, () => ({ tools: async () => tools, call: vi.fn(), close: async () => {} }));
    gateways.push(gateway);
    const caller = { owner: "bot:turn", active: () => true, claim: vi.fn() };
    await expect(gateway.rpc(target, caller, { jsonrpc: "2.0", method: "tools/list", id: 1 }))
      .resolves.toEqual({ tools: [expect.objectContaining({ name: "get_shared_desktop_status" }), { name: "click" }, { name: "get_desktop_state" }] });
    expect(caller.claim).not.toHaveBeenCalled();
  });

  it.each(["list_windows", "list_apps"])("does not lock out other users when %s disconnects", async name => {
    const f = fixture(async (_, params) => {
      if ((params as { name: string }).name === name) throw new Error("channel closed");
      return screen;
    });
    const a = f.owner("a"); await a.caller.claim(); await f.rpc(a.caller, "get_desktop_state");
    expect(await f.rpc(a.caller, name)).toHaveProperty("isError", true);
    expect(f.calls).toContain(name);
    expect(f.seat.unresolved("gcp")).toEqual([]);
    a.stop();
    await expect(f.seat.take("gcp", "person-lease-for-testing")).resolves.toMatchObject({ owned: true });
    await f.seat.close();
  });

  it("reports an uncertain action without claiming control, replaying it or queuing a person", async () => {
    const f = fixture(async (_, params) => {
      if ((params as { name: string }).name === "click") throw new Error("lost reply");
      return screen;
    });
    const a = f.owner("a"); await a.caller.claim(); await f.rpc(a.caller, "get_desktop_state");
    await expect(f.rpc(a.caller, "click")).rejects.toThrow("not be replayed");
    a.stop();
    const b = f.owner("b"), claim = vi.spyOn(b.caller, "claim");
    const list = await f.gateway.rpc(target, b.caller, { jsonrpc: "2.0", method: "tools/list", id: 1 });
    expect(list).toMatchObject({ tools: [{ name: "get_shared_desktop_status" }, { name: "get_desktop_state" }] });
    expect(await f.rpc(b.caller, "get_shared_desktop_status")).toMatchObject({ content: [{ text: expect.stringContaining("desktop action not confirmed") }] });
    expect(await f.rpc(b.caller, "click")).toHaveProperty("isError", true);
    expect(claim).not.toHaveBeenCalled();
    await expect(f.seat.take("gcp", "person-lease-for-testing")).rejects.toMatchObject({ status: 409 });
    expect(f.calls).toEqual(["get_desktop_state", "click"]);
    expect(f.seat.snapshot("gcp", () => null)).toMatchObject({ waitingQueue: [], needsRecovery: true });
  });

  it("replaces a closed cached channel before sending an action", async () => {
    const f = fixture(), a = f.owner("a"); await a.caller.claim();
    let closed = false, count = 0;
    const calls: number[] = [];
    const gateway = new SharedVpsGateway(f.seat, () => {
      const index = count++;
      return { isClosed: () => index === 0 && closed, tools: async () => [{ name: "click", inputSchema: { type: "object" } }],
        call: async () => { calls.push(index); return screen; }, close: async () => {} };
    });
    gateways.push(gateway);
    await gateway.rpc(target, a.caller, { jsonrpc: "2.0", method: "tools/list", id: 1 });
    closed = true;
    await gateway.observe(target, a.caller);
    await gateway.rpc(target, a.caller, { jsonrpc: "2.0", method: "tools/call", id: 2, params: { name: "click" } });
    expect(calls).toEqual([1, 2]);
  });

  it("isolates a failed observation transport from an active writer", async () => {
    const resources = new TurnResources(), seat = new SharedVpsSeat(resources, new ComputerControl());
    const closed: number[] = []; let index = 0, reads = 0, complete!: (value: unknown) => void;
    const gateway = new SharedVpsGateway(seat, () => {
      const client = index++;
      return { tools: async () => [{ name: "click", inputSchema: { type: "object" } }], close: async () => { closed.push(client); },
        call: async (_method, params) => {
          if ((params as { name: string }).name === "get_desktop_state") { if (++reads > 1) throw new Error("Read channel disconnected"); return screen; }
          return new Promise(resolve => { complete = resolve; });
        } };
    }); gateways.push(gateway);
    const record = { threadId: "a", generation: "turn" };
    resources.claim(resource, record);
    const caller = { owner: "a:turn", active: () => true, claim: async () => {} };
    await gateway.observe(target, caller);
    const action = gateway.rpc(target, caller, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "click" } });
    await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
    const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now + 1000);
    await expect(gateway.observe(target)).rejects.toThrow("Read channel");
    expect(closed).toEqual([0]); expect(seat.unresolved("gcp")).toHaveLength(1);
    complete({ content: [] }); await expect(action).resolves.toEqual({ content: [] });
    expect(seat.recovering("gcp")).toBe(false);
  });
  it("refuses overlapping writes from the same owner while allowing observation", async () => {
    let complete!: (value: unknown) => void;
    const f = fixture(async (_method, params) => (params as { name: string }).name === "click" ? new Promise(resolve => { complete = resolve; }) : screen);
    const a = f.owner("a"); await a.caller.claim(); await f.rpc(a.caller, "get_desktop_state");
    const first = f.rpc(a.caller, "click", "one"); await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
    expect(await f.rpc(a.caller, "click", "two")).toHaveProperty("isError", true);
    await f.rpc(a.caller, "get_desktop_state"); expect(f.calls.filter(name => name === "click")).toHaveLength(1);
    complete({ content: [] }); await first;
  });
  it("never dispatches malformed arguments even with a live owner and fresh screen", async () => {
    const f = fixture(), a = f.owner("a"); await a.caller.claim(); await f.rpc(a.caller, "get_desktop_state");
    expect(await f.gateway.rpc(target, a.caller, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "click", arguments: { extra: true } } })).toHaveProperty("isError", true);
    expect(f.calls).toEqual(["get_desktop_state"]); expect(f.seat.unresolved("gcp")).toHaveLength(0);
  });
  it("coalesces observers, and their reads cannot invalidate the controller", async () => {
    const f = fixture(), a = f.owner("a"), b = f.owner("b");
    await a.caller.claim();
    await Promise.all([f.rpc(a.caller, "get_desktop_state"), f.rpc(b.caller, "get_desktop_state")]);
    expect(f.calls).toEqual(["get_desktop_state"]);
    expect(f.resources.waiting(resource)).toHaveLength(0);
    await expect(f.rpc(a.caller, "click")).resolves.toHaveProperty("content");
    expect(f.calls).toEqual(["get_desktop_state", "click"]);
  });
  it("requires inspection after acquisition, not the prior unowned observation", async () => {
    const f = fixture(), a = f.owner("a");
    await f.rpc(a.caller, "get_desktop_state");
    expect(await f.rpc(a.caller, "click")).toMatchObject({ isError: true });
    expect(f.calls).toEqual(["get_desktop_state"]);
    await f.rpc(a.caller, "get_desktop_state");
    await f.rpc(a.caller, "click");
    expect(f.calls).toEqual(["get_desktop_state", "get_desktop_state", "click"]);
  });
  it("discards a delayed capture after a second click by the same owner", async () => {
    let complete!: (value: unknown) => void;
    let reads = 0;
    const f = fixture(async (_method, params) => {
      if ((params as { name: string }).name === "click") return { content: [] };
      return ++reads === 2 ? new Promise(resolve => { complete = resolve; }) : screen;
    });
    const a = f.owner("a");
    await a.caller.claim();
    await f.gateway.observe(target, a.caller);
    await f.rpc(a.caller, "click");
    const pending = f.gateway.observe(target);
    await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
    await f.rpc(a.caller, "click");
    const next = f.gateway.observe(target);
    complete({ content: [{ ...screen.content[0], data: "before-click" }] });
    expect((await pending).result).toEqual(screen);
    expect((await next).result).toEqual(screen);
    expect((await f.gateway.observe(target)).result).toEqual(screen);
    expect(reads).toBe(3);
  });

  it("refreshes a pending observation across a handoff and reports the change once to the new owner", async () => {
    let complete!: (value: unknown) => void;
    let count = 0;
    const f = fixture(async () => ++count === 1 ? new Promise(resolve => { complete = resolve; }) : screen);
    const a = f.owner("a"), b = f.owner("b");
    await a.caller.claim();
    const previous = f.gateway.observe(target);
    await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
    a.stop();
    await b.caller.claim();
    const next = f.rpc(b.caller, "get_desktop_state");
    complete({ content: [{ type: "image", data: "old", mimeType: "image/png" }] });
    expect((await previous).result).toEqual(screen);
    await expect(next).resolves.toMatchObject({ content: [{ type: "text", text: expect.stringContaining("handed over") }, ...screen.content] });
    await expect(f.rpc(b.caller, "get_desktop_state")).resolves.toEqual(screen);
    expect(f.calls).toEqual(["get_desktop_state", "get_desktop_state"]);
    await f.rpc(b.caller, "click");
    expect(f.calls.at(-1)).toBe("click");
  });

  it("does not let the next owner overlap an admitted action", async () => {
    let complete!: (value: unknown) => void;
    const pending = new Promise(resolve => { complete = resolve; });
    const f = fixture(async (_method, params) => (params as { name: string }).name === "click" ? pending : screen);
    const a = f.owner("a"), b = f.owner("b"); await a.caller.claim(); await f.rpc(a.caller, "get_desktop_state");
    const action = f.rpc(a.caller, "click"); await new Promise(resolve => setTimeout(resolve, 0));
    a.stop(); expect(f.seat.recovering("gcp")).toBe(true);
    await expect(b.caller.claim()).rejects.toThrow("Busy");
    complete({ content: [] }); await expect(action).rejects.toThrow();
    expect(f.seat.unresolved("gcp")).toHaveLength(0);
    expect(f.seat.recovering("gcp")).toBe(false);
    await expect(b.caller.claim()).resolves.toBeUndefined();
  });
  it("persists unknown outcomes through restart and only clears after verified stop", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openbot-ops-")); dirs.push(dir); const file = join(dir, "ops.json");
    const f = fixture(async (_method, params) => { if ((params as { name: string }).name === "click") throw new Error("SSH lost"); return screen; }, file);
    const a = f.owner("a"); await a.caller.claim(); await f.rpc(a.caller, "get_desktop_state");
    await expect(f.rpc(a.caller, "click")).rejects.toThrow("unknown"); a.stop();
    expect(JSON.parse(readFileSync(file, "utf8")).operations).toHaveLength(1);
    const restarted = fixture(undefined, file);
    await expect(restarted.owner("b").caller.claim()).rejects.toThrow("Busy");
    await expect(restarted.gateway.recover(target, async () => { throw new Error("stop failed"); })).rejects.toThrow("stop failed");
    expect(restarted.seat.recovering("gcp")).toBe(true);
    await restarted.gateway.recover(target, async () => {});
    expect(restarted.seat.unresolved("gcp")).toHaveLength(0);
    await expect(restarted.owner("b").caller.claim()).resolves.toBeUndefined();
  });
  it("does not acknowledge operations from forged phase notifications or RPC notifications", async () => {
    const f = fixture(), a = f.owner("a");
    await expect(f.gateway.rpc(target, a.caller, { jsonrpc: "2.0", id: 1, method: "phase=end" })).rejects.toThrow("Unsupported");
    await expect(f.gateway.rpc(target, a.caller, { jsonrpc: "2.0", method: "tools/call", params: { name: "click" } })).rejects.toThrow("Unsupported");
    expect(f.calls).toHaveLength(0);
  });
  it("does not return observations to a turn revoked during capture", async () => {
    let finish!: (value: unknown) => void;
    const f = fixture(() => new Promise(resolve => { finish = resolve; })), a = f.owner("a");
    const observation = f.rpc(a.caller, "get_desktop_state"); await new Promise(resolve => setTimeout(resolve, 0));
    a.stop(); finish(screen); await expect(observation).rejects.toThrow("ended");
  });
  it("rejects a corrupt journal rather than opening an unsafe desktop", () => {
    const dir = mkdtempSync(join(tmpdir(), "openbot-ops-bad-")); dirs.push(dir); const file = join(dir, "ops.json"); writeFileSync(file, "broken");
    expect(() => new SharedVpsJournal(file)).toThrow();
  });
  it("counts unique operations and ignores duplicate acknowledgements", () => {
    const f = fixture(), a = f.owner("a"); f.resources.claim(resource, a.record); f.seat.note("gcp", a.caller.owner);
    expect(f.seat.admit("gcp", a.caller.owner, "one")).toBe("ok"); expect(f.seat.admit("gcp", a.caller.owner, "two")).toBe("ok");
    f.seat.finish("gcp", a.caller.owner, "one"); f.seat.finish("gcp", a.caller.owner, "one"); a.stop();
    expect(f.seat.recovering("gcp")).toBe(true); expect(f.seat.unresolved("gcp")).toHaveLength(1);
    f.seat.finish("gcp", a.caller.owner, "two"); expect(f.seat.unresolved("gcp")).toHaveLength(0);
  });
});

it.each(["list_apps", "list_windows"])("interrupts %s even if discovery ignores cancellation", async name => {
  let done!: (value: unknown) => void, signal!: AbortSignal;
  const f = fixture(async (_method, params, cancel, timeout) => {
    if ((params as { name: string }).name !== name) return screen;
    expect(timeout).toBe(15_000);
    signal = cancel;
    return new Promise(resolve => { done = resolve; });
  });
  const bot = f.owner("first");
  await bot.caller.claim();
  await f.rpc(bot.caller, "get_desktop_state");
  const pending = f.rpc(bot.caller, name);
  await vi.waitFor(() => expect(done).toBeDefined());
  expect((await f.seat.take(target.alias, "human")).owned).toBe(true);
  expect(signal.aborted).toBe(true);
  done({ content: [] });
  await expect(pending).resolves.toMatchObject({ isError: true });
  expect(f.seat.recovering(target.alias)).toBe(false);
  await f.seat.close();
});

it("rechecks the guest before clearing a viewer from a previous process and preserves uncertain mutations", async () => {
  const dir = mkdtempSync(join(tmpdir(), "handover-")); dirs.push(dir);
  const file = join(dir, "journal.json");
  new SharedVpsJournal(file).add({ id: "viewer", alias: "gcp", owner: "shared-vps-person:gcp:loopback:lease", target: "" });
  const { seat } = fixture(undefined, file);
  expect(await seat.reconcileViewers("gcp", async () => false)).toBe(false);
  expect(seat.needsRecovery("gcp")).toBe(true);
  expect(await seat.reconcileViewers("gcp", async () => true)).toBe(true);
  expect(new SharedVpsJournal(file).list()).toEqual([]);
  new SharedVpsJournal(file).add({ id: "write", alias: "gcp", owner: "first:turn", target: target.container });
  const restored = fixture(undefined, file).seat;
  expect(await restored.reconcileViewers("gcp", async () => true)).toBe(false);
  expect(restored.needsRecovery("gcp")).toBe(true);
});

it("waits for a dispatched mutation then preserves the last confirmed tool across an ended turn and restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "handover-")); dirs.push(dir);
  const file = join(dir, "checkpoint.json");
  const resources = new TurnResources();
  const seat = new SharedVpsSeat(resources, new ComputerControl(), undefined, undefined, new SharedVpsCheckpoints(file));
  const bot = { threadId: "first", generation: "old" };
  resources.claim(resource, bot);
  seat.note("gcp", "first:old");
  expect(seat.admit("gcp", "first:old", "action", target.container)).toBe("ok");
  const grant = seat.take("gcp", "human");
  expect(seat.owns("gcp", "human")).toBe(false);
  seat.finish("gcp", "first:old", "action", "click");
  await grant;
  resources.release(bot);
  seat.release("gcp", "human");
  const saved = new SharedVpsCheckpoints(file);
  expect(saved.forThread("gcp", "second")).toBeUndefined();
  expect(saved.forThread("gcp", "first")?.lastTool).toBe("click");
  const next = new TurnResources(), restart = new SharedVpsSeat(next, new ComputerControl(), undefined, undefined, saved);
  next.claim(resource, { ...bot, generation: "new" });
  expect(restart.admit("gcp", "first:new", "stale")).toBe("stale");
  expect(restart.note("gcp", "first:new")).toContain("Last confirmed tool: click");
  expect(new SharedVpsCheckpoints(file).forThread("gcp", "first")).toBeUndefined();
});

function desktopTrial(probe = "desktop", empty = false, returnedPid?: number, windowText = "University - qutebrowser") {
  const tools = ["get_window_state", "press_key", "bring_to_front", "double_click", "click"].map(name => ({
    name, inputSchema: { type: "object", properties: { include_screenshot: { type: "boolean" } } },
  }));
  const parameters: unknown[] = [];
  const f = fixture(async (_, params) => {
    const { name, arguments: args } = params as { name: string; arguments: Record<string, unknown> };
    parameters.push(args);
    if (name === "get_desktop_state") return screen;
    if (args.include_screenshot) return returnedPid ? { ...screen, structuredContent: { pid: returnedPid } } : screen;
    return { content: empty ? [] : [{ type: "text", text: windowText }] };
  }, undefined, tools);
  const a = f.owner("a");
  const openBrowser = createSharedBrowser({ ...target, botId: "a", session: "own", prompt: "Open the site", notify: vi.fn() }, async args => ({
    stdout: JSON.stringify(args.at(-1) === "open" ? { pid: 123, start: "77", window: 456, profileDevice: 1, profileInode: 2 } :
      args.at(-1) === "456" ? "University - qutebrowser" : probe), stderr: "",
  }));
  const turns = new BrowserTurns(":memory:");
  const browsing = turns.begin({ owner: a.record, scope: "a", text: "Open https://example.org", continuing: false, openBrowser,
    busy: () => false, epoch: () => f.seat.version(target.alias) });
  const rpc = (name: string, args = {}) => f.gateway.rpc({ ...target, openBrowser, browsing }, a.caller, {
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
  });
  return { ...f, rpc, a, openBrowser, browsing, parameters, counts: browsing.observations.counts, close: () => turns.clear() };
}

describe("assigned browser observation", () => {
  const window = { pid: 123, window_id: 456 };
  it("counts preview frames separately without authorizing a single desktop action", async () => {
    const f = desktopTrial();
    try {
      await f.a.caller.claim();
      const preview = () => f.gateway.observe({ ...target, browsing: f.browsing });
      await Promise.all([preview(), preview()]);
      expect(f.counts).toMatchObject({
        requested: 0, captured: 0, reused: 0, imagesReturned: 0, preview: { requested: 2, captured: 1, reused: 1 },
      });
      expect(f.seat.hasObservation(target.alias, f.a.caller.owner)).toBe(false);
      await expect(f.rpc("open_bot_browser")).resolves.toMatchObject({ isError: true });
      await f.rpc("get_desktop_state");
      expect(f.counts).toMatchObject({ requested: 1, captured: 0, reused: 1, imagesReturned: 1 });
    } finally { f.close(); }
  });
  it("combines text inspection with foreground proof only under the assigned identity and access rules", async () => {
    const f = desktopTrial();
    const args = { title: "University", window_id: 456 };
    try {
      await f.rpc("open_bot_browser", { prepare_only: true });
      await f.rpc("open_bot_browser");
      await expect(f.rpc("verify_visible_page", { ...args, window_id: 654 })).resolves.toMatchObject({ isError: true });
      await expect(f.gateway.rpc({ ...target, openBrowser: f.openBrowser, browsing: f.browsing,
        toolScope: { deny: ["mcp:computer:get_window_state"] } }, f.a.caller,
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "verify_visible_page", arguments: args } }))
        .resolves.toMatchObject({ isError: true });
      expect(f.calls).toEqual([]);
      await expect(f.rpc("verify_visible_page", args)).resolves.toMatchObject({ content: [{ text: expect.stringContaining('"window_id":456') }] });
      expect(f.parameters).toEqual([{ ...window, include_screenshot: false }]);
      await expect(f.rpc("verify_visible_page", args)).resolves.toMatchObject({ content: [{ text: expect.stringContaining("Confirmed") }] });
      expect(f.counts).toMatchObject({ windowReads: 1, foregroundConfirmed: 2, requested: 0, captured: 0 });
      await f.rpc("press_key", { ...window, key: "Return", delivery_mode: "foreground" });
      await expect(f.rpc("verify_visible_page", { ...args, title: "Wrong" })).resolves.toMatchObject({ isError: true });
      expect(f.counts).toMatchObject({ windowReads: 2, foregroundConfirmed: 2, requested: 0 });
    } finally { f.close(); }
  });

  it("refuses combined verification on empty state and after an ownership change", async () => {
    for (const empty of [true, false]) {
      const f = desktopTrial("desktop", empty);
      try {
        await f.rpc("open_bot_browser", { prepare_only: true });
        await f.rpc("open_bot_browser");
        if (!empty) vi.spyOn(f.openBrowser, "checkForeground").mockImplementation(async () => {
          await f.seat.take("gcp", "person-lease-for-testing");
          return "page";
        });
        await expect(f.rpc("verify_visible_page", { title: "University", window_id: 456 })).resolves.toMatchObject({ isError: true });
        expect(f.counts).toMatchObject({ windowReads: 1, foregroundConfirmed: 0, captured: 0 });
      } finally { f.close(); }
    }
  });

  it("prepares once, reads five times and verifies foreground without capturing images", async () => {
    const f = desktopTrial();
    try {
      await f.rpc("open_bot_browser", { prepare_only: true });
      await expect(f.rpc("open_bot_browser")).resolves.toMatchObject({ content: [{ text: expect.stringContaining("456") }] });
      await expect(f.rpc("get_window_state", { ...window, pid: 321 })).resolves.toMatchObject({ isError: true });
      await expect(f.rpc("get_window_state", { ...window, window_id: 654 })).resolves.toMatchObject({ isError: true });
      await expect(f.rpc("click")).resolves.toMatchObject({ isError: true });
      await f.rpc("get_window_state", window);
      await f.rpc("bring_to_front", window);
      await f.rpc("get_window_state", window);
      await f.rpc("press_key", { ...window, key: "Return", delivery_mode: "foreground" });
      await expect(f.rpc("verify_visible_page", { title: "University" })).resolves.toMatchObject({ isError: true });
      for (let i = 0; i < 3; i++) await f.rpc("get_window_state", window);
      await expect(f.rpc("verify_visible_page", { title: "University" })).resolves.toMatchObject({ content: [{ text: expect.stringContaining("Confirmed") }] });
      expect(f.parameters.filter(args => (args as { include_screenshot?: boolean }).include_screenshot === false)).toHaveLength(5);
      expect(f.calls).toHaveLength(7);
      expect(f.counts).toMatchObject({ preparations: 1, windowReads: 5, textOnly: 6, requested: 0, captured: 0, imagesReturned: 0, foregroundConfirmed: 1 });
      expect(f.seat.hasObservation(target.alias, f.a.caller.owner)).toBe(false);
      f.resources.release(f.a.record);
      await expect(f.rpc("open_bot_browser")).resolves.toMatchObject({ isError: true });
    } finally { f.close(); }
  });

  it.each(["desktop", "unknown"])("requires a fresh assigned-window image for each coordinate action after %s preparation", async probe => {
    const f = desktopTrial(probe);
    const coordinates = { ...window, delivery_mode: "foreground", x: 10, y: 25 };
    try {
      await f.rpc("open_bot_browser", { prepare_only: true });
      await f.rpc("open_bot_browser");
      await f.rpc("get_window_state", window);
      await expect(f.rpc("double_click", coordinates)).resolves.toMatchObject({ isError: true });
      await f.rpc("get_window_state", { ...window, include_screenshot: true });
      await expect(f.rpc("double_click", coordinates)).resolves.toMatchObject({ content: [{ type: "text" }] });
      await expect(f.rpc("double_click", coordinates)).resolves.toMatchObject({ isError: true });
      const images = probe === "desktop" ? 1 : 2;
      expect(f.counts).toMatchObject({ pixelActions: 1, captured: images, imagesReturned: images });
    } finally { f.close(); }
  });

  it("requires current element evidence even after a full desktop observation", async () => {
    const f = desktopTrial("desktop", false, undefined, JSON.stringify({ ...window, elements: [
      { element_token: "visible", enabled: true }, { element_token: "disabled", enabled: false },
    ] }));
    const click = { ...window, delivery_mode: "foreground", element_token: "visible" };
    try {
      await f.rpc("open_bot_browser", { prepare_only: true });
      await f.rpc("open_bot_browser");
      await f.rpc("get_desktop_state");
      expect(f.seat.hasObservation(target.alias, f.a.caller.owner)).toBe(true);
      await f.rpc("get_window_state", window);
      const before = f.parameters.length;
      await expect(f.rpc("click", { ...click, element_token: "disabled" })).resolves.toMatchObject({ isError: true });
      await expect(f.rpc("click", click)).resolves.toMatchObject({ content: [{ type: "text" }] });
      await expect(f.rpc("click", click)).resolves.toMatchObject({ isError: true });
      await f.rpc("get_window_state", { ...window, include_screenshot: true });
      await expect(f.rpc("click", { ...click, x: 2, y: 3 })).resolves.toMatchObject({ isError: true });
      expect(f.parameters.slice(before)).toEqual([click, { ...window, include_screenshot: true }]);
    } finally { f.close(); }
  });

  it("rejects evidence from a recycled window ID even without a PID in the request", async () => {
    const f = desktopTrial("desktop", false, 999);
    try {
      await f.rpc("open_bot_browser", { prepare_only: true });
      await f.rpc("open_bot_browser");
      await expect(f.rpc("get_window_state", { window_id: 456, include_screenshot: true })).resolves.toMatchObject({ isError: true });
      await expect(f.rpc("verify_visible_page", { title: "University" })).resolves.toMatchObject({ isError: true });
      expect(f.counts).toMatchObject({ captured: 1, imagesReturned: 0, foregroundConfirmed: 0 });
    } finally { f.close(); }
  });

  it("checks window identity when the driver encodes window state as JSON text", async () => {
    const f = desktopTrial("desktop", false, undefined, JSON.stringify({ window_id: 456, pid: 999, window_title: "University" }));
    try {
      await f.rpc("open_bot_browser", { prepare_only: true });
      await f.rpc("open_bot_browser");
      await expect(f.rpc("get_window_state", { window_id: 456 })).resolves.toMatchObject({ isError: true });
      await expect(f.rpc("verify_visible_page", { title: "University" })).resolves.toMatchObject({ isError: true });
      expect(f.counts).toMatchObject({ windowReads: 1, captured: 0, textOnly: 1 });
    } finally { f.close(); }
  });

  it("does not use empty JSON metadata as a window observation", async () => {
    const f = desktopTrial("desktop", false, undefined, JSON.stringify({ ...window, elements: [] }));
    try {
      await f.rpc("open_bot_browser", { prepare_only: true });
      await f.rpc("open_bot_browser");
      await expect(f.rpc("get_window_state", window)).resolves.toMatchObject(screen);
      expect(f.counts).toMatchObject({ windowReads: 2, captured: 1, reasons: { fallback: 1 } });
    } finally { f.close(); }
  });

  it("rechecks a loading foreground title once without another state capture or navigation", async () => {
    const f = desktopTrial();
    try {
      await f.rpc("open_bot_browser", { prepare_only: true });
      await f.rpc("open_bot_browser");
      await f.rpc("get_window_state", window);
      const check = vi.spyOn(f.openBrowser, "checkForeground").mockResolvedValueOnce("loading");
      await expect(f.rpc("verify_visible_page", { title: "University" })).resolves.toMatchObject({ content: [{ text: expect.stringContaining("Confirmed") }] });
      expect(check).toHaveBeenCalledTimes(2);
      expect(f.counts).toMatchObject({ windowReads: 1, captured: 0, foregroundConfirmed: 1 });
    } finally { f.close(); }
  });

  it("falls back once on an empty tree and respects explicit image choices", async () => {
    const f = desktopTrial("desktop", true);
    try {
      await f.rpc("open_bot_browser", { prepare_only: true });
      await f.rpc("open_bot_browser");
      await expect(f.rpc("get_window_state", window)).resolves.toMatchObject(screen);
      await expect(f.rpc("get_window_state", { ...window, include_screenshot: false })).resolves.toMatchObject({ isError: true });
      await expect(f.rpc("get_window_state", { ...window, include_screenshot: true })).resolves.toMatchObject(screen);
      expect(f.counts).toMatchObject({ windowReads: 4, captured: 2, requested: 2, reasons: { fallback: 1, window: 1 } });
    } finally { f.close(); }
  });

  it("requires fresh desktop evidence on handover even with a text-capable driver", async () => {
    const f = desktopTrial();
    try {
      f.seat.checkpoints.pause(target.alias, f.a.record);
      await expect(f.rpc("open_bot_browser", { prepare_only: true })).resolves.toMatchObject({ content: expect.arrayContaining(screen.content) });
      expect(f.counts).toMatchObject({ textOnly: 0, desktopReads: 1, captured: 1, imagesReturned: 1 });
      expect(await f.rpc("get_shared_desktop_status", { include_diagnostics: true })).toMatchObject({
        content: [{ text: expect.stringContaining('"imagesReturned":1') }],
      });
    } finally { f.close(); }
  });

  it("observes the screen for ambiguous desktop state and distinguishes reuse from capture", async () => {
    const f = desktopTrial("unknown");
    try {
      await expect(f.rpc("open_bot_browser", { prepare_only: true })).resolves.toMatchObject({ content: expect.arrayContaining(screen.content) });
      await f.rpc("get_desktop_state");
      expect(f.counts).toMatchObject({ desktopReads: 2, requested: 2, captured: 1, reused: 1, imagesReturned: 2, reasons: { preparation: 1 } });
    } finally { f.close(); }
  });
});
