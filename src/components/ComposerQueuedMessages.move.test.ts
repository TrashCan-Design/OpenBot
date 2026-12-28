// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueuedComposerMessages } from "./ComposerQueuedMessages";

let root: Root;
let container: HTMLDivElement;
const target = { botId: "bot", threadId: "thread" };
const render = (ids: string[], moveTarget?: typeof target, steering?: true) => flushSync(() => root.render(createElement(QueuedComposerMessages, {
  items: ids.map(queueId => ({ queueId, text: queueId, steering })), moveTarget, onCancel: vi.fn(), onEdit: vi.fn(), onSteer: vi.fn(),
})));
const moves = () => Array.from(container.querySelectorAll<HTMLButtonElement>('button[title^="Move "]'));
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

it("keeps room and single-item queues unchanged and hides moves from an older server", async () => {
  const request = vi.fn(async () => new Response("", { status: 404 }));
  vi.stubGlobal("fetch", request);
  render(["a", "b"]);
  render(["a"], target);
  expect(request).not.toHaveBeenCalled();
  render(["a", "b"], target);
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  expect(moves()).toHaveLength(0);
});

it("checks moves once after delivery unlocks the same pending IDs", async () => {
  const request = vi.fn(async () => new Response(JSON.stringify({ threadId: "thread", pairs: [["a", "b"]] })));
  vi.stubGlobal("fetch", request);
  render(["a", "b"], target, true);
  expect(request).not.toHaveBeenCalled();
  expect(moves()).toHaveLength(0);
  render(["a", "b"], target);
  await vi.waitFor(() => expect(moves()).toHaveLength(2));
  render(["a", "b"], target);
  expect(request).toHaveBeenCalledOnce();
});

it("offers adjacent owner moves only, submits the displayed order, and keeps stale responses from guessing a new one", async () => {
  const bodies: unknown[] = [];
  const request = vi.fn(async (_url: string, init: RequestInit) => {
    if (init.method === "PATCH") {
      bodies.push(JSON.parse(String(init.body)));
      return new Response("{}", { status: 409 });
    }
    return new Response(JSON.stringify({ threadId: "thread", pairs: [["b", "c"]] }));
  });
  vi.stubGlobal("fetch", request);
  render(["a", "b", "c"], target);
  await vi.waitFor(() => expect(moves().map(button => button.title)).toEqual(["Move down", "Move up"]));
  expect(container.querySelectorAll('button[aria-label^="Edit "]')).toHaveLength(3);
  expect(container.querySelectorAll('button[aria-label^="Delete "]')).toHaveLength(3);
  expect(container.querySelector('button[aria-label^="Steer "]')).not.toBeNull();
  moves()[1].click();
  await vi.waitFor(() => expect(container.textContent).toContain("The queue changed"));
  expect(bodies).toEqual([{ threadId: "thread", expected: ["a", "b", "c"], index: 1 }]);
  expect(Array.from(container.querySelectorAll<HTMLSpanElement>("li span")).map(label => label.title)).toEqual(["a", "b", "c"]);
  render(["c", "b", "a"], target);
  expect(moves()).toHaveLength(0);
});
