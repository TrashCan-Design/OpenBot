import type { ExecutionAdmission } from "../execution/admission.ts";
import { parseExecutionPolicy } from "../execution/policy.ts";
import { AgyAssignments, proofSchema, scopeSchema, type AgyScope, type Assignment, type EffectProof } from "./assignments.ts";
import { AgyClient, type AgyDelivery, type AgyHooks, type AgyOutcome, type AgyTask } from "./client.ts";
import { committedReply, importReply, rejectedAttachments, sourceMessage, supportedOutput, type ChatStore } from "./delivery.ts";
import { check, digest, validateIdentity, type Receipt } from "./wire.ts";

export type { AgyScope, EffectProof } from "./assignments.ts";
export interface AgyAuthority {
  store: ChatStore;
  authorized(scope: Readonly<AgyScope>, phase: "execute" | "deliver"): boolean;
  performEffect?(scope: Readonly<AgyScope>, jobId: string, signal: AbortSignal, prepare: () => void): Promise<void>;
  verifyEffect?(scope: Readonly<AgyScope>, jobId: string, prepared: boolean): Promise<EffectProof | "uncertain">;
}
const uncertain: AgyOutcome = { status: "uncertain", code: "reconciliation_required" };
const denied: AgyOutcome = { status: "failed", code: "admission_denied" };
type Flight = { controller: AbortController; result: Promise<AgyOutcome> };

function terminal(status: string) {
  switch (status) {
    case "completed":
    case "failed":
    case "cancelled":
    case "expired": return status;
    case "partial": return "failed";
    default: return undefined;
  }
}

function snapshot(task: AgyTask, scope: AgyScope): AgyTask {
  validateIdentity(task);
  check(task.generation === scope.generation && task.routine?.id === scope.routineRunId);
  let handoff = task.handoff;
  if (handoff || scope.handoff) {
    check(handoff && scope.handoff && handoff.rootId === scope.handoff.rootId &&
      handoff.assignmentId === scope.handoff.assignmentId && handoff.attempt === scope.handoff.attempt);
    check(handoff.runId === scope.routineRunId && Number.isSafeInteger(handoff.readyAt) && handoff.readyAt > 0);
    const policy = parseExecutionPolicy(handoff.policy);
    check(policy && handoff.current());
    handoff = { ...handoff, policy, current: handoff.current.bind(handoff) };
  }
  if (scope.effect?.profile) {
    check(scope.effect.revision && handoff && handoff.assignmentId === handoff.rootId && !task.outputs?.length);
  }
  if (scope.questionDigest) {
    check(!scope.effect && !task.outputs?.length);
    check(task.inputs?.some(input => input.id === "question" && input.path === "question.txt" && input.sha256 === scope.questionDigest));
  }
  if (scope.artifactDigest) {
    check(handoff && handoff.assignmentId === handoff.rootId && !scope.effect && task.outputs?.length);
    check(digest(task.outputs.map(({ id, path }) => ({ id, path }))) === scope.artifactDigest);
  }
  check((task.outputs?.length ?? 0) <= 10 && (task.outputs ?? []).every(out => supportedOutput(out.path)));
  return {
    ...task, handoff, inputs: task.inputs?.map(input => ({ ...input, open: input.open.bind(input) })),
    outputs: task.outputs?.map(({ id, path }) => ({ id, path })), routine: structuredClone(task.routine),
  };
}

export class AgyDispatcher {
  private readonly admission: ExecutionAdmission;
  private readonly authority: AgyAuthority;
  private readonly jobs: AgyAssignments;
  private readonly client: AgyClient;
  private readonly flights = new Map<string, Flight>();
  private closed = false;

  constructor(dataDir: string, admission: ExecutionAdmission, authority: AgyAuthority) {
    this.admission = admission;
    this.authority = authority;
    this.client = new AgyClient(admission);
    this.jobs = new AgyAssignments(dataDir);
    for (const row of this.jobs.released()) admission.reconcile(String(row.id), terminal(String(row.status)));
  }

  pending() { return this.jobs.pending(); }
  get grants() { return this.jobs.grants; }

  pendingScope(id: string, ownerId: string) {
    const scope = this.jobs.load(id)?.scope;
    return scope?.ownerId === ownerId ? scope : undefined;
  }

  replyId(id: string, ownerId: string) { return this.jobs.replyId(id, ownerId); }

  artifactSource(id: string) { return this.jobs.artifactSource(id); }

  status(id: string, ownerId: string) {
    const status = this.jobs.status(id, ownerId);
    return status?.pending && !this.flights.has(id) ? { ...status, recoverable: true } : status;
  }

