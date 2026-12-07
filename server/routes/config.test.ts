import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { changedInstanceIds, engineLaunches, loadConfig, saveConfig, type AppConfig } from "../config.ts";
import { json, readBody } from "../harness/http.ts";
import { createConfigRoutes, type ConfigRouteDeps } from "./config.ts";
import { dispatchRoutes } from "./table.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
  saveConfig({ xai: { key: "" } });
});

describe("config route engine reload reconciliation", () => {
  it("retains pending reconciliation when reloadProviders fails so an identical PATCH retries retirement", async () => {
    saveConfig({ xai: { key: "key-1" } });
    const cfg: AppConfig = loadConfig();
    let failReload = true;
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
      browserLive: { closeAll: () => {}, closeForSession: () => {} },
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
      providerConfigBusy: { get: () => false, set: () => {} },
      computerProviderConfigTransitions: new Set(),
      managedBoatOwners: () => [],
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
        if (failReload) throw new Error("provider retirement failed");
      },
      broadcast: () => {},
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
    const patch = (key: string) => fetch(`${base}/api/config`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ xai: { key } }),
    });

    const first = await patch("key-2");
    expect(first.status).toBe(500);
    expect(reloadCalls).toEqual([["xai"]]);

    // Retry with identical config: reloadProviders must still be retried for xai.
    failReload = false;
    const second = await patch("key-2");
    expect(second.status).toBe(200);
    expect(reloadCalls).toEqual([["xai"], ["xai"]]);

    // Once reconciliation succeeds, another identical PATCH does not reload again.
    const third = await patch("key-2");
    expect(third.status).toBe(200);
    expect(reloadCalls).toEqual([["xai"], ["xai"]]);
  });
});
