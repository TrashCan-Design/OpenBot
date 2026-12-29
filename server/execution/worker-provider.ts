import type { ProviderInstance } from "../contracts.ts";

const textDrivers = new Set([
  "codex", "claudeAgent", "openai-compat", "grok", "minimax", "mistral", "cerebras", "groq", "greenference", "meta",
]);

export function workerTextProvider(instance: Pick<ProviderInstance, "driverKind">): boolean {
  return textDrivers.has(instance.driverKind);
}

export function workerSelectedModel(instance: Pick<ProviderInstance, "models">, model: string): boolean {
  return instance.models.options.some(option => option.id === model);
}
