import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { rolloutMark } from "./codex-unsupported-calls.ts";
import { CodexTurnUsage } from "./codex-turn-usage.ts";

const counts = (inputTokens: number, cachedInputTokens: number, outputTokens: number, reasoningOutputTokens: number) =>
  ({ inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens });

it("infers the missing resume baseline once and counts subsequent deltas once", () => {
  const meter = new CodexTurnUsage();
  const first = { total: counts(32_000, 19_000, 140, 50), last: counts(16_000, 15_000, 40, 10) };
  expect(meter.update(first)).toMatchObject({ baseline: { input: 16_000, cachedInput: 4_000, output: 100, reasoning: 40 }, contextTokens: 16_000 });
  expect(meter.source).toBe("inferred");
  expect(meter.update(first)).not.toHaveProperty("baseline");
  expect(meter.current).toEqual({ input: 16_000, cachedInput: 15_000, output: 40, reasoning: 10 });
  const next = { total: counts(50_000, 34_500, 195, 70), last: counts(18_000, 15_500, 55, 20) };
  expect(meter.update(next)).toMatchObject({ input: 50_000, contextTokens: 18_000 });
  meter.update(next);
  meter.update(first);
  expect(meter.current).toEqual({ input: 34_000, cachedInput: 30_500, output: 95, reasoning: 30 });
});

it("keeps the full turn when a new or explicitly restored thread reports several passes together", () => {
  const meter = new CodexTurnUsage();
  meter.start();
  const combined = { total: counts(89_000, 60_000, 301, 100), last: counts(38_000, 30_000, 180, 60) };
  meter.update(combined);
  expect(meter.current?.input).toBe(89_000);
  const resumed = new CodexTurnUsage();
  resumed.restore(counts(16_000, 8_000, 20, 5));
  resumed.update(combined);
  expect(resumed.current).toEqual({ input: 73_000, cachedInput: 52_000, output: 281, reasoning: 95 });
});

it("does not report an entire historical total or guess missing cache and reasoning counts", () => {
  const meter = new CodexTurnUsage();
  const total = counts(8_000_000, 7_100_000, 95_000, 900);
  expect(meter.update({ total })).toBeUndefined();
  expect(meter.current).toBeUndefined();
  expect(meter.source).toBe("unknown");
  const partial = new CodexTurnUsage();
  const report = partial.update({ total, last: { inputTokens: 20, outputTokens: 2 } });
  expect(partial.current).toEqual({ input: 20, output: 2 });
  expect(report).not.toHaveProperty("cachedInput");
  expect(report).not.toHaveProperty("reasoning");
});

it("uses the latest last-only snapshot until a total arrives and emits the baseline with that total", () => {
  const meter = new CodexTurnUsage();
  meter.restore(counts(16_000, 14_000, 100, 10));
  meter.update({ last: counts(100, 20, 10, 5) });
  meter.update({ last: counts(200, 40, 20, 8) });
  expect(meter.current?.input).toBe(200);
  const report = meter.update({ total: counts(16_300, 14_060, 130, 23), last: counts(200, 40, 20, 8) });
  expect(report?.baseline).toEqual({ input: 16_000, cachedInput: 14_000, output: 100, reasoning: 10 });
  meter.update({ last: counts(200, 40, 20, 8) });
  expect(meter.current).toEqual({ input: 300, cachedInput: 60, output: 30, reasoning: 13 });
});

it("counts all calls from persisted totals even with a partial or absent last call", ({ onTestFinished }) => {
  const folder = mkdtempSync(join(tmpdir(), "codex-usage-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const first = new CodexTurnUsage();
  first.bind(folder, "bot", "task", "native", false);
  first.update({ total: counts(17_972, 9_216, 28, 13) });
  const resumed = new CodexTurnUsage();
  resumed.bind(folder, "bot", "task", "native", true);
  const report = resumed.update({ total: counts(55_278, 45_229, 334, 112), last: counts(19_259, 18_044, 254, 74) });
  expect(report).toMatchObject({ baseline: { input: 17_972, cachedInput: 9_216, output: 28 }, contextTokens: 19_259 });
  expect(resumed.current).toEqual({ input: 37_306, cachedInput: 36_013, output: 306, reasoning: 99 });
  const next = new CodexTurnUsage();
  next.bind(folder, "bot", "task", "native", true);
  next.update({ total: counts(55_300, 45_230, 340, 114) });
  expect(next.current).toEqual({ input: 22, cachedInput: 1, output: 6, reasoning: 2 });
  const distinct = new CodexTurnUsage();
  distinct.bind(folder, "bot", "task", "another", true);
  expect(distinct.source).toBe("unknown");
  const authoritative = new CodexTurnUsage();
  authoritative.bind(folder, "bot", "task", "native", true);
  authoritative.restore(counts(90, 20, 15, 0));
  authoritative.update({ total: counts(120, 28, 26, 1), last: counts(0, 0, 0, 0) });
  expect(authoritative.current).toEqual({ input: 30, cachedInput: 8, output: 11, reasoning: 1 });
});

it("recovers pre-upgrade totals only from the native thread before this turn started", ({ onTestFinished }) => {
  const folder = mkdtempSync(join(tmpdir(), "codex-usage-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, "rollout.jsonl");
  const line = (input: number) => JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: {
    total_token_usage: { input_tokens: input, output_tokens: 50, cached_input_tokens: 80, reasoning_output_tokens: 5 },
  } } }) + "\n";
  writeFileSync(path, line(80) + line(100) + '{"type":"token_count"}\n');
  const mark = rolloutMark(path);
  appendFileSync(path, line(150));
  const meter = new CodexTurnUsage();
  meter.restoreFromRollout(mark);
  expect(meter.update({ total: counts(150, 100, 55, 8) })?.baseline?.input).toBe(100);
  expect(meter.current).toEqual({ input: 50, cachedInput: 20, output: 5, reasoning: 3 });
});

it("recovers incomplete cache counters from a matching call and counts output-only updates", () => {
  const meter = new CodexTurnUsage();
  meter.restore({ inputTokens: 1_000, outputTokens: 10 });
  const report = meter.update({ total: counts(1_020, 915, 14, 1), last: counts(20, 15, 4, 1) });
  expect(report).toMatchObject({ baseline: { cachedInput: 900 }, cachedInput: 915 });
  expect(meter.current).toEqual({ input: 20, cachedInput: 15, output: 4 });
  const output = new CodexTurnUsage();
  output.update({ total: counts(500, 250, 30, 8), last: counts(0, 0, 4, 1) });
  expect(output.current).toEqual({ input: 0, cachedInput: 0, output: 4, reasoning: 1 });
});
