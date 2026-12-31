// The environment a boxed process gets: an allow-list, never the server's whole environment. The drivers already strip
// the workspace credentials and every OMB_CLOUD_ setting before a spawn (server/config.ts stripWorkspaceCredentialEnv);
// this is the second gate, applied at the box boundary, so a name a driver forgot never reaches a bot's shell.

/** Names a bot's engine, its tools and the proxies OpenBot starts inside the box may read. */
export const BOX_ENV_NAMES: ReadonlySet<string> = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "HOSTNAME", "PWD",
  "LANG", "LANGUAGE", "TZ", "TERM", "COLORTERM", "TMPDIR", "NO_COLOR", "FORCE_COLOR", "CI", "DEBUG",
  "NODE_ENV", "NODE_OPTIONS", "NODE_EXTRA_CA_CERTS", "NODE_USE_ENV_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR", "CURL_CA_BUNDLE",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "no_proxy", "all_proxy",
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR", "DISPLAY", "WAYLAND_DISPLAY",
  "AGENT_BROWSER_EXECUTABLE_PATH", "BROWSER", "BASH_MAX_TIMEOUT_MS", "ELECTRON_RUN_AS_NODE", "PYTHONUNBUFFERED", "PYTHONDONTWRITEBYTECODE",
  "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL",
]);

/** OpenBot's own variables a boxed process reads; no other OMB_ name passes into a bot's box. */
export const BOX_ENV_OMB_NAMES: ReadonlySet<string> = new Set([
  "OMB_HARNESS_URL", "OMB_BOT_ID", "OMB_THREAD_ID", "OMB_TRAJECTORY", "OMB_COMMS_TOKEN", "OMB_TURN_DEPTH", "OMB_EXTERNAL_RUNTIME",
  "OMB_CHIEF_OF_STAFF", "OMB_MAUSBOT", "OMB_SKILL_AUTHORING_ENABLED", "OMB_MEMORY_ENABLED", "OMB_SHARED_COMPUTERS_ENABLED",
  "OMB_VOICE_NOTES", "OMB_X_RESEARCH", "OMB_RESEARCH", "OMB_TEAM_PEOPLE", "OMB_COMPUTER_SELECTION", "OMB_ROOM",
  "OMB_IMAGE_GENERATION", "OMB_MEETINGS", "OMB_AGENTS_TOOL_BRIDGE", "OMB_TOOL_LIMIT", "OMB_TOOL_SCHEMA_PROFILE",
  "OMB_MCP_CONFIG", "OMB_MCP_RESTART", "OMB_MCP_RESULT_BUDGET",
  "OMB_HOOK_URL", "OMB_HOOK_TOKEN_FILE", "OMB_HOOK_TIMEOUT_MS", "OMB_PERMISSION_TOOL_SCOPE",
  "OMB_CONNECTOR_UPSTREAM_URL", "OMB_CONNECTOR_UPSTREAM_HEADERS", "OMB_CONNECTOR_TOKEN", "OMB_CONNECTOR_ALLOWED_TOOLS",
  "OMB_CONNECTOR_SERVICE_SLUGS", "OMB_CONNECTOR_APP_TOOLS", "OMB_CONNECTOR_APP_TOOL_NAMES",
  "OMB_GATE_NAME", "OMB_GATE_UPSTREAM", "OMB_GATE_BUDGET", "OMB_GATE_SPILL_DIR", "OMB_GATE_SPILL_HINT", "OMB_GATE_TOOL_SCOPE",
  "OMB_GATE_DIRECTORY", "OMB_GATE_APPS", "OMB_REMOTE_MCP_SERVER", "OMB_REMOTE_MCP_DIRECTORY", "OMB_REMOTE_MCP_APPS",
  "OMB_CONTROL_URL", "OMB_CONTROL_TOKEN", "OMB_COMPUTER_JOURNAL", "OMB_CUA_ARGS", "OMB_CUA_COMMAND", "OMB_CUA_PLATFORM",
  "OMB_PHONE_TOKEN", "OMB_ADB_PATH", "OMB_RESOURCES_PATH", "OMB_CODEX_AUTH_SOCKET", "OMB_CODEX_AUTH_SECRET",
  "OMB_COPILOT_MCP_CONFIG", "OMB_BROWSER_PROFILE", "OMB_BOX_PROBE", "OMB_EXTRA_PATH", "OMB_TEST_SEALED_PATH",
]);
export const BOX_ENV_OMB_PREFIXES: readonly string[] = ["OMB_MCP_TOKEN_", "OMB_GATE_CONFIG_", "OMB_REMOTE_MCP_CONFIG_"];

/** OpenBot capabilities and executable locations deliberately supplied to child proxies. */
export const BOX_ENV_OPENBOT_NAMES: ReadonlySet<string> = new Set([
  "OPENBOT_HARNESS_URL", "OPENBOT_BOT_ID", "OPENBOT_THREAD_ID", "OPENBOT_COMMS_TOKEN",
  "OPENBOT_MCP_CONFIG", "OPENBOT_RESOURCES_PATH", "OPENBOT_AGENT_BROWSER_PATH", "OPENBOT_ACP_SHARED_RECYCLE_MS",
  "OPENBOT_CONNECTOR_UPSTREAM_URL", "OPENBOT_CONNECTOR_UPSTREAM_HEADERS", "OPENBOT_CONNECTOR_TOKEN",
  "OPENBOT_CONNECTOR_ALLOWED_TOOLS", "OPENBOT_CONNECTOR_SERVICE_SLUGS", "OPENBOT_CONNECTOR_APP_TOOLS",
  "OPENBOT_CONNECTOR_APP_TOOL_NAMES",
]);

