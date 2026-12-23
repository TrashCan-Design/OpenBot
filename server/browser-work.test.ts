import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { browserIntent } from "./browser-intent.ts";
import { BrowserCompatibility, publicSite, renderingResult } from "./browser-compatibility.ts";
import { BrowserTurns, browserPendingMessage, isBrowserPending, PAGE_UNVERIFIED, WINDOW_UNVERIFIED, DESKTOP_OCCUPIED, visibleFollowUp } from "./browser-work.ts";
import { createSharedBrowser } from "./shared-vps-browser.ts";

const mixed = "Open navrachna website and find out which course do they offer?";
const owner = { threadId: "thread", generation: "first" };
const base = { eventId: "ev", provider: "codex", threadId: "thread", turnId: "one", createdAt: "2026-12-22T16:52:00Z" };
const start = { ...base, type: "item.started", itemType: "tool", title: "browser_navigate", itemId: "call", input: JSON.stringify({ url: "https://example.org/path?private=secret" }) } as const;
const result = { ...base, type: "item.completed", itemType: "tool", itemId: "call", ok: true } as const;
const end = { ...base, type: "turn.completed", ok: true } as const;
const setup = { owner, scope: "team/bot", text: mixed, continuing: false, busy: () => false, epoch: () => 1 };
const clean: (() => void)[] = [];
afterEach(() => { for (const cleanup of clean.splice(0).reverse()) cleanup(); });

describe("shared VPS browser intent", () => {
  it.each([
    ["Open Navrachana University's website.", "visible"], ["Open Gmail", "visible"], [mixed, "mixed"],
    ["Open bot browser", "window"], ["Please open your browser on the shared VPS.", "window"],
    ["Launch Qutebrowser", "window"], ["Open the browser window", "window"],
    ["Open the browser and navigate to example.org", "visible"],
    ["Open the browser and search for course listings", "mixed"],
    ["Open bot browser and open the Academics page", "visible"],
    ["Open Qutebrowser on https://example.org", "visible"],
    ["Don't open the browser", "background"], ["How do I open bot browser?", "context"],
    ["Please open https://example.org", "visible"], ["Can you visit example.org and compare plans?", "mixed"],
    ["Open Amazon and compare these laptops in the background", "mixed"],
    ["What does the university offer? Also open its website", "mixed"],
    ["What does 'open the website' mean?", "context"],
    ["Open https://example.org and use Playwright in parallel", "mixed"],
    ["Find the official website and open it", "mixed"],
    ["Open and summarize the website", "mixed"],
    ["Find and open the university website in the background", "background"],
    ["Find the official site and then open it in the background", "background"],
    ["Do a background search and open the official website on my VPS", "mixed"],
    ["Do not use Playwright, open this site visibly", "visible"],
    ["What courses does the university offer? Open its website as well.", "mixed"],
    ["Open the website and leave it open. No background research.", "visible"],
    ["Open https://example.org/check/prices", "visible"],
    ["Check the prices but do not open the website", "background"],
    ["Use Firefox to open this site", "visible"], ["Show me the website", "visible"],
    ["Check Amazon for the latest iPhone prices", "background"], ["What courses does Navrachana offer?", "background"],
    ["Check my recent emails", "account"], ["Check my Amazon orders", "account"],
    ["Tell me when the university opens", "background"], ["Use Playwright to open the website", "background"],
    ["Don't open this website", "background"], ["Open a website in the background", "background"],
    ["Explain how to open this site", "context"], ["Hello", "context"], ["Open the file", "context"],
    ["Translate “open the website”", "context"], ["Open the terminal", "context"],
    ["Use Chrome to visit Wikipedia", "context"],
  ])("%s → %s", (request, expected) => {
    expect(browserIntent(request)).toBe(expected);
  });

  it("disambiguates follow-ups with recent visible work", () => {
    expect(browserIntent("Open it", true)).toBe("visible");
    expect(browserIntent("Continue on this page", true)).toBe("visible");
    expect(browserIntent("Find cheaper alternatives", true)).toBe("context");
    expect(browserIntent("Open it")).toBe("context");
  });
});

