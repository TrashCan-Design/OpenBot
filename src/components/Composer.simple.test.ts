// @vitest-environment happy-dom
// Simple mode's composer: one pill with a round + (attach, Work until done or Finish together, Teach a task), a chip for a
// mode only while this conversation turns it on, and one round button in the bot's tone that calls, sends or stops.
// Advanced keeps its row of buttons.
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot, Group } from "@/state/store";
import { appendComposerDraft, markDraftEdited, restoreComposerDraft } from "@/lib/drafts";
import { addPointedChip, forgetPointedChips } from "@/lib/pointed-chips";
import type { DataViewContext } from "@/lib/composer-attachments";
import { setCallMode } from "@/lib/call-mode";
import { t } from "@/lib/i18n";
import { userBubbleTone } from "@/lib/user-bubble-tone";
import { BOT_BUTTON, botButtonTone } from "@/lib/bot-button";

const fixture = vi.hoisted(() => ({
  advanced: false,
  dispatch: vi.fn(),
  call: null as Record<string, unknown> | null,
  groupCall: null as Record<string, unknown> | null,
  liveCall: null as unknown,
  config: undefined as unknown,
  dataView: null as DataViewContext | null,
}));
const ENGINE = "claude-3f0c2b1e-9d1a-4c55-8a51-0a3a6f1e2b7c";
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({
    state: { ...original.initialState, computerOpen: Boolean(fixture.dataView), dataView: fixture.dataView,
      config: fixture.config ?? original.initialState.config, bots: [bot, peer], liveCall: fixture.liveCall, instances: [{
      instanceId: ENGINE, driverKind: "claudeAgent", displayName: "Claude", capabilities: { agentsMcp: true },
    }] },
    dispatch: fixture.dispatch,
  }) };
});
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/cloud-guest", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/cloud-guest")>(), useReactor: () => "user" }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => true }));
vi.mock("@/lib/interface-mode", () => ({ useAdvancedMode: () => fixture.advanced, setAdvancedMode: vi.fn() }));
vi.mock("./CallView", () => ({ CallButton: (props: Record<string, unknown>) => {
  fixture.call = props;
  return null;
} }));
vi.mock("./GroupCallView", () => ({ GroupCallButton: (props: Record<string, unknown>) => {
  fixture.groupCall = props;
  return null;
} }));

import { Composer } from "./Composer";

const bot: Bot = {
  id: "atlas", threadId: "atlas-thread", name: "Atlas", title: "", description: "",
  color: "purple", notifications: false, unread: false, busy: false, messages: [], approvalMode: "ask",
  modelSelection: { instanceId: ENGINE, model: "fake" },
};
const peer: Bot = { ...bot, id: "juniper", threadId: "juniper-thread", name: "Juniper", color: "teal" };
const room: Group = {
  id: "room", threadId: "room-thread", name: "Launch planning", memberIds: [bot.id, peer.id],
  defaultResponder: { kind: "member", botId: bot.id }, bulletin: "", unread: false,
  createdAt: 1, setupCompletedAt: 1, messages: [],
};

let root: Root;
let container: HTMLDivElement;
const render = (props: Parameters<typeof Composer>[0]) => flushSync(() => root.render(createElement(Composer, props)));
const plus = () => container.querySelector<HTMLElement>("[data-composer-plus]")?.closest("button") ?? null;
const menu = () => document.body.querySelector<HTMLElement>("[data-composer-menu]");
const popover = () => document.body.querySelector<HTMLElement>('[data-sidebar-popover-menu="anchored"]');
const item = (key: string) => document.body.querySelector<HTMLButtonElement>(`[data-menu-key="${key}"]`);
const click = (element: Element | null) => {
  if (!element) throw new Error("nothing to click");
  flushSync(() => (element as HTMLElement).click());
};
/** The bot's own button: its bubble's fill and ink, with the darker hover and press steps. */
function expectBotButton(button: HTMLElement | null, color: Bot["color"]) {
  const tone = botButtonTone(color);
  expect(button?.className.split(" ")).toContain(BOT_BUTTON);
  expect(button?.style.getPropertyValue("--bot-button")).toBe(tone.fill);
  expect(button?.style.getPropertyValue("--bot-button-ink")).toBe(tone.ink);
  expect(button?.style.getPropertyValue("--bot-button-hover")).toBe(tone.hover);
  expect(button?.style.getPropertyValue("--bot-button-pressed")).toBe(tone.pressed);
}
const sendButton = () => container.querySelector<HTMLButtonElement>('button[aria-label="Send message"]');

