import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { DesktopDecision, DesktopInput, DesktopStep } from "../../shared/execution-worker.ts";
import { allowsTool, type ToolScope } from "../../shared/tool-scope.ts";
import { UnverifiedStopError, type ProviderInstance, type TextGenerationUsage } from "../contracts.ts";
import type { ChatTransport } from "../drivers/mcp-lazy-catalog.ts";
import { annotateSandboxInputResult, foregroundSandboxInput } from "../sandbox-desktop-input.ts";
import type { BrowserTurns } from "../browser-work.ts";
import type { BotRecord } from "../store.ts";
import { runWorkerTools } from "./worker-tools.ts";
import { wakeDesktop, wakeVpsHost } from "./worker-wake.ts";
import { configuredVpsPower } from "../vps-power.ts";
import { desktopKey } from "./laptop-desktop.ts";
import { vpsConfigForBot, vpsSshAliasForBot } from "../vps-hosts.ts";
import type { AppConfig } from "../config.ts";
import { browserEvidence, type BrowserEvidence } from "./browser-evidence.ts";
import { approvedUpload } from "./browser-upload.ts";
import { inspectVpsForAuto } from "../vps-computer.ts";
import { createSharedBrowser } from "../shared-vps-browser.ts";
import { SHARED_FRESH_OBSERVATION, sharedObservationTool, sharedVpsOwnerId, sharedVpsResource } from "../shared-vps.ts";
import type { SharedVpsGateway, SharedVpsTarget } from "../shared-vps-gateway.ts";
import type { SharedVpsSeat } from "../shared-vps-seat.ts";
import type { TurnOwner, TurnResources } from "../turn-resources.ts";
import { redactSecrets } from "../redact.ts";

export interface WorkerVps {
  container: string;
  scope?: ToolScope;
  rpc(frame: unknown): Promise<unknown>;
  evidence?(pid: number, title: string, labels: string[], expected: string[]): Promise<BrowserEvidence>;
  foreground?(): Promise<boolean>;
  fileDialog?(): Promise<{ pid: number; window_id: number } | undefined>;
  uploadPath?(name: string, sha256: string): Promise<string>;
  close(): void;
  uncertain(): boolean;
}

interface DesktopHost {
  config: AppConfig;
  session(bot: BotRecord): string;
  bots(): readonly BotRecord[];
  eligible(bot: BotRecord): boolean;
  busy(owner: string): boolean;
  controls(): { browserTurns: BrowserTurns; gateway: SharedVpsGateway; seat: SharedVpsSeat; resources: TurnResources };
}

export function createWorkerComputers(host: DesktopHost) {
  function target(bot: BotRecord) {
    if (bot.computer !== "cloud" || bot.cloudBackend !== "vps" || !host.eligible(bot)) return;
    const alias = vpsSshAliasForBot(host.config, bot);
    if (!alias || host.busy(sharedVpsOwnerId(alias))) return;
    const key = desktopKey(bot, alias);
    if (key) return { target: key, alias, autoStartVps: bot.autoStartVps === true };
  }
  const desktops = () => host.bots().flatMap(bot => {
    const info = target(bot);
    return info ? [{ target: info.target, label: bot.name + " — " + info.alias + (info.autoStartVps ? " (may start its desktop and an approved VPS host)" : "") }] : [];
  });
  async function connect(input: Pick<DesktopInput, "target" | "text">, attempt: string, current: () => boolean, step: Run["step"], signal: AbortSignal, rawBrowserState = false) {
    const bot = host.bots().find(candidate => target(candidate)?.target === input.target);
    const alias = bot && vpsSshAliasForBot(host.config, bot);
    const { browserTurns, gateway, seat, resources } = host.controls();
    if (!bot || !alias || !current() || seat.recovering(alias)) throw new Error("No matching desktop");
    const config = vpsConfigForBot(host.config, bot);
    const prompt = input.text, session = host.session(bot);
    let status = await inspectVpsForAuto(config, sharedVpsOwnerId(alias));
    const owner = { threadId: attempt, generation: attempt };
    if (bot.autoStartVps) {
      const granted = () => current() && host.bots().some(candidate => candidate.id === bot.id && target(candidate)?.target === input.target);
      const wake = { status, alias, config, owner, seat, resources, current: granted, step, signal };
      const power = !status.daemonUp && configuredVpsPower(alias, bot.id);
      if (power) status = await wakeVpsHost(wake, power);
      else if (status.container === "stopped") status = await wakeDesktop(wake);
      if (!granted()) throw new Error("The laptop desktop grant changed during startup");
    }
    const container = status.container_id;
    if (!current() || status.sshAlias !== alias || !status.ready || !status.managed || !status.imageMatches ||
        !container || !/^[0-9a-f]{64}$/.test(container)) throw new Error("The shared VPS desktop is not ready");
    const temporaryProfile = bot.browserProfile === "guest";
    const openBrowser = !temporaryProfile ? createSharedBrowser({
      alias, container, botId: bot.id, session, prompt,
      notify: () => { throw new Error("A browser change requires a desktop notification"); },
    }) : undefined;
    const browsing = browserTurns.begin({
      owner, scope: JSON.stringify([bot.id, session]), openBrowser, text: prompt, continuing: false,
      epoch: () => seat.version(alias), busy: () => seat.recovering(alias) || seat.requested(alias),
    });
    return bindWorkerVps({ alias, container, openBrowser, temporaryProfile, browsing, rawBrowserState, toolScope: bot.toolScope },
      owner, current, gateway, seat, resources, () => browserTurns.end(owner));
  }
  async function actionBrowser(botId: string, alias: string, profile: string, container: string, current: () => boolean, signal: AbortSignal) {
    const identify = () => host.bots().find(bot => bot.id === botId && (bot.browserProfile ?? "default") === profile &&
      profile !== "guest" && target(bot)?.alias === alias);
    const bot = identify();
    const key = bot && target(bot)?.target;
    if (!key) throw new Error("The approved browser is unavailable");
    const active = () => {
      const fresh = identify();
      return !signal.aborted && current() && !!fresh && target(fresh)?.target === key;
    };
    return connect({ target: key, text: "Inspect the prepared browser page in this bot's browser." }, randomUUID(), active,
      async request => request.action === "complete" ? "received" : request.action === "request" && request.container === container ? "allow" : "deny", signal, true);
  }
  return { target, desktops, connect, actionBrowser };
}

