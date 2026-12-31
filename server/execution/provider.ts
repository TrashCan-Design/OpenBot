import { newEventId, newId, TurnNotStartedError, UnverifiedStopError, type ProviderAdapter, type ProviderInstance, type RuntimeEvent, type RuntimeEventListener } from "../contracts.ts";
import { conversationLanguage, serverLine } from "../server-lines.ts";
import { replaysNatively } from "../turn-context.ts";
import { ATTACHMENTS_DIR } from "../attachments.ts";
import { laptopImages } from "./laptop-images.ts";
import { workerInput } from "../../shared/execution-worker.ts";
import type { RoutineExecution } from "../../shared/execution-policy.ts";
import type { ExecutionAdmission, ExecutionPermit } from "./admission.ts";
import { routeTextCalls } from "./text.ts";
import { ApprovalDeadlines } from "./approval-deadline.ts";
import { workerSelectedModel, workerEffortProvider, workerTextProvider } from "./worker-provider.ts";
import type { HandoffClaim } from "./handoff.ts";

export interface ExecutionHooks {
  handoff?(threadId: string): HandoffClaim | undefined;
  routine(threadId: string): { id?: string; createdAt?: number; timeoutMinutes?: number; execution?: RoutineExecution } | undefined;
  notify(threadId: string, botId: string | undefined, message: string, kind?: "approval-grace"): void;
}

interface Active {
  permit: ExecutionPermit;
  deadlines: ApprovalDeadlines;
  turnId?: string;
  stopping: boolean;
  cleanup?: NodeJS.Timeout;
  early: RuntimeEvent[];
}

