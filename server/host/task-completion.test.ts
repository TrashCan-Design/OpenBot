import { describe, expect, it } from "vitest";
import type { RuntimeEvent } from "../../shared/runtime-events.ts";
import type { TaskProgress, WireMessage } from "../../shared/wire.ts";
import { BrowserTurns, type BrowserWork } from "../browser-work.ts";
import { createTaskCompletion, type TaskCompletion } from "./task-completion.ts";

const base = { eventId: "event", provider: "codex", threadId: "thread", turnId: "turn", createdAt: "2026-12-23T12:00:00Z" };
const user = (text: string, id = "user"): WireMessage => ({ role: "user", kind: "text", at: 1, id, text });
const list = "Find five products for my desk.";
const partial = "1. Alpha\n2. Beta\n3. Gamma";
const all = partial + "\n4. Delta\n5. Epsilon";
const tasks = "Complete these tasks.\n1. Research tea.\n2. Compare coffee.\n3. List spices.";

function start(text: string, prior?: TaskProgress) {
  const source = user(text);
  const tracker = createTaskCompletion(source, [source], prior)!;
  const event = { ...base, type: "turn.started" } as const;
  tracker.observe(event, event);
  return tracker;
}

function send(tracker: TaskCompletion, event: RuntimeEvent, browser?: BrowserWork) {
  return tracker.observe(event, browser?.event(event) ?? event, browser);
}

function tool(tracker: TaskCompletion, title: string, ok = true, extra: { input?: string; summary?: string } = {}) {
  send(tracker, { ...base, type: "item.started", itemType: "tool", title, itemId: "tool", ...extra });
  send(tracker, { ...base, type: "item.completed", itemType: "tool", ok, itemId: "tool" });
}

function finish(tracker: TaskCompletion, text: string, browser?: BrowserWork, end = {}) {
  send(tracker, { ...base, type: "item.completed", itemType: "assistant_text", text }, browser);
  return send(tracker, { ...base, type: "turn.completed", ok: true, ...end }, browser);
}

