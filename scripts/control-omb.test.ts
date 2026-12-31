// What crosses from the launching shell into a fixture server: only what a
// test scripted on purpose. A real OpenAI key must never reach a fixture that
// could send it to OpenAI.
import { mkdtempSync, readdirSync, readlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";

import { launchVerificationServer, verificationServerEnvironment, verificationBrowserEnvironment } from "./control-omb.ts";

const childEnv = (parentEnv: NodeJS.ProcessEnv) => verificationServerEnvironment(parentEnv, join(tmpdir(), "omb-fixture-env"), 9100);

describe("explicit native fixture components", () => {
  it("grants only caller-selected native paths without importing ambient credentials or browser flags", () => {
    const parent = { OPENBOT_OBSCURA_BIN: "/unsafe/ambient", OPENBOT_RESOURCES_PATH: "/unsafe/resources", GITHUB_TOKEN: "secret", NO_PROXY: "*" };
    const isolated = childEnv(parent);
    for (const name of Object.keys(parent)) expect(isolated).not.toHaveProperty(name);
    const explicit = verificationBrowserEnvironment({ binaryPath: "/verified/agent-browser", executablePath: "/verified/chrome", native: { obscuraBinaryPath: "/verified/obscura", resourcesPath: "/verified/Resources", runtimeBinaryPath: "/usr/bin/docker" } });
    expect(explicit).toEqual({ OMB_AGENT_BROWSER_PATH: "/verified/agent-browser", AGENT_BROWSER_EXECUTABLE_PATH: "/verified/chrome", OPENBOT_AGENT_BROWSER_PATH: "/verified/agent-browser", OPENBOT_OBSCURA_BIN: "/verified/obscura", OPENBOT_RESOURCES_PATH: "/verified/Resources", OMB_EXTRA_PATH: "/usr/bin" });
  });
  it("rejects ambiguous native paths and leaves legacy callers unchanged", () => {
    const options = { binaryPath: "/verified/agent-browser", executablePath: "/verified/chrome" };
    expect(verificationBrowserEnvironment(options)).toEqual({ OMB_AGENT_BROWSER_PATH: options.binaryPath, AGENT_BROWSER_EXECUTABLE_PATH: options.executablePath });
    expect(() => verificationBrowserEnvironment({ ...options, native: { obscuraBinaryPath: "obscura", resourcesPath: "/verified", runtimeBinaryPath: "/usr/bin/docker" } })).toThrow(/absolute/);
  });
});

describe("a fixture driven from a real browser", () => {
  it("trusts this machine's browsers as `pnpm dev` does, unless the caller tests the sign-in", () => {
    expect(childEnv({}).OMB_DEV_TRUST_LOCAL_BROWSER).toBe("1");
    expect(childEnv({ OMB_DEV_TRUST_LOCAL_BROWSER: "0" })).not.toHaveProperty("OMB_DEV_TRUST_LOCAL_BROWSER");
  });
});

describe("the fixture's fake engine knobs", () => {
  it("lets the Claude fake's knobs and the Codex fake's background-call knobs cross, and nothing else", () => {
    const env = childEnv({
      FAKE_CLAUDE_TEXT_ROUTES: "/tmp/routes.json", FAKE_CODEX_TEXT_ROUTES: "/tmp/codex-routes.json", FAKE_CODEX_TEXT_LOG: "/tmp/codex.jsonl",
      FAKE_CODEX_MODE: "approval", FAKE_CODEX_DUMP: "/tmp/codex-dump.json", SOME_SECRET: "x",
    });
    expect(env).toMatchObject({ FAKE_CLAUDE_TEXT_ROUTES: "/tmp/routes.json", FAKE_CODEX_TEXT_ROUTES: "/tmp/codex-routes.json", FAKE_CODEX_TEXT_LOG: "/tmp/codex.jsonl" });
    for (const key of ["FAKE_CODEX_MODE", "FAKE_CODEX_DUMP", "SOME_SECRET"]) expect(env, key).not.toHaveProperty(key);
  });
});

describe("the fixture's Live call environment", () => {
  it("passes a loopback fake GPT-Live and its key through", () => {
    expect(childEnv({ OMB_OPENAI_LIVE_URL: " http://127.0.0.1:4100 ", OMB_OPENAI_LIVE_KEY: "sk-fake" }))
      .toMatchObject({ OMB_OPENAI_LIVE_URL: "http://127.0.0.1:4100", OMB_OPENAI_LIVE_KEY: "sk-fake" });
    const noKey = childEnv({ OMB_OPENAI_LIVE_URL: "http://127.0.0.1:4100" });
    expect(noKey.OMB_OPENAI_LIVE_URL).toBe("http://127.0.0.1:4100");
    expect(noKey).not.toHaveProperty("OMB_OPENAI_LIVE_KEY");
  });

  it("drops any other Live URL, and never lets the key cross without the fake", () => {
    for (const url of ["https://api.openai.com", "http://localhost:4100", "http://127.0.0.1:4100/v1", "http://192.0.2.1:4100", "http://127.0.0.1", ""]) {
      const env = childEnv({ OMB_OPENAI_LIVE_URL: url, OMB_OPENAI_LIVE_KEY: "sk-real" });
      expect(env, url).not.toHaveProperty("OMB_OPENAI_LIVE_URL");
      expect(env, url).not.toHaveProperty("OMB_OPENAI_LIVE_KEY");
    }
    expect(childEnv({ OMB_OPENAI_LIVE_KEY: "sk-real" })).not.toHaveProperty("OMB_OPENAI_LIVE_KEY");
  });
});

describe("the fixture's X research relay", () => {
  it("passes a loopback relay stub and its token through, the token only with the stub", () => {
    expect(childEnv({ OMB_CLOUD_X_URL: " http://127.0.0.1:4200/api/cloud/services/x ", OMB_CLOUD_X_TOKEN: "omb_x_fixture" }))
      .toMatchObject({ OMB_CLOUD_X_URL: "http://127.0.0.1:4200/api/cloud/services/x", OMB_CLOUD_X_TOKEN: "omb_x_fixture" });
    for (const url of ["https://cloud.openmausbot.com/api/cloud/services/x", "http://localhost:4200/api/cloud/services/x", "http://192.0.2.1:4200", "http://127.0.0.1:4200/../x?y", ""]) {
      const env = childEnv({ OMB_CLOUD_X_URL: url, OMB_CLOUD_X_TOKEN: "omb_x_real" });
      expect(env, url).not.toHaveProperty("OMB_CLOUD_X_URL");
      expect(env, url).not.toHaveProperty("OMB_CLOUD_X_TOKEN");
    }
    expect(childEnv({ OMB_TREG_URL: " http://127.0.0.1:4300 " })).toMatchObject({ OMB_TREG_URL: "http://127.0.0.1:4300" });
    for (const url of ["https://treg.to", "http://localhost:4300", "http://127.0.0.1:4300/x", ""]) expect(childEnv({ OMB_TREG_URL: url }), url).not.toHaveProperty("OMB_TREG_URL");
  });
});

it("releases the log and temporary home if spawning the fixture throws", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-launch-"));
  try {
    for (const key of ["TMP", "TEMP", "TMPDIR"]) vi.stubEnv(key, dir);
    await expect(launchVerificationServer({ FAKE_CLAUDE_MODE: "bad\0mode" })).rejects.toThrow(/null bytes/i);
    expect(readdirSync(dir)).toEqual(["openmausbot-verification-evidence"]);
    if (process.platform === "linux") {
      const files = readdirSync("/proc/self/fd").flatMap(fd => {
        try { return [readlinkSync("/proc/self/fd/" + fd)]; } catch { return []; }
      });
      expect(files.some(file => file.startsWith(dir))).toBe(false);
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});
