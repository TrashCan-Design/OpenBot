import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { changedInstanceIds, engineLaunches, loadConfig, saveConfig, syncCredentialEnv, type AppConfig } from "../config.ts";
import { json, readBody } from "../harness/http.ts";
import { createConfigRoutes, type ConfigRouteDeps } from "./config.ts";
import { dispatchRoutes } from "./table.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
  saveConfig({ xai: { key: "" }, features: { browser: true } });
  syncCredentialEnv({ xai: { key: "" } });
});

async function fixture() {
    saveConfig({ xai: { key: "key-1" } });
    syncCredentialEnv({ xai: { key: "key-1" } });
    const cfg: AppConfig = loadConfig();
    let failReload = false;
    let reloadGate: Promise<void> | undefined;
    let busy = false;
    const closeAll = vi.fn();
    const broadcast = vi.fn();
    const reloadCalls: Array<string[]> = [];
    const providerConfigs = () => ({
      xai: { driver: "grok", environment: { XAI_API_KEY: cfg.xai?.key ?? "" } },
    });
    const deps = {
      store: { bots: [], patchBot: () => {}, clearVoiceSelections: () => {} },
      cfg,
      registry: { get: () => null, forgetSnapshots: () => {} },
      sessions: { revalidateEmailSessions: () => {} },
      browserCleanup: {
        hasPendingProfile: () => false,
        prepare: () => { throw new Error("unused"); },
        abort: () => {},
        commit: (r: unknown) => r,
        ensure: async () => true,
      },
      browserLive: { closeAll, closeForSession: () => {} },
      browserRuntime: { heldBy: () => null },
      usedBrowserSessions: new Map(),
      closeBrowser: async () => true,
      browserEngineSwitched: () => {},
      decider: { testKey: async () => ({ ok: true as const }) },
      sharedComputers: { close: () => {} },
      sharedComputerControl: { close: () => {} },
      hostedModels: false,
      cloudHome: false,
      lendingEnabled: () => false,
      providerConfigs,
      localVmIdleMs: () => 60_000,
      localVmIdles: { values: () => [] },
      localVmActiveThreads: { size: 0 },
      localVmLifecycleBusy: { size: 0 },
      localVmImageBusy: { get: () => false },
      localVmModeChangeBusy: { set: () => {} },
      providerConfigBusy: { get: () => busy, set: (value: boolean) => { busy = value; } },
      computerProviderConfigTransitions: new Set(),
      managedComputerOwners: () => [],
      providerOperationConflict: () => null,
      perBotLocalVmCountForModeChange: async () => 0,
      checkedModelSelection: () => ({ ok: false as const, status: 400, error: "unused" }),
      policyModelRefusal: () => undefined,
      browserSessionSpec: () => ({ command: "", env: {} }),
      configStatus: () => ({ xai: Boolean(cfg.xai?.key) }),
      configForAccess: (status: Record<string, unknown>) => status,
      resyncOpenCodeProviderKeys: () => {},
      revokeEngineCapabilities: () => {},
      reloadProviders: async (before: Record<string, unknown>) => {
        const changed = changedInstanceIds(before, engineLaunches(providerConfigs()));
        reloadCalls.push(changed);
        await reloadGate;
        if (failReload) throw new Error("provider retirement failed");
      },
      broadcast,
      drainQueuedSends: () => {},
    } as unknown as ConfigRouteDeps;

    const routes = [createConfigRoutes(deps)];
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url ?? "/", "http://localhost");
        await dispatchRoutes(routes, {
          req, res, url, path: url.pathname, method: req.method ?? "GET",
          auth: { kind: "loopback", scopes: ["admin"] }, json, readBody,
        });
      } catch (error) {
        json(res, 500, { error: error instanceof Error ? error.message : String(error) });
      }
    });
    servers.push(server);
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const patch = (body: unknown) => fetch(`${base}/api/config`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

    return { cfg, patch, reloadCalls, closeAll, broadcast, holdReload: (gate: Promise<void>) => { reloadGate = gate; }, failReload: (value: boolean) => { failReload = value; }, status: async () => (await fetch(`${base}/api/config`)).json() };
}

describe("config route engine reload reconciliation", () => {
  it("reports saved settings pending after failure until an explicit retry reconciles them", async () => {
    const h = await fixture();
    h.failReload(true);
    const first = await h.patch({ xai: { key: "key-2" } });
    expect(first.status).toBe(500);
    expect(h.cfg.xai?.key).toBe("key-2");
    expect(h.reloadCalls).toEqual([["xai"]]);
    expect(await h.status()).toMatchObject({ providerReconciliation: { pending: ["xai"], message: expect.stringContaining("reconciliation is pending") } });
    expect(h.broadcast).toHaveBeenLastCalledWith(expect.objectContaining({ providerReconciliation: expect.objectContaining({ pending: ["xai"] }) }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.reloadCalls).toHaveLength(1);

    h.failReload(false);
    const second = await h.patch({ xai: { key: "key-2" } });
    expect(second.status).toBe(200);
    expect(h.reloadCalls).toEqual([["xai"], ["xai"]]);
    expect(await h.status()).toMatchObject({ providerReconciliation: { pending: [] } });

    const third = await h.patch({ xai: { key: "key-2" } });
    expect(third.status).toBe(200);
    expect(h.reloadCalls).toEqual([["xai"], ["xai"]]);
  });

  it("reconciles the latest saved key when a second change supersedes a failed reload", async () => {
    const h = await fixture();
    h.failReload(true);
    expect((await h.patch({ xai: { key: "key-2" } })).status).toBe(500);
    h.failReload(false);
    expect((await h.patch({ xai: { key: "key-3" } })).status).toBe(200);
    expect(h.cfg.xai?.key).toBe("key-3");
    expect(h.reloadCalls).toEqual([["xai"], ["xai"]]);
    expect(await h.status()).toMatchObject({ providerReconciliation: { pending: [] } });
  });

  it("closes live browser viewers when the built-in browser is disabled", async () => {
    const h = await fixture();
    h.cfg.features = { ...h.cfg.features, browser: true };
    expect((await h.patch({ features: { browser: false } })).status).toBe(200);
    expect(h.closeAll).toHaveBeenCalledExactlyOnceWith();
    expect(h.cfg.features?.browser).toBe(false);
    expect(h.reloadCalls).toEqual([]);
  });

  it("rejects overlapping config saves while reconciliation owns the current generation", async () => {
    const h = await fixture();
    let release!: () => void;
    h.holdReload(new Promise<void>((resolve) => { release = resolve; }));
    const first = h.patch({ xai: { key: "key-2" } });
    await vi.waitFor(() => expect(h.reloadCalls).toHaveLength(1));
    expect(await h.status()).toMatchObject({ providerReconciliation: { pending: ["xai"] } });
    expect((await h.patch({ xai: { key: "key-3" } })).status).toBe(409);
    expect(h.cfg.xai?.key).toBe("key-2");
    release();
    expect((await first).status).toBe(200);
    expect(h.reloadCalls).toEqual([["xai"]]);
    expect(await h.status()).toMatchObject({ providerReconciliation: { pending: [] } });
  });
});
