import { expect, it } from "vitest";
import type { WorkerResult } from "../../shared/execution-worker.ts";
import type { RequestAuth } from "../request-auth.ts";
import { ExecutionAdmission } from "./admission.ts";
import { ExecutionStore } from "./job-store.ts";
import { workerData } from "./worker-data.ts";

it("releases a read-only Data preview after a lost laptop result", async () => {
  const admission = new ExecutionAdmission(new ExecutionStore(":memory:"), () => "online");
  admission.laptopStatus("ready");
  const choice = { botId: "bot", target: "a".repeat(64), label: "Data" };
  const auth = { kind: "session", via: "bearer", session: { token: null } } as unknown as RequestAuth;
  const bridge = workerData(admission, () => true, () => [choice]);
  const result = bridge.run(auth, { botId: choice.botId, target: choice.target }, new AbortController().signal);
  const offer = admission.offerLaptop([], [], [], [choice]);
  expect(offer).toMatchObject({ kind: "preview", botId: choice.botId, target: choice.target });
  admission.claimLaptop(offer!.id, [], { result: Promise.resolve({ status: "uncertain" }), cancel() {} }, [], [], [choice]);
  await expect(result).rejects.toThrow("unavailable");
  expect(admission.status().uncertain).toEqual([]);
  expect(admission.history().entries[0]).toMatchObject({ kind: "helper", state: "failed", executor: "laptop" });
  admission.close();
});

it("discards a Data preview when its grant disappears before the result returns", async () => {
  const admission = new ExecutionAdmission(new ExecutionStore(":memory:"), () => "online");
  admission.laptopStatus("ready");
  const choice = { botId: "bot", target: "b".repeat(64), label: "Data" };
  let catalog = [choice];
  const auth = { kind: "session", via: "bearer", session: { token: null } } as unknown as RequestAuth;
  const bridge = workerData(admission, () => true, () => catalog);
  const result = bridge.run(auth, { botId: choice.botId, target: choice.target }, new AbortController().signal);
  const offer = admission.offerLaptop([], [], [], catalog)!;
  let finish!: (value: WorkerResult) => void;
  const workerResult = new Promise<WorkerResult>(resolve => { finish = resolve; });
  admission.claimLaptop(offer.id, [], { result: workerResult, cancel() {} }, [], [], catalog);
  await Promise.resolve();
  catalog = [];
  finish({ status: "completed", text: JSON.stringify({ tables: [] }) });
  await expect(result).rejects.toThrow("unavailable");
  expect(admission.status().uncertain).toEqual([]);
  expect(admission.history().entries[0]).toMatchObject({ state: "cancelled" });
  admission.close();
});
