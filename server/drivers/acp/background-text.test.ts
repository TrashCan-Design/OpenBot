import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ensureDirs } from "../../config.ts";
import type { ProviderDriver, ProviderInstance, TextGenerationUsage } from "../../contracts.ts";
import { removeTempDir } from "../../testing/cleanup.ts";
import * as procs from "../../procs.ts";
import { BACKGROUND_TEXT_TIMEOUT_MS } from "./background-text.ts";
import { createAcpDriver, type AcpConfig, type AcpSupport } from "./core.ts";
import { CursorAgentDriver } from "./cursor.ts";
import { GeminiAgentDriver } from "./gemini.ts";
import { GrokAgentDriver } from "./grok.ts";
import { QwenAgentDriver } from "./qwen.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "testing", "fake-acp-cli.ts");
const ENV_KEYS = ["FAKE_ACP_MODE", "FAKE_ACP_DUMP", "FAKE_ACP_TEXT_REPLY", "FAKE_ACP_TEXT_USAGE"];

describe("ACP memory one-shot (generateMemoryText)", () => {
  let instance: ProviderInstance | undefined;
  let scratch: string;

  const create = async (driver: ProviderDriver<AcpConfig>) => {
    instance = await driver.create({ instanceId: "acp-memory-test", displayName: "ACP memory", environment: {}, enabled: true, config: { cli: FAKE_CLI, fullAuto: true } });
    return instance;
  };

  beforeEach(() => {
    ensureDirs();
    chmodSync(FAKE_CLI, 0o755);
    scratch = mkdtempSync(join(tmpdir(), "omb-acp-memory-test-"));
  });

  afterEach(async () => {
    for (const key of ENV_KEYS) delete process.env[key];
    await instance?.dispose();
    instance = undefined;
    await removeTempDir(scratch);
  });

  it.each([
    ["grok cli", GrokAgentDriver],
    ["gemini", GeminiAgentDriver],
    ["cursor", CursorAgentDriver],
    ["qwen", QwenAgentDriver],
  ])("answers with the engine's own text on %s, in a fresh session with no MCP servers", async (_name, driver) => {
    process.env.FAKE_ACP_TEXT_REPLY = '[{"text":"The person likes jazz","kind":"preference"}]';
    process.env.FAKE_ACP_DUMP = join(scratch, "dump.json");
    const engine = await create(driver);
    expect(engine.generateText).toBeUndefined();
    const usage: TextGenerationUsage[] = [];
    const answer = await engine.generateMemoryText!("You are the CAPTURE step", { onUsage: (row) => usage.push(row) });
    expect(answer).toBe('[{"text":"The person likes jazz","kind":"preference"}]');
    const session = JSON.parse(readFileSync(`${process.env.FAKE_ACP_DUMP}.session.json`, "utf8"));
    expect(session.mcpServers).toEqual([]);
    expect(JSON.parse(readFileSync(`${process.env.FAKE_ACP_DUMP}.initialize.json`, "utf8"))).toMatchObject({ clientInfo: { name: "openbot_memory", version: "1" } });
    expect(session.cwd).toMatch(/omb-acp-memory-/);
    expect(existsSync(session.cwd)).toBe(false);
    expect(usage).toEqual([expect.objectContaining({ input: 12, output: 4 })]);
  });

  it.each([
    ["in a separate counter", { inputTokens: 100, outputTokens: 10, cachedReadTokens: 20, totalTokens: 130 }, { input: 120, output: 10, cachedInput: 20 }],
    ["in the total", { inputTokens: 120, outputTokens: 10, cachedReadTokens: 20, totalTokens: 130 }, { input: 120, output: 10, cachedInput: 20 }],
    ["with zeroes", { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0 }, { input: 0, output: 0, cachedInput: 0 }],
    ["beside the input", { inputTokens: 5030, outputTokens: 3, cachedReadTokens: 152960, totalTokens: 157993 }, { input: 157990, output: 3, cachedInput: 152960 }],
    ["inside the input", { inputTokens: 1000, outputTokens: 10, cachedReadTokens: 800, totalTokens: 1010 }, { input: 1000, output: 10, cachedInput: 800 }],
    ["not at all", { inputTokens: 900, outputTokens: 20, totalTokens: 920 }, { input: 900, output: 20 }],
    ["with overflowing cache reads", { inputTokens: 1e308, outputTokens: 10, cachedReadTokens: 1e308 }, { input: 1e308, output: 10 }],
    ["with no input count", { outputTokens: 20, cachedReadTokens: 800 }, { output: 20 }],
  ])("books cache reads the agent reports %s", async (_name, reported, booked) => {
    process.env.FAKE_ACP_TEXT_REPLY = "[]";
    process.env.FAKE_ACP_TEXT_USAGE = JSON.stringify(reported);
    const usage: TextGenerationUsage[] = [];
    await (await create(GeminiAgentDriver)).generateMemoryText!("prompt", { onUsage: (row) => usage.push(row) });
    expect(usage).toEqual([{ model: usage[0]?.model, ...booked }]);
  });

  it("runs in the interactive mode even on an instance set to full auto", async () => {
    process.env.FAKE_ACP_TEXT_REPLY = "[]";
    process.env.FAKE_ACP_DUMP = join(scratch, "dump.json");
    await (await create(GrokAgentDriver)).generateMemoryText!("prompt");
    const { argv } = JSON.parse(readFileSync(process.env.FAKE_ACP_DUMP, "utf8"));
    expect(argv.slice(0, 2)).toEqual(["--permission-mode", "default"]);
  });

  it("fails closed when the agent reaches for a tool", async () => {
    const engine = await create(GrokAgentDriver);
    // the default fake turn streams text and then a tool call
    await expect(engine.generateMemoryText!("prompt")).rejects.toThrow(/tried to use a tool/);
  });

  it("refuses a permission request instead of answering it", async () => {
    process.env.FAKE_ACP_MODE = "permission";
    const engine = await create(GrokAgentDriver);
    await expect(engine.generateMemoryText!("prompt")).rejects.toThrow(/may not use|tried to use a tool/);
  });

  it("waits as long as the caller's options say", async () => {
    process.env.FAKE_ACP_MODE = "hang";
    const engine = await create(GrokAgentDriver);
    const started = Date.now();
    await expect(engine.generateMemoryText!("prompt", { timeoutMs: 500 })).rejects.toThrow(/timed out/);
    expect(Date.now() - started).toBeLessThan(BACKGROUND_TEXT_TIMEOUT_MS);
  });

  it("stops on abort", async () => {
    process.env.FAKE_ACP_MODE = "hang";
    const engine = await create(GrokAgentDriver);
    const controller = new AbortController();
    const pending = engine.generateMemoryText!("prompt", { signal: controller.signal });
    setTimeout(() => controller.abort(), 200);
    await expect(pending).rejects.toThrow(/aborted/);
  });

  it.each([false, true])("waits for process shutdown before removing its folder (tool refusal: %s)", async (refused) => {
    if (!refused) process.env.FAKE_ACP_TEXT_REPLY = "[]";
    const engine = await create(GrokAgentDriver);
    const kill = procs.killCliTree;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const stop = vi.spyOn(procs, "killCliTree").mockImplementation(async (child, timeout) => {
      await gate;
      return kill(child, timeout);
    });
    let settled = false;
    const pending = engine.generateMemoryText!("prompt").then(
      (text) => { settled = true; return text; },
      (error: Error) => { settled = true; return error; },
    );
    try {
      await expect.poll(() => stop.mock.calls.length).toBe(1);
      expect(settled).toBe(false);
    } finally {
      release();
      await pending;
      await Promise.all(stop.mock.calls.map(([child]) => kill(child)));
      stop.mockRestore();
    }
    const outcome = await pending;
    if (refused) expect(outcome).toEqual(expect.objectContaining({ message: expect.stringMatching(/tried to use a tool/) }));
    else expect(outcome).toBe("[]");
  });

  it.each(["false", "throw", "root-close"])("retains a background child and its folder after termination fails (%s)", async (failure) => {
    process.env.FAKE_ACP_TEXT_REPLY = "[]";
    process.env.FAKE_ACP_DUMP = join(scratch, "failed-stop.json");
    const engine = await create(GrokAgentDriver);
    const stop = vi.spyOn(procs, "killCliTree").mockImplementation(async (child) => {
      if (failure === "throw") throw new Error("termination failed");
      if (failure === "root-close" && child.exitCode === null && child.signalCode === null) {
        const closed = once(child, "close");
        child.kill("SIGKILL");
        await closed;
      }
      return false;
    });
    try {
      await expect(engine.generateMemoryText!("prompt")).rejects.toThrow(/could not stop safely/);
      const { cwd } = JSON.parse(readFileSync(`${process.env.FAKE_ACP_DUMP}.session.json`, "utf8"));
      expect(existsSync(cwd)).toBe(true);
      await expect(engine.dispose()).rejects.toThrow(/could not stop safely/);
      expect(existsSync(cwd)).toBe(true);
      await expect(engine.generateMemoryText!("late")).rejects.toThrow(/shutting down/);
      stop.mockRestore();
      await engine.dispose();
      expect(existsSync(cwd)).toBe(false);
    } finally {
      stop.mockRestore();
      await engine.dispose();
    }
  });

  it("stops a running background call before disposal completes", async () => {
    process.env.FAKE_ACP_MODE = "hang";
    process.env.FAKE_ACP_DUMP = join(scratch, "dispose-background.json");
    const engine = await create(GrokAgentDriver);
    const pending = engine.generateMemoryText!("prompt").catch((error: Error) => error);
    await expect.poll(() => existsSync(`${process.env.FAKE_ACP_DUMP}.session.json`)).toBe(true);
    const { cwd } = JSON.parse(readFileSync(`${process.env.FAKE_ACP_DUMP}.session.json`, "utf8"));
    await engine.dispose();
    expect(await pending).toBeInstanceOf(Error);
    expect(existsSync(cwd)).toBe(false);
  });

  it("refuses a background launch whose command resolves after disposal", async () => {
    let markResolving!: () => void;
    const resolving = new Promise<void>((resolve) => { markResolving = resolve; });
    let release!: (command: { command: string }) => void;
    const command = new Promise<{ command: string }>((resolve) => { release = resolve; });
    const engine = await create(createAcpDriver({
      driverKind: "background-disposal", displayName: "Background disposal", nativeSource: "test.acp",
      models: { default: "m", options: [{ id: "m", label: "Model" }] }, defaultCli: FAKE_CLI,
      loginNote: "sign in", spawnArgs: () => [], pickAuthMethod: () => null, authFailure: "continue",
      isAuthenticated: () => true, oneShotFolder: async () => scratch,
      resolveCommand: () => { markResolving(); return command; },
    }));
    const spawn = vi.spyOn(procs, "spawnCli");
    const pending = engine.generateMemoryText!("prompt");
    const rejected = expect(pending).rejects.toThrow(/shutting down/);
    try {
      await resolving;
      await engine.dispose();
      release({ command: FAKE_CLI });
      await rejected;
      expect(spawn).not.toHaveBeenCalled();
      expect(readdirSync(scratch)).toEqual([]);
    } finally {
      release({ command: FAKE_CLI });
      await pending.catch(() => {});
      spawn.mockRestore();
    }
  });

  it("is absent on an engine that opts out", async () => {
    const support: AcpSupport = {
      driverKind: "opt-out-test", displayName: "Opt out", models: { default: "m", options: [{ id: "m", label: "m" }] },
      defaultCli: FAKE_CLI, nativeSource: "opt-out-test.acp", loginNote: "sign in", spawnArgs: () => [],
      pickAuthMethod: () => null, authFailure: "continue", isAuthenticated: () => true, backgroundText: false,
    };
    expect((await create(createAcpDriver(support))).generateMemoryText).toBeUndefined();
  });
});
