import type { EventEmitter } from "node:events";
import type { WorkerModel } from "../shared/execution-worker.ts";

interface Home { origin: string; environmentId: string }
interface WorkerOptions {
  config: Home & {
    deviceId: string;
    models: WorkerModel[];
    imageModels?: WorkerModel[];
    previews?: string[];
    dataGrants?: Array<WorkerModel & { target: string; file: string }>;
    desktops?: string[];
    concurrency: number;
  };
  key: import("node:crypto").KeyObject;
  home(): Home | null;
  server(): (EventEmitter & { postMessage(message: object): void }) | null;
  idle(): string;
  fetch: typeof globalThis.fetch;
  journal: { read(): unknown; write(value: unknown): void };
  now?(): number;
}

export function sameModel(a: WorkerModel, b: WorkerModel): boolean;
export function createExecutionWorker(options: WorkerOptions): { tick(): Promise<void>; busy(): boolean; close(): void };
