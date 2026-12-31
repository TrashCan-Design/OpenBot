// An in-progress login belongs to the admin session that started it: never put its device code on global SSE.
import type { ProviderAuthenticationStart, ProviderInstance } from "./contracts.ts";

type LoginInstance = Pick<ProviderInstance, "instanceId" | "startAuthentication" | "getAuthentication" | "completeAuthentication" | "cancelAuthentication" | "signOut">;
type Flow = {
  instance: LoginInstance;
  owner: string;
  flowId: string | null;
  expiresAt: number;
  busy: boolean;
  revoked: boolean;
  pending: Set<Promise<void>>;
  retirementError?: { error: unknown };
  cleanup?: Promise<void>;
  cleanupFailed?: boolean;
};

const failure = (message: string, status: number) => Object.assign(new Error(message), { status });

export class ProviderAuthSessions {
  private readonly flows = new Map<string, Flow>();
  /** A sign-in to this AI finished: whatever waited on it being signed out may use it again. */
  private readonly signedIn: (instanceId: string) => void;

  constructor(options: { signedIn?: (instanceId: string) => void } = {}) {
    this.signedIn = options.signedIn ?? (() => {});
  }

  /** A sign-in under way, until it expires: one whose provider call never returns stops counting then too. */
  get active(): boolean {
    return [...this.flows.values()].some((flow) => flow.expiresAt > Date.now() && (flow.busy || !flow.revoked));
  }

  async start(instance: LoginInstance, owner: string): Promise<ProviderAuthenticationStart> {
    if (!instance.startAuthentication) throw failure("Account setup is unavailable for this provider.", 404);
    const existing = this.flows.get(instance.instanceId);
    if (existing && (existing.busy || existing.cleanup || (existing.owner !== owner && existing.expiresAt > Date.now()))) {
      throw failure("A sign-in is already in progress. Finish or cancel it in the browser that started it, or wait for it to expire.", 409);
    }
    const resuming = existing && existing.owner === owner && existing.expiresAt > Date.now() && !existing.revoked;
    const flow: Flow = resuming ? existing : { instance, owner, flowId: null, expiresAt: Date.now() + 15 * 60_000, busy: false, pending: new Set(), revoked: false };
    flow.busy = true;
    const settled = this.begin(flow);
    this.flows.set(instance.instanceId, flow);
    try {
      const result = await instance.startAuthentication();
      if (flow.revoked || this.flows.get(instance.instanceId) !== flow) {
        try { await instance.cancelAuthentication?.(); } catch (error) { flow.retirementError = { error }; throw error; }
        throw failure("Sign-in cancelled because the session or provider changed.", 409);
      }
      flow.flowId = result.flowId;
      const expiry = Date.parse(result.expiresAt ?? "");
      if (Number.isFinite(expiry)) flow.expiresAt = expiry;
      if (result.phase === "succeeded") {
        this.flows.delete(instance.instanceId);
        this.signedIn(instance.instanceId);
      }
      return result;
    } catch (error) {
      if ((!resuming || flow.revoked) && !flow.cleanup && this.flows.get(instance.instanceId) === flow) this.flows.delete(instance.instanceId);
      throw error;
    } finally {
      flow.busy = false;
      settled();
    }
  }

  private begin(flow: Flow): () => void {
    let resolve!: () => void;
    const done = new Promise<void>(settled => { resolve = settled; });
    flow.pending.add(done);
    return () => { flow.pending.delete(done); resolve(); };
  }

  private owned(instanceId: string, owner: string, flowId: string): Flow {
    const flow = this.flows.get(instanceId);
    if (!flowId || !flow || flow.revoked || flow.owner !== owner || flow.flowId !== flowId) {
      throw failure("This sign-in is no longer available in this browser. Start a new sign-in.", 404);
    }
    if (flow.busy) throw failure("The sign-in is still being updated. Try again shortly.", 409);
    return flow;
  }

