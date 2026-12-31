import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { allowsTool } from "../../shared/tool-scope.ts";
import { holdsCredential } from "../../shared/redact.ts";
import { secureUrl } from "../fixed-request.ts";
import type { BrowserEvidence } from "../execution/browser-evidence.ts";
import { check } from "./wire.ts";
import type { BrowserConnection } from "./action-browser.ts";

const hex = z.string().regex(/^[0-9a-f]{64}$/);
const label = z.string().trim().min(1).max(160).regex(/^[^\p{C}]+$/u);
const names = z.array(label).min(1).max(12);
const normalized = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const key = (text: string) => normalized(text).replace(/\s*(?:[:*]|\(required\))\s*$/i, "").trim();
const blocked = /captcha|verify (?:your|you are)|one.time (?:code|password)|security code|authentication code|two.factor|sign in to continue|log in to continue|verify you.re human|access denied|checking your browser/i;
const sensitive = /password|passcode|secret|captcha|verification code|security code|credit card|card number|\bcvv\b|\botp\b|private key|recovery phrase/i;
const purposes = {
  name: ["Full name", "Name", "Your name"], email: ["Email", "Email address", "E-mail"],
  firstName: ["First name", "Given name"], lastName: ["Last name", "Surname", "Family name"],
  city: ["City", "Town"], phone: ["Phone", "Phone number", "Telephone", "Mobile number"],
  recipient: ["To", "Recipient", "Recipients"], subject: ["Subject", "Subject line"],
  message: ["Message", "Message body", "Type a message", "Write a message", "Enter a message"],
  coverLetter: ["Cover letter", "Covering letter"], website: ["Website", "Personal website", "Portfolio URL"],
};
const answer = z.string().min(1).max(8000).refine(s => !holdsCredential(s) && !/[\p{Cc}\p{Cf}]/u.test(s.replace(/\n/g, "")));
const field = z.union([
  z.object({ labels: names, value: answer }).strict(),
  z.object({ purpose: z.enum(Object.keys(purposes) as [keyof typeof purposes, ...(keyof typeof purposes)[]]), value: answer }).strict()
    .transform(({ purpose, value }) => ({ labels: purposes[purpose], value })),
]);
const upload = z.object({ labels: names, name: z.string().regex(/^[\w -]{1,100}\.(?:pdf|docx|txt|png|jpe?g)$/i), sha256: hex }).strict();
const address = secureUrl.refine(s => !/[\s\\{}|<>\p{C}]/u.test(s) && !s.includes(";;") && !URL.parse(s)?.port && !holdsCredential(s));
export const liveBrowser = z.object({
  type: z.literal("live-browser"), service: z.enum(["job", "email", "linkedin", "whatsapp", "web"]),
  alias: label, profile: label, container: hex, url: address,
  pages: z.array(address).max(16).default([]), fields: z.array(field).max(32).default([]),
  uploads: z.array(upload).max(4).default([]), advance: z.array(label).max(16).default([]),
  submit: names, confirmation: names, maxActions: z.number().int().min(1).max(48).default(24),
}).strict().refine(plan => {
  const start = URL.parse(plan.url);
  if (!start || plan.profile === "guest" || plan.pages.some(s => URL.parse(s)?.origin !== start.origin)) return false;
  const host = start.hostname;
  if (plan.service === "linkedin" && !["www.linkedin.com", "linkedin.com"].includes(host)) return false;
  if (plan.service === "whatsapp" && host !== "web.whatsapp.com") return false;
  const controls = [...plan.fields, ...plan.uploads, { labels: plan.advance }, { labels: plan.submit }].flatMap(f => f.labels.map(key));
  return new Set(controls).size === controls.length && controls.every(s => s && !sensitive.test(s)) &&
    !plan.advance.some(s => /send|submit|pay|publish|purchase|place order|confirm|delete|agree|accept|authorize|sign in|log in/i.test(s)) &&
    plan.confirmation.every(s => s.length >= 6);
});
type Live = z.infer<typeof liveBrowser>;
const element = z.object({
  role: z.string(), label: z.string().nullish(), value: z.union([z.string(), z.number(), z.boolean()]).nullish(),
  element_token: z.string().max(512).nullish(), enabled: z.boolean().nullish(), in_web_content: z.boolean().nullish(),
  depth: z.number().int().nullish(), visible: z.boolean().optional(),
});
const state = z.object({
  window_title: z.string().optional(), title: z.string().optional(), pid: z.number().optional(), window_id: z.number().optional(),
  elements: z.array(element).max(8000), truncated: z.boolean().optional(), degraded: z.boolean().optional(),
});
const response = z.object({ isError: z.boolean().optional(), structuredContent: z.unknown().optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })) });
type Result = z.infer<typeof response>;
type Window = { window_id: number; pid: number };
type Call = (name: string, args: Record<string, unknown>) => Promise<Result>;
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const roleOf = (value: string) => value.toLowerCase().replace(/^ax/, "").replace(/[ _-]/g, "");
const fieldRole = /^(?:textbox|text|entry|textfield|textarea|edit|editabletext|combobox|searchbox|searchfield|spinbutton)$/;
const button = /^(?:button|pushbutton|link|menuitem|option|tab|radiobutton|listitem)$/;
const doc = /^(?:documentweb|webarea|webdocument|rootwebarea)$/;

