import { expect, it } from "vitest";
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
