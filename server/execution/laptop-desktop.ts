import { createHash } from "node:crypto";
import { workerInput, type DataToolInput, type DesktopDecision, type DesktopInput, type DesktopStep, type WorkerModel } from "../../shared/execution-worker.ts";
import { allowsTool, parseToolScope, type ToolScope } from "../../shared/tool-scope.ts";
import type { ProviderAdapter, RuntimeEvent, SendTurnInput } from "../contracts.ts";
import { createChatToolApproval } from "../drivers/chat-tool-approval.ts";
import { listsComputerTool } from "../computer-tool-list.ts";
import { sharedObservationTool, sharedVpsResource } from "../shared-vps.ts";
import type { SharedVpsSeat } from "../shared-vps-seat.ts";
import { toolDetailPreview } from "../tool-summary.ts";
import type { TurnOwner, TurnResources } from "../turn-resources.ts";
import { ApprovalDeadlines, permissionTimeout } from "./approval-deadline.ts";
import type { ExecutionPermit } from "./admission.ts";
import { ROW_SELECTOR, dataArguments, laptopDataScope } from "./laptop-data.ts";
export { laptopDataScope, laptopDataTarget } from "./laptop-data.ts";

export const START_DESKTOP = "start_shared_desktop";

export function desktopKey(bot: { id: string; autoStartVps?: boolean; browserProfile?: unknown; toolScope?: ToolScope }, alias: string) {
  const scope = parseToolScope(bot.toolScope);
  if (!scope.ok || !allowsTool(scope.scope, { kind: "mcp", server: "computer", name: "get_desktop_state" })) return;
  return createHash("sha256").update(JSON.stringify([bot.id, alias, bot.browserProfile ?? null,
    scope.scope?.allow?.slice().sort(), scope.scope?.deny?.slice().sort(), ...(bot.autoStartVps ? [START_DESKTOP] : [])])).digest("hex");
}

type Target = {
  model: WorkerModel;
  target: string;
  botId: string;
  owner: TurnOwner;
  current(): boolean;
} & ({ kind: "data" } | {
  kind?: "desktop";
  autoStartVps?: boolean;
  alias: string;
  resources: TurnResources;
  seat: SharedVpsSeat;
});

type Request = Extract<DesktopStep, { action: "request" }>;
type Action = { request: Request; allowed?: boolean; automatic: boolean; epoch?: number };
type Emit = (event: Partial<RuntimeEvent>) => void;

export class LaptopDesktop {
  readonly offer: WorkerModel & { target: string; kind: "desktop" | "data" };
  private readonly target: Target;
  private readonly owner: string;
  private readonly used = new Set<string>();
  private readonly received = new Map<string, boolean>();
  private readonly controller = new AbortController();
  private gate?: ReturnType<typeof createChatToolApproval>;
  private deadlines?: ApprovalDeadlines;
  private action?: Action;
  private container?: string;
  private emit?: Emit;
  private turn?: Pick<SendTurnInput, "toolScope" | "approvalMode" | "approvalModeNow">;
  private permit?: ExecutionPermit;
  private assignment?: DesktopInput | DataToolInput;
  private launched = false;

  constructor(target: Target) {
    this.target = target;
    this.owner = target.owner.threadId + ":" + target.owner.generation;
    this.offer = { ...target.model, target: target.target, kind: target.kind ?? "desktop" };
  }

  current() {
    try {
      return !this.controller.signal.aborted && (!this.permit || this.permit.current()) && this.target.current();
    } catch { return false; }
  }

  prepare(turn: SendTurnInput, permit: ExecutionPermit, emit: Emit, warn: () => void, stop: (reason: "approval" | "limit") => void) {
    const { threadId, text, system, transcript } = turn;
    const parsed = workerInput.safeParse({ ...this.offer, text, system, transcript });
    if (this.turn || !this.current() || !parsed.success || parsed.data.kind !== this.offer.kind ||
        (this.offer.kind === "data" && !laptopDataScope(turn.toolScope)) ||
        threadId !== this.target.owner.threadId || turn.botId !== this.target.botId ||
        turn.model !== this.offer.model || turn.images?.length || turn.effort || turn.variant ||
        turn.guestConfined || turn.resumeCursor != null) return false;
    this.turn = { toolScope: turn.toolScope, approvalMode: turn.approvalMode, approvalModeNow: turn.approvalModeNow };
    this.permit = permit;
    this.assignment = parsed.data;
    this.emit = emit;
    const deadlines = this.deadlines = new ApprovalDeadlines(threadId, permit.policy, warn, stop, permit.allowanceMs);
    permit.trackApprovals(() => deadlines.nextApproval());
    this.gate = createChatToolApproval({
      signal: this.controller.signal, timeoutMs: permissionTimeout(threadId),
      open(ask) {
        deadlines.open(ask.id);
        emit({ type: "request.opened", requestType: "permission", requestId: ask.id, tool: ask.tool, summary: ask.summary, allowSession: false });
      },
      resolved(ask, allowed, source) {
        deadlines.resolve(ask.id);
        emit({ type: "request.resolved", requestId: ask.id, behavior: allowed ? "allow" : "deny", source });
      },
      openQuestion() {}, resolvedQuestion() {},
    });
    return true;
  }

  launch() {
    if (this.launched || !this.current()) return;
    if (!this.assignment) return "waiting";
    this.launched = true;
    const input = this.assignment;
    this.assignment = undefined;
    return input;
  }

  answer(id: string, decision: Parameters<ProviderAdapter["respondToRequest"]>[2]) {
    if (!this.current() || !this.deadlines?.accepts(id) || (decision.behavior === "allow" && decision.always)) return "unavailable";
    return this.gate?.answer(id, decision.behavior) ?? "unavailable";
  }

