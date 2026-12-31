import { z } from "zod";
import { createHash } from "node:crypto";
import { FILE_MAX_BYTES } from "../../shared/upload-limits.ts";
import type { ExecutionPolicy, RoutineExecution } from "../../shared/execution-policy.ts";
import type { HandoffClaim } from "../execution/handoff.ts";

export interface Output { id: string; path: string }
export interface Part extends Output { size: number; sha256: string }
export interface Input extends Part {
  mediaType: string;
  sourceRevision: string;
  access: "read";
  open(): AsyncIterable<Uint8Array>;
}
export interface AgyTask {
  id: string;
  generation: number;
  instructions: string;
  inputs?: readonly Input[];
  outputs?: readonly Output[];
  routine?: { id?: string; createdAt?: number; timeoutMinutes?: number; execution?: RoutineExecution };
  handoff?: HandoffClaim;
  remainingMs?: number;
}
export interface AgyRef {
  id: string;
  generation: number;
  digest: string;
  expires: number;
  executionMs: number;
  inputs: readonly Omit<Input, "open">[];
  outputs: readonly Output[];
}
export interface AgyResult {
  text: string;
  outputs: Part[];
}
const statuses = ["staged", "running", "stopping", "completed", "partial", "failed", "uncertain", "cancelled", "expired"] as const;
export type AgyStatus = typeof statuses[number];
const tokens = z.number().int().nonnegative().safe();
export const agyUsage = z.object({
  input_tokens: tokens, output_tokens: tokens, cache_read_tokens: tokens.nullish(),
  thinking_tokens: tokens.nullish(), total_tokens: tokens.nullish(),
});
export type AgyUsage = z.infer<typeof agyUsage>;
export interface Receipt {
  usage?: AgyUsage;
  revision: number;
  status: AgyStatus;
  code?: string;
  challenge?: string;
  result?: AgyResult;
  result_digest?: string;
  acknowledged: boolean;
  reconciled?: true;
}
const codes = new Set(["worker_interrupted", "stop_confirmed", "cleanup_unverified", "input_changed", "grant_expired", "invalid_output",
  "spawn_error", "cancelled", "timeout", "output_limit", "wait_failed", "auth_required", "rate_limited", "sandbox_error",
  "permission_denied", "invalid_response", "waiting", "interrupted", "cli_error", "empty_response", "missing_output"]);
const MAX_TOTAL = 256 * 1024 * 1024;

