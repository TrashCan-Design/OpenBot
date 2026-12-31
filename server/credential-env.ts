// Credential env names and the strippers that keep them out of child processes. Lives apart from
// config.ts so the lists can grow (one name per engine) without that file growing with them.

/** Workspace credential env names; spawned engine CLIs must never inherit them. */
const LEGACY_WORKSPACE_CREDENTIAL_ENV = [
  "XAI_API_KEY",
  "MISTRAL_API_KEY",
  "CEREBRAS_API_KEY",
  "OMB_GROQ_API_KEY",
  "OMB_GREENFERENCE_API_KEY",
  "OMB_META_API_KEY",
  "OMB_DEEPSEEK_API_KEY",
  "OMB_ANTHROPIC_API_KEY",
  "OMB_ANTHROPIC_API_URL",
  "OMB_HOSTED_MODEL_TOKEN",
  "OMB_HOSTED_MODELS",
  "OPENAI_COMPAT_API_KEY",
  "OPENAI_COMPAT_URL",
  "OMB_OPENAI_API_KEY",
  "OMB_OPENROUTER_API_KEY",
  "BOX_TOKEN",
  "OPENCODE_API_KEY",
  "OMB_TTS_KEY",
  "OMB_FISH_AUDIO_API_KEY",
  "OMB_JEV_API_KEY",
  "OMB_OPENROUTER_DECIDER_KEY",
  "OMB_WORKERS_AI_TOKEN",
  "OMB_CUSTOM_DECIDER_KEY",
  "OMB_OPENAI_IMAGE_KEY",
  "OMB_CUSTOM_IMAGE_KEY",
  "OMB_OPENAI_LIVE_KEY", "OMB_TREG_KEY", "OMB_POSTIZ_API_KEY",
  "COMPOSIO_API_KEY",
  "OMB_COMPOSIO_BROKER_TOKEN",
  "OMB_CLOUD_BOAT_TOKEN",
  "OMB_CLOUD_VOICE_TOKEN",
  "OMB_CLOUD_DECIDER_TOKEN",
  "OMB_CLOUD_AI_TOKEN", "OMB_CLOUD_X_TOKEN", "OMB_CLOUD_CONNECTED_APPS_GRANT",
  // Not credentials, but they point a shell-capable agent at app-owned state.
  "OMB_BROWSER_CONNECTION", "OMB_USER_DATA", "OMB_BOAT_API",
] as const;

export const WORKSPACE_CREDENTIAL_ENV = [
  ...LEGACY_WORKSPACE_CREDENTIAL_ENV,
  ...LEGACY_WORKSPACE_CREDENTIAL_ENV.filter((name) => name.startsWith("OMB_")).map((name) => `OPENBOT_${name.slice(4)}`),
  "OPENBOT_TOKEN", "OPENBOT_URL", "OPENBOT_CUA_SDK_LIBRARY",
  "OPENMAUSBOT_TOKEN", "OPENMAUSBOT_URL", "OPENMAUSBOT_CUA_SDK_LIBRARY", "OPENMAUSBOT_INTERNAL_DATA_DIR_LEASE",
] as const;
const WORKSPACE_CREDENTIAL_NAMES: ReadonlySet<string> = new Set(WORKSPACE_CREDENTIAL_ENV);

/** Operator secrets only this process reads, plus every `OMB_CLOUD_` var (the underscore leaves out OMB_CLOUDFLARED_PATH). */
export const CONTROL_PLANE_ENV = [
  "OMB_LICENSE_KEY", "OMB_INSTALLATION_CREDENTIAL",
  "OPENBOT_LICENSE_KEY", "OPENBOT_INSTALLATION_CREDENTIAL", "OPENBOT_CONTROL_TOKEN", "OPENBOT_AUTH_VAULT_KEY",
  "OPENBOT_DATA_DIR", "OPENBOT_PUBLIC_URL",
  "OPENBOT_AGY_TOKEN_FILE", "OPENBOT_AGY_URL", "OPENBOT_PRIMARY_DEVICE_ID", "OPENBOT_PRIMARY_WORKER_KEY",
] as const;
export const CONTROL_PLANE_ENV_PREFIX = "OMB_CLOUD_";
export const CONTROL_PLANE_ENV_PREFIXES = [CONTROL_PLANE_ENV_PREFIX, "OPENBOT_CLOUD_"] as const;

/** Names compare case-insensitively because Windows environments do. */
export function stripControlPlaneEnv(env: Record<string, string | undefined>): void {
  for (const key of Object.keys(env)) {
    const name = key.toUpperCase();
    if (CONTROL_PLANE_ENV_PREFIXES.some((prefix) => name.startsWith(prefix)) || (CONTROL_PLANE_ENV as readonly string[]).includes(name)) delete env[key];
  }
}

export function stripWorkspaceCredentialEnv(env: Record<string, string | undefined>): void {
  for (const key of Object.keys(env)) if (WORKSPACE_CREDENTIAL_NAMES.has(key.toUpperCase())) delete env[key];
  stripControlPlaneEnv(env);
}

/** Env a provider CLI may read as its billing identity; a foreign key must never move a subscription CLI onto API billing. */
export const PROVIDER_CREDENTIAL_ENV = [
  "CLINE_API_KEY",
  "ANTHROPIC_API_KEY",
  "FACTORY_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "KIMI_API_KEY",
  "MOONSHOT_API_KEY",
  "MINIMAX_API_KEY",
  "OPENAI_API_KEY",
  "OPENCODE_API_KEY",
  "XAI_API_KEY",
  "MISTRAL_API_KEY",
  "CEREBRAS_API_KEY",
  "GROQ_API_KEY",
  "GREENFERENCE_API_KEY",
  "META_API_KEY",
  "DEEPSEEK_API_KEY",
  "CURSOR_API_KEY",
  "CURSOR_AUTH_TOKEN",
] as const;

/** Provider keys OpenCode reads from its environment (with ANTHROPIC_API_KEY set it lists Anthropic's models). */
export const OPENCODE_PROVIDER_ENV = [
  "CLINE_API_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "KIMI_API_KEY",
  "MOONSHOT_API_KEY",
  "MINIMAX_API_KEY",
  "GROQ_API_KEY",
  "DEEPSEEK_API_KEY",
] as const;
