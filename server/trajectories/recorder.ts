import { randomUUID } from "node:crypto";
import type { RuntimeEvent } from "../contracts.ts";
import { surfaceFor, type Action, type Surface } from "./capture.ts";
import { cleanText, encode, object, observation, privateAction, toolInput } from "./sanitize.ts";
import { TrajectoryStorage } from "./storage.ts";

type Decision = "auto" | "user_allow" | "user_deny" | "timeout" | "system";
type Identity = { threadId: string; turnId?: string };
type Context = { botId: string; goal: string };
type Step = {
  index: number; thinking: string; assistant_text?: string; surface: Surface; tool: string; arguments: unknown;
  approval: Decision; ok: boolean; escalated: boolean; observation_after: ReturnType<typeof observation>;
  error: string | null; latency_ms: number;
};
type Slot = { step: Step; id?: string; at: number; done: boolean; tapped: boolean; request?: string; opened?: boolean; started?: boolean; sensitive?: boolean };
type Turn = {
  id: string; thread: string; context: Context; provider: string; engine: string; started: string;
  slots: Slot[]; next: number; staged?: { id: string; bytes: number }; reasoning: string; reply: string; delta: string;
  failure?: string; usage?: { input: number; output: number; reasoning?: number }; bytes: number;
};
const MAX_TEXT = 2_000_000;
const bounded = (value: string) => value.length <= MAX_TEXT ? value : value.slice(0, MAX_TEXT) + "…";
const name = (tool: string) => tool.toLowerCase().split("__").at(-1)!.replace(/^functions\./, "");
const time = (event: RuntimeEvent) => Date.parse(event.createdAt) || Date.now();
function match(slot: Slot, tool: string) {
  const a = name(slot.step.tool), b = name(tool);
  return a === b || a.endsWith("_" + b) || b.endsWith("_" + a) ||
    (slot.step.surface === "shell" && surfaceFor(b) === "shell") || /^(use_tool|call_tool|tool|mcp)$/.test(a);
}

export class TrajectoryRecorder {
  readonly storage: TrajectoryStorage;
  readonly enabled: () => boolean;
  private readonly turns = new Map<string, Map<string, Turn>>();
  private readonly prompts = new Map<string, Context>();

  constructor(options: { dataDir: string; enabled: () => boolean }) {
    this.storage = new TrajectoryStorage(options.dataDir);
    this.enabled = options.enabled;
  }

  prepare(threadId: string, botId: string, goal: string) {
    if (!this.enabled()) return;
    if (this.prompts.size >= 256) this.prompts.delete(this.prompts.keys().next().value!);
    this.prompts.set(threadId, { botId, goal: bounded(goal) });
  }

  reset() {
    for (const group of this.turns.values()) for (const turn of group.values()) {
      if (turn.staged) this.storage.discard(turn.staged.id);
    }
    this.turns.clear();
    this.prompts.clear();
  }

  private find({ threadId, turnId }: Identity) {
    const group = this.turns.get(threadId);
    if (!group) return;
    if (turnId) return group.get(turnId);
    return group.size === 1 ? group.values().next().value : undefined;
  }

  private add(turn: Turn, tool: string, at: number, id?: string): Slot {
    this.spill(turn);
    const slot: Slot = { id, at, done: false, tapped: false, step: {
      index: turn.next++, tool, surface: surfaceFor(name(tool)), thinking: turn.reasoning,
      ...(turn.delta || turn.reply ? { assistant_text: turn.delta || turn.reply } : {}),
      arguments: {}, approval: "auto", ok: false, escalated: false, error: null, latency_ms: 0,
      observation_after: { url: null, window_title: null, snapshot: null, frame_sha256: null, frame_mime: null },
    } };
    turn.reasoning = "";
    turn.delta = "";
    turn.reply = "";
    turn.slots.push(slot);
    return slot;
  }

  private spill(turn: Turn) {
    while (turn.slots.length >= 64 || turn.bytes >= 8_000_000) {
      const first = turn.slots[0];
      if (!first || (!first.done && turn.slots.length < 256 && turn.bytes < 16_000_000)) break;
      if (!first.done) first.step.error ??= "Result pending at buffer boundary";
      const part = encode(first.step) + ",";
      const staged = turn.staged ??= { id: randomUUID(), bytes: 0 };
      if (!this.storage.stage(staged.id, part)) throw new Error("Recorder queue full");
      staged.bytes += Buffer.byteLength(part);
      turn.slots.shift();
      turn.bytes = Math.max(0, turn.bytes - part.length);
    }
  }

