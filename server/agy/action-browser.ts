import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { allowsTool } from "../../shared/tool-scope.ts";
import { secureUrl } from "../fixed-request.ts";
import type { WorkerVps } from "../execution/worker-vps.ts";
import { check } from "./wire.ts";

const hex = z.string().regex(/^[a-f0-9]{64}$/);
const title = z.string().trim().min(3).max(150);
const coordinate = z.number().int().nonnegative().max(16384);
export const browser = z.object({
  type: z.literal("browser"), service: z.enum(["job", "email", "linkedin", "whatsapp"]),
  url: secureUrl, alias: z.string().min(1), container: hex, profile: z.string().min(1),
  steps: z.array(z.object({
    title, image: hex, input: z.union([
      z.object({ x: coordinate, y: coordinate }).strict(),
      z.object({ text: z.string().min(1).max(8000) }).strict(),
    ]),
  }).strict()).min(1).max(24),
  confirmationTitle: title, confirmation: z.union([hex, z.object({ line: z.string().trim().min(8).max(512) }).strict()]),
}).strict().refine(plan => {
  const host = new URL(plan.url).hostname;
  if (plan.service === "linkedin" && host !== "www.linkedin.com" && host !== "linkedin.com") return false;
  if (plan.service === "whatsapp" && host !== "web.whatsapp.com") return false;
  return "x" in plan.steps.at(-1)!.input && !plan.steps.some(s => s.image === plan.confirmation);
});
type Plan = z.infer<typeof browser>;
export type BrowserConnection = (botId: string, alias: string, profile: string, container: string,
  current: () => boolean, signal: AbortSignal) => Promise<WorkerVps>;
const hash = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");

export async function browserAction(connect: BrowserConnection, plan: Plan, botId: string, run: boolean,
  current: () => boolean, signal: AbortSignal, prepare: () => void) {
  const desktop = await connect(botId, plan.alias, plan.profile, plan.container, current, signal);
  async function call(name: string, args: Record<string, unknown>) {
    signal.throwIfAborted();
    check(current() && !desktop.uncertain() && allowsTool(desktop.scope, { kind: "mcp", server: "computer", name }, args));
    const result = await desktop.rpc({ jsonrpc: "2.0", id: randomUUID(), method: "tools/call", params: { name, arguments: args } });
    const response = z.object({ isError: z.boolean().optional(), content: z.array(z.object({
      type: z.string(), text: z.string().optional(), data: z.string().optional(),
    })) }).parse(result);
    check(current() && !desktop.uncertain() && !response.isError);
    return { text: response.content.map(c => c.text ?? "").join("\n"), image: response.content.find(c => c.type === "image")?.data };
  }
  try {
    check(desktop.container === plan.container);
    await call("open_bot_browser", { prepare_only: true });
    const opened = await call("open_bot_browser", {});
    const match = /window_id (\d+) \(PID (\d+)\)/.exec(opened.text);
    check(match);
    const window = { window_id: Number(match[1]), pid: Number(match[2]) };
    async function observe(title: string) {
      const state = await call("get_window_state", { ...window, include_screenshot: true });
      check(state.image && state.image.length < 24_000_000);
      const image = hash(Buffer.from(state.image, "base64"));
      const lines = state.text.split(/\r?\n/).map(line => line.trim());
      const confirmed = typeof plan.confirmation === "string" ? image === plan.confirmation : lines.includes(plan.confirmation.line);
      await call("verify_visible_page", { window_id: window.window_id, title });
      return { image, confirmed };
    }
    if (!run) {
      const state = await observe(plan.confirmationTitle);
      check(state.confirmed && !plan.steps.some(step => step.image === state.image));
      return state.image;
    }
    for (const [index, step] of plan.steps.entries()) {
      if (index) await delay(400, undefined, { signal });
      const state = await observe(step.title);
      check(state.image === step.image && !state.confirmed);
      if (index === plan.steps.length - 1) prepare();
      await call("text" in step.input ? "type_text" : "click", { ...window, ...step.input, delivery_mode: "foreground" });
    }
    await delay(800, undefined, { signal });
  } finally { desktop.close(); }
}
