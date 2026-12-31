// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appendComposerDraft } from "@/lib/drafts";
import type { Bot, Group } from "@/state/store";
import { PrivateNotes, requestPrivateNotes, RoomPlan } from "./ConversationDocuments";

vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => true }));
vi.mock("@/lib/drafts", () => ({ appendComposerDraft: vi.fn() }));
vi.mock("./SideQuestionPanel", () => ({
  useSideQuestionAvailable: () => true,
  SideQuestionPanel: ({ privateNote }: { privateNote: string }) => createElement("output", null, privateNote),
}));
const group = {
  id: "room", threadId: "team", name: "Review", memberIds: ["a"],
  messages: [
    { id: "m1", kind: "text", role: "bot", text: "Proposed plan", from: { botId: "a", name: "Cedar" } },
    { id: "m2", kind: "text", role: "bot", text: "Old reply", from: { botId: "b", name: "Maple" } },
  ],
} as Group;
const bot = { id: "a", name: "Cedar", threadId: "t" } as Bot;
const saved = { revision: "42b143a2-a49f-4785-b9ca-fe59ca633e4e", text: "Original" };
const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text)!;
const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const editor = () => document.querySelector("textarea")!;
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  request.mockReset().mockImplementation(async () => Response.json(saved));
  vi.stubGlobal("fetch", request);
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
async function openPlan() {
  flushSync(() => root.render(createElement(RoomPlan, { group })));
  expect(request).not.toHaveBeenCalled();
  button("Room plan").click();
  await vi.waitFor(() => expect(editor()?.value).toBe("Original"));
}
function propose() {
  const select = document.querySelector("select")!;
  expect([...select.options].map(item => item.value)).toEqual(["", "m1"]);
  select.value = "m1";
  flushSync(() => select.dispatchEvent(new Event("change", { bubbles: true })));
}

it("previews a current member's suggestion and saves only the approved revision", async () => {
  await openPlan();
  propose();
  expect(editor().value).toBe("Proposed plan");
  expect(document.querySelector("details")?.textContent).toContain("Original");
  expect(request).toHaveBeenCalledOnce();
  request.mockResolvedValueOnce(Response.json({ text: "Proposed plan", revision: "next" }));
  button("Approve and save").click();
  await vi.waitFor(() => expect(editor()).toBeNull());
  expect(request).toHaveBeenLastCalledWith("/api/groups/room/plan", expect.objectContaining({
    method: "PUT", body: JSON.stringify({ text: "Proposed plan", revision: saved.revision }),
  }));
  expect(appendComposerDraft).not.toHaveBeenCalled();
});

it("keeps a conflicting proposal available for copying without retrying", async () => {
  await openPlan();
  propose();
  request.mockResolvedValueOnce(Response.json({}, { status: 409 }));
  button("Approve and save").click();
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain("newer version"));
  expect(button("Approve and save").disabled).toBe(true);
  expect(editor().value).toBe("Proposed plan");
  expect(request).toHaveBeenCalledTimes(2);
});

it("drafts a proposal request only on demand without sending", async () => {
  await openPlan();
  expect(appendComposerDraft).not.toHaveBeenCalled();
  button("Draft a request").click();
  expect(appendComposerDraft).toHaveBeenCalledWith("group:room:team", expect.stringContaining(saved.text));
  expect(request).toHaveBeenCalledOnce();
});

it("keeps private notes out of the composer and shares only in the temporary panel", async () => {
  flushSync(() => root.render(createElement(PrivateNotes, { bot, key: bot.threadId })));
  requestPrivateNotes("another");
  expect(request).not.toHaveBeenCalled();
  requestPrivateNotes("t");
  await vi.waitFor(() => expect(editor()?.value).toBe("Original"));
  expect(document.querySelector("output")).toBeNull();
  expect(request).toHaveBeenCalledWith("/api/bots/a/tasks/t/private-notes", expect.objectContaining({ method: "POST", cache: "no-store" }));
  button("Share with bot once").click();
  await vi.waitFor(() => expect(document.querySelector("output")?.textContent).toBe("Original"));
  expect(editor().disabled).toBe(true);
  flushSync(() => root.render(createElement(PrivateNotes, { bot: { ...bot, threadId: "next" }, key: "next" })));
  expect(document.body.textContent).not.toContain("Original");
  expect(appendComposerDraft).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledOnce();
});

it("does not offer editing on a peer with an incompatible response", async () => {
  request.mockResolvedValueOnce(Response.json({}));
  flushSync(() => root.render(createElement(RoomPlan, { group })));
  button("Room plan").click();
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).toBeTruthy());
  expect(editor()).toBeNull();
  expect(request).toHaveBeenCalledOnce();
});

it("copies an earlier note to linked devices only after showing it and confirming its revision", async () => {
  request.mockResolvedValueOnce(Response.json({ text: "", revision: null, linked: true, deviceNoteAvailable: true }));
  flushSync(() => root.render(createElement(PrivateNotes, { bot })));
  requestPrivateNotes("t");
  await vi.waitFor(() => expect(button("Show earlier notes from this device")).toBeDefined());
  expect(request).toHaveBeenCalledOnce();
  button("Show earlier notes from this device").click();
  await vi.waitFor(() => expect(button("Copy to linked devices")).toBeDefined());
  expect(document.body.textContent).toContain("Original");
  expect(editor().value).toBe("");
  expect(request).toHaveBeenLastCalledWith("/api/bots/a/tasks/t/private-notes/device", expect.objectContaining({ method: "POST" }));
  button("Copy to linked devices").click();
  await vi.waitFor(() => expect(editor().value).toBe("Original"));
  expect(request).toHaveBeenLastCalledWith("/api/bots/a/tasks/t/private-notes/import", expect.objectContaining({
    method: "POST", body: JSON.stringify({ revision: saved.revision, confirmed: true }),
  }));
  expect(appendComposerDraft).not.toHaveBeenCalled();
});
