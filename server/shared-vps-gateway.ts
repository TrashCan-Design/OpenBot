import { compactWindow } from "./browser-compact.ts";
import { desktopBrowserTool, verifyPageTool, type createSharedBrowser } from "./shared-vps-browser.ts";
import { imagesIn, windowEvidence } from "./browser-observations.ts";
import type { BrowserWork } from "./browser-work.ts";
import { DESKTOP_DISCOVERY, listsComputerTool } from "./computer-tool-list.ts";
import { randomUUID } from "node:crypto";
import type { SharedVpsSeat } from "./shared-vps-seat.ts";
import { SHARED_FRESH_OBSERVATION } from "./shared-vps.ts";
import { cachedToolCheck } from "./mcp-schema-validator.ts";
import { allowsTool, type ToolScope } from "../shared/tool-scope.ts";

type Json = Record<string, unknown>;
type NamedTool = Json & { name: string };
export interface SharedVpsTarget {
  alias: string;
  container: string;
  openBrowser?: ReturnType<typeof createSharedBrowser>;
  browsing?: BrowserWork;
  temporaryProfile?: boolean;
  rawBrowserState?: boolean;
  toolScope?: ToolScope;
}
export interface SharedVpsBackend {
  isClosed?(): boolean;
  tools(signal: AbortSignal): Promise<unknown[]>;
  call(method: string, params: unknown, signal: AbortSignal, timeout: number): Promise<unknown>;
  close(): Promise<void>;
}
export interface SharedVpsCaller {
  owner: string;
  active(): boolean;
  claim(): Promise<void>;
}
type Connection = { ready: boolean; key: string; backend: SharedVpsBackend; tools: Promise<NamedTool[]>; timer?: ReturnType<typeof setTimeout> };
type Frame = { result: Json; at: number; epoch: number; owner: string | null };
const object = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const failure = (text: string): Json => ({ isError: true, content: [{ type: "text", text }] });

function supportsText(tool: NamedTool | undefined) {
  const schema = tool?.inputSchema;
  return object(schema) && object(schema.properties) && object(schema.properties.include_screenshot) &&
    schema.properties.include_screenshot.type === "boolean";
}

function textWindowDefault(tool: NamedTool): NamedTool {
  if (tool.name !== "get_window_state" || !supportsText(tool)) return tool;
  const schema = tool.inputSchema as Json;
  const properties = schema.properties as Json;
  return { ...tool, inputSchema: { ...schema, properties: { ...properties, include_screenshot: {
    ...properties.include_screenshot as Json, default: false,
    description: "Text by default. Request an image for visual details or before acting on coordinates.",
  } } } };
}

const statusTool = {
  name: "get_shared_desktop_status",
  description: "Read the shared desktop input lock, queue and recovery steps without claiming control or capturing the screen.",
  inputSchema: { type: "object", properties: { include_diagnostics: { type: "boolean", description: "Include this turn’s shared desktop capture counters. Live preview frames are counted separately." } }, additionalProperties: false },
};
const browserWorkflow = [
  "get_desktop_state", desktopBrowserTool.name, "get_window_state", verifyPageTool.name,
  "bring_to_front", "hotkey", "type_text", "press_key", "click",
];
function browserToolRank(tool: NamedTool) {
  const rank = browserWorkflow.indexOf(tool.name);
  return rank < 0 ? browserWorkflow.length : rank;
}
function browserRestriction(target: SharedVpsTarget, name: string) {
  if (target.temporaryProfile) return "The shared VPS browser saves sign-ins and cannot use a temporary profile. Ask the user to select this bot's own profile.";
  if (!target.openBrowser) return "The shared VPS browser is not configured for this turn.";
  if (!allowsTool(target.toolScope, { kind: "mcp", server: "computer", name })) return `This bot's tool selection excludes ${name}. Check the bot's Access settings.`;
}
function browserDiagnostic(target: SharedVpsTarget) {
  return browserRestriction(target, desktopBrowserTool.name) ?? browserRestriction(target, verifyPageTool.name)
    ?? "Computer server provides open_bot_browser and verify_visible_page. Check deferred tools if missing.";
}
const recoveryHelp = "Shared desktop input is paused. Ask the person to stop any active bot turn and confirm Reset desktop in Settings → Bot desktops if it is safe to lose unsaved work. Do not retry the previous action.";
const recoveryReasons = {
  viewer: "viewer disconnect not confirmed",
  action: "desktop action not confirmed",
  reconnect: "reconnection not confirmed",
  unknown: "unresolved desktop operation",
};

