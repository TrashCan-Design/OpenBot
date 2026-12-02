import { TransportError, type BrowserSpawnSpec } from "../browser-runtime.ts";
import { explicitlySelectsChrome } from "../browser-dual-routing.ts";
import {
  consumeBrowserFallbackNotice, getThreadBrowserState, recordQutebrowserOutcome,
  resolveIntelligentBackend, retainThreadBrowserState, sanitizeEnvForObscura,
} from "../browser-engine.ts";

export type DualBrowserBackend = "obscura" | "qutebrowser";
export interface DualBrowserContext { session: string; botId: string; threadId: string; dataDir: string }
export interface DualBrowserProvider {
  available(backend: DualBrowserBackend, context: DualBrowserContext): boolean;
  /** Pure plan/probes only: close every probe resource before returning or throwing. */
  resolve(backend: DualBrowserBackend, context: DualBrowserContext): Promise<BrowserSpawnSpec>;
  prepare(backend: DualBrowserBackend, context: DualBrowserContext, plannedSpec: BrowserSpawnSpec): Promise<void>;
  export(context: DualBrowserContext): Promise<void>;
  hydrate(context: DualBrowserContext, targetUrl: string): Promise<{ hydratedCookies: number; requiresEscalation?: true }>;
  teardown(context: DualBrowserContext): Promise<void>;
}
export class DualBrowserUnavailableError extends Error {
  readonly backend: DualBrowserBackend;
  constructor(backend: DualBrowserBackend, message: string) { super(message); this.backend = backend; }
}

interface ActiveBrowser { context: DualBrowserContext; backend: DualBrowserBackend; spec: BrowserSpawnSpec }
export interface DualBrowserHostOptions {
  provider?: DualBrowserProvider;
  notify?(threadId: string, message: string): void | Promise<void>;
  retire(session: string, spec: BrowserSpawnSpec, current: () => void): Promise<void>;
  closeViewers(session: string): void;
  withHydration?(session: string, run: () => Promise<boolean>): Promise<boolean>;
}

