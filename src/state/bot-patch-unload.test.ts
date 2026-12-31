// @vitest-environment happy-dom
import { act, createElement, type Dispatch } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { initialState, StoreProvider, useStore, type Action, type BotAnnouncement } from "./store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const bot: BotAnnouncement = {
  id: "bot", threadId: "thread", name: "Chaos", title: "", description: "", notifications: true, unread: false, color: "green",
  modelSelection: { instanceId: "fake", model: "m" }, tasks: [],
};
afterEach(() => { initialState.bots = []; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("saves an Instructions edit at once when the page is left before the save's pause ends", async () => {
  vi.useFakeTimers();
  initialState.bots = [{ ...bot, messages: [] }];
  const patches: string[] = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (path, init) => {
    if (path === "/api/bots/bot" && init?.method === "PATCH") patches.push(String(init.body));
    return new Response(JSON.stringify(path === "/api/bots/bot" ? { bot } : {}));
  }));
  let dispatch!: Dispatch<Action>;
  function Capture() { dispatch = useStore().dispatch; return null; }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(StoreProvider, null, createElement(Capture))));
  act(() => dispatch({ type: "updateBot", botId: "bot", patch: { soul: "chaos instructions v3." } }));
  window.dispatchEvent(new Event("pagehide"));
  await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
  expect(patches.map((body) => JSON.parse(body).soul)).toEqual(["chaos instructions v3."]);
  act(() => root.unmount());
});

it("sends only the leaving page's save as keepalive, so ordinary saves never use up the browser's keepalive budget", async () => {
  vi.useFakeTimers();
  initialState.bots = [{ ...bot, messages: [] }];
  const keepalive: Array<boolean | undefined> = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (path, init) => {
    if (path === "/api/bots/bot" && init?.method === "PATCH") keepalive.push(init.keepalive);
    return new Response(JSON.stringify(path === "/api/bots/bot" ? { bot } : {}));
  }));
  let dispatch!: Dispatch<Action>;
  function Capture() { dispatch = useStore().dispatch; return null; }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(StoreProvider, null, createElement(Capture))));
  act(() => dispatch({ type: "updateBot", botId: "bot", patch: { soul: "v1" } }));
  await act(async () => { await vi.advanceTimersByTimeAsync(450); });
  act(() => dispatch({ type: "updateBot", botId: "bot", patch: { soul: "v2" } }));
  window.dispatchEvent(new Event("pagehide"));
  await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
  expect(keepalive.map(Boolean)).toEqual([false, true]);
  act(() => root.unmount());
});

it.each(["debounced", "immediate"])("protects a %s edit queued behind an unfinished save", async (kind) => {
  vi.useFakeTimers();
  initialState.bots = [{ ...bot, messages: [] }];
  const saves: Array<{ body: unknown; keepalive?: boolean }> = [];
  let finish!: () => void;
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (path, init) => {
    if (path === "/api/bots/bot" && init?.method === "PATCH") {
      saves.push({ body: JSON.parse(String(init.body)), keepalive: init.keepalive });
      if (saves.length === 1) await new Promise<void>(resolve => { finish = resolve; });
    }
    return new Response(JSON.stringify(path === "/api/bots/bot" ? { bot } : {}));
  }));
  let dispatch!: Dispatch<Action>;
  function Capture() { dispatch = useStore().dispatch; return null; }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(StoreProvider, null, createElement(Capture))));
  act(() => dispatch({ type: "updateBot", botId: "bot", patch: { soul: "v1" } }));
  await act(async () => { await vi.advanceTimersByTimeAsync(450); });
  const patch = kind === "immediate" ? { connectorTools: null } : { soul: "v2" };
  act(() => dispatch({ type: "updateBot", botId: "bot", patch }));
  const unload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);
  window.dispatchEvent(new Event("pagehide"));
  expect(saves).toHaveLength(1);
  await act(async () => { finish(); await vi.advanceTimersByTimeAsync(1); });
  expect(saves).toEqual([{ body: { soul: "v1" }, keepalive: false }, { body: patch, keepalive: true }]);
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
  act(() => root.unmount());
});

it("acknowledges desktop shutdown only after the last queued edit finishes", async () => {
  const { createBotPatchQueue, flushWhenLeaving } = await import("./bot-patch-queue");
  const first = Promise.withResolvers<BotAnnouncement>();
  const last = Promise.withResolvers<BotAnnouncement>();
  const send = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise);
  const queue = createBotPatchQueue({ send, reconcile: vi.fn(), onAuthoritative: vi.fn(), onError: vi.fn() });
  const stop = flushWhenLeaving(queue, window);
  try {
    queue.enqueue(bot.id, { modelSelection: bot.modelSelection }, bot);
    queue.enqueue(bot.id, { soul: "last" }, bot);
    const saves: Promise<void>[] = [];
    window.dispatchEvent(new CustomEvent("openbot:flush-bot-edits", { detail: saves }));
    expect(saves).toHaveLength(1);
    let done = false;
    const finished = Promise.all(saves).then(() => { done = true; });
    expect(send).toHaveBeenCalledTimes(1);
    first.resolve(bot);
    await first.promise;
    expect(send).toHaveBeenCalledTimes(2);
    expect(done).toBe(false);
    last.resolve(bot);
    await finished;
    expect(done).toBe(true);
  } finally { stop(); queue.dispose(); }
});
