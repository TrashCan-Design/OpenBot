// Native protocol logs keep the shape of credentials, never their values: they get pasted into issues.

const SECRET_KEY_PARTS = ["token", "secret", "password", "passwd", "apikey", "api_key", "authorization", "auth_token"];

export function isSecretName(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower === "cookie" || lower === "set-cookie") return true;
  if (lower === "omb_gate_upstream" || lower === "omb_remote_mcp_server" || lower.startsWith("omb_remote_mcp_config_")) return true;
  if (SECRET_KEY_PARTS.some((part) => lower.includes(part))) return true;
  return /(^|[_.-])keys?$/.test(lower);
}

import { mask, redactSecretsInText } from "../shared/redact.ts";

export { addHeldSecretScrubber, HELD_SECRET_MASK, mask, redactSecretsInText, scrubHeldSecrets } from "../shared/redact.ts";

export function redactSecrets(input: unknown, depth = 0): unknown {
  if (typeof input === "string") return redactSecretsInText(input);
  if (input === null || typeof input !== "object") return input;
  if (depth > 12) return "[omitted]";

  if (Array.isArray(input)) return input.map((item) => redactSecrets(item, depth + 1));

  const name = (input as { name?: unknown }).name;
  const secretValue = typeof name === "string" && isSecretName(name);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (isSecretName(key) || (key === "value" && secretValue)) {
      if (typeof value === "string") { out[key] = mask(value); continue; }
      if (Array.isArray(value) && value.every(item => typeof item === "string")) {
        out[key] = value.map(mask);
        continue;
      }
    }
    out[key] = redactSecrets(value, depth + 1);
  }
  return out;
}
