// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppState, Bot, Message } from "@/state/store";
import { askText, runSteps, skillPrompt } from "@/lib/verify-steps";

const fixture = vi.hoisted(() => ({
  api: vi.fn(), dispatch: vi.fn(), draft: vi.fn(), owner: true, writable: true, session: vi.fn(),
}));
vi.mock("@/state/store", async (original) => {
  const store = await original<typeof import("@/state/store")>();
  return {
    ...store, api: fixture.api,
    useStore: () => ({
      state: { ...store.initialState, instances: [{ instanceId: "fake", capabilities: { agentsMcp: true } }] },
      dispatch: fixture.dispatch,
    }),
  };
});
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => fixture.owner }));
vi.mock("@/lib/cloud-guest", async (original) => ({
  ...await original<typeof import("@/lib/cloud-guest")>(), useCanWriteIn: () => fixture.writable,
}));
vi.mock("@/lib/session", async (original) => ({
  ...await original<typeof import("@/lib/session")>(), readSessionState: fixture.session,
}));
vi.mock("@/lib/drafts", async (original) => ({
  ...await original<typeof import("@/lib/drafts")>(), appendComposerDraft: fixture.draft,
}));
vi.mock("./use-memory-doc", () => ({ useMemoryDoc: () => ({}) }));
vi.mock("../bot-settings/SkillsSection", () => ({ useManagedSkills: () => ({ skills: [] }) }));
const { LibraryTab } = await import("./LibraryTab");
const { SkillRecovery } = await import("../bot-settings/SkillRecovery");
const { ApprovalCard } = await import("../ApprovalCard");
const { StoreContext, initialState } = await import("@/state/store");
const bot: Bot = {
  id: "bot", name: "Pepper", title: "", description: "", threadId: "current",
  color: "green", notifications: true, unread: false, modelSelection: { instanceId: "fake", model: "fake" },
  tasks: [
    { threadId: "current", title: "Current", createdAt: 3 },
    { threadId: "other", title: "Other", createdAt: 2 },
    { threadId: "old", title: "Old", createdAt: 1, archivedAt: 2 },
    { threadId: "auto", title: "Run", createdAt: 1, routineRunId: "run" },
  ],
  messages: [
    { role: "user", kind: "text", text: "Verify", at: 1, id: "user" },
    { role: "bot", kind: "activity", id: "step", at: 2, tool: { name: "Bash", summary: "pnpm control:omb doctor", ok: true } },
  ],
};
let host: HTMLDivElement;
let root: Root;
const render = (current: Bot = bot) => flushSync(() => root.render(createElement(LibraryTab, { bot: current, onOpen: vi.fn() })));
const button = (label: string) => [...host.querySelectorAll("button")].find((item) => item.textContent?.startsWith(label));
function click(label: string) {
  const target = button(label);
  expect(target, label).toBeDefined();
  flushSync(() => target!.click());
}
function choose() {
  const select = host.querySelector("select")!;
  expect([...select.options].map((option) => option.value)).toEqual(["", "other"]);
  select.value = "other";
  flushSync(() => select.dispatchEvent(new Event("change", { bubbles: true })));
}
beforeEach(() => {
  fixture.owner = true;
  fixture.writable = true;
  fixture.session.mockReset().mockResolvedValue({ kind: "loopback" });
  fixture.api.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

it("fetches a selected conversation only on demand and opens the result on its active branch", async () => {
  fixture.api.mockResolvedValue({ activeLeafId: "chosen", messages: ["chosen", "hidden"].map((id) => ({
    id, kind: "app", role: "bot", app: { title: id + " app", doc: "doc" },
  })) });
  render();
  expect(fixture.api).not.toHaveBeenCalled();
  choose();
  await vi.waitFor(() => expect(button("chosen app")).toBeTruthy());
  expect(fixture.api).toHaveBeenCalledWith("/api/threads/other/messages?limit=50");
  expect(host.textContent).not.toContain("hidden app");
  click("chosen app");
  expect(fixture.dispatch).toHaveBeenCalledWith({ type: "switchTask", botId: "bot", threadId: "other" });
  expect(fixture.dispatch).toHaveBeenCalledWith({ type: "focusMessage", threadId: "other", messageId: "chosen" });
  render({ ...bot, tasks: [] });
  expect(host.textContent).not.toContain("chosen app");
});

it("withholds links from a guest or after authority changes", async () => {
  fixture.owner = false;
  render();
  expect(host.querySelector("select")).toBeNull();
  expect(button("Save as skill")).toBeUndefined();
  fixture.owner = true;
  fixture.session.mockResolvedValue({ kind: "unauthenticated" });
  render();
  choose();
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).toBeTruthy());
  expect(fixture.api).not.toHaveBeenCalled();
});

