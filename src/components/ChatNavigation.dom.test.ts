// @vitest-environment happy-dom
import { createElement as h, Fragment } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getDraft, setDraft } from "@/lib/drafts";
import { initialState, StoreContext, type AppState, type Bot, type Group, type Task } from "@/state/store";
import { setTeamChats } from "@/state/team-chats";
import { ChatHistoryButtons, ChatNavigation, useChatNavigation } from "./ChatNavigation";
import { ThreadTabs } from "./ThreadTabs";
import { FinishedThreads } from "./inbox/FinishedThreads";

const viewer = vi.hoisted(() => ({ id: "first" }));
vi.mock("@/lib/cloud-guest", async (original) => ({
  ...await original<typeof import("@/lib/cloud-guest")>(),
  useReactor: () => viewer.id,
}));

const task = (threadId: string, extra: Partial<Task> = {}): Task => ({ threadId, title: threadId, createdAt: 1, updatedAt: 3, ...extra });
const tasks = [task("main"), task("pinned", { pinned: true, unread: true }), task("other", { busy: true }),
  task("archived", { archivedAt: 0 }), task("routine", { routineRunId: "run" }), task("private", { private: true })];
const bot: Bot = {
  id: "maple", name: "Maple", threadId: "main", tasks, messages: [], yourAccess: "edit",
  title: "", description: "", notifications: true, color: "green", unread: false, modelSelection: { instanceId: "test", model: "m" },
};
const room: Group = {
  id: "room", name: "Review", threadId: "one", tasks: [task("one"), task("two")], messages: [],
  defaultResponder: { kind: "mentions" }, bulletin: "", unread: false, createdAt: 1, memberIds: [bot.id],
};
const dispatch = vi.fn();
let root: Root;
let host: HTMLDivElement;
const tabs = () => [...host.querySelectorAll<HTMLButtonElement>("[data-thread-tabs] button")];
const back = () => host.querySelector<HTMLButtonElement>('[aria-label="Previous chat"]');
const forward = () => host.querySelector<HTMLButtonElement>('[aria-label="Next chat"]');
const done = () => host.querySelector<HTMLButtonElement>("[data-completed-work] button");

function Controls({ current }: { current: Bot }) {
  const nav = useChatNavigation();
  return h(Fragment, null, h("textarea"), h(ChatHistoryButtons),
    h("button", { id: "toggle", onClick: () => nav?.toggleTabs(current.id) }),
    h(ThreadTabs, { bot: current }), h(FinishedThreads, {}));
}

function render(patch: Partial<AppState> = {}) {
  const state: AppState = { ...initialState, selectedId: bot.id, bots: [bot], groups: [room], connected: true, hydrated: true, ...patch };
  flushSync(() => root.render(h(StoreContext.Provider, {
    value: { state, dispatch, flushBotPatches: vi.fn(), refreshInstances: vi.fn(), refreshModels: vi.fn() },
  }, h(ChatNavigation, { children: h(Controls, { current: state.bots[0] }) }))));
}

beforeEach(() => {
  viewer.id = "first";
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  dispatch.mockClear();
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  setTeamChats(null);
});

it("shows tabs only on request, orders pins first and keeps existing activity, unread and draft state", () => {
  render();
  expect(tabs()).toHaveLength(0);
  expect(back()).toBeNull();
  const before = structuredClone(bot);
  setDraft(undefined, "main", "unsent");
  flushSync(() => host.querySelector<HTMLButtonElement>("#toggle")!.click());
  expect(tabs().map(button => button.title)).toEqual(["pinned", "main", "other"]);
  expect(tabs()[0].textContent).toContain("Unread");
  expect(tabs()[1].getAttribute("aria-current")).toBe("page");
  expect(tabs()[2].querySelector("svg")).not.toBeNull();
  tabs()[1].click();
  expect(dispatch).not.toHaveBeenCalled();
  tabs()[0].click();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: "switchTask", botId: "maple", threadId: "pinned" });
  render({ bots: [{ ...bot, switchingTo: "pinned" }] });
  expect(tabs().every(tab => tab.disabled)).toBe(true);
  expect(back()).toBeNull();
  render({ bots: [{ ...bot, threadId: "pinned" }] });
  expect(tabs()[0].getAttribute("aria-current")).toBe("page");
  expect(getDraft(undefined, "main")).toBe("unsent");
  expect(bot).toEqual(before);
  flushSync(() => host.querySelector<HTMLButtonElement>("#toggle")!.click());
  expect(tabs()).toHaveLength(0);
});

