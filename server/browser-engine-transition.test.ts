import { describe, expect, it, vi } from "vitest";
import { attachesToChrome, BrowserRuntime } from "./browser-runtime.ts";

const old = { command: "agent-browser", args: [], env: { AGENT_BROWSER_NAMESPACE: "obscura" } };
const next = { ...old, env: { AGENT_BROWSER_NAMESPACE: "qutebrowser" } };
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("runtime backend transitions", () => {
  it("carries the surviving lifecycle actor through idle export and physical closure without a replacement spec", async () => {
    vi.useFakeTimers(); const actor = { botId: "survivor", threadId: "actual-thread" }, seen: unknown[] = [];
    const runtime = new BrowserRuntime({ closeBrowser: async (_session, spec, current, owner) => { current!(); expect(spec).toEqual(old); seen.push(owner); return true; } });
    try {
      runtime.watch("actor-close", old)(); await vi.advanceTimersByTimeAsync(20);
      runtime.onIdleClose(async (_session, current, owner) => { current!(); await Promise.resolve(); current!(); seen.push(owner); });
      expect(await runtime.closeIfIdle("actor-close", 10, old, () => {}, actor)).toBe(true);
      expect(seen).toEqual([actor, actor]);
    } finally { await runtime.closeAll(); vi.useRealTimers(); }
  });

  it("passes fresh close authority into idle export and aborts before native destruction when it changes", async () => {
    vi.useFakeTimers(); const exported = deferred(), closeBrowser = vi.fn(async () => true);
    const runtime = new BrowserRuntime({ closeBrowser }); let current = true;
    try {
      runtime.watch("guarded-idle", old)(); await vi.advanceTimersByTimeAsync(20);
      runtime.onIdleClose(async (_session, guard) => { expect(guard).toBeTypeOf("function"); guard!(); await exported.promise; guard!(); });
      const closing = runtime.closeIfIdle("guarded-idle", 10, old, () => { if (!current) throw new Error("lease changed"); });
      const refused = expect(closing).rejects.toThrow("lease changed"); current = false; exported.resolve(); await refused;
      expect(closeBrowser).not.toHaveBeenCalled(); expect(runtime.working("guarded-idle")).toBe(false);
    } finally { await runtime.closeAll(); vi.useRealTimers(); }
  });

  it("guards inside an awaited native close and leaves no idle barrier after cancellation", async () => {
    vi.useFakeTimers(); const started = deferred(), finish = deferred(); let current = true, destroyed = false;
    const runtime = new BrowserRuntime({ closeBrowser: async (_session, _spec, guard) => { started.resolve(); await finish.promise; guard!(); destroyed = true; return true; } });
    try {
      runtime.watch("guarded-native", old)(); await vi.advanceTimersByTimeAsync(20);
      const closing = runtime.closeIfIdle("guarded-native", 10, old, () => { if (!current) throw new Error("generation changed"); });
      const refused = expect(closing).rejects.toThrow("generation changed"); await started.promise; current = false; finish.resolve(); await refused;
      expect(destroyed).toBe(false); await runtime.settled("guarded-native"); expect(runtime.working("guarded-native")).toBe(false);
    } finally { await runtime.closeAll(); vi.useRealTimers(); }
  });

  it("preserves the old browser when its caller is canceled during export", async () => {
    const closeBrowser = vi.fn(async () => true), exported = deferred();
    const runtime = new BrowserRuntime({ closeBrowser });
    const unwatch = runtime.watch("canceled-export", old);
    runtime.onIdleClose(() => exported.promise);
    let canceled = false;
    const transition = runtime.retireForEngineSwitch("canceled-export", next, () => {
      if (canceled) throw new Error("stale generation");
    });
    const rejected = expect(transition).rejects.toThrow("stale generation");
    canceled = true;
    exported.resolve();
    await rejected;
    expect(closeBrowser).not.toHaveBeenCalled();
    expect(runtime.interrupted("canceled-export")).toBe(false);
    expect(() => runtime.watch("canceled-export", old)()).not.toThrow();
    unwatch();
    await runtime.closeAll();
  });

  it("awaits export and native closure, retires the old launch identity and preserves logical session", async () => {
    const order: string[] = [];
    const runtime = new BrowserRuntime({ closeBrowser: async (session, spec) => { order.push(`close:${session}:${spec.env.AGENT_BROWSER_NAMESPACE}`); return true; } });
    const unwatch = runtime.watch("logical-session", old);
    runtime.onIdleClose(async (session) => { await Promise.resolve(); order.push(`export:${session}`); unwatch(); });
    await runtime.retireForEngineSwitch("logical-session", next);
    await runtime.retireForEngineSwitch("logical-session", next);
    expect(order).toEqual(["export:logical-session", "close:logical-session:obscura"]);
    expect(runtime.heldBy("logical-session")).toBeNull();
    await runtime.closeAll();
  });

  it("rejects human ownership and in-flight actions without exporting or closing", async () => {
    const closeBrowser = vi.fn(async () => true), exportVault = vi.fn();
    const runtime = new BrowserRuntime({ closeBrowser });
    const unwatch = runtime.watch("s", old);
    runtime.onIdleClose(exportVault);
    await runtime.take("s", "person");
    await expect(runtime.retireForEngineSwitch("s", next)).rejects.toThrow(/busy/);
    runtime.release("s", "person");
    const action = deferred();
    const work = runtime.withAgentAction("s", () => action.promise);
    await expect(runtime.retireForEngineSwitch("s", next)).rejects.toThrow(/busy/);
    expect(closeBrowser).not.toHaveBeenCalled(); expect(exportVault).not.toHaveBeenCalled();
    action.resolve(); await work; unwatch(); await runtime.closeAll();
  });

  it("does not retire uncertain human input after control is handed back", async () => {
    const closeBrowser = vi.fn(async () => true);
    const runtime = new BrowserRuntime({ closeBrowser });
    const unwatch = runtime.watch("uncertain", old);
    await runtime.take("uncertain", "person");
    runtime.abandonHumanInput("uncertain", "person");
    runtime.release("uncertain", "person");
    await expect(runtime.retireForEngineSwitch("uncertain", next)).rejects.toThrow(/uncertain/);
    expect(runtime.heldBy("uncertain")).toBeNull();
    expect(runtime.interrupted("uncertain")).toBe(true);
    expect(closeBrowser).not.toHaveBeenCalled();
    unwatch(); await runtime.closeAll();
  });

  it("keeps the old browser alive when its export fails", async () => {
    const closeBrowser = vi.fn(async () => true);
    const runtime = new BrowserRuntime({ closeBrowser });
    const unwatch = runtime.watch("s", old);
    runtime.onIdleClose(async () => { throw new Error("vault unavailable"); });
    await expect(runtime.retireForEngineSwitch("s", next)).rejects.toThrow("vault unavailable");
    expect(closeBrowser).not.toHaveBeenCalled();
    expect(runtime.working("s")).toBe(false);
    expect(runtime.interrupted("s")).toBe(false);
    await expect(runtime.withAgentAction("s", async () => "old backend remains usable")).resolves.toBe("old backend remains usable");
    unwatch(); await runtime.closeAll();
  });

  it.each(["false", "throw"])("latches uncertainty after native close %s and blocks a replacement", async (failure) => {
    const closeBrowser = vi.fn(async () => {
      if (failure === "throw") throw new Error("connection lost after close request");
      return false;
    });
    const runtime = new BrowserRuntime({ closeBrowser });
    const unwatch = runtime.watch("partial-close", old);
    await expect(runtime.retireForEngineSwitch("partial-close", next)).rejects.toThrow(
      failure === "throw" ? /connection lost/ : /could not be closed/,
    );
    expect(runtime.interrupted("partial-close")).toBe(true);
    expect(runtime.working("partial-close")).toBe(false);
    await expect(runtime.retireForEngineSwitch("partial-close", next)).rejects.toThrow(/uncertain/);
    expect(closeBrowser).toHaveBeenCalledOnce();
    expect(() => runtime.watch("partial-close", next)).toThrow(/launch settings changed/);
    await expect(runtime.withAgentAction("partial-close", async () => "would dispatch")).rejects.toThrow(/interrupted|outcome|restart/i);
    unwatch(); await runtime.closeAll();
  });

  it("surfaces idle export failure and leaves the live backend intact", async () => {
    const closeBrowser = vi.fn(async () => true);
    const runtime = new BrowserRuntime({ closeBrowser });
    const unwatch = runtime.watch("idle-export", old);
    runtime.onIdleClose(async () => { throw new Error("encrypted vault write failed"); });
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.now() + 100);
      await expect(runtime.closeIfIdle("idle-export", 10)).rejects.toThrow("encrypted vault write failed");
      expect(closeBrowser).not.toHaveBeenCalled();
      expect(runtime.working("idle-export")).toBe(false);
      expect(runtime.interrupted("idle-export")).toBe(false);
      await expect(runtime.withAgentAction("idle-export", async () => "old backend remains usable")).resolves.toBe("old backend remains usable");
    } finally { vi.useRealTimers(); unwatch(); await runtime.closeAll(); }
  });

  it.each(["false", "throw"])("quarantines an idle backend after native close %s", async (failure) => {
    const closeBrowser = vi.fn(async () => {
      if (failure === "throw") throw new Error("idle close transport lost");
      return false;
    });
    const runtime = new BrowserRuntime({ closeBrowser });
    const unwatch = runtime.watch("idle-partial", old);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.now() + 100);
      expect(await runtime.closeIfIdle("idle-partial", 10)).toBe(false);
      expect(runtime.interrupted("idle-partial")).toBe(true);
      expect(runtime.working("idle-partial")).toBe(false);
      await expect(runtime.withAgentAction("idle-partial", async () => "would dispatch")).rejects.toThrow(/interrupted|outcome|restart/i);
      await expect(runtime.retireForEngineSwitch("idle-partial", next)).rejects.toThrow(/uncertain/);
      expect(closeBrowser).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); unwatch(); await runtime.closeAll(); }
  });

  it("serializes transitions and blocks new views/takeovers while closing", async () => {
    const native = deferred<boolean>();
    const closeBrowser = vi.fn(() => native.promise);
    const runtime = new BrowserRuntime({ closeBrowser });
    const unwatch = runtime.watch("s", old);
    runtime.onIdleClose(() => { unwatch(); });
    const first = runtime.retireForEngineSwitch("s", next);
    const second = runtime.retireForEngineSwitch("s", next);
    expect(() => runtime.watch("s", next)).toThrow(/closing/);
    await expect(runtime.take("s", "person")).rejects.toThrow(/changing/);
    expect(closeBrowser).toHaveBeenCalledOnce();
    native.resolve(true); await Promise.all([first, second]);
    expect(closeBrowser).toHaveBeenCalledOnce();
    await runtime.closeAll();
  });

  it("refuses stale calls and views after a switch rather than relaunching the old engine", async () => {
    const native = deferred<boolean>();
    const runtime = new BrowserRuntime({ closeBrowser: () => native.promise });
    const unwatch = runtime.watch("s", old);
    runtime.onIdleClose(() => { unwatch(); });
    const switching = runtime.retireForEngineSwitch("s", next);
    const stale = runtime.agentRpc("s", old, "tools/call", { name: "agent_browser_click", arguments: { selector: "@e1" } });
    const rejected = expect(stale).rejects.toThrow(/launch settings changed/);
    native.resolve(true); await switching; await rejected;
    expect(() => runtime.watch("s", old)).toThrow(/launch settings changed/);
    await runtime.closeAll();
  });

  it("awaits idle exports and never calls the Chrome launcher for dual namespaces", async () => {
    vi.useFakeTimers();
    try {
      const vault = deferred(); const closeBrowser = vi.fn(async () => true);
      const launch = { ready: vi.fn(async () => {}), started: vi.fn(async () => {}), stopped: vi.fn() };
      const runtime = new BrowserRuntime({ closeBrowser, launch });
      const unwatch = runtime.watch("s", next);
      runtime.onIdleClose(() => vault.promise);
      vi.setSystemTime(Date.now() + 100);
      const closing = runtime.closeIfIdle("s", 10);
      expect(closeBrowser).not.toHaveBeenCalled();
      vault.resolve(); expect(await closing).toBe(true);
      await runtime.launchReady(old); await runtime.launched("s", next);
      expect(launch.ready).not.toHaveBeenCalled(); expect(launch.started).not.toHaveBeenCalled();
      expect(attachesToChrome({ AGENT_BROWSER_CDP: "http://127.0.0.1:1234", ...next.env })).toBe(false);
      expect(attachesToChrome({ AGENT_BROWSER_CDP: "http://127.0.0.1:1234" })).toBe(true);
      unwatch(); await runtime.closeAll();
    } finally { vi.useRealTimers(); }
  });
});