function snapshot(result: Result, window: Window, extra?: BrowserEvidence) {
  const raw = result.structuredContent ?? result.content.find(c => c.text?.trim().startsWith("{"))?.text;
  const page = state.parse(typeof raw === "string" ? JSON.parse(raw) : raw);
  check(!page.truncated && !page.degraded);
  check((page.pid === undefined || page.pid === window.pid) && (page.window_id === undefined || page.window_id === window.window_id));
  let webDepth: number | undefined;
  const nodes = page.elements.map(e => {
    const role = roleOf(e.role);
    if (webDepth != null && e.depth != null && e.depth <= webDepth) webDepth = undefined;
    const web = e.in_web_content === true || webDepth != null;
    const root = webDepth == null && doc.test(role);
    if (root) webDepth = e.depth ?? undefined;
    const matches = web && fieldRole.test(role) && extra ? extra.fields.filter(f => key(f.label) === key(e.label ?? "")) : [];
    check(matches.length <= 1);
    return { role, root, web, focused: matches[0]?.focused, label: e.label?.trim() ?? "", value: matches[0]?.value ?? String(e.value ?? ""),
      token: e.enabled === false ? undefined : e.element_token, visible: e.visible !== false };
  }).filter(e => e.visible);
  const urls = new Set<string>();
  if (extra?.url) urls.add(new URL(extra.url).href);
  for (const e of nodes) {
    if (!e.root && (e.web || !/^(?:address(?: and search)?(?: bar)?|location|url|status bar)$/i.test(e.label))) continue;
    const url = URL.parse(e.value || e.label);
    if (url?.protocol === "https:" && !url.username && !url.password) urls.add(url.href);
  }
  const content = nodes.filter(e => e.web && !e.root);
  const words = content.flatMap(e => [e.label, e.value]).filter(Boolean).map(normalized);
  check(!nodes.some(e => /password|securetext/.test(e.role) || blocked.test(e.label)) && !blocked.test(page.window_title ?? ""));
  const evidence = new Set(content.filter(e => !fieldRole.test(e.role) && !button.test(e.role))
    .flatMap(e => [e.label, e.value]).filter(Boolean).map(normalized));
  for (const text of extra?.texts ?? []) evidence.add(normalized(text));
  const has = (text: string) => evidence.has(normalized(text));
  const find = (labels: string[], role: RegExp) => {
    const matches = content.filter(e => role.test(e.role) && labels.some(name => key(e.label) === key(name)));
    check(matches.length <= 1);
    return matches[0];
  };
  return { title: page.window_title ?? page.title ?? "", url: urls.size === 1 ? [...urls][0] : undefined,
    nodes, has, find, signature: digest(JSON.stringify([page.window_title, [...urls], words])) };
}
type Page = ReturnType<typeof snapshot>;

