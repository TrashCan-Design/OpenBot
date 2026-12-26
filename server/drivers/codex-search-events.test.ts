import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { CodexSearchEvents } from "./codex-search-events.ts";

const line = (type: string, turn = "current", id = "call") => JSON.stringify({ type: "response_item", payload: {
  type, call_id: id, status: "completed", execution: "client", arguments: { query: "private query" },
  internal_chat_message_metadata_passthrough: { turn_id: turn },
} }) + "\n";

it.each([false, true])("reports the current turn once across partial rollout writes (existing file %s)", exists => {
  const folder = mkdtempSync(join(tmpdir(), "codex-search-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, "rollout.jsonl");
  if (exists) writeFileSync(path, line("tool_search_call", "current", "old"));
  const events: unknown[] = [];
  const searches = new CodexSearchEvents(event => events.push(event));
  searches.track(path);
  searches.scan("current");
  const call = line("tool_search_call");
  appendFileSync(path, line("tool_search_call", "another") + line("tool_search_output", "another") + call.slice(0, 41));
  searches.scan("current");
  expect(events).toEqual([]);
  appendFileSync(path, call.slice(41));
  searches.scan("current");
  expect(events).toEqual([{ type: "item.started", itemType: "tool", title: "tool_search", itemId: "codex-search-1" }]);
  appendFileSync(path, line("tool_search_output"));
  searches.scan("current");
  searches.observe({ type: "toolSearch", callId: "call" });
  searches.scan("current");
  expect(events).toHaveLength(2);
  expect(events[1]).toEqual({ type: "item.completed", itemType: "tool", itemId: "codex-search-1", ok: true });
});

it("accepts a completed hosted search without a separate start and ignores unrelated output", () => {
  const events: unknown[] = [];
  const searches = new CodexSearchEvents(event => events.push(event));
  searches.observe({ type: "tool_search_output", id: "orphan" });
  searches.observe({ type: "tool_search_call", id: "private", execution: "server", status: "failed" });
  expect(events).toHaveLength(2);
  expect(events[1]).toMatchObject({ type: "item.completed", ok: false });
});