describe("shared browser evidence", () => {
  it("keeps background output separate from trusted proof and ignores old generations and interrupted turns", () => {
    const turns = new BrowserTurns(":memory:");
    clean.push(() => turns.clear());
    const work = turns.begin(setup);
    expect(work.prompt).toMatch(/visibly.+Playwright in parallel/);
    work.event({ ...base, type: "turn.started" });
    expect(work.event({ ...start, title: "mcp__playwright__browser_navigate" })).toMatchObject({ browserActivity: { method: "playwright" } });
    work.event(result);
    work.event({ ...start, title: "verify_visible_page" });
    work.event(result);
    expect(work.event({ ...end, turnId: "old" })).toMatchObject({ ok: true });
    expect(work.event({ ...end, ok: false, stopReason: "interrupted" })).toMatchObject({ stopReason: "interrupted" });
    expect(work.event({ ...end, stopReason: "stop_sequence" })).toMatchObject({ ok: false, stopReason: PAGE_UNVERIFIED });
    expect(turns.event(end, owner.generation)).toMatchObject({ ok: false, stopReason: PAGE_UNVERIFIED });
    turns.begin({ ...setup, owner: { ...owner, generation: "second" }, text: "What courses does Navrachana offer?" });
    turns.end(owner);
    expect(turns.get({ ...owner, generation: "second" })).toBeDefined();
    expect(turns.event(end, "second")).toMatchObject({ ok: true });
  });

  it("requires visible work when the user accepts a previous offer without treating unrelated replies as consent", () => {
    const pending = [{ role: "bot", kind: "text", text: "**" + DESKTOP_OCCUPIED + "**" }];
    expect(visibleFollowUp("Yes please", pending)).toEqual({ continuing: true, text: "Open it" });
    const unverified = [{ role: "bot", kind: "text", text: "**" + PAGE_UNVERIFIED + "**" }];
    for (const reply of ["go use a desktop", "Please use the shared VPS desktop", "Try again on the desktop."]) {
      expect(visibleFollowUp(reply, unverified)).toEqual({ continuing: true, text: "Open it" });
      expect(visibleFollowUp(reply, []).text).toBe(reply);
    }
    for (const reply of ["Get desktop state", "Use my local desktop", "Don't use the desktop", "Use the desktop to open a file"]) {
      expect(visibleFollowUp(reply, unverified).text).toBe(reply);
    }
    expect(visibleFollowUp("No", pending).text).toBe("No");
    expect(visibleFollowUp("Yes", []).text).toBe("Yes");
    expect(visibleFollowUp("Open it", [{ role: "bot", kind: "text", text: "See https://example.org" }]).continuing).toBe(true);
    expect(visibleFollowUp("Open it", [{ tool: { name: "mcp__gmail__get_message", ok: true } }]).continuing).toBe(true);
    expect(visibleFollowUp("open it", [{ tool: { name: "browser_navigate", ok: true } }]).continuing).toBe(true);
  });

  it("keeps a pending site through desktop diagnostics without turning a standalone permission into a navigation", () => {
    const user = (text: string) => ({ role: "user", kind: "text", text });
    const bot = (text: string) => ({ role: "bot", kind: "text", text });
    const history = [user(mixed), bot("**" + PAGE_UNVERIFIED + "**"), user("go use a desktop"), bot("Unable to open"),
      user("Get shared desktop status"), bot("Available"), user("Get desktop state"), bot("Empty desktop"),
      user("Open bot browser"), bot("Opener unavailable")];
    const reply = "Let LeadBot use a browser";
    expect(visibleFollowUp(reply, [...history, user(reply)], "LeadBot").text).toBe("Open it");
    expect(visibleFollowUp(reply, history, "OtherBot").text).toBe(reply);
    expect(visibleFollowUp(reply, [], "LeadBot").text).toBe(reply);
    expect(visibleFollowUp("Yes", history, "LeadBot").text).toBe("Yes");
    for (const change of [user("Cancel"), user("Now check my email"), { tool: { name: "verify_visible_page", ok: true } }]) {
      expect(visibleFollowUp(reply, [...history, change], "LeadBot").text).toBe(reply);
    }
    expect(visibleFollowUp("Yes", [bot("**" + WINDOW_UNVERIFIED + "**")]).text).toBe("Open bot browser");
  });

  it("requires proof of a foreground window for a launch and never credits it as proof of a page", async () => {
    const openBrowser = createSharedBrowser({ alias: "fixture", container: "a".repeat(64), botId: "bot", session: "bot", prompt: mixed, notify() {} },
      async () => ({ stdout: JSON.stringify({ pid: 44, start: "77", window: 123, profileDevice: 1, profileInode: 3 }), stderr: "" }));
    const turns = new BrowserTurns(":memory:");
    clean.push(() => turns.clear());
    for (const text of ["Open bot browser", mixed]) {
      const work = turns.begin({ ...setup, text, openBrowser });
      await openBrowser(() => true);
      work.observed("open_bot_browser", {}, 1);
      work.observed("get_window_state", { window_id: 123 }, 1);
      expect(work.event(end)).toMatchObject({ ok: false, stopReason: work.windowOnly ? WINDOW_UNVERIFIED : PAGE_UNVERIFIED });
      work.confirm(1, "window");
      expect(work.event(end)).toMatchObject({ ok: text === "Open bot browser" });
      if (work.windowOnly) {
        expect(work.event({ ...end, stopReason: "interrupted", ok: false })).toMatchObject({ stopReason: "interrupted", ok: false });
      }
      work.beforeAction("click");
      expect(work.event(end)).toMatchObject({ ok: false });
    }
  });

  it("rejects a stale verification after a change of control", async () => {
    let epoch = 1;
    const openBrowser = createSharedBrowser({ alias: "fixture", container: "a".repeat(64), botId: "bot", session: "bot", prompt: mixed, notify() {} },
      async () => ({ stdout: JSON.stringify({ pid: 44, start: "77", window: 123, profileDevice: 1, profileInode: 3 }), stderr: "" }));
    const turns = new BrowserTurns(":memory:");
    const work = turns.begin({ ...setup, openBrowser, epoch: () => epoch });
    await openBrowser(() => true);
    work.observed("open_bot_browser", {}, epoch);
    work.observed("get_window_state", { window_id: 123 }, epoch);
    work.confirm(epoch, "page");
    expect(work.event(end)).toMatchObject({ ok: true });
    epoch++;
    expect(work.event(end)).toMatchObject({ ok: false });
  });
});

