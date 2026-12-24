import { it, expect } from "vitest";
import { EXCERPT_SUMMARY_HEADER, type WireMessage } from "../shared/wire.ts";
import { contextSafeguards, summaryProtection } from "./context-continuity.ts";
import { selectReplay, type ReplayEntry } from "./context-rebuild.ts";
import { foldPoint } from "./compaction-summary.ts";

const messages: WireMessage[] = [
  { id: "source", at: 1, role: "user", kind: "text", text: "Research the sites. Never submit." },
  { id: "action", at: 2, role: "bot", kind: "activity", tool: { itemId: "test", name: "click", ok: false, output: "Timed out" } },
  { id: "response", at: 3, role: "bot", kind: "text", text: "Partial report", taskProgress: {
    sourceId: "source", round: 0, outcome: "incomplete", objectives: [{ id: "01", state: "completed" }, { id: "02", state: "pending" }],
  } },
];
const history = (source: WireMessage[]) => {
  const guard = contextSafeguards(source);
  return source.filter(m => m.kind === "text").map((m): ReplayEntry => ({ id: m.id, role: m.role === "user" ? "user" : "assistant", text: m.text!, ...guard(m) }));
};
const recent: ReplayEntry[] = Array.from({ length: 12 }, (_, i) => ({ id: String(i), role: "user", text: "next " + i }));

it("delivers the uncertain-action warning once even when the original request fits in a fresh session", () => {
  const entries = history(messages);
  const result = selectReplay(entries);
  const delivered = result.transcript.map(e => e.text).join("\n");
  expect(delivered.match(/Do not replay/g)).toHaveLength(1);
  expect(delivered).toContain('"pending":["02"]');
  expect(result.representedIds).toEqual(["source", "response"]);
  expect(selectReplay(entries, { excludedIds: new Set(["source"]) }).transcript.some(e => e.text.includes("Do not replay"))).toBe(false);
});

it("keeps a warning and a pending task when a single oversized recent message fills the replay budget", () => {
  const entries = [...history(messages), { ...recent[0]!, text: "long ".repeat(5000) + "latest" }];
  for (const budgetBytes of [1_024, 4_096, 24_000]) {
    const result = selectReplay(entries, { budgetBytes });
    const text = result.inline.map(e => e.text).join("\n");
    expect(text).toContain("Do not replay");
    if (budgetBytes >= 4_096) {
      expect(text).toContain("Never submit");
      expect(text).toContain('"pending":["02"]');
    }
    expect(text).toContain("latest");
    expect(result.representedIds).toEqual(["0"]);
    expect(result.inline.reduce((n, e) => n + Buffer.byteLength(e.text) + 16, 0)).toBeLessThanOrEqual(budgetBytes);
  }
});

it("keeps active source instructions out of automatic folds and records gaps without crediting omitted messages", () => {
  const entries = [...history(messages), ...recent];
  const original = structuredClone(entries);
  expect(foldPoint(entries)).toBeNull();
  const selected = selectReplay(entries, { budgetBytes: 4_096, maxMessages: 4 });
  const text = selected.transcript.map(e => e.text).join("\n");
  expect(text).toContain("Never submit");
  expect(text).toContain("Do not replay");
  expect(text).toContain('"pending":["02"]');
  expect(text).toContain("next 11");
  expect(selected.representedIds).toEqual(["8", "9", "10", "11"]);
  expect(entries).toEqual(original);
  expect(selectReplay(entries, { maxMessages: 4, excludedIds: new Set(["source"]) }).transcript[0]?.text).not.toContain("Never submit");
});

it("uses only the latest task receipt and refuses lossy automatic summaries of protected instructions", () => {
  const done = history([...messages, { ...messages[2]!, id: "done", taskProgress: {
    sourceId: "source", outcome: "accounted", round: 1, objectives: [{ id: "01", state: "completed" }, { id: "02", state: "completed" }],
  } }]);
  expect(foldPoint([...done, ...recent])).not.toBeNull();
  const summary = summaryProtection(done, false)?.("older facts");
  expect(summary).toContain("Never submit");
  expect(summary).toContain('"completed":["01","02"]');
  expect(summary).not.toContain("pending");
  done[0]!.text = "never repeat ".repeat(600);
  expect(summaryProtection(done, false)).toBeUndefined();
  expect(Buffer.byteLength(summaryProtection(done, true)!("old facts"))).toBeLessThanOrEqual(6000);
});

it("retains older pending restrictions and evidence across consecutive folds with the excerpt label intact", () => {
  const done = history([...messages,
    { ...messages[0]!, id: "other", text: "Research another site" },
    { ...messages[2]!, id: "report", text: "Program list https://example.org/courses", taskProgress: {
      sourceId: "other", outcome: "accounted", round: 0, objectives: [{ id: "01", state: "completed" }],
    } },
  ]);
  expect(foldPoint([...done, ...recent])).not.toBeNull();
  const protect = summaryProtection(done, false)!;
  for (const draft of ["First summary", "New summary"]) {
    const next = protect(EXCERPT_SUMMARY_HEADER + "\n" + draft);
    expect(next.startsWith(EXCERPT_SUMMARY_HEADER)).toBe(true);
    expect(next).toContain("Never submit");
    expect(next).toContain('"pending":["02"]');
    expect(next).toContain("https://example.org/courses");
  }
});
