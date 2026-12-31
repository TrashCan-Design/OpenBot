import { createReadStream } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { ExecutionAdmission, ExecutionPermit } from "../execution/admission.ts";
import { AgyJobNotFound, AgyTransport, form, privateFiles, stage } from "./transport.ts";
import { check, prepare, receipt, validateIdentity, validateRef, type AgyRef, type AgyStatus, type AgyTask, type AgyUsage, type Part, type Receipt } from "./wire.ts";

export type { AgyTask, AgyRef } from "./wire.ts";
export interface AgyDelivery {
  ref: AgyRef;
  revision: number;
  resultDigest: string;
  text: string;
  partial: boolean;
  outputs: Array<Part & { open(): AsyncIterable<Uint8Array> }>;
}
export interface AgyHooks {
  threadId?: string;
  /** Revalidate the owner, bot, generation, authorized action, grants and source revisions. */
  allowed(): boolean;
  /** Durably link the exact attempt to its parent and destination before the first upload. */
  reserve(ref: AgyRef): Promise<void>;
  uploading?(ref: AgyRef): void;
  launching?(ref: AgyRef, revision: number): void;
  observed?(ref: AgyRef, revision: number): void;
  beforeRelease?(outcome: AgyOutcome): Promise<AgyOutcome>;
  canDeliver?(): boolean;
  /** Import once by job and result digest. Confirm only after durable import and independent verification of requested effects. */
  deliver(result: AgyDelivery, launch?: () => AbortSignal): Promise<"confirmed" | "uncertain">;
}
export interface AgyOutcome {
  usage?: AgyUsage;
  status: AgyStatus;
  code?: string;
  revision?: number;
  acknowledged?: boolean;
  contentExpired?: boolean;
  resultDigest?: string;
}
const uncertain: AgyOutcome = Object.freeze({ status: "uncertain", code: "reconciliation_required" });
function summary({ status, revision, code, acknowledged, result_digest, reconciled, usage }: Receipt, prior?: Receipt): AgyOutcome {
  usage ??= prior?.usage;
  return { status, revision, code, acknowledged, ...(usage ? { usage } : {}), ...(result_digest ? { resultDigest: result_digest } : {}),
    ...(reconciled ? { contentExpired: true } : {}) };
}

export class AgyClient {
  private readonly admission: ExecutionAdmission;
  private readonly transport = new AgyTransport();
  constructor(admission: ExecutionAdmission) {
    this.admission = admission;
  }

  private async query(ref: AgyRef, revision = 1) {
    validateRef(ref);
    return receipt(ref, await this.transport.json("/jobs/" + ref.id), revision);
  }

  private async poll(ref: AgyRef, revision: number) {
    try { return await this.query(ref, revision); }
    catch {
      await delay(250 + Math.floor(Math.random() * 250));
      return await this.query(ref, revision);
    }
  }

  async status(ref: AgyRef): Promise<AgyOutcome> {
    try { return summary(await this.query(ref)); }
    catch { return uncertain; }
  }

  private async stop(ref: AgyRef, revision: number) {
    return receipt(ref, await this.transport.json("/jobs/" + ref.id + "/cancel", ""), revision);
  }

  private async withdraw(ref: AgyRef): Promise<AgyOutcome> {
    const request = JSON.stringify({ version: 1, op: "withdraw", job_id: ref.id, generation: ref.generation,
      digest: ref.digest, expires_at_ms: ref.expires });
    try {
      const result = receipt(ref, await this.transport.json("/jobs", request), 2);
      check(result.status === "cancelled" || result.status === "expired");
      return summary(result);
    } catch { return uncertain; }
  }

  async cancel(ref: AgyRef, revision = 1, unlaunched = false): Promise<AgyOutcome> {
    try {
      const current = await this.query(ref, revision);
      if (current.status !== "staged" && current.status !== "running") return summary(current);
      return summary(await this.stop(ref, current.revision + 1));
    } catch (error) {
      return unlaunched && revision === 1 && error instanceof AgyJobNotFound ? this.withdraw(ref) : uncertain;
    }
  }