/** Only the server dispatches shared actions and acknowledges their results. Agent callbacks cannot release a writer. */
export class SharedVpsGateway {
  private readonly seat: SharedVpsSeat;
  private readonly connect: (target: SharedVpsTarget) => SharedVpsBackend;
  private readonly connections = new Map<string, Connection>();
  private readonly captures = new Map<string, Promise<Frame>>();
  private readonly cached = new Map<string, Frame>();
  private readonly recovery = new Set<string>();
  private readonly preparing = new Set<string>();
  private readonly writing = new Map<string, string>();
  private activeCalls = 0;
  private readers = 0;
  private closed = false;
  constructor(seat: SharedVpsSeat, connect: (target: SharedVpsTarget) => SharedVpsBackend) { this.seat = seat; this.connect = connect; }

  inputStatus(alias: string) {
    const { controller, recovering } = this.seat.frame(alias);
    const { needsRecovery, recoveryCause, waitingQueue } = this.seat.snapshot(alias, () => null);
    let reason: string | undefined;
    if (this.recovery.has(alias)) reason = "The shared desktop is reconnecting. Wait for confirmation.";
    else if (recoveryCause) reason = `${recoveryHelp} Reason: ${recoveryReasons[recoveryCause]}.`;
    else if (recovering) reason = "The previous desktop action or viewer is finishing. Wait for handoff.";
    return { controller, waiting: waitingQueue.length, needsRecovery, recovering: Boolean(reason), reason };
  }

