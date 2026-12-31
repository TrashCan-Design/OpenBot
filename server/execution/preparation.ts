import { newEventId, type ProviderInstance, type RuntimeEvent } from "../contracts.ts";
import type { ExecutionAdmission, ExecutionPermit } from "./admission.ts";
import type { ExecutionHooks } from "./provider.ts";

interface Setup {
  instance: ProviderInstance;
  desktop?: ExecutionPermit["desktop"];
  threadId: string;
  current(): boolean;
  publish(event: RuntimeEvent): void;
}

export class TurnPreparation {
  private permit?: ExecutionPermit;

  async reserve(admission: ExecutionAdmission, hooks: ExecutionHooks, setup: Setup) {
    const { instance, threadId, current, publish } = setup;
    const controller = new AbortController();
    const check = () => { if (!current()) controller.abort(); };
    check();
    const timer = setInterval(check, 500);
    timer.unref?.();
    const event = () => ({
      provider: instance.driverKind, providerInstanceId: instance.instanceId, threadId,
      eventId: newEventId(), createdAt: new Date().toISOString(), resource: "execution",
    });
    let since: number | undefined;
    try {
      this.permit = await admission.acquire({
        kind: "turn", threadId, desktop: setup.desktop, signal: controller.signal, routine: hooks.routine(threadId),
        handoff: hooks.handoff?.(threadId),
        waiting: position => {
          since = Date.now();
          publish({ ...event(), type: "turn.wait_started", position });
        },
      });
      check();
      this.assertCurrent();
    } catch (error) {
      this.release();
      throw error;
    } finally {
      clearInterval(timer);
      if (since !== undefined) publish({
        ...event(), type: "turn.wait_ended", outcome: this.permit ? "acquired" : "stopped", waitedMs: Date.now() - since,
      });
    }
  }

  get onLaptop() { return !!this.permit?.desktop; }

  assertCurrent() {
    if (!this.permit?.current()) throw new Error("Task stopped before computer or model startup");
  }

  take() {
    const permit = this.permit;
    this.permit = undefined;
    return permit;
  }

  release() {
    const permit = this.take();
    permit?.laptop?.cancel();
    permit?.finish("cancelled");
  }
}

export async function prepareTurn(admission: ExecutionAdmission, hooks: ExecutionHooks, setup: Setup) {
  const preparation = new TurnPreparation();
  await preparation.reserve(admission, hooks, setup);
  return preparation;
}