export function bindWorkerVps(target: SharedVpsTarget, owner: TurnOwner, current: () => boolean,
  gateway: SharedVpsGateway, seat: SharedVpsSeat, resources: TurnResources, end: () => void): WorkerVps {
  const { alias, container } = target;
  const resource = sharedVpsResource(alias);
  const active = () => current() && !seat.recovering(alias) && !seat.requested(alias);
  const claim = async () => {
    if (!active() || !resources.claim(resource, owner)) throw new Error("Desktop unavailable");
  };
  return {
    container, scope: target.toolScope,
    async evidence(pid, title, labels, expected) {
      if (!active() || !resources.owns(resource, owner) || target.openBrowser?.readTarget()?.pid !== pid) throw new Error("Browser control lost");
      return browserEvidence(alias, container, pid, title, labels, expected);
    },
    async foreground() {
      const state = active() && await target.openBrowser?.checkForeground("");
      return active() && (state === "blank" || state === "different");
    },
    async fileDialog() {
      const dialog = active() && await target.openBrowser?.fileDialog();
      if (dialog && active()) return dialog;
    },
    async uploadPath(name, sha256) {
      if (!active() || !resources.owns(resource, owner)) throw new Error("Browser control lost");
      return approvedUpload(alias, container, name, sha256);
    },
    async rpc(frame) {
      if ((frame as { method: string }).method === "tools/call") await claim();
      return gateway.rpc(target, { owner: owner.threadId + ":" + owner.generation, active, claim }, frame);
    },
    close() { resources.release(owner); end(); },
    uncertain: () => seat.needsRecovery(alias),
  };
}

interface Run {
  input: DesktopInput;
  provider: ProviderInstance;
  desktop: WorkerVps;
  signal: AbortSignal;
  current(): boolean;
  step(request: DesktopStep): Promise<DesktopDecision>;
  onUsage(value: TextGenerationUsage): void;
}

function desktopTransport(run: Run, receipts: Set<string>): ChatTransport {
  const { desktop, signal, step, current } = run;
  const check = () => {
    signal.throwIfAborted();
    if (!current()) throw new Error("Laptop grant changed");
  };
  const failure = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
  return {
    async tools(_, include = () => true) {
      check();
      const result = await desktop.rpc({ jsonrpc: "2.0", id: randomUUID(), method: "tools/list" }) as { tools: unknown[] };
      return result.tools.filter(include);
    },
    async call(method, params, callSignal) {
      check();
      const operation = randomUUID();
      const frame = JSON.parse(foregroundSandboxInput(JSON.stringify({ jsonrpc: "2.0", id: operation, method, params })));
      const { name, arguments: args } = frame.params;
      if (method !== "tools/call" || !allowsTool(desktop.scope, { kind: "mcp", server: "computer", name }, args)) {
        throw new Error("Desktop tool is outside this bot's selection");
      }
      const safe = redactSecrets(args);
      if (JSON.stringify(safe) !== JSON.stringify(args)) return failure("Sensitive arguments cannot be sent for remote approval.");
      let decision = await step({ action: "request", operation, container: desktop.container, name, args });
      for (let first = true; decision === "wait"; first = false) {
        if (!first) await delay(1000, undefined, { signal: callSignal });
        check();
        decision = await step({ action: "claim", operation });
      }
      if (decision === "deny") return failure("Permission denied. Do not retry this action.");
      if (decision === "observe") return failure(SHARED_FRESH_OBSERVATION);
      if (decision !== "allow") throw new Error("Desktop authorization ended");
      check();
      callSignal.throwIfAborted();
      if (!sharedObservationTool(name)) receipts.add(operation);
      const output = await desktop.rpc(frame) as { isError?: boolean };
      if (desktop.uncertain() || await step({ action: "complete", operation, ok: !output.isError }) !== "received") {
        throw new UnverifiedStopError();
      }
      receipts.delete(operation);
      return JSON.parse(annotateSandboxInputResult(JSON.stringify({ id: operation, result: output }))).result;
    },
    async close() {},
  };
}

export async function runWorkerDesktop(run: Run) {
  const { desktop, provider } = run;
  const pendingReceipts = new Set<string>();
  const runtime = provider.workerDesktop?.(desktopTransport(run, pendingReceipts));
  if (!runtime) throw new Error("This model cannot use the shared desktop");
  const text = await runWorkerTools(run, runtime, {
    allow: desktop.scope?.allow?.filter(selector => selector.startsWith("mcp:computer:")) ?? ["mcp:computer:*"],
    deny: desktop.scope?.deny ?? [],
  });
  if (pendingReceipts.size || desktop.uncertain()) throw new UnverifiedStopError();
  return text;
}
