export type BrowserBackend = "obscura" | "qutebrowser" | "chrome";

export interface ThreadBrowserState {
  backend: BrowserBackend;
  quteFailures: number;
  pinned: boolean;
  updatedAt: number;
}

export interface BrowserFallbackNotice { readonly message: string }

const TTL_MS = 24 * 60 * 60_000;
const MAX_STATES = 500;
const FALLBACK_NOTICE = "Qutebrowser failed three infrastructure attempts. Switching to Chrome will reset browser references.";
const states = new Map<string, ThreadBrowserState>();
const notices = new Map<string, { notice: BrowserFallbackNotice; consumed: boolean }>();
const retained = new Map<string, number>();
const EXPLICIT_CHROME = /\b(?:use|with|in|via|open\s+in|switch\s+to)\s+(?:google\s+)?chrome\b/i;
const EXPLICIT_FIREFOX = /\b(?:use|with|in|via|open(?:\s+in)?|switch\s+to|launch|start)\s+(?:mozilla\s+)?firefox\b/i;
const NEEDS_GUI = /\b(?:qutebrowser|firefox|gui\s*browser|open\s+gui|log\s*in|sign\s*in|sign\s*up|2fa|otp|captcha|checkout|buy|purchase|book|reserve|fill\s+(?:out|in)|interact|upload|attach|submit|show\s+me|open\s+(?:it|on\s+screen|desktop)|search|click|type|press|select|check|uncheck|toggle|scroll|hover|drag|download|accept|send|post|delete|remove|update|edit)\b/i;
const READ_ONLY = /^\s*(?:please\s+)?(?:read|summari[sz]e|extract)\b/i;

export function supportsObscuraRead(promptText: string): boolean {
  return READ_ONLY.test(promptText) && !NEEDS_GUI.test(promptText);
}

export function explicitlySelectsChrome(promptText: string): boolean {
  return process.env.OPENBOT_BROWSER_ENGINE === "chrome" || EXPLICIT_CHROME.test(promptText);
}

export function explicitlySelectsFirefox(promptText: string): boolean {
  return EXPLICIT_FIREFOX.test(promptText);
}

export function evictThreadStates(now = Date.now()): void {
  for (const [id, state] of states) {
    if (!retained.has(id) && now - state.updatedAt >= TTL_MS) { states.delete(id); notices.delete(id); }
  }
}

export function retainThreadBrowserState(threadId: string): () => void {
  evictThreadStates();
  retained.set(threadId, (retained.get(threadId) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (retained.get(threadId) ?? 1) - 1;
    if (left) retained.set(threadId, left); else retained.delete(threadId);
  };
}

function setState(threadId: string, backend: BrowserBackend, failures: number, pinned: boolean): BrowserBackend {
  if (!threadId) throw new Error("Browser routing requires a thread.");
  evictThreadStates();
  if (!states.has(threadId) && states.size >= MAX_STATES) {
    const oldest = [...states].filter(([id]) => !retained.has(id)).sort((a, b) => a[1].updatedAt - b[1].updatedAt)[0];
    if (!oldest) throw new Error("All browser routing states are in use.");
    states.delete(oldest[0]); notices.delete(oldest[0]);
  }
  states.set(threadId, { backend, quteFailures: failures, pinned, updatedAt: Date.now() });
  return backend;
}

export function getThreadBrowserState(threadId: string): Readonly<ThreadBrowserState> | undefined {
  evictThreadStates();
  const state = states.get(threadId);
  if (!state) return undefined;
  state.updatedAt = Date.now();
  return { ...state };
}

export function resolveIntelligentBackend(input: {
  threadId: string; promptText: string; hasActiveViewer: boolean; obscuraAvailable: boolean; quteAvailable: boolean;
}): BrowserBackend {
  const state = getThreadBrowserState(input.threadId);
  if (explicitlySelectsChrome(input.promptText)) {
    notices.delete(input.threadId);
    return setState(input.threadId, "chrome", state?.quteFailures ?? 0, true);
  }
  if (state?.pinned) return state.backend;
  const needsGui = input.hasActiveViewer || NEEDS_GUI.test(input.promptText);
  const keepReadSession = !input.promptText.trim() && state?.backend === "obscura";
  const backend = !needsGui && input.obscuraAvailable && (keepReadSession || !input.quteAvailable && supportsObscuraRead(input.promptText)) ? "obscura" : "qutebrowser";
  return setState(input.threadId, backend, state?.quteFailures ?? 0, backend === "qutebrowser" && needsGui);
}

export function recordQutebrowserOutcome(threadId: string, ok: boolean): BrowserBackend {
  const state = getThreadBrowserState(threadId);
  if (state?.backend === "chrome") return "chrome";
  const failures = ok ? 0 : Math.min(3, (state?.quteFailures ?? 0) + 1);
  setState(threadId, "qutebrowser", failures, true);
  if (failures >= 3) {
    if (!notices.has(threadId)) notices.set(threadId, { notice: Object.freeze({ message: FALLBACK_NOTICE }), consumed: false });
  } else notices.delete(threadId);
  return "qutebrowser";
}

export function pendingBrowserFallbackNotice(threadId: string): BrowserFallbackNotice | null {
  const state = getThreadBrowserState(threadId);
  return state?.backend === "qutebrowser" && state.quteFailures >= 3 ? notices.get(threadId)?.notice ?? null : null;
}

/** The host calls this only after awaiting notice delivery and rechecking live ownership. */
export function recordBrowserFallbackDelivery(threadId: string, notice: BrowserFallbackNotice | null): BrowserBackend {
  const state = getThreadBrowserState(threadId);
  if (!state || !notice || pendingBrowserFallbackNotice(threadId) !== notice) throw new Error("Browser fallback is no longer pending.");
  notices.delete(threadId);
  return setState(threadId, "chrome", state.quteFailures, true);
}

export function consumeBrowserFallbackNotice(threadId: string): string | null {
  const entry = notices.get(threadId);
  if (!entry || entry.consumed) return null;
  entry.consumed = true;
  return entry.notice.message;
}

/** Chromium launch arguments are not a portable Obscura network policy. */
export function sanitizeEnvForObscura(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const cleaned = { ...env };
  for (const name of Object.keys(cleaned)) {
    if (["no_proxy", "agent_browser_proxy_bypass", "agent_browser_profile", "agent_browser_state", "agent_browser_extensions", "agent_browser_headed", "agent_browser_args"].includes(name.toLowerCase())) delete cleaned[name];
  }
  return cleaned;
}

export function dualBrowserSpec(spec: { env?: Record<string, string | undefined> }): boolean {
  return spec.env?.AGENT_BROWSER_NAMESPACE === "obscura" || spec.env?.AGENT_BROWSER_NAMESPACE === "qutebrowser";
}

export const IDLE_TTL_MS = 300_000;
export function dualBrowserIdleMs(value: unknown = process.env.OPENBOT_BROWSER_IDLE_TTL_MS): number {
  const number = typeof value === "number" || typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isInteger(number) && number >= 10_000 && number <= 3_600_000 ? number : IDLE_TTL_MS;
}
