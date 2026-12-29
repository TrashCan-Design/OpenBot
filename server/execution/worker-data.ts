import { dataPreviewResult, type DataPreviewChoice } from "../../shared/data-preview.ts";
import type { DataPreviewBridge } from "../data/preview.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { ExecutionAdmission } from "./admission.ts";

export function workerData(admission: ExecutionAdmission, live: (auth: RequestAuth) => boolean,
  available: () => DataPreviewChoice[]): DataPreviewBridge {
  const allowed = (auth: RequestAuth) => auth.kind === "session" && auth.via !== "ticket" && !auth.session.token && live(auth);
  const granted = (input: Pick<DataPreviewChoice, "botId" | "target">) =>
    available().some(choice => choice.botId === input.botId && choice.target === input.target);
  const choices: DataPreviewBridge["choices"] = (auth, botId) => {
    if (!allowed(auth) || admission.status().laptop?.state !== "ready") return [];
    return available().filter(choice => choice.botId === botId).map(({ target, label }) => ({ target, label }));
  };
  return {
    choices,
    async run(auth, input, signal) {
      const unavailable = () => new Error("The selected laptop preview is unavailable");
      if (!choices(auth, input.botId).some(entry => entry.target === input.target)) throw unavailable();
      const stop = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
      const permit = await admission.acquire({
        kind: "helper", signal: stop, laptop: { kind: "preview", preview: input },
        valid: () => allowed(auth) && granted(input),
      });
      if (!permit.laptop) {
        permit.finish("cancelled");
        throw unavailable();
      }
      const { laptop } = permit;
      stop.addEventListener("abort", laptop.cancel, { once: true });
      if (stop.aborted || !allowed(auth) || !granted(input)) laptop.cancel();
      try {
        const result = await laptop.result;
        if (result.status !== "completed" || !result.text) {
          permit.finish(result.status === "cancelled" ? "cancelled" : "failed");
          throw unavailable();
        }
        if (stop.aborted || !allowed(auth) || !granted(input)) {
          permit.finish("cancelled");
          throw unavailable();
        }
        let parsed;
        try { parsed = dataPreviewResult.parse(JSON.parse(result.text)); }
        catch {
          permit.finish("failed");
          throw unavailable();
        }
        permit.finish("completed");
        return parsed;
      } finally {
        stop.removeEventListener("abort", laptop.cancel);
      }
    },
  };
}