async function read(call: Call, window: Window, enrich?: (title: string) => Promise<BrowserEvidence>) {
  const response = await call("get_window_state", { ...window, include_screenshot: false, tree_format: "elements", max_elements: 3000, timeout_ms: 4000 });
  const page = snapshot(response, window);
  if (!enrich || !page.title.startsWith("[https://")) return page;
  return snapshot(response, window, await enrich(page.title));
}

async function navigate(call: Call, window: Window, plan: Live, active: () => Promise<boolean>) {
  const input = { ...window, delivery_mode: "foreground" };
  check(await active());
  await call("press_key", { ...input, key: "Escape" });
  await read(call, window);
  check(await active());
  await call("press_key", { ...input, key: "colon" });
  const command = (page: Page) => page.nodes.filter(e => !e.web && fieldRole.test(e.role) && e.value.startsWith(":"));
  const line = command(await read(call, window));
  check(line.length === 1 && line[0]!.value === ":" && await active());
  const text = "open -t " + new URL(plan.url).href;
  await call("type_text", { ...input, text });
  const filled = command(await read(call, window));
  check(filled.length === 1 && filled[0]!.value === ":" + text && await active());
  await call("press_key", { ...input, key: "Return" });
}

export async function liveAction(connect: BrowserConnection, plan: Live, botId: string, account: string, target: string,
  run: boolean, current: () => boolean, signal: AbortSignal, prepare: () => void) {
  const desktop = await connect(botId, plan.alias, plan.profile, plan.container, current, signal);
  const allowed = () => !signal.aborted && current() && !desktop.uncertain();
  let calls = 0;
  const call: Call = async (name, args) => {
    check(++calls <= 6 * plan.maxActions + 36 && allowed() && allowsTool(desktop.scope, { kind: "mcp", server: "computer", name }, args));
    const result = response.parse(await desktop.rpc({ jsonrpc: "2.0", id: randomUUID(), method: "tools/call", params: { name, arguments: args } }));
    const details = result.structuredContent;
    check(allowed() && !result.isError && !(details && typeof details === "object" && "refusal" in details));
    return result;
  };
  try {
    check(desktop.container === plan.container);
    await call("open_bot_browser", { prepare_only: true });
    const opened = await call("open_bot_browser", {});
    const match = /qutebrowser window_id (\d+) \(PID (\d+)\)/i.exec(opened.content.map(c => c.text).join(" "));
    check(match);
    const window = { window_id: Number(match[1]), pid: Number(match[2]) };
    const authorized = new Set([plan.url, ...plan.pages].map(url => new URL(url).href));
    const seen = new Set<string>(), completed = new Set<number>();
    const input = { ...window, delivery_mode: "foreground" };
    const inspect = () => read(call, window, desktop.evidence ? title => desktop.evidence!(window.pid, title,
      plan.fields.flatMap(f => f.labels), [account, target, ...plan.confirmation, ...plan.uploads.map(u => u.name)]) : undefined);
    const confirm = async (page: Page) => {
      const title = page.title.replace(/\s*[-–—|]\s*qutebrowser.*$/i, "").trim().slice(0, 150);
      check(title.length >= 2 && page.url && authorized.has(page.url));
      await call("verify_visible_page", { title, window_id: window.window_id });
    };
    if (run && desktop.foreground && !await desktop.foreground()) {
      await read(call, window);
      await call("bring_to_front", window);
      check(await desktop.foreground());
    }
    let next = await inspect();
    if (run && (!next.url || !authorized.has(next.url))) {
      check(!plan.confirmation.some(next.has));
      check(desktop.foreground);
      await navigate(call, window, plan, desktop.foreground);
      next = await inspect();
    }
    let pending: number | undefined, attempts = 0, waits = 0;
    for (;;) {
      const page = next;
      const targeted = page.url && authorized.has(page.url) && page.has(account) && page.has(target);
      const proof = plan.confirmation.find(page.has);
      if (targeted && !run && proof) {
        await confirm(page);
        return digest(JSON.stringify([account, target, page.url, proof, page.signature]));
      }
      if (run && proof) throw new Error("A matching receipt already exists");
      if (run && targeted) {
        const work = [...plan.fields, ...plan.uploads];
        let selected: { index: number; token: string } | undefined;
        for (const [index, item] of work.entries()) {
          const control = page.find(item.labels, "value" in item ? fieldRole : button);
          if ("name" in item && page.has(item.name)) {
            check(completed.has(index) || pending === index);
            completed.add(index);
          } else if (control && "value" in item && control.value === item.value) {
            completed.add(index);
          } else if (control && !completed.has(index) && pending !== index) {
            check(!control.value && control.token && !sensitive.test(control.label));
            selected ??= { index, token: control.token };
          } else if (control && completed.has(index) && "value" in item) {
            throw new Error("Reviewed value changed");
          }
        }
        if (pending !== undefined && completed.has(pending)) pending = undefined;
        if (pending === undefined) {
          const done = completed.size === work.length;
          const final = done ? page.find(plan.submit, button) : undefined;
          const forward = final || selected ? undefined : page.find(plan.advance, button);
          const token = selected?.token ?? final?.token ?? forward?.token;
          if (token) {
            check(++attempts <= plan.maxActions);
            const identity = JSON.stringify([page.url, selected?.index ?? key((final ?? forward)!.label), completed.size]);
            if (seen.has(identity)) {
              check(++waits <= 5);
              await delay(300 * waits, undefined, { signal });
              next = await inspect();
              continue;
            }
            seen.add(identity);
            await confirm(page);
            const args = { ...input, element_token: token };
            if (selected) {
              const item = work[selected.index]!;
              pending = selected.index;
              if ("value" in item) {
                if (desktop.evidence) {
                  await call("click", args);
                  const focused = await inspect();
                  const field = focused.find(item.labels, fieldRole);
                  check(focused.url === page.url && focused.has(account) && focused.has(target) && field?.focused && !field.value && field.token);
                  await confirm(focused);
                  args.element_token = field.token;
                }
                await call("type_text", { ...args, text: item.value });
              }
              else {
                check(desktop.uploadPath && desktop.fileDialog);
                const path = await desktop.uploadPath(item.name, item.sha256);
                await call("click", args);
                await delay(350, undefined, { signal });
                const dialog = await desktop.fileDialog();
                check(dialog && dialog.pid === window.pid && dialog.window_id !== window.window_id);
                const chooser = async () => {
                  await call("get_desktop_state", {});
                  const view = await read(call, dialog);
                  const entries = view.nodes.filter(e => !e.web && fieldRole.test(e.role) && /^(?:file ?name|location):?$/i.test(e.label));
                  check(entries.length === 1 && entries[0]!.token && (await desktop.fileDialog?.())?.window_id === dialog.window_id);
                  return entries[0]!;
                };
                const entry = await chooser();
                check(!entry.value);
                await call("click", { ...dialog, element_token: entry.token, delivery_mode: "foreground" });
                const focused = await chooser();
                check(!focused.value);
                await call("type_text", { ...dialog, element_token: focused.token, text: path, delivery_mode: "foreground" });
                check(await desktop.uploadPath(item.name, item.sha256) === path && (await chooser()).value === path);
                await call("press_key", { ...dialog, key: "Return", delivery_mode: "foreground" });
              }
            } else if (final) {
              prepare();
              await call("click", args);
              return;
            } else await call("click", args);
            waits = 0;
          } else check(++waits <= 5);
        } else check(++waits <= 5);
      } else check(++waits <= 5);
      await delay(Math.min(1200, 160 * (1 + waits)), undefined, { signal });
      next = await inspect();
    }
  } finally { desktop.close(); }
}