export function qutebrowserInfrastructureFailure(error: unknown): boolean {
  if (error instanceof DualBrowserUnavailableError) return error.backend === "qutebrowser";
  if (!(error instanceof Error)) return false;
  return error instanceof TransportError || ["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "ENOENT", "EPIPE"].includes((error as NodeJS.ErrnoException).code ?? "");
}

export function createDualBrowserHost(options: DualBrowserHostOptions) {
  const active = new Map<string, ActiveBrowser>();
  const incomplete = new Map<string, DualBrowserContext>();
  const pending = new Map<string, Promise<void>>();
  const notices = new Map<string, { message: string; delivered: boolean; at: number }>();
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
  const exportActive = async (browser: ActiveBrowser) => {
    if (browser.backend === "qutebrowser") await options.provider?.export(browser.context);
  };
  const closeActive = async (session: string, current?: () => void): Promise<void> => {
    current?.();
    const browser = active.get(session);
    if (!browser) return;
    await exportActive(browser);
    current?.();
    await options.provider?.teardown(browser.context);
    if (active.get(session) === browser) active.delete(session);
  };
  const closeIncomplete = async (session: string): Promise<void> => {
    const context = incomplete.get(session);
    if (!context) return;
    await options.provider!.teardown(context);
    if (incomplete.get(session) === context) incomplete.delete(session);
  };
  async function notifyBeforeChrome(threadId: string, current: () => void): Promise<void> {
    const now = Date.now();
    for (const [id, value] of notices) if (now - value.at >= 24 * 60 * 60_000) notices.delete(id);
    const state = getThreadBrowserState(threadId), previous = notices.get(threadId);
    const notice = previous?.message ?? consumeBrowserFallbackNotice(threadId) ?? (state && state.quteFailures >= 3
      ? "Qutebrowser failed three infrastructure attempts. Continuing with Chrome; browser references have been reset." : null);
    if (!notice || previous?.delivered) return;
    if (!notices.has(threadId) && notices.size >= 500) notices.delete(notices.keys().next().value!);
    notices.set(threadId, { message: notice, delivered: false, at: now });
    if (!options.notify) throw new Error("Chrome fallback requires a user-visible notification.");
    current();
    await options.notify(threadId, notice);
    current();
    notices.set(threadId, { message: notice, delivered: true, at: Date.now() });
  }
  return {
    async prepare(context: DualBrowserContext, input: { promptText: string; watched: boolean; current(): void; chrome(): BrowserSpawnSpec }): Promise<BrowserSpawnSpec> {
      const releaseState = retainThreadBrowserState(context.threadId);
      try {
        return await locked(`thread:${context.threadId}`, () => locked(`session:${context.session}`, async () => {
          input.current();
          if (!options.provider && !explicitlySelectsChrome(input.promptText) && getThreadBrowserState(context.threadId)?.backend !== "chrome") {
            throw new DualBrowserUnavailableError("qutebrowser", "Dual browser runtime prerequisites have not been verified.");
          }
          const existing = active.get(context.session);
          if (!existing && active.size + incomplete.size >= 500 && !incomplete.has(context.session)) throw new Error("Close an idle dual browser before opening another authentication context.");
          if (existing && (existing.context.botId !== context.botId || existing.context.threadId !== context.threadId || existing.context.dataDir !== context.dataDir)) {
            throw new Error("This browser session is bound to another authentication context; close it before transferring ownership.");
          }
          await closeIncomplete(context.session);
          input.current();
          let backend = resolveIntelligentBackend({ threadId: context.threadId, promptText: input.promptText, hasActiveViewer: input.watched,
            obscuraAvailable: options.provider?.available("obscura", context) ?? false, quteAvailable: options.provider?.available("qutebrowser", context) ?? false });
          for (;;) {
            input.current();
            if (backend === "chrome") {
              await notifyBeforeChrome(context.threadId, input.current);
              const spec = input.chrome();
              await options.retire(context.session, spec, input.current);
              input.current();
              const previous = active.get(context.session);
              if (previous) { await closeActive(context.session, input.current); input.current(); }
              return spec;
            }
            const previous = active.get(context.session);
            if (previous?.backend === backend) return previous.spec;
            let spec: BrowserSpawnSpec;
            try {
              if (!options.provider) throw new DualBrowserUnavailableError(backend, `${backend} runtime prerequisites have not been verified.`);
              spec = await options.provider.resolve(backend, context);
              input.current();
            } catch (error) {
              input.current();
              if (backend === "obscura" && error instanceof DualBrowserUnavailableError && error.backend === "obscura") { backend = "qutebrowser"; continue; }
              if (backend !== "qutebrowser" || !qutebrowserInfrastructureFailure(error)) throw error;
              backend = recordQutebrowserOutcome(context.threadId, false);
              continue;
            }
            if (spec.env.AGENT_BROWSER_NAMESPACE !== backend || spec.env.AGENT_BROWSER_SESSION !== context.session) {
              throw new Error("The prepared browser does not match its authorized session and backend.");
            }
            if (backend === "obscura") spec = { ...spec, env: sanitizeEnvForObscura(spec.env) };
            await options.retire(context.session, spec, input.current);
            input.current();
            if (active.has(context.session)) {
              options.closeViewers(context.session);
              await closeActive(context.session, input.current);
              input.current();
            }
            incomplete.set(context.session, { ...context });
            try {
              await options.provider!.prepare(backend, context, spec);
              input.current();
            } catch (error) {
              await closeIncomplete(context.session);
              input.current();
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
          const result = await options.provider!.hydrate(browser.context, targetUrl);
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
        await locked(`session:${session}`, async () => { const current = active.get(session); if (current === browser) await exportActive(browser); });
      }
    },
    async exportBot(botId: string, authorized: (threadId: string) => boolean): Promise<void> {
      for (const [session, browser] of active) if (browser.context.botId === botId) {
        await locked(`session:${session}`, async () => { if (active.get(session) === browser && authorized(browser.context.threadId)) await exportActive(browser); });
      }
    },
    retireSession: (session: string, current?: () => void) => closeActive(session, current),
    closeSession: (session: string) => locked(`session:${session}`, () => closeActive(session)),
    async closeAll(): Promise<void> {
      await Promise.all([...new Set([...active.keys(), ...incomplete.keys()])].map((session) => locked(`session:${session}`, async () => {
        await closeIncomplete(session);
        await closeActive(session);
      })));
    },
    state: getThreadBrowserState,
  };
}
