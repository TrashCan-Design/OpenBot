import { ContextMonitor } from "./context-monitor.ts";
import { NAVIGATION_OBSERVATION } from "./browser-tool-shape.ts";
import { stableSectionsChanged } from "./stable-prompt-drift.ts";
import { createHash } from "node:crypto";
import type { BrowserObservations } from "./browser-observations.ts";
import { cleanImageTextBlocks, cleanToolText } from "./image-text.ts";
import { actionWarning, type ToolResults } from "./tool-results.ts";
import { VOLATILE_SECTIONS, type PromptSection } from "./system-prompt.ts";

type Owner = { generation: string; botId: string; threadId: string };
type Json = Record<string, unknown>;
const object = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const snapshot = /^(?:get_window_state|agent_browser_(?:snapshot|get_text|read)|browser_snapshot)$/;

export interface Delivery {
  mode?: "new" | "resumed" | "rebuilt" | "warm" | "request";
  stable?: "full" | "unchanged" | "replaced";
  context?: "full" | "delta" | "unchanged" | "cleared";
  changedSections?: number;
  sentContextBytes?: number;
  imagesSubmitted?: number;
  codexBaseline?: "new" | "restored" | "inferred" | "unknown";
  stableSectionsChanged?: string[];
  toolMenu?: { beforeBytes: number; listedBytes: number; searched: number };
}

const toolOrders = new Map<string, Map<string, number>>();

export class TurnOptimization {
  readonly context = new ContextMonitor();
  private readonly saved = new Map<string, string>();

  pinTools(definitions: { function: { name: string } }[]) {
    if (!this.storage || definitions.length < 2 || definitions.length > 512) return;
    const { botId, threadId } = this.storage.owner;
    const key = JSON.stringify([botId, threadId]);
    const order = toolOrders.get(key);
    if (order && order.size === definitions.length && definitions.every(d => order.has(d.function.name))) {
      definitions.sort((a, b) => order.get(a.function.name)! - order.get(b.function.name)!);
    }
    toolOrders.delete(key);
    toolOrders.set(key, new Map(definitions.map((d, i) => [d.function.name, i])));
    if (toolOrders.size > 128) toolOrders.delete(toolOrders.keys().next().value!);
  }

  readonly delivery: Delivery = {};
  readonly promptBytes: { stable: number; volatile: number };
  readonly volatileParts: PromptSection[];
  private sectionBytes: Record<string, number>;
  readonly desktop?: BrowserObservations["counts"];
  readonly generation: string;
  private readonly storage?: { owner: Owner; results: ToolResults };
  toJSON() { return undefined; }
  private readonly expandable: boolean;
  private previous?: { key: string; id: string; digest: string };
  private totals = { textBytes: 0, returnedTextBytes: 0, largestTextBytes: 0, imageTextRemoved: 0, imageBlocks: 0, shortened: 0, unchanged: 0 };

  constructor(generation: string, prompt: { stable: string; volatile: string; sections: PromptSection[] }, expandable: boolean, observations?: BrowserObservations, storage?: { owner: Owner; results: ToolResults }) {
    this.storage = storage;
    if (storage) this.delivery.stableSectionsChanged = stableSectionsChanged(storage.owner.botId, storage.owner.threadId, prompt.sections);
    this.generation = generation;
    this.volatileParts = prompt.sections.filter(part => VOLATILE_SECTIONS.has(part.id));
    this.sectionBytes = Object.fromEntries(prompt.sections.filter(part => /^[a-z0-9-]{1,48}$/.test(part.id)).map(part => [part.id, part.bytes]));
    this.promptBytes = { stable: Buffer.byteLength(prompt.stable), volatile: Buffer.byteLength(prompt.volatile) };
    this.expandable = expandable;
    this.desktop = observations?.counts;
  }