describe("direct request completion", () => {
  it.each(["Hello", "Explain how to run the tests.", "Write a prompt.\n" + tasks, "Do not run the tests.",
    "Find five products. This is theoretical only.", "Find 100 products.", "run these tests as a dry run",
    "Can you explain these instructions?\n" + tasks, "Complete these tasks.\n1. Find X\n1. Find Y"])("leaves %s alone", text => {
    expect(createTaskCompletion(user(text), [])).toBeUndefined();
  });

  it("counts distinct results and keeps prompts, tool input and reply data out of the checkpoint", () => {
    const tracker = start(list);
    tool(tracker, "web_search", true, { input: "private" });
    expect(finish(tracker, partial + "\n4. Alpha\n5. **beta**")).toMatchObject({ ok: true });
    expect(tracker.automatic).toBe(true);
    expect(tracker.progress?.objectives.map(row => row.state)).toEqual(["completed", "completed", "completed", "pending", "pending"]);
    expect(JSON.stringify(tracker.progress)).not.toMatch(/desk|private|Alpha|Beta|Gamma/);
    const next = start(list, tracker.progress);
    expect(next.prompt(false)).toContain("Never repeat");
    expect(finish(next, all)).toMatchObject({ ok: true });
    expect(next.progress?.outcome).toBe("accounted");
    expect(next.automatic).toBe(false);
  });

  it("keeps saved result lookups read-only during completion checks", () => {
    const tracker = start(list);
    tool(tracker, "web_search");
    tool(tracker, "mcp__agents__tool_result_read");
    finish(tracker, partial);
    expect(tracker.automatic).toBe(true);
  });

  it("adds new results to the same request and ignores repeated items in a follow-up", () => {
    const first = start(list);
    finish(first, partial);
    const source = user(list);
    const reply: WireMessage = { ...user(partial, "reply"), role: "bot", turnTerminal: true,
      requestMessageId: source.id, taskProgress: first.progress };
    const next = createTaskCompletion(source, [source, reply], first.progress)!;
    send(next, { ...base, type: "turn.started" });
    finish(next, "4. Alpha\n5. Delta");
    expect(next.progress?.objectives.filter(row => row.state === "completed")).toHaveLength(4);
    expect(next.automatic).toBe(true);
    const last = createTaskCompletion(source, [source, reply, { ...reply, id: "second", text: "4. Delta", taskProgress: next.progress }], next.progress)!;
    send(last, { ...base, type: "turn.started" });
    finish(last, "5. Epsilon");
    expect(last.progress?.outcome).toBe("accounted");
  });

  it("stops at one follow-up with no progress and at two with partial progress", () => {
    const first = start(list);
    finish(first, "1. Alpha");
    const repeated = start(list, first.progress);
    expect(finish(repeated, "1. Alpha")).toMatchObject({ ok: false });
    expect(repeated.progress?.outcome).toBe("no-progress");
    expect(repeated.automatic).toBe(false);
    const second = start(list, first.progress);
    finish(second, partial);
    expect(second.automatic).toBe(true);
    const third = start(list, second.progress);
    expect(finish(third, partial + "\n4. Delta")).toMatchObject({ ok: false });
    expect(third.progress?.outcome).toBe("limit");
    expect(third.automatic).toBe(false);
  });

  it("counts a Markdown table by distinct first-column results and ignores a numbered activity log", () => {
    const tracker = start("List three products. Include a comparison table and provide source links.");
    finish(tracker, "| Product | Description |\n| --- | --- |\n| Alpha | One |\n| Beta | Two |\n| Alpha | Three |\n## Action log\n1. Read results");
    expect(tracker.progress?.objectives).toEqual([
      { id: "1", state: "completed" }, { id: "2", state: "completed" }, { id: "3", state: "pending" },
      { id: "table", state: "completed" }, { id: "links", state: "pending" },
    ]);
  });

  it("asks only for the missing deliverable once the original action is confirmed", () => {
    const text = "Run the tests and include a chronological log.";
    const first = start(text);
    tool(first, "Bash", true, { summary: "pnpm test" });
    finish(first, "Tests passed");
    expect(first.automatic).toBe(true);
    const second = start(text, first.progress);
    expect(second.prompt(false)).toContain("Do not repeat any actions or call tools");
    finish(second, "### Chronological log\n1. Ran pnpm test successfully.");
    expect(second.progress?.outcome).toBe("accounted");
  });

  it("resumes only omitted IDs and keeps explicit failures and blockers separate", () => {
    const first = start(tasks);
    finish(first, "1. FAILED — no response\n2. Not run\n3. BLOCKED — offline");
    expect(first.progress?.objectives.map(row => row.state)).toEqual(["failed", "pending", "blocked"]);
    const next = start(tasks, first.progress);
    expect(next.prompt(false)).toContain("Remaining objectives 2.");
    finish(next, "1. Not run this round\n2. Compared both roasts.\n3. Not run this round");
    expect(next.progress?.objectives.map(row => row.state)).toEqual(["failed", "completed", "blocked"]);
    expect(next.automatic).toBe(false);
  });

  it("keeps progress on the original conversation path for an explicit resume", () => {
    const first = start(tasks);
    finish(first, "1. Done.");
    const reply: WireMessage = JSON.parse(JSON.stringify({ ...user("partial", "reply"), role: "bot", turnTerminal: true,
      requestMessageId: "user", taskProgress: first.progress }));
    const path = [user(tasks), reply];
    const current = user("Continue", "continue");
    const next = createTaskCompletion(current, path)!;
    expect(next.prompt(false)).toContain("Remaining objectives 2, 3.");
    expect(next.round).toBe(0);
    expect(createTaskCompletion(current, [reply])).toBeUndefined();
    expect(createTaskCompletion(current, [...path, user("new request", "other")])).toBeUndefined();
    expect(createTaskCompletion({ ...current, sender: { name: "Somebody", id: "other" } }, path)).toBeUndefined();
    expect(createTaskCompletion(user("Yes", "other"), path)).toBeUndefined();
    expect(createTaskCompletion({ ...user(tasks), peerAsk: { botId: "other", name: "Other" } }, [])).toBeUndefined();
  });

  it.each(["tool_timeout", "interrupted", "cancelled", "rate_limit", "auth_required", "provider_error", "max_tokens"])("never relaunches after %s", stopReason => {
    const tracker = start(tasks);
    expect(finish(tracker, "1. Done", undefined, { ok: false, stopReason })).toMatchObject({ ok: false, stopReason });
    expect(tracker.progress?.outcome).toBe("interrupted");
    expect(tracker.automatic).toBe(false);
  });

  it("never auto-continues an open call, a write, a denial, or a question", () => {
    for (const event of [
      { ...base, type: "item.started", itemType: "tool", itemId: "unknown", title: "Read" },
      { ...base, type: "request.resolved", behavior: "deny", source: "user" },
      { ...base, type: "request.opened", requestType: "question", tool: "ask", summary: "question" },
      { ...base, type: "runtime.error", message: "Lost connection" },
    ] as const) {
      const tracker = start(list);
      send(tracker, event);
      finish(tracker, partial);
      expect(tracker.automatic).toBe(false);
    }
    const write = start(list);
    tool(write, "send_email");
    finish(write, partial);
    expect(write.automatic).toBe(false);
    for (const text of ["Please approve first.", "Should I proceed?", "You took control.", "CAPTCHA required."]) {
      const tracker = start(list);
      finish(tracker, text);
      expect(tracker.automatic).toBe(false);
    }
  });

  it.each([list + " Do not continue.", "Complete these tasks.\n1. Send an email.\n2. Publish it."])("respects limits on %s", text => {
    const tracker = start(text);
    finish(tracker, "1. Alpha");
    expect(tracker.automatic).toBe(false);
  });

  it("requires a successful test invocation for a successful execution claim", () => {
    const tracker = start("Run the tests.");
    send(tracker, { ...base, turnId: "stale", type: "item.completed", itemType: "tool", itemId: "old", ok: true });
    finish(tracker, "Everything passed!");
    expect(tracker.progress?.objectives[0]!.state).toBe("pending");
    expect(tracker.automatic).toBe(true);
    const next = start("Run the tests.", tracker.progress);
    tool(next, "Bash", true, { summary: "pnpm test --run" });
    finish(next, "The test suite passed.");
    expect(next.progress?.outcome).toBe("accounted");
    expect(next.automatic).toBe(false);
    const wrong = start("Run the tests.");
    tool(wrong, "Bash", true, { summary: "echo pnpm test" });
    expect(finish(wrong, "Tests passed")).toMatchObject({ ok: false });
    expect(wrong.automatic).toBe(false);
    const failed = start("Run the tests.");
    tool(failed, "Bash", false, { summary: "pnpm test" });
    expect(finish(failed, "Tests passed")).toMatchObject({ ok: false });
    expect(failed.automatic).toBe(false);
  });

  it("recognizes a command wrapped by the provider and ignores mentions in unrelated tool summaries", () => {
    const tracker = start("Run the tests.");
    tool(tracker, "/bin/bash -lc 'pnpm test'");
    finish(tracker, "Tests passed.");
    expect(tracker.progress?.objectives[0]?.state).toBe("completed");
    const unrelated = start("Run the tests.");
    tool(unrelated, "web_search", true, { summary: "pnpm test" });
    finish(unrelated, "Tests passed.");
    expect(unrelated.progress?.objectives[0]?.state).toBe("pending");
  });
});