function openPlus() {
  click(plus());
  expect(menu()).not.toBeNull();
}

beforeEach(() => {
  fixture.advanced = false;
  fixture.liveCall = null;
  fixture.config = undefined;
  setCallMode("turns");
  fixture.call = null;
  fixture.groupCall = null;
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({})));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  for (const id of [`bot:${bot.id}:${bot.threadId}`, `group:${room.id}:${room.threadId}`]) restoreComposerDraft(id, { text: "", attachments: [] });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("retrying messages with page selections and Data context", () => {
  const draftId = `bot:${bot.id}:${bot.threadId}`;
  const context = { cardId: "orders", draftSql: "SELECT 1" };
  const target = { botId: bot.id, threadId: bot.threadId };
  const pick = (selector: string) => flushSync(() => addPointedChip(bot.threadId, {
    appId: "report", rev: 7, title: "Report", selector, tag: "div", role: "", text: "Total", html: "<div>Total</div>",
  }));
  const selections = () => Array.from(container.querySelectorAll("[data-pointed-chip]"), chip => chip.getAttribute("data-pointed-chip"));
  const retry = () => click(Array.from(container.querySelectorAll("button")).find(button => button.textContent === "Retry") ?? null);
  const sent = () => fixture.dispatch.mock.calls.filter(([action]) => action.type === "send").at(-1)![0];

  beforeEach(() => {
    fixture.dataView = { ...target, ...context };
    render({ bot });
    flushSync(() => appendComposerDraft(draftId, "Fix the total"));
    pick("#first");
    click(sendButton());
    expect(sent()).toMatchObject({ ...target, text: "Fix the total", dataContext: context, pointed: [{ selector: "#first" }] });
    expect(selections()).toEqual([]);
    fixture.dataView = { ...target, cardId: "people" };
    render({ bot });
  });
  afterEach(() => {
    fixture.dataView = null;
    markDraftEdited(draftId);
    flushSync(() => forgetPointedChips());
  });

  it.each([true, false])("keeps an older request intact through outbox failures with newer text = %s", (withText) => {
    const first = sent();
    if (withText) flushSync(() => appendComposerDraft(draftId, "Another question"));
    pick("#second");
    flushSync(first.onError);
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(selections()).toEqual(["#second"]);
      expect(container.querySelector("textarea")!.value).toBe(withText ? "Another question" : "");
      const previous = sent();
      retry();
      expect(sent()).not.toBe(previous);
      expect(sent()).toMatchObject({ ...first, onError: expect.any(Function) });
      if (!attempt) flushSync(sent().onError);
    }
    if (!withText) flushSync(() => appendComposerDraft(draftId, "Another question"));
    click(sendButton());
    expect(sent()).toMatchObject({ text: "Another question", dataContext: { cardId: "people" }, pointed: [{ selector: "#second" }] });
    expect(sent().sendId).not.toBe(first.sendId);
  });

  it("restores the original selections and Data context together until the selection changes", () => {
    const first = sent();
    flushSync(first.onError);
    expect(selections()).toEqual(["#first"]);
    click(sendButton());
    expect(sent()).not.toBe(first);
    expect(sent()).toMatchObject({ ...first, onError: expect.any(Function) });
    flushSync(sent().onError);
    click(container.querySelector("[data-pointed-chip] button"));
    click(sendButton());
    expect(sent().sendId).not.toBe(first.sendId);
    expect(sent().pointed).toBeUndefined();
    expect(sent().dataContext).toEqual({ cardId: "people" });
  });
});