  private authorized(scope: AgyScope, phase: "execute" | "deliver") {
    return !this.closed && this.authority.authorized(scope, phase) === true && !!sourceMessage(this.authority.store, scope);
  }

  private async verify(job: Assignment) {
    if (!job.scope.effect || !job.launched || job.proof) return;
    check(this.authorized(job.scope, "deliver"));
    const proof = job.scope.effect.profile && !job.actionStarted ? { state: "absent", receiptId: "not-dispatched" }
      : await this.authority.verifyEffect?.(job.scope, job.ref.id, this.jobs.prepared(job.ref.id));
    check(this.authorized(job.scope, "deliver"));
    job.proof = proofSchema.parse(proof);
    this.jobs.proof(job.ref.id, job.proof);
  }

  private async deliver(result: AgyDelivery, guard: () => void, launch?: () => AbortSignal) {
    const { id } = result.ref;
    guard();
    this.jobs.accept(result);
    const job = this.jobs.load(id)!;
    if (job.scope.effect?.profile && launch && !job.actionStarted && !job.proof && !job.stopping &&
        !result.partial && result.text.trim() === "READY" && !result.outputs.length) {
      const signal = launch();
      check(this.authority.performEffect && this.authorized(job.scope, "execute"));
      signal.throwIfAborted();
      this.jobs.claimAction(id, result.resultDigest);
      job.actionStarted = true;
      await this.authority.performEffect(job.scope, id, signal, () => {
        signal.throwIfAborted();
        check(this.authorized(job.scope, "execute"));
        this.jobs.prepareAction(id);
      }).catch(() => undefined);
    }
    await this.verify(job);
    guard();
    const delivered = job.scope.effect?.profile && job.proof?.state === "confirmed"
      ? { ...result, text: [job.scope.effect.kind, job.scope.effect.profile, job.proof.receiptId].join(" · ") } : result;
    const message = await importReply(this.authority.store, job.scope, delivered, guard, job.proof?.state === "absent", job.messageId);
    this.jobs.delivered(result, message);
    return "confirmed" as const;
  }

  private async settle(id: string, outcome: AgyOutcome, recovering: boolean): Promise<AgyOutcome> {
    const job = this.jobs.load(id)!;
    let resolved = outcome;
    const result = outcome.status === "completed" || outcome.status === "partial";
    const retired = !!outcome.acknowledged;
    try {
      check(!job.resultDigest || result);
      if (result) {
        check(job.messageId && job.resultDigest && job.resultDigest === outcome.resultDigest);
        const revision = outcome.contentExpired ? job.revision + 2 : job.revision + Number(retired);
        check(outcome.status === job.resultStatus && outcome.revision === revision);
      } else if (terminal(outcome.status) && outcome.revision !== undefined) {
        check(outcome.revision > job.revision);
      }
      if (terminal(outcome.status)) await this.verify(job);
      if (job.proof?.state === "absent" && outcome.status === "completed") {
        resolved = { ...outcome, status: "partial", code: "effect_missing" };
      } else if (result && job.attachmentDigest === rejectedAttachments) {
        resolved = { ...outcome, status: "partial", code: "invalid_output" };
      }
    } catch { resolved = uncertain; }
    const end = terminal(resolved.status);
    this.jobs.record(id, resolved, !!end && (!result || retired));
    if (end && recovering) this.admission.reconcile(id, end);
    return resolved;
  }

  private track(id: string, perform: (controller: AbortController) => Promise<AgyOutcome>) {
    const controller = new AbortController();
    const result = perform(controller).catch(() => uncertain).finally(() => this.flights.delete(id));
    this.flights.set(id, { controller, result });
    return result;
  }

