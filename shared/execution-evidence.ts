import { z } from "zod";
import { validBranchTarget } from "./execution-policy.ts";

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const name = z.string().min(1).max(240).regex(/^[ -~]+$/).refine(value => value.trim() === value);
const timestamp = z.number().int().positive().max(8.64e15);
export const githubTarget = z.object({
  kind: z.enum(["pull", "deployment", "workflow"]),
  repository: z.string(), reference: z.string().regex(/^[1-9][0-9]{0,15}$/).refine(id => Number.isSafeInteger(Number(id))),
  source: z.string(), target: name, expected: sha,
}).strict().refine(input => validBranchTarget({ ...input, branch: input.source }) &&
  (input.kind !== "pull" || validBranchTarget({ ...input, branch: input.target })));

export const githubStates = {
  pull: ["open", "closed", "merged"],
  deployment: ["success", "failure", "error", "inactive", "pending", "queued", "in_progress"],
  workflow: ["success", "failure", "cancelled", "neutral", "skipped", "timed_out", "action_required", "stale", "pending", "queued", "in_progress", "waiting", "requested", "startup_failure"],
};

export const githubCheck = z.object({
  request: githubTarget, checkedAt: timestamp, state: z.string(), observed: sha.nullable(),
  merge: sha.optional(),
}).strict().refine(({ request, state, observed, merge }) =>
  (observed === null ? state === "unknown" : githubStates[request.kind].includes(state)) &&
  (state === "merged") === (merge !== undefined));

export const receiptKind = z.enum(["application", "message", "build", "command", "install"]);
const label = z.string().min(1).max(240).refine(value =>
  value.trim() === value && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value));
const common = {
  step: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/), reference: label, revision: label, at: timestamp,
};
export const receipt = z.union([
  z.object({
    ...common, kind: z.enum(["application", "message"]), destination: label, account: label, recipient: label,
    result: z.enum(["confirmed", "failed", "unknown"]),
  }).strict(),
  z.object({
    ...common, kind: z.enum(["build", "command", "install"]), machine: label, directory: label,
    operation: label, exit: z.number().int().min(-2147483648).max(2147483647).nullable(),
    artifacts: z.array(label).max(8), postcondition: label, result: z.enum(["confirmed", "failed", "unknown"]),
  }).strict().refine(value => value.result !== "confirmed" || value.exit === 0),
]);
export const verifiedReceipt = z.object({
  evidence: receipt, issuer: z.string().regex(/^[0-9a-f]{64}$/), checkedAt: timestamp,
}).strict();
export const effectCheck = z.union([githubCheck, verifiedReceipt]);
export const effectChecks = z.array(effectCheck).max(5);
export type GitHubTarget = z.infer<typeof githubTarget>;
export type GitHubCheck = z.infer<typeof githubCheck>;
export type Receipt = z.infer<typeof receipt>;
export type EffectCheck = z.infer<typeof effectCheck>;
export type ReceiptKind = z.infer<typeof receiptKind>;
