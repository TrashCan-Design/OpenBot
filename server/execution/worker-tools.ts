import { randomUUID } from "node:crypto";
import type { DataToolInput, DesktopInput } from "../../shared/execution-worker.ts";
import type { ToolScope } from "../../shared/tool-scope.ts";
import type { ProviderInstance, TextGenerationUsage } from "../contracts.ts";

interface Run {
  input: DesktopInput | DataToolInput;
  signal: AbortSignal;
  current(): boolean;
  onUsage(value: TextGenerationUsage): void;
}

export async function runWorkerTools(run: Run, runtime: ProviderInstance, toolScope: ToolScope) {
  const { input, signal, current } = run;
  const threadId = randomUUID();
  let text = "";
  let resolve!: (value: boolean) => void;
  const done = new Promise<boolean>(finish => { resolve = finish; });
  const off = runtime.adapter.onEvent(event => {
    if (event.threadId !== threadId) return;
    if (event.type === "item.completed" && event.itemType === "assistant_text") text = event.text ?? "";
    if (event.type === "thread.token-usage.updated") run.onUsage({ model: input.model, input: event.input, output: event.output, cachedInput: event.cachedInput });
    if (event.type === "turn.completed") resolve(event.ok);
  });
  const stop = () => { void runtime.adapter.interruptTurn(threadId).catch(() => resolve(false)); };
  signal.addEventListener("abort", stop, { once: true });
  try {
    signal.throwIfAborted();
    await runtime.adapter.sendTurn({
      threadId, text: input.text, model: input.model, system: input.system, transcript: input.transcript,
      toolScope,
      executionAllowed: () => current() && !signal.aborted,
    });
    if (signal.aborted) stop();
    if (!await done) text = "";
  } finally {
    signal.removeEventListener("abort", stop);
    off();
    await runtime.dispose();
  }
  return text;
}