  run(task: AgyTask, grant: AgyScope, signal?: AbortSignal): Promise<AgyOutcome> {
    let scope: AgyScope;
    try {
      scope = scopeSchema.parse(grant);
      task = snapshot(task, scope);
      check(!scope.effect || this.authority.verifyEffect);
      check(!scope.effect?.profile || this.authority.performEffect);
      check(this.authorized(scope, "execute") && !signal?.aborted);
      const duplicate = this.jobs.has(task.id, scope);
      if (this.flights.has(task.id) || (duplicate && !this.jobs.resume(task.id, scope))) {
        return Promise.resolve({ status: "failed", code: "duplicate_attempt" });
      }
      if (!duplicate) this.jobs.enqueue(task.id, scope);
    } catch { return Promise.resolve(denied); }

    return this.track(task.id, async controller => {
      const cancellation = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
      let reserved = false;
      const stop = () => {
        if (reserved || !this.closed || !scope.handoff) this.jobs.stop(task.id);
      };
      cancellation.addEventListener("abort", stop, { once: true });
      const current = () => {
        try { return !cancellation.aborted && (!task.handoff || task.handoff.current()); } catch { return false; }
      };
      const allowed = () => current() && this.authorized(scope, "execute");
      const canDeliver = () => current() && this.authorized(scope, "deliver");
      const hooks: AgyHooks = {
        allowed, canDeliver, threadId: scope.threadId,
        reserve: async ref => {
          check(allowed());
          this.jobs.reserve(ref, scope);
          reserved = true;
        },
        uploading: ref => this.jobs.upload(ref),
        launching: (ref, revision) => this.jobs.launch(ref, revision),
        observed: (ref, revision) => this.jobs.observe(ref, revision),
        deliver: (result, launch) => this.deliver(result, () => check(canDeliver()), launch),
        beforeRelease: async outcome => reserved ? this.settle(task.id, outcome, false) : outcome,
      };
      try {
        const outcome = await this.client.run(task, hooks, cancellation);
        if (!reserved && !(this.closed && scope.handoff)) this.jobs.unclaimed(task.id, outcome);
        return outcome;
      } finally { cancellation.removeEventListener("abort", stop); }
    });
  }

  async recoverHandoff(id: string, grant: AgyScope, signal: AbortSignal): Promise<AgyOutcome> {
    try {
      const scope = scopeSchema.parse(grant);
      check(!signal.aborted && (!scope.effect || scope.effect.profile) && !scope.questionDigest && this.authorized(scope, "deliver"));
      const receipt = this.jobs.handoffReceipt(id, scope);
      if (!receipt.pending) {
        check(receipt.status === "completed" && typeof receipt.messageId === "string" &&
          await committedReply(this.authority.store, scope, { id, digest: receipt.digest }, receipt.messageId,
            receipt.attachmentDigest, () => check(!signal.aborted && this.authorized(scope, "deliver"))));
        return { status: "completed" };
      }
      const job = this.jobs.load(id);
      check(job && digest(job.scope) === digest(scope));
      const remaining = job.ref.executionMs - Math.max(0, Date.now() - receipt.started);
      return await this.recover(id, { signal, deadline: performance.now() + remaining });
    } catch { return uncertain; }
  }

  recover(id: string, watch?: { signal: AbortSignal; deadline: number }): Promise<AgyOutcome> {
    if (this.closed) return Promise.resolve(denied);
    const flight = this.flights.get(id);
    if (flight) return flight.result;
    const job = this.jobs.load(id);
    if (!job) return Promise.resolve(denied);
    return this.track(id, async controller => {
      const signal = watch ? AbortSignal.any([controller.signal, watch.signal]) : controller.signal;
      if (job.stopping && !job.launched && job.revision === 1) {
        const stopped = await this.client.cancel(job.ref, job.revision, true);
        return this.settle(id, stopped, true);
      }
      const allowed = () => !signal.aborted && this.authorized(job.scope, "deliver");
      const hooks = {
        allowed,
        deliver: (result: AgyDelivery) => this.deliver(result, () => check(allowed())),
        delivered: (r: Receipt) => allowed() && !!job.messageId && r.revision === job.revision + (r.reconciled ? 2 : 1) &&
          r.result_digest === job.resultDigest && r.status === job.resultStatus &&
          committedReply(this.authority.store, job.scope, job.ref, job.messageId, job.attachmentDigest, () => check(allowed())),
      };
      let outcome = await this.client.recover(job.ref, hooks, job.revision, watch && {
        signal, deadline: job.stopping ? 0 : watch.deadline,
        observe: r => {
          if (r.revision > job.revision) {
            this.jobs.observe(job.ref, r.revision);
            job.revision = r.revision;
          }
        },
      });
      if (outcome.status === "staged" || ((outcome.status === "running" || outcome.status === "stopping")
          && (job.stopping || signal.aborted || !this.authorized(job.scope, "execute")))) {
        if (outcome.revision) this.jobs.observe(job.ref, outcome.revision);
        this.jobs.stop(id);
        outcome = await this.client.cancel(job.ref, outcome.revision);
        if (outcome.status === "completed" || outcome.status === "partial") {
          outcome = await this.client.recover(job.ref, hooks, outcome.revision);
        }
      }
      return this.settle(id, outcome, true);
    });
  }

  cancel(id: string) {
    if (this.closed) return Promise.resolve(denied);
    this.jobs.stop(id);
    const flight = this.flights.get(id);
    if (flight) {
      flight.controller.abort();
      return flight.result;
    }
    return this.recover(id);
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    for (const { controller } of this.flights.values()) controller.abort();
    await Promise.allSettled(Array.from(this.flights.values(), flight => flight.result));
    this.jobs.close();
  }
}