/** Prefixes of the engines' own settings and keys (T0b replaces the keys with per-turn broker tokens). */
export const BOX_ENV_PREFIXES: readonly string[] = [
  "LC_", "NPM_CONFIG_", "npm_config_",
  "ANTHROPIC_", "CLAUDE_", "CODEX_", "OPENAI_", "OPENCODE_", "OPENROUTER_", "GEMINI_", "GOOGLE_", "GROK_", "XAI_",
  "MISTRAL_", "CEREBRAS_", "GROQ_", "GREENFERENCE_", "META_", "MINIMAX_", "KIMI_", "MOONSHOT_", "CURSOR_", "FACTORY_", "CLINE_", "HERMES_",
  "MUSE_", "PI_", "DWEB_", "UNSLOTH_", "FAKE_CLAUDE_", "MCP_", "ANTIGRAVITY_", "AGY_",
];

/** Never, whatever the allow-list says: the control plane's settings and secrets, and the server's own placement. */
export const BOX_ENV_NEVER: ReadonlySet<string> = new Set([
  "OMB_LICENSE_KEY", "OMB_INSTALLATION_CREDENTIAL", "OMB_LOOPBACK_TRUST", "OMB_CLOUD_SECRETS_FD",
  "OMB_DATA_DIR", "OMB_STATIC_DIR", "OMB_DUCKDB_DIR", "OMB_PORT", "OMB_WEBHOOK_PORT",
  "OPENBOT_LICENSE_KEY", "OPENBOT_INSTALLATION_CREDENTIAL", "OPENBOT_LOOPBACK_TRUST", "OPENBOT_CLOUD_SECRETS_FD",
  "OPENBOT_CONTROL_TOKEN", "OPENBOT_AUTH_VAULT_KEY", "OPENBOT_BROWSER_CONNECTION", "OPENBOT_BROWSER_IDLE_TTL_MS",
  "OPENBOT_DATA_DIR", "OPENBOT_STATIC_DIR", "OPENBOT_DUCKDB_DIR", "OPENBOT_PORT", "OPENBOT_WEBHOOK_PORT",
  "OPENBOT_PUBLIC_URL", "OPENBOT_TOKEN", "OPENBOT_URL", "OPENBOT_SIGNIN_EMAILS", "OPENBOT_CUA_SDK_LIBRARY",
  "OPENMAUSBOT_TOKEN", "OPENMAUSBOT_URL", "OPENMAUSBOT_CUA_SDK_LIBRARY", "OPENMAUSBOT_CHATGPT_TOKEN",
  "OPENMAUSBOT_INTERNAL_DATA_DIR_LEASE", "OPENMAUSBOT_TRIAL_CREDIT_KEY",
]);
export const BOX_ENV_NEVER_PREFIXES: readonly string[] = ["OMB_CLOUD_", "OPENBOT_CLOUD_"];

/** `allow` is what one spawn vouches for: the keys the person saved for its engine, under whatever name that engine reads
 * (NANO_GPT_API_KEY, OPENCODE_API_KEY). Security: it lifts the allow-list and `deny` for that process only, and never for
 * a name of OpenBot's own (`OMB_` / `OPENBOT_`) or one on the never-list. */
export function boxEnvironmentAllows(name: string, deny: ReadonlySet<string> = new Set(), allow: ReadonlySet<string> = new Set()): boolean {
  const upper = name.toUpperCase();
  if (BOX_ENV_NEVER.has(upper) || BOX_ENV_NEVER_PREFIXES.some((prefix) => upper.startsWith(prefix))) return false;
  if (allow.has(name) && !upper.startsWith("OMB_") && !upper.startsWith("OPENBOT_")) return true;
  if (deny.has(name) || [...deny].some((key) => key.toUpperCase() === upper)) return false;
  if (upper.startsWith("OMB_")) return BOX_ENV_OMB_NAMES.has(upper) || BOX_ENV_OMB_PREFIXES.some((prefix) => upper.startsWith(prefix));
  if (upper.startsWith("OPENBOT_")) return BOX_ENV_OPENBOT_NAMES.has(upper);
  if (upper.startsWith("OPENMAUSBOT_")) return false;
  return BOX_ENV_NAMES.has(name) || BOX_ENV_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** The box's environment: the allowed names of `env` with a value, in a fresh object. `deny` adds names (the workspace
 * credentials) that are refused even when a prefix would allow them. */
export function boxEnvironment(
  env: Record<string, string | undefined>,
  deny: ReadonlySet<string> = new Set(),
  allow: ReadonlySet<string> = new Set(),
): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || !boxEnvironmentAllows(name, deny, allow)) continue;
    kept[name] = value;
  }
  return kept;
}

/** The names of `env` that hold the value `instance` gave them: what the environment configured for one engine instance
 * (its saved keys) put in a spawn, for that spawn's `allowEnv`. */
export function instanceEnvNames(instance: Readonly<Record<string, string>>, env: Record<string, string | undefined>): string[] {
  return Object.keys(instance).filter((name) => env[name] !== undefined && env[name] === instance[name]);
}
