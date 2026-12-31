import { describe, expect, it } from "vitest";

import { BOX_ENV_NAMES, BOX_ENV_NEVER, BOX_ENV_OPENBOT_NAMES, boxEnvironment, boxEnvironmentAllows, instanceEnvNames } from "./env.ts";

describe("the box's environment allow-list", () => {
  it("keeps what an engine needs and drops the server's own settings and the control plane", () => {
    const kept = boxEnvironment({
      PATH: "/usr/bin", HOME: "/data", LANG: "C.UTF-8", TZ: "Europe/Berlin", LC_ALL: "C", TERM: "xterm",
      ANTHROPIC_API_KEY: "sk-ant-1", ANTHROPIC_BASE_URL: "http://127.0.0.1:18080/b/t/anthropic", CLAUDE_CONFIG_DIR: "/data/.claude",
      OPENAI_API_KEY: "sk-1", CODEX_HOME: "/data/.codex", OMB_HOOK_URL: "http://127.0.0.1:8799/api/internal/hook", OMB_COMMS_TOKEN: "cap",
      HTTPS_PROXY: "http://127.0.0.1:3128", NO_PROXY: "127.0.0.1", NPM_CONFIG_LOGLEVEL: "error", ELECTRON_RUN_AS_NODE: "1",
      OMB_CLOUD_BOOTSTRAP_SECRET: "s", OMB_CLOUD_MACHINE_ID: "m", OMB_CLOUD_ADMIN_URL: "https://a", OMB_LICENSE_KEY: "k",
      OMB_DATA_DIR: "/data/.openmausbot", OMB_PORT: "8799", OMB_LOOPBACK_TRUST: "owner", AWS_SECRET_ACCESS_KEY: "aws", SSH_AUTH_SOCK: "/x",
      SOME_RANDOM_NAME: "x", EMPTY: undefined,
    });
    expect(Object.keys(kept).sort()).toEqual([
      "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "ELECTRON_RUN_AS_NODE", "HOME", "HTTPS_PROXY", "LANG", "LC_ALL",
      "NO_PROXY", "NPM_CONFIG_LOGLEVEL", "OMB_COMMS_TOKEN", "OMB_HOOK_URL", "OPENAI_API_KEY", "PATH", "TERM", "TZ",
    ]);
  });

  it("a denied name loses even against an allowing list or prefix, and the never-list beats everything", () => {
    expect(boxEnvironmentAllows("OMB_COMMS_TOKEN")).toBe(true);
    expect(boxEnvironmentAllows("OMB_COMMS_TOKEN", new Set(["OMB_COMMS_TOKEN"]))).toBe(false);
    expect(boxEnvironmentAllows("ANTHROPIC_API_KEY", new Set(["ANTHROPIC_API_KEY"]))).toBe(false);
    expect(boxEnvironmentAllows("OMB_COMPOSIO_BROKER_TOKEN")).toBe(false);
    for (const name of BOX_ENV_NEVER) expect(boxEnvironmentAllows(name), name).toBe(false);
    expect(boxEnvironmentAllows("OMB_CLOUD_ANYTHING")).toBe(false);
    expect(boxEnvironmentAllows("OMB_CLOUDFLARED_PATH")).toBe(false);
    expect(BOX_ENV_NAMES.has("PATH")).toBe(true);
  });

  it("passes only the OMB_ names a boxed process reads; an operator's own settings stay on the server", () => {
    const kept = boxEnvironment({
      OMB_SIGNIN_SMTP_URL: "smtp://user:pass@mail.example.com", OMB_SIGNIN_EMAILS: "a@example.com", OMB_PHONE_SECRET_PUBLIC_KEY: "k",
      OMB_TEST_INTERNAL_CAPABILITY_KEY: "k", OMB_PUBLIC_URL: "https://x", OMB_SOMETHING_NEW: "x", OMB_EXTRA_PATH: "/opt/tools/bin",
      OMB_MCP_TOKEN_BROWSER: "t", OMB_GATE_CONFIG_ab12: "{}", OMB_REMOTE_MCP_CONFIG_cd34: "{}", OMB_HARNESS_URL: "http://127.0.0.1:8799",
    });
    expect(Object.keys(kept).sort()).toEqual(["OMB_EXTRA_PATH", "OMB_GATE_CONFIG_ab12", "OMB_HARNESS_URL", "OMB_MCP_TOKEN_BROWSER", "OMB_REMOTE_MCP_CONFIG_cd34"]);
  });

  it("keeps what Antigravity's runtime is started with: its harness, its file storage switch and the browser hook", () => {
    for (const name of ["ANTIGRAVITY_HARNESS_PATH", "AGY_ACP_FORCE_FILE_STORAGE", "BROWSER", "GEMINI_HOME"]) expect(boxEnvironmentAllows(name), name).toBe(true);
  });

  it("keeps explicit OpenBot proxy capabilities without passing new host settings", () => {
    const capabilities = Object.fromEntries([...BOX_ENV_OPENBOT_NAMES].map((name) => [name, "capability"]));
    const kept = boxEnvironment({
      ...capabilities,
      OPENBOT_FUTURE_SECRET: "private", OPENBOT_CLOUD_FUTURE_SECRET: "private",
      OPENMAUSBOT_FUTURE_SECRET: "private", OPENBOT_AUTH_VAULT_KEY: "private", OPENMAUSBOT_TOKEN: "private",
    });
    expect(kept).toEqual(capabilities);
    expect(boxEnvironmentAllows("OPENBOT_CONNECTOR_TOKEN", new Set(["OPENBOT_CONNECTOR_TOKEN"]))).toBe(false);
  });

  it("cannot vouch for private OpenBot names or spelling variants of never-listed secrets", () => {
    for (const name of [...BOX_ENV_NEVER, "OMB_CLOUD_FUTURE_SECRET", "OPENBOT_CLOUD_FUTURE_SECRET"]) {
      for (const spelling of [name, name.toLowerCase()]) {
        expect(boxEnvironmentAllows(spelling, new Set(), new Set([spelling])), spelling).toBe(false);
      }
    }
    for (const name of ["OPENBOT_FUTURE_SECRET", "openbot_future_secret", "OMB_FUTURE_SECRET", "omb_future_secret"]) {
      expect(boxEnvironmentAllows(name, new Set(), new Set([name])), name).toBe(false);
    }
    expect(boxEnvironmentAllows("openbot_connector_token", new Set(["OPENBOT_CONNECTOR_TOKEN"]))).toBe(false);
    expect(boxEnvironmentAllows("OPENAI_API_KEY", new Set(["openai_api_key"]))).toBe(false);
  });

  it("keeps a managed company key only when its engine instance vouches for the exact value", () => {
    const instance = { OPENMAUSBOT_COMPANY_API_KEY: "company", OPENMAUSBOT_LOCAL_FIXTURE_API_KEY: "local" };
    const env = { ...instance, OPENMAUSBOT_TOKEN: "owner", OPENMAUSBOT_CUA_SDK_LIBRARY: "/private/host.dll" };
    const deny = new Set(Object.keys(env));
    expect(boxEnvironment(env, deny)).toEqual({});
    expect(boxEnvironment(env, deny, new Set(instanceEnvNames(instance, env)))).toEqual(instance);
    expect(boxEnvironment({ OPENMAUSBOT_COMPANY_API_KEY: "foreign" }, deny, new Set(instanceEnvNames(instance, { OPENMAUSBOT_COMPANY_API_KEY: "foreign" })))).toEqual({});
  });

  it("does not mistake look-alike application names for permitted capabilities", () => {
    const env = { OPENBOT_CONNECTOR_TOKEN_BACKUP: "private", OPENBOT_CLOUDFLARED_PATH: "/tools/cloudflared", OPENBOT_CLOUD: "private", MY_OPENBOT_COMMS_TOKEN: "private" };
    expect(boxEnvironment(env)).toEqual({});
  });

  it("keeps the keys one spawn vouches for, under any name, past the allow-list and the deny, never past the never-list or OMB_", () => {
    const deny = new Set(["OPENCODE_API_KEY", "OMB_COMPOSIO_BROKER_TOKEN"]);
    const allow = new Set(["NANO_GPT_API_KEY", "OPENCODE_API_KEY", "OMB_LICENSE_KEY", "OMB_CLOUD_AI_TOKEN", "OMB_COMPOSIO_BROKER_TOKEN"]);
    const env = { NANO_GPT_API_KEY: "n", OPENCODE_API_KEY: "o", OMB_LICENSE_KEY: "l", OMB_CLOUD_AI_TOKEN: "c", OMB_COMPOSIO_BROKER_TOKEN: "b", DEEPSEEK_API_KEY: "d" };
    expect(boxEnvironment(env, deny, allow)).toEqual({ NANO_GPT_API_KEY: "n", OPENCODE_API_KEY: "o" });
    expect(boxEnvironment(env, deny)).toEqual({});
  });

  it("vouches only for the names the engine instance's own environment set, with its own value", () => {
    expect(instanceEnvNames({ NANO_GPT_API_KEY: "n", OPENCODE_API_KEY: "o", GONE: "g" }, { NANO_GPT_API_KEY: "n", OPENCODE_API_KEY: "server's", PATH: "/usr/bin" }))
      .toEqual(["NANO_GPT_API_KEY"]);
  });

  it("returns a fresh object, never the caller's", () => {
    const source = { PATH: "/usr/bin" };
    const kept = boxEnvironment(source);
    kept.PATH = "/changed";
    expect(source.PATH).toBe("/usr/bin");
  });
});