  private async deliver(ref: AgyRef, r: Receipt, hooks: Pick<AgyHooks, "allowed" | "canDeliver" | "deliver">): Promise<AgyOutcome> {
    if (r.status !== "completed" && r.status !== "partial") return summary(r);
    if (r.acknowledged) return summary(r);
    const { result, result_digest: resultDigest } = r;
    if (!result || !resultDigest) return { ...uncertain, code: "result_unavailable" };
    const guard = () => check(hooks.canDeliver?.() ?? hooks.allowed());
    guard();
    const imported = await privateFiles(result.outputs, async dir => {
      for (const item of result.outputs) await this.transport.download(ref, dir, item, guard);
      guard();
      return hooks.deliver({
        ref, resultDigest, revision: r.revision, text: result.text, partial: r.status === "partial",
        outputs: result.outputs.map(item => ({
          ...item, open: () => { guard(); return createReadStream(join(dir, item.id)); },
        })),
      });
    });
    if (imported !== "confirmed") return r.usage ? { ...uncertain, usage: r.usage } : uncertain;
    const ack = JSON.stringify({ version: 1, op: "ack", job_id: ref.id, revision: r.revision, result_digest: resultDigest });
    try {
      const accepted = receipt(ref, await this.transport.json("/jobs", ack, guard), r.revision + 1);
      check(accepted.acknowledged && !accepted.reconciled && accepted.revision === r.revision + 1 &&
        accepted.status === r.status && accepted.result_digest === resultDigest);
      return summary(accepted, r);
    } catch {
      return summary(r);
    }
  }

  /** Recover only the original receipt and its verified outputs, including after AGY is turned off. */
  async recover(ref: AgyRef, hooks: Pick<AgyHooks, "allowed" | "canDeliver" | "deliver"> & {
    delivered?(receipt: Receipt): boolean | Promise<boolean>;
  }, revision = 1, watch?: { signal: AbortSignal; deadline: number; observe(r: Receipt): void }): Promise<AgyOutcome> {
    try {
      const r = await this.query(ref, revision);
      if (watch && (r.status === "running" || r.status === "stopping")) {
        return await this.watch(ref, r, hooks, watch.deadline, watch.observe, watch.signal);
      }
      if (!r.result && r.result_digest && (r.status === "completed" || r.status === "partial") && hooks.delivered) {
        if (!await hooks.delivered(r)) return uncertain;
        if (r.acknowledged) return summary(r);
        const reconcile = JSON.stringify({
          version: 1, op: "reconcile", job_id: ref.id, generation: ref.generation, digest: ref.digest,
          status: r.status, revision: r.revision, result_digest: r.result_digest,
        });
        const guard = () => check(hooks.canDeliver?.() ?? hooks.allowed());
        const accepted = receipt(ref, await this.transport.json("/jobs", reconcile, guard), r.revision + 1);
        check(accepted.reconciled && accepted.revision === r.revision + 1 && accepted.code === r.code &&
          accepted.status === r.status && accepted.result_digest === r.result_digest);
        return summary(accepted, r);
      }
      return await this.deliver(ref, r, hooks);
    } catch { return uncertain; }
  }

  private async watch(ref: AgyRef, initial: Receipt, hooks: Pick<AgyHooks, "allowed" | "canDeliver" | "deliver">,
    deadline: number, observe: (r: Receipt) => void, signal?: AbortSignal): Promise<AgyOutcome> {
    let r = initial;
    let interval = 200;
    let stopping = 0;
    while (r.status === "running" || r.status === "stopping" || r.status === "staged") {
      observe(r);
      if (!stopping && (r.status === "staged" || r.status === "stopping" || signal?.aborted || !hooks.allowed() || performance.now() >= deadline)) {
        stopping = performance.now() + 30_000;
        if (r.status !== "stopping") r = await this.stop(ref, r.revision + 1);
        continue;
      }
      if (stopping && performance.now() >= stopping) return uncertain;
      await delay(interval + Math.floor(Math.random() * 100), undefined, { signal: stopping ? undefined : signal }).catch(() => {});
      if (!stopping && signal?.aborted) continue;
      const next = await this.poll(ref, r.revision);
      check(next.status === r.status || next.revision > r.revision);
      r = next;
      interval = Math.min(3000, Math.ceil(interval * 1.5));
    }
    return this.deliver(ref, r, hooks);
  }