it("blocks IME navigation, preserves composer focus and follows Back and Forward without resending", () => {
  render();
  render({ bots: [{ ...bot, threadId: "other" }] });
  const input = host.querySelector("textarea")!;
  input.value = "draft";
  input.focus();
  input.dispatchEvent(new Event("compositionstart", { bubbles: true }));
  back()!.click();
  expect(dispatch).not.toHaveBeenCalled();
  input.dispatchEvent(new Event("compositionend", { bubbles: true }));
  const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
  back()!.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  back()!.click();
  expect(dispatch).toHaveBeenLastCalledWith({ type: "switchTask", botId: "maple", threadId: "main" });
  render();
  expect(back()?.disabled).toBe(true);
  expect(forward()?.disabled).toBe(false);
  forward()!.click();
  expect(dispatch).toHaveBeenLastCalledWith({ type: "switchTask", botId: "maple", threadId: "other" });
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("draft");
});

it("selects a different room before switching and skips the intermediate room thread", () => {
  render({ selectedId: room.id });
  render({ groups: [{ ...room, threadId: "two" }] });
  back()!.click();
  expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
    { type: "select", id: room.id },
    { type: "switchGroupTask", groupId: room.id, threadId: "one" },
  ]);
  render({ selectedId: room.id, groups: [{ ...room, threadId: "two" }] });
  render({ selectedId: room.id });
  expect(back()?.disabled).toBe(true);
  forward()!.click();
  expect(dispatch).toHaveBeenLastCalledWith({ type: "select", id: bot.id });
});

it("refreshes access on member changes, lost access, account change and disconnect without changing selection", () => {
  setTeamChats({ teamId: "team", member: false, opened: ["private"] });
  render();
  flushSync(() => host.querySelector<HTMLButtonElement>("#toggle")!.click());
  expect(tabs().map(tab => tab.title)).toContain("private");
  setTeamChats({ teamId: "team", member: false, opened: [] });
  render({ bots: [{ ...bot, threadId: "other" }] });
  expect(tabs().map(tab => tab.title)).not.toContain("private");
  expect(back()).toBeTruthy();
  viewer.id = "second";
  render();
  expect(tabs()).toHaveLength(0);
  expect(back()).toBeNull();
  render({ bots: [{ ...bot, threadId: "other" }] });
  expect(back()).toBeTruthy();
  render({ bots: [{ ...bot, yourAccess: "none" }], groups: [] });
  expect(back()).toBeNull();
  expect(done()).toBeNull();
  render({ connected: false });
  expect(done()).toBeNull();
  render();
  expect(back()).toBeNull();
  expect(dispatch).not.toHaveBeenCalled();
});

it("keeps completed work collapsed until requested, then rechecks the selected conversation", () => {
  render({ activeView: "files" });
  expect(done()?.getAttribute("aria-expanded")).toBe("false");
  flushSync(() => done()!.click());
  const rows = () => [...host.querySelectorAll<HTMLButtonElement>("[data-completed-work] button")].slice(1);
  expect(rows().map(row => row.firstElementChild?.nextElementSibling?.firstElementChild?.textContent)).toEqual(["main", "one", "two"]);
  render({ activeView: "files", groups: [] });
  expect(rows()).toHaveLength(1);
  expect(dispatch).not.toHaveBeenCalled();
  rows()[0].click();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: "select", id: "maple" });
});
