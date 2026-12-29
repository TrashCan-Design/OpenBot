import { workerInput } from "../../shared/execution-worker.ts";
import { UnverifiedStopError, type ProviderInstance, type TextGenerationOptions } from "../contracts.ts";
import type { ExecutionAdmission } from "./admission.ts";
import { workerSelectedModel, workerTextProvider } from "./worker-provider.ts";

type Writer = NonNullable<ProviderInstance["isolatedText"]>;

export function routeTextCalls(instance: ProviderInstance, admission: ExecutionAdmission) {
  const isolated = Object.getOwnPropertyDescriptor(instance, "isolatedText");
  const worker = instance.workerText;
  const writer = (): Writer | undefined => isolated?.get ? isolated.get.call(instance) : isolated?.value ?? worker;
  const lifetime = new AbortController();
  const route = async (local: () => Promise<string>, prompt: string, options: TextGenerationOptions, model?: string) => {
    const placement = admission.status().primary;
    if (placement === "unconfigured" || placement === "offline" || !model ||
        !workerTextProvider(instance) || !workerSelectedModel(instance, model)) {
      return admission.helper(local, options.signal);
    }
    const input = workerInput.safeParse({ kind: "question", text: prompt, model, instanceId: instance.instanceId, driverKind: instance.driverKind });
    if (!input.success) throw new Error("Question is not compatible with the primary laptop");
    const signals = [lifetime.signal];
    if (options.signal) signals.push(options.signal);
    if (options.timeoutMs !== undefined) signals.push(AbortSignal.timeout(options.timeoutMs));
    const signal = AbortSignal.any(signals);
    const permit = await admission.acquire({ kind: "helper", laptop: input.data, signal });
    if (!permit.laptop) {
      try {
        if (!permit.current()) throw new Error("Question cancelled before launch");
        const text = await local();
        permit.finish("completed");
        return text;
      } catch (error) { permit.finish(error instanceof UnverifiedStopError ? "uncertain" : "failed"); throw error; }
    }
    const { laptop } = permit;
    signal.addEventListener("abort", laptop.cancel, { once: true });
    if (signal.aborted) laptop.cancel();
    const result = await laptop.result;
    signal.removeEventListener("abort", laptop.cancel);
    permit.finish(result.status);
    if (result.usage) options.onUsage?.({ model, ...result.usage });
    if (signal.aborted || result.status !== "completed" || !result.text) throw new Error("Question did not complete on the primary laptop");
    return result.text;
  };
  if (isolated || worker) Object.defineProperty(instance, "isolatedText", {
    configurable: true, enumerable: isolated?.enumerable ?? true,
    get(): ProviderInstance["isolatedText"] {
      const write = writer();
      if (!write) return;
      return (prompt, options) => route(() => write.call(instance, prompt, options), prompt, options, options.model);
    },
  });
  for (const key of ["generateText", "generateMemoryText"] as const) {
    const generate = instance[key]?.bind(instance);
    if (!generate) continue;
    instance[key] = (prompt, options = {}) => {
      const local = () => generate(prompt, options);
      const model = options.model ?? options.fallback?.model;
      // An implicit helper model is driver-selected and cannot authorize a different paid model.
      if (!model || !writer() || (!options.signal && !options.timeoutMs)) return admission.helper(local, options.signal);
      return route(local, prompt, options, model);
    };
  }
  return () => lifetime.abort();
}
