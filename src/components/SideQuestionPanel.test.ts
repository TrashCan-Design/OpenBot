// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SideQuestionPanel } from "./SideQuestionPanel";

let root: Root;
let container: HTMLDivElement;
const bot = { id: "a", threadId: "thread", modelSelection: { instanceId: "one", model: "chosen" } };
const model = { ...bot.modelSelection, engine: "engine" };
const ok = () => Response.json({ ...model, threadId: "thread" });
const render = (props: Partial<Parameters<typeof SideQuestionPanel>[0]> = {}) =>
  flushSync(() => root.render(createElement(SideQuestionPanel, { bot, ...props })));
const button = (text: string) => Array.from(container.querySelectorAll("button")).find(
  element => element.textContent === text || element.getAttribute("aria-label") === text,
);
const type = (text: string) => {
  const input = container.querySelector("textarea")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, text);
  flushSync(() => input.dispatchEvent(new Event("input", { bubbles: true })));
  return input;
};
const begin = async () => {
  await vi.waitFor(() => expect(button("Ask a side question")).toBeDefined());
  flushSync(() => button("Ask a side question")!.click());
};
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("hides unsupported engines and older servers", async () => {
  const request = vi.fn(async () => Response.json({}, { status: 404 }));
  vi.stubGlobal("fetch", request);
  render();
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  expect(container.childElementCount).toBe(0);
});

it("inserts only into the draft on request, saves server-held messages only and never steals main focus", async () => {
  const bodies: unknown[] = [];
  const insert = vi.fn();
  const quote = { id: "selected", kind: "text" as const, text: "quote" };
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (!init.body) return ok();
    const body = JSON.parse(String(init.body));
    bodies.push(body);
    return Response.json(body.action === "save" ? { threadId: "saved" } : { sideId: "s", text: "answer" });
  });
  render({ onInsert: insert, quote });
  await begin();
  const input = type("question");
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }));
  expect(bodies).toEqual([]);
  const main = document.createElement("textarea");
  document.body.appendChild(main);
  main.focus();
  render({ onInsert: insert, quote });
  expect(document.activeElement).toBe(main);
  main.remove();
  flushSync(() => container.querySelector<HTMLInputElement>("input")!.click());
  button("Send")!.click();
  await vi.waitFor(() => expect(button("Insert into draft")).toBeDefined());
  expect(bodies).toEqual([{ ...model, action: "ask", pairs: 0, text: "question", quoteId: "selected" }]);
  expect(insert).not.toHaveBeenCalled();
  button("Insert into draft")!.click();
  expect(insert).toHaveBeenCalledWith("answer");
  expect(bodies).toHaveLength(1);
  button("Save as new chat")!.click();
  await vi.waitFor(() => expect(container.textContent).toContain("Saved"));
  expect(bodies.at(-1)).toEqual({ ...model, action: "save", pairs: 1, sideId: "s" });
});

it("cancels only the side request and discards it when switching threads", async () => {
  let signal: AbortSignal | null | undefined;
  const request = vi.fn(async (_url: string, init: RequestInit) => {
    if (!init.body) return ok();
    signal = init.signal;
    return new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
  });
  vi.stubGlobal("fetch", request);
  render();
  await begin();
  type("draft");
  flushSync(() => button("Send")!.click());
  flushSync(() => button("Stop")!.click());
  expect(signal?.aborted).toBe(true);
  expect(container.querySelector("textarea")?.value).toBe("draft");
  flushSync(() => button("Send")!.click());
  expect(signal?.aborted).toBe(false);
  render({ bot: { ...bot, threadId: "different" } });
  expect(signal?.aborted).toBe(true);
  expect(container.childElementCount).toBe(0);
  expect(request.mock.calls.every(([path]) => path.endsWith("/side-question"))).toBe(true);
});

it("requires a deliberate question for the private note and offers no follow-up, save or insert", async () => {
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (!init.body) return ok();
    sent.push(JSON.parse(String(init.body)));
    return Response.json({ text: "One-time answer" });
  });
  const onDismiss = vi.fn();
  render({ privateNote: "private", onDismiss });
  await vi.waitFor(() => expect(container.querySelector("textarea")).toBeTruthy());
  expect(sent).toEqual([]);
  type("summarize");
  button("Send")!.click();
  await vi.waitFor(() => expect(container.textContent).toContain("One-time answer"));
  expect(sent).toEqual([{ ...model, action: "note", text: "summarize", note: "private" }]);
  expect(container.querySelector("textarea")).toBeNull();
  expect(button("Save as new chat")).toBeUndefined();
  expect(button("Insert into draft")).toBeUndefined();
  button("Close")!.click();
  expect(onDismiss).toHaveBeenCalledOnce();
});
