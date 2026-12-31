import { BrowserObservations } from "./browser-observations.ts";
import type { BrowserActivity, RuntimeEvent } from "../shared/runtime-events.ts";
import { BrowserCompatibility, navigationSite, renderingResult } from "./browser-compatibility.ts";
import { browserChecks, pendingDiagnostic } from "./browser-checks.ts";
import { browserInstructions, browserIntent } from "./browser-intent.ts";
import type { createSharedBrowser } from "./shared-vps-browser.ts";
import type { TurnOwner } from "./turn-resources.ts";

export const PAGE_UNVERIFIED = "OpenBot could not confirm the requested page in the foreground of this bot's VPS browser.";
export const DESKTOP_OCCUPIED = "The VPS desktop was unavailable. The visible step is still pending.";
export const WINDOW_UNVERIFIED = "OpenBot could not confirm this bot's browser window was in front on the VPS.";
const WINDOW_OCCUPIED = "The VPS desktop was unavailable. Opening the browser window is still pending.";

export function isBrowserPending(reason?: string | null) {
  return reason === PAGE_UNVERIFIED || reason === DESKTOP_OCCUPIED || reason === WINDOW_UNVERIFIED || reason === WINDOW_OCCUPIED || pendingDiagnostic(reason);
}

export function browserPendingMessage(reason: string) {
  if (pendingDiagnostic(reason)) return `**${reason}** Ask me to continue the unfinished checks when you're ready.`;
  return `**${reason}** Would you like me to open it on the desktop when you’re ready?`;
}

type Setup = {
  owner: TurnOwner;
  scope: string;
  text: string;
  continuing: boolean;
  resumedChecks?: ReturnType<typeof browserChecks>;
  openBrowser?: ReturnType<typeof createSharedBrowser>;
  busy: () => boolean;
  epoch: () => number;
};
type Call = { name: string; site?: string; activity: BrowserActivity };
const computerAction = /^(?:open_bot_browser|verify_visible_page|get_window_state|bring_to_front|type_text|press_key|hotkey|click|double_click|scroll|set_value)$/;
const readOnly = /^(?:get_.*|list_.*|clipboard_read|verify_state|end_session)$/;

const useDesktop = /^(?:(?:yes|please|go|go ahead and)[, ]+)*(?:use|try again on|do it on) (?:a |the )?(?:shared )?(?:vps(?: desktop)?|desktop)(?: please)?[.!]*$/i;
const desktopCheck = /^(?:get (?:shared desktop status|desktop state)|open (?:the )?bot browser)[.!]*$/i;
const resumeChecks = /^(?:please )?(?:continue|resume)(?: (?:the )?(?:(?:remaining|unfinished|missing) )?(?:checks|tests|diagnostic))?[.!]*$/i;

export function visibleFollowUp(text: string, messages: readonly { role?: string; kind?: string; text?: string; tool?: { name: string; ok?: boolean } }[], botName?: string) {
  const recent = messages.slice(-40);
  const last = recent.findLast(row => row.role === "bot" && row.kind === "text")?.text;
  if (last && resumeChecks.test(text.trim())) {
    const current = messages.at(-1);
    const index = messages.length - (current?.role === "user" && current.text?.trim() === text.trim() ? 2 : 1);
    const notice = messages[index];
    const reason = last.split("**", 2)[1];
    if (notice?.role === "bot" && notice.kind === "text" && reason && pendingDiagnostic(reason) && notice.text === browserPendingMessage(reason)) {
      const request = messages.findLast((row, i) => i < index && row.role === "user");
      const resumedChecks = request?.text && browserChecks(request.text, reason);
      if (resumedChecks) return { continuing: true, text, resumedChecks };
    }
  }
  const pendingPage = (reply?: string) => reply?.startsWith("**" + DESKTOP_OCCUPIED) || reply?.startsWith("**" + PAGE_UNVERIFIED);
  const pendingWindow = last?.startsWith("**" + WINDOW_UNVERIFIED) || last?.startsWith("**" + WINDOW_OCCUPIED);
  const affirmative = /^(?:yes|sure|ok(?:ay)?|go ahead|please do|try again)(?:[, ]+(?:please|now|do it|go ahead))?[.!]*$/i.test(text.trim());
  if (pendingWindow && (affirmative || useDesktop.test(text.trim()))) return { continuing: true, text: "Open bot browser" };
  const permission = /^(?:please )?let (.{1,100}) use (?:a|the|its) browser[.!]*$/i.exec(text.trim());
  if (permission && permission[1]!.toLowerCase() === botName?.toLowerCase()) {
    const pending = recent.findLastIndex(row => row.role === "bot" && row.kind === "text" && pendingPage(row.text));
    if (pending >= 0 && recent.slice(pending + 1).every(row => {
      if (row.tool?.ok && row.tool.name.endsWith("verify_visible_page")) return false;
      if (row.role !== "user") return true;
      const request = row.text?.trim() ?? "";
      return (row === recent.at(-1) && request === text.trim()) || desktopCheck.test(request) || useDesktop.test(request);
    })) return { continuing: true, text: "Open it" };
  }
  const pending = pendingPage(last);
  const continuing = pending || /https?:\/\//i.test(last ?? "") || recent.some(row => row.tool?.ok && (
    /(?:open_bot_browser|verify_visible_page|browser_navigate|agent_browser_open|web_search)$/.test(row.tool.name) ||
    methodFor(row.tool.name) === "api"
  ));
  return { continuing, text: pending && (affirmative || useDesktop.test(text.trim())) ? "Open it" : text };
}