  native(threadId: string, turnId: string | undefined, id: string, input: unknown) {
    const turn = this.find({ threadId, turnId });
    const slot = turn?.slots.find(s => s.id === id);
    if (turn && slot && !slot.tapped && input !== undefined) {
      try {
        slot.sensitive = privateAction(slot.step.tool, input, slot.sensitive);
        slot.step.arguments = toolInput(slot.step.tool, input, slot.sensitive);
        turn.bytes += JSON.stringify(slot.step.arguments)?.length ?? 0;
      } catch { this.drop(turn); return; }
      if (object(input) && typeof input.command === "string") {
        slot.step.surface = "shell";
        if (slot.step.tool === input.command || input.command.startsWith(slot.step.tool)) slot.step.tool = "shell";
      }
    }
  }

  chunk(threadId: string, turnId: string | undefined, id: string, text: string, whole = false) {
    const turn = this.find({ threadId, turnId });
    const slot = turn?.slots.find(s => s.id === id);
    if (!turn || !slot || slot.tapped || slot.done || slot.sensitive) return;
    const obs = slot.step.observation_after;
    const previous = typeof obs.snapshot === "string" ? obs.snapshot : "";
    const next = bounded(whole ? text : previous + text);
    obs.snapshot = next;
    turn.bytes += next.length - previous.length;
  }

  output(threadId: string, turnId: string | undefined, id: string, value: unknown) {
    const turn = this.find({ threadId, turnId });
    const slot = turn?.slots.find(s => s.id === id);
    if (turn && slot && !slot.tapped && value !== undefined) {
      if (value === "" && slot.step.observation_after.snapshot) return;
      const { surface, tool } = slot.step;
      try {
        slot.step.observation_after = observation({ threadId, surface, tool, arguments: slot.step.arguments, sensitive: slot.sensitive, output: value }, this.storage);
        turn.bytes += JSON.stringify(slot.step).length;
      } catch { this.drop(turn); }
    }
  }

  capture(action: Action) {
    if (!this.enabled()) return;
    const turn = this.find(action);
    if (!turn) return;
    try {
      const free = turn.slots.filter(s => !s.done && !s.tapped);
      const slot = (action.itemId ? turn.slots.find(s => s.id === action.itemId) : free.find(s => match(s, action.tool)) ??
        free.find(s => s.step.surface === action.surface && s.step.tool.includes(action.tool))) ??
        this.add(turn, action.tool, Date.now() - (action.durationMs ?? 0), action.itemId);
      if (slot.tapped) return;
      const step = slot.step;
      slot.tapped = true;
      slot.done = !slot.id && !slot.started;
      step.surface = action.surface;
      step.tool = action.tool;
      slot.sensitive = privateAction(action.tool, action.arguments, slot.sensitive || action.sensitive);
      step.arguments = toolInput(action.tool, action.arguments ?? step.arguments, slot.sensitive);
      step.escalated = !!action.escalated;
      step.ok = action.ok ?? !action.error;
      step.observation_after = observation({ ...action, sensitive: slot.sensitive }, this.storage);
      const snapshot = step.observation_after.snapshot;
      step.error = step.ok ? null : slot.sensitive ? "Tool failed" :
        action.error ?? (typeof snapshot === "string" ? snapshot : "Tool failed");
      step.latency_ms = Math.max(0, action.durationMs ?? Date.now() - slot.at);
      turn.bytes += JSON.stringify(step).length;
    } catch { this.drop(turn); }
  }