describe("the Simple composer in a bot chat", () => {
  it("keeps a separate text field between the add and call controls", () => {
    render({ bot });
    expect(plus()?.getAttribute("aria-label")).toBe("Add");
    const pill = container.querySelector('.mention-editor')!.className.split(" ");
    expect(pill).toEqual(expect.arrayContaining(["rounded-[22px]", "bg-composer", "ring-[0.5px]", "hover:ring-ink/[0.22]", "focus-within:ring-ink/[0.22]",
      "[transition:border-radius_300ms,box-shadow_150ms]"]));
    expect(pill.filter((name) => name.startsWith("shadow"))).toEqual(["shadow-[0_2px_8px_-1px_rgb(0_0_0/0.05),0_1px_2px_rgb(0_0_0/0.03),0_0_0_1px_rgb(228_228_228/0.04)]"]);
    expect(container.querySelector("[data-composer-row]")!.className).not.toContain("flex-wrap");
    expect(container.querySelector("[data-composer-actions]")!.className.split(" ")).toContain("gap-2");
    expect(container.querySelector("[data-composer-plus]")!.className.split(" ")).toEqual(expect.arrayContaining(["size-7", "bg-ink/[0.05]", "ring-inset", "text-ink-tertiary"]));
    expect(container.querySelector('button[aria-label="Attach a file"]')).toBeNull();
    expect(container.querySelector("[data-goal-chip]")).toBeNull();
    expect(container.querySelector("[data-approval-chip]")).toBeNull();
    const tone = userBubbleTone("purple");
    expect(fixture.call).toMatchObject({ bot: { id: "atlas" }, placement: "composer", fill: tone.background, ink: tone.ink });
    openPlus();
    expect([...menu()!.querySelectorAll("[data-menu-key]")].map((row) => row.getAttribute("data-menu-key"))).toEqual(["attach", "goal", "teach"]);
    expect([...menu()!.querySelectorAll("[data-menu-key]")].map((row) => row.textContent)).toEqual(["Attach files", "Work until done", "Teach a task"]);
    const row = menu()!.querySelector("[data-menu-key='attach']")!.className.split(" ");
    expect(row).toEqual(expect.arrayContaining(["h-[34px]", "gap-2", "px-3", "text-[15px]"]));
    expect(menu()!.className.split(" ")).toEqual(expect.arrayContaining(["popover-surface", "rounded-[14px]", "w-max", "min-w-[200px]", "max-w-[280px]"]));
  });

  it("starts a /learn draft from Teach a task, ahead of anything already typed", () => {
    restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "how I file expenses", attachments: [] });
    render({ bot });
    openPlus();
    click(item("teach"));
    expect(container.querySelector("textarea")!.value).toBe("/learn how I file expenses");
  });

  it("opens the file picker straight from the + when attaching is its only row", () => {
    fixture.config = { features: { skillAuthoring: false } };
    const picker = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    render({ group: { ...room, dm: true }, members: [bot, peer] });
    const attach = container.querySelector<HTMLButtonElement>('button[aria-label="Attach files"]')!;
    expect(attach.getAttribute("aria-haspopup")).toBeNull();
    click(attach);
    expect(picker).toHaveBeenCalledOnce();
    expect(menu()).toBeNull();
  });

  it("keeps the plain placeholder while the bot works and says what Send does in the bot's terms", () => {
    restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "and this", attachments: [] });
    render({ bot: { ...bot, busy: true } });
    expect(container.querySelector("textarea")!.getAttribute("placeholder")).toBe("Message Atlas");
    const send = container.querySelector<HTMLButtonElement>('button[aria-label="Sends when Atlas is done"]')!;
    expect(send.getAttribute("title")).toBe("Sends when Atlas is done");
  });

  it("keeps both button groups bottom-aligned at the same height as a desktop draft grows", () => {
    fixture.advanced = true;
    render({ bot });
    const groups = () => ["tools", "actions"].map(name => container.querySelector<HTMLElement>(`[data-composer-${name}]`)!);
    const classes = groups().map(group => group.className);
    for (const group of groups()) {
      expect(group.classList.contains("flex-wrap")).toBe(false);
      expect(group.className.split(" ")).toEqual(expect.arrayContaining(["shrink-0", "self-end", "h-11", "bg-composer"]));
    }
    expect(container.querySelector('[data-tour="composer"]')!.classList.contains("bg-composer")).toBe(false);
    expect(container.querySelector(".mention-editor")!.classList.contains("bg-composer")).toBe(true);
    const send = sendButton()!;
    expect(send.disabled).toBe(true);
    expect(send.classList.contains("text-ink-tertiary")).toBe(true);
    expect(send.querySelector("svg")).not.toBeNull();
    flushSync(() => restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "line 1\nline 2\nline 3", attachments: [] }));
    expect(sendButton()).toBe(send);
    expect(send.disabled).toBe(false);
    expect(groups().map(group => group.className)).toEqual(classes);
  });

  it("rounds its corners in from 22 to 18 once the message takes a second line", () => {
    restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "one\ntwo", attachments: [] });
    render({ bot });
    const pill = container.querySelector('[data-tour="composer"]')!;
    expect(pill.hasAttribute("data-multiline")).toBe(true);
    expect(pill.querySelector(".mention-editor")!.className.split(" ")).toContain("rounded-[18px]");
  });

  it("sets the composer on plain canvas from its top edge down, with no fade above it", () => {
    render({ bot });
    const backdrop = container.querySelector("[data-composer-backdrop]")!.className.split(" ");
    expect(backdrop).toEqual(expect.arrayContaining(["bg-app", "top-0", "-bottom-4", "-left-5", "-right-5"]));
    expect(backdrop.some((name) => /gradient|blur|^from-|^to-|^opacity/.test(name))).toBe(false);
  });

  it("attaches through the same file picker as the paperclip", () => {
    const picker = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    render({ bot });
    openPlus();
    click(item("attach"));
    expect(picker).toHaveBeenCalledOnce();
    expect(plus()?.getAttribute("aria-expanded")).toBe("false");
  });

  it("turns its round button into Send while there is text, in the bot's colour", () => {
    restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "hello", attachments: [] });
    render({ bot });
    const send = sendButton()!;
    expect(send.className.split(" ")).toContain("size-7");
    expectBotButton(send, "purple");
    expect(send.className).not.toMatch(/\bbg-accent\b|brightness/);
    expect(fixture.call).toBeNull();
    render({ bot: { ...bot, color: "yellow" } });
    expectBotButton(sendButton(), "yellow");
  });

  it("turns its round button into Stop while the bot works, and keeps a quiet Stop beside Send while you type", () => {
    const busy = { ...bot, busy: true };
    render({ bot: busy });
    const slot = container.querySelector<HTMLButtonElement>('[data-composer-stop="slot"]')!;
    expect(slot.getAttribute("aria-label")).toBe("Stop this turn");
    expectBotButton(slot, "purple");
    expect(fixture.call).toBeNull();
    click(slot);
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "interrupt", botId: "atlas", threadId: "atlas-thread" });

    restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "and also this", attachments: [] });
    render({ bot: busy });
    expect(container.querySelector('[data-composer-stop="beside"]')).not.toBeNull();
    expect(container.querySelector('[data-composer-stop="slot"]')).toBeNull();
  });

  it("shows the approval level as a chip only while this conversation overrides the bot, in the panel's words", () => {
    render({ bot: { ...bot, approvalMode: "full" } });
    expect(container.querySelector("[data-approval-chip]")).toBeNull();
    const task = { threadId: bot.threadId, title: "New thread", createdAt: 1 };
    render({ bot: { ...bot, tasks: [{ ...task, approvalMode: "full" }] } });
    const chip = container.querySelector("[data-approval-chip]")!;
    expect(chip.getAttribute("data-approval-chip")).toBe("full");
    expect(chip.textContent).toBe("Just do it");
    click(chip.closest("button"));
    const level = popover()!;
    expect(level.textContent).toContain("Ask me first");
    expect(level.textContent).toContain("Command allowlist");
    expect(level.querySelector('[data-menu-key="approval:full"] .lucide-check')).not.toBeNull();
    click(level.querySelector('[data-menu-key="approval:ask"]'));
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "updateTask", botId: "atlas", threadId: "atlas-thread", patch: { approvalMode: "ask" } });
  });

  it("shows Work until done as a chip with a × only while it is on, and turns it off from there", () => {
    restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "", attachments: [], channelMode: "goal" });
    render({ bot });
    const chip = container.querySelector<HTMLButtonElement>("[data-goal-chip]")!;
    expect(chip.textContent).toBe("Work until done");
    expect(chip.querySelector(".lucide-x")).not.toBeNull();
    expect(chip.getAttribute("aria-label")).toBe("Turn off Work until done");
    expect(chip.hasAttribute("aria-pressed")).toBe(false);
    expect(chip.className.split(" ")).toEqual(expect.arrayContaining(["h-7", "gap-1", "px-2.5", "text-[13px]"]));
    click(chip);
    expect(container.querySelector("[data-goal-chip]")).toBeNull();
  });
});

