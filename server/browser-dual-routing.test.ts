import { afterEach, describe, expect, it, vi } from "vitest";
import { browserEngineConfigSchema, browserEngineKind } from "./browser/config.ts";
import { consumeBrowserFallbackNotice, dualBrowserIdleMs, evictThreadStates, getThreadBrowserState, recordQutebrowserOutcome, resolveIntelligentBackend, retainThreadBrowserState, sanitizeEnvForObscura } from "./browser-dual-routing.ts";

const input = { threadId: "route", promptText: "read the page", hasActiveViewer: false, obscuraAvailable: true, quteAvailable: true };
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); evictThreadStates(Date.now() + 2 * 24 * 60 * 60_000); });

describe("dual browser routing", () => {
  it("does not silently use Chrome when Qutebrowser is unavailable", () => {
    expect(resolveIntelligentBackend({ ...input, hasActiveViewer: true, quteAvailable: false })).toBe("qutebrowser");
    expect(getThreadBrowserState("route")?.quteFailures).toBe(0);
    expect(recordQutebrowserOutcome("route", false)).toBe("qutebrowser");
    expect(recordQutebrowserOutcome("route", false)).toBe("qutebrowser");
    expect(consumeBrowserFallbackNotice("route")).toBeNull();
    expect(recordQutebrowserOutcome("route", false)).toBe("chrome");
    expect(consumeBrowserFallbackNotice("route")).toMatch(/three infrastructure attempts/);
    expect(consumeBrowserFallbackNotice("route")).toBeNull();
    expect(resolveIntelligentBackend(input)).toBe("chrome");
    expect(recordQutebrowserOutcome("route", true)).toBe("chrome");
  });

  it("preserves escalation across empty prompt calls and explicit Obscura text", () => {
    expect(resolveIntelligentBackend(input)).toBe("obscura");
    expect(resolveIntelligentBackend({ ...input, promptText: "sign in" })).toBe("qutebrowser");
    expect(resolveIntelligentBackend({ ...input, promptText: "" })).toBe("qutebrowser");
    expect(resolveIntelligentBackend({ ...input, promptText: "use obscura" })).toBe("qutebrowser");
    recordQutebrowserOutcome("route", false);
    recordQutebrowserOutcome("route", true);
    expect(getThreadBrowserState("route")?.quteFailures).toBe(0);
  });

  it("persists explicit user and operator Chrome selection", () => {
    expect(resolveIntelligentBackend({ ...input, promptText: "use Chrome" })).toBe("chrome");
    expect(consumeBrowserFallbackNotice("route")).toBeNull();
    vi.stubEnv("OPENBOT_BROWSER_ENGINE", "chrome");
    expect(resolveIntelligentBackend({ ...input, threadId: "operator" })).toBe("chrome");
  });

  it("expires idle states, refreshes pinned lookup activity and caps insertions immediately", () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    resolveIntelligentBackend({ ...input, hasActiveViewer: true });
    vi.setSystemTime(23 * 60 * 60_000);
    expect(getThreadBrowserState("route")?.pinned).toBe(true);
    vi.setSystemTime(25 * 60 * 60_000);
    expect(getThreadBrowserState("route")?.pinned).toBe(true);
    const release = retainThreadBrowserState("route");
    for (let n = 0; n < 501; n++) resolveIntelligentBackend({ ...input, threadId: `cap-${n}` });
    expect(getThreadBrowserState("cap-0")).toBeUndefined();
    expect(getThreadBrowserState("route")?.pinned).toBe(true);
    release();
    vi.setSystemTime(50 * 60 * 60_000);
    expect(getThreadBrowserState("route")).toBeUndefined();
  });

  it("expires a dormant escalation before a new preparation retains its state", () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    resolveIntelligentBackend({ ...input, hasActiveViewer: true });
    vi.setSystemTime(25 * 60 * 60_000);
    const release = retainThreadBrowserState("route");
    expect(resolveIntelligentBackend(input)).toBe("obscura");
    release();
  });

  it("sanitizes only Obscura's copy and preserves the egress proxy", () => {
    const env = { NO_PROXY: "*", no_proxy: "*", AGENT_BROWSER_PROXY_BYPASS: "*", AGENT_BROWSER_PROFILE: "/private", AGENT_BROWSER_ARGS: "--profile\n/private\n--state=x\n--headed\n--proxy-server=socks5://127.0.0.1:1000\n--extension\n/ext\n--no-sandbox", AGENT_BROWSER_PROXY: "socks5://127.0.0.1:1000" };
    const sanitized = sanitizeEnvForObscura(env);
    expect(sanitized).toEqual({ AGENT_BROWSER_PROXY: env.AGENT_BROWSER_PROXY });
    expect(env.AGENT_BROWSER_PROFILE).toBe("/private");
    expect(sanitizeEnvForObscura({ agent_browser_args: "--proxy-server=direct://", AgEnT_BrOwSeR_HeAdEd: "1", HTTPS_PROXY: "http://gate:80" })).toEqual({ HTTPS_PROXY: "http://gate:80" });
    expect(sanitizeEnvForObscura({ AGENT_BROWSER_ARGS: "--profile '/a b' --headed --state=x" }).AGENT_BROWSER_ARGS).toBeUndefined();
  });

  it("validates opt-in config and bounded TTL without changing legacy defaults", () => {
    expect(browserEngineConfigSchema.parse({ engine: "dual", dual: { idleTtlMs: 10_000 } }).engine).toBe("dual");
    expect(browserEngineKind({ browserEngine: { engine: "dual" } })).toBe("dual");
    expect(browserEngineKind({})).toBe("agent-browser");
    expect(() => browserEngineConfigSchema.parse({ dual: { idleTtlMs: -1 } })).toThrow();
    for (const value of [-1, 0, "abc", Infinity, 3_600_001]) expect(dualBrowserIdleMs(value)).toBe(300_000);
    expect(dualBrowserIdleMs(60_000)).toBe(60_000);
  });
});
