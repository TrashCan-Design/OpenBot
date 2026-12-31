import { z } from "zod";
import { fixedRequest, secureUrl } from "../fixed-request.ts";
import { check } from "./wire.ts";

const field = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
const path = z.string().regex(/^[\w-]+(?:\.[\w-]+){0,12}$/);
export const application = z.object({
  type: z.literal("application-api"), submit: secureUrl, status: secureUrl, header: z.literal("X-API-Key").optional(),
  fields: z.object({ account: field, position: field, reference: field }).strict(),
  payload: z.record(z.string(), z.unknown()),
  receipt: z.object({ account: path, position: path, reference: path, id: path, state: path, submitted: z.string().min(1) }).strict(),
}).strict().refine(plan => {
  const keys = Object.values(plan.fields);
  return new URL(plan.submit).origin === new URL(plan.status).origin && !new URL(plan.status).search && plan.status.endsWith("/") &&
    new Set(keys).size === keys.length && !keys.some(key => Object.hasOwn(plan.payload, key));
});

function lookup(value: unknown, path: string) {
  for (const key of path.split(".")) {
    check(value && typeof value === "object" && Object.hasOwn(value, key));
    value = (value as Record<string, unknown>)[key];
  }
  return typeof value === "number" && Number.isSafeInteger(value) ? String(value) : z.string().parse(value);
}

export async function submitApplication(plan: z.infer<typeof application>, account: string, position: string, reference: string,
  token: string, run: boolean, signal: AbortSignal, prepare: () => void) {
  const { fields, receipt, header } = plan;
  if (run) {
    prepare();
    await fixedRequest(plan.submit, token, signal, {
      method: "POST", key: reference, header, discard: true,
      body: { ...plan.payload, [fields.account]: account, [fields.position]: position, [fields.reference]: reference },
    });
    return;
  }
  const result = await fixedRequest(plan.status + reference, token, signal, { header });
  check(lookup(result, receipt.reference) === reference && lookup(result, receipt.position) === position &&
    lookup(result, receipt.account) === account && lookup(result, receipt.state) === receipt.submitted);
  return z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/).parse(lookup(result, receipt.id));
}