describe("the composer after Set me up", () => {
  it("asks for the job and shows a chip to stop it while the conversation waits, and neither once it does not", () => {
    render({ bot: { ...bot, tasks: [{ threadId: bot.threadId, title: "New thread", createdAt: 1, setupRequest: { at: 2 } }] } });
    expect(container.querySelector("textarea")!.getAttribute("placeholder")).toBe("Tell Atlas what you'd like help with");
    expect(container.querySelector("[data-setup-request]")?.textContent).toContain("Atlas is ready to be set up");
    expect(container.querySelector(`[aria-label="Stop setting up Atlas"]`)).not.toBeNull();
    render({ bot: { ...bot, tasks: [{ threadId: bot.threadId, title: "New thread", createdAt: 1 }] } });
    expect(container.querySelector("textarea")!.getAttribute("placeholder")).toBe("Message Atlas");
    expect(container.querySelector("[data-setup-request]")).toBeNull();
  });
});

describe("the Simple composer in a group chat", () => {
  it("offers Finish together in the + menu and keeps its chip in view while it is on", () => {
    render({ group: room, members: [bot, peer] });
    expect(container.querySelector("[data-goal-chip]")).toBeNull();
    expect(container.querySelector("textarea")!.getAttribute("placeholder")).toBe("Message Launch planning");
    expect(fixture.groupCall).toMatchObject({ group: { id: "room" }, placement: "composer", fill: "var(--color-accent)", ink: "var(--color-accent-ink)" });
    restoreComposerDraft(`group:${room.id}:${room.threadId}`, { text: "hello room", attachments: [] });
    render({ group: room, members: [bot, peer] });
    const send = sendButton()!;
    expect(send.className.split(" ")).not.toContain(BOT_BUTTON);
    expect(send.style.backgroundColor).toBe("var(--color-accent)");
    expect(send.style.color).toBe("var(--color-accent-ink)");
    restoreComposerDraft(`group:${room.id}:${room.threadId}`, { text: "", attachments: [] });
    render({ group: room, members: [bot, peer] });
    openPlus();
    expect([...menu()!.querySelectorAll("[data-menu-key]")].map((row) => row.getAttribute("data-menu-key"))).toEqual(["attach", "goal", "teach"]);
    click(item("goal"));
    const chip = container.querySelector("[data-goal-chip]");
    expect(chip?.getAttribute("aria-label")).toBe("Turn off Finish together");
    expect(container.querySelector("textarea")!.getAttribute("placeholder")).toContain("finish together");
    openPlus();
    expect(item("goal")!.querySelector(".lucide-check")).not.toBeNull();
    click(chip);
    expect(container.querySelector("[data-goal-chip]")).toBeNull();
  });

  it("keeps the room's @ hint only when the room answers to mentions", () => {
    render({ group: { ...room, defaultResponder: { kind: "mentions" } }, members: [bot, peer] });
    expect(container.querySelector("textarea")!.getAttribute("placeholder")).toBe("Message Launch planning (@ to bring a bot in)");
  });
});

