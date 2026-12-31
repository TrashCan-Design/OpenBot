// The bots' browser as the server hosts it: the engine's runtime and live view, which session a bot's browser is, and
// the integration a turn mounts. browserEngine.engine picks agent-browser (the default) or the new Chrome engine; a
// person's own Chrome (My Chrome) stays on agent-browser either way.
import { trajectorySink } from "../trajectories/capture.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { Audience } from "../audience.ts";
import type { CloudLendingRefusal } from "../cloud-lending.ts";
import type { AppConfig } from "../config.ts";
import { browserEngineAttachCdpUrl, browserProfilePartitionId, browserProfilePartitionTarget, builtInBrowserEnabled, DATA_DIR } from "../config.ts";
import { BrowserRuntime, TransportError, attachesToChrome, browserRuntimeEnv, formatBrowserTiming, type BrowserLifecycleActor } from "../browser-runtime.ts";
import { RelayTimeout, relay, relayCommand, relayInput } from "../browser-relay.ts";
import { browserSteps } from "../browser-steps.ts";
import { BrowserLive } from "../browser-live.ts";
import { browserEgress, type EgressSetup } from "../browser/egress/registry.ts";
import {
  agentBrowserIntegration,
  BUILT_IN_BROWSER_SYSTEM_PROMPT,
  browserDaemonFile,
  browserEngineEncryptionKey,
  prepareBrowserSessionState,
  clearBrowserSessionState,
  closeBrowserSession,
  browserEngineStatus,
  inRunningBrowser,
  browserSessionId, isTemporaryBrowserSession, browserProfileDirectory,
  noteBrowserEngineUnavailable,
  setBrowserViewport, recordQutebrowserOutcome, getThreadBrowserState,
} from "../browser-engine.ts";
import { BrowserSweep, browserIdleMs, type BrowserCleanupWireRequest } from "../browser-lifecycle-cleanup.ts";
import { AudienceBrowsers, audienceBrowserSuffix } from "../browser/audience.ts";
import type { BrowserSitesTarget } from "../browser-sites.ts";
import { namedUploadPaths } from "../browser-upload.ts";
import type { BrowserSitesRef } from "../routes/browser-sites.ts";
import { chromeLauncher } from "../browser/chrome/launcher.ts";
import { LAUNCHER_SECCOMP_FD, type LauncherBox } from "../browser/chrome/wrapper.ts";
import type { HostKind } from "../browser/chrome/flags.ts";
import { browserEngineKind, type BrowserEngineKind } from "../browser/config.ts";
import { ChromeEngine, chromeTarget, LiveRouter, profileKey, RuntimeRouter } from "../browser/engines.ts";
import { CHROME_BROWSER_SYSTEM_PROMPT } from "../browser/prompt.ts";
import { passkeyAnnotation } from "../browser/passkey-notice.ts";
import { LentChromeDoors, lentChromeGuidance, type ChromeLender } from "../browser/lent-chrome.ts";
import type { ChromeRoute } from "../device-links.ts";
import type { EngineBrowsers } from "../engine-memory.ts";
import { createBrowserReclaim } from "./browser-reclaim.ts";
import { createDualBrowserHost, type DualBrowserProvider, type DualBrowserContext } from "./dual-browser.ts";
import { launchSettingsKey } from "../browser-launch-key.ts";
import { NativeBrowserEscalationError } from "../browser/obscura.ts";
import { qutebrowserRuntimeSpec } from "./native-browser.ts";
import { deleteBrowserAuthVault, browserAuthVaultBotDirectory } from "../browser/auth-vault.ts";
import { dualBrowserSpec, explicitlySelectsChrome, explicitlySelectsFirefox } from "../browser-dual-routing.ts";
import { browserRecipientDataDir, browserRoutingKey } from "../browser-profile-scope.ts";
export { createNativeBrowserProvider, provisionNativeProfileGuest } from "./native-browser.ts";
export { createNativeDesktopAdmission, personHoldsDesktopSeat } from "./native-browser-admission.ts";
export { DualBrowserUnavailableError, type DualBrowserProvider, type DualBrowserContext, type DualBrowserBackend } from "./dual-browser.ts";
import { augmentedPath } from "../env-path.ts";
import { harnessMcpTokenEnv } from "../harness-mcp-token.ts";
import type { FillLoginDeps } from "../login-fill.ts";
import { AGENTS_NODE_FLAG, SPAWNED_PROXIES } from "../proxy-paths.ts";
import type { Store } from "../store.ts";
import type { TurnOwner, TurnResources } from "../turn-resources.ts";

export interface BrowserHostDeps {
  cfg: AppConfig;
  dualBrowser?: DualBrowserProvider;
  notifyBrowserFallback?(threadId: string, message: string): void | Promise<void>;
  claimBrowser?(owner: TurnOwner, session: string): boolean;
  authorizeBrowserThread?(botId: string, threadId: string): boolean;
  isWatched?(botId: string, session: string): boolean;
  /** The store is built after this host, so it is read when used. */
  store(): Pick<Store, "bots" | "bot" | "botByThread">;
  turnResources: Pick<TurnResources, "free" | "holder" | "onClaim">;
  activeInternalGenerationByThread: ReadonlyMap<string, string>;
  mintInternalCapability(capability: {
    botId: string; threadId: string; generation: string; browserSession: string; kind: "browser"; obscuraOnly?: boolean;
    depth: number; skillAuthoring: boolean; createdBots: number; openedThreads: number;
  }): string;
  DESKTOP_MANAGED: boolean;
  CLOUD_HOME: unknown;
  PORT: number;
  /** A Cloud home's way out through the person's own lent computer. */
  device?: EgressSetup["device"];
  /** Why a turn may not use the person's lent computer (cloud-lending.ts plus the memory check), or null when it may.
   * Without it, no browser a turn holds may. */
  lendRefusal?(turn: TurnOwner): LendRefusal | null;
  /** My Cloud's way to the person's own Chrome on the computer that lends it, and which computer that is. */
  lentChrome?: { route(): ChromeRoute | null; lender(): ChromeLender | null };
  /** The engine memory guard, told which browsers each thread's turn starts or holds. */
  engineMemory?: { useBrowsers(browsers: EngineBrowsers): void };
  /** Whose browser a conversation's turns use on a Team Cloud: the member's, the group chat's or the team's. Every
   * browser is the bot's own without it. */
  audienceOf?(threadId: string): Audience;
  /** The box every Chrome of the bots' browsers runs in (a Team Cloud's), or none. */
  browserBox?(seccompFd: number, ro: readonly string[]): LauncherBox | null;
}

/** The lent computer's connection for a browser's pages, under the rule for everything it lends: only while the last
 * turn to hold that browser may use the lent computer. A browser no turn has held is the person's own. */
function lentDevice(device: NonNullable<EgressSetup["device"]>, holder: (session: string) => TurnOwner | undefined, mayLend: (turn: TurnOwner) => boolean) {
  const lends = new Map<string, boolean>();
  return (session: string) => {
    const turn = holder(session);
    if (turn) lends.set(session, mayLend(turn));
    return lends.get(session) === false ? null : device(session);
  };
}

type Spec = { command: string; args?: readonly string[]; env: Record<string, string> };
function completeSpec(spec: { command: string; args?: readonly string[]; env: Record<string, string | undefined> }) {
  return { command: spec.command, args: [...(spec.args ?? [])], env: Object.fromEntries(Object.entries(spec.env).flatMap(([name, value]) => value === undefined ? [] : [[name, value]])) };
}
type LendRefusal = CloudLendingRefusal | "memory-changed";
const BOT_SESSION = /^bot-[A-Za-z0-9_.-]+$/;

