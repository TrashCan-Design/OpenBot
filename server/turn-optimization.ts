import { createHash } from "node:crypto";
import type { BrowserObservations } from "./browser-observations.ts";
import { cleanImageTextBlocks, cleanToolText } from "./image-text.ts";
import type { ToolResults } from "./tool-results.ts";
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
}

export class TurnOptimization {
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
    this.generation = generation;
    this.volatileParts = prompt.sections.filter(part => VOLATILE_SECTIONS.has(part.id));
    this.sectionBytes = Object.fromEntries(prompt.sections.filter(part => /^[a-z0-9-]{1,48}$/.test(part.id)).map(part => [part.id, part.bytes]));
    this.promptBytes = { stable: Buffer.byteLength(prompt.stable), volatile: Buffer.byteLength(prompt.volatile) };
    this.expandable = expandable;
    this.desktop = observations?.counts;
  }

  usage() {
    return { promptBytes: this.promptBytes, optimization: {
      delivery: { ...this.delivery }, results: { ...this.totals },
      ...(this.desktop ? { desktop: { ...this.desktop, preview: { ...this.desktop.preview }, reasons: { ...this.desktop.reasons } } } : {}),
      sectionBytes: this.sectionBytes,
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
    const canPage = canRead && this.expandable && snapshot.test(name) && !result.isError && content.length === 1 &&
      content[0] === parts[0] && object(content[0]) && content[0].type === "text" && typeof content[0].text === "string";
    for (const [index, part] of content.entries()) {
      if (!object(part)) continue;
      if (part.type === "image") this.totals.imageBlocks++;
      if (part.type !== "text" || typeof part.text !== "string") continue;
      const size = Buffer.byteLength(parts[index].text);
      this.totals.textBytes += size;
      this.totals.largestTextBytes = Math.max(size, this.totals.largestTextBytes);
      let text = part.text;
      if (canPage) {
        try {
          const key = createHash("sha256").update(JSON.stringify([namespace, name, args])).digest("hex");
          const saved = results.observation(owner, text, previous?.key === key ? previous : undefined);
          if (saved) {
            this.previous = { key, id: saved.id, digest: saved.digest };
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
