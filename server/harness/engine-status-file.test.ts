import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";

import { removeTempDir } from "../testing/cleanup.ts";
import { engineStatusFile, flushEngineStatusFiles } from "./engine-status-file.ts";

let dir: string | undefined;
afterEach(async () => {
  if (dir) await removeTempDir(dir);
  dir = undefined;
});

it("writes what the save delay still holds when the process exits cleanly, once", () => {
  dir = mkdtempSync(join(tmpdir(), "omb-engine-status-"));
  const file = join(dir, "providers", "engine-status.json");
  const status = engineStatusFile(file);
  const row = { instanceId: "work", driverKind: "antigravityAgent", cli: "agy", snapshot: { state: "available" as const, authenticated: true } };
  status.save([row]);
  expect(existsSync(file)).toBe(false);
  flushEngineStatusFiles();
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ v: 1, engines: [row] });
  const read = status.read(() => ({ driverKind: "antigravityAgent", cli: "agy" }));
  expect(read.get("work")).toEqual({ state: "available", authenticated: true });
  flushEngineStatusFiles();
  expect(process.listeners("exit").filter((listener) => listener === flushEngineStatusFiles)).toHaveLength(1);
});

it("keeps the marks the welcome and the AI tests read: a ChatGPT plan and OpenCode's free backup", () => {
  dir = mkdtempSync(join(tmpdir(), "omb-engine-status-"));
  const file = join(dir, "providers", "engine-status.json");
  const status = engineStatusFile(file);
  const free = { state: "available" as const, authenticated: true, freeFallback: true };
  const plan = { state: "available" as const, authenticated: true, chatgptPlan: true, account: { email: "a@example.com", method: "login" as const } };
  status.save([
    { instanceId: "opencode", driverKind: "opencodeGo", cli: "opencode", snapshot: free },
    { instanceId: "codex", driverKind: "codex", cli: "codex", snapshot: plan },
  ]);
  flushEngineStatusFiles();
  const read = status.read((instanceId) => instanceId === "opencode" ? { driverKind: "opencodeGo", cli: "opencode" } : { driverKind: "codex", cli: "codex" });
  expect(read.get("opencode")).toEqual(free);
  expect(read.get("codex")).toEqual(plan);
});

it("strips unvalidated account from antigravityAgent seeds on both save and read", () => {
  dir = mkdtempSync(join(tmpdir(), "omb-engine-status-"));
  const file = join(dir, "providers", "engine-status.json");
  const status = engineStatusFile(file);
  const agy = { state: "available" as const, authenticated: true, account: { email: "stale@example.test", method: "login" as const } };
  const codex = { state: "available" as const, authenticated: true, account: { email: "codex@example.test", method: "login" as const } };
  status.save([
    { instanceId: "agy", driverKind: "antigravityAgent", cli: "agy", snapshot: agy },
    { instanceId: "codex", driverKind: "codex", cli: "codex", snapshot: codex },
  ]);
  flushEngineStatusFiles();
  const saved = JSON.parse(readFileSync(file, "utf8")) as { engines: Array<{ instanceId: string; snapshot: Record<string, unknown> }> };
  expect(saved.engines.find((row) => row.instanceId === "agy")?.snapshot.account).toBeUndefined();
  expect(saved.engines.find((row) => row.instanceId === "codex")?.snapshot.account).toEqual(codex.account);
  expect(agy.account).toEqual({ email: "stale@example.test", method: "login" });

  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({
    v: 1,
    engines: [
      { instanceId: "agy", driverKind: "antigravityAgent", cli: "agy", snapshot: agy },
      { instanceId: "codex", driverKind: "codex", cli: "codex", snapshot: codex },
    ],
  }));
  const loaded = status.read((id) => id === "agy" ? { driverKind: "antigravityAgent", cli: "agy" } : { driverKind: "codex", cli: "codex" });
  expect(loaded.get("agy")).toEqual({ state: "available", authenticated: true });
  expect(loaded.get("codex")).toEqual(codex);
});