it("adds the existing skill request to the draft only for a completed writable run", () => {
  fixture.writable = false;
  render();
  expect(button("Save as skill")).toBeUndefined();
  fixture.writable = true;
  render({ ...bot, busy: true });
  expect(button("Save as skill")).toBeUndefined();
  render();
  click("Save as skill");
  expect(fixture.draft).toHaveBeenCalledWith("bot:bot:current", skillPrompt(runSteps(bot.messages), askText(bot.messages)));
  expect(fixture.api).not.toHaveBeenCalled();
});

it("does not recover on preview or cancellation, and never refreshes another bot after a delayed response", async () => {
  const refresh = vi.fn(async () => {});
  const recovery = (id: string) => flushSync(() => root.render(createElement(SkillRecovery, { botId: id, key: id, refresh })));
  const preview = async () => {
    fixture.api.mockResolvedValueOnce({ names: ["weekly"] }).mockResolvedValueOnce({ name: "weekly", warnings: [], text: "Content", revision: "r" });
    click("Find private skills");
    await vi.waitFor(() => expect(button("Preview weekly")).toBeTruthy());
    click("Preview weekly");
    await vi.waitFor(() => expect(host.querySelector("pre")?.textContent).toBe("Content"));
  };
  recovery("one");
  expect(fixture.api).not.toHaveBeenCalled();
  await preview();
  click("Cancel");
  expect(fixture.api).toHaveBeenCalledTimes(2);
  expect(host.querySelector("pre")).toBeNull();
  await preview();
  let finish!: () => void;
  const delayed = new Promise((resolve) => { finish = () => resolve({ recovered: "weekly" }); });
  fixture.api.mockReturnValueOnce(delayed);
  click("Recover weekly");
  const [path, options] = fixture.api.mock.calls.at(-1)!;
  expect(path).toBe("/api/bots/one/skill-recovery");
  expect(JSON.parse(options.body)).toEqual({ action: "recover", name: "weekly", revision: "r" });
  recovery("two");
  expect(options.signal.aborted).toBe(true);
  finish();
  await delayed;
  expect(refresh).not.toHaveBeenCalled();
});

it("previews a lesson privately and binds explicit sharing to the displayed revision", () => {
  const value = {
    state: { ...initialState, config: { features: { skillsLibrary: true } } as AppState["config"] },
    dispatch: fixture.dispatch, flushBotPatches: vi.fn(), refreshInstances: vi.fn(), refreshModels: vi.fn(),
  };
  const receipt = (sha256: string) => {
    const message: Message = {
      id: "receipt", role: "bot", kind: "options", at: 1, card: {
        title: "Applied", subtitle: "Done", options: [], answered: "allow", autoApplied: true, requestId: "r", tool: "stage_skill",
        skillRequest: { version: 1, requestId: "r", botId: "bot", threadId: "current", stagedId: "s", action: "create",
          name: "weekly", gist: "Weekly report", warnings: [], createdAt: 1, preview: "Plain <b>text</b>", sha256 },
      },
    };
    flushSync(() => root.render(createElement(StoreContext.Provider, { value }, createElement(ApprovalCard, { message, threadId: "current" }))));
  };
  const hash = "a".repeat(64);
  fixture.owner = false;
  receipt(hash);
  expect(button("Review before sharing")).toBeUndefined();
  fixture.owner = true;
  receipt(hash);
  click("Review before sharing");
  expect(host.querySelector("pre")?.textContent).toBe("Plain <b>text</b>");
  click("Cancel");
  click("Review before sharing");
  receipt("b".repeat(64));
  expect(button("Share with department")).toBeUndefined();
  expect(fixture.api).not.toHaveBeenCalled();
  click("Review before sharing");
  fixture.api.mockResolvedValue({ shared: { assigned: [], skipped: [] } });
  click("Share with department");
  expect(fixture.api).toHaveBeenCalledWith("/api/threads/current/share-skill", {
    method: "POST", body: JSON.stringify({ requestId: "r", reviewedSha256: "b".repeat(64) }),
  });
});