function methodFor(title: string): BrowserActivity["method"] | undefined {
  if (/^(?:mcp__)?playwright(?:__|[.:/])browser_/i.test(title)) return "playwright";
  if (/^(?:mcp__)?obscura(?:__|[.:/])/i.test(title)) return "obscura";
  if (/^(?:web_search|search_web|WebSearch)$/.test(title)) return "search";
  if (/^(?:mcp__)?(?:claude_ai_)?(?:gmail|google_?calendar|outlook|composio)(?:_|[.:/])/i.test(title)) return "api";
}

export class BrowserWork {
  readonly windowOnly: boolean;
  readonly required: boolean;
  readonly prompt: string;
  readonly research: boolean;
  nativeRead = false;
  readerUnavailable?: string;
  readonly generation: string;
  private setup: Omit<Setup, "text" | "continuing" | "resumedChecks">;
  private memory: BrowserCompatibility;
  private checks: ReturnType<typeof browserChecks>;
  private readAt?: number;
  private verifiedAt?: number;
  private openedAt?: number;
  private occupied = false;
  private turnId?: string;
  private calls = new Map<string, Call>();
  private failures = new Map<string, BrowserActivity["method"]>();
  private priorIssues: ReadonlySet<string>;
  readonly observations = new BrowserObservations();
  revision = 0;

  constructor(setup: Setup, memory: BrowserCompatibility) {
    const { text, continuing, resumedChecks, ...state } = setup;
    this.setup = state;
    this.generation = setup.owner.generation;
    this.memory = memory;
    this.checks = resumedChecks ?? browserChecks(text);
    const intent = this.checks
      ? this.checks.visible ? this.checks.background ? "mixed" : "visible" : "background"
      : browserIntent(text, continuing);
    this.research = intent === "background" || intent === "mixed";
    this.windowOnly = intent === "window";
    this.required = this.windowOnly || intent === "visible" || intent === "mixed";
    const history = memory.history(setup.scope, text);
    this.priorIssues = new Set(history.keys());
    this.prompt = browserInstructions(intent, this.required && this.unavailable(), [...history.values()].join("")) + (this.checks?.prompt ?? "");
  }

  unavailable() {
    if (this.setup.busy()) this.occupied = true;
    return this.occupied;
  }

  invalidateWindow() {
    this.revision++;
    this.verifiedAt = undefined;
    this.readAt = undefined;
  }

  beforeAction(name: string) {
    if (readOnly.test(name)) return;
    this.invalidateWindow();
    if (name === "open_bot_browser") this.openedAt = undefined;
  }

  observed(name: string, args: Record<string, unknown>, epoch: number) {
    const info = this.setup.openBrowser?.info();
    if (!info) return;
    if (name === "open_bot_browser") this.openedAt = epoch;
    if (name === "get_window_state" && this.openedAt === epoch && String(args.window_id) === String(info.window)) this.readAt = epoch;
  }

  startVerification() {
    this.verifiedAt = undefined;
    return ++this.revision;
  }

