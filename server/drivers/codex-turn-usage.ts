import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readRollout, type RolloutMark } from "./codex-unsupported-calls.ts";
import { writeFileAtomic } from "../atomic.ts";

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
  private receipt?: string;
  private saved = false;
  private reportedTotal = false;
  current?: ReturnType<typeof difference>;
  source: "new" | "restored" | "inferred" | "unknown" = "unknown";

  bind(dataDir: string, instance: string, thread: string, native: string, resumed: boolean) {
    const key = createHash("sha256").update(JSON.stringify([instance, thread, native])).digest("hex");
    this.receipt = join(dataDir, "codex-usage", key + ".json");
    if (!resumed) return this.start();
    try {
      this.restore(JSON.parse(readFileSync(this.receipt, "utf8")));
      this.saved = !!this.baseline;
    } catch {}
  }

  // Codex 0.179.0 writes token_count to the native session even if resume omits the usage notification.
  restoreFromRollout(mark: RolloutMark | null) {
    if (this.baseline || !mark?.offset) return;
    const length = Math.min(256 * 1024, mark.offset);
    const offset = mark.offset - length;
    const chunk = readRollout({ path: mark.path, offset }, length);
    if (!chunk || chunk.from !== offset) return;
    const lines = chunk.bytes.toString("utf8").split("\n");
    for (let i = lines.length - 1; i >= (offset ? 1 : 0); i--) {
      const line = lines[i]!;
      if (!line.includes('"token_count"')) continue;
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      if (record?.type !== "event_msg" || record.payload?.type !== "token_count") continue;
      const total = record.payload.info?.total_token_usage;
      if (!total) continue;
      this.restore({ inputTokens: total.input_tokens, outputTokens: total.output_tokens,
        cachedInputTokens: total.cached_input_tokens, reasoningOutputTokens: total.reasoning_output_tokens });
      this.saved = !!this.baseline;
      return;
    }
  }

  private save(total: Counts) {
    if (!this.receipt) return;
    const { inputTokens, outputTokens, cachedInputTokens, reasoningOutputTokens } = total;
    try {
      mkdirSync(dirname(this.receipt), { recursive: true, mode: 0o700 });
      writeFileAtomic(this.receipt, JSON.stringify({ inputTokens, outputTokens,
        cachedInputTokens: count(cachedInputTokens) ? cachedInputTokens : undefined,
        reasoningOutputTokens: count(reasoningOutputTokens) ? reasoningOutputTokens : undefined }),
        { mode: 0o600, durable: false });
    } catch {}
  }

  start() {
    this.baseline = empty;
    this.source = "new";
  }

  restore(total: Counts) {
    if (!valid(total)) return;
    if (this.saved && this.baseline?.inputTokens === total.inputTokens && this.baseline.outputTokens === total.outputTokens) {
      total = { ...this.baseline, ...total };
    }
    this.saved = false;
    this.baseline = total;
    this.source = "restored";
  }

  update({ total, last, modelContextWindow }: Report) {
    if (!valid(total)) {
      if (valid(last) && !this.reportedTotal) this.current = difference(last, empty);
      return;
    }
    if (this.saved && !this.reportedTotal && this.baseline && !difference(total, this.baseline)) {
      this.baseline = undefined;
      this.source = "unknown";
    }
    // Codex can omit the pre-turn thread total on resume. Only the last call is attributable then.
    if (!this.baseline) {
      const carried = valid(last) && (last.inputTokens > 0 || last.outputTokens > 0) ? difference(total, last) : undefined;
      if (!carried) {
        this.baseline = total;
        this.save(total);
        return;
      }
      this.source = "inferred";
      this.baseline = { inputTokens: carried.input, outputTokens: carried.output,
        cachedInputTokens: carried.cachedInput, reasoningOutputTokens: carried.reasoning };
    }
    const usage = difference(total, this.baseline);
    if (!usage || (this.reportedTotal && this.current && (usage.input < this.current.input || usage.output < this.current.output))) return;
    if (!this.reportedTotal && usage.cachedInput === undefined && valid(last)
        && last.inputTokens === usage.input && last.outputTokens === usage.output
        && count(last.cachedInputTokens) && last.cachedInputTokens <= usage.input
        && count(total.cachedInputTokens) && total.cachedInputTokens >= last.cachedInputTokens
        && total.cachedInputTokens - last.cachedInputTokens <= this.baseline.inputTokens) {
      this.baseline = { ...this.baseline, cachedInputTokens: total.cachedInputTokens - last.cachedInputTokens };
      usage.cachedInput = last.cachedInputTokens;
    }
    this.save(total);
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
