import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createDualBrowserHost, DualBrowserUnavailableError, qutebrowserInfrastructureFailure, type DualBrowserBackend, type DualBrowserContext, type DualBrowserHostOptions, type DualBrowserProvider } from "./dual-browser.ts";
import { TransportError, type BrowserSpawnSpec } from "../browser-runtime.ts";

const context = (): DualBrowserContext => ({ session: `bot-${randomUUID()}`, botId: "fixture", threadId: randomUUID(), dataDir: "/fixture" });
const spec = (ctx: DualBrowserContext, backend = "qutebrowser"): BrowserSpawnSpec => ({ command: "fixture-browser", args: ["mcp"], env: { AGENT_BROWSER_SESSION: ctx.session, AGENT_BROWSER_NAMESPACE: backend } });
const chrome = (): BrowserSpawnSpec => ({ command: "omb-cdp", args: ["fixture-profile"], env: {} });
function fixture(overrides: Partial<DualBrowserProvider> = {}, notify: DualBrowserHostOptions["notify"] = vi.fn(async () => {})) {
  const provider: DualBrowserProvider = { available: () => true, resolve: async (backend, ctx) => spec(ctx, backend), prepare: vi.fn(async () => {}),
    export: vi.fn(async () => {}), hydrate: async () => ({ hydratedCookies: 0 }), teardown: vi.fn(async () => {}), ...overrides };
  const retire = vi.fn(async () => {}), closeViewers = vi.fn();
  return { provider, retire, notify, host: createDualBrowserHost({ provider, retire, closeViewers, notify }) };
}
const input = (promptText = "show me the browser") => ({ promptText, watched: false, current: () => {}, chrome });
async function failQutebrowser(backend: DualBrowserBackend) {
  if (backend === "qutebrowser") throw new DualBrowserUnavailableError(backend, "startup unavailable");
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(ready => { resolve = ready; });
  return { promise, resolve };
}