  private key(target: SharedVpsTarget): string { return JSON.stringify([target.alias, target.container]); }
  private connection(target: SharedVpsTarget, observing = false, discovery = false): Connection {
    if (this.closed) throw new Error("Shared desktop gateway is stopping");
    const key = this.key(target) + (observing ? ":observe" : discovery ? ":discovery" : ":control");
    const found = this.connections.get(key);
    if (found && !found.backend.isClosed?.()) { this.touch(target, found); return found; }
    if (found) void this.retire(target, found);
    if (this.connections.size >= 32) throw new Error("Too many shared desktop connections");
    const backend = this.connect(target);
    const entry = { ready: false, key, backend, tools: backend.tools(AbortSignal.timeout(30_000)).then(tools =>
      tools.filter((tool): tool is NamedTool => object(tool) && typeof tool.name === "string" && tool.name !== desktopBrowserTool.name && tool.name !== verifyPageTool.name && tool.name !== statusTool.name && listsComputerTool(tool.name, true))) };
    this.connections.set(key, entry);
    this.touch(target, entry);
    void entry.tools.then(() => { entry.ready = true; }, () => this.retire(target, entry));
    return entry;
  }
  private touch(target: SharedVpsTarget, entry: Connection): void {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      if (this.writing.has(target.alias) || this.captures.has(this.key(target))) this.touch(target, entry);
      else void this.retire(target, entry);
    }, 10 * 60_000);
    entry.timer.unref?.();
  }
  private async retire(target: SharedVpsTarget, entry: Connection): Promise<void> {
    const key = entry.key;
    if (this.connections.get(key) !== entry) return;
    clearTimeout(this.connections.get(key)?.timer);
    this.connections.delete(key);
    this.cached.delete(this.key(target));
    await entry.backend.close().catch(() => {});
  }
  private async capture(target: SharedVpsTarget): Promise<Frame> {
    if (this.closed) throw new Error("Shared desktop gateway is stopping");
    const key = this.key(target);
    const cached = this.cached.get(key);
    if (cached && Date.now() - cached.at < 500 && cached.epoch === this.seat.version(target.alias)) return cached;
    const pending = this.captures.get(key);
    if (pending) return pending;
    const epoch = this.seat.version(target.alias), owner = this.seat.currentOwner(target.alias);
    const entry = this.connection(target, true);
    let work!: Promise<Frame>;
    work = (async () => {
      await entry.tools;
      const at = Date.now();
      const result = await entry.backend.call("tools/call", { name: "get_desktop_state", arguments: {} }, AbortSignal.timeout(15_000), 15_000);
      if (!object(result) || result.isError === true || !Array.isArray(result.content) ||
          !result.content.some(part => object(part) && part.type === "image" && typeof part.data === "string" && part.data.length > 0 && /^image\/(png|jpeg)$/.test(String(part.mimeType)))) throw new Error("The shared desktop observation returned no screen image");
      const frame = { result, at, epoch, owner };
      if (this.captures.get(key) === work && this.seat.version(target.alias) === epoch) this.cached.set(key, frame);
      return frame;
    })();
    this.captures.set(key, work);
    try { return await work; }
    catch (error) { if (this.captures.get(key) === work) await this.retire(target, entry); throw error; }
    finally { if (this.captures.get(key) === work) this.captures.delete(key); }
  }
  async observe(target: SharedVpsTarget, caller?: SharedVpsCaller, preparing = false): Promise<Frame> {
    if (caller && !caller.active()) throw new Error("This bot turn ended");
    if (this.readers >= 128) throw new Error("Too many desktop observers; try again shortly");
    this.readers++;
    try {
      const stale = (frame: Frame) => this.cached.get(this.key(target)) !== frame || frame.epoch !== this.seat.version(target.alias);
      const observations = caller && target.browsing?.observations;
      const preview = !caller && target.browsing?.observations.counts.preview;
      const capture = async () => {
        const key = this.key(target);
        const cached = this.cached.get(key);
        const pending = this.captures.has(key);
        if (observations) observations.counts.requested++;
        if (preview) preview.requested++;
        const frame = await this.capture(target);
        const reused = pending || frame === cached;
        observations?.record(frame.result, preparing ? "preparation" : "desktop", reused);
        if (preview) preview[reused ? "reused" : "captured"] += imagesIn(frame.result);
        return frame;
      };
      if (observations) observations.counts.desktopReads++;
      let frame = await capture();
      if (stale(frame)) {
        if (caller && !caller.active()) throw new Error("This bot turn ended");
        frame = await capture();
        if (stale(frame)) throw new Error("Desktop control changed during capture. Observe again.");
      }
      if (caller) {
        if (!caller.active()) throw new Error("This bot turn ended");
        if (frame.owner === caller.owner) {
          const handoff = this.seat.note(target.alias, caller.owner, frame.epoch);
          if (handoff) return { ...frame, result: { ...frame.result, content: [
            { type: "text", text: handoff }, ...frame.result.content as unknown[],
          ] } };
        }
      }
      return frame;
    } finally { this.readers--; }
  }

  async rpc(target: SharedVpsTarget, caller: SharedVpsCaller, raw: unknown): Promise<unknown> {
    const result = await this.dispatch(target, caller, raw);
    if (target.browsing) target.browsing.observations.counts.imagesReturned += imagesIn(result);
    return result;
  }

  private async dispatch(target: SharedVpsTarget, caller: SharedVpsCaller, raw: unknown, verifyEpoch?: number): Promise<unknown> {
    if (!caller.active()) throw new Error("This bot turn ended");
    if (!object(raw) || raw.jsonrpc !== "2.0" || typeof raw.method !== "string" ||
        (raw.id !== undefined && typeof raw.id !== "number" && typeof raw.id !== "string") || (typeof raw.id === "number" && !Number.isFinite(raw.id))) throw new Error("Invalid shared desktop RPC");
    if (raw.method === "initialize") return { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "OpenBot shared desktop", version: "1" } };
    if (raw.method === "notifications/initialized" || raw.method === "notifications/cancelled") return {};
    if (raw.method === "ping") return {};
    if (raw.method === "tools/list") {
      if (this.seat.needsRecovery(target.alias)) return { tools: [statusTool, {
        name: "get_desktop_state", description: "Observe the shared desktop without taking control.", inputSchema: { type: "object", properties: {}, additionalProperties: false },
      }] };
      let tools: NamedTool[];
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        tools = await Promise.race([
          this.connection(target).tools,
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Desktop driver still connecting")), 5_000); }),
        ]);
      } catch {
        if (!caller.active() || this.closed) throw new Error("This desktop session ended");
        return { tools: [statusTool] };
      } finally { clearTimeout(timer); }
      if (!caller.active()) throw new Error("This bot turn ended");
      if (target.openBrowser) {
        const browserTools = [desktopBrowserTool, verifyPageTool].filter(tool => !browserRestriction(target, tool.name));
        tools = [...tools, ...browserTools].sort((a, b) => browserToolRank(a) - browserToolRank(b));
      }
      return { tools: [statusTool, ...(target.browsing ? tools.map(textWindowDefault) : tools)] };
    }
    if (raw.method !== "tools/call" || raw.id === undefined || !object(raw.params) || typeof raw.params.name !== "string" ||
        !object(raw.params.arguments ?? {})) throw new Error("Unsupported shared desktop RPC");
    const name = raw.params.name, args = object(raw.params.arguments) ? raw.params.arguments : {};
    if (name === statusTool.name) {
      if (!cachedToolCheck(statusTool.inputSchema)(args)) return failure("Invalid desktop status arguments.");
      const state = this.inputStatus(target.alias);
      const held = state.controller === "bot" ? this.seat.currentOwner(target.alias) === caller.owner ? "this turn" : "another turn"
        : state.controller ?? (state.recovering ? "paused" : "available");
      const connection = this.connections.get(this.key(target) + ":control");
      const diagnostic = state.recovering ? "" : !connection?.ready || connection.backend.isClosed?.()
        ? " No desktop driver connection is confirmed. Refresh the tool list to check connectivity."
        : ` ${browserDiagnostic(target)}`;
      const input = state.recovering ? "paused" : this.seat.requested(target.alias) ? "handover pending"
        : this.writing.has(target.alias) ? "action in progress" : target.browsing?.unavailable() ? "ask before resuming"
        : held !== "this turn" ? "no control" : this.seat.hasObservation(target.alias, caller.owner) ? "ready" :
          target.browsing?.observations.ready(target.openBrowser, caller.owner, this.seat.version(target.alias)) ? "assigned browser only" : "fresh state required";
      const counters = args.include_diagnostics && target.browsing ? " Shared desktop observations: " + JSON.stringify(target.browsing.observations.counts) : "";
      const research = !target.browsing?.research ? "" : target.browsing.nativeRead
        ? " Obscura selected for background reading. Look for agent_browser_open on the browser server."
        : " " + (target.browsing.readerUnavailable ?? "No OpenBot Obscura reader selected for this turn.");
      return { content: [{ type: "text", text: `Desktop control: ${held}. Controller: ${state.controller ?? "none"}. Input for this turn: ${input}. ${state.reason ?? "No recovery required."} Waiting: ${state.waiting}.${diagnostic}${research}${counters}` }] };
    }
    if (name === "get_desktop_state" && Object.keys(args).length === 0) return (await this.observe(target, caller)).result;
    if (this.recovery.has(target.alias) || this.seat.recovering(target.alias)) return failure(this.inputStatus(target.alias).reason ?? recoveryHelp);
    if (name === desktopBrowserTool.name || name === verifyPageTool.name) {
      const restriction = browserRestriction(target, name);
      if (restriction) return failure(restriction);
    }
    if (this.activeCalls >= 32) return failure("Too many shared desktop requests. Retry after current work settles.");
    const current = () => caller.active() && !this.seat.requested(target.alias) && this.seat.currentOwner(target.alias) === caller.owner && !this.seat.recovering(target.alias);
    const browsing = target.browsing;
    const observations = browsing?.observations;
    if (this.preparing.has(target.alias)) return failure("Desktop preparation is still in progress. Wait for its result.");
    if (browsing?.required && browsing.unavailable()) return failure("The shared desktop is busy. Ask before opening the browser later.");
    if (name === desktopBrowserTool.name && args.prepare_only === true) {
      if (!cachedToolCheck(desktopBrowserTool.inputSchema)(args)) return failure("Invalid shared desktop tool arguments");
      if (!allowsTool(target.toolScope, { kind: "mcp", server: "computer", name: "get_desktop_state" })) return failure("This bot's tool selection excludes get_desktop_state.");
      const owner = this.seat.currentOwner(target.alias);
      if ((owner && owner !== caller.owner) || this.seat.requested(target.alias) || this.writing.has(target.alias)) return failure("The shared desktop is busy. No browser was opened.");
      this.activeCalls++;
      this.preparing.add(target.alias);
      try {
        await caller.claim();
        if (!current()) return failure("Desktop control changed. No browser was opened.");
        const epoch = this.seat.version(target.alias);
        if (observations) observations.counts.preparations++;
        if (observations && target.openBrowser && !this.seat.needsHandoffObservation(target.alias) &&
            allowsTool(target.toolScope, { kind: "mcp", server: "computer", name: "get_window_state" })) {
          const tools = await this.connection(target).tools.catch(() => []);
          if (supportsText(tools.find(t => t.name === "get_window_state")) && current()) {
            const state = await target.openBrowser.inspectDesktop().catch(() => undefined);
            if (!current() || epoch !== this.seat.version(target.alias) || this.writing.has(target.alias)) return failure("Desktop control changed during preparation. No browser was opened.");
            if (state && !this.seat.needsHandoffObservation(target.alias)) {
              observations.prepare(target.openBrowser, caller.owner, epoch);
              return { content: [{ type: "text", text: "Fresh shared desktop check: " + state + " active. Assigned browser only. Call open_bot_browser without arguments, then get_window_state on its window_id. No screenshot taken." }] };
            }
          }
        }
        if (!current() || epoch !== this.seat.version(target.alias)) return failure("Desktop control changed during preparation. No browser was opened.");
        const frame = await this.observe(target, caller, true);
        if (!current() || frame.owner !== caller.owner || frame.epoch !== this.seat.version(target.alias) || this.writing.has(target.alias)) return failure("Desktop control changed during preparation. No browser was opened.");
        return { ...frame.result, content: [
          { type: "text", text: "Fresh desktop state only. Inspect this screen, then call open_bot_browser without arguments to open or locate your browser." },
          ...frame.result.content as unknown[],
        ] };
      } finally { this.preparing.delete(target.alias); this.activeCalls--; }
    }
    if (name === verifyPageTool.name) {
      if (!target.openBrowser || !browsing || typeof args.title !== "string" || !cachedToolCheck(verifyPageTool.inputSchema)(args)) return failure("Supply a short, distinctive part of the requested page title.");
      const epoch = this.seat.version(target.alias);
      const assigned = target.openBrowser.readTarget();
      if (args.window_id !== undefined) {
        if (!assigned || assigned.window_id !== args.window_id || !current() || this.writing.has(target.alias)) {
          return failure("Check desktop control and the assigned browser window_id before verifying.");
        }
        const restriction = browserRestriction(target, "get_window_state");
        if (restriction) return failure(restriction);
        if (!browsing.windowRead(epoch)) {
          const revision = browsing.revision;
          const state = await this.dispatch(target, caller, {
            jsonrpc: "2.0", id: raw.id, method: "tools/call",
            params: { name: "get_window_state", arguments: { ...assigned, include_screenshot: false } },
          }, epoch);
          if (!object(state) || state.isError) return state;
          if (browsing.revision !== revision || this.seat.version(target.alias) !== epoch || !target.openBrowser.targets(assigned)) {
            return failure("The desktop changed during inspection. Read fresh window state.");
          }
        }
      }
      if (!current() || this.writing.has(target.alias) || !browsing.windowRead(epoch)) return failure("Call open_bot_browser and read its returned window_id with get_window_state after the last desktop action.");
      const version = browsing.startVerification();
      browsing.observations.counts.foregroundChecks++;
      this.activeCalls++;
      try {
        let matchedTitle: string | undefined;
        const unchanged = () => current() && this.seat.version(target.alias) === epoch && version === browsing.revision && !this.writing.has(target.alias);
        const check = () => target.openBrowser!.checkForeground(String(args.title), title => { matchedTitle = title; });
        let result = await check();
        if (result === "loading" && unchanged() && !browsing.windowOnly) {
          await new Promise(resolve => setTimeout(resolve, 250));
          if (unchanged()) result = await check();
        }
        if (!unchanged()) return failure("The desktop changed during verification. Read fresh window state.");
        if (result === "inactive") return failure("Could not confirm this bot's browser in front. Bring the returned window to the front and read it again.");
        if (browsing.windowOnly) {
          browsing.observations.counts.foregroundConfirmed++;
          browsing.confirm(epoch, "window");
          return { content: [{ type: "text", text: "Confirmed this bot's browser window is in front. No website was verified." }] };
        }
        if (result === "blank") return failure("This bot's browser is in front on a blank tab. Navigate to the requested site in this window using Cua, then read and verify the page.");
        if (result === "loading") return failure("This page is still loading. Read get_window_state again and verify the displayed title once loading finishes. Do not repeat navigation.");
        if (result !== "page") return failure("This bot's browser is in front but the requested page title could not be confirmed. Check the page with get_window_state.");
        browsing.observations.counts.foregroundConfirmed++;
        browsing.confirm(epoch, "page", matchedTitle);
        const identity = args.window_id === undefined ? "" : " " + JSON.stringify({ ...assigned, title: matchedTitle?.slice(0, 200) });
        return { content: [{ type: "text", text: "Confirmed this page in the foreground of this bot's VPS browser." + identity + browsing.progress() }] };
      } catch { return failure("Could not read the foreground browser window."); }
      finally { this.activeCalls--; }
    }
    this.activeCalls += 1;
    let writing: string | undefined;
    const discovery = DESKTOP_DISCOVERY.has(name);
    try {
      if (verifyEpoch === undefined) await caller.claim();
      if (!caller.active()) throw new Error("This bot turn ended");
      const entry = this.connection(target, false, discovery);
      const tools = await entry.tools;
      if (!caller.active()) throw new Error("This bot turn ended");
      const openBrowser = name === desktopBrowserTool.name && target.openBrowser;
      if (name === "launch_app" && /(?:firefox|qutebrowser|webbrowser|www-browser)/i.test(JSON.stringify(args))) {
        return failure("Use open_bot_browser to select this bot's browser profile.");
      }
      const tool = openBrowser ? desktopBrowserTool : tools.find(tool => object(tool) && tool.name === name);
      if (!object(tool) || !object(tool.inputSchema)) return failure("Unknown shared desktop tool");
      const windowRead = name === "get_window_state";
      if (verifyEpoch !== undefined && (!windowRead || !supportsText(tool) || !current() || this.seat.version(target.alias) !== verifyEpoch)) {
        return failure("Cannot refresh text state for this verification. Check ownership and inspect the window separately.");
      }
      const textDefault = !!observations && windowRead && args.include_screenshot === undefined && supportsText(tool);
      const request = textDefault ? { ...args, include_screenshot: false } : args;
      try { if (!cachedToolCheck(tool.inputSchema)(request)) return failure("Invalid shared desktop tool arguments"); }
      catch { return failure("The shared desktop tool schema could not be validated"); }
      if (!openBrowser && entry.backend.isClosed?.()) return failure("The desktop connection closed before dispatch. Read fresh desktop state to reconnect.");
      if (this.seat.requested(target.alias)) return failure("Desktop handover requested. No action was performed. Wait for the user to return control.");
      if (this.preparing.has(target.alias) || this.writing.has(target.alias)) return failure("Another desktop action is still running. Wait for its result before making a change.");
      const id = randomUUID();
      const epoch = this.seat.version(target.alias);
      if (target.openBrowser?.targets({ window_id: request.window_id })) {
        if (!target.openBrowser.targets(request)) return failure("The PID does not match the assigned browser. Check its window identity before continuing.");
        if (observations && request.element_token != null && !observations.permitsElement(name, request, epoch)) {
          return failure("No action performed. Inspect this window again and use a current, enabled element token without coordinates or an index.");
        }
        if (observations?.needsImage(name, request, epoch)) return failure("No action performed. Read this window with include_screenshot=true before using coordinates.");
      }
      const scoped = target.openBrowser && observations?.ready(target.openBrowser, caller.owner, epoch) && observations.permits(target.openBrowser, name, request);
      const admitted = this.seat.admit(target.alias, caller.owner, id, target.container, discovery ? "discovery" : "mutation", scoped ? epoch : undefined);
      if (admitted !== "ok") return failure(admitted === "stale" ? SHARED_FRESH_OBSERVATION : "The shared desktop is recovering.");
      writing = id;
      this.writing.set(target.alias, id);
      observations?.dispatch(name, request);
      browsing?.beforeAction(name);
      const interrupt = discovery ? this.seat.discoverySignal(target.alias, caller.owner, id) : undefined;
      interrupt?.addEventListener("abort", () => {
        if (this.writing.get(target.alias) === id) this.writing.delete(target.alias);
        void this.retire(target, entry);
      }, { once: true });
      let result: unknown;
      let evidence: ReturnType<typeof windowEvidence> | undefined;
      try {
        const timeout = discovery ? 15_000 : 105_000;
        const deadline = AbortSignal.timeout(timeout);
        const signal = interrupt ? AbortSignal.any([interrupt, deadline]) : deadline;
        const call = async (parameters: Json, fallback = false) => {
          if (observations) {
            if (windowRead) observations.counts.windowReads++;
            if (windowRead ? parameters.include_screenshot !== false : parameters.include_screenshot === true) observations.counts.requested++;
          }
          const output = await entry.backend.call("tools/call", { name, arguments: parameters }, signal, timeout);
          observations?.record(output, fallback ? "fallback" : windowRead ? "window" : "action");
          if (windowRead && observations && object(output) && !output.isError && Array.isArray(output.content)) {
            evidence = windowEvidence(output, request, target.openBrowser);
          }
          return output;
        };
        result = openBrowser ? await openBrowser(() => current() && !deadline.aborted) : await call(request);
        if (textDefault && evidence === "empty" && !signal.aborted && current() && this.seat.version(target.alias) === epoch) {
          result = await call({ ...request, include_screenshot: true }, true);
        }
        if (interrupt?.aborted) return failure("Desktop discovery interrupted by handover. Refresh desktop state before continuing.");
        if (!object(result) || !Array.isArray(result.content)) throw new Error("Invalid desktop action result");
        this.seat.finish(target.alias, caller.owner, id, result.isError ? undefined : name);
        this.cached.delete(this.key(target));
        this.captures.delete(this.key(target));
      } catch (error) {
        if (DESKTOP_DISCOVERY.has(name)) {
          this.seat.finish(target.alias, caller.owner, id);
          await this.retire(target, entry);
          return failure("Desktop discovery failed. Read fresh desktop state to reconnect.");
        }
        this.seat.block(target.alias);
        await this.retire(target, entry);
        throw new Error(`The desktop action outcome may be unknown. It will not be replayed. ${error instanceof Error ? error.message : "Transport failed"}`);
      }
      if (!caller.active()) throw new Error("This bot turn ended after its action completed");
      if (windowRead && result.isError) browsing?.invalidateWindow();
      if (!result.isError && current() && this.seat.version(target.alias) === epoch) {
        if (windowRead && observations) {
          if (evidence === "mismatch" || evidence === "empty") browsing?.invalidateWindow();
          if (evidence === "mismatch") return failure("Window identity changed. Check the assigned browser before continuing.");
          if (evidence === "empty") return failure("No window state returned. Inspect the window with include_screenshot=true.");
          if (target.openBrowser?.targets(request)) observations?.inspect(result, epoch);
        }
        browsing?.observed(name, request, epoch);
      }
      return windowRead && observations && !target.rawBrowserState && target.openBrowser?.targets(request)
        ? compactWindow(result) : result;
    } finally { this.activeCalls -= 1; if (writing && this.writing.get(target.alias) === writing) this.writing.delete(target.alias); }
  }
  async recover(target: SharedVpsTarget, stopAndStart: () => Promise<void>): Promise<void> {
    if (this.recovery.has(target.alias)) throw new Error("Recovery is already running");
    if (this.writing.has(target.alias)) throw new Error("Wait for the current desktop action to finish before recovery");
    const owner = this.seat.currentOwner(target.alias);
    if (owner && !owner.startsWith("shared-vps-recovery:") && !owner.startsWith("shared-vps-person:")) throw new Error("Stop the active bot turn before recovering its desktop");
    this.recovery.add(target.alias);
    try {
      for (const entry of this.connections.values()) if (entry.key.startsWith(this.key(target) + ":")) await this.retire(target, entry);
      this.cached.delete(this.key(target));
      this.captures.delete(this.key(target));
      await this.seat.recover(target.alias, target.container, stopAndStart);
    } finally { this.recovery.delete(target.alias); }
  }
  async close(): Promise<void> {
    this.closed = true;
    for (const entry of this.connections.values()) clearTimeout(entry.timer);
    await Promise.allSettled([...this.connections.values()].map(entry => entry.backend.close()));
    this.connections.clear(); this.cached.clear(); this.captures.clear();
  }
}