  private full() { return (this.turn?.approvalModeNow?.() ?? this.turn?.approvalMode) === "full"; }

  step(step: DesktopStep): DesktopDecision {
    const desktop = this.target.kind === "data" ? undefined : this.target;
    const { owner } = this.target;
    const server = desktop ? "computer" : "data";
    const { operation } = step;
    const action = this.action;
    if (step.action === "complete" && this.received.has(operation)) {
      return this.received.get(operation) === step.ok ? "received" : "stopped";
    }
    if (step.action === "complete" && action?.epoch !== undefined && action.request.operation === operation) {
      const { name } = action.request;
      if (desktop) {
        if (sharedObservationTool(name)) {
          if (step.ok) desktop.seat.note(desktop.alias, this.owner, action.epoch);
        } else {
          if (!this.permit?.desktopReceipts?.record(operation, step.ok)) return "stopped";
          desktop.seat.finish(desktop.alias, this.owner, operation, step.ok ? name : undefined);
        }
      }
      this.action = undefined;
      this.received.set(operation, step.ok);
      this.emit?.({ type: "item.completed", itemType: "tool", itemId: operation, ok: step.ok });
      return "received";
    }
    if (!this.launched || !this.gate || !this.turn || !this.current() || (desktop && desktop.seat.recovering(desktop.alias))) return "stopped";
    if (step.action === "request") {
      const { name, args, container } = step;
      const starting = name === START_DESKTOP;
      if (action || this.used.has(operation) || this.used.size >= 512 ||
          (this.container && this.container !== container)) return "stopped";
      if (!desktop) {
        if (container !== this.offer.target || !laptopDataScope(this.turn.toolScope) ||
            !dataArguments(name, args, !!this.turn.toolScope?.allow?.includes(ROW_SELECTOR))) return "stopped";
      } else if (starting) {
        if (!desktop.autoStartVps || this.used.size || Object.keys(args).length) return "stopped";
      } else if (!listsComputerTool(name, true) || !allowsTool(this.turn.toolScope, { kind: "mcp", server: "computer", name }, args) ||
          (sharedObservationTool(name) && Object.keys(args).length)) return "stopped";
      this.used.add(operation);
      this.container = container;
      const automatic = this.full();
      const pending: Action = { request: step, automatic };
      this.action = pending;
      const summary = !desktop ? (args.target === undefined ? "Share this bot’s laptop Data catalog with the model." :
        "Share a sample of up to 20 rows from this laptop table with the model. " + toolDetailPreview(args)) :
        starting ? "Start the existing shared VPS desktop for this bot, including its host if an owner-installed power hook is configured. Hosting charges may apply." : toolDetailPreview(args);
      const shown = { title: server + "_" + name, input: args, ask: true };
      const block = this.gate.floored({ full: automatic, threadId: owner.threadId, botId: this.target.botId, shown, summary });
      if (block) {
        this.emit?.({ type: "runtime.notice", message: block.line });
        this.action = undefined;
        return "deny";
      }
      if (automatic) pending.allowed = true;
      else void this.gate.ask("mcp__" + server + "__" + name, summary ?? "This tool has no arguments.").then(allowed => { pending.allowed = allowed; });
      return "wait";
    }
    if (step.action !== "claim" || !action || action.request.operation !== operation || action.epoch !== undefined) return "stopped";
    if (action.allowed === undefined) return "wait";
    if (!action.allowed || action.automatic && !this.full()) {
      this.action = undefined;
      return "deny";
    }
    if (!desktop) {
      if (!laptopDataScope(this.turn.toolScope) || !dataArguments(action.request.name, action.request.args, !!this.turn.toolScope?.allow?.includes(ROW_SELECTOR))) return "stopped";
      action.epoch = 0;
      this.emit?.({ type: "item.started", itemType: "tool", itemId: operation, title: "data_" + action.request.name,
        input: toolDetailPreview(action.request.args) });
      return "allow";
    }
    const { resources, alias, seat } = desktop;
    const resource = sharedVpsResource(alias);
    if (seat.requested(alias) || !resources.claim(resource, owner)) {
      if (!resources.owns(resource, owner)) resources.startWaiting(resource, owner, () => this.current());
      return "wait";
    }
    const { name, container, args } = action.request;
    if (!sharedObservationTool(name)) {
      const result = name === START_DESKTOP
        ? seat.admitStart(alias, this.owner, operation, container) ? "ok" : "recovering"
        : seat.admit(alias, this.owner, operation, container);
      if (result !== "ok") {
        this.action = undefined;
        return result === "stale" ? "observe" : "stopped";
      }
      let recorded = false;
      try {
        recorded = this.permit?.desktopReceipts?.authorize(operation, name) === true;
      } finally {
        if (!recorded) {
          this.cancel();
          seat.finish(alias, this.owner, operation);
        }
      }
      if (!recorded) return "stopped";
    }
    action.epoch = seat.version(alias);
    this.emit?.({ type: "item.started", itemType: "tool", itemId: operation, title: server + "_" + name, input: toolDetailPreview(args) });
    return "allow";
  }

  activeMs() { return this.deadlines?.close(); }

  canFinish() { return this.launched && !this.action && this.current(); }

  cancel() {
    this.controller.abort();
    this.deadlines?.close();
    this.gate?.close();
    this.assignment = undefined;
  }

  close() {
    this.cancel();
    if (this.target.kind === "data") return false;
    const { alias, seat, resources, owner } = this.target;
    const uncertain = this.action?.epoch !== undefined && !sharedObservationTool(this.action.request.name);
    if (uncertain) seat.block(alias);
    resources.releaseOne(sharedVpsResource(alias), owner);
    return uncertain;
  }
}
