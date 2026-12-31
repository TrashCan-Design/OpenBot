// OpenCode 1.18.25 excludes cache reads from inputTokens. Other agents already include them.
export function promptCounts(input: number, output: number, usage: { cachedReadTokens?: unknown; totalTokens?: unknown }) {
  const cached = usage.cachedReadTokens;
  if (typeof cached !== "number" || !Number.isSafeInteger(cached) || cached < 0) return { input, output };
  const exclusive = typeof usage.totalTokens !== "number" || usage.totalTokens >= input + output + cached;
  return { input: exclusive ? input + cached : input, output, cachedInput: exclusive ? cached : Math.min(cached, input) };
}
