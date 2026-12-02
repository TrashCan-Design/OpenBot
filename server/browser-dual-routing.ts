export type BrowserBackend = "obscura" | "qutebrowser" | "chrome";

export interface ThreadBrowserState {
  backend: BrowserBackend;
  quteFailures: number;
  pinned: boolean;
  updatedAt: number;
}

const TTL_MS = 24 * 60 * 60_000;
const MAX_STATES = 500;
const states = new Map<string, ThreadBrowserState>();
const notices = new Map<string, string>();
const retained = new Map<string, number>();
const EXPLICIT_CHROME = /\b(?:use|with|in|via|open\s+in|switch\s+to)\s+(?:google\s+)?chrome\b/i;
const NEEDS_GUI = /\b(?:qutebrowser|gui\s*browser|open\s+gui|log\s*in|sign\s*in|sign\s*up|2fa|otp|captcha|checkout|buy|purchase|book|reserve|fill\s+(?:out|in)|interact|upload|attach|submit\s+form|show\s+me|open\s+(?:it|on\s+screen|desktop)|drag\s+and\s+drop)\b/i;

export function explicitlySelectsChrome(promptText: string): boolean {
  return process.env.OPENBOT_BROWSER_ENGINE === "chrome" || EXPLICIT_CHROME.test(promptText);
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
    return setState(input.threadId, "chrome", state?.quteFailures ?? 0, true);
  }
  if (state?.pinned) return state.backend;
  const backend = input.hasActiveViewer || NEEDS_GUI.test(input.promptText) || !input.obscuraAvailable ? "qutebrowser" : "obscura";
  return setState(input.threadId, backend, state?.quteFailures ?? 0, backend === "qutebrowser");
}

export function recordQutebrowserOutcome(threadId: string, ok: boolean): BrowserBackend {
  const state = getThreadBrowserState(threadId);
  if (state?.backend === "chrome") return "chrome";
  const failures = ok ? 0 : (state?.quteFailures ?? 0) + 1;
  const backend = failures >= 3 ? "chrome" : "qutebrowser";
  setState(threadId, backend, failures, true);
  if (backend === "chrome") notices.set(threadId, "Qutebrowser failed three infrastructure attempts. Continuing with Chrome; browser references have been reset.");
  return backend;
}

export function consumeBrowserFallbackNotice(threadId: string): string | null {
  const notice = notices.get(threadId) ?? null;
  notices.delete(threadId);
  return notice;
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
