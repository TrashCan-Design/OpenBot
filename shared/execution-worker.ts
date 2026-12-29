import { z } from "zod";

const name = z.string().min(1).max(256).regex(/^[A-Za-z0-9][!-~]*$/);
export const workerModel = z.object({ instanceId: name, driverKind: name, model: name }).strict();
export type WorkerModel = z.infer<typeof workerModel>;

/** Only data for a single tool-free request can cross the desktop's private port. */
export const workerInput = z.discriminatedUnion("kind", [
  workerModel.extend({ kind: z.literal("question"), text: z.string().min(1).max(128_000) }).strict(),
  workerModel.extend({
    kind: z.literal("chat"), text: z.string().min(1).max(128_000), system: z.string().max(128_000).optional(),
    effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
    transcript: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(128_000) }).strict()).max(512).optional(),
  }).strict(),
]).refine(data => JSON.stringify(data).length <= 400_000);
export type WorkerInput = z.infer<typeof workerInput>;
const count = z.number().int().nonnegative().safe();
export const workerResult = z.object({
  status: z.enum(["completed", "failed", "cancelled", "uncertain"]),
  text: z.string().min(1).max(128_000).optional(),
  usage: z.object({
    input: count.optional(), output: count.optional(), cachedInput: count.optional(),
    costUsd: z.number().nonnegative().finite().optional(),
  }).strict().optional(),
}).strict().refine(data => (data.status === "completed") === !!data.text?.trim());
export type WorkerResult = z.infer<typeof workerResult>;
export const workerAssignment = z.object({
  id: z.string().uuid(), attempt: z.string().uuid(), startBy: count, deadline: count, input: workerInput,
}).strict();
export type WorkerAssignment = z.infer<typeof workerAssignment>;
