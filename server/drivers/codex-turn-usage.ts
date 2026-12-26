interface Counts {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  reasoningOutputTokens?: number;
}

interface Report {
  total?: Counts;
  last?: Counts;
  modelContextWindow?: number;
}

const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const valid = (c?: Counts): c is Counts => !!c && count(c.inputTokens) && count(c.outputTokens);

function difference(total: Counts, before: Counts) {
  const input = total.inputTokens - before.inputTokens;
  const output = total.outputTokens - before.outputTokens;
  if (input < 0 || output < 0) return;
  const cache = count(total.cachedInputTokens) && count(before.cachedInputTokens)
    ? total.cachedInputTokens - before.cachedInputTokens : undefined;
  const reasoning = count(total.reasoningOutputTokens) && count(before.reasoningOutputTokens)
    ? total.reasoningOutputTokens - before.reasoningOutputTokens : undefined;
  return { input, output, ...(count(cache) && cache <= input ? { cachedInput: cache } : {}),
    ...(count(reasoning) ? { reasoning } : {}) };
}

const empty: Counts = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningOutputTokens: 0 };

export class CodexTurnUsage {
  private baseline?: Counts;
  private reportedTotal = false;
  current?: ReturnType<typeof difference>;
  source: "new" | "restored" | "inferred" | "unknown" = "unknown";

  start() {
    this.baseline = empty;
    this.source = "new";
  }

  restore(total: Counts) {
    if (!valid(total)) return;
    this.baseline = total;
    this.source = "restored";
  }

  update({ total, last, modelContextWindow }: Report) {
    if (!valid(total)) {
      if (valid(last) && !this.reportedTotal) this.current = difference(last, empty);
      return;
    }
    // Codex can omit the pre-turn thread total on resume. Only the last call is attributable then.
    if (!this.baseline) {
      const carried = valid(last) && last.inputTokens > 0 ? difference(total, last) : undefined;
      if (!carried) {
        this.baseline = total;
        return;
      }
      this.source = "inferred";
      this.baseline = { inputTokens: carried.input, outputTokens: carried.output,
        cachedInputTokens: carried.cachedInput, reasoningOutputTokens: carried.reasoning };
    }
    const usage = difference(total, this.baseline);
    if (!usage || (this.reportedTotal && this.current && (usage.input < this.current.input || usage.output < this.current.output))) return;
    const baseline = !this.reportedTotal ? difference(this.baseline, empty) : undefined;
    this.reportedTotal = true;
    this.current = usage;
    return {
      ...(baseline ? { baseline: { ...baseline, cachedInput: baseline.cachedInput ?? 0 } } : {}),
      input: total.inputTokens, output: total.outputTokens,
      ...(usage.cachedInput !== undefined ? { cachedInput: total.cachedInputTokens } : {}),
      ...(usage.reasoning !== undefined ? { reasoning: total.reasoningOutputTokens } : {}),
      ...(count(last?.inputTokens) ? { contextTokens: last.inputTokens } : {}),
      ...(count(modelContextWindow) && modelContextWindow > 0 ? { contextWindow: modelContextWindow } : {}),
    };
  }
}
