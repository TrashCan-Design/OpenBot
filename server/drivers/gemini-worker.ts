import { z } from "zod";
import type { ProviderInstance } from "../contracts.ts";
import { chatImage } from "./chat-images.ts";

type Chat = NonNullable<ProviderInstance["isolatedChat"]>;
const registered = new WeakSet<Chat>();
const count = z.number().int().safe().nonnegative();
const response = z.object({
  candidates: z.array(z.object({
    finishReason: z.literal("STOP"),
    content: z.object({ role: z.literal("model"), parts: z.array(z.object({
      text: z.string(), thought: z.boolean().optional(), thoughtSignature: z.string().optional(),
    }).strict()).min(1) }),
  })).length(1),
  usageMetadata: z.object({
    promptTokenCount: count, candidatesTokenCount: count, thoughtsTokenCount: count.optional(), cachedContentTokenCount: count.optional(),
  }).optional(),
});

export function isGeminiWorker(instance: Pick<ProviderInstance, "driverKind" | "isolatedChat">) {
  return instance.driverKind === "geminiAgent" && !!instance.isolatedChat && registered.has(instance.isolatedChat);
}

export function enableGeminiWorker(instance: ProviderInstance, env: Record<string, string>) {
  if (instance.driverKind !== "geminiAgent" || env.OPENBOT_GEMINI_WORKER_API !== "1" ||
      env.GOOGLE_GEMINI_BASE_URL || env.GOOGLE_GENAI_USE_VERTEXAI || env.GOOGLE_API_KEY) return;
  const key = env.GEMINI_API_KEY?.trim();
  const allowed = (model: string) => /^gemini-[a-z0-9.-]+$/.test(model) &&
    instance.models.options.some(option => option.id === model && !option.custom);
  const chat: Chat = async ({ system, transcript, text, images, effort }, { model, signal, onUsage, timeoutMs }) => {
    if (!key || !instance.enabled || !allowed(model) || effort) throw new Error("Gemini worker unavailable");
    const parts = (images ?? []).map(image => {
      chatImage(image);
      if (image.mimeType === "image/gif") throw new Error("Unsupported Gemini image");
      return { inlineData: { mimeType: image.mimeType, data: image.data } };
    });
    const timeout = AbortSignal.timeout(timeoutMs ?? 120_000);
    const result = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
      method: "POST", redirect: "error", credentials: "omit", cache: "no-store",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        contents: [
          ...(transcript ?? []).map(line => ({ role: line.role === "assistant" ? "model" : "user", parts: [{ text: line.text }] })),
          { role: "user", parts: [...parts, { text }] },
        ],
      }),
    });
    if (result.status !== 200 || result.redirected || !result.body) {
      await result.body?.cancel();
      throw new Error("Gemini did not return a completion");
    }
    const reader = result.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if ((size += value.length) > 4_000_000) throw new Error("Gemini response too large");
        chunks.push(value);
      }
    } finally { await reader.cancel(); }
    const { candidates, usageMetadata: usage } = response.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (usage) onUsage?.({ model, input: usage.promptTokenCount, cachedInput: usage.cachedContentTokenCount,
      output: usage.candidatesTokenCount + (usage.thoughtsTokenCount ?? 0) });
    const answer = candidates[0]!.content.parts.filter(part => !part.thought).map(part => part.text).join("");
    if (!answer.trim()) throw new Error("Gemini returned no answer");
    return answer;
  };
  registered.add(chat);
  instance.isolatedChat = chat;
  instance.workerImages = allowed;
  if (key) instance.workerText = (text, options) => chat({ text }, options);
}
