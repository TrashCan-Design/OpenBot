import { AsyncLocalStorage } from "node:async_hooks";

export type Surface = "obscura" | "qutebrowser" | "cua" | "mcp" | "shell";
export interface Action {
  threadId: string;
  turnId?: string;
  itemId?: string;
  surface: Surface;
  tool: string;
  arguments?: unknown;
  ok?: boolean;
  output?: unknown;
  error?: string;
  durationMs?: number;
  escalated?: boolean;
  snapshot?: unknown;
  url?: string;
  title?: string;
  frame?: Buffer;
  sensitive?: boolean;
}

type Sink = {
  enabled(): boolean;
  capture(action: Action): void;
  native(thread: string, turn: string | undefined, id: string, input: unknown): void;
  chunk(thread: string, turn: string | undefined, id: string, text: string, whole?: boolean): void;
  output(thread: string, turn: string | undefined, id: string, value: unknown): void;
  reset(): void;
};
let sink: Sink | undefined;
export function bindTrajectorySink(value: Sink | undefined) { sink = value; }
export function trajectorySink() { return sink?.enabled() ? sink : undefined; }
export function disableTrajectoryCapture() { sink?.reset(); }

export function surfaceFor(tool: string): Surface {
  if (/^(?:shell|command|exec|bash|powershell|terminal|vm_exec|run_command|execute_command|exec_command)\b/i.test(tool)) return "shell";
  if (/agent_browser_|mcp__browser__/.test(tool)) return "qutebrowser";
  return /mcp__computer__|^get_(desktop|window)_state/.test(tool) ? "cua" : "mcp";
}

const browser = new AsyncLocalStorage<Action>();
export function browserObservation() { return trajectorySink() && browser.getStore(); }

export function captureBrowser<T>(ctx: { threadId: string; turnId(): string | null } | undefined,
  engine: string | undefined, method: string, params: unknown, run: () => Promise<T>): Promise<T> {
  const recorder = trajectorySink();
  if (!recorder || !ctx || method !== "tools/call") return run();
  const input = params as { name?: string; arguments?: unknown };
  const action: Action = { threadId: ctx.threadId, turnId: ctx.turnId() ?? undefined,
    surface: engine === "obscura" ? "obscura" : "qutebrowser", tool: input?.name ?? "browser", arguments: input?.arguments };
  return browser.run(action, () => captureResult(recorder, action, run));
}

export function captureDesktop<T>(threadId: string, body: unknown, run: () => Promise<T>) {
  const recorder = trajectorySink();
  const call = body as { method?: string; params?: { name?: string; arguments?: unknown } };
  if (!recorder || call?.method !== "tools/call" || typeof call.params?.name !== "string") return run();
  return captureResult(recorder, { threadId, surface: "cua", tool: call.params.name, arguments: call.params.arguments }, run);
}

export async function captureResult<T>(recorder: Sink, action: Action, run: () => Promise<T>) {
  const start = Date.now();
  try {
    const result = await run();
    action.ok = !(result as { isError?: boolean })?.isError;
    action.output = result;
    return result;
  } catch (error) {
    action.escalated = error instanceof Error && error.name === "NativeBrowserEscalationError";
    action.error = error instanceof Error ? error.message : "Browser error";
    action.ok = false;
    throw error;
  } finally {
    action.durationMs = Date.now() - start;
    recorder.capture(action);
    action.frame = undefined;
    action.output = undefined;
    action.arguments = undefined;
  }
}
