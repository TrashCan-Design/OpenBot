import { TransportError, type BrowserSpawnSpec } from "../browser-runtime.ts";
import { explicitlySelectsChrome } from "../browser-dual-routing.ts";
import {
  getThreadBrowserState, recordQutebrowserOutcome, pendingBrowserFallbackNotice, recordBrowserFallbackDelivery,
  resolveIntelligentBackend, retainThreadBrowserState, sanitizeEnvForObscura,
} from "../browser-engine.ts";

export type DualBrowserBackend = "obscura" | "qutebrowser";
export interface DualBrowserContext { session: string; botId: string; threadId: string; dataDir: string }
export interface DualBrowserProvider {
  status?(): { obscura: { available: boolean; state?: "ready" | "cold" | "missing"; missing: string[] }; qutebrowser: { available: boolean; state?: "ready" | "cold" | "missing"; missing: string[] }; activeBackends: DualBrowserBackend[] };
  available(backend: DualBrowserBackend, context: DualBrowserContext): boolean;
  /** Pure plan/probes only: close every probe resource before returning or throwing. */
  resolve(backend: DualBrowserBackend, context: DualBrowserContext): Promise<BrowserSpawnSpec>;
  prepare(backend: DualBrowserBackend, context: DualBrowserContext, plannedSpec: BrowserSpawnSpec, current: () => void): Promise<void>;
  admit?(context: DualBrowserContext, current: () => void): Promise<void>;
  export(context: DualBrowserContext, current: () => void): Promise<void>;
  hydrate(context: DualBrowserContext, targetUrl: string, current: () => void): Promise<{ hydratedCookies: number; requiresEscalation?: true }>;
  teardown(context: DualBrowserContext, current: () => void): Promise<void>;
  purge?(context: DualBrowserContext, current: () => void): Promise<void>;
  purgeBot?(dataDir: string, botId: string, current: () => void): Promise<void>;
}
export class DualBrowserUnavailableError extends Error {
  readonly backend: DualBrowserBackend;
  readonly retryable: boolean;
  constructor(backend: DualBrowserBackend, message: string, retryable = true) { super(message); this.backend = backend; this.retryable = retryable; }
}

interface ActiveBrowser { context: DualBrowserContext; backend: DualBrowserBackend; spec: BrowserSpawnSpec }
export interface DualBrowserHostOptions {
  provider?: DualBrowserProvider;
  authority?(context: DualBrowserContext): () => void;
  transfer?(previous: DualBrowserContext, next: DualBrowserContext): () => void;
  notify?(threadId: string, message: string): void | Promise<void>;
  retire(session: string, spec: BrowserSpawnSpec, current: () => void): Promise<void>;
  closeViewers(session: string): void;
  withHydration?(session: string, run: () => Promise<boolean>): Promise<boolean>;
}

