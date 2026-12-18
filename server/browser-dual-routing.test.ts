import { afterEach, describe, expect, it, vi } from "vitest";
import { browserEngineConfigSchema, browserEngineKind } from "./browser/config.ts";
import { explicitlySelectsFirefox, consumeBrowserFallbackNotice, dualBrowserIdleMs, evictThreadStates, getThreadBrowserState, pendingBrowserFallbackNotice, recordBrowserFallbackDelivery, recordQutebrowserOutcome, resolveIntelligentBackend, retainThreadBrowserState, sanitizeEnvForObscura } from "./browser-dual-routing.ts";

const input = { threadId: "route", promptText: "read the page", hasActiveViewer: false, obscuraAvailable: true, quteAvailable: true };
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); evictThreadStates(Date.now() + 2 * 24 * 60 * 60_000); });

describe("dual browser routing", () => {
  it.each(["", "browse this website", "open Wikipedia and search for world war 2", "read the page", "summarize this article"])("chooses Qutebrowser first for %j", promptText => {
    expect(resolveIntelligentBackend({ ...input, promptText })).toBe("qutebrowser");
  });

  it("uses Obscura only for requested reads when Qutebrowser is unavailable and preserves internal calls", () => {
    expect(resolveIntelligentBackend({ ...input, promptText: "use Obscura to read this page", quteAvailable: false })).toBe("obscura");
    expect(resolveIntelligentBackend({ ...input, promptText: "" })).toBe("obscura");
    expect(resolveIntelligentBackend({ ...input, promptText: "open Wikipedia" })).toBe("qutebrowser");
  });

  it.each(["open this site", "read this page and click submit", "extract the data and upload it", "search Wikipedia", "use obscura and sign in"])("keeps %j on the interactive route even without Qutebrowser", promptText => {
    expect(resolveIntelligentBackend({ ...input, promptText, quteAvailable: false })).toBe("qutebrowser");
  });

  it("does not silently use Chrome when Qutebrowser is unavailable", () => {
    expect(resolveIntelligentBackend({ ...input, hasActiveViewer: true, quteAvailable: false })).toBe("qutebrowser");
    expect(getThreadBrowserState("route")?.quteFailures).toBe(0);
    expect(recordQutebrowserOutcome("route", false)).toBe("qutebrowser");
    expect(recordQutebrowserOutcome("route", false)).toBe("qutebrowser");
    expect(consumeBrowserFallbackNotice("route")).toBeNull();
    expect(recordQutebrowserOutcome("route", false)).toBe("qutebrowser");
    expect(getThreadBrowserState("route")).toMatchObject({ backend: "qutebrowser", quteFailures: 3 });
    expect(consumeBrowserFallbackNotice("route")).toMatch(/three infrastructure attempts/);
    expect(consumeBrowserFallbackNotice("route")).toBeNull();
    expect(resolveIntelligentBackend(input)).toBe("qutebrowser");
    const notice = pendingBrowserFallbackNotice("route");
    expect(notice?.message).toMatch(/three infrastructure attempts/);
    expect(recordBrowserFallbackDelivery("route", notice)).toBe("firefox");
    expect(resolveIntelligentBackend({ ...input, promptText: "" })).toBe("firefox");
    expect(pendingBrowserFallbackNotice("route")).toBeNull();
    expect(resolveIntelligentBackend(input)).toBe("qutebrowser");
    expect(recordQutebrowserOutcome("route", true)).toBe("qutebrowser");
  });

  it("refuses fallback delivery without three failures and clears pending notice after recovery", () => {
    expect(() => recordBrowserFallbackDelivery("route", null)).toThrow("no longer pending");
    resolveIntelligentBackend(input);
    for (let attempt = 0; attempt < 2; attempt++) recordQutebrowserOutcome("route", false);
    expect(() => recordBrowserFallbackDelivery("route", null)).toThrow("no longer pending");
    recordQutebrowserOutcome("route", false);
    expect(pendingBrowserFallbackNotice("route")).not.toBeNull();
    recordQutebrowserOutcome("route", true);
    expect(pendingBrowserFallbackNotice("route")).toBeNull();
    expect(consumeBrowserFallbackNotice("route")).toBeNull();
    expect(() => recordBrowserFallbackDelivery("route", null)).toThrow("no longer pending");
    expect(getThreadBrowserState("route")).toMatchObject({ backend: "qutebrowser", quteFailures: 0 });
  });

  it("binds delivery to the exact pending decision and keeps its identity through retries", () => {
    resolveIntelligentBackend(input);
    for (let attempt = 0; attempt < 3; attempt++) recordQutebrowserOutcome("route", false);
    const notice = pendingBrowserFallbackNotice("route");
    expect(notice).not.toBeNull();
    expect(Object.isFrozen(notice)).toBe(true);
    expect(() => recordBrowserFallbackDelivery("route", { message: notice?.message ?? "" })).toThrow("no longer pending");
    recordQutebrowserOutcome("route", false);
    expect(pendingBrowserFallbackNotice("route")).toBe(notice);
    recordQutebrowserOutcome("route", true);
    for (let attempt = 0; attempt < 3; attempt++) recordQutebrowserOutcome("route", false);
    const replacement = pendingBrowserFallbackNotice("route");
    expect(replacement).not.toBe(notice);
    expect(() => recordBrowserFallbackDelivery("route", notice)).toThrow("no longer pending");
    expect(recordBrowserFallbackDelivery("route", replacement)).toBe("firefox");
  });

  it("preserves escalation across empty prompt calls and explicit Obscura text", () => {
    expect(resolveIntelligentBackend({ ...input, promptText: "use Obscura to read this page", quteAvailable: false })).toBe("obscura");
    expect(resolveIntelligentBackend({ ...input, promptText: "sign in" })).toBe("qutebrowser");
    expect(resolveIntelligentBackend({ ...input, promptText: "" })).toBe("qutebrowser");
    expect(resolveIntelligentBackend({ ...input, promptText: "use obscura" })).toBe("qutebrowser");
    recordQutebrowserOutcome("route", false);
    recordQutebrowserOutcome("route", true);
    expect(getThreadBrowserState("route")?.quteFailures).toBe(0);
  });

  it("limits Chrome to an affirmative request and its internal calls", () => {
    expect(resolveIntelligentBackend({ ...input, promptText: "use Chrome" })).toBe("chrome");
    expect(consumeBrowserFallbackNotice("route")).toBeNull();
    expect(resolveIntelligentBackend({ ...input, promptText: "" })).toBe("chrome");
    expect(resolveIntelligentBackend(input)).toBe("qutebrowser");
    vi.stubEnv("OPENBOT_BROWSER_ENGINE", "chrome");
    expect(resolveIntelligentBackend({ ...input, threadId: "operator" })).toBe("qutebrowser");
  });

  it.each(["Don't use Chrome", "Do not use Firefox. Use Qutebrowser", "Summarize how to use Firefox extensions",
    "read the page", 'Explain "use Chrome"', "open Firefox documentation", "open it in Chrome if Qute fails", "never switch to Chrome"])("does not infer a browser request from %j", promptText => {
    expect(resolveIntelligentBackend({ ...input, promptText, quteAvailable: false })).toBe("qutebrowser");
    expect(explicitlySelectsFirefox(promptText)).toBe(false);
  });

  it.each(["open it in Chrome", "please use Google Chrome", "ok switch to Chrome", "open https://example.com in Chrome", 'use Chrome to search "football"'])("accepts %j", promptText => {
    expect(resolveIntelligentBackend({ ...input, promptText })).toBe("chrome");
  });

  it("does not share a Chrome request with another conversation on the same profile", () => {
    expect(resolveIntelligentBackend({ ...input, actingThread: "first", promptText: "use Chrome" })).toBe("chrome");
    expect(resolveIntelligentBackend({ ...input, actingThread: "second", promptText: "" })).toBe("qutebrowser");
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
    expect(resolveIntelligentBackend(input)).toBe("qutebrowser");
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
