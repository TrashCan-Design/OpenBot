import { afterEach, expect, it, vi } from "vitest";
import type { ProviderInstance } from "../contracts.ts";
import { workerTextProvider } from "../execution/worker-provider.ts";
import { GeminiAgentDriver } from "./acp/gemini.ts";
import { enableGeminiWorker } from "./gemini-worker.ts";

const model = "gemini-2.5-flash";
const enrollment = { OPENBOT_GEMINI_WORKER_API: "1" };
const credentials = { ...enrollment, GEMINI_API_KEY: "fixture-only" };
const provider = () => ({
  enabled: true, driverKind: "geminiAgent", models: { default: model, options: [{ id: model }, { id: "gemini-other", custom: true }] },
}) as unknown as ProviderInstance;
const reply = (parts: unknown[], finishReason = "STOP") => Response.json({
  candidates: [{ finishReason, content: { role: "model", parts } }],
  usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 8, thoughtsTokenCount: 2 },
});

afterEach(() => vi.unstubAllGlobals());

it("requires an opt-in model on Main and a separate API key on the actual laptop", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const unsupported: Record<string, string>[] = [
    {}, { GEMINI_API_KEY: "without-opt-in" }, { ...credentials, GOOGLE_GEMINI_BASE_URL: "https://invalid" },
  ];
  for (const environment of unsupported) {
    const instance = provider();
    enableGeminiWorker(instance, environment);
    expect(workerTextProvider(instance)).toBe(false);
    expect(instance.workerText).toBeUndefined();
  }
  const main = provider();
  enableGeminiWorker(main, enrollment);
  expect(workerTextProvider(main)).toBe(true);
  expect(main.workerText).toBeUndefined();
  await expect(main.isolatedChat!({ text: "question" }, { model })).rejects.toThrow();
  const laptop = provider();
  enableGeminiWorker(laptop, credentials);
  await expect(laptop.workerText!("question", { model: "gemini-other" })).rejects.toThrow();
  await expect(laptop.workerText!("question", { model: "../other" })).rejects.toThrow();
  await expect(laptop.isolatedChat!({ text: "question", images: [{ mimeType: "image/png", data: "AAAA" }] }, { model })).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

it("uses the selected Gemini model without starting an ACP session or accepting tools or partial results", async () => {
  const instance = await GeminiAgentDriver.create({
    instanceId: "gemini-test", displayName: "Gemini test", environment: credentials,
    enabled: true, config: GeminiAgentDriver.defaultConfig(),
  });
  try {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(reply([{ text: "private", thought: true }, { text: "OK" }]))
      .mockResolvedValueOnce(reply([{ functionCall: { name: "tool" } }]))
      .mockResolvedValueOnce(reply([{ text: "partial" }], "MAX_TOKENS"));
    vi.stubGlobal("fetch", request);
    const onUsage = vi.fn();
    expect(workerTextProvider(instance)).toBe(true);
    await expect(instance.isolatedChat!({
      system: "Brief", transcript: [{ role: "assistant", text: "Earlier" }], text: "Question",
      images: [{ mimeType: "image/jpeg", data: "/9j/AA==" }],
    }, { model, onUsage })).resolves.toBe("OK");
    const [url, init] = request.mock.calls[0]!;
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent");
    expect(init).toMatchObject({ redirect: "error", headers: { "x-goog-api-key": credentials.GEMINI_API_KEY } });
    expect(JSON.parse(String(init?.body))).toEqual({
      systemInstruction: { parts: [{ text: "Brief" }] },
      contents: [{ role: "model", parts: [{ text: "Earlier" }] },
        { role: "user", parts: [{ inlineData: { mimeType: "image/jpeg", data: "/9j/AA==" } }, { text: "Question" }] }],
    });
    expect(onUsage).toHaveBeenCalledWith(expect.objectContaining({ model, input: 4, output: 10 }));
    await expect(instance.workerText!("question", { model })).rejects.toThrow();
    await expect(instance.workerText!("question", { model })).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(3);
  } finally { await instance.dispose(); }
});