  usage(tokens?: { input: number; cachedInput?: number }) {
    const cache = tokens && Number.isSafeInteger(tokens.input) && tokens.input > 0 &&
      typeof tokens.cachedInput === "number" && Number.isSafeInteger(tokens.cachedInput) &&
      tokens.cachedInput >= 0 && tokens.cachedInput <= tokens.input
      ? { uncachedInput: tokens.input - tokens.cachedInput, hitPercent: Math.round(10_000 * tokens.cachedInput / tokens.input) / 100 }
      : undefined;
    return { promptBytes: this.promptBytes, optimization: {
      ...(cache ? { cache } : {}),
      delivery: { ...this.delivery }, results: { ...this.totals },
      ...(this.desktop ? { desktop: { ...this.desktop, preview: { ...this.desktop.preview }, reasons: { ...this.desktop.reasons } } } : {}),
      sectionBytes: this.sectionBytes, context: this.context.report(),
    } };
  }

  external(server: string, name: string, args: Json, result: Json, canRead: boolean) {
    if (!this.storage || (server !== "playwright" && server !== "obscura")) return result;
    const frame = this.response(this.storage.owner, { method: "tools/call", params: { name, arguments: args } },
      { result }, this.storage.results, server, canRead);
    return object(frame) && object(frame.result) ? frame.result : result;
  }

  response(owner: Owner, request: unknown, body: unknown, results: ToolResults, namespace = "internal", canRead = true) {
    if (owner.generation !== this.generation || !object(request) || request.method !== "tools/call") return body;
    const previous = this.previous;
    this.previous = undefined;
    if (!object(request.params) || !object(body) || !object(body.result) || !Array.isArray(body.result.content)) return body;
    const result = body.result;
    const parts = body.result.content;
    const detected = () => this.totals.imageTextRemoved++;
    const content = cleanImageTextBlocks(parts, detected);
    const name = String(request.params.name);
    const args = object(request.params.arguments) ? request.params.arguments : {};
    const canPage = canRead && this.expandable && !result.isError;
    const single = canPage && snapshot.test(name) && content.length === 1;
    const notice = content.at(-2);
    const navigation = canPage && name === "agent_browser_open" && object(notice) &&
      notice.type === "text" && notice.text === NAVIGATION_OBSERVATION;
    const observation = single || navigation ? content.length - 1 : -1;
    for (const [index, part] of content.entries()) {
      if (!object(part)) continue;
      if (part.type === "image") this.totals.imageBlocks++;
      if (part.type !== "text" || typeof part.text !== "string") continue;
      const size = Buffer.byteLength(parts[index].text);
      this.totals.textBytes += size;
      this.totals.largestTextBytes = Math.max(size, this.totals.largestTextBytes);
      let text = part.text;
      if (index === observation && part === parts[index] && !actionWarning.test(text)) {
        try {
          const key = createHash("sha256").update(JSON.stringify([namespace, name, args])).digest("hex");
          const pressure = this.context.pressure;
          const window = name === "get_window_state";
          const limit = pressure === "high" ? (window ? 1_800 : 1_000) : pressure === "elevated" ? (window ? 2_400 : 1_800) : 3_000;
          const saved = results.observation(owner, text, single && previous?.key === key ? previous : undefined,
            limit, single && pressure === "high" ? digest => this.saved.get(key + digest) : undefined);
          if (saved) {
            if (single) {
              this.previous = { key, id: saved.id, digest: saved.digest };
              this.saved.set(key + saved.digest, saved.id);
              if (this.saved.size > 32) this.saved.delete(this.saved.keys().next().value!);
            }
            if (saved.unchanged) this.totals.unchanged++;
            if (saved.text.length < text.length) {
              this.totals.shortened++;
              text = saved.text;
              content[index] = { ...part, text };
            }
          }
        } catch { this.previous = undefined; }
      }
      this.totals.returnedTextBytes += Buffer.byteLength(text);
    }
    const structured = result.structuredContent;
    return { ...body, result: { ...result, content,
      ...(structured !== undefined ? { structuredContent: cleanToolText(structured, detected) } : {}) } };
  }
}
