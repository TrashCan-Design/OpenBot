import { object } from "../trajectories/sanitize.ts";
import { trajectorySink } from "../trajectories/capture.ts";
import { hostScope, parseJournalEntry, type JournalCapability, type JournalScope } from "../saved-steps/journal.ts";
import type { JournalEntry } from "../saved-steps/driver-wire.ts";
import { COMPUTER_JOURNAL_PATH } from "../saved-steps/journal-tap.ts";
import { PASS, type RouteHandler } from "./table.ts";

export function createComputerJournalRoutes(deps: {
  capability: JournalCapability;
  readBody(): Promise<unknown>;
  record(scope: JournalScope, entry: JournalEntry): void;
  enabled(): boolean;
}): RouteHandler {
  // Known open risk: the bearer reaches the engine with the bridge's environment, so an engine that reads it can add
  // entries. The gate-check count and the saveability rules bound what a forged entry can make a replay do.
  return async ({ res, path, method, json }) => {
    if (path !== COMPUTER_JOURNAL_PATH || method !== "POST") return PASS;
    const scope = hostScope(deps.capability);
    const recorder = deps.capability.kind === "computer" ? trajectorySink() : undefined;
    if (!scope && !recorder) return json(res, 403, { error: "only a host computer turn journals" });
    if (!recorder && !deps.enabled()) return json(res, 200, { ok: true, recorded: false });
    const raw = await deps.readBody();
    const entry = parseJournalEntry(raw);
    if (!entry) return json(res, 400, { error: "malformed journal entry" });
    const trace = object(raw) && object(raw.trajectory) ? raw.trajectory : undefined;
    if (scope && deps.enabled() && trace?.replay !== false) deps.record(scope, entry);
    recorder?.capture({ threadId: deps.capability.threadId, surface: "cua", tool: entry.tool, arguments: entry.arguments,
      output: trace?.output ?? entry.result, ok: !entry.result.isError,
      durationMs: typeof trace?.durationMs === "number" ? trace.durationMs : undefined });
    return json(res, 200, { ok: true });
  };
}
