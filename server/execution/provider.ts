import { newEventId, newId, TurnNotStartedError, type ProviderAdapter, type ProviderInstance, type RuntimeEvent, type RuntimeEventListener } from "../contracts.ts";
import type { RoutineExecution } from "../../shared/execution-policy.ts";
import type { ExecutionAdmission, ExecutionPermit } from "./admission.ts";
import { ApprovalDeadlines } from "./approval-deadline.ts";

export interface ExecutionHooks {
  routine(threadId: string): { id?: string; createdAt?: number; timeoutMinutes?: number; execution?: RoutineExecution } | undefined;
  notify(threadId: string, botId: string | undefined, message: string): void;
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
  const listeners = new Set<RuntimeEventListener>();
  const emit = (threadId: string, fields: Partial<RuntimeEvent>) => {
    const event = { provider: instance.driverKind, threadId, createdAt: new Date().toISOString(), eventId: newEventId(), ...fields } as RuntimeEvent;
    for (const listener of listeners) listener(event);
  };
  const finish = (threadId: string, active: Active, state: "completed" | "failed" | "cancelled" | "uncertain") => {
    if (running.get(threadId) !== active) return;
    running.delete(threadId);
    active.deadlines.close();
    clearTimeout(active.cleanup);
    active.permit.finish(state);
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
      const stillRunning = instance.driverKind === "codex" && adapter.hasSession(event.threadId);
      finish(event.threadId, active, stillRunning ? "uncertain" : active.stopping ? "cancelled" : event.ok ? "completed" : "failed");
    } else if (event.type === "request.opened" && event.requestType === "permission" && event.requestId) {
      active.deadlines.open(event.requestId);
    } else if (event.type === "request.resolved" && event.requestId) {
      active.deadlines.resolve(event.requestId);
    }
  };
  const unsubscribe = adapter.onEvent(observe);

  const interrupt = async (threadId: string, turnId?: string) => {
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
      if (pending.has(threadId) || running.has(threadId)) throw new Error("A task is already active in this thread");
      const controller = new AbortController();
      pending.set(threadId, controller);
      let waitingAt: number | undefined;
      const endWait = (acquired: boolean) => {
        if (waitingAt === undefined) return;
        emit(threadId, { type: "turn.wait_ended", resource: "execution", outcome: acquired ? "acquired" : "stopped", waitedMs: Date.now() - waitingAt });
        waitingAt = undefined;
      };
      let permit: ExecutionPermit | undefined;
      try {
        permit = await admission.acquire({
          kind: "turn", signal: controller.signal, routine: hooks.routine(threadId),
          waiting: position => {
            waitingAt = Date.now();
            emit(threadId, { type: "turn.wait_started", resource: "execution", position });
          },
        });
      } finally {
        pending.delete(threadId);
        endWait(!!permit);
      }
      if (!permit.current()) {
        permit.finish("cancelled");
        throw new TurnNotStartedError(newId(), "Task stopped before dispatch");
      }
      let blockedOnCard = false;
      let resume: ReturnType<ExecutionPermit["park"]> | undefined;
      const warning = () => {
        if (blockedOnCard && !resume && !active.stopping) {
          resume = active.permit.park();
          active.deadlines.setParked(true);
        }
        const message = `This task is still waiting for approval. It will stop in ${permit.policy.graceMinutes} min if you do not respond.`;
        emit(threadId, { type: "runtime.notice", message });
        hooks.notify(threadId, botId, message);
      };
      const deadlines = new ApprovalDeadlines(threadId, permit.policy, warning, reason => {
        emit(threadId, { type: "runtime.notice", message: reason === "approval" ? "The approval expired. Stopping the task." : "The task reached its time limit." });
        void interrupt(threadId).catch(() => finish(threadId, active, "uncertain"));
      });
      const active: Active = { permit, deadlines, stopping: false, early: [] };
      running.set(threadId, active);
      try {
        const result = await adapter.sendTurn({
          ...input,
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
                active.permit = await reacquire(signal);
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
        finish(threadId, active, error instanceof TurnNotStartedError || !adapter.hasSession(threadId) ? "failed" : "uncertain");
        throw error;
      }
    },
    interruptTurn: interrupt,
    respondToRequest(threadId, id, decision) {
      const active = running.get(threadId);
      if (!active || active.stopping || !active.deadlines.accepts(id)) return Promise.resolve("unavailable");
      return adapter.respondToRequest(threadId, id, decision);
    },
    async stopAll() {
      for (const controller of pending.values()) controller.abort();
      await adapter.stopAll();
      for (const [id, active] of running) finish(id, active, adapter.hasSession(id) ? "uncertain" : "cancelled");
    },
  };
  const warm = adapter.cacheKeepWarm;
  if (warm) wrapped.cacheKeepWarm = {
    ...warm,
    ping: (threadId, options) => admission.helper(() => warm.ping(threadId, options), options?.signal),
    ...(warm.compact ? { compact: (threadId, options) => admission.helper(() => warm.compact!(threadId, options), options.signal) } : {}),
  };
  const generate = instance.generateText?.bind(instance);
  const isolated = instance.isolatedText?.bind(instance);
  const memory = instance.generateMemoryText?.bind(instance);
  const review = instance.reviewPermission?.bind(instance);
  const dispose = instance.dispose.bind(instance);
  if (generate) instance.generateText = (prompt, options) => admission.helper(() => generate(prompt, options), options?.signal);
  if (isolated) instance.isolatedText = (prompt, options) => admission.helper(() => isolated(prompt, options), options.signal);
  if (memory) instance.generateMemoryText = (prompt, options) => admission.helper(() => memory(prompt, options), options?.signal);
  if (review) instance.reviewPermission = (prompt, signal) => admission.helper(() => review(prompt, signal), signal);
  instance.dispose = async () => {
    for (const controller of pending.values()) controller.abort();
    await dispose();
    unsubscribe();
    for (const [id, active] of running) finish(id, active, "cancelled");
  };
  (instance as { adapter: ProviderAdapter }).adapter = wrapped;
  return instance;
}