describe("dual browser host boundaries", () => {
  it("prepares Qutebrowser first for a supported read when both backends are available", async () => {
    const f = fixture(), ctx = context();
    expect((await f.host.prepare(ctx, input("read this page"))).env.AGENT_BROWSER_NAMESPACE).toBe("qutebrowser");
    expect(f.provider.prepare).toHaveBeenCalledExactlyOnceWith("qutebrowser", ctx, expect.any(Object), expect.any(Function));
  });

  it.each(["resolve", "prepare"] as const)("uses explicitly requested Obscura for a read after Qutebrowser %s is unavailable", async stage => {
    const events: string[] = [], f = fixture(), ctx = context();
    const unavailable = async (backend: DualBrowserBackend, current: DualBrowserContext) => {
      events.push(backend);
      if (backend === "qutebrowser") throw new DualBrowserUnavailableError(backend, "not installed", false);
      return spec(current, backend);
    };
    if (stage === "resolve") f.provider.resolve = unavailable;
    else f.provider.prepare = async (backend, current) => { await unavailable(backend, current); };
    expect((await f.host.prepare(ctx, input("use Obscura to read this page"))).env.AGENT_BROWSER_NAMESPACE).toBe("obscura");
    expect(events).toEqual(["qutebrowser", "obscura"]);
    expect((await f.host.prepare(ctx, input(""))).env.AGENT_BROWSER_NAMESPACE).toBe("obscura");
    expect(f.notify).not.toHaveBeenCalled();
    expect(f.host.state(ctx)?.backend).toBe("obscura");
    if (stage === "prepare") expect(f.provider.teardown).toHaveBeenCalledExactlyOnceWith(ctx, expect.any(Function));
  });

  it("does not use the read fallback for denied authority or an interactive task", async () => {
    const denied = fixture({ resolve: async () => { throw new Error("lease revoked"); } });
    await expect(denied.host.prepare(context(), input("read this page"))).rejects.toThrow("lease revoked");
    expect(denied.notify).not.toHaveBeenCalled();
    const prepare = vi.fn(async (_backend: DualBrowserBackend) => { throw new DualBrowserUnavailableError("qutebrowser", "not installed", false); });
    const interactive = fixture({ prepare });
    await expect(interactive.host.prepare(context(), input("read this page and click submit"))).rejects.toThrow("not installed");
    expect(prepare).toHaveBeenCalledOnce();
    expect(prepare.mock.calls[0]?.[0]).toBe("qutebrowser");
    expect(interactive.notify).not.toHaveBeenCalled();
  });

  it("preserves an interactive pin when a later read loses its Qutebrowser runtime", async () => {
    const f = fixture(), ctx = context();
    await f.host.prepare(ctx, input("sign in"));
    await f.host.closeSession(ctx.session);
    const resolve = vi.fn(async () => { throw new DualBrowserUnavailableError("qutebrowser", "not installed", false); });
    f.provider.resolve = resolve;
    await expect(f.host.prepare(ctx, input("read this page"))).rejects.toThrow("not installed");
    expect(resolve).toHaveBeenCalledOnce();
    expect(f.host.state(ctx)?.backend).toBe("qutebrowser");
  });

  it("does not loop between unavailable read and interactive backends", async () => {
    const resolve = vi.fn(async (backend: DualBrowserBackend, ctx: DualBrowserContext) => { if (backend === "firefox") return spec(ctx, backend); throw new DualBrowserUnavailableError(backend, "not installed"); });
    const f = fixture({ resolve }), ctx = context();
    await expect(f.host.prepare(ctx, input("use Obscura to read this page"))).resolves.toMatchObject({ env: { AGENT_BROWSER_NAMESPACE: "firefox" } });
    expect(resolve.mock.calls.map(call => call[0])).toEqual(["qutebrowser", "obscura", "qutebrowser", "qutebrowser", "qutebrowser", "firefox"]);
    expect(f.notify).toHaveBeenCalledExactlyOnceWith(ctx.threadId, expect.stringContaining("three infrastructure attempts"));
  });

  it("re-admits only an existing actor before desktop takeover and rejects a concurrent foreign lease", async () => {
    const first = { ...context(), profile: { profileId: "work", partitionId: randomUUID() } }, next = { ...first, botId: "next", threadId: randomUUID() }, pending = deferred();
    const admit = vi.fn(async () => { await pending.promise; }), f = fixture({ admit }), changed = vi.fn();
    const host = createDualBrowserHost({ provider: f.provider, retire: f.retire, closeViewers: vi.fn(), transfer: () => () => {}, actorChanged: changed });
    await host.admitActor(first, () => {}); expect(f.provider.prepare).not.toHaveBeenCalled(); expect(admit).not.toHaveBeenCalled();
    await host.prepare(first, input()); await host.admitActor(first, () => {}); expect(admit).not.toHaveBeenCalled();
    let current = true;
    const handoff = host.admitActor(next, () => { if (!current) throw new Error("foreign lease acquired"); });
    const refused = expect(handoff).rejects.toThrow("foreign lease acquired");
    await vi.waitFor(() => expect(admit).toHaveBeenCalledOnce()); current = false; pending.resolve(); await refused;
    expect(host.context(first.session)).toEqual(first); expect(changed).toHaveBeenCalledOnce(); expect(f.provider.prepare).toHaveBeenCalledOnce();
  });

  it("exports a surviving member's exact shared recipient read-only without re-admitting or changing the active actor", async () => {
    const first = { ...context(), profile: { profileId: "work", partitionId: randomUUID() } }, actor = { botId: "survivor", threadId: randomUUID() };
    const admit = vi.fn(async () => {}), exported = vi.fn(async (_ctx, current: () => void) => current());
    const f = fixture({ admit, export: exported }); let removed = false, lease = true;
    const host = createDualBrowserHost({ provider: f.provider, retire: f.retire, closeViewers: vi.fn(), authority: ctx => () => { if (removed && ctx.botId === first.botId) throw new Error("actor removed"); } });
    await host.prepare(first, input()); removed = true;
    await host.exportSession(first.session, () => { if (!lease) throw new Error("lease revoked"); }, actor);
    expect(exported).toHaveBeenCalledExactlyOnceWith({ ...first, ...actor }, expect.any(Function));
    expect(host.context(first.session)).toEqual(first); expect(admit).not.toHaveBeenCalled();
    lease = false; await expect(host.exportSession(first.session, () => { if (!lease) throw new Error("lease revoked"); }, actor)).rejects.toThrow("lease revoked");
    expect(exported).toHaveBeenCalledOnce();
    lease = true; await host.retireSession(first.session, () => { if (!lease) throw new Error("lease revoked"); }, actor);
    expect(exported).toHaveBeenCalledTimes(2); expect(f.provider.teardown).toHaveBeenCalledExactlyOnceWith({ ...first, ...actor }, expect.any(Function));
    expect(admit).not.toHaveBeenCalled(); expect(host.context(first.session)).toBeUndefined();
  });

  it("re-admits an assigned actor on one named profile without replacing its live browser", async () => {
    const first = { ...context(), profile: { profileId: "work", partitionId: "retained-work" } };
    const next = { ...first, botId: "second", threadId: randomUUID() };
    const admit = vi.fn(async (_context: DualBrowserContext, current: () => void) => current());
    const f = fixture({ admit }), changed = vi.fn();
    const host = createDualBrowserHost({ provider: f.provider, retire: f.retire, closeViewers: vi.fn(), transfer: () => () => {}, actorChanged: changed });
    const original = await host.prepare(first, input());
    expect(await host.prepare(next, input(""))).toBe(original);
    expect(admit).toHaveBeenCalledExactlyOnceWith(next, expect.any(Function));
    expect(f.provider.prepare).toHaveBeenCalledOnce();
    expect(f.provider.teardown).not.toHaveBeenCalled();
    expect(host.context(first.session)).toEqual(next);
    expect(changed).toHaveBeenCalledTimes(2);
    await host.purgeBot(next.botId, () => {});
    expect(host.context(first.session)).toEqual(next);
  });

  it("keeps failure counts and Firefox selection separate for two bots in one conversation", async () => {
    const first = context(), next = { ...context(), botId: "second", threadId: first.threadId };
    const f = fixture();
    await f.host.prepare(first, input());
    await f.host.prepare(next, input());
    for (let i = 0; i < 3; i++) f.host.outcome(first.session, new TransportError("lost connection"));
    expect((await f.host.prepare(next, input(""))).env.AGENT_BROWSER_NAMESPACE).toBe("qutebrowser");
    expect(f.notify).not.toHaveBeenCalled();
    expect((await f.host.prepare(first, input(""))).env.AGENT_BROWSER_NAMESPACE).toBe("firefox");
    expect((await f.host.prepare(next, input(""))).env.AGENT_BROWSER_NAMESPACE).toBe("qutebrowser");
    expect(f.notify).toHaveBeenCalledOnce();
  });

  it("never grants another actor Chrome after an unavailable shared browser", async () => {
    const first = { ...context(), profile: { profileId: "work", partitionId: randomUUID() } };
    const next = { ...first, botId: "second", threadId: randomUUID() };
    const f = fixture({ prepare: vi.fn(failQutebrowser) });
    await expect(f.host.prepare(first, input())).resolves.toMatchObject({ env: { AGENT_BROWSER_NAMESPACE: "firefox" } });
    expect(f.notify).toHaveBeenCalledExactlyOnceWith(first.threadId, expect.stringContaining("three infrastructure attempts"));
    await expect(f.host.admitActor(next, () => {})).rejects.toThrow("other bot's Firefox");
    await f.host.closeSession(first.session);
    f.provider.prepare = vi.fn(async () => {});
    expect(await f.host.prepare(next, input(""))).toEqual(spec(next));
    expect(f.provider.prepare).toHaveBeenCalledOnce();
    expect(f.notify).toHaveBeenCalledOnce();
  });

  it("rejects a different recipient and leaves the actor intact when shared admission is revoked", async () => {
    const first = { ...context(), profile: { profileId: "work", partitionId: "work" } };
    const f = fixture({ admit: async () => { throw new Error("membership revoked"); } });
    const host = createDualBrowserHost({ provider: f.provider, retire: f.retire, closeViewers: vi.fn(), transfer: () => () => {} });
    await host.prepare(first, input());
    await expect(host.prepare({ ...first, botId: "second", threadId: randomUUID() }, input())).rejects.toThrow("membership revoked");
    expect(host.context(first.session)).toEqual(first);
    await expect(host.prepare({ ...first, profile: { profileId: "other", partitionId: "other" } }, input())).rejects.toThrow("another authentication context");
    expect(f.provider.teardown).not.toHaveBeenCalled();
  });

  it("re-admits a current shared actor before exporting the prior actor's browser during a backend switch", async () => {
    const first = { ...context(), profile: { profileId: "work", partitionId: randomUUID() } }, next = { ...first, botId: "survivor", threadId: randomUUID() };
    let deleted = false;
    const events: string[] = [];
    const f = fixture({ admit: async (ctx, current) => { current(); expect(ctx.botId).toBe("survivor"); events.push("admit"); }, export: async (ctx, current) => { current(); expect(ctx.botId).toBe("survivor"); events.push("export"); } });
    const host = createDualBrowserHost({ provider: f.provider, retire: f.retire, closeViewers: vi.fn(), transfer: () => () => {}, authority: ctx => () => { if (deleted && ctx.botId === first.botId) throw new Error("actor removed"); } });
    await host.prepare(first, input()); deleted = true;
    expect(await host.prepare(next, input("use Chrome"))).toEqual(chrome());
    expect(events).toEqual(["admit", "export"]);
    expect(f.provider.teardown).toHaveBeenCalledExactlyOnceWith(next, expect.any(Function));
  });

  it("exports and retires a completed thread before preparing the same recipient for its next thread", async () => {
    const events: string[] = [], first = context(), next = { ...first, threadId: randomUUID() };
    const provider: DualBrowserProvider = { available: () => true, resolve: async (backend, ctx) => spec(ctx, backend), prepare: async (_backend, ctx) => { events.push(`prepare:${ctx.threadId}`); }, export: async ctx => { events.push(`export:${ctx.threadId}`); }, teardown: async ctx => { events.push(`close:${ctx.threadId}`); }, hydrate: async () => ({ hydratedCookies: 0 }) };
    let oldTurnRunning = true;
    const host = createDualBrowserHost({ provider, retire: async () => {}, closeViewers: () => {}, transfer: () => () => { if (oldTurnRunning) throw new Error("old turn active"); } });
    await host.prepare(first, input());
    await expect(host.prepare(next, input())).rejects.toThrow("old turn active");
    expect(events).toEqual([`prepare:${first.threadId}`]); oldTurnRunning = false;
    await host.prepare(next, input());
    expect(events).toEqual([`prepare:${first.threadId}`, `export:${first.threadId}`, `close:${first.threadId}`, `prepare:${next.threadId}`]);
    expect(host.context(first.session)).toEqual(next);
  });

  it("keeps ordinary failed exports intact while explicit revocation purges only its captured generation", async () => {
    const ctx = context(), purge = vi.fn(async (_ctx, current: () => void) => current());
    const f = fixture({ export: async () => { throw new Error("export refused"); }, purge });
    await f.host.prepare(ctx, input());
    await expect(f.host.closeSession(ctx.session)).rejects.toThrow("export refused");
    expect(f.provider.teardown).not.toHaveBeenCalled();
    await f.host.purgeSession(ctx.session);
    expect(purge).toHaveBeenCalledExactlyOnceWith(ctx, expect.any(Function));
    expect(f.host.context(ctx.session)).toBeUndefined();
  });
  it("does not hydrate a canceled request after waiting for another preparation", async () => {
    const ctx = context(), hydrate = vi.fn(async () => ({ hydratedCookies: 0 }));
    let release!: () => void;
    const f = fixture({ hydrate, available: backend => backend === "obscura" });
    await f.host.prepare(ctx, input("use Obscura to read this page"));
    f.provider.resolve = () => new Promise(resolve => { release = () => resolve(spec(ctx)); });
    const switching = f.host.prepare(ctx, input());
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    let canceled = false;
    const hydration = f.host.hydrate(ctx.session, "https://example.com/", { ...ctx, current: () => { if (canceled) throw new Error("stale hydration"); } });
    const rejected = expect(hydration).rejects.toThrow("stale hydration");
    canceled = true;
    release();
    await switching;
    await rejected;
    expect(hydrate).not.toHaveBeenCalled();
  });

  it("rejects queued hydration when the active browser context changed", async () => {
    const ctx = context(), hydrate = vi.fn(async () => ({ hydratedCookies: 0 }));
    let release!: () => void;
    const f = fixture({ hydrate, available: backend => backend === "obscura" });
    await f.host.prepare(ctx, input("use Obscura to read this page"));
    f.provider.teardown = () => new Promise(resolve => { release = resolve; });
    const closing = f.host.closeSession(ctx.session);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    const hydration = f.host.hydrate(ctx.session, "https://example.com/", { ...ctx, current: () => {} });
    const rejected = expect(hydration).rejects.toThrow("context changed");
    release();
    await closing;
    await rejected;
    expect(hydrate).not.toHaveBeenCalled();
  });

  it("exports a bot's active secondary and group contexts without exporting another bot", async () => {
    const f = fixture(), secondary = context(), group = context(), other = { ...context(), botId: "other" };
    await f.host.prepare(secondary, input());
    await f.host.prepare(group, input());
    await f.host.prepare(other, input());
    await f.host.exportBot("fixture", () => true);
    expect(f.provider.export).toHaveBeenCalledTimes(2);
    expect(f.provider.export).toHaveBeenCalledWith(secondary, expect.any(Function));
    expect(f.provider.export).toHaveBeenCalledWith(group, expect.any(Function));
    expect(f.provider.export).not.toHaveBeenCalledWith(other, expect.any(Function));
  });

  it("exports only visible private audiences of the same bot", async () => {
    const f = fixture(), ada = context(), cleo = context();
    await f.host.prepare(ada, input()); await f.host.prepare(cleo, input());
    await f.host.exportBot(ada.botId, threadId => threadId === ada.threadId);
    expect(f.provider.export).toHaveBeenCalledExactlyOnceWith(ada, expect.any(Function));
  });

  it("recognizes the runtime's actual transport class without counting generic or name-spoofed errors", () => {
    const transport = new TransportError("MCP socket closed");
    expect(transport.name).toBe("Error");
    expect(qutebrowserInfrastructureFailure(transport)).toBe(true);
    expect(qutebrowserInfrastructureFailure(new Error("takeover refused"))).toBe(false);
    expect(qutebrowserInfrastructureFailure(Object.assign(new Error("unrelated error"), { name: "TransportError" }))).toBe(false);
  });
  it("makes three safe failed preparations and publishes the notice without planning Chrome", async () => {
    const events: string[] = [];
    const f = fixture({ prepare: async backend => { if (backend === "firefox") { events.push("firefox"); return; } events.push("prepare"); throw new DualBrowserUnavailableError("qutebrowser", "not installed"); } }, vi.fn(async () => { events.push("notice"); }));
    f.retire.mockImplementation(async () => { events.push("retire"); });
    await expect(f.host.prepare(context(), input())).resolves.toMatchObject({ env: { AGENT_BROWSER_NAMESPACE: "firefox" } });
    expect(events).toEqual(["retire", "prepare", "retire", "prepare", "retire", "prepare", "notice", "retire", "firefox"]);
  });

  it("fails closed on an absent native provider without synthesizing readiness attempts or fallback", async () => {
    const retire = vi.fn(async () => {});
    const notify = vi.fn(async () => {}), chooseChrome = vi.fn(chrome), ctx = context();
    const host = createDualBrowserHost({ retire, closeViewers: () => {}, notify });
    await expect(host.prepare(ctx, { ...input(), chrome: chooseChrome })).rejects.toThrow("runtime prerequisites have not been verified");
    expect(host.state(ctx)).toBeUndefined();
    expect(retire).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(chooseChrome).not.toHaveBeenCalled();
  });

  it("permits explicit Chrome without inventing native readiness attempts", async () => {
    const retire = vi.fn(async () => {}), notify = vi.fn(async () => {}), ctx = context();
    const host = createDualBrowserHost({ retire, closeViewers: () => {}, notify });
    expect((await host.prepare(ctx, input("use Chrome for this page"))).command).toBe("omb-cdp");
    expect(host.state(ctx)).toMatchObject({ backend: "chrome", quteFailures: 0, pinned: true });
    expect(retire).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
  });

  it("fails closed without notification after three actual provider readiness failures", async () => {
    const f = fixture({ prepare: failQutebrowser });
    const host = createDualBrowserHost({ provider: f.provider, retire: f.retire, closeViewers: () => {} });
    const chooseChrome = vi.fn(chrome);
    await expect(host.prepare(context(), { ...input(), chrome: chooseChrome })).rejects.toThrow("user-visible notification");
    expect(f.retire).toHaveBeenCalledTimes(3);
    expect(chooseChrome).not.toHaveBeenCalled();
  });

  it("retains a failed notice for retry and does not silently dispatch Chrome", async () => {
    const ctx = context(), notify = vi.fn().mockRejectedValueOnce(new Error("delivery unavailable")).mockResolvedValue(undefined);
    const f = fixture({ prepare: failQutebrowser }, notify);
    await expect(f.host.prepare(ctx, input())).rejects.toThrow("delivery unavailable");
    expect(f.host.state(ctx)).toMatchObject({ backend: "qutebrowser", quteFailures: 3 });
    expect(f.retire).toHaveBeenCalledTimes(3);
    await expect(f.host.prepare(ctx, input(""))).resolves.toMatchObject({ env: { AGENT_BROWSER_NAMESPACE: "firefox" } });
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("waits for delivery before switching to Firefox and still requires permission for Chrome", async () => {
    const arrived = deferred(), delivered = deferred();
    const ctx = context(), chooseChrome = vi.fn(chrome);
    const prepare = vi.fn(failQutebrowser);
    const f = fixture({ prepare }, vi.fn(async () => { arrived.resolve(); await delivered.promise; }));
    const pending = f.host.prepare(ctx, { ...input(), chrome: chooseChrome });
    await arrived.promise;
    expect(f.host.state(ctx)).toMatchObject({ backend: "qutebrowser", quteFailures: 3 });
    expect(prepare).toHaveBeenCalledTimes(3);
    expect(chooseChrome).not.toHaveBeenCalled();
    delivered.resolve();
    await expect(pending).resolves.toMatchObject({ env: { AGENT_BROWSER_NAMESPACE: "firefox" } });
    expect(chooseChrome).not.toHaveBeenCalled();
    expect((await f.host.prepare(ctx, { ...input("use Chrome"), chrome: chooseChrome })).command).toBe("omb-cdp");
    expect(f.host.state(ctx)).toMatchObject({ backend: "chrome", quteFailures: 0, pinned: true });
    expect(chooseChrome).toHaveBeenCalledTimes(1);
    expect((await f.host.prepare(ctx, { ...input(""), chrome: chooseChrome })).command).toBe("omb-cdp");
    expect(f.notify).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledTimes(4);
  });

  it("does not pin or prepare Chrome if ownership expires during successful delivery", async () => {
    const ctx = context(), chooseChrome = vi.fn(chrome);
    let current = true;
    const prepare = vi.fn(failQutebrowser);
    const f = fixture({ prepare }, vi.fn(async () => { current = false; }));
    await expect(f.host.prepare(ctx, { ...input(), chrome: chooseChrome,
      current: () => { if (!current) throw new Error("canceled"); },
    })).rejects.toThrow("canceled");
    expect(f.host.state(ctx)).toMatchObject({ backend: "qutebrowser", quteFailures: 3 });
    expect(chooseChrome).not.toHaveBeenCalled();
    expect(prepare).toHaveBeenCalledTimes(3);
  });

  it("rechecks ownership in the continuation that records failure after notification", async () => {
    const ctx = context(), chooseChrome = vi.fn(chrome);
    let live = true;
    const f = fixture({ resolve: async () => { throw new DualBrowserUnavailableError("qutebrowser", "startup unavailable"); } },
      vi.fn(() => { queueMicrotask(() => queueMicrotask(() => { live = false; })); }));
    await expect(f.host.prepare(ctx, { ...input(), chrome: chooseChrome,
      current: () => { if (!live) throw new Error("ownership expired"); },
    })).rejects.toThrow("ownership expired");
    expect(f.host.state(ctx)).toMatchObject({ backend: "qutebrowser", quteFailures: 3 });
    expect(chooseChrome).not.toHaveBeenCalled();
    expect(f.retire).not.toHaveBeenCalled();
  });

  it("does not let an older notice receipt pin a new fallback decision after recovery", async () => {
    const ctx = context(), chooseChrome = vi.fn(chrome);
    const arrived = deferred(), delivered = deferred();
    const f = fixture({}, vi.fn(async () => { arrived.resolve(); await delivered.promise; }));
    await f.host.prepare(ctx, input());
    for (let attempt = 0; attempt < 3; attempt++) f.host.outcome(ctx.session, new TransportError("connection lost"));
    const pending = f.host.prepare(ctx, { ...input(), chrome: chooseChrome });
    const refused = expect(pending).rejects.toThrow("no longer pending");
    await arrived.promise;
    f.host.outcome(ctx.session);
    expect(f.host.state(ctx)?.quteFailures).toBe(0);
    for (let attempt = 0; attempt < 3; attempt++) f.host.outcome(ctx.session, new TransportError("new connection lost"));
    delivered.resolve();
    await refused;
    expect(f.host.state(ctx)).toMatchObject({ backend: "qutebrowser", quteFailures: 3 });
    expect(chooseChrome).not.toHaveBeenCalled();
    expect(f.notify).toHaveBeenCalledTimes(1);
    await expect(f.host.prepare(ctx, { ...input(), chrome: chooseChrome })).resolves.toMatchObject({ env: { AGENT_BROWSER_NAMESPACE: "firefox" } });
    expect(f.notify).toHaveBeenCalledTimes(2);
    expect(chooseChrome).not.toHaveBeenCalled();
  });

  it("does not retry policy refusal or cancellation as infrastructure failure", async () => {
    const prepare = vi.fn(async () => { throw new Error("takeover refused"); });
    const f = fixture({ resolve: prepare });
    await expect(f.host.prepare(context(), input())).rejects.toThrow("takeover refused");
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(f.notify).not.toHaveBeenCalled();
  });

  it("rechecks canceled setup after resolution before retiring the old browser", async () => {
    let canceled = false;
    const f = fixture({ resolve: async (_backend, ctx) => { canceled = true; return spec(ctx); } });
    await expect(f.host.prepare(context(), { ...input(), current: () => { if (canceled) throw new Error("canceled"); } })).rejects.toThrow("canceled");
    expect(f.retire).not.toHaveBeenCalled();
  });

  it("rejects a prepared session or namespace that differs from its authorized context", async () => {
    const f = fixture({ resolve: async (_backend, ctx) => spec({ ...ctx, session: "another-browser" }) });
    await expect(f.host.prepare(context(), input())).rejects.toThrow("authorized session");
    expect(f.retire).not.toHaveBeenCalled();
  });

  it("exports only contexts registered to the requested thread", async () => {
    const f = fixture(), first = context(), second = context();
    await f.host.prepare(first, input()); await f.host.prepare(second, input());
    await f.host.exportThread(first.threadId);
    expect(f.provider.export).toHaveBeenCalledExactlyOnceWith(first, expect.any(Function));
    await f.host.closeAll();
    expect(f.provider.teardown).toHaveBeenCalledWith(first, expect.any(Function));
    expect(f.provider.teardown).toHaveBeenCalledWith(second, expect.any(Function));
  });

  it("serializes preparation for one logical session and aborts a stale queued generation", async () => {
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const ctx = context(), events: string[] = [];
    const f = fixture({ prepare: async (_backend, current) => { events.push(current.threadId); await gate; } });
    const first = f.host.prepare(ctx, input());
    let stale = false;
    const queued = f.host.prepare({ ...ctx, threadId: randomUUID() }, { ...input(), current: () => { if (stale) throw new Error("stale generation"); } });
    await vi.waitFor(() => expect(events).toHaveLength(1));
    stale = true; finish();
    await first; await expect(queued).rejects.toThrow("stale generation");
    expect(events).toEqual([ctx.threadId]);
  });

  it("reports failed export but retires the captured physical generation during shutdown", async () => {
    const f = fixture({ export: async () => { throw new Error("vault is unreadable"); } }), ctx = context();
    await f.host.prepare(ctx, input());
    await expect(f.host.closeAll()).rejects.toThrow("vault is unreadable");
    expect(f.provider.teardown).toHaveBeenCalledExactlyOnceWith(ctx, expect.any(Function));
    expect(f.host.context(ctx.session)).toBeUndefined();
  });

  it("waits for a pending fallback notice across concurrent preparations in one session", async () => {
    let deliver!: () => void;
    const notification = new Promise<void>(resolve => { deliver = resolve; });
    const notify = vi.fn(() => notification), ctx = context();
    const f = fixture({ prepare: failQutebrowser }, notify);
    const first = f.host.prepare(ctx, input()), second = f.host.prepare(ctx, input(""));
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(f.retire).toHaveBeenCalledTimes(3);
    deliver(); await Promise.all([expect(first).resolves.toMatchObject({ env: { AGENT_BROWSER_NAMESPACE: "firefox" } }), expect(second).resolves.toMatchObject({ env: { AGENT_BROWSER_NAMESPACE: "firefox" } })]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(f.retire).toHaveBeenCalledTimes(4);
  });

  it("serializes a thread's fallback notice even when its browser profile changes", async () => {
    let deliver!: () => void;
    const notification = new Promise<void>(resolve => { deliver = resolve; });
    const notify = vi.fn(() => notification), ctx = context();
    const f = fixture({ prepare: failQutebrowser }, notify);
    const first = f.host.prepare(ctx, input()), second = f.host.prepare({ ...ctx, session: "another-profile" }, input(""));
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(f.retire).toHaveBeenCalledTimes(3);
    deliver(); await Promise.all([expect(first).resolves.toMatchObject({ env: { AGENT_BROWSER_NAMESPACE: "firefox" } }), expect(second).resolves.toMatchObject({ env: { AGENT_BROWSER_NAMESPACE: "firefox" } })]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("refuses shared-profile reassignment across thread or bot authentication contexts", async () => {
    const prepare = vi.fn(async () => {}), f = fixture({ prepare }), ctx = context();
    await f.host.prepare(ctx, input());
    await expect(f.host.prepare({ ...ctx, threadId: randomUUID() }, input())).rejects.toThrow("another authentication context");
    await expect(f.host.prepare({ ...ctx, botId: "another-bot" }, input())).rejects.toThrow("another authentication context");
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(f.host.context(ctx.session)).toEqual(ctx);
  });

  it("does not publish a prepared context when old-browser retirement fails", async () => {
    const f = fixture(), ctx = context();
    f.retire.mockRejectedValue(new Error("vault export failed"));
    await expect(f.host.prepare(ctx, input())).rejects.toThrow("vault export failed");
    expect(f.host.context(ctx.session)).toBeUndefined();
    expect(f.provider.prepare).not.toHaveBeenCalled();
    expect(f.provider.teardown).not.toHaveBeenCalled();
  });

  it("records infrastructure failures after dispatch without retrying the action", async () => {
    const prepare = vi.fn(async () => {}), f = fixture({ prepare }), ctx = context();
    await f.host.prepare(ctx, input());
    for (let i = 0; i < 3; i++) f.host.outcome(ctx.session, new TransportError("MCP socket disconnected"));
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(f.notify).not.toHaveBeenCalled();
    await expect(f.host.prepare(ctx, input(""))).resolves.toMatchObject({ env: { AGENT_BROWSER_NAMESPACE: "firefox" } });
    expect(f.notify).toHaveBeenCalledTimes(1);
  });

  it("preserves the old browser if resolving or retiring its replacement fails", async () => {
    const f = fixture({ available: backend => backend === "obscura" }), ctx = context();
    await f.host.prepare(ctx, input("use Obscura to read the page"));
    f.provider.resolve = async () => { throw new Error("pure planning probe failed"); };
    await expect(f.host.prepare(ctx, input())).rejects.toThrow("pure planning probe failed");
    expect(f.host.context(ctx.session)).toEqual(ctx);
    expect(f.provider.teardown).not.toHaveBeenCalled();
    f.provider.resolve = async (backend, current) => spec(current, backend);
    f.retire.mockRejectedValue(new Error("old-browser export failed"));
    await expect(f.host.prepare(ctx, input())).rejects.toThrow("old-browser export failed");
    expect(f.provider.prepare).toHaveBeenCalledTimes(1);
    expect(f.provider.teardown).not.toHaveBeenCalled();
    expect(f.host.spec(ctx.session)?.env.AGENT_BROWSER_NAMESPACE).toBe("obscura");
  });

  it("keeps failed partial startup cleanup quarantined and retries cleanup before another startup", async () => {
    const prepare = vi.fn(failQutebrowser);
    const teardown = vi.fn().mockRejectedValueOnce(new Error("process still alive")).mockResolvedValue(undefined);
    const f = fixture({ prepare, teardown }), ctx = context();
    await expect(f.host.prepare(ctx, input())).rejects.toThrow("process still alive");
    expect(f.host.context(ctx.session)).toBeUndefined();
    expect(prepare).toHaveBeenCalledTimes(1);
    await f.host.closeAll();
    expect(teardown).toHaveBeenCalledTimes(2);
  });
});

it("readmits each new turn on the same physical Qute generation", async () => {
  const admit = vi.fn(async (_context, current: () => void) => current()), f = fixture({ admit }), ctx = context();
  await f.host.prepare(ctx, input()); await f.host.prepare(ctx, input());
  expect(f.provider.prepare).toHaveBeenCalledTimes(1); expect(admit).toHaveBeenCalledExactlyOnceWith(ctx, expect.any(Function));
});

it("cold recipient cleanup cannot retire a different bot sharing the same logical session", async () => {
  const purge = vi.fn(async (_context, current: () => void) => current()), f = fixture({ purge }), ctx = context();
  await f.host.prepare(ctx, input());
  const recipient = { ...ctx, botId: "other-bot" };
  await f.host.purgeSession(ctx.session, () => {}, recipient);
  expect(purge).toHaveBeenCalledExactlyOnceWith(recipient, expect.any(Function)); expect(f.host.context(ctx.session)).toEqual(ctx);
});

it("explicit restart reports an authority failure while physically retiring only its captured generation", async () => {
  const ctx = context(), provider = fixture().provider; let revoked = false;
  const host = createDualBrowserHost({ provider, authority: () => () => { if (revoked) throw new Error("revoked"); }, retire: async () => {}, closeViewers: () => {} });
  await host.prepare(ctx, input()); revoked = true;
  await expect(host.closeSession(ctx.session)).rejects.toThrow("revoked"); expect(provider.teardown).not.toHaveBeenCalled();
  await expect(host.restartSession(ctx.session, () => {})).rejects.toThrow("revoked");
  expect(provider.teardown).toHaveBeenCalledExactlyOnceWith(ctx, expect.any(Function)); expect(host.context(ctx.session)).toBeUndefined();
});

it("authorizes completed-thread export and retirement from the verified new claim after old thread access expires", async () => {
  const first = context(), next = { ...first, threadId: randomUUID() }, f = fixture(); let finished = false;
  const host = createDualBrowserHost({ provider: f.provider, closeViewers: () => {},
    authority: context => () => { if (finished && context.threadId === first.threadId) throw new Error("old task access expired"); },
    transfer: () => () => { if (!finished) throw new Error("old task still running"); },
    retire: async session => { await host.exportSession(session); },
  });
  await host.prepare(first, input());
  await expect(host.prepare(next, input())).rejects.toThrow("old task still running");
  finished = true;
  await expect(host.exportSession(first.session)).rejects.toThrow("old task access expired");
  await host.prepare(next, input());
  expect(f.provider.teardown).toHaveBeenCalledExactlyOnceWith(first, expect.any(Function)); expect(host.context(first.session)).toEqual(next);
});