export function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid AGY transfer");
}
function validId(id: unknown) {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(id);
}
function sha(value: unknown) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}
export function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function part({ id, path, size, sha256 }: Part): Part {
  check(Number.isSafeInteger(size) && size >= 0 && size <= FILE_MAX_BYTES && sha(sha256));
  return { id, path, size, sha256 };
}
function paths(items: readonly Output[], ids: Set<string>) {
  const names = new Set<string>();
  const dirs = new Set<string>();
  for (const { id, path } of items) {
    check(validId(id) && !ids.has(id));
    ids.add(id);
    check(typeof path === "string" && Buffer.byteLength(path) <= 1024 && !/[\\:\p{Cc}\p{Cs}]/u.test(path));
    const parts = path.normalize("NFC").split("/");
    let prefix = "";
    for (const name of parts) {
      check(name && name !== "." && name !== ".." && Buffer.byteLength(name) <= 255);
      if (prefix) dirs.add(prefix);
      prefix = prefix ? prefix + "/" + name : name;
      check(!names.has(prefix));
    }
    check(!dirs.has(prefix));
    names.add(prefix);
  }
}
export function validateIdentity({ id, generation }: Pick<AgyRef, "id" | "generation">) {
  check(validId(id) && Number.isSafeInteger(generation) && generation > 0);
}
export function validateRef(ref: AgyRef) {
  validateIdentity(ref);
  check(sha(ref.digest));
  check(ref.inputs.length + ref.outputs.length <= 512);
  const ids = new Set(["manifest"]);
  paths(ref.inputs, ids);
  paths(ref.outputs, ids);
}
export function prepare(task: AgyTask, policy: ExecutionPolicy, queuedMs = 0, allowanceMs = Infinity) {
  const now = Date.now();
  const elapsed = Math.max(queuedMs, now - (task.routine?.createdAt ?? now), now - (task.handoff?.readyAt ?? now));
  const remaining = Math.floor(policy.queueMinutes * 60_000 - elapsed);
  check(remaining > 0);
  const executionMs = Math.min(policy.executionMinutes * 60_000, task.remainingMs ?? Infinity, allowanceMs);
  check(Number.isSafeInteger(executionMs) && executionMs > 0);
  check(typeof task.instructions === "string" && task.instructions.trim() && Buffer.byteLength(task.instructions) <= 65536);
  check((task.inputs?.length ?? 0) + (task.outputs?.length ?? 0) <= 512);
  const inputs = (task.inputs ?? []).map(input => {
    const { mediaType, sourceRevision, access } = input;
    check(typeof mediaType === "string" && mediaType.length <= 255 && mediaType && typeof sourceRevision === "string" &&
      sourceRevision && sourceRevision.length <= 512 && access === "read");
    return Object.freeze({ ...part(input), mediaType, sourceRevision, access });
  });
  check(inputs.reduce((size, input) => size + input.size, 0) <= MAX_TOTAL);
  const outputs = (task.outputs ?? []).map(({ id, path }) => Object.freeze({ id, path }));
  const body = {
    version: 1, job_id: task.id, generation: task.generation, instructions: task.instructions,
    expires_at_ms: now + Math.min(600_000, remaining),
    timeout_ms: executionMs, retention_ms: policy.retentionMinutes * 60_000,
    inputs: inputs.map(part), outputs,
  };
  const ref: AgyRef = Object.freeze({
    id: task.id, generation: task.generation, digest: digest(body), expires: body.expires_at_ms, executionMs,
    inputs: Object.freeze(inputs), outputs: Object.freeze(outputs),
  });
  validateRef(ref);
  const manifest = JSON.stringify({ op: "create", ...body });
  check(Buffer.byteLength(manifest) <= 256 * 1024);
  return { ref, manifest };
}
export function receipt(ref: AgyRef, raw: unknown, minimum = 1): Receipt {
  const r = raw as Receipt & {version: number; job_id: string; generation: number; digest: string};
  check(r && r.version === 1 && r.job_id === ref.id && r.generation === ref.generation && r.digest === ref.digest);
  check(Number.isSafeInteger(r.revision) && r.revision >= minimum && typeof r.acknowledged === "boolean" && statuses.includes(r.status));
  const out: Receipt = { status: r.status, revision: r.revision, acknowledged: r.acknowledged };
  if (r.usage !== undefined && !["staged", "running", "stopping"].includes(r.status)) {
    const usage = agyUsage.safeParse(r.usage);
    if (usage.success) out.usage = usage.data;
  }
  if (r.code !== undefined) {
    check(codes.has(r.code));
    out.code = r.code;
  }
  if (r.status === "staged") {
    check(sha(r.challenge));
    out.challenge = r.challenge;
  }
  if (r.result_digest !== undefined) {
    check(sha(r.result_digest));
    out.result_digest = r.result_digest;
  }
  if (r.acknowledged) check(r.result_digest && (r.status === "completed" || r.status === "partial"));
  if (r.reconciled !== undefined) {
    check(r.reconciled === true && r.acknowledged);
    out.reconciled = true;
  }
  if (r.result !== undefined) {
    check(!r.acknowledged && (r.status === "completed" || r.status === "partial"));
    const { text, outputs } = r.result;
    check(typeof text === "string" && Buffer.byteLength(text) <= 1024 * 1024 && Array.isArray(outputs) && outputs.length <= ref.outputs.length);
    const expected = new Map(ref.outputs.map(item => [item.id, item.path]));
    const result = { text, outputs: outputs.map(item => {
      check(expected.has(item.id) && expected.get(item.id) === item.path);
      expected.delete(item.id);
      return part(item);
    }) };
    check(r.status === "partial" || !expected.size);
    check(result.outputs.reduce((size, item) => size + item.size, 0) <= MAX_TOTAL && digest(result) === r.result_digest);
    out.result = result;
  }
  return out;
}