  observe(event: RuntimeEvent) {
    if (!this.enabled()) return;
    const { threadId, turnId, itemId, requestId } = event;
    if (event.type === "turn.started") {
      const group = this.turns.get(threadId) ?? new Map<string, Turn>();
      const id = turnId || randomUUID();
      if (group.has(id)) return;
      const input = this.prompts.get(threadId) ?? { botId: "", goal: "" };
      this.prompts.delete(threadId);
      group.set(id, { id, thread: threadId, context: input, provider: event.provider, engine: event.providerInstanceId ?? event.provider,
        started: new Date(time(event)).toISOString(), slots: [], next: 0, reasoning: "", delta: "", reply: "", bytes: 0 });
      this.turns.set(threadId, group);
      return;
    }
    if (event.type === "session.exited") {
      this.prompts.delete(threadId);
      for (const turn of this.turns.get(threadId)?.values() ?? []) {
        if (!event.providerInstanceId || event.providerInstanceId === turn.engine) this.finish(turn, event);
      }
      return;
    }
    const turn = this.find(event);
    if (!turn) return;
    try {
      if (event.type === "content.delta") {
        if (event.streamKind === "reasoning_text") turn.reasoning = bounded(turn.reasoning + event.delta);
        else turn.delta = bounded(turn.delta + event.delta);
      } else if (event.type === "item.completed" && event.itemType === "assistant_text") {
        turn.reply = bounded(event.text);
        turn.delta = "";
      } else if (event.type === "item.started" && event.itemType === "tool") {
        const title = event.title || "tool";
        const slot = turn.slots.find(s => (itemId && s.id === itemId) || (s.opened && !s.done && !s.id && (match(s, title) || (event.summary && s.step.surface === "shell")))) ??
          this.add(turn, title, time(event), itemId);
        slot.id = itemId;
        slot.opened = false;
        slot.started = true;
        slot.sensitive = privateAction(title, undefined, slot.sensitive);
        if (event.summary) slot.step.surface = "shell";
        if (event.input) slot.step.arguments = toolInput(title, { preview: event.input });
      } else if (event.type === "item.completed" && event.itemType === "tool") {
        const slot = turn.slots.find(s => itemId ? s.id === itemId : !s.done && !s.id) ?? this.add(turn, "tool", time(event), itemId);
        slot.done = true;
        const step = slot.step;
        step.ok = event.ok && !step.error && (!slot.tapped || step.ok) && !["user_deny", "timeout"].includes(step.approval);
        if (!slot.tapped) {
          step.latency_ms = Math.max(0, time(event) - slot.at);
          step.observation_after.snapshot ??= slot.sensitive ? "[redacted]" : event.output ?? null;
        }
        if (!step.ok) step.error ??= slot.sensitive ? "Tool failed" : event.output ?? "Tool failed";
      } else if (event.type === "request.opened" && event.requestType === "permission") {
        let slot = turn.slots.findLast(s => !s.done && (itemId ? itemId === s.id : match(s, event.tool)));
        if (!slot) {
          slot = this.add(turn, event.tool, time(event), itemId);
          slot.opened = true;
          slot.step.arguments = event.command ?? (event.commandLine ? { command: event.commandLine } : {});
        }
        slot.request = requestId;
        slot.step.approval = "system";
      } else if (event.type === "request.resolved" && requestId) {
        const slot = turn.slots.find(s => s.request === requestId);
        if (slot) {
          slot.step.approval = event.source === "user" ? event.behavior === "deny" ? "user_deny" : "user_allow"
            : event.source === "auto" || event.source === "timeout" ? event.source : "system";
          if (event.behavior === "deny") { slot.done = true; slot.step.ok = false; slot.step.error = "Permission denied"; }
        }
      } else if (event.type === "runtime.error") {
        turn.failure = bounded(event.message);
        if (event.terminal) this.finish(turn, event);
      } else if (event.type === "thread.token-usage.updated") {
        turn.usage = { input: event.input, output: event.output, reasoning: event.reasoning };
      } else if (event.type === "turn.completed" || event.type === "cap.exhausted") this.finish(turn, event);
    } catch { this.drop(turn); }
  }

  private release(turn: Turn) {
    const group = this.turns.get(turn.thread);
    group?.delete(turn.id);
    if (!group?.size) this.turns.delete(turn.thread);
  }

  private drop(turn: Turn) {
    this.release(turn);
    if (turn.staged) this.storage.discard(turn.staged.id);
    console.error("Trajectory recording failed for a turn");
  }

  private finish(turn: Turn, event: RuntimeEvent) {
    this.release(turn);
    const result = event.type === "turn.completed" ? event : undefined;
    const usage = result?.usage ?? turn.usage;
    for (const slot of turn.slots) {
      if (!slot.done && !slot.tapped) {
        slot.step.error ??= turn.failure ?? "Tool did not finish";
        slot.step.latency_ms = Math.max(0, time(event) - slot.at);
      }
    }
    const head = encode({
      schema: "openbot.trajectory.v1", thread_id: turn.thread, turn_id: turn.id, bot_id: turn.context.botId,
      provider: turn.provider, engine_id: turn.engine, platform: process.platform, started_at: turn.started,
      ended_at: new Date(time(event)).toISOString(), ok: result?.ok ?? false,
      stop_reason: result?.stopReason ?? (result ? result.ok ? "end_turn" : "error" : event.type === "session.exited" ? event.reason ?? event.type : event.type),
      usage: { input: usage?.input ?? 0, output: usage?.output ?? 0, reasoning: usage?.reasoning ?? 0 },
      goal: turn.context.goal, ...(turn.failure ? { error: turn.failure } : {}),
      ...(turn.reasoning ? { final_thinking: turn.reasoning } : {}),
    });
    const tail = turn.slots.map(s => encode(s.step)).join(",") + '],"final_reply":' + encode(turn.delta || turn.reply) + "}\n";
    this.storage.append(turn.started.slice(0, 10), cleanText(turn.thread), head.slice(0, -1) + ',"steps":[', turn.staged, tail, turn.next);
  }
}
export { bindTrajectorySink } from "./capture.ts";
