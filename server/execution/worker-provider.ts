import { directWorker } from "../drivers/direct-worker.ts";
import { isGeminiWorker } from "../drivers/gemini-worker.ts";
import type { ProviderInstance } from "../contracts.ts";

const textDrivers = new Set([
  "codex", "claudeAgent", "openai-compat", "grok", "minimax", "mistral", "cerebras", "groq", "greenference", "meta",
]);

export function workerTextProvider(instance: Pick<ProviderInstance, "driverKind" | "isolatedChat">): boolean {
  return textDrivers.has(instance.driverKind) || isGeminiWorker(instance) || !!directWorker(instance);
}

export function workerSelectedModel(instance: Pick<ProviderInstance, "models" | "driverKind" | "isolatedChat">, model: string): boolean {
  return directWorker(instance)?.allowed(model) ?? instance.models.options.some(option => option.id === model);
}

export function workerEffortProvider(kind: string) {
  return kind === "codex" || kind === "claudeAgent";
}