  async status(instanceId: string, owner: string, flowId: string) {
    const flow = this.owned(instanceId, owner, flowId);
    if (!flow.instance.getAuthentication) throw failure("Sign-in status is unavailable for this provider.", 404);
    flow.busy = true;
    const settled = this.begin(flow);
    try {
      const status = await flow.instance.getAuthentication(flowId);
      if (flow.revoked || this.flows.get(instanceId) !== flow) throw failure("This sign-in session ended.", 404);
      if (status.phase !== "waiting") flow.expiresAt = 0;
      if (status.phase === "succeeded") this.signedIn(instanceId);
      return status;
    } finally { flow.busy = false; settled(); }
  }

  async complete(instanceId: string, owner: string, flowId: string, callbackUrl: string) {
    const flow = this.owned(instanceId, owner, flowId);
    if (!flow.instance.completeAuthentication) throw failure("This provider does not use a callback URL.", 400);
    flow.busy = true;
    const settled = this.begin(flow);
    try {
      await flow.instance.completeAuthentication(flowId, callbackUrl);
      if (flow.revoked || this.flows.get(instanceId) !== flow) throw failure("This sign-in session ended.", 409);
      if (this.flows.get(instanceId) === flow) this.flows.delete(instanceId);
      this.signedIn(instanceId);
    } finally { flow.busy = false; settled(); }
  }

  async cancel(instanceId: string, owner: string, flowId: string) {
    const flow = this.owned(instanceId, owner, flowId);
    flow.busy = true;
    const settled = this.begin(flow);
    try { await flow.instance.cancelAuthentication?.(); }
    finally { flow.busy = false; flow.expiresAt = 0; settled(); }
  }

  /** Never pulls a login another admin is completing, and no one may start one while the credential is being removed. */
  async signOut(instance: LoginInstance, owner: string): Promise<void> {
    if (!instance.signOut) throw failure("Sign-out is unavailable for this provider.", 404);
    const existing = this.flows.get(instance.instanceId);
    if (existing && (existing.busy || existing.cleanup || (existing.owner !== owner && existing.expiresAt > Date.now() && !existing.revoked))) {
      throw failure("A sign-in is in progress. Finish or cancel it in the browser that started it, or wait for it to expire.", 409);
    }
    const flow: Flow = { instance, owner, flowId: null, expiresAt: Date.now() + 60_000, busy: true, pending: new Set(), revoked: false };
    this.flows.set(instance.instanceId, flow);
    const settled = this.begin(flow);
    try {
      if (existing) await existing.instance.cancelAuthentication?.();
      await instance.signOut();
    } finally {
      if (!flow.cleanup && this.flows.get(instance.instanceId) === flow) this.flows.delete(instance.instanceId);
      settled();
    }
  }

  revokeOwner(owner: string): void {
    for (const [id, flow] of this.flows) {
      if (flow.owner !== owner) continue;
      flow.revoked = true;
      void this.clearInstance(id).catch(() => {});
    }
  }

  async clear(): Promise<void> {
    for (const flow of this.flows.values()) flow.revoked = true;
    await Promise.all([...this.flows.keys()].map(id => this.clearInstance(id)));
  }

  async clearInstance(instanceId: string): Promise<void> {
    const flow = this.flows.get(instanceId);
    if (!flow) return;
    flow.revoked = true;
    flow.busy = true;
    if (!flow.cleanup || flow.cleanupFailed) {
      flow.cleanupFailed = false;
      flow.retirementError = undefined;
      flow.cleanup = Promise.resolve().then(async () => {
        await flow.instance.cancelAuthentication?.();
        while (flow.pending.size) await Promise.all(flow.pending);
        if (flow.retirementError) throw flow.retirementError.error;
        if (this.flows.get(instanceId) === flow) this.flows.delete(instanceId);
      }).catch(error => { flow.cleanupFailed = true; throw error; });
    }
    await flow.cleanup;
  }
}