export function createBrowserHost(deps: BrowserHostDeps) {
  const { cfg, turnResources, activeInternalGenerationByThread, mintInternalCapability, DESKTOP_MANAGED, CLOUD_HOME, PORT } = deps;
  const store: Pick<Store, "bots" | "bot" | "botByThread"> = { get bots() { return deps.store().bots; }, bot: (id: string) => deps.store().bot(id),
    botByThread: (threadId: string) => deps.store().botByThread(threadId) };

  const agentBrowserRuntime = new BrowserRuntime({
    closeBrowser: async (session, spec, current, actor) => {
      if (dualBrowserSpec(spec)) {
        await dualBrowsers.retireSession(session, current, actor); usedBrowserSessions.delete(session); return true;
      }
      return closeBrowserSession(spec.command, browserRuntimeEnv({ ...spec.env, AGENT_BROWSER_SESSION: session }));
    },
    applyViewport: async (spec, size) => {
      if (spec.env.AGENT_BROWSER_NAMESPACE === "obscura") return true;
      const native = spec.env.AGENT_BROWSER_NAMESPACE === "qutebrowser";
      const actual = native ? qutebrowserRuntimeSpec(spec) : spec;
      if (!actual) throw new Error("The native viewport generation is unavailable.");
      const result = await setBrowserViewport(actual.command, actual.env, size);
      if (native && !qutebrowserRuntimeSpec(spec)) throw new Error("The native viewport generation changed.");
      return result;
    },
    launch: chromeLauncher,
    relayCommand: async (spec, session, command, timeoutMs, caller) => {
      const current = () => { caller?.(); if (spec.env.AGENT_BROWSER_NAMESPACE === "qutebrowser" && !qutebrowserRuntimeSpec(spec)) throw new Error("Native relay generation changed."); };
      current();
      if (spec.env.AGENT_BROWSER_NAMESPACE === "obscura") throw new NativeBrowserEscalationError();
      const actual = spec.env.AGENT_BROWSER_NAMESPACE === "qutebrowser" ? qutebrowserRuntimeSpec(spec) : spec;
      if (!actual) throw new Error("Native relay generation is unavailable.");
      try { const result = await relayCommand(actual, actual.env.AGENT_BROWSER_SESSION ?? session, command, timeoutMs, current); current(); return result; }
      catch (error) { throw error instanceof RelayTimeout ? new TransportError(error.message) : error; }
    },
    steps: browserSteps,
    onTiming: process.env.OMB_BROWSER_TIMING === "1" ? (timing) => console.info(formatBrowserTiming(timing)) : undefined,
  });
  const browserBox = deps.browserBox;
  const boxed = Boolean(browserBox?.(LAUNCHER_SECCOMP_FD, []));
  if (browserBox) chromeLauncher.boxWith(() => browserBox(LAUNCHER_SECCOMP_FD, []));
  const agentBrowserLive = new BrowserLive({ runtime: agentBrowserRuntime, devTools: {
    url: (port) => relay(port, { action: "cdp_url" }, { timeoutMs: 5_000, maxBytes: 65_536 }).then((answer) => answer.data?.cdpUrl),
  } });
  const host: HostKind = DESKTOP_MANAGED ? "desktop" : CLOUD_HOME || existsSync("/.dockerenv") ? "container" : "server";
  const idleMs = () => browserIdleMs(cfg, { cloudHome: Boolean(CLOUD_HOME) });
  const chromeEngine = new ChromeEngine({
    dataDir: DATA_DIR,
    host,
    egressPort: (key) => browserEgress.open(key),
    egressNotice: (key) => browserEgress.takeNotice(key),
    idleMs,
    onClosing: target => {
      const previous = usedBrowserSessions.get(target.session);
      if (!previous || chromeTarget(target.session, previous)?.key !== target.key) return;
      return () => { if (usedBrowserSessions.get(target.session) === previous) usedBrowserSessions.delete(target.session); };
    },
    onStarted: target => {
      if (!usedBrowserSessions.has(target.session)) usedBrowserSessions.set(target.session, chromeEngine.spec(target.session, target.key));
    },
    log: (line) => console.warn(line),
  });
  const lendRefusal = deps.lendRefusal ?? ((): LendRefusal => "unproven");
  const mayLend = (turn: TurnOwner) => lendRefusal(turn) === null;
  const lentChrome = deps.lentChrome;
  const chromeRefusals = new Map<string, LendRefusal | null>();
  /** lentDevice's rule for the lent Chrome: the last holder's verdict, and a browser no turn has held is the person's own. */
  function chromeRefusal(session: string): LendRefusal | null {
    const turn = turnResources.holder(`browser:${session}`);
    if (turn) chromeRefusals.set(session, lendRefusal(turn));
    return chromeRefusals.get(session) ?? null;
  }
  const lentChromeAllowed = (session: string) => chromeRefusal(session) === null;
  /** A new conversation can't undo a memory change, so that refusal points to Memory instead. */
  const refusedAs = (session: string) => (chromeRefusals.get(session) === "memory-changed" ? "memory-changed" : "not-allowed");
  // The desktop's idle time, not a Cloud home's shorter one: each reconnect may make Chrome ask the person to Allow again.
  const doors = lentChrome ? new LentChromeDoors({ route: () => lentChrome.route(), allowed: lentChromeAllowed, idleMs: () => browserIdleMs(cfg, { cloudHome: false }) }) : undefined;
  const doorUrls = new Map<string, string>();
  const leftovers = new Map<string, Promise<void>>();
  async function lentChromeDoor(session: string): Promise<string | undefined> {
    if (!doors) return undefined;
    // A browser already running when this server first opens the session's door was told another address: an earlier
    // server's door, gone after a restart, or none. An attached browser is never swept or idle-closed, so it is closed
    // before anything uses the new door.
    if (!doors.owns(session)) leftovers.set(session, closeLeftover(session));
    const url = await doors.door(session);
    await leftovers.get(session);
    doorUrls.set(session, url);
    return url;
  }
  async function closeLeftover(session: string): Promise<void> {
    const engine = browserEngineStatus();
    if (engine.kind !== "ready" || !browserRunning(session, undefined)) return;
    const closed = await closeBrowserSession(engine.binaryPath, browserRuntimeEnv({ AGENT_BROWSER_SESSION: session })).catch(() => false);
    if (!closed) console.warn(`browser ${session}: could not close the browser left running before its door to your Chrome opened`);
  }
  /** A profile switched back to the built-in browser keeps its session name and its door, but its calls no longer use it. */
  function viaDoor(session: string, spec: { env: NodeJS.ProcessEnv }): boolean {
    const url = doorUrls.get(session);
    return url !== undefined && spec.env.AGENT_BROWSER_CDP === url;
  }
  // A tool call that would open Reddit from OpenBot Cloud is refused before it reaches the browser. My Chrome is the
  // person's own, outside the egress gate too; on My Cloud a call that can't reach it now says why instead.
  const browserRuntime = new RuntimeRouter(agentBrowserRuntime, chromeEngine, {
    refusal: (_session, spec, params) => (attachesToChrome(spec.env) ? null : browserEgress.callRefusal(params)),
    // After beforeDispatch's claim the holder is this call's own turn, so the verdict is the caller's, not the last
    // holder's. Only a caller who may use the computer learns whether it lends Chrome or is online.
    afterClaim: (session, spec) => {
      if (!viaDoor(session, spec)) return null;
      const lender = lentChrome?.lender() ?? null;
      if (!lentChromeAllowed(session)) return lentChromeGuidance(refusedAs(session), lender);
      if (!lender) return lentChromeGuidance("not-lent", null);
      return lender.online ? null : lentChromeGuidance("offline", lender);
    },
    annotate: passkeyAnnotation(CLOUD_HOME ? "cloud" : DESKTOP_MANAGED ? "desktop" : "server"),
    // agent-browser's own error names only the CDP connection; the door knows what went wrong on the way.
    onError: async (session, spec, error) => {
      if (error instanceof NativeBrowserEscalationError) {
        const context = dualBrowsers.context(session);
        if (context) recordQutebrowserOutcome(browserRoutingKey(context), true);
      } else if (spec.env.AGENT_BROWSER_NAMESPACE === "qutebrowser" && dualBrowsers.spec(session)?.args[0] === spec.args[0] && dualBrowsers.outcome(session, error)) {
        const context = dualBrowsers.context(session)!;
        const holder = turnResources.holder(`browser:${session}`);
        if (!holder || holder.threadId !== context.threadId || activeInternalGenerationByThread.get(holder.threadId) !== holder.generation) return;
        const bot = store.bot(context.botId);
        if (!bot || agentBrowserRuntime.interrupted(session)) return;
        const switched = await browserIntegration(bot.id, bot.browserProfile, holder, browserAudience(context.threadId));
        if (switched || !dualBrowsers.desktopFirefox(session)) return;
        throw new Error("Qutebrowser lost its connection. Use Firefox through the assigned desktop's computer tools. Check the result before continuing and never repeat an uncertain action.", { cause: error });
      }
    },
    afterCall: (session, spec, result) => {
      if (spec.env.AGENT_BROWSER_NAMESPACE === "qutebrowser" && dualBrowsers.spec(session)?.args[0] === spec.args[0] && !(result as { isError?: boolean } | null)?.isError) dualBrowsers.outcome(session);
      const failed = result as { isError?: unknown; content?: unknown };
      const found = failed?.isError === true && viaDoor(session, spec) ? doors?.problem(session) : null;
      // A door refused under an earlier holder says nothing about a caller that may use it.
      const problem = found === "not-allowed" && lentChromeAllowed(session) ? null : found;
      if (!problem) return result;
      const content = Array.isArray(failed.content) ? failed.content : [];
      return { ...failed, content: [...content, { type: "text", text: lentChromeGuidance(problem === "not-allowed" ? refusedAs(session) : problem, lentChrome?.lender() ?? null) }] };
    },
  });
  // agent-browser keeps its Chrome connection across turns, so a turn that may not lend must not inherit an open one.
  if (doors) turnResources.onClaim((resource, owner) => {
    const session = resource.startsWith("browser:") ? resource.slice("browser:".length) : null;
    if (session === null || !doors.owns(session)) return;
    const refused = lendRefusal(owner);
    if (refused === null) return;
    chromeRefusals.set(session, refused);
    doors.drop(session);
  });
  const browserLive = new LiveRouter(agentBrowserLive, chromeEngine);
  const usedBrowserSessions = new Map<string, Spec>();
  const dualBrowsers = createDualBrowserHost({
    provider: deps.dualBrowser, notify: deps.notifyBrowserFallback,
    actorChanged: session => browserRuntime.rebindProfile(session),
    transfer: (previous, next) => () => {
      const holder = turnResources.holder(`browser:${next.session}`);
      const owns = holder ? holder.threadId === next.threadId && holder.generation === activeInternalGenerationByThread.get(next.threadId) : !activeInternalGenerationByThread.has(next.threadId);
      if (activeInternalGenerationByThread.has(previous.threadId) || browserAudience(previous.threadId) !== browserAudience(next.threadId) ||
        (previous.botId !== next.botId && (!previous.profile || !next.profile || previous.profile.partitionId !== next.profile.partitionId || previous.profile.profileId !== next.profile.profileId)) || previous.session !== next.session || previous.dataDir !== next.dataDir || !owns) throw new Error("The prior conversation still owns this browser.");
    },
    authority: (context) => {
      const holder = turnResources.holder(`browser:${context.session}`);
      const generation = activeInternalGenerationByThread.get(context.threadId);
      const watched = agentBrowserRuntime.watched(context.session) || Boolean(deps.isWatched?.(context.botId, context.session));
      return () => {
        const bot = store.bot(context.botId), next = turnResources.holder(`browser:${context.session}`);
        const profile = context.profile && browserProfilePartitionTarget(cfg, context.profile.profileId);
        const actor = Boolean(bot && bot.browser !== false && (deps.authorizeBrowserThread?.(context.botId, context.threadId) ?? store.botByThread(context.threadId)?.id === context.botId) && currentBrowserSession(bot.id, bot.browserProfile, browserAudience(context.threadId)) === context.session);
        const authorized = actor && (!context.profile || profile?.partitionId === context.profile.partitionId && bot?.browserProfile === context.profile.profileId && browserAudience(context.threadId) === "team");
        if (!authorized || !builtInBrowserEnabled(cfg) ||
          activeInternalGenerationByThread.get(context.threadId) !== generation ||
          (agentBrowserRuntime.watched(context.session) || Boolean(deps.isWatched?.(context.botId, context.session))) !== watched ||
          next?.threadId !== holder?.threadId || next?.generation !== holder?.generation) throw new Error("Browser lifecycle authority changed.");
      };
    },
    withHydration: (session, run) => agentBrowserRuntime.withExclusiveAgentAction(session, run),
    closeViewers: (session) => browserLive.closeForSession(session),
    retire: async (session, next, current) => {
      current();
      const previous = usedBrowserSessions.get(session);
      if (previous && launchSettingsKey({ ...previous, args: [...(previous.args ?? [])] }) !== launchSettingsKey(next) && chromeTarget(session, previous) && !await chromeEngine.service.closeUnused(session)) throw new Error("The browser is busy; wait before switching engines.");
      current();
      await agentBrowserRuntime.retireForEngineSwitch(session, next, current);
    },
  });
  agentBrowserRuntime.onIdleClose(async (session, current, actor) => { current?.(); await dualBrowsers.exportSession(session, current, actor); current?.(); browserLive.closeForSession(session); });
  const audiences = new AudienceBrowsers(join(DATA_DIR, "browser", "audiences.json"));
  const browserAudience = (threadId: string | undefined): Audience => (threadId && deps.audienceOf ? deps.audienceOf(threadId) : "team");
  const device = deps.device && lentDevice(deps.device, (session) => turnResources.holder(`browser:${session}`), mayLend);
  const nativeProfileSessions = new Set<string>();
  browserEgress.configure({ host: DESKTOP_MANAGED ? "desktop" : CLOUD_HOME ? "cloud" : "server", config: () => cfg.browserEngine?.egress, ...(device ? { device: (session: string) => {
    if (dualBrowsers.context(session)?.profile || browserEngineKind(cfg) === "dual" && cfg.browserProfiles?.some(profile => !usesMyChrome(profile.id) && browserSessionId("", browserProfilePartitionId(profile)) === session)) nativeProfileSessions.add(session);
    return nativeProfileSessions.has(session) ? null : device(session);
  } } : {}) });
  /** A live bot's, profile's or temporary browser of this data dir, for any audience. */
  const belongs = (session: string) => isTemporaryBrowserSession(session) || audiences.variants().some((suffix) =>
    store.bots.some((bot) => browserSessionId(bot.id + suffix, "") === session)
    || (cfg.browserProfiles ?? []).some((profile) => !usesMyChrome(profile.id) && browserSessionId("", browserProfilePartitionId(profile) + suffix) === session));
  // The agent-browser daemon outlives its MCP transport and this server; My Chrome is the person's own. A Cloud home's
  // HOME is this server's alone, so a deleted bot's browser there is closed too.
  const agentBrowserSweep = new BrowserSweep({
    engine: () => { const engine = browserEngineStatus(); return engine.kind === "ready" ? engine.binaryPath : null; },
    owns: (session) => belongs(session) || (Boolean(CLOUD_HOME) && BOT_SESSION.test(session)),
    live: (session) => usedBrowserSessions.has(session) && belongs(session),
    held: (session) => !turnResources.free(`browser:${session}`),
    closeIdle: (session) => browserRuntime.closeIfIdle(session, idleMs(), usedBrowserSessions.get(session)),
  });
  const browserSweep = {
    start() {
      agentBrowserSweep.start();
      chromeEngine.start({ inUse: browserEngineKind(cfg) === "chrome", prepare: builtInBrowserEnabled(cfg) });
      return browserSweep;
    },
    closeAll: () => {
      doors?.close();
      doorUrls.clear();
      leftovers.clear();
      return agentBrowserSweep.closeAll();
    },
  };
  // The viewer and the agent must address the SAME temporary browser.
  const temporaryBrowserSessions = new Map<string, string>();
  /** The suffix an audience gives a browser's name, remembered so a deletion erases every audience's browser. */
  function noted(audience: Audience): string {
    const suffix = audienceBrowserSuffix(audience);
    audiences.note(suffix);
    return suffix;
  }
  function sessionFor(botId: string, profile: string | undefined, suffix: string): string {
    if (profile === "guest") {
      const key = botId + suffix;
      let session = temporaryBrowserSessions.get(key);
      if (!session) {
        session = browserSessionId(key, "guest");
        temporaryBrowserSessions.set(key, session);
      }
      return session;
    }
    const target = profile ? browserProfilePartitionTarget(cfg, profile) : null;
    return browserSessionId(botId + suffix, target ? target.partitionId + suffix : "");
  }
  function currentBrowserSession(botId: string, profile: string | undefined, audience: Audience = "team"): string {
    return sessionFor(botId, profile, noted(audience));
  }
  /** Every audience's browser of a bot as it is named now; a temporary one only once it started. */
  function browserSessionsOf(botId: string, profile: string | undefined): string[] {
    return audiences.variants().flatMap((suffix) => {
      if (profile !== "guest") return [sessionFor(botId, profile, suffix)];
      const session = temporaryBrowserSessions.get(botId + suffix);
      return session ? [session] : [];
    });
  }
  async function forgetTemporaryBrowser(botId: string): Promise<void> {
    await Promise.all(audiences.variants().map((suffix) => forgetTemporaryKey(botId + suffix, botId)));
  }
  async function forgetTemporaryKey(key: string, botId?: string): Promise<void> {
    const session = temporaryBrowserSessions.get(key);
    if (!session) return;
    const spec = usedBrowserSessions.get(session);
    const native = dualBrowsers.context(session), recipient = botId ?? native?.botId;
    const current = () => { if (temporaryBrowserSessions.get(key) !== session) throw new Error("Temporary browser recipient changed."); };
    if (recipient && deps.dualBrowser?.purge) await dualBrowsers.purgeSession(session, current, { session, botId: recipient, threadId: native?.threadId ?? store.bot(recipient)?.threadId ?? "native-cleanup", dataDir: DATA_DIR });
    if (spec?.env.AGENT_BROWSER_NAMESPACE === "obscura" || spec?.env.AGENT_BROWSER_NAMESPACE === "qutebrowser") {
      await agentBrowserRuntime.close(session);
      if (botId && existsSync(join(DATA_DIR, "auth-vault"))) await deleteBrowserAuthVault(DATA_DIR, botId, session, current);
      temporaryBrowserSessions.delete(key); usedBrowserSessions.delete(session); return;
    }
    if (chromeTarget(session, spec)) {
      await chromeEngine.service.close(session);
      if (usedBrowserSessions.get(session) === spec) usedBrowserSessions.delete(session);
      if (!usedBrowserSessions.has(session) && temporaryBrowserSessions.get(key) === session) temporaryBrowserSessions.delete(key);
      return;
    }
    temporaryBrowserSessions.delete(key);
    usedBrowserSessions.delete(session);
    const engine = browserEngineStatus();
    if (engine.kind !== "ready") return;
    const closed = await clearBrowserSessionState(engine.binaryPath, session, {
      env: { PATH: augmentedPath() }, encryptionKey: browserEngineEncryptionKey(),
    });
    if (closed) await browserRuntime.close(session);
    else console.warn(`temporary browser ${session}: could not close its session; run agent-browser --session ${session} close on this server`);
  }
  function myChromeAvailable(): boolean {
    return DESKTOP_MANAGED || browserEngineAttachCdpUrl(cfg) !== null || Boolean(lentChrome?.lender());
  }
  /** A My Chrome profile on My Cloud: the person's lent Chrome, through this session's door. */
  function lentChromeSession(profileId: string | undefined): boolean {
    return !DESKTOP_MANAGED && browserEngineAttachCdpUrl(cfg) === null && doors !== undefined && usesMyChrome(profileId);
  }
  /** Where My Chrome is on My Cloud: the computer that lends it, or that one could. */
  function lentChromeSummary(): { myChromeOn?: ChromeLender; myChromeLendable?: true } {
    const lender = lentChrome?.lender() ?? null;
    if (lender) return { myChromeOn: lender };
    return lentChrome ? { myChromeLendable: true } : {};
  }
  /** On My Cloud a My Chrome profile stays the person's Chrome while no computer lends it: its calls say so, and never
   * fall back to the built-in browser, whose sign-ins differ. */
  function usesMyChrome(profileId: string | undefined): boolean {
    return Boolean(profileId) && (myChromeAvailable() || lentChrome !== undefined)
      && cfg.browserProfiles?.some((profile) => profile.id === profileId && profile.browser === "chrome") === true;
  }
  function browserSessionSpec(binaryPath: string, session: string, profile: string | undefined, egressPort?: number, cdpUrl?: string) {
    const attachCdpUrl = cdpUrl ?? browserEngineAttachCdpUrl(cfg);
    return agentBrowserIntegration({
      binaryPath, session, encryptionKey: browserEngineEncryptionKey(), persistent: profile !== "guest", egressPort,
      env: { ...process.env, PATH: augmentedPath() },
      launcher: chromeLauncher.env(),
      ...(usesMyChrome(profile) ? { attach: attachCdpUrl ? { cdpUrl: attachCdpUrl } : {} } : {}),
    });
  }
  function browserProfileIdOf(profile: string | undefined): string | undefined {
    const target = profile && profile !== "guest" ? browserProfilePartitionTarget(cfg, profile) : null;
    return target?.profileId ?? profile;
  }
  /** The new engine runs a bot's browser when the flag is on, except in the person's own Chrome. */
  function onChrome(profile: string | undefined): boolean {
    return browserEngineKind(cfg) === "chrome" && !usesMyChrome(browserProfileIdOf(profile));
  }
  function chromeSpec(botId: string, profile: string | undefined, audience: Audience): { session: string; spec: ReturnType<ChromeEngine["spec"]> } {
    const suffix = noted(audience);
    const session = sessionFor(botId, profile, suffix);
    const target = profile && profile !== "guest" ? browserProfilePartitionTarget(cfg, profile) : null;
    return { session, spec: chromeEngine.spec(session, profileKey(botId + suffix, session, { guest: profile === "guest", partitionId: target ? target.partitionId + suffix : null })) };
  }
  /** Chrome for the new engine, the installed agent-browser otherwise. */
  function browserReady(profile: string | undefined): boolean {
    return onChrome(profile) ? chromeEngine.summary().kind === "engine" : browserEngineStatus().kind === "ready";
  }
  function turnIntegration(botId: string, session: string, turn: { threadId: string; generation: string }, obscuraOnly = false) {
    const token = mintInternalCapability({ botId, threadId: turn.threadId, generation: turn.generation, browserSession: session, ...(obscuraOnly ? { obscuraOnly } : {}),
      kind: "browser", depth: 0, skillAuthoring: false, createdBots: 0, openedThreads: 0 });
    return {
      command: process.execPath, args: [SPAWNED_PROXIES.harnessMcp, "browser"], env: {
        ...AGENTS_NODE_FLAG, [harnessMcpTokenEnv("browser")]: token, OMB_HARNESS_URL: `http://127.0.0.1:${PORT}`,
      },
    };
  }
  function backgroundReadIntegration(botId: string, turn: TurnOwner, onUnavailable?: (reason: string) => void) {
    const unavailable = (reason: string) => { onUnavailable?.(reason); return undefined; };
    const bot = store.bot(botId);
    if (!bot || bot.browser === false || !builtInBrowserEnabled(cfg)) return unavailable("Browser access is disabled.");
    if (bot.browserProfile) return unavailable("The selected browser profile does not support the Obscura reader.");
    if (browserEngineKind(cfg) !== "dual") return unavailable("The selected browser engine does not provide Obscura.");
    const session = currentBrowserSession(botId, undefined, browserAudience(turn.threadId));
    if (!deps.dualBrowser?.available("obscura", { session, botId, threadId: turn.threadId, dataDir: DATA_DIR })) {
      return unavailable("No verified Obscura runtime is available on the OpenBot host.");
    }
    return turnIntegration(botId, session, turn, true);
  }
  async function browserIntegration(botId: string, profile: string | undefined, turn?: { threadId: string; generation: string }, audience = browserAudience(turn?.threadId), options?: { threadId?: string; promptText?: string; sharedVps?: boolean; obscuraOnly?: boolean }) {
    const prompt = options?.promptText ?? "";
    if (options?.obscuraOnly && (profile || browserEngineKind(cfg) !== "dual")) return null;
    if (options?.sharedVps && !explicitlySelectsChrome(prompt)) return null;
    const profileTarget = profile && profile !== "guest" ? browserProfilePartitionTarget(cfg, profile) : null;
    const partitionId = profile === "guest" ? "guest" : (profileTarget?.partitionId ?? "");
    const browserProfileId = profileTarget?.profileId ?? profile;
    if (browserEngineKind(cfg) === "dual" && explicitlySelectsFirefox(prompt) && usesMyChrome(browserProfileId)) return null;
    if (browserEngineKind(cfg) === "dual" && !usesMyChrome(browserProfileId)) {
      if (profileTarget && audience !== "team") throw new Error("Shared native browser profiles are available only to team conversations.");
      const session = currentBrowserSession(botId, profile, audience), threadId = turn?.threadId ?? options?.threadId;
      if (!threadId) {
        const used = usedBrowserSessions.get(session);
        const spec = used && { ...used, args: [...(used.args ?? [])] };
        return spec ? { profile: partitionId, session, spec, integration: spec } : null;
      }
      const generation = turn?.generation ?? activeInternalGenerationByThread.get(threadId);
      const current = () => {
        const bot = store.bot(botId), holder = turnResources.holder(`browser:${session}`);
        const authorized = deps.authorizeBrowserThread?.(botId, threadId) ?? store.botByThread(threadId)?.id === botId;
        if (!generation || activeInternalGenerationByThread.get(threadId) !== generation || !authorized || !bot || bot.browser === false ||
          !builtInBrowserEnabled(cfg) || currentBrowserSession(botId, bot.browserProfile, audience) !== session ||
          (holder && (holder.threadId !== threadId || holder.generation !== generation)) ||
          !deps.claimBrowser?.({ threadId, generation }, session)) throw new Error("Browser setup no longer owns this conversation and session.");
      };
      if (agentBrowserRuntime.working(session)) throw new Error("The browser is busy.");
      if (options?.obscuraOnly && (agentBrowserRuntime.interrupted(session) || usedBrowserSessions.has(session) && usedBrowserSessions.get(session)?.env.AGENT_BROWSER_NAMESPACE !== "obscura")) return null;
      if (agentBrowserRuntime.interrupted(session)) {
        current(); const previous = dualBrowsers.context(session), prepared = dualBrowsers.spec(session);
        if (!previous || !prepared || previous.botId !== botId || previous.threadId !== threadId || previous.dataDir !== DATA_DIR || browserAudience(previous.threadId) !== audience) throw new Error("The uncertain browser generation cannot be recovered by this conversation.");
        const spec = completeSpec(prepared);
        return { profile: partitionId, session, spec, integration: turn ? turnIntegration(botId, session, turn) : spec };
      }
      const context: DualBrowserContext = { session, botId, threadId, dataDir: DATA_DIR, ...(profileTarget ? { profile: profileTarget } : {}) };
      const prepared = await dualBrowsers.prepare(context, { obscuraOnly: options?.obscuraOnly, promptText: options?.promptText ?? "", watched: agentBrowserRuntime.watched(session) || Boolean(deps.isWatched?.(botId, session)), current,
        chrome: () => chromeSpec(botId, profile, audience).spec });
      if (prepared.env.AGENT_BROWSER_NAMESPACE === "firefox") {
        current(); usedBrowserSessions.delete(session);
        if (!turn) throw new Error("Firefox is on the assigned desktop. Use its computer tools and fresh window state. Never repeat an uncertain action.");
        return null;
      }
      const spec = { ...prepared, args: [...(prepared.args ?? [])], env: Object.fromEntries(Object.entries(prepared.env).flatMap(([name, value]) => value === undefined ? [] : [[name, value]])) };
      current(); usedBrowserSessions.set(session, spec);
      return { profile: partitionId, session, spec, integration: turn ? turnIntegration(botId, session, turn) : spec };
    }
    if (onChrome(profile)) {
      const { session, spec } = chromeSpec(botId, profile, audience);
      usedBrowserSessions.set(session, spec);
      return { profile: partitionId, session, spec, integration: turn ? turnIntegration(botId, session, turn) : spec };
    }
    const status = browserEngineStatus();
    if (status.kind !== "ready") {
      noteBrowserEngineUnavailable(status);
      return null;
    }
    const session = currentBrowserSession(botId, profile, audience);
    const cdpUrl = lentChromeSession(browserProfileId) ? await lentChromeDoor(session) : undefined;
    const spec = browserSessionSpec(status.binaryPath, session, browserProfileId, usesMyChrome(browserProfileId) ? undefined : await browserEgress.open(session), cdpUrl);
    usedBrowserSessions.set(session, spec);
    await prepareBrowserSessionState(status.binaryPath, session, { env: spec.env, persistent: profile !== "guest" && !attachesToChrome(spec.env), isCurrent: () => {
      const current = store.bot(botId);
      return !!current && current.browser !== false && builtInBrowserEnabled(cfg)
        && currentBrowserSession(current.id, current.browserProfile, audience) === session
        && (!turn || activeInternalGenerationByThread.get(turn.threadId) === turn.generation);
    } });
    if (!turn) return { profile: partitionId, session, spec, integration: spec };
    return { profile: partitionId, session, spec, integration: turnIntegration(botId, session, turn) };
  }
  /** A bot's browser as it runs or would run now, without preparing it; null while its engine is not installed. */
  async function currentBrowserSpec(botId: string, profile: string | undefined, audience: Audience = "team"): Promise<{ session: string; spec: Spec } | null> {
    if (onChrome(profile)) return chromeSpec(botId, profile, audience);
    const session = currentBrowserSession(botId, profile, audience);
    const used = usedBrowserSessions.get(session);
    if (used) return { session, spec: used };
    if (browserEngineKind(cfg) === "dual" && !usesMyChrome(profile)) return null;
    const engine = browserEngineStatus();
    if (engine.kind !== "ready") return null;
    const profileId = browserProfileIdOf(profile);
    const cdpUrl = lentChromeSession(profileId) ? await lentChromeDoor(session) : undefined;
    return { session, spec: browserSessionSpec(engine.binaryPath, session, profileId, usesMyChrome(profileId) ? undefined : await browserEgress.open(session), cdpUrl) };
  }
  function viewerContext(botId: string, profile: string | undefined, audience: Audience, current: () => void, requestedThreadId?: string) {
    current();
    const target = profile && profile !== "guest" ? browserProfilePartitionTarget(cfg, profile) : null;
    if (browserEngineKind(cfg) === "dual" && target && !usesMyChrome(target.profileId) && audience !== "team") throw new Error("Shared native browser profiles are available only to team conversations.");
    const bot = store.bot(botId), session = currentBrowserSession(botId, profile, audience);
    if (!bot || bot.browser === false || !builtInBrowserEnabled(cfg) || currentBrowserSession(botId, bot.browserProfile, audience) !== session) throw new Error("Browser viewer context changed.");
    const existing = dualBrowsers.context(session);
    const threadId = requestedThreadId ?? (target ? bot.threadId : existing?.threadId ?? bot.threadId);
    if (browserAudience(threadId) !== audience) throw new Error("Browser viewer audience does not match its conversation.");
    if (!(deps.authorizeBrowserThread?.(botId, threadId) ?? store.botByThread(threadId)?.id === botId)) throw new Error("Browser viewer conversation is no longer authorized.");
    return { session, botId, threadId, dataDir: DATA_DIR, ...(target ? { profile: target } : {}) };
  }
  async function browserViewerSpec(botId: string, profile: string | undefined, audience: Audience, current: () => void, requestedThreadId?: string) {
    const context = viewerContext(botId, profile, audience, current, requestedThreadId);
    if (browserEngineKind(cfg) !== "dual" || usesMyChrome(profile)) { const browser = await currentBrowserSpec(botId, profile, audience); return browser && { ...browser, spec: completeSpec(browser.spec) }; }
    const existing = usedBrowserSessions.get(context.session) ?? dualBrowsers.spec(context.session);
    if (existing) return { session: context.session, spec: completeSpec(existing) };
    const state = getThreadBrowserState(browserRoutingKey(context));
    if (state?.backend === "chrome" && state.pinned && state.selectedThread === context.threadId) return { session: context.session, spec: completeSpec(chromeSpec(botId, profile, audience).spec) };
    return { session: context.session, spec: undefined, nativePending: true as const };
  }
  async function prepareBrowserViewer(botId: string, profile: string | undefined, audience: Audience, current: () => void, requestedThreadId?: string) {
    const context = viewerContext(botId, profile, audience, current, requestedThreadId);
    if (browserEngineKind(cfg) !== "dual" || usesMyChrome(profile)) { const browser = await currentBrowserSpec(botId, profile, audience); return browser && { ...browser, spec: completeSpec(browser.spec) }; }
    if (agentBrowserRuntime.interrupted(context.session)) {
      current(); const existing = dualBrowsers.spec(context.session);
      if (!existing) throw new Error("The uncertain browser generation is unavailable.");
      return { session: context.session, spec: completeSpec(existing) };
    }
    const holder = turnResources.holder(`browser:${context.session}`), generation = activeInternalGenerationByThread.get(context.threadId);
    const guard = () => {
      const next = turnResources.holder(`browser:${context.session}`); viewerContext(botId, profile, audience, current, requestedThreadId);
      if (activeInternalGenerationByThread.get(context.threadId) !== generation || next?.threadId !== holder?.threadId || next?.generation !== holder?.generation || agentBrowserRuntime.working(context.session) || agentBrowserRuntime.interrupted(context.session)) throw new Error("The browser is busy or its viewer authority changed.");
    };
    const spec = completeSpec(await dualBrowsers.prepare(context, { promptText: "", watched: true, current: guard, chrome: () => chromeSpec(botId, profile, audience).spec }));
    if (spec.env.AGENT_BROWSER_NAMESPACE === "firefox") { guard(); usedBrowserSessions.delete(context.session); throw new Error("Firefox is running on the assigned desktop. Open its computer view."); }
    guard(); usedBrowserSessions.set(context.session, spec);
    return { session: context.session, spec };
  }
  async function restartBrowserViewer(session: string, current: () => void): Promise<void> {
    current();
    await dualBrowsers.restartSession(session, current);
    current(); usedBrowserSessions.delete(session);
  }
  async function admitBrowserDesktop(botId: string, threadId: string, current: () => void): Promise<void> {
    current(); const bot = store.bot(botId);
    if (!bot) throw new Error("The desktop bot was removed.");
    const selectedProfile = bot.browserProfile, context = viewerContext(botId, selectedProfile, browserAudience(threadId), current, threadId), previous = dualBrowsers.context(context.session);
    if (!context.profile || usesMyChrome(selectedProfile)) throw new Error("This desktop is not a shared native browser profile.");
    if (!previous || previous.botId === botId && previous.threadId === threadId) return;
    if (agentBrowserRuntime.working(context.session) || agentBrowserRuntime.interrupted(context.session)) throw new Error("The shared browser is busy or uncertain; wait before taking its desktop.");
    await dualBrowsers.admitActor(context, () => { viewerContext(botId, selectedProfile, browserAudience(threadId), current, threadId); }); current();
  }
  async function purgeNativeBotBrowsers(botId: string, current: () => void): Promise<void> {
    current();
    browserLive.closeForBot(botId);
    const sessions = [...usedBrowserSessions.keys()].filter(session => { const context = dualBrowsers.context(session); return context?.botId === botId && !context.profile; });
    await dualBrowsers.purgeBot(botId, current); current();
    if (deps.dualBrowser?.purgeBot) await deps.dualBrowser.purgeBot(DATA_DIR, botId, current);
    else if (sessions.length || existsSync(browserAuthVaultBotDirectory(DATA_DIR, botId))) throw new Error("Native browser deletion requires the native cleanup provider.");
    current();
    for (const session of sessions) { await agentBrowserRuntime.close(session); current(); usedBrowserSessions.delete(session); }
  }
  /** fill_login's reads and typing, on whichever engine runs the session. */
  function loginInput(session: string, spec: Spec, env: NodeJS.ProcessEnv): Pick<FillLoginDeps, "engine" | "insertText" | "press" | "click"> {
    if (spec.env.AGENT_BROWSER_NAMESPACE === "obscura") {
      const context = dualBrowsers.context(session); if (context) recordQutebrowserOutcome(browserRoutingKey(context), true);
      throw new NativeBrowserEscalationError();
    }
    if (spec.env.AGENT_BROWSER_NAMESPACE === "qutebrowser") {
      const actual = qutebrowserRuntimeSpec({ ...spec, args: [...(spec.args ?? [])] });
      if (!actual) throw new Error("The native sign-in generation is unavailable.");
      spec = completeSpec(actual); env = browserRuntimeEnv(actual.env); session = actual.env.AGENT_BROWSER_SESSION ?? session;
    }
    if (chromeTarget(session, spec)) {
      const deps = chromeEngine.loginDeps(session);
      if (deps) return deps;
    }
    return { engine: (args) => inRunningBrowser(spec.command, env, args), ...relayInput(spec, session) };
  }
  function browserSystemPrompt(profile: string | undefined): string {
    return onChrome(profile) ? CHROME_BROWSER_SYSTEM_PROMPT : BUILT_IN_BROWSER_SYSTEM_PROMPT;
  }
  /** The signed-in sites list reads agent-browser's saved state, which My Chrome and the new browser do not keep. */
  function signedInSitesRefusal(profile: string | undefined): string | null {
    if (usesMyChrome(profile)) return "This profile uses your own Chrome. Sign in and out of sites there.";
    if (browserEngineKind(cfg) === "dual") return "The native browser does not list signed-in sites. Sign out in the browser itself.";
    return onChrome(profile) ? "The new browser does not list signed-in sites yet. Sign out in the browser itself, or turn off New browser in Settings." : null;
  }
  async function closeBrowser(session: string, spec: Spec, current?: () => void, actor?: BrowserLifecycleActor): Promise<boolean> {
    current?.();
    if (dualBrowserSpec(spec)) {
      if (agentBrowserRuntime.working(session) || agentBrowserRuntime.interrupted(session)) throw new Error("The browser is busy or uncertain; it cannot be closed yet.");
      const closed = await browserRuntime.closeUnused(session, spec, current, actor); current?.();
      if (closed) { await agentBrowserRuntime.close(session); current?.(); }
      return closed;
    }
    if (!chromeTarget(session, spec)) { const closed = await closeBrowserSession(spec.command, browserRuntimeEnv({ ...spec.env, AGENT_BROWSER_SESSION: session })); current?.(); return closed; }
    await chromeEngine.service.close(session);
    current?.();
    if (usedBrowserSessions.get(session) === spec) usedBrowserSessions.delete(session);
    return true;
  }
  /** After browserEngine.engine changed: viewers reconnect and each bot's next call starts its browser on the engine now chosen. */
  function browserEngineSwitched(): void {
    browserLive.closeAll();
    for (const [session, spec] of usedBrowserSessions) {
      if (attachesToChrome(spec.env)) continue;
      void closeBrowser(session, spec).then((closed) => {
        if (closed && usedBrowserSessions.get(session) === spec) usedBrowserSessions.delete(session);
        if (!closed) console.warn(`browser ${session}: could not close it after the browser engine changed`);
      }).catch(() => console.warn(`browser ${session}: could not close it after the browser engine changed`));
    }
    if (browserEngineKind(cfg) !== "chrome") void chromeEngine.service.closeAll().catch(() => undefined);
    chromeEngine.start({ inUse: browserEngineKind(cfg) === "chrome", prepare: builtInBrowserEnabled(cfg) });
  }
  function browserRunning(session: string, spec: Spec | undefined): boolean {
    if (spec?.env.AGENT_BROWSER_NAMESPACE === "obscura" || spec?.env.AGENT_BROWSER_NAMESPACE === "qutebrowser") return dualBrowsers.spec(session)?.args[0] === spec.args?.[0] && dualBrowsers.spec(session)?.command === spec.command;
    if (chromeTarget(session, spec)) return chromeEngine.service.runs(session);
    return existsSync(browserDaemonFile(browserRuntimeEnv({ ...spec?.env, AGENT_BROWSER_SESSION: session }), ".pid"));
  }
  function browserSessionLive(session: string): boolean {
    if (dualBrowsers.desktopFirefox(session)) return true;
    const spec = usedBrowserSessions.get(session);
    const target = chromeTarget(session, spec) ?? chromeEngine.target(session);
    return Boolean(target && chromeEngine.service.busy(target)) || Boolean(spec && browserRunning(session, spec));
  }
  /** The browser a thread's bot would start; a temporary one has no session until its first call. My Chrome is the person's own. */
  function threadBrowser(threadId: string): { session: string | undefined; spec: Spec | undefined } | null {
    const bot = store.botByThread(threadId);
    if (!bot || bot.browser === false || bot.computer === "off" || !builtInBrowserEnabled(cfg) || usesMyChrome(bot.browserProfile)) return null;
    const audience = browserAudience(threadId);
    const session = bot.browserProfile === "guest" ? temporaryBrowserSessions.get(bot.id + audienceBrowserSuffix(audience)) : currentBrowserSession(bot.id, bot.browserProfile, audience);
    return { session, spec: session === undefined ? undefined : usedBrowserSessions.get(session) };
  }
  /** Tried until no turn holds the browser and no call runs in it, or for 30 s: the stopped turn may still be settling. */
  async function closeForMemory(session: string, spec: Spec): Promise<void> {
    for (let attempt = 0; attempt < 15 && browserRunning(session, spec); attempt++) {
      if (turnResources.free(`browser:${session}`) && await browserRuntime.closeUnused(session, spec)) {
        console.info(`browser ${session}: closed to free memory after its bot was stopped`);
        return;
      }
      await sleep(2_000);
    }
  }
  // Memory relief's early close of unused browsers: attached and Chrome-engine ones never.
  const browserReclaim = createBrowserReclaim({
    candidates: (busy) => {
      const busySessions = new Set(busy.flatMap((threadId) => threadBrowser(threadId)?.session ?? []));
      return [...usedBrowserSessions].map(([session, spec]) => {
        const working = agentBrowserRuntime.working(session), watched = agentBrowserRuntime.watched(session) || Boolean(deps.isWatched?.(dualBrowsers.context(session)?.botId ?? "", session));
        return { session, held: !turnResources.free(`browser:${session}`), working, running: browserRunning(session, spec),
          attached: Boolean(chromeTarget(session, spec)) || attachesToChrome(spec.env), watched, turnRunning: busySessions.has(session),
          savesSignIns: spec.env.AGENT_BROWSER_RESTORE_SAVE === "auto" };
      });
    },
    close: (session) => { const spec = usedBrowserSessions.get(session); return spec ? browserRuntime.closeUnused(session, spec) : Promise.resolve(false); },
  });
  const engineBrowsers: EngineBrowsers = {
    starts: (threadId) => {
      const browser = threadBrowser(threadId);
      return browser !== null && (browser.session === undefined || !browserRunning(browser.session, browser.spec));
    },
    running: (threadId) => {
      const browser = threadBrowser(threadId);
      return browser?.session !== undefined && browserRunning(browser.session, browser.spec);
    },
    stopped: (threadId) => {
      const browser = threadBrowser(threadId);
      return browser?.session !== undefined && browser.spec ? closeForMemory(browser.session, browser.spec) : undefined;
    },
    reclaimUnused: (pressure) => browserReclaim.reclaim(pressure),
    anyRunning: () => [...usedBrowserSessions].some(([session, spec]) => browserRunning(session, spec)),
  };
  deps.engineMemory?.useBrowsers(engineBrowsers);
  /** A deleted bot's or profile's browser on the new engine, whatever the flag says now. */
  function eraseChromeBrowser(request: { type: string; botId?: string; partitionId?: string }): Promise<boolean> {
    if (request.type === "openmausbot:browser-bot-deleted" && request.botId) return chromeEngine.erase({ kind: "bot", id: request.botId, partitionId: "" });
    if (request.partitionId) return chromeEngine.erase({ kind: "profile", id: request.partitionId, partitionId: request.partitionId });
    return Promise.resolve(true);
  }
  /**
   * The agent-browser whose saved sessions a deletion erases: the one OpenBot installed, or on a Cloud home the
   * image's own. Another one on PATH may be a wrapper whose failing close would hold the cleanup journal forever, so
   * it only closes the running browser.
   */
  function cleanupEngine(): { binaryPath: string } | null {
    const managed = browserEngineStatus({ managedOnly: true });
    if (managed.kind === "ready") return managed;
    const used = browserEngineStatus();
    return CLOUD_HOME && used.kind === "ready" ? used : null;
  }
  /** A deleted bot's or profile's browser on both engines, for every audience: stopped and its saved sign-ins erased;
   * true once that is done. */
  async function eraseDeletedBrowser(request: BrowserCleanupWireRequest): Promise<boolean> {
    const results = await Promise.all(audiences.variants().map((suffix) => eraseOneBrowser({
      ...request, ...(request.botId ? { botId: request.botId + suffix } : {}), ...(request.partitionId ? { partitionId: request.partitionId + suffix } : {}),
    }, request.botId)));
    return results.every(Boolean);
  }
  async function eraseOneBrowser(request: BrowserCleanupWireRequest, recipientBotId?: string): Promise<boolean> {
    const session = request.type === "openmausbot:browser-bot-deleted" && request.botId ? browserSessionId(request.botId, "")
      : request.partitionId ? browserSessionId("", request.partitionId) : null;
    const engine = cleanupEngine();
    const native = session ? dualBrowsers.context(session) : undefined;
    const identity = request.type === "openmausbot:browser-profile-deleted" && request.partitionId ? native?.profile ?? { profileId: cfg.browserProfiles?.find(profile => browserProfilePartitionId(profile) === request.partitionId)?.id ?? request.partitionId, partitionId: request.partitionId } : undefined;
    const retainedProfile = identity && existsSync(browserRecipientDataDir(DATA_DIR, { botId: "profile-cleanup", profile: identity }));
    const profile = identity && (browserEngineKind(cfg) === "dual" || native?.profile || retainedProfile) ? identity : undefined;
    if (profile && session) {
      if (native) await dualBrowsers.purgeSession(session, undefined, { ...native, profile });
      if (deps.dualBrowser?.purgeProfile) await deps.dualBrowser.purgeProfile(DATA_DIR, profile, () => {});
      else throw new Error("Native shared profile deletion requires the native cleanup provider.");
    } else if (session && deps.dualBrowser?.purge) {
      for (const botId of recipientBotId ? [recipientBotId] : store.bots.map(bot => bot.id)) await dualBrowsers.purgeSession(session, undefined, { session, botId, threadId: native?.botId === botId ? native.threadId : store.bot(botId)?.threadId ?? "native-cleanup", dataDir: DATA_DIR });
    }
    if (session && native && (!recipientBotId || native.botId === recipientBotId)) {
      await agentBrowserRuntime.close(session); usedBrowserSessions.delete(session);
    }
    if (session && !profile && existsSync(join(DATA_DIR, "auth-vault"))) {
      const recipients = recipientBotId ? [recipientBotId] : store.bots.map(bot => bot.id);
      await Promise.all(recipients.map(botId => deleteBrowserAuthVault(DATA_DIR, botId, session, () => {})));
    }
    const erased = async (name: string) => {
      if (!engine) {
        const used = browserEngineStatus();
        if (used.kind === "ready") void closeBrowserSession(used.binaryPath, browserRuntimeEnv({ AGENT_BROWSER_SESSION: name }));
        return true;
      }
      const ok = await clearBrowserSessionState(engine.binaryPath, name, { encryptionKey: browserEngineEncryptionKey() });
      if (!ok) console.warn(`browser cleanup: could not clear saved state for session ${name}; restart OpenBot to retry this profile's cleanup. Do not use state clear --all: it erases other profiles too.`);
      return ok;
    };
    const results = await Promise.all([eraseChromeBrowser(request), ...session ? [erased(session)] : []]);
    return results.every(Boolean);
  }
  /** A person who left a Team Cloud: their own browser of every bot and every shared profile, stopped and its saved
   * sign-ins and profile folder erased. True once that is done. */
  async function eraseAudienceBrowsers(audience: Audience): Promise<boolean> {
    const suffix = audienceBrowserSuffix(audience);
    if (!suffix || !audiences.variants().includes(suffix)) return true;
    const requests: BrowserCleanupWireRequest[] = [
      ...store.bots.map((bot) => ({ type: "openmausbot:browser-bot-deleted" as const, requestId: "team-member-left", botId: bot.id + suffix })),
      ...(cfg.browserProfiles ?? []).filter((profile) => !usesMyChrome(profile.id)).map((profile) => ({
        type: "openmausbot:browser-profile-deleted" as const, requestId: "team-member-left", partitionId: browserProfilePartitionId(profile) + suffix })),
    ];
    return (await Promise.all(requests.map((request) => eraseOneBrowser(request, store.bots.find(bot => bot.id + suffix === request.botId)?.id)))).every(Boolean);
  }
  /** Chrome receives private copies; a boxed agent-browser reads them from its own profile's folder. */
  function uploadPaths(files: ReadonlyArray<{ file: string; name: string | null }>, session: string, spec: Spec): Promise<string[]> {
    const chrome = chromeTarget(session, spec);
    const folder = boxed && !chrome ? join(browserProfileDirectory(session), "omb-uploads") : join(DATA_DIR, "browser-uploads");
    return namedUploadPaths(files, folder, Date.now(), { everyFile: boxed || Boolean(chrome) });
  }
  /** The saved sign-ins of a bot's or a shared profile's browser, for one audience. */
  async function signedInSitesTarget(which: BrowserSitesRef, audience: Audience = "team"): Promise<BrowserSitesTarget | { status: number; error: string }> {
    const engine = browserEngineStatus();
    if (engine.kind !== "ready") return { status: 409, error: engine.reason };
    let session: string;
    let profile: string | undefined;
    if ("profile" in which) {
      const target = browserProfilePartitionTarget(cfg, which.profile);
      if (!target) return { status: 404, error: "This browser profile was removed." };
      session = browserSessionId("", target.partitionId + noted(audience));
      profile = target.profileId;
    } else {
      const bot = store.bot(which.bot);
      if (!bot) return { status: 404, error: "no such bot" };
      if (bot.browserProfile === "guest") return { status: 409, error: "A temporary browser saves no sign-ins." };
      session = currentBrowserSession(bot.id, bot.browserProfile, audience);
      profile = bot.browserProfile;
    }
    const refusal = signedInSitesRefusal(profile);
    if (refusal) return { status: 409, error: refusal };
    return { binaryPath: engine.binaryPath, session, env: browserSessionSpec(engine.binaryPath, session, profile, await browserEgress.open(session)).env, encryptionKey: browserEngineEncryptionKey() };
  }
  /** What Settings shows of the engine that runs bots' browsers here; My Chrome stays on agent-browser. */
  function engineSummary<T extends { myChrome: boolean }>(agentBrowser: T): (T | (ReturnType<ChromeEngine["summary"]> & { myChrome: boolean })) & { engine: BrowserEngineKind } {
    if (browserEngineKind(cfg) !== "chrome") return { ...agentBrowser, engine: browserEngineKind(cfg), ...(browserEngineKind(cfg) === "dual" ? { native: deps.dualBrowser?.status?.() } : {}) };
    return { ...chromeEngine.summary(), myChrome: agentBrowser.myChrome, ...lentChromeSummary(), engine: "chrome" };
  }

  async function exportBrowserForBot(botId: string, authorized: (threadId: string) => boolean, caller?: () => void, actorThread?: string): Promise<void> {
    caller?.();
    const bot = store.bot(botId), session = bot && currentBrowserSession(bot.id, bot.browserProfile, "team"), context = session ? dualBrowsers.context(session) : undefined;
    if (!bot || !context?.profile) return dualBrowsers.exportBot(botId, authorized, caller);
    const threadId = actorThread ?? (context.botId === botId ? context.threadId : bot.threadId);
    const current = () => { caller?.(); if (!authorized(threadId)) throw new Error("Browser export authorization expired."); };
    await dualBrowsers.exportSession(context.session, current, { botId, threadId }); current();
  }

  return {
    hydrateBrowserNavigation: async (session: string, url: string, caller: { botId: string; threadId: string; generation: string; current(): void }) => {
      const current = () => {
        caller.current();
        const holder = turnResources.holder(`browser:${session}`);
        if (activeInternalGenerationByThread.get(caller.threadId) !== caller.generation || holder?.threadId !== caller.threadId || holder.generation !== caller.generation) throw new Error("Browser hydration no longer owns this conversation and session.");
      };
      const recorder = trajectorySink();
      const start = recorder && Date.now();
      const escalate = await dualBrowsers.hydrate(session, url, { ...caller, current });
      const context = dualBrowsers.context(session);
      if (escalate && recorder && start) recorder.capture({ threadId: caller.threadId, tool: "agent_browser_open", arguments: { url },
        url, surface: "obscura", escalated: true, ok: false, error: "Requires Qutebrowser", durationMs: Date.now() - start });
      if (escalate && context) recordQutebrowserOutcome(browserRoutingKey(context), true);
      return escalate;
    },
    exportBrowserForThread: dualBrowsers.exportThread, exportBrowserForBot, exportBrowserSession: dualBrowsers.exportSession, closeDualBrowsers: dualBrowsers.closeAll,
    browserRuntime, browserLive, usedBrowserSessions, browserSweep, temporaryBrowserSessions, browserIdleMs: idleMs,
    currentBrowserSession, backgroundReadIntegration, forgetTemporaryBrowser, myChromeAvailable, lentChromeSummary, usesMyChrome, browserSessionSpec, browserIntegration,
    browserReady, currentBrowserSpec, browserViewerSpec, prepareBrowserViewer, restartBrowserViewer, admitBrowserDesktop, purgeNativeBotBrowsers, loginInput, browserSystemPrompt, signedInSitesRefusal, closeBrowser, browserEngineSwitched,
    eraseDeletedBrowser, engineSummary, engineBrowsers, browserAudience, browserSessionsOf, signedInSitesTarget, uploadPaths,
    eraseAudienceBrowsers, browserSessionLive,
  };
}