const diagnostic = "Run these browser tests.\n" + Array.from({ length: 10 }, (_, i) =>
  String(i + 1).padStart(2, "0") + " EASY | " + (i === 1 ? "VISIBLE" : "BACKGROUND") + " | site" + (i + 1) + ".example.org").join("\n")
  + "\nReport PASS, PARTIAL, FAIL or BLOCKED with evidence.";

function desktop(tracker: TaskCompletion, busy = false) {
  const browser = new BrowserTurns(":memory:").begin({ owner: { threadId: "thread", generation: "one" }, scope: "scope",
    text: diagnostic, continuing: false, busy: () => busy, epoch: () => 1, resumedChecks: tracker.plan.checks });
  browser.event({ ...base, type: "turn.started" });
  return browser;
}

describe("multi-site execution evidence", () => {
  it("continues the eight unattempted sites after a Luna-style report without replaying tests 02 and 05", () => {
    const tracker = start(diagnostic + "\nNever automatically repeat an action whose outcome is unknown.");
    const browser = desktop(tracker);
    tool(tracker, "mcp__computer__open_bot_browser", false);
    tool(tracker, "mcp__computer__get_desktop_state");
    tool(tracker, "mcp__computer__open_bot_browser");
    tool(tracker, "mcp__playwright__browser_navigate", true, { input: JSON.stringify({ url: "https://site5.example.org" }) });
    finish(tracker, "No recovery required. CAPTCHA: none\n| 01 | Site | Not run | PARTIAL |\n02 PARTIAL\n05 PARTIAL", browser);
    expect(tracker.automatic).toBe(true);
    const next = start(diagnostic, tracker.progress);
    expect(next.plan.checks?.prompt).toContain("Remaining test IDs: 01, 03, 04, 06, 07, 08, 09, 10.");
    expect(next.plan.checks?.visible).toBe(false);
    expect(next.plan.checks?.background).toBe(true);
  });

  it("rejects a foreground pass based on Playwright alone", () => {
    const tracker = start(diagnostic);
    const browser = desktop(tracker);
    tool(tracker, "mcp__playwright__browser_navigate", true, { input: JSON.stringify({ url: "https://site2.example.org" }) });
    expect(finish(tracker, "02 PASS", browser)).toMatchObject({ ok: false });
    expect(tracker.progress?.objectives[1]!.state).toBe("unverified");
    expect(tracker.automatic).toBe(false);
  });

  it("does not let an unrelated or unspecified browser navigation prove a pass on another site", () => {
    const tracker = start(diagnostic);
    const browser = desktop(tracker);
    tool(tracker, "mcp__playwright__browser_navigate", true, { input: JSON.stringify({ url: "https://site1.example.org" }) });
    tool(tracker, "mcp__playwright__browser_navigate");
    finish(tracker, "01 PASS\n03 PASS", browser);
    expect(tracker.progress?.objectives[0]!.state).toBe("completed");
    expect(tracker.progress?.objectives[2]!.state).toBe("unverified");
    expect(tracker.automatic).toBe(false);
  });

  it("pauses for desktop handover and keeps genuine provider failures intact", () => {
    const tracker = start(diagnostic);
    finish(tracker, "02 PARTIAL", desktop(tracker, true));
    expect(tracker.automatic).toBe(false);
    const cancelled = start(diagnostic);
    expect(finish(cancelled, "02 PARTIAL", desktop(cancelled), { ok: false, stopReason: "tool_timeout" })).toMatchObject({ ok: false, stopReason: "tool_timeout" });
    expect(cancelled.automatic).toBe(false);
  });
});