describe("the Advanced composer", () => {
  it("keeps the paperclip, the approval shield and the split call button, with no +, on Simple's floating surface", () => {
    fixture.advanced = true;
    render({ bot });
    expect(plus()).toBeNull();
    expect(container.querySelector('.mention-editor')!.className.split(" ")).toEqual(expect.arrayContaining(["rounded-2xl", "bg-composer", "ring-[0.5px]", "shadow-(--shadow-float)"]));
    expect(container.querySelector('button[aria-label="Attach a file"]')).not.toBeNull();
    expect(container.querySelector('[aria-haspopup="menu"][aria-label$="for Claude"]')).not.toBeNull();
    expect(fixture.call).toMatchObject({ placement: "composer" });
    expect(fixture.call?.fill).toBeUndefined();
    expect(container.querySelector("[data-composer-backdrop]")!.className.split(" ")).toContain("top-1/2");
  });

  it("sends with the bot's own button too, and keeps the accent in a room", () => {
    fixture.advanced = true;
    restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "hello", attachments: [] });
    render({ bot: { ...bot, color: "teal" } });
    const send = sendButton()!;
    expect(send.className.split(" ")).toContain("size-8");
    expectBotButton(send, "teal");
    expect(send.className).not.toMatch(/\bbg-accent\b|text-white/);
    restoreComposerDraft(`group:${room.id}:${room.threadId}`, { text: "hello room", attachments: [] });
    render({ group: room, members: [bot, peer] });
    expect(sendButton()!.className.split(" ")).not.toContain(BOT_BUTTON);
    expect(sendButton()!.style.backgroundColor).toBe("var(--color-accent)");
  });

  it("keeps the room's Goal chip and its header call button", () => {
    fixture.advanced = true;
    render({ group: room, members: [bot, peer] });
    expect(container.querySelector('[aria-label="Finish together"]')?.getAttribute("aria-pressed")).toBe("false");
    expect(fixture.groupCall).toBeNull();
  });
});

