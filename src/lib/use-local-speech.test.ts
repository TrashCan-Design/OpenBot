// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Message } from "@/state/store";
import { spokenAnswer, speechText, useLocalSpeech } from "./use-local-speech";

const question: Message = { id: "q", sendId: "client", role: "user", kind: "text", text: "Hello", at: 1 };
const reply: Message = { id: "a", requestMessageId: "q", role: "bot", kind: "text", turnTerminal: true, turnSucceeded: true, at: 2, text: "- **Ready**" };

afterEach(() => { delete window.ogb; });

it("ignores a different turn, an interim note or a steer", () => {
  for (const change of [{ turnSucceeded: undefined }, { turnTerminal: false }, { requestMessageId: "old" }, { role: "user" as const }]) {
    expect(spokenAnswer([question, { ...reply, ...change }], "client")).toBeUndefined();
  }
  expect(spokenAnswer([{ ...question, steered: true }, reply], "client")).toBeUndefined();
  expect(spokenAnswer([question, reply], "other")).toBeUndefined();
  expect(spokenAnswer([question, reply], "client")).toBe(reply);
});

it("removes list markers, code and link destinations and bounds output", () => {
  expect(speechText("- **Ready**\n2. See [report](https://example.org)\n```hidden```")).toBe("Ready\nSee report");
  expect(speechText("Hello\n```unclosed")).toBe("Hello");
  expect(speechText("x".repeat(3000))).toHaveLength(1200);
});

it("replaces partials, cancels old capture, and plays a matched reply just once", () => {
  const root = createRoot(document.createElement("div"));
  type Bridge = NonNullable<NonNullable<Window["ogb"]>["localSpeech"]>;
  let update!: Parameters<Bridge["subscribe"]>[0];
  const run = vi.fn<Bridge["run"]>(() => new Promise(() => {}));
  const bridge: Bridge = { run, subscribe: listener => { update = listener; return vi.fn(); } };
  window.ogb = { localSpeech: bridge } as typeof window.ogb;
  let speech!: ReturnType<typeof useLocalSpeech>;
  let draft = "Initial";
  function Hook({ lines, id }: { lines: Message[]; id: string }) {
    speech = useLocalSpeech(id, draft, line => { draft = line; }, lines, false);
    return null;
  }
  const render = (lines: Message[], id = "one") => flushSync(() => root.render(createElement(Hook, { lines, id })));
  render([]);
  flushSync(() => speech.listen(true));
  const id = run.mock.calls[0]![0].id;
  flushSync(() => update({ id, text: "he" }));
  flushSync(() => update({ id, text: "hello" }));
  expect(draft).toBe("Initial hello");
  expect(speech.voice).toBe(true);
  flushSync(() => speech.sent("client", true));
  update({ id, text: "stale" });
  expect(draft).toBe("Initial hello");
  render([question, { ...reply, turnSucceeded: false }]);
  render([]);
  expect(speech.phase).toBe("idle");
  expect(run.mock.calls.some(([r]) => r.mode === "read")).toBe(false);
  flushSync(() => speech.sent("client", true));
  render([question, reply]);
  render([question, reply]);
  expect(run.mock.calls.filter(([r]) => r.mode === "read")).toEqual([[expect.objectContaining({ text: "Ready" })]]);
  render([], "other");
  expect(run.mock.lastCall?.[0].mode).toBe("cancel");
  flushSync(() => speech.listen(false));
  flushSync(() => update({ id: run.mock.lastCall![0].id, text: "dictation" }));
  expect(speech.voice).toBe(false);
  root.unmount();
});

it("keeps a new recording alive after a late finish error and retracts rejected partial words", async () => {
  const root = createRoot(document.createElement("div"));
  type Bridge = NonNullable<NonNullable<Window["ogb"]>["localSpeech"]>;
  let update!: Parameters<Bridge["subscribe"]>[0];
  let rejectFinish!: () => void;
  let complete!: (ok: boolean) => void;
  const run = vi.fn<Bridge["run"]>(request => new Promise((resolve, reject) => {
    if (request.mode === "finish") rejectFinish = reject;
    else if (request.mode === "listen") complete = resolve;
    else resolve(true);
  }));
  const bridge: Bridge = { run, subscribe: listener => { update = listener; return vi.fn(); } };
  window.ogb = { localSpeech: bridge } as typeof window.ogb;
  let speech!: ReturnType<typeof useLocalSpeech>;
  let draft = "Keep this";
  function Hook() {
    speech = useLocalSpeech("one", draft, line => { draft = line; }, [], false);
    return null;
  }
  const render = () => flushSync(() => root.render(createElement(Hook)));
  try {
    render();
    flushSync(() => speech.listen(false));
    speech.finish();
    flushSync(() => speech.listen(true));
    const id = run.mock.lastCall![0].id;
    rejectFinish();
    await Promise.resolve();
    flushSync(() => update({ id, text: "guess", partial: true }));
    expect(draft).toBe("Keep this guess");
    flushSync(() => update({ id, text: "", partial: false, paused: true }));
    complete(true);
    await vi.waitFor(() => { render(); expect(speech.phase).toBe("idle"); });
    expect(draft).toBe("Keep this");
    expect(speech.error).toBeTruthy();
    expect(speech.voice).toBe(false);
    expect(speech.completed).toBeUndefined();
  } finally { root.unmount(); }
});