describe("numbered site diagnostics", () => {
  const intro = "Open the university website visibly on the shared VPS and research courses. Execute the actual tests.";
  const instructions = "\nReport PASS, PARTIAL, FAIL or BLOCKED with evidence.";
  const diagnostic = intro + "\n" + "Setup rules.\n".repeat(350) + Array.from({ length: 10 }, (_, i) =>
    "TEST " + String(i + 1).padStart(2, "0") + " — MEDIUM\nSite\nhttps://site" + i + ".example.org\nMethod: " +
    (i === 0 ? "Visible Qutebrowser\nIf search is blocked, continue to\nTest 02 using the official website directly." :
      i === 1 ? "Visible Qutebrowser + parallel Playwright" : i === 4 ? "Playwright MCP" : "Visible Qutebrowser")).join("\n") + instructions;
  const compact = "Run these browser tests.\n01 EASY | VISIBLE | one.example.org\n02 HARD | VISIBLE | two.example.org" + instructions;
  const response = (text: string) => ({ ...base, type: "item.completed", itemType: "assistant_text", text } as const);
  async function begin(text: string) {
    const openBrowser = createSharedBrowser({ alias: "fixture", container: "a".repeat(64), botId: "bot", session: "bot", prompt: text, notify() {} },
      async () => ({ stdout: JSON.stringify({ pid: 44, start: "77", window: 123, profileDevice: 1, profileInode: 3 }), stderr: "" }));
    const turns = new BrowserTurns(":memory:");
    clean.push(() => turns.clear());
    const work = turns.begin({ ...setup, text, openBrowser });
    work.event({ ...base, type: "turn.started" });
    await openBrowser(() => true);
    work.observed("open_bot_browser", {}, 1);
    work.observed("get_window_state", { window_id: 123 }, 1);
    work.confirm(1, "page", "first page");
    return work;
  }

  it("flags eight unattempted rows even if they were called partial after one successful foreground check", async () => {
    const work = await begin(diagnostic);
    expect(work.prompt).toContain("01, 02, 03, 04, 05, 06, 07, 08, 09, 10");
    expect(work.research).toBe(true);
    work.event(response("| 01 | Site | Not run | No | UNKNOWN | PARTIAL | No search | \n| 02 | Site | Both | Yes | PARTIAL |"));
    work.event(response("Test 05 — PARTIAL — Rendered after correcting the target.\n**03** — NOT RUN"));
    work.event(response("| 01 | UNKNOWN | 02 | open_bot_browser | FAIL |\n| 05 | 10:00 | 02 | click | SKIPPED |"));
    work.event({ ...response("04 PASS"), turnId: "old" });
    const result = work.event(end);
    expect(result).toMatchObject({ ok: false, stopReason: "Browser diagnostic incomplete. Missing or unrun tests: 01, 03, 04, 06, 07, 08, 09, 10." });
    if (result.type !== "turn.completed") throw new Error("Expected completion");
    expect(isBrowserPending(result.stopReason)).toBe(true);
    expect(browserPendingMessage(result.stopReason!)).not.toContain("open it");
    expect(isBrowserPending(result.stopReason + " private details")).toBe(false);
    for (const stopReason of ["interrupted", "provider_error", "rate_limit", "tool_timeout", "stop_failed"]) {
      expect(work.event({ ...end, stopReason, ok: false })).toMatchObject({ ok: false, stopReason });
    }
    expect(work.event({ ...end, stopReason: "cancelled" })).toMatchObject({ ok: true, stopReason: "cancelled" });
  });

  it("resumes only the missing IDs after an explicit request on the same conversation path", () => {
    const turns = new BrowserTurns(":memory:");
    clean.push(() => turns.clear());
    const request = { role: "user", kind: "text", text: diagnostic };
    const pending = (ids: string) => ({ role: "bot", kind: "text", text: browserPendingMessage("Browser diagnostic incomplete. Missing or unrun tests: " + ids + ".") });
    const history = [request, pending("01, 03"), request, pending("05")];
    const follow = { role: "user", kind: "text", text: "Continue the unfinished checks" };
    const work = turns.begin({ ...setup, ...visibleFollowUp(follow.text, [...history, follow]) });
    expect(work.prompt).toContain("Remaining test IDs: 05.");
    expect(work.research).toBe(true);
    expect(work.required).toBe(false);
    expect(work.event(end)).toMatchObject({ ok: false, stopReason: expect.stringContaining("05.") });
    work.event(response("| 05 | Site | PASS |"));
    expect(work.event(end)).toMatchObject({ ok: true });
    expect(visibleFollowUp("Continue", history)).toHaveProperty("resumedChecks");
    const restore = visibleFollowUp("Continue", [{ ...request, text: diagnostic + "\nReturn to the original Academics tab." }, pending("05")]);
    const remaining = turns.begin({ ...setup, ...restore });
    remaining.event(response("05 PASS"));
    expect(remaining.event(end)).toMatchObject({ ok: false, stopReason: PAGE_UNVERIFIED });
    expect(visibleFollowUp("Yes", history)).not.toHaveProperty("resumedChecks");
    expect(visibleFollowUp("Continue", [...history, { ...request, text: "Stop" }])).not.toHaveProperty("resumedChecks");
    expect(visibleFollowUp("Continue", [...history, request, { role: "bot", kind: "text", text: "Stopped" }])).not.toHaveProperty("resumedChecks");
    expect(visibleFollowUp("Continue", [request, pending("99")])).not.toHaveProperty("resumedChecks");
  });

  it("requires separate foreground evidence for passes on different sites and retains the final fresh-state requirement", async () => {
    const work = await begin(compact);
    work.confirm(1, "page", "first page");
    work.event(response("01. Site — **PASS**\n| TEST 02 | Site | PASS |"));
    expect(work.event(end)).toMatchObject({ ok: false, stopReason: expect.stringContaining("distinct foreground titles") });
    work.beforeAction("press_key");
    work.observed("get_window_state", { window_id: 123 }, 1);
    work.confirm(1, "page", "second page");
    expect(work.event(end)).toMatchObject({ ok: true });
    work.beforeAction("click");
    expect(work.event(end)).toMatchObject({ ok: false, stopReason: PAGE_UNVERIFIED });
  });

  it("tracks skipped background tests across multiple replies while accepting documented failures and blocks", async () => {
    const work = await begin(compact.replaceAll("VISIBLE", "BACKGROUND"));
    expect(work.required).toBe(false);
    work.event(response("01 FAIL - no data\n02 SKIPPED"));
    expect(work.event(end)).toMatchObject({ ok: false, stopReason: expect.stringContaining("02.") });
    work.event(response("| 02 | Site | Not run | BLOCKED | Access denied |"));
    expect(work.event(end)).toMatchObject({ ok: true });
  });

  it("ignores quoted plans, duplicate IDs and normal browser requests", async () => {
    for (const text of ["Explain this request.\n" + diagnostic, "Do not run these tests.\n" + compact,
      compact.replace("02 HARD", "01 HARD"), compact.replace(instructions, ""), mixed]) {
      const work = await begin(text);
      expect(work.prompt).not.toContain("Track all browser tests");
      expect(work.event(end)).toMatchObject({ ok: true });
    }
  });
});

