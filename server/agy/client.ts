import { createReadStream } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { ExecutionAdmission, ExecutionPermit } from "../execution/admission.ts";
import { AgyTransport, form, privateFiles, stage } from "./transport.ts";
import { check, prepare, receipt, validateIdentity, validateRef, type AgyRef, type AgyStatus, type AgyTask, type Part, type Receipt } from "./wire.ts";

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
  /** Revalidate the owner, bot, generation, authorized action, grants and source revisions. */
  allowed(): boolean;
  /** Durably link the exact attempt to its parent and destination before the first upload. */
  reserve(ref: AgyRef): Promise<void>;
  /** Import once by job and result digest. Confirm only after durable import and independent verification of requested effects. */
  deliver(result: AgyDelivery): Promise<"confirmed" | "uncertain">;
}
export interface AgyOutcome {
  status: AgyStatus;
  code?: string;
  revision?: number;
  acknowledged?: boolean;
}
const uncertain: AgyOutcome = Object.freeze({ status: "uncertain", code: "reconciliation_required" });
function summary({ status, revision, code, acknowledged }: Receipt): AgyOutcome {
  return { status, revision, code, acknowledged };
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

  async cancel(ref: AgyRef): Promise<AgyOutcome> {
    try {
      const current = await this.query(ref);
      return summary(await this.stop(ref, current.revision));
    } catch { return uncertain; }
  }

  private async deliver(ref: AgyRef, r: Receipt, hooks: Pick<AgyHooks, "allowed" | "deliver">): Promise<AgyOutcome> {
    if (r.status !== "completed" && r.status !== "partial") return summary(r);
    if (r.acknowledged) return summary(r);
    const { result, result_digest: resultDigest } = r;
    if (!result || !resultDigest) return { ...uncertain, code: "result_unavailable" };
    const guard = () => check(hooks.allowed());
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
    if (imported !== "confirmed") return uncertain;
    const ack = JSON.stringify({ version: 1, op: "ack", job_id: ref.id, revision: r.revision, result_digest: resultDigest });
    try {
      const accepted = receipt(ref, await this.transport.json("/jobs", ack), r.revision + 1);
      check(accepted.acknowledged && accepted.status === r.status && accepted.result_digest === resultDigest);
      return summary(accepted);
    } catch {
      return summary(r);
    }
  }

  /** Recover only the original receipt and its verified outputs, including after AGY is turned off. */
  async recover(ref: AgyRef, hooks: Pick<AgyHooks, "allowed" | "deliver">): Promise<AgyOutcome> {
    try { return await this.deliver(ref, await this.query(ref), hooks); }
    catch { return uncertain; }
  }

  private async watch(ref: AgyRef, initial: Receipt, hooks: AgyHooks, deadline: number, signal?: AbortSignal): Promise<AgyOutcome> {
    let r = initial;
    let interval = 200;
    let stopping = 0;
    while (r.status === "running" || r.status === "stopping" || r.status === "staged") {
      if (!stopping && (r.status === "staged" || r.status === "stopping" || signal?.aborted || !hooks.allowed() || performance.now() >= deadline)) {
        stopping = performance.now() + 30_000;
        r = await this.stop(ref, r.revision);
        continue;
      }
      if (stopping && performance.now() >= stopping) return uncertain;
      await delay(interval + Math.floor(Math.random() * 100), undefined, { signal: stopping ? undefined : signal }).catch(() => {});
      if (!stopping && signal?.aborted) continue;
      r = await this.poll(ref, r.revision);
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
      permit = await this.admission.acquire({ id: task.id, kind: "agy", signal, routine: task.routine });
    } catch {
      return { status: signal?.aborted ? "cancelled" : "failed", code: "admission_denied" };
    }
    let outcome: AgyOutcome = { status: "failed", code: "staging_failed" };
    let staged: AgyRef | undefined;
    let launched = false;
    try {
      const guard = () => check(permit.current() && this.admission.status().primary === "offline" && hooks.allowed());
      guard();
      check(permit.id === task.id);
      const { ref, manifest } = prepare(task, permit.policy, performance.now() - queuedAt);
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
        return receipt(ref, await network.json("/jobs", body, guard, stageSignal));
      });
      if (ready.status !== "staged") {
        outcome = uncertain;
        return outcome;
      }
      staged = ref;
      const expires = Math.min(ref.expires, Date.now() + 15_000);
      check(expires > Date.now());
      const launch = JSON.stringify({
        version: 1, op: "launch", job_id: ref.id, generation: ref.generation,
        digest: ref.digest, challenge: ready.challenge, expires_at_ms: expires,
      });
      const deadline = performance.now() + permit.policy.executionMinutes * 60_000;
      let first: Receipt;
      try {
        const raw = await network.json("/jobs", launch, () => {
          guard();
          check(expires > Date.now());
          launched = true;
        }, signal);
        first = receipt(ref, raw, ready.revision);
      } catch {
        if (!launched) throw new Error("Launch withdrawn");
        first = await this.poll(ref, ready.revision);
      }
      outcome = await this.watch(ref, first, hooks, deadline, signal);
    } catch {
      if (launched) {
        if (signal?.aborted && staged) await this.cancel(staged);
        outcome = uncertain;
      }
      else if (staged) outcome = await this.cancel(staged);
      else if (signal?.aborted) outcome = { status: "cancelled" };
    } finally {
      const state = outcome.status;
      permit.finish(state === "completed" || state === "cancelled" || state === "failed" || state === "expired" ? state
        : state === "partial" ? "failed" : "uncertain");
    }
    return outcome;
  }
}
