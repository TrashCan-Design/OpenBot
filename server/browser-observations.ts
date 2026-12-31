import { windowTree } from "./browser-compact.ts";
import type { createSharedBrowser } from "./shared-vps-browser.ts";

type Browser = ReturnType<typeof createSharedBrowser>;
type Args = Record<string, unknown>;
type Reason = "preparation" | "desktop" | "window" | "fallback" | "action";
const pointer = new Set(["click", "double_click", "right_click", "drag", "move_cursor"]);
const pixelAction = (name: string, args: Args) =>
  name === "drag" || ((pointer.has(name) || name === "scroll") && (args.x != null || args.y != null));

export function imagesIn(result: unknown) {
  if (!result || typeof result !== "object" || !("content" in result) || !Array.isArray(result.content)) return 0;
  return result.content.filter(part => part?.type === "image" && typeof part.data === "string" && part.data.length).length;
}

export function windowEvidence(result: Args, args: Args, browser?: Browser) {
  const assigned = browser?.targets({ window_id: args.window_id }) ? browser : undefined;
  if (assigned && !assigned.targets(args)) return "mismatch";
  const states: Args[] = [];
  if (result.structuredContent && typeof result.structuredContent === "object") states.push(result.structuredContent as Args);
  let hasText = false;
  for (const part of Array.isArray(result.content) ? result.content : []) {
    if (part?.type !== "text" || typeof part.text !== "string") continue;
    const text = part.text.trim();
    if (!text || text === "[]") continue;
    if (text.startsWith("{") && text.endsWith("}")) {
      try { states.push(JSON.parse(text)); }
      catch { hasText = true; }
      continue;
    }
    hasText = true;
  }
  for (const state of states) {
    if (state.window_id != null && String(state.window_id) !== String(args.window_id)) return "mismatch";
    if (state.pid != null && ((args.pid != null && String(state.pid) !== String(args.pid)) ||
        (assigned && !assigned.targets({ window_id: args.window_id, pid: state.pid })))) return "mismatch";
    if ([state.window_title, state.title, state.tree, state.tree_markdown, state.text].some(value => typeof value === "string" && value.trim()) ||
        (Array.isArray(state.elements) && state.elements.length)) hasText = true;
  }
  if (imagesIn(result)) return "visual";
  return hasText ? "text" : "empty";
}

export class BrowserObservations {
  readonly counts = {
    preparations: 0, desktopReads: 0, windowReads: 0, textOnly: 0, requested: 0, captured: 0, reused: 0,
    imagesReturned: 0, pixelActions: 0, foregroundChecks: 0, foregroundConfirmed: 0,
    preview: { requested: 0, captured: 0, reused: 0 },
    reasons: { preparation: 0, desktop: 0, window: 0, fallback: 0, action: 0 },
  };
  private grant?: { browser: Browser; owner: string; epoch: number };
  private inspected = false;
  private tokens = new Set<string>();
  private tokenEpoch?: number;
  private visualEpoch?: number;

  prepare(browser: Browser, owner: string, epoch: number) {
    this.grant = { browser, owner, epoch };
    this.inspected = false;
    this.tokens.clear();
    this.visualEpoch = undefined;
    this.counts.textOnly++;
  }

  ready(browser: Browser | undefined, owner: string, epoch: number) {
    return !!browser && this.grant?.browser === browser && this.grant.owner === owner && this.grant.epoch === epoch;
  }

  needsImage(name: string, args: Args, epoch: number) {
    return pixelAction(name, args) && this.visualEpoch !== epoch;
  }

  // A metadata-only desktop check must never authorize arbitrary input or another profile.
  permits(browser: Browser, name: string, args: Args) {
    if (name === "open_bot_browser") return true;
    if (!browser.targets(args)) return false;
    if (name === "get_window_state") return true;
    if (!this.inspected) return false;
    if (name === "bring_to_front") return true;
    if (args.delivery_mode !== "foreground") return false;
    if (args.element_token != null) return this.permitsElement(name, args, this.grant?.epoch);
    if (pixelAction(name, args)) return this.visualEpoch === this.grant?.epoch && this.visualEpoch != null;
    if (pointer.has(name) || args.x != null || args.y != null) return false;
    return ["type_text", "hotkey", "press_key", "scroll"].includes(name);
  }

  permitsElement(name: string, args: Args, epoch: number | undefined) {
    return epoch !== undefined && epoch === this.tokenEpoch && args.delivery_mode === "foreground" &&
      (name === "click" || name === "type_text" || name === "set_value") &&
      typeof args.element_token === "string" && this.tokens.has(args.element_token) &&
      args.x == null && args.y == null && args.element_index == null;
  }

  dispatch(name: string, args: Args) {
    if (name === "open_bot_browser" || name === "get_window_state") this.inspected = false;
    this.tokens.clear();
    this.visualEpoch = undefined;
    if (pixelAction(name, args)) this.counts.pixelActions++;
  }

  record(result: unknown, reason: Reason, reused = false) {
    const count = imagesIn(result);
    if (reused) this.counts.reused += count;
    else {
      this.counts.captured += count;
      this.counts.reasons[reason] += count;
    }
  }

  inspect(result: Args, epoch: number) {
    this.inspected = true;
    this.tokenEpoch = epoch;
    this.tokens.clear();
    const tree = windowTree(result);
    const elements = tree?.elements;
    if (!Array.isArray(elements) && typeof tree?.snapshot_id === "string" && /^s[0-9a-f]{8}$/.test(tree.snapshot_id) && typeof tree.tree_markdown === "string") {
      for (const row of tree.tree_markdown.matchAll(/^[\s-]*\[(\d+)\]/gm)) this.tokens.add(tree.snapshot_id + ":" + row[1]);
    }
    if (Array.isArray(elements)) for (const e of elements) {
      if (e?.enabled !== false && e?.visible !== false && typeof e?.element_token === "string" && e.element_token) this.tokens.add(e.element_token);
    }
    this.visualEpoch = imagesIn(result) ? epoch : undefined;
    if (this.visualEpoch == null) this.counts.textOnly++;
  }
}
