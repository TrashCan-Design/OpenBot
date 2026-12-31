import { afterEach, expect, it, vi } from "vitest";
import type { ProviderInstance } from "../contracts.ts";
import { workerTextProvider, workerSelectedModel } from "../execution/worker-provider.ts";
import { enableDirectWorker } from "./direct-worker.ts";

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["deepseekAgent", "deepseek-official/deepseek-flash", "OPENBOT_DEEPSEEK_WORKER_API", "DEEPSEEK_API_KEY", "https://api.deepseek.com/chat/completions"],
  ["kimiAgent", "kimi-code/k3", "OPENBOT_KIMI_WORKER_API", "KIMI_CODE_API_KEY", "https://api.kimi.ai/coding/v1/chat/completions"],
])("enrolls only the direct %s adapter and keeps its key on the worker", async (driverKind, model, opt, key, endpoint) => {
  const create = () => ({ enabled: true, driverKind, models: { options: [{ id: model }, { id: "custom", custom: true }] } }) as unknown as ProviderInstance;
  const main = create(), laptop = create();
  expect(workerTextProvider(main)).toBe(false);
  enableDirectWorker(main, { [opt]: "1" });
  expect(workerTextProvider(main)).toBe(true);
  expect(main.workerText).toBeUndefined();
  expect(workerSelectedModel(main, "custom")).toBe(false);
  const usage = vi.fn();
  const request = vi.fn().mockResolvedValueOnce(Response.json({
    choices: [{ message: { role: "assistant", content: "yes", reasoning_content: "private" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 3, completion_tokens: 2 },
  })).mockResolvedValueOnce(Response.json({ choices: [{ message: { role: "assistant", content: "draft" }, finish_reason: "length" }] }));
  vi.stubGlobal("fetch", request);
  enableDirectWorker(laptop, { [opt]: "1", [key]: "local" });
  expect(await laptop.workerText!("question", { model, onUsage: usage })).toBe("yes");
  expect(usage).toHaveBeenCalledWith(expect.objectContaining({ input: 3, output: 2 }));
  expect(request.mock.calls[0]).toMatchObject([endpoint, { redirect: "error", headers: { Authorization: "Bearer local" } }]);
  expect(JSON.parse(request.mock.calls[0]![1].body)).toEqual({ model: model.split("/")[1], stream: false, messages: [{ role: "user", content: "question" }] });
  await expect(laptop.workerText!("question", { model })).rejects.toThrow();
  await expect(laptop.workerText!("question", { model: "custom" })).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(2);
});