  windowRead(epoch: number) { return this.openedAt === epoch && this.readAt === epoch; }
  confirm(epoch: number, proof: "window" | "page", title?: string) {
    if (!this.windowRead(epoch) || (!this.windowOnly && proof !== "page")) return;
    this.verifiedAt = epoch;
    if (proof === "page" && title) this.checks?.verified(title);
  }

  progress() { return this.checks?.progress() ?? ""; }

  private desktop(): BrowserActivity {
    const info = this.setup.openBrowser?.info();
    return { method: info?.browser ?? "vps", ...(info?.fallback ? { fallback: "launch" as const } : {}) };
  }

  event(event: RuntimeEvent): RuntimeEvent {
    if (event.type === "turn.started") this.turnId = event.turnId;
    if (this.turnId && event.turnId && this.turnId !== event.turnId) return event;
    if (event.type === "item.completed" && event.itemType === "assistant_text") this.checks?.observe(event.text);
    if (event.type === "turn.completed") {
      if (!event.ok || event.stopReason === "interrupted" || event.stopReason === "cancelled") return event;
      const pending = this.checks?.pending();
      if (pending) return { ...event, ok: false, stopReason: pending };
      if (!this.required) return event;
      if (this.verifiedAt === this.setup.epoch() && !this.unavailable()) return event;
      const occupied = this.unavailable();
      const stopReason = this.windowOnly ? (occupied ? WINDOW_OCCUPIED : WINDOW_UNVERIFIED) : (occupied ? DESKTOP_OCCUPIED : PAGE_UNVERIFIED);
      return { ...event, ok: false, stopReason };
    }
    if (event.type === "item.started" && event.itemType === "tool") {
      const title = event.title ?? "";
      const name = title.replace(/^(?:mcp__)?(?:computer|playwright|obscura)(?:__|[.:/])/i, "");
      const native = this.nativeRead && /^(?:mcp__browser__|browser[.:/])?agent_browser_/.test(title);
      const method = event.browserActivity?.method ?? (native ? "obscura" : methodFor(title));
      const navigated = method === "playwright" && name === "browser_navigate" ||
        method === "obscura" && /(?:^|__|[.:/])(?:agent_browser_open|browser_navigate|open)$/.test(name);
      const site = navigated ? navigationSite(event.input) : undefined;
      let activity: BrowserActivity;
      if (method) {
        activity = { method };
        if (site && this.failures.has(site) && this.failures.get(site) !== method) activity.fallback = "rendering";
        else if (site && this.priorIssues.has(site)) activity.fallback = "compatibility";
        else if (this.occupied) activity.fallback = "occupied";
      } else if (computerAction.test(name)) activity = this.desktop();
      else return event;
      if (event.itemId) this.calls.set(event.itemId, { name, site, activity });
      return { ...event, browserActivity: activity };
    }
    if (event.type === "item.completed" && event.itemType === "tool" && event.itemId) {
      const call = this.calls.get(event.itemId);
      this.calls.delete(event.itemId);
      if (!call) return event;
      if (call.name === "open_bot_browser" && event.ok) return { ...event, browserActivity: this.desktop() };
      const { method } = call.activity;
      if (call.site && (method === "playwright" || method === "obscura")) {
        const result = renderingResult(event.ok, event.output);
        if (result) this.memory.remember(this.setup.scope, call.site, method, result);
        if (result === "incompatible") this.failures.set(call.site, method);
        else if (result === "success") this.failures.delete(call.site);
      }
    }
    return event;
  }
}

export class BrowserTurns {
  private turns = new Map<string, BrowserWork>();
  readonly memory: BrowserCompatibility;
  constructor(file: string) { this.memory = new BrowserCompatibility(file); }

  begin(setup: Setup) {
    const work = new BrowserWork(setup, this.memory);
    this.turns.set(setup.owner.threadId, work);
    return work;
  }

  get(owner: TurnOwner) {
    const work = this.turns.get(owner.threadId);
    return work?.generation === owner.generation ? work : undefined;
  }

  end(owner: TurnOwner) { if (this.get(owner)) this.turns.delete(owner.threadId); }
  clear() { this.turns.clear(); this.memory.close(); }
  event(event: RuntimeEvent, generation?: string) {
    const work = this.turns.get(event.threadId);
    return work && work.generation === generation ? work.event(event) : event;
  }
}
