import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { dataPreviewResult, type DataPreviewChoice } from "../../shared/data-preview.ts";
import type { DataToolInput, DesktopDecision, DesktopStep, WorkerModel } from "../../shared/execution-worker.ts";
import type { ProviderInstance, TextGenerationUsage } from "../contracts.ts";
import type { createDataPreview } from "../data/preview.ts";
import { isSecretName, redactSecrets } from "../redact.ts";
import { DATA_DESCRIBE, DATA_SELECTOR, ROW_SELECTOR, DATA_ROWS, dataArguments } from "./laptop-data.ts";
import { runWorkerTools } from "./worker-tools.ts";

export type DataGrant = WorkerModel & { target: string; file: string; botId: string; label: string };

export async function runWorkerData(run: {
  input: DataToolInput;
  paging?: boolean;
  provider: ProviderInstance;
  preview: ReturnType<typeof createDataPreview>;
  choice: Pick<DataPreviewChoice, "botId" | "target">;
  signal: AbortSignal;
  current(): boolean;
  step(request: DesktopStep): Promise<DesktopDecision>;
  onUsage(value: TextGenerationUsage): void;
}) {
  const { input, current, step, signal } = run;
  const check = () => {
    signal.throwIfAborted();
    if (!current()) throw new Error("Laptop Data permission changed");
  };
  const runtime = run.provider.workerData?.({
    async tools(_, include = () => true) {
      check();
      return [{
        name: DATA_DESCRIBE,
        description: "List up to 32 tables in this bot’s laptop Data, or give an exact table name to read its first 20 rows. No queries or saved results.",
        inputSchema: { type: "object", properties: { target: { type: "string", minLength: 1, maxLength: 300 } }, additionalProperties: false },
      }, ...(run.paging ? [{
        name: DATA_ROWS, description: "Read up to 20 rows from this table at the given zero-based row offset.",
        inputSchema: { type: "object", properties: { target: { type: "string", minLength: 1, maxLength: 300 },
          offset: { type: "integer", minimum: 0, maximum: 1000000 } }, required: ["target", "offset"], additionalProperties: false },
      }] : [])].filter(include);
    },
    async call(method, params, callSignal) {
      check();
      const { name, arguments: raw } = params as { name: string; arguments: unknown };
      const args = dataArguments(name, raw, !!run.paging);
      if (method !== "tools/call" || !args ||
          JSON.stringify(redactSecrets(raw)) !== JSON.stringify(raw)) throw new Error("Invalid laptop Data request");
      const operation = randomUUID();
      let decision = await step({ action: "request", operation, container: input.target, name, args });
      for (let first = true; decision === "wait"; first = false) {
        if (!first) await delay(1000, undefined, { signal: callSignal });
        check();
        decision = await step({ action: "claim", operation });
      }
      if (decision === "deny") return { isError: true, content: [{ type: "text", text: "Data permission denied. Do not retry." }] };
      if (decision !== "allow") throw new Error("Laptop Data authorization ended");
      check();
      const stop = AbortSignal.any([signal, callSignal, AbortSignal.timeout(20_000)]);
      stop.throwIfAborted();
      const result = dataPreviewResult.parse(await run.preview.run({ ...run.choice, table: args.target, ...("offset" in args ? { offset: Number(args.offset) } : {}) }, stop));
      stop.throwIfAborted();
      check();
      const page = result.page;
      const output = page ? { ...page, rows: page.rows.map(row => row.map((cell, index) =>
        !page.columns[index] || isSecretName(page.columns[index].name) ? "[redacted]" : cell)) } : result.tables;
      const text = JSON.stringify(redactSecrets(output));
      if (await step({ action: "complete", operation, ok: true }) !== "received") throw new Error("Data receipt unavailable");
      check();
      return { content: [{ type: "text", text }] };
    },
    async close() {},
  });
  if (!runtime) throw new Error("Laptop Data is unavailable");
  return runWorkerTools(run, runtime, { allow: run.paging ? [DATA_SELECTOR, ROW_SELECTOR] : [DATA_SELECTOR] });
}
