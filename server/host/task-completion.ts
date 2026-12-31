import type { RuntimeEvent } from "../../shared/runtime-events.ts";
import type { TaskProgress, WireMessage } from "../../shared/wire.ts";
import { pendingDiagnostic } from "../browser-checks.ts";
import { navigationSite, publicSite } from "../browser-compatibility.ts";
import type { BrowserWork } from "../browser-work.ts";
import { distinctResults, objectivePlan, objectivePrompt, reportedObjectives, type ObjectivePlan } from "../task-objectives.ts";

type End = Extract<RuntimeEvent, { type: "turn.completed" }>;
type Tool = { name: string; site?: string; test: boolean };
const MAX_ROUNDS = 2;
const resume = /^(?:please )?(?:continue|resume)(?: (?:the )?(?:(?:remaining|unfinished|missing) )?(?:work|tasks|checks|tests|diagnostic|objectives))?[.!]*$/i;
const testCommand = /^(?:(?:pnpm|npm|yarn|bun) (?:run )?test|(?:(?:pnpm exec|npx|bunx|yarn) )?(?:vitest|jest|playwright test|mocha)|(?:python[\d.]* -m )?(?:pytest|unittest)|(?:cargo|go|dotnet) test|node --test)(?:\s|$|:)/i;
const reading = /^(?:read|read_file|(?:(?:mcp__)?agents(?:__|[.:/]))?tool_result_read|view_file|read_url_content|webfetch|web_fetch|web_search|websearch|search_web|search|grep|glob|list_files|browser_(?:navigate|snapshot|wait_for|tabs|take_screenshot)|agent_browser_(?:open|read|snapshot)|get_(?:shared_desktop_status|desktop_state|window_state)|list_windows|verify_visible_page)$/;
const navigation = /^(?:open_bot_browser|bring_to_front|press_key|type_text|hotkey|click|scroll|browser_(?:click|press_key|type|evaluate|select_option|fill_form))$/;
const blocked = /\b(?:captcha|needs? input|awaiting (?:approval|permission|your)|waiting for (?:you|approval|permission)|please (?:approve|confirm|sign in|log in)|(?:need|require) (?:your |an? )?(?:approval|permission|confirmation|password|input)|access denied|rate limit(?:ed)?|quota exceeded|recovery required|you (?:took|have) control|cannot proceed|can['’]t proceed|unable to continue|outcome (?:is )?unknown)\b/i;

function tool(event: Extract<RuntimeEvent, { type: "item.started" }>): Tool {
  const title = (event.title ?? "").toLowerCase().replace(/^running /, "");
  const name = title.replace(/^(?:mcp__)?(?:playwright|computer|browser|obscura)(?:__|[.:/])/, "").replace(/^(?:computer|playwright)_/, "");
  const raw = (event.summary ?? title).trim();
  const command = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh -l?c (["'])(.+)\1$/i.exec(raw)?.[2] ?? raw;
  const shell = /^(?:bash|shell|powershell|cmd|run_command|exec_command|execute_command|terminal)$/i.test(name) ||
    title === raw.toLowerCase();
  const test = shell && testCommand.test(command) && !/(?:[|;&]|--(?:help|version|list|dry-run|collect-only)\b)/i.test(command);
  return { name, site: navigationSite(event.input) ?? publicSite(event.input), test: test || /^(?:run_tests|test_runner)$/.test(name) };
}

function previousRequest(path: readonly WireMessage[], current: WireMessage) {
  const before = path.at(-1)?.id === current.id ? path.slice(0, -1) : path;
  const reply = before.findLast(m => m.kind === "text");
  const prior = reply?.taskProgress;
  if (reply?.role !== "bot" || !reply.turnTerminal || !prior || prior.outcome === "accounted" ||
      !Array.isArray(prior.objectives) || !prior.objectives.some(row => row?.state === "pending")) return;
  const request = before.findLast(m => m.role === "user");
  const source = before.find(m => m.id === prior.sourceId);
  if (!request || reply.requestMessageId !== request.id || source?.role !== "user" || !source.text ||
      source.sender?.id !== current.sender?.id || request.sender?.id !== current.sender?.id) return;
  return { source, prior };
}

export function createTaskCompletion(current: WireMessage, path: readonly WireMessage[], round?: TaskProgress) {
  const manual = !round && resume.test(current.text?.trim() ?? "") ? previousRequest(path, current) : undefined;
  const source = round ? path.find(m => m.id === round.sourceId && m.role === "user") : manual?.source ?? current;
  if (!source?.text || source.peerAsk || source.relayed || source.aside || source.via || source.fromApp) return;
  const prior = round ?? manual?.prior;
  const plan = objectivePlan(source.text, prior);
  if (!plan) return;
  const expected = [...plan.ids, ...plan.deliverables];
  if (prior && (prior.objectives.length !== expected.length || !prior.objectives.every((row, i) => row?.id === expected[i]))) return;
  const tracker = new TaskCompletion(plan, source.id, prior, round ? round.round + 1 : 0);
  if (prior && plan.kind === "quantity") {
    let budget = plan.ids.length;
    for (let i = path.length - 1; i >= 0 && budget; i--) {
      const row = path[i]!;
      if (row.id === source.id) break;
      if (row.role !== "bot" || !row.turnTerminal || row.taskProgress?.sourceId !== source.id) continue;
      if (row.text?.startsWith("**OpenBot could not confirm completion.**") && row.turnId) {
        const result = path.slice(0, i).findLast(m => m.turnId === row.turnId && m.role === "bot" && m.kind === "text");
        tracker.rememberResults(result?.text ?? "");
      } else tracker.rememberResults(row.text ?? "");
      budget--;
    }
  }
  return tracker;
}

export class TaskCompletion {
  private turnId?: string;
  private calls = new Map<string, Tool>();
  private sites = new Set<string>();
  private failures = new Set<string>();
  private reply = "";
  private paused = false;
  private unsafe = false;
  private testResult?: boolean;
  private results = new Set<string>();
  progress?: TaskProgress;
  reason?: string;
  automatic = false;

  readonly plan: ObjectivePlan;
  readonly sourceId: string;
  private readonly prior?: TaskProgress;
  readonly round: number;

  constructor(plan: ObjectivePlan, sourceId: string, prior: TaskProgress | undefined, round: number) {
    this.plan = plan;
    this.sourceId = sourceId;
    this.prior = prior;
    this.round = round;
  }

  prompt(browser: boolean) {
    if (browser && this.plan.checks) return "";
    return objectivePrompt(this.plan, this.prior);
  }

  rememberResults(reply: string) { distinctResults(reply, this.results); }

  observe(event: RuntimeEvent, routed: RuntimeEvent, browser?: BrowserWork): RuntimeEvent {
    if (event.type === "turn.started" && !this.turnId) this.turnId = event.turnId;
    if (!this.turnId || this.turnId !== event.turnId || this.progress) return routed;
    if (event.synthetic || event.type === "runtime.error" || event.type === "cap.exhausted" || event.type === "request.opened" ||
        (event.type === "request.resolved" && event.behavior === "deny")) this.paused = true;
    if (event.type === "item.started" && event.itemType === "tool") {
      if (!event.itemId || this.calls.size >= 128 || this.calls.has(event.itemId)) this.unsafe = true;
      else this.calls.set(event.itemId, tool(event));
    }
    if (event.type === "item.completed") {
      if (event.itemType === "tool") this.completeTool(event.itemId, event.ok);
      if (event.itemType === "assistant_text" && !event.synthetic) {
        if (!browser) this.plan.checks?.observe(event.text);
        this.reply = event.text.slice(0, 128_000);
        if (event.text.length > this.reply.length) this.unsafe = true;
      }
    }
    if (event.type !== "turn.completed" || routed.type !== "turn.completed") return routed;
    return this.finish(event, routed, browser);
  }

  private completeTool(id: string | undefined, ok: boolean) {
    const call = id && this.calls.get(id);
    if (!id || !call) { this.unsafe = true; return; }
    this.calls.delete(id);
    const { name, site, test } = call;
    if (test) this.testResult = ok;
    if (!reading.test(name) && !(this.plan.checks && navigation.test(name)) && !test) this.unsafe = true;
    if (!ok) {
      if (this.failures.has(name)) this.unsafe = true;
      this.failures.add(name);
      return;
    }
    this.failures.delete(name);
    if (/^(?:browser_navigate|agent_browser_open|read_url_content|webfetch|web_fetch|web_search|websearch|search_web)$/.test(name)) {
      if (site && this.sites.size < 128) this.sites.add(site.replace(/^www\./, ""));
    }
  }

  private finish(event: End, routed: End, browser?: BrowserWork): End {
    const { plan, prior, round } = this;
    const rows = reportedObjectives(plan, this.reply, prior, this.results);
    this.results.clear();
    const interrupted = !event.ok || !/^(?:end_turn|stop|completed|success|finish|)$/i.test(event.stopReason ?? "");
    const report = this.reply.replace(/\bno (?:recovery required|captcha|rate limit|access denied)\b|\b(?:captcha|recovery required)\s*:\s*(?:no|none|false)\b/gi, "");
    const waiting = this.paused || !!event.denials?.length || blocked.test(report) || /\?\s*$/.test(this.reply) ||
      !!browser?.unavailable() || !!(plan.checks?.visible && !browser);
    if (plan.kind === "tests" && rows[0]!.state === "pending") {
      if (this.testResult !== undefined) rows[0]!.state = this.testResult ? "completed" :
        /\b(?:all (?:tests )?(?:passed|pass)|tests (?:all )?passed|everything passed)\b/i.test(this.reply) ? "unverified" : "failed";
      else if (waiting) rows[0]!.state = "blocked";
      else if (this.unsafe || this.calls.size) rows[0]!.state = "unverified";
    }
    if (plan.checks) {
      const titlesVerified = plan.checks.hasTitleEvidence();
      for (const check of plan.checks.checks) {
        const row = rows.find(item => item.id === check.id)!;
        if (row.state !== "completed") continue;
        if (check.visible && !titlesVerified ||
            check.background && !this.sites.has(check.host.replace(/^www\./, ""))) row.state = "unverified";
      }
    }
    const missing = rows.filter(row => row.state === "pending");
    const invalid = rows.some(row => row.state === "unverified");
    const incomplete = !!missing.length || invalid || !routed.ok;
    const stalled = round > 0 && prior && missing.length >= prior.objectives.filter(row => row.state === "pending").length;
    const outcome = interrupted ? "interrupted" : !incomplete ? "accounted" : waiting ? "waiting"
      : stalled ? "no-progress" : round >= MAX_ROUNDS ? "limit" : "incomplete";
    this.progress = { sourceId: this.sourceId, round, objectives: rows, outcome };
    const safe = !this.unsafe && !this.calls.size && !invalid && this.reply.trim() !== "" &&
      ![...this.failures].some(name => navigation.test(name));
    this.reply = "";
    this.calls.clear();
    if (interrupted || !incomplete) return routed;
    this.automatic = outcome === "incomplete" && plan.auto && safe && missing.length > 0 &&
      (routed.ok || pendingDiagnostic(routed.stopReason));
    const remaining = missing.filter(row => plan.ids.includes(row.id)).length;
    const gap = plan.kind === "quantity" && remaining
      ? `Found ${plan.ids.length - remaining} of ${plan.ids.length} distinct results.`
      : plan.kind === "tests" && rows[0]!.state !== "completed" ? "No confirmed test execution."
      : invalid ? "Some reported results lack tool evidence."
      : "Outstanding objectives: " + missing.map(row => row.id).join(", ") + ".";
    this.reason = routed.ok ? gap : routed.stopReason ?? gap;
    if (this.automatic) return event;
    if (waiting) return routed;
    return routed.ok ? { ...routed, ok: false, stopReason: this.reason } : routed;
  }
}
