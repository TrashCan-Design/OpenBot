import { EXCERPT_SUMMARY_HEADER, type TaskProgress, type WireMessage } from "../shared/wire.ts";
import { boundedContextText, MAX_SUMMARY_BYTES, type ReplayEntry } from "./context-rebuild.ts";

const correction = /\b(?:correction|instead|cancel|never|don't|do not|must not|only if|permission|approval|wait for me)\b/i;
const uncertain = /\b(?:timed out|timeout|unknown outcome|outcome (?:is |may be )?unknown|not confirmed|may have (?:run|taken effect))\b/i;

export function taskRecord(progress: TaskProgress) {
  const groups = new Map<string, string[]>();
  for (const item of progress.objectives) {
    if (!groups.has(item.state)) groups.set(item.state, []);
    groups.get(item.state)!.push(item.id);
  }
  return "[OpenBot task record, historical only. Check before repeating any action.] " +
    JSON.stringify({ outcome: progress.outcome, objectives: Object.fromEntries(groups) });
}

export function contextSafeguards(messages: readonly WireMessage[]) {
  const progress = new Map<string, { id: string; value: TaskProgress }>();
  const warnings = new Set<string>();
  let request: string | undefined;
  let latestTask: string | undefined;
  for (const message of messages) {
    if (message.role === "user") request = message.id;
    if (message.role === "bot" && message.taskProgress && Array.isArray(message.taskProgress.objectives)) {
      latestTask = message.taskProgress.sourceId;
      progress.set(latestTask, { id: message.id, value: message.taskProgress });
    }
    const tool = message.tool;
    if (request && tool?.itemId && (tool.ok == null || (!tool.ok && uncertain.test(tool.output ?? tool.summary ?? "")))) warnings.add(request);
  }
  const notes = new Map<string, string>();
  const open = new Set<string>();
  for (const [source, { id, value }] of progress) {
    notes.set(id, taskRecord(value));
    if (value.outcome !== "accounted" || value.objectives.some(o => o.state === "unverified" || o.state === "pending")) open.add(source);
  }
  return (message: WireMessage) => {
    const note = notes.get(message.id);
    const accounted = message.taskProgress?.outcome === "accounted";
    const warning = warnings.has(message.id) ? "[OpenBot action warning. An action had no confirmed outcome. Check its effect before continuing. Do not replay it automatically.]" : undefined;
    const important = message.role === "user" && !message.from && !message.relayed && !message.via && !message.peerAsk &&
      (message.steered || open.has(message.id) || correction.test(message.text ?? ""));
    return note || warning || important ? { continuity: { note, accounted, warning, important: !!important, pending: message.id === latestTask && open.has(message.id) } } : {};
  };
}

export function summaryProtection(history: readonly ReplayEntry[], manual: boolean) {
  const reminders = new Set<string>();
  const completed: string[] = [];
  for (const entry of history) {
    const c = entry.continuity;
    if (!c) continue;
    if (c.warning) reminders.add(c.warning);
    if (c.note) {
      if (c.accounted) {
        completed.push(c.note + "\nAssistant report excerpt: " + JSON.stringify(boundedContextText(entry.text, 480)));
        if (completed.length > 2) completed.shift();
      } else reminders.add(c.note);
    }
    if (c.important) {
      if (!manual && Buffer.byteLength(entry.text) > MAX_SUMMARY_BYTES) return;
      reminders.add("User (historical): " + JSON.stringify(manual ? boundedContextText(entry.text, 1_200) : entry.text));
    }
  }
  if (!reminders.size && !completed.length) return (text: string) => text;
  const prefix = "Historical records. Later corrections take precedence. Retrieve missing details from conversation history before acting.";
  const record = [...reminders].join("\n");
  const extra = manual ? boundedContextText(record, 2_400) : record;
  const available = MAX_SUMMARY_BYTES - Math.max(Buffer.byteLength(prefix), Buffer.byteLength(EXCERPT_SUMMARY_HEADER)) - Buffer.byteLength(extra) - 3;
  if (available < 1_024) return;
  const receipts = boundedContextText(completed.join("\n"), Math.min(1_600, available - 1_024));
  return (summary: string) => {
    const excerpt = summary.startsWith(EXCERPT_SUMMARY_HEADER);
    const rest = excerpt ? summary.slice(EXCERPT_SUMMARY_HEADER.length).trimStart() : summary;
    return [excerpt ? EXCERPT_SUMMARY_HEADER : prefix, extra, receipts, boundedContextText(rest, available - Buffer.byteLength(receipts))]
      .filter(Boolean).join("\n");
  };
}
