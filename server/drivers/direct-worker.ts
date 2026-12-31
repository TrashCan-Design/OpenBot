import { z } from "zod";
import type { ProviderInstance } from "../contracts.ts";
import { fixedRequest } from "../fixed-request.ts";

type Chat = NonNullable<ProviderInstance["isolatedChat"]>;
const registry = new WeakMap<Chat, { driver: string; allowed(model: string): boolean }>();
const count = z.number().int().nonnegative().safe();
const response = z.object({
  choices: z.array(z.object({
    finish_reason: z.literal("stop"),
    message: z.object({
      role: z.literal("assistant"), content: z.string().max(128000), tool_calls: z.array(z.never()).max(0).nullish(),
      function_call: z.null().optional(), refusal: z.null().optional(),
    }),
  })).length(1),
  usage: z.object({ prompt_tokens: count, completion_tokens: count, prompt_cache_hit_tokens: count.optional() }).optional(),
});

export function directWorker(instance: Pick<ProviderInstance, "driverKind" | "isolatedChat">) {
  const worker = instance.isolatedChat && registry.get(instance.isolatedChat);
  return worker?.driver === instance.driverKind ? worker : undefined;
}

export function enableDirectWorker(instance: ProviderInstance, env: Record<string, string>) {
  const deepseek = instance.driverKind === "deepseekAgent";
  if (deepseek ? env.OPENBOT_DEEPSEEK_WORKER_API !== "1" :
    instance.driverKind !== "kimiAgent" || env.OPENBOT_KIMI_WORKER_API !== "1") return;
  const endpoint = deepseek ? "https://api.deepseek.com/chat/completions" : "https://api.kimi.ai/coding/v1/chat/completions";
  const key = (deepseek ? env.DEEPSEEK_API_KEY : env.KIMI_CODE_API_KEY)?.trim();
  const family = deepseek ? /^deepseek-official\/deepseek-[a-z0-9.-]+$/ : /^kimi-code\/[a-z0-9.-]+$/;
  const allowed = (model: string) => family.test(model) && instance.models.options.some(option => option.id === model && !option.custom);
  const chat: Chat = async ({ system, transcript, text, images, effort }, { model, signal, onUsage, timeoutMs }) => {
    if (!key || !instance.enabled || !allowed(model) || effort || images?.length) throw new Error("Unsupported laptop request");
    const deadline = AbortSignal.timeout(timeoutMs ?? 120_000);
    const body = { model: model.split("/")[1], stream: false, messages: [
      ...(system ? [{ role: "system", content: system }] : []),
      ...(transcript ?? []).map(turn => ({ role: turn.role, content: turn.text })),
      { role: "user", content: text },
    ] };
    const result = response.parse(await fixedRequest(endpoint, key, signal ? AbortSignal.any([deadline, signal]) : deadline,
      { method: "POST", body, limit: 4_000_000 }));
    const usage = result.usage;
    if (usage) onUsage?.({ model, input: usage.prompt_tokens, cachedInput: usage.prompt_cache_hit_tokens, output: usage.completion_tokens });
    const answer = result.choices[0]!.message.content;
    if (!answer.trim()) throw new Error("No laptop completion");
    return answer;
  };
  registry.set(chat, { driver: instance.driverKind, allowed });
  instance.isolatedChat = chat;
  if (key) instance.workerText = (text, options) => chat({ text }, options);
}