export function withExecution(instance: ProviderInstance, admission: ExecutionAdmission, hooks: ExecutionHooks): ProviderInstance {
  const adapter = instance.adapter;
  const pending = new Map<string, AbortController>();
  const running = new Map<string, Active>();
  const remote = new Map<string, { id: string; cancel(): void; desktop?: ExecutionPermit["desktop"] }>();
  const listeners = new Set<RuntimeEventListener>();
  const emit = (threadId: string, fields: Partial<RuntimeEvent>) => {
    const event = { provider: instance.driverKind, threadId, createdAt: new Date().toISOString(), eventId: newEventId(), ...fields } as RuntimeEvent;
    for (const listener of listeners) listener(event);
  };
  const finish = (threadId: string, active: Active, state: "completed" | "failed" | "cancelled" | "uncertain") => {
    if (running.get(threadId) !== active) return;
    running.delete(threadId);
    const activeMs = active.deadlines.close();
    clearTimeout(active.cleanup);
    active.permit.finish(state, activeMs);
  };
  const finishStopped = () => {
    for (const [id, active] of running) {
      const stopped = active.turnId !== undefined && !adapter.hasSession(id);
      finish(id, active, stopped ? "cancelled" : "uncertain");
    }
  };
  const observe = (event: RuntimeEvent) => {
    const active = running.get(event.threadId);
    if (!active) return;
    if (!active.turnId) {
      if (event.type === "turn.completed" || event.type === "request.opened" || event.type === "request.resolved") active.early.push(event);
      return;
    }
    if (event.turnId !== active.turnId) return;
    if (event.type === "turn.completed") {
      const stopUnverified = event.stopUnverified || (instance.driverKind === "codex" && adapter.hasSession(event.threadId));
      finish(event.threadId, active, stopUnverified ? "uncertain" : active.stopping ? "cancelled" : event.ok ? "completed" : "failed");
    } else if (event.type === "request.opened" && event.requestType === "permission" && event.requestId) {
      active.deadlines.open(event.requestId);
    } else if (event.type === "request.resolved" && event.requestId) {
      active.deadlines.resolve(event.requestId);
    }
  };
  const unsubscribe = adapter.onEvent(observe);

  const interrupt = async (threadId: string, turnId?: string) => {
    const laptop = remote.get(threadId);
    if (laptop) {
      if (turnId === undefined || turnId === laptop.id) laptop.cancel();
      return;
    }
    const controller = pending.get(threadId);
    if (controller && turnId === undefined) {
      controller.abort();
      return;
    }
    const active = running.get(threadId);
    if (!active) return adapter.interruptTurn(threadId, turnId);
    if (turnId !== undefined && turnId !== active.turnId) return;
    if (!active.stopping) {
      active.stopping = true;
      active.deadlines.close();
      active.cleanup = setTimeout(() => finish(threadId, active, "uncertain"), 30_000);
      active.cleanup.unref?.();
    }
    await adapter.interruptTurn(threadId, turnId);
  };

  const wrapped: ProviderAdapter = {
    ...adapter,
    onEvent(listener) {
      listeners.add(listener);
      const off = adapter.onEvent(listener);
      return () => { listeners.delete(listener); off(); };
    },
    async sendTurn(input) {
      const { threadId, botId } = input;
      if (pending.has(threadId) || running.has(threadId) || remote.has(threadId)) throw new Error("A task is already active in this thread");
      const controller = new AbortController();
      pending.set(threadId, controller);
      let waitingAt: number | undefined;
      const waiting = (position: number) => {
        waitingAt = Date.now();
        emit(threadId, { type: "turn.wait_started", resource: "execution", position });
      };
      const endWait = (acquired: boolean) => {
        if (waitingAt === undefined) return;
        emit(threadId, { type: "turn.wait_ended", resource: "execution", outcome: acquired ? "acquired" : "stopped", waitedMs: Date.now() - waitingAt });
        waitingAt = undefined;
      };
      const selectedModel = input.model ?? instance.models.default;
      const nativeSession = !replaysNatively(instance.driverKind);
      const oneShotText = nativeSession && !input.sessionReset && (input.resumeCursor != null || input.transcript?.length)
        ? input.recoveryText : input.text;
      const laptopInput = workerTextProvider(instance) && workerSelectedModel(instance, selectedModel) &&
        instance.isolatedChat && input.toolScope?.allow?.length === 0 &&
        oneShotText && (nativeSession || input.resumeCursor == null) && !input.variant && !input.guestConfined &&
        (!input.effort || workerEffortProvider(instance.driverKind) && adapter.capabilities.effortLevels?.includes(input.effort))
        ? workerInput.safeParse({
            kind: "chat", instanceId: instance.instanceId, driverKind: instance.driverKind, model: selectedModel,
            text: oneShotText, system: input.system, effort: input.effort,
            transcript: replaysNatively(instance.driverKind) ? input.transcript : undefined,
          }) : undefined;
      const images = laptopInput?.success && input.images?.length && instance.workerImages?.(laptopInput.data.model)
        ? laptopImages(ATTACHMENTS_DIR, input.images) : undefined;
      let permit: ExecutionPermit | undefined;
      try {
        permit = input.preparation?.take() ?? await admission.acquire({
          laptop: laptopInput?.success && (!input.images?.length || images) ? laptopInput.data : undefined, laptopImages: images, laptopDocuments: input.laptopDocuments,
          kind: "turn", threadId, signal: controller.signal, routine: hooks.routine(threadId),
          handoff: hooks.handoff?.(threadId),
          waiting,
        });
      } finally {
        pending.delete(threadId);
        endWait(!!permit);
      }
      if (permit.laptop) {
        const { id: turnId, laptop, desktop } = permit;
        let cancelled = false;
        const cancel = () => { cancelled = true; laptop.cancel(); };
        remote.set(threadId, { id: turnId, cancel, desktop });
        if (desktop) {
          const warning = () => {
            const message = serverLine(conversationLanguage(threadId), "server.execution.approval", { minutes: permit.policy.graceMinutes });
            emit(threadId, { type: "runtime.notice", message, turnId });
            hooks.notify(threadId, botId, message, "approval-grace");
          };
          const expire = (reason: "approval" | "limit") => {
            emit(threadId, { type: "runtime.notice", turnId, message: serverLine(conversationLanguage(threadId),
              reason === "approval" ? "server.execution.expired" : "server.execution.limit") });
            cancel();
          };
          if (desktop.offer.instanceId !== instance.instanceId || !desktop.prepare(input, permit,
            fields => emit(threadId, { ...fields, turnId }), warning, expire)) {
            cancel();
            permit.finish("cancelled");
            remote.delete(threadId);
            throw new TurnNotStartedError(newId(), "Desktop task changed before launch");
          }
        }
        if (!permit.current()) cancel();
        emit(threadId, { type: "turn.started", turnId });
        emit(threadId, { type: "session.started", sessionId: null, model: input.model, turnId });
        void laptop.result.then(({ status, text, usage }) => {
          remote.delete(threadId);
          const ok = status === "completed" && !cancelled;
          const tokens = usage && { input: usage.input ?? 0, output: usage.output ?? 0, cachedInput: usage.cachedInput };
          try {
            if (ok) emit(threadId, { type: "item.completed", itemType: "assistant_text", text, turnId });
            else if (!cancelled) emit(threadId, { type: "runtime.error", message: serverLine(conversationLanguage(threadId),
              status === "uncertain" ? "server.execution.lost" : "server.execution.failed"), turnId });
            permit.finish(status, desktop?.activeMs());
            emit(threadId, { type: "turn.completed", ok, turnId, cost: usage?.costUsd ?? null, usage: tokens });
          } catch { permit.finish("uncertain"); }
        });
        return { turnId };
      }
      if (!permit.current()) {
        permit.finish("cancelled");
        throw new TurnNotStartedError(newId(), "Task stopped before dispatch");
      }
      let blockedOnCard = false;
      let resume: ReturnType<ExecutionPermit["park"]> | undefined;
      const warning = () => {
        if (blockedOnCard && !resume && !active.stopping) {
          resume = active.permit.park(active.deadlines.activeMs());
          active.deadlines.setParked(true);
        }
        const message = serverLine(conversationLanguage(threadId), "server.execution.approval", { minutes: permit.policy.graceMinutes });
        emit(threadId, { type: "runtime.notice", message });
        hooks.notify(threadId, botId, message, "approval-grace");
      };
      const deadlines = new ApprovalDeadlines(threadId, permit.policy, warning, reason => {
        emit(threadId, { type: "runtime.notice", message: serverLine(conversationLanguage(threadId), reason === "approval" ? "server.execution.expired" : "server.execution.limit") });
        void interrupt(threadId).catch(() => finish(threadId, active, "uncertain"));
      }, permit.allowanceMs);
      permit.trackApprovals(() => deadlines.nextApproval());
      const active: Active = { permit, deadlines, stopping: false, early: [] };
      running.set(threadId, active);
      try {
        const result = await adapter.sendTurn({
          ...input,
          executionAllowed: () => !active.stopping && active.permit.current(),
          async waitForToolApproval(ask, signal) {
            let answer: boolean;
            blockedOnCard = true;
            try {
              answer = await ask();
            } finally {
              blockedOnCard = false;
            }
            if (resume) {
              const reacquire = resume;
              resume = undefined;
              let acquired = false;
              try {
                active.permit = await reacquire(signal, waiting);
                active.permit.trackApprovals(() => active.deadlines.nextApproval());
                acquired = true;
                active.deadlines.setParked(false);
              } finally {
                endWait(acquired);
              }
            }
            if (active.stopping || !active.permit.current() || signal.aborted) {
              throw new Error("Execution stopped before tool dispatch");
            }
            return answer;
          },
        });
        active.turnId = result.turnId;
        for (const event of active.early.splice(0)) {
          if (running.get(threadId) === active) observe(event);
        }
        if (active.stopping && running.get(threadId) === active) await interrupt(threadId, result.turnId);
        return result;
      } catch (error) {
        const stopUnverified = error instanceof UnverifiedStopError || (!(error instanceof TurnNotStartedError) && adapter.hasSession(threadId));
        finish(threadId, active, stopUnverified ? "uncertain" : "failed");
        throw error;
      }
    },
    hasSession: threadId => remote.has(threadId) || adapter.hasSession(threadId),
    interruptTurn: interrupt,
    respondToRequest(threadId, id, decision) {
      const desktop = remote.get(threadId)?.desktop;
      if (desktop) return Promise.resolve(desktop.answer(id, decision));
      const active = running.get(threadId);
      if (!active || active.stopping || !active.deadlines.accepts(id)) return Promise.resolve("unavailable");
      return adapter.respondToRequest(threadId, id, decision);
    },
    async stopAll() {
      for (const call of remote.values()) call.cancel();
      for (const controller of pending.values()) controller.abort();
      await adapter.stopAll();
      finishStopped();
    },
  };
  const warm = adapter.cacheKeepWarm;
  if (warm) wrapped.cacheKeepWarm = {
    ...warm,
    ping: (threadId, options) => admission.helper(() => warm.ping(threadId, options), options?.signal),
    ...(warm.compact ? { compact: (threadId, options) => admission.helper(() => warm.compact!(threadId, options), options.signal) } : {}),
  };
  const stopText = routeTextCalls(instance, admission);
  const review = instance.reviewPermission?.bind(instance);
  const dispose = instance.dispose.bind(instance);
  if (review) instance.reviewPermission = (prompt, signal) => admission.helper(() => review(prompt, signal), signal);
  instance.dispose = async () => {
    stopText();
    for (const call of remote.values()) call.cancel();
    for (const controller of pending.values()) controller.abort();
    await dispose();
    unsubscribe();
    finishStopped();
  };
  (instance as { adapter: ProviderAdapter }).adapter = wrapped;
  return instance;
}
