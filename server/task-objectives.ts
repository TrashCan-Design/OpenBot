import type { TaskProgress } from "../shared/wire.ts";
import { browserChecks } from "./browser-checks.ts";

export type Objective = TaskProgress["objectives"][number];
type State = Objective["state"];
type Kind = "diagnostic" | "numbered" | "quantity" | "tests";
type Deliverable = "log" | "table" | "links";
export type ObjectivePlan = {
  kind: Kind;
  ids: string[];
  checks?: ReturnType<typeof browserChecks>;
  deliverables: Deliverable[];
  auto: boolean;
};

const counts = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
const quantity = /^(?:find|list|compare|recommend|identify|research|give me|suggest|provide|show me) (?:me )?(?:(?:at least|exactly|the best|the top|top) )?(\d{1,2}|[a-z]+) (?:[\w-]+ ){0,3}(?:products|options|alternatives|recommendations|examples|sources|articles|websites|sites|books|items|links|tools|models|companies|hotels|laptops|phones)\b/i;
const numbered = /^(?:(?:task|check|test|objective|step)\s+)?(\d{1,2})(?:[.):]|\s*[-–—])\s+(.+)/i;
const readAction = /^(?:find|list|compare|explain|research|identify|summarize|read|review|inspect|look up|describe|report|calculate|check|verify|evaluate|cite|analy[sz]e|provide|collect|search|give)\b/i;
const execution = /^(?:run|execute) (?:the |all |these |our |unit |integration |existing |full |project |automated )*(?:tests?\b|test suite\b|pytest\b|vitest\b|(?:pnpm|npm|yarn|bun) (?:run )?test\b)/i;
const noExecution = /\b(?:theoretical(?:ly)?|hypothetical(?:ly)?|just (?:imagine|explain)|(?:example|sample) (?:prompt|request)|(?:do not|don't|don’t|never) (?:run|start|execute|perform|open|use tools)|(?:plan|outline|instructions) only|dry[- ]run|wait for (?:me|my)|before (?:you )?(?:start|proceed)|only (?:plan|explain))\b/i;
const noAutomatic = /\b(?:(?:do not|don't|don’t|never|without) (?:automatically )?(?:continue|retry|resume)|no (?:automatic )?(?:retries|continuation)|stop (?:after|when|on|if)|ask (?:me |for permission )?before|one at a time|one (?:turn|attempt) only)\b/i;
const consequential = /\b(?:delete|remove|pay|purchase|buy|submit|transfer|publish|push|commit|deploy|post|send|book|upload|install|restart|sign in|log in|edit|modify|write|create|update|replace|cancel|fix|merge|release|place an order|reserve|register|subscribe|uninstall|reset|schedule|email)\b/i;

export function objectivePlan(text: string, prior?: TaskProgress): ObjectivePlan | undefined {
  if (text.length > 65_536) return;
  const request = text.trim().replace(/^(?:please |can you |could you )+/i, "");
  const intro = request.slice(0, 800).replace(/\s+/g, " ");
  if (!request || noExecution.test(intro) || /\b(?:theoretical only|just (?:a )?reference|do not execute)\b/i.test(request)) return;
  const auto = !noAutomatic.test(request) && !/\b(?:wait for (?:me|my)|only after my (?:approval|confirmation)|do not proceed|until I (?:say|confirm|approve))\b/i.test(request);
  const deliverables: Deliverable[] = [];
  if (/\b(?:provide|include|give|return|show|maintain)\b[^.!?]{0,70}\b(?:chronological |action |diagnostic |execution |test )+log\b/i.test(request)) deliverables.push("log");
  if (/\b(?:provide|include|return|show|give me) (?:a |the )?(?:comparison |summary )?table\b/i.test(request)) deliverables.push("table");
  if (/\b(?:provide|include|return|show) (?:direct |supporting |source |official )+links\b/i.test(request)) deliverables.push("links");
  const diagnostic = browserChecks(text);
  if (diagnostic) {
    const ids = diagnostic.checks.map(row => row.id);
    const remaining = prior?.objectives.filter(row => row.state === "pending" && ids.includes(row.id)).map(row => row.id);
    const checks = remaining ? browserChecks(text, remaining) : diagnostic;
    const sideEffects = request.split(/(?:[.!?]\s+|\n\s*\n)/).some(part =>
      consequential.test(part) && !/\b(?:do not|don't|don’t|never|without)\b/i.test(part));
    return { kind: "diagnostic", ids, checks, deliverables, auto: auto && !sideEffects };
  }
  const safe = auto && !consequential.test(request);
  const match = quantity.exec(intro);
  if (match) {
    const count = Number(match[1]) || counts.indexOf(match[1]!.toLowerCase());
    if (count >= 2 && count <= 40) return { kind: "quantity", ids: Array.from({ length: count }, (_, i) => String(i + 1)), deliverables, auto: safe };
  }
  if (/^(?:(?:complete|perform|do|run|execute|answer|address|carry out|work through|research|check|review|compare|investigate|verify)\b|(?:task|objective|check|test|step)\s+0?1\b|1[.)]\s)/i.test(intro)) {
    const rows = request.split(/\r?\n/).map(line => numbered.exec(line.trim())).filter(row => row !== null);
    if (rows.length >= 2 && rows.length <= 40 && rows.every((row, i) => Number(row[1]) === i + 1)) {
      const readOnly = rows.every(row => readAction.test(row[2]!) || /^(?:https?:\/\/|what |why |how |when |which |where )/i.test(row[2]!));
      if (readOnly || /\b(?:tasks|checks|tests|objectives|steps|questions)\b/i.test(intro)) {
        return { kind: "numbered", ids: rows.map(row => String(Number(row[1]))), deliverables, auto: safe && readOnly };
      }
    }
  }
  if (execution.test(intro)) return { kind: "tests", ids: ["tests"], deliverables, auto: safe };
}

export function objectivePrompt(plan: ObjectivePlan, prior?: TaskProgress): string {
  const pending = prior?.objectives.filter(row => row.state === "pending").map(row => row.id);
  if (pending?.length && pending.every(id => !plan.ids.includes(id))) {
    return `Only the requested ${pending.join(", ")} remains. Use the existing results. Do not repeat any actions or call tools. Mark unavailable details unknown.`;
  }
  const instructions = plan.kind === "quantity" ? `Return a consolidated numbered list of ${plan.ids.length} distinct results, one per line.`
    : plan.kind === "tests" ? "Give the actual test command and its observed result. Say if execution was blocked."
    : plan.kind === "diagnostic" ? (plan.checks?.prompt.trim() ?? "")
    : `Address each numbered objective. Start each result with its original number and mark blocked, failed or unattempted items explicitly.`;
  return [prior && "Continue only the unfinished work under the original restrictions. Check prior evidence first. Never repeat completed or uncertain actions. Stop for user input, lost control or missing instructions.",
    pending?.length && plan.kind !== "diagnostic" && plan.kind !== "quantity" ? "Remaining objectives " + pending.join(", ") + "." : "",
    instructions, plan.deliverables.includes("log") && "Include the requested chronological log with observed actions."].filter(Boolean).join(" ");
}

const status: Record<string, State> = { PASS: "completed", PARTIAL: "partial", FAIL: "failed", FAILED: "failed", BLOCKED: "blocked" };

function reportedState(value: string): State {
  if (/^(?:blocked|awaiting (?:input|approval))\b/i.test(value)) return "blocked";
  if (/^(?:(?:partial|pass)\s*[-–—:]\s*)?(?:not (?:run|attempted|started|done)|skipped|unattempted|pending|todo)\b/i.test(value)) return "pending";
  return status[/^([a-z]+)\b/i.exec(value)?.[1]?.toUpperCase() ?? ""] ?? "completed";
}

function readRows(reply: string, numberedTasks: boolean, seen: Map<string, State>, values: Set<string>) {
  let fence = false, table = false;
  for (const raw of reply.split("\n")) {
    if (/^\s*(?:```|~~~)/.test(raw)) { fence = !fence; continue; }
    if (fence || raw.length > 8192) continue;
    const line = raw.replace(/[*_`#]/g, "").trim();
    if (/^(?:section [a-z] [—-] )?(?:complete )?(?:chronological |action |execution |diagnostic )+log\b/i.test(line)) break;
    if (!line.startsWith("|")) table = false;
    if (/^\|\s*:?-{2,}:?\s*\|/.test(line)) { table = true; continue; }
    const row = numbered.exec(line) ?? /^\|\s*(?:test\s+)?(\d{1,2})\s*\|\s*(.+)/i.exec(line);
    if (numberedTasks) {
      if (row && row[2]!.trim()) seen.set(String(Number(row[1])), reportedState(row[2]!.trim()));
      continue;
    }
    const entry = row?.[2] ?? (table ? line.split("|")[1]?.trim() : /^[-•+]\s+(.+)/.exec(line)?.[1]);
    if (!entry || reportedState(entry) !== "completed") continue;
    const key = entry.replace(/\s+/g, " ").split(/ [-–—|] |: /, 1)[0]!.trim().toLowerCase();
    if (key) values.add(key);
    if (values.size >= 40) break;
  }
}

export function distinctResults(reply: string, values: Set<string>) {
  readRows(reply.slice(0, 128_000), false, new Map(), values);
}

export function reportedObjectives(plan: ObjectivePlan, reply: string, previous?: TaskProgress, values = new Set<string>()): Objective[] {
  const seen = new Map<string, State>();
  const prior = new Map(previous?.objectives.map(row => [row.id, row.state]));
  if (plan.kind === "diagnostic") {
    for (const check of plan.checks?.checks ?? []) {
      const label = plan.checks?.status(check.id);
      seen.set(check.id, label ? status[label]! : "pending");
    }
  } else if (plan.kind === "quantity" || plan.kind === "numbered") {
    readRows(reply, plan.kind === "numbered", seen, values);
    if (plan.kind === "quantity" && (!previous || previous.objectives.some(row => plan.ids.includes(row.id) && row.state === "pending"))) {
      for (const id of plan.ids) seen.set(id, Number(id) <= values.size ? "completed" : "pending");
    }
  }
  const rows: Objective[] = plan.ids.map(id => {
    const earlier = prior.get(id);
    return { id, state: earlier && earlier !== "pending" ? earlier : seen.get(id) ?? "pending" };
  });
  for (const id of plan.deliverables) {
    const found = id === "links" ? /https?:\/\/[^\s)]+/i.test(reply)
      : id === "table" ? /\|\s*:?-{2,}:?\s*\|[^\n]*\n\s*\|\s*[^|\s]/.test(reply)
      : /(?:^|\n)[#* \t]*(?:section \w+\s*[-–—:]\s*)?(?:[a-z][.)] )?(?:(?:complete|chronological|action|diagnostic|execution|test|tool)\s+)*log\b[^\n]*\n\s*\S/i.test(reply);
    rows.push({ id, state: found ? "completed" : prior.get(id) ?? "pending" });
  }
  return rows;
}