describe("website compatibility", () => {
  it("remembers a rendering fallback across restarts without storing page identifiers and resets manually", () => {
    const dir = mkdtempSync(join(tmpdir(), "openbot-site-"));
    clean.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "compatibility.db");
    const turns = new BrowserTurns(file);
    const work = turns.begin(setup);
    work.event({ ...start, browserActivity: { method: "playwright" } });
    work.event({ ...result, ok: false, output: "Page crashed" });
    work.event({ ...start, title: "browser_evaluate", browserActivity: { method: "playwright" } });
    work.event(result);
    work.nativeRead = true;
    expect(work.event({ ...start, title: "agent_browser_open", itemId: "other" })).toMatchObject({ browserActivity: { method: "obscura", fallback: "rendering" } });
    work.event({ ...result, itemId: "other" });
    turns.clear();
    expect(readFileSync(file).toString()).not.toMatch(/team\/bot|example.org|secret|private/);
    const memory = new BrowserCompatibility(file);
    clean.push(() => memory.close());
    expect(memory.history(setup.scope, "Read EXAMPLE.org/news").get("example.org")).toContain("Obscura worked");
    expect(memory.history("other", "Read example.org").size).toBe(0);
    expect(memory.history(setup.scope, "Read another.org").size).toBe(0);
    memory.reset();
    expect(memory.history(setup.scope, "Read example.org").size).toBe(0);
  });

  it.each(["429", "403 Forbidden", "Please log in", "CAPTCHA", "Access denied", "connection timed out", "interrupted"])("ignores %s", error => {
    expect(renderingResult(false, error)).toBeUndefined();
  });

  it.each(["http://127.0.0.1", "http://localhost/x", "file:///foo", "https://u:p@host.com", "data:,text"])("ignores %s", url => {
    expect(publicSite(url)).toBeUndefined();
  });
});