  async run(task: AgyTask, hooks: AgyHooks, signal?: AbortSignal): Promise<AgyOutcome> {
    const queuedAt = performance.now();
    let permit: ExecutionPermit;
    try {
      validateIdentity(task);
      check(hooks.allowed());
      permit = await this.admission.acquire({ id: task.id, kind: "agy", signal, routine: task.routine, handoff: task.handoff,
        ...(task.handoff && hooks.threadId ? { threadId: hooks.threadId } : {}) });
    } catch {
      return signal?.aborted ? { status: "cancelled" } : { status: "failed", code: "admission_denied" };
    }
    let outcome: AgyOutcome = { status: "failed", code: "staging_failed" };
    let staged: AgyRef | undefined;
    let launched = false;
    let revision = 1;
    try {
      const guard = () => check(permit.current() && this.admission.canLaunchAgy() && hooks.allowed());
      guard();
      check(permit.id === task.id);
      const { ref, manifest } = prepare(task, permit.policy, performance.now() - queuedAt, permit.allowanceMs);
      const limit = AbortSignal.timeout(Math.max(1, ref.expires - Date.now()));
      const stageSignal = signal ? AbortSignal.any([limit, signal]) : limit;
      const sources = task.inputs?.map(item => item.open.bind(item)) ?? [];
      await hooks.reserve(ref);
      guard();
      const network = this.transport;
      const ready = await privateFiles(ref.inputs, async dir => {
        for (const [i, input] of ref.inputs.entries()) {
          guard();
          await stage(dir, input, sources[i](), guard, stageSignal);
        }
        const body = form(ref, manifest, dir, guard);
        let raw: unknown;
        try {
          raw = await network.json("/jobs", body, () => {
            guard();
            stageSignal.throwIfAborted();
            hooks.uploading?.(ref);
            staged = ref;
          }, stageSignal);
        } catch (error) {
          if (!staged || stageSignal.aborted) throw error;
          guard();
          return this.query(ref);
        }
        return receipt(ref, raw);
      });
      revision = ready.revision;
      if (ready.status !== "staged") {
        outcome = ready.status === "cancelled" || ready.status === "expired" ? summary(ready) : uncertain;
      } else {
        check(revision === 1);
        const expires = Math.min(ref.expires, Date.now() + 15_000);
        check(expires > Date.now());
        const launch = JSON.stringify({
          version: 1, op: "launch", job_id: ref.id, generation: ref.generation,
          digest: ref.digest, challenge: ready.challenge, expires_at_ms: expires,
        });
        const deadline = performance.now() + ref.executionMs;
        let first: Receipt;
        try {
          const raw = await network.json("/jobs", launch, () => {
            guard();
            check(expires > Date.now());
            hooks.launching?.(ref, revision);
            launched = true;
          }, signal);
          first = receipt(ref, raw, revision + 1);
        } catch {
          if (!launched) throw new Error("Launch withdrawn");
          first = await this.poll(ref, revision);
          check(first.status === "staged" || first.revision > revision);
        }
        outcome = await this.watch(ref, first, {
          ...hooks, deliver: result => hooks.deliver(result, () => {
            guard();
            const remaining = Math.floor(deadline - performance.now());
            check(remaining > 0);
            const timeout = AbortSignal.timeout(remaining);
            return signal ? AbortSignal.any([signal, timeout]) : timeout;
          }),
        }, deadline, r => {
          if (r.revision > revision) {
            revision = r.revision;
            hooks.observed?.(ref, revision);
          }
        }, signal);
      }
    } catch {
      if (staged && (!launched || signal?.aborted)) {
        const stopped = await this.cancel(staged, revision, !launched);
        outcome = stopped.status === "completed" || stopped.status === "partial" ? uncertain : stopped;
      } else if (launched) outcome = uncertain;
      else if (signal?.aborted) outcome = { status: "cancelled" };
    } finally {
      try {
        if (hooks.beforeRelease) outcome = await hooks.beforeRelease(outcome);
      } catch { outcome = uncertain; }
      const state = outcome.status;
      permit.finish(state === "completed" || state === "cancelled" || state === "failed" || state === "expired" ? state
        : state === "partial" ? "failed" : "uncertain");
    }
    return outcome;
  }
}
