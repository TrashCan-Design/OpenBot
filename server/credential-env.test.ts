import { describe, expect, it } from "vitest";

import { CONTROL_PLANE_ENV, WORKSPACE_CREDENTIAL_ENV, stripControlPlaneEnv, stripWorkspaceCredentialEnv } from "./credential-env.ts";

describe("workspace credential environment boundaries", () => {
  it("strips every workspace secret under both exact and Windows case-insensitive spellings", () => {
    const env = {
      PATH: "/usr/bin", MY_FLAG: "1",
      ...Object.fromEntries(WORKSPACE_CREDENTIAL_ENV.flatMap((name) => [[name, "private"], [name.toLowerCase(), "private"]])),
    };
    stripWorkspaceCredentialEnv(env);
    expect(env).toEqual({ PATH: "/usr/bin", MY_FLAG: "1" });
  });

  it("strips OpenBot aliases of legacy workspace credentials", () => {
    const names = [
      "OPENBOT_OPENAI_API_KEY", "OPENBOT_OPENROUTER_API_KEY", "OPENBOT_GROQ_API_KEY", "OPENBOT_CUSTOM_DECIDER_KEY",
      "OPENBOT_BROWSER_CONNECTION", "OPENBOT_USER_DATA", "OPENBOT_CLOUD_AI_TOKEN", "OPENMAUSBOT_TOKEN",
    ];
    for (const name of names) expect(WORKSPACE_CREDENTIAL_ENV, name).toContain(name);
    const env = Object.fromEntries(names.map((name) => [name.toLowerCase(), "private"]));
    stripWorkspaceCredentialEnv(env);
    expect(env).toEqual({});
  });

  it("strips control-plane secrets before they can reach any kind of child", () => {
    const privateNames = [...CONTROL_PLANE_ENV, "OMB_CLOUD_FUTURE_KEY", "OPENBOT_CLOUD_FUTURE_KEY"];
    for (const strip of [stripControlPlaneEnv, stripWorkspaceCredentialEnv]) {
      const env = Object.fromEntries(privateNames.flatMap((name) => [[name, "private"], [name.toLowerCase(), "private"]]));
      strip(env);
      expect(env).toEqual({});
    }
  });

  it("preserves instance provider keys, proxy capabilities, and false prefix matches", () => {
    const engine = {
      OPENMAUSBOT_COMPANY_API_KEY: "company", OPENMAUSBOT_LOCAL_FIXTURE_API_KEY: "local", ANTHROPIC_API_KEY: "instance",
      OPENBOT_COMMS_TOKEN: "turn", OMB_COMMS_TOKEN: "turn", OPENBOT_CONNECTOR_TOKEN: "turn", CODEX_HOME: "/engine/codex",
      OPENBOT_CLOUDFLARED_PATH: "/tools/cloudflared", OPENBOT_CLOUD: "look-alike", MY_OPENBOT_CLOUD_KEY: "look-alike",
      OMB_CLOUDFLARED_PATH: "/tools/cloudflared", OMB_CLOUD: "look-alike", MY_OMB_CLOUD_NOTE: "look-alike",
    };
    for (const strip of [stripControlPlaneEnv, stripWorkspaceCredentialEnv]) {
      const env = { ...engine, openbot_auth_vault_key: "private", openbot_cloud_future_secret: "private" };
      strip(env);
      expect(env).toEqual(engine);
    }
  });

  it("changes only the supplied child environment", () => {
    const parent = { OPENBOT_AUTH_VAULT_KEY: "private", PATH: "/usr/bin" };
    const child = { ...parent };
    stripWorkspaceCredentialEnv(child);
    expect(child).toEqual({ PATH: "/usr/bin" });
    expect(parent.OPENBOT_AUTH_VAULT_KEY).toBe("private");
  });
});
