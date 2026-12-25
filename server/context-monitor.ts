import type { OpenAIChatMessage } from "./drivers/openai-chat.ts";

function chatComposition(messages: readonly OpenAIChatMessage[], request: OpenAIChatMessage) {
  const bytes = { system: 0, history: 0, user: 0, tool: 0, assistant: 0, calls: 0 };
  let images = 0;
  let history = true;
  for (const message of messages) {
    if (message === request) history = false;
    const group = history && message.role !== "system" ? "history" : message.role;
    if (typeof message.content === "string") bytes[group] += Buffer.byteLength(message.content);
    else for (const part of message.content ?? []) {
      if (part.type === "text") bytes[group] += Buffer.byteLength(part.text);
      else if (part.type === "image_url") images++;
    }
    if (message.tool_calls) bytes.calls += Buffer.byteLength(JSON.stringify(message.tool_calls));
  }
  return { bytes, images };
}

export class ContextMonitor {
  private lastChat?: ReturnType<typeof chatComposition>;
  private passes = 0;
  private supplied?: { textBytes: number; transcriptBytes?: number; images: number };
  private samples = 0;
  private previous?: number;
  private window?: number;
  private peak = 0;
  private largestIncrease = 0;
  private high = false;
  private jump = false;

  source(text: string, transcript: readonly { text: string }[] | undefined, images = 0) {
    this.supplied = { textBytes: Buffer.byteLength(text), images,
      transcriptBytes: transcript?.reduce((sum, message) => sum + Buffer.byteLength(message.text), 0) };
  }

  chat(messages: readonly OpenAIChatMessage[], request: OpenAIChatMessage) {
    this.passes++;
    this.lastChat = chatComposition(messages, request);
  }

  sample(tokens?: number, window?: number) {
    if (window && Number.isSafeInteger(window) && window > 0) this.window = window;
    if (tokens == null || !Number.isSafeInteger(tokens) || tokens < 0) return;
    const increase = tokens - (this.previous ?? tokens);
    this.previous = tokens;
    this.samples++;
    this.peak = Math.max(this.peak, tokens);
    this.largestIncrease = Math.max(this.largestIncrease, increase);
    if (this.window) {
      this.high ||= tokens >= this.window * 0.85;
      this.jump ||= increase >= Math.max(4096, this.window * 0.1);
    }
  }

  get pressure() {
    const ratio = this.window && this.previous ? this.previous / this.window : 0;
    return ratio >= 0.85 ? "high" : ratio >= 0.7 ? "elevated" : "normal";
  }

  report() {
    return {
      ...(this.supplied ? { supplied: this.supplied } : {}),
      ...(this.lastChat ? { chatPasses: this.passes, lastChat: this.lastChat } : {}),
      ...(this.samples ? { samples: this.samples, peakTokens: this.peak, lastTokens: this.previous,
        ...(this.samples > 1 ? { largestIncrease: this.largestIncrease } : {}),
        ...(this.window ? { contextWindow: this.window } : {}) } : {}),
      warnings: [...(this.high ? ["high_occupancy"] : []), ...(this.jump ? ["rapid_growth"] : [])],
    };
  }
}
