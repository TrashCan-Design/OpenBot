import { z } from "zod";
import { fixedRequest, secureUrl } from "./fixed-request.ts";

const field = z.string().regex(/^[\w-]+(?:\.[\w-]+){0,12}$/);
const names = z.array(z.string().min(1)).min(1);
const provider = z.object({
  status: secureUrl, start: secureUrl, method: z.enum(["POST", "PUT"]), body: z.record(z.string(), z.unknown()).optional(),
  header: z.literal("X-API-Key").optional(), idField: field, stateField: field,
  stopped: names, starting: names, running: names,
}).strict();

function lookup(value: unknown, path: string) {
  for (const key of path.split(".")) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) throw new Error("Missing field");
    value = (value as Record<string, unknown>)[key];
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return z.string().parse(value);
}

export async function httpPower(bytes: Buffer, instance: string, token: string, operation: string,
  action: "status" | "start", current: () => boolean, signal: AbortSignal) {
  const plan = provider.parse(JSON.parse(bytes.toString("utf8")));
  const urls = [new URL(plan.status), new URL(plan.start)];
  if (urls[0]!.origin !== urls[1]!.origin || urls.some(url => !url.pathname.split("/").map(decodeURIComponent).includes(instance))) {
    throw new Error("Unexpected power target");
  }
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  const status = await fixedRequest(plan.status, token, timeout, { header: plan.header });
  const state = lookup(status, plan.stateField);
  const matches = (["stopped", "starting", "running"] as const).filter(key => plan[key].includes(state));
  if (lookup(status, plan.idField) !== instance || matches.length !== 1 || !current()) throw new Error("Unknown instance state");
  if (action !== "start" || matches[0] !== "stopped") return matches[0]!;
  await fixedRequest(plan.start, token, timeout, { ...plan, key: operation, discard: true });
  return "starting" as const;
}