const openSpeech = () => click(container.querySelector(`button[aria-label="${t("composer.speech.choose")}"]`));

it.each([false, true])("replaces the call controls with one local speech menu (advanced %s)", advanced => {
  fixture.advanced = advanced;
  const run = vi.fn(() => new Promise<boolean>(() => {}));
  window.ogb = { localSpeech: { run, subscribe: () => () => {} } } as unknown as typeof window.ogb;
  try {
    render({ bot });
    expect(fixture.call).toBeNull();
    expect(container.querySelector(".lucide-mic")).toBeNull();
    openSpeech();
    expect([...document.querySelectorAll('[role="menuitem"]')].map(b => b.getAttribute("data-menu-key"))).toEqual(["dictate", "voice"]);
    expect(popover()?.textContent).not.toMatch(/OpenAI|Take turns|Live/);
    expect(popover()?.querySelectorAll(".lucide-audio-lines")).toHaveLength(2);
    expect(container.querySelectorAll("[data-composer-actions] .lucide-audio-lines")).toHaveLength(1);
    expect(run).not.toHaveBeenCalled();
    click(item("dictate"));
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ mode: "listen", voiceId: undefined }));
    click(container.querySelector('button[aria-label="Stop dictation"]'));
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "finish" }));
  } finally { delete window.ogb; }
});

it("dictates directly in rooms without offering voice replies or a second call button", () => {
  const run = vi.fn(() => new Promise<boolean>(() => {}));
  window.ogb = { localSpeech: { run, subscribe: () => () => {} } } as unknown as typeof window.ogb;
  try {
    render({ group: room, members: [bot, peer] });
    expect(fixture.groupCall).toBeNull();
    expect(container.querySelector(`button[aria-label="${t("composer.speech.choose")}"]`)).toBeNull();
    click(container.querySelector('button[aria-label="Start dictation"]'));
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ mode: "listen", voiceId: undefined }));
  } finally { delete window.ogb; }
});

it.each([false, true])("asks for a spoken reply only after Voice mode is chosen (%s)", (read) => {
  type Bridge = NonNullable<NonNullable<Window["ogb"]>["localSpeech"]>;
  let notify!: Parameters<Bridge["subscribe"]>[0];
  const run = vi.fn<Bridge["run"]>(() => new Promise(() => {}));
  const localSpeech: Bridge = { run, subscribe: listener => { notify = listener; return vi.fn(); } };
  window.ogb = { localSpeech } as typeof window.ogb;
  try {
    render({ bot });
    openSpeech();
    expect(run).not.toHaveBeenCalled();
    click(item(read ? "voice" : "dictate"));
    flushSync(() => notify({ id: run.mock.calls[0]![0].id, text: "Train time", partial: false }));
    expect(container.querySelector("textarea")!.value).toBe("Train time");
    expect(fixture.dispatch.mock.calls.some(([a]) => a.type === "send")).toBe(false);
    click(sendButton());
    const action = fixture.dispatch.mock.calls.find(([a]) => a.type === "send")![0];
    expect(action.text).toBe("Train time");
    expect(action.voiceReply).toBe(read || undefined);
  } finally {
    delete window.ogb;
  }
});

