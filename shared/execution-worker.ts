import { z } from "zod";
import { dataPreviewInput } from "./data-preview.ts";

const name = z.string().min(1).max(256).regex(/^[A-Za-z0-9][!-~]*$/);
export const workerModel = z.object({ instanceId: name, driverKind: name, model: name }).strict();
export type WorkerModel = z.infer<typeof workerModel>;

export const desktopTarget = z.string().regex(/^[0-9a-f]{64}$/);
export const WORKER_IMAGE_BYTES = 4 * 1024 * 1024;
const image = z.object({
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
  data: z.string().min(4).max(Math.ceil(WORKER_IMAGE_BYTES / 3) * 4),
}).strict();
export type WorkerImage = z.infer<typeof image>;
const chat = {
  text: z.string().min(1).max(128_000), system: z.string().max(128_000).optional(),
  transcript: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(128_000) }).strict()).max(512).optional(),
};

/** A desktop target identifies an independently approved local bot and shared computer. Never accept a command or connection descriptor. */
export const workerInput = z.discriminatedUnion("kind", [
  workerModel.extend({ kind: z.literal("question"), text: z.string().min(1).max(128_000) }).strict(),
  workerModel.extend({
    ...chat, kind: z.literal("chat"),
    images: z.array(image).min(1).max(4).refine(items =>
      items.reduce((sum, item) => sum + item.data.length * 3 / 4 - (item.data.endsWith("==") ? 2 : item.data.endsWith("=") ? 1 : 0), 0) <= WORKER_IMAGE_BYTES).optional(),
    effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
  }).strict(),
  workerModel.extend({ ...chat, kind: z.literal("data"), target: desktopTarget }).strict(),
  workerModel.extend({ ...chat, kind: z.literal("desktop"), target: desktopTarget }).strict(),
]).refine(data => JSON.stringify(data.kind === "chat" ? { ...data, images: undefined } : data).length <= 400_000);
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
const preview = z.object({ kind: z.literal("preview"), preview: dataPreviewInput }).strict();
export type LaptopInput = WorkerInput | z.infer<typeof preview>;
export const workerAssignment = z.object({
  id: z.string().uuid(), attempt: z.string().uuid(), startBy: count, deadline: count, input: z.union([workerInput, preview]),
}).strict();
export type WorkerAssignment = z.infer<typeof workerAssignment>;

export type DataToolInput = Extract<WorkerInput, { kind: "data" }>;
export type DesktopInput = Extract<WorkerInput, { kind: "desktop" }>;
const operation = z.string().uuid();
export const desktopStep = z.discriminatedUnion("action", [
  z.object({ action: z.literal("request"), operation, container: desktopTarget, name: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    args: z.record(z.string(), z.unknown()).refine(args => JSON.stringify(args).length <= 32_768) }).strict(),
  z.object({ action: z.literal("claim"), operation }).strict(),
  z.object({ action: z.literal("complete"), operation, ok: z.boolean() }).strict(),
]);
export type DesktopStep = z.infer<typeof desktopStep>;
export const desktopDecision = z.enum(["wait", "allow", "deny", "observe", "stopped", "received"]);
export type DesktopDecision = z.infer<typeof desktopDecision>;
