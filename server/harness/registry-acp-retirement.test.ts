import { chmodSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import * as procs from "../procs.ts";
import { createAcpDriver } from "../drivers/acp/core.ts";
import { removeTempDir } from "../testing/cleanup.ts";
import { recordEvents } from "../testing/events.ts";
import { ProviderRegistry } from "./registry.ts";

const FAKE_CLI = fileURLToPath(new URL("../testing/fake-acp-cli.ts", import.meta.url));

describe("ACP registry replacement retirement", () => {
  it.each([false, true])("awaits retirement and preserves failed ownership (restart on MCP change: %s)", async (restartOnMcpChange) => {
    chmodSync(FAKE_CLI, 0o755);
    const scratch = mkdtempSync(join(tmpdir(), "omb-acp-retirement-"));
    const driver = createAcpDriver({
      driverKind: "retirement-test", displayName: "Retirement test", nativeSource: "retirement-test.acp",
      defaultCli: FAKE_CLI, models: { default: "m", options: [{ id: "m", label: "Model" }] },
      loginNote: "sign in", spawnArgs: () => [], pickAuthMethod: () => null,
      authFailure: "continue", isAuthenticated: () => true, restartOnMcpChange,
    });
    const create = vi.spyOn(driver, "create");
    const registry = new ProviderRegistry([driver]);
    const configs = { a: { driver: driver.driverKind, config: { cli: FAKE_CLI }, environment: { FAKE_ACP_MODE: "stall-after-text" } } };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let restoreStop: (() => void) | undefined;
    let pending: Promise<void> | undefined;
    let unlisten: (() => void) | undefined;
    try {
      await registry.load(configs);
      const original = registry.get("a")!;
      const recorder = recordEvents(original.adapter);
      unlisten = recorder.stop;
      await original.adapter.sendTurn({ threadId: "retire-me", text: "go", cwd: scratch });
      await recorder.until(event => event.type === "content.delta");
      const stop = vi.spyOn(procs, "killCliTree").mockImplementation(async () => { await gate; return false; });
      restoreStop = () => stop.mockRestore();
      await original.adapter.stopAll();
      let settled = false;
      pending = registry.load(configs).finally(() => { settled = true; });
      const rejected = expect(pending).rejects.toThrow(/could not stop safely/);
      await expect.poll(() => stop.mock.calls.length).toBeGreaterThan(0);
      expect(settled).toBe(false);
      expect(create).toHaveBeenCalledOnce();
      expect(registry.get("a")).toBeNull();
      release();
      await rejected;
      expect(registry.entries()).toHaveLength(1);
      expect(create).toHaveBeenCalledOnce();
      stop.mockRestore();
      await registry.load(configs);
      expect(create).toHaveBeenCalledTimes(2);
      expect(registry.get("a")).not.toBe(original);
    } finally {
      release();
      await pending?.catch(() => {});
      restoreStop?.();
      unlisten?.();
      await registry.disposeAll();
      create.mockRestore();
      await removeTempDir(scratch);
    }
  });
});
