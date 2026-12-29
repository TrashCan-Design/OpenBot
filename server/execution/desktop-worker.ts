import { z } from "zod";
import { workerAssignment, workerModel, workerResult, type WorkerModel, type WorkerResult } from "../../shared/execution-worker.ts";
import { UnverifiedStopError, type ProviderInstance, type TextGenerationUsage } from "../contracts.ts";
import { redactSecretsInText } from "../redact.ts";

const channel = "openbot:primary-worker";
const uuid = z.string().uuid();
const messages = z.discriminatedUnion("action", [
  z.object({ type: z.literal(channel), action: z.literal("catalog"), id: uuid }).strict(),
  z.object({ type: z.literal(channel), action: z.literal("check"), id: uuid, models: z.array(workerModel).max(32) }).strict(),
  z.object({ type: z.literal(channel), action: z.literal("run"), id: uuid, assignment: workerAssignment }).strict(),
  z.object({ type: z.literal(channel), action: z.literal("stop"), id: uuid }).strict(),
]);
interface DesktopDeps {
  post(message: object): void;
  choices?(): Array<{ instanceId: string; model?: string }>;
  allowed(): boolean;
  provider(id: string): ProviderInstance | null;
}

export function createDesktopWorker(deps: DesktopDeps) {
  const running = new Map<string, AbortController>();
  const seen = new Map<string, number>();
  const receive = async (raw: unknown) => {
    const parsed = messages.safeParse(raw);
    if (!parsed.success) return;
    const msg = parsed.data;
    const { id } = msg;
    const reply = (result: object) => deps.post({ type: channel, id, result });
    if (msg.action === "stop") return running.get(id)?.abort();
    if (msg.action === "catalog") {
      const models: WorkerModel[] = [];
      for (const { instanceId, model } of deps.choices?.() ?? []) {
        if (models.some(m => m.instanceId === instanceId && m.model === model)) continue;
        const provider = deps.provider(instanceId);
        if (!provider?.enabled || !(provider.isolatedText || provider.workerText) ||
            !provider.models.options.some(m => m.id === model && (!provider.workerText || !m.custom))) continue;
        const parsed = workerModel.safeParse({ instanceId, driverKind: provider.driverKind, model });
        if (parsed.success) models.push(parsed.data);
        if (models.length === 32) break;
      }
      return reply({ models });
    }
    if (msg.action === "check") {
      const models = deps.allowed() ? msg.models.filter(m => {
        const provider = deps.provider(m.instanceId);
        return provider?.enabled && provider.driverKind === m.driverKind && (provider.isolatedText || provider.workerText) &&
          provider.models.options.some(entry => entry.id === m.model && (!provider.workerText || !entry.custom));
      }) : [];
      return reply({ models });
    }
    const { input, startBy, deadline, attempt } = msg.assignment;
    const now = Date.now();
    for (const [key, expiry] of seen) if (now > expiry) seen.delete(key);
    if (id !== attempt || seen.has(attempt) || running.has(id)) return;
    if (running.size >= 8 || !deps.allowed() || startBy < now || startBy > now + 30_000 ||
        deadline <= now || deadline > now + 241 * 60_000) return reply({ status: "failed" });
    const provider = deps.provider(input.instanceId);
    if (!provider?.enabled || provider.driverKind !== input.driverKind ||
        !provider.models.options.some(entry => entry.id === input.model && (!provider.workerText || !entry.custom)) ||
        (input.kind === "chat" && input.effort && (provider.driverKind !== "codex" ||
          !provider.adapter.capabilities.effortLevels?.includes(input.effort)))) return reply({ status: "failed" });
    seen.set(attempt, startBy);
    const controller = new AbortController();
    running.set(id, controller);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(deadline - now)]);
    let usage: WorkerResult["usage"];
    const onUsage = ({ input, output, cachedInput, costUsd }: TextGenerationUsage) => { usage = { input, output, cachedInput, costUsd }; };
    const options = { signal, onUsage, model: input.model, timeoutMs: deadline - now };
    let result: WorkerResult;
    try {
      const text = input.kind === "question"
        ? await (provider.isolatedText ?? provider.workerText)?.call(provider, input.text, options)
        : await provider.isolatedChat?.(input, options);
      const safe = text && redactSecretsInText(text);
      result = !deps.allowed() || signal.aborted ? { status: "cancelled", usage }
        : safe?.trim() ? { status: "completed", text: safe, usage } : { status: "failed", usage };
    } catch (error) {
      result = { status: error instanceof UnverifiedStopError ? "uncertain" : signal.aborted ? "cancelled" : "failed", usage };
    } finally {
      running.delete(id);
    }
    reply(workerResult.safeParse(result).success ? result : { status: "failed" });
  };
  return {
    receive(message: unknown) {
      if ((message as { type?: string } | null)?.type !== channel) return false;
      void receive(message).catch(() => {});
      return true;
    },
    stop() { for (const controller of running.values()) controller.abort(); },
  };
}