it("sends a finalized pause exactly once, reads only its reply, then listens for the next turn", async () => {
  type Bridge = NonNullable<NonNullable<Window["ogb"]>["localSpeech"]>;
  let notify!: Parameters<Bridge["subscribe"]>[0];
  const settle: Array<(ok: boolean) => void> = [];
  const run = vi.fn<Bridge["run"]>(() => new Promise(resolve => settle.push(resolve)));
  const localSpeech: Bridge = { run, subscribe: listener => { notify = listener; return vi.fn(); } };
  window.ogb = { localSpeech } as typeof window.ogb;
  const sends = () => fixture.dispatch.mock.calls.filter(([a]) => a.type === "send");
  try {
    render({ bot });
    openSpeech();
    click(item("voice"));
    const id = run.mock.calls[0]![0].id;
    expect(run.mock.calls[0]![0].voiceId).toBe(id);
    flushSync(() => notify({ id, ready: true }));
    expect(container.querySelector('[role="status"]')?.classList.contains("sr-only")).toBe(true);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(t("composer.speech.voiceHint"));
    const wave = container.querySelector<SVGSVGElement>('.speech-wave[data-phase="listening"]')!;
    flushSync(() => notify({ id, level: 0.8 }));
    expect(wave.style.getPropertyValue("--speech-level")).toBe("0.8");
    flushSync(() => notify({ id: "other", level: 0 }));
    expect(wave.style.getPropertyValue("--speech-level")).toBe("0.8");
    flushSync(() => notify({ id, text: "Train at nine PM", partial: true }));
    expect(sends()).toHaveLength(0);
    flushSync(() => notify({ id, text: "Train tomorrow", partial: false, paused: true }));
    settle[0]!(true);
    await vi.waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]![0]).toMatchObject({ voiceReply: true, text: "Train tomorrow" });
    const answered: Bot = { ...bot, messages: [
      { id: "question", role: "user", kind: "text", at: 1, sendId: sends()[0]![0].sendId, text: "Train tomorrow" },
      { id: "answer", role: "bot", kind: "text", at: 2, requestMessageId: "question", turnTerminal: true, turnSucceeded: true, text: "At nine." },
    ] };
    render({ bot: { ...answered, busy: true, messages: answered.messages.map(m => ({ ...m, turnSucceeded: undefined })) } });
    expect(run.mock.calls).toHaveLength(1);
    render({ bot: { ...answered, busy: true } });
    expect(run.mock.calls[1]?.[0]).toMatchObject({ mode: "read", voiceId: id, text: "At nine." });
    expect(run.mock.calls).toHaveLength(2);
    settle[1]!(true);
    await vi.waitFor(() => expect(container.textContent).toContain(t("composer.speech.waiting")));
    expect(run.mock.calls).toHaveLength(2);
    render({ bot: answered });
    await vi.waitFor(() => expect(run.mock.calls[2]?.[0]).toMatchObject({ mode: "listen", voiceId: id }));
    const next = run.mock.calls[2]![0].id;
    expect(next).not.toBe(id);
    flushSync(() => notify({ id: next, text: "Go ahead.", partial: false, paused: true }));
    settle[2]!(true);
    await vi.waitFor(() => expect(sends()).toHaveLength(2));
    expect(sends()[1]![0]).toMatchObject({ voiceReply: true, text: "Go ahead." });
    click(container.querySelector('button[aria-label="Stop voice mode"]'));
    expect(run.mock.lastCall?.[0].mode).toBe("cancel");
  } finally { delete window.ogb; }
});

it.each(["draft", "stop", "partial", "failure", "command"])("never auto-sends on %s", async reason => {
  type Bridge = NonNullable<NonNullable<Window["ogb"]>["localSpeech"]>;
  let notify!: Parameters<Bridge["subscribe"]>[0];
  let finish!: (ok: boolean) => void;
  const run = vi.fn<Bridge["run"]>(request => request.mode === "listen" ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(true));
  const localSpeech: Bridge = { run, subscribe: listener => { notify = listener; return vi.fn(); } };
  window.ogb = { localSpeech } as typeof window.ogb;
  try {
    if (reason === "draft") restoreComposerDraft(`bot:${bot.id}:${bot.threadId}`, { text: "Unsent", attachments: [] });
    render({ bot });
    openSpeech();
    click(item("voice"));
    const id = run.mock.calls[0]![0].id;
    if (reason === "stop") click(container.querySelector('button[aria-label="Stop voice mode"]'));
    flushSync(() => notify({ id, text: reason === "command" ? "  /clear" : "Speech", partial: reason === "partial", paused: true }));
    finish(reason !== "failure");
    await new Promise(resolve => setTimeout(resolve, 20));
    render({ bot });
    expect(fixture.dispatch.mock.calls.some(([a]) => a.type === "send")).toBe(false);
    if (reason === "draft") expect(container.querySelector("textarea")!.value).toBe("Unsent Speech");
    if (reason === "stop") expect(container.querySelector("textarea")!.value).toBe("");
  } finally { delete window.ogb; }
});