export function qutebrowserInfrastructureFailure(error: unknown): boolean {
  if (error instanceof DualBrowserUnavailableError) return error.backend === "qutebrowser" && error.retryable;
  if (!(error instanceof Error)) return false;
  return error instanceof TransportError || ["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "ENOENT", "EPIPE"].includes((error as NodeJS.ErrnoException).code ?? "");
}

export function createDualBrowserHost(options: DualBrowserHostOptions) {
  const active = new Map<string, ActiveBrowser>();
  const incomplete = new Map<string, DualBrowserContext>();
  const pending = new Map<string, Promise<void>>();
  const retirementAuthority = new Map<ActiveBrowser, () => void>();
  const locked = async <T>(session: string, run: () => Promise<T>): Promise<T> => {
    const previous = pending.get(session) ?? Promise.resolve();
    let release!: () => void;
    const mine = previous.then(() => new Promise<void>((resolve) => { release = resolve; }));
    pending.set(session, mine);
    await previous;
    await Promise.resolve();
    try { return await run(); }
    finally { release(); if (pending.get(session) === mine) pending.delete(session); }
  };
  const authority = (browser: ActiveBrowser, caller?: () => void) => {
    const live = retirementAuthority.get(browser) ?? options.authority?.(browser.context);
    return () => { caller?.(); live?.(); if (active.get(browser.context.session) !== browser) throw new Error("Browser physical generation changed."); };
  };
  const exportActive = async (browser: ActiveBrowser, caller?: () => void) => {
    const current = authority(browser, caller); current();
    if (browser.backend === "qutebrowser") await options.provider?.export(browser.context, current);
    current();
  };
  const closeActive = async (session: string, current?: () => void, force = false): Promise<void> => {
    current?.();
    const browser = active.get(session);
    if (!browser) return;
    const live = force ? () => { current?.(); if (active.get(session) !== browser) throw new Error("Browser retirement generation changed."); } : authority(browser, current);
    let failure: unknown;
    try { await exportActive(browser, current); }
    catch (error) { if (!force) throw error; failure = error; }
    live();
    try { await options.provider?.teardown(browser.context, live); }
    catch (error) { if (failure) throw new AggregateError([failure, error], `${failure instanceof Error ? failure.message : "Browser export failed"}; native physical cleanup failed.`); throw error; }
    if (active.get(session) === browser) active.delete(session);
    if (failure) throw failure;
  };
  const closeIncomplete = async (session: string, force = false): Promise<void> => {
    const context = incomplete.get(session);
    if (!context) return;
    const live = force ? undefined : options.authority?.(context);
    const current = () => { live?.(); if (incomplete.get(session) !== context) throw new Error("Browser preparation generation changed."); };
    current();
    await options.provider!.teardown(context, current);
    if (incomplete.get(session) === context) incomplete.delete(session);
  };
  async function notifyBeforeChrome(threadId: string, current: () => void) {
    const notice = pendingBrowserFallbackNotice(threadId);
    if (!notice) throw new Error("Browser fallback is no longer pending.");
    if (!options.notify) throw new Error("Chrome fallback requires a user-visible notification.");
    current();
    await options.notify(threadId, notice.message);
    current();
    return notice;
  }
  return {
    async prepare(context: DualBrowserContext, input: { promptText: string; watched: boolean; current(): void; chrome(): BrowserSpawnSpec }): Promise<BrowserSpawnSpec> {
      const releaseState = retainThreadBrowserState(context.threadId);
      try {
        return await locked(`thread:${context.threadId}`, () => locked(`session:${context.session}`, async () => {
          let transfer: (() => void) | undefined;
          const current = () => { input.current(); transfer?.(); };
          current();
          if (!options.provider && !explicitlySelectsChrome(input.promptText) && getThreadBrowserState(context.threadId)?.backend !== "chrome") {
            throw new DualBrowserUnavailableError("qutebrowser", "Dual browser runtime prerequisites have not been verified.");
          }
          const existing = active.get(context.session);
          if (!existing && active.size + incomplete.size >= 500 && !incomplete.has(context.session)) throw new Error("Close an idle dual browser before opening another authentication context.");
          if (existing && (existing.context.botId !== context.botId || existing.context.dataDir !== context.dataDir)) {
            throw new Error("This browser session is bound to another authentication context; close it before transferring ownership.");
          }
          if (existing && existing.context.threadId !== context.threadId) {
            transfer = options.transfer?.(existing.context, context);
            if (!transfer) throw new Error("This browser session is bound to another authentication context; retire the conversation before transferring ownership.");
            current();
          }
          const retirePrevious = async (spec: BrowserSpawnSpec) => {
            const previous = active.get(context.session);
            if (previous && transfer) retirementAuthority.set(previous, current);
            try {
              await options.retire(context.session, spec, current); current();
              if (active.has(context.session)) {
                options.closeViewers(context.session);
                await closeActive(context.session, current); current();
              }
            } finally { if (previous) retirementAuthority.delete(previous); }
          };
          await closeIncomplete(context.session);
          current();
          let backend = resolveIntelligentBackend({ threadId: context.threadId, promptText: input.promptText, hasActiveViewer: input.watched,
            obscuraAvailable: options.provider?.available("obscura", context) ?? false, quteAvailable: options.provider?.available("qutebrowser", context) ?? false });
          for (;;) {
            current();
            if (backend === "qutebrowser" && pendingBrowserFallbackNotice(context.threadId)) {
              const notice = await notifyBeforeChrome(context.threadId, current);
              current();
              backend = recordBrowserFallbackDelivery(context.threadId, notice);
            }
            if (backend === "chrome") {
              const spec = input.chrome();
              await retirePrevious(spec);
              return spec;
            }
            const previous = active.get(context.session);
            if (previous?.backend === backend && previous.context.threadId === context.threadId) {
              await options.provider?.admit?.(previous.context, current); current(); return previous.spec;
            }
            let spec: BrowserSpawnSpec;
            try {
              if (!options.provider) throw new DualBrowserUnavailableError(backend, `${backend} runtime prerequisites have not been verified.`);
              spec = await options.provider.resolve(backend, context);
              current();
            } catch (error) {
              current();
              if (backend === "obscura" && error instanceof DualBrowserUnavailableError && error.backend === "obscura") { backend = "qutebrowser"; continue; }
              if (backend !== "qutebrowser" || !qutebrowserInfrastructureFailure(error)) throw error;
              backend = recordQutebrowserOutcome(context.threadId, false);
              continue;
            }
            if (spec.env.AGENT_BROWSER_NAMESPACE !== backend || spec.env.AGENT_BROWSER_SESSION !== context.session) {
              throw new Error("The prepared browser does not match its authorized session and backend.");
            }
            if (backend === "obscura") spec = { ...spec, env: sanitizeEnvForObscura(spec.env) };
            await retirePrevious(spec);
            incomplete.set(context.session, { ...context });
            try {
              await options.provider!.prepare(backend, context, spec, current);
              current();
            } catch (error) {
              await closeIncomplete(context.session);
              current();
              if (backend === "obscura" && error instanceof DualBrowserUnavailableError && error.backend === "obscura") { backend = "qutebrowser"; continue; }
              if (backend !== "qutebrowser" || !qutebrowserInfrastructureFailure(error)) throw error;
              backend = recordQutebrowserOutcome(context.threadId, false);
              continue;
            }
            incomplete.delete(context.session);
            if (backend === "qutebrowser") recordQutebrowserOutcome(context.threadId, true);
            active.set(context.session, { context: { ...context }, backend, spec });
            return spec;
          }
        }));
      } finally { releaseState(); }
    },
    context: (session: string) => active.get(session)?.context,
    spec: (session: string) => active.get(session)?.spec,
    outcome(session: string, error?: unknown) {
      const browser = active.get(session);
      if (browser?.backend !== "qutebrowser") return;
      if (error === undefined || qutebrowserInfrastructureFailure(error)) recordQutebrowserOutcome(browser.context.threadId, error === undefined);
    },
    async hydrate(session: string, targetUrl: string, caller: { botId: string; threadId: string; current(): void }): Promise<boolean> {
      const expected = active.get(session);
      return locked(`session:${session}`, async () => {
        caller.current();
        const browser = active.get(session);
        if (browser !== expected || browser && (browser.context.botId !== caller.botId || browser.context.threadId !== caller.threadId)) throw new Error("Browser authentication context changed before hydration.");
        if (!browser || browser.backend !== "obscura" || !options.provider) return false;
        const hydrate = async () => {
          caller.current();
          const result = await options.provider!.hydrate(browser.context, targetUrl, authority(browser, caller.current));
          caller.current();
          return result.requiresEscalation === true;
        };
        return options.withHydration ? options.withHydration(session, hydrate) : hydrate();
      });
    },
    async exportSession(session: string): Promise<void> {
      const browser = active.get(session); if (browser) await exportActive(browser);
    },
    async exportThread(threadId: string): Promise<void> {
      for (const [session, browser] of active) if (browser.context.threadId === threadId) {
        const current = authority(browser);
        await locked(`session:${session}`, async () => { current(); await exportActive(browser, current); });
      }
    },
    async exportBot(botId: string, authorized: (threadId: string) => boolean): Promise<void> {
      for (const [session, browser] of active) if (browser.context.botId === botId) {
        const current = authority(browser, () => { if (!authorized(browser.context.threadId)) throw new Error("Browser export authorization expired."); });
        if (authorized(browser.context.threadId)) await locked(`session:${session}`, async () => { current(); await exportActive(browser, current); });
      }
    },
    retireSession: (session: string, current?: () => void) => closeActive(session, current),
    closeSession: (session: string, caller?: () => void) => {
      caller?.();
      const browser = active.get(session), current = browser && authority(browser, caller);
      return locked(`session:${session}`, async () => { current?.(); if (active.get(session) !== browser) throw new Error("Browser close generation changed."); await closeActive(session, current); });
    },
    restartSession: (session: string, caller: () => void) => {
      caller(); const browser = active.get(session);
      return locked(`session:${session}`, async () => { caller(); if (active.get(session) !== browser) throw new Error("Browser restart generation changed."); await closeActive(session, caller, true); });
    },
    purgeSession: (session: string, caller?: () => void, recipient?: DualBrowserContext) => {
      caller?.();
      const browser = active.get(session), preparing = incomplete.get(session), context = recipient ?? browser?.context ?? preparing;
      return locked(`session:${session}`, async () => {
        const current = () => { caller?.(); if (active.get(session) !== browser || incomplete.get(session) !== preparing) throw new Error("Browser purge generation changed."); };
        current(); if (!context) return;
        if (context.session !== session) throw new Error("Native browser purge recipient changed.");
        const ownsActive = browser?.context.botId === context.botId && browser.context.dataDir === context.dataDir;
        const ownsPreparing = preparing?.botId === context.botId && preparing.dataDir === context.dataDir;
        if (ownsActive) options.closeViewers(session);
        if (!options.provider?.purge) throw new Error("Native browser purge authority is unavailable.");
        await options.provider.purge(context, current); current();
        if (ownsActive) active.delete(session);
        if (ownsPreparing) incomplete.delete(session);
      });
    },
    async purgeBot(botId: string, current: () => void): Promise<void> {
      for (const [session, browser] of active) if (browser.context.botId === botId) { current(); await this.purgeSession(session, current); current(); }
      for (const [session, context] of incomplete) if (context.botId === botId) { current(); await this.purgeSession(session, current); current(); }
    },
    async closeAll(): Promise<void> {
      await Promise.all([...new Set([...active.keys(), ...incomplete.keys()])].map((session) => locked(`session:${session}`, async () => {
        await closeIncomplete(session, true);
        await closeActive(session, undefined, true);
      })));
    },
    state: getThreadBrowserState,
  };
}
