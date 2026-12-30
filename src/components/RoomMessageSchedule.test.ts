// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { markDraftEdited } from "@/lib/drafts";
import type { Bot, Group } from "@/state/store";
import { RoomMessageSchedule } from "./RoomMessageSchedule";

vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => true }));
const members = [{ id: "a", name: "Dahlia" }, { id: "b", name: "Indigo" }] as Bot[];
const group = { id: "room", threadId: "t", name: "Review", memberIds: ["a", "b"], defaultResponder: { kind: "auto" } } as Group;
let root: Root;
let host: HTMLDivElement;
const scheduled = vi.fn();
const render = (text = "@Dahlia report") => flushSync(() => root.render(createElement(RoomMessageSchedule, { group, members, text, onScheduled: scheduled })));
const button = (name: string) => [...host.querySelectorAll("button")].find(b => b.title === name || b.textContent === name);
async function open() {
  render();
  await vi.waitFor(() => expect(button("Schedule a room message")).toBeDefined());
  button("Schedule a room message")!.click();
  await vi.waitFor(() => expect(button("Confirm schedule")?.disabled).toBe(false));
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  scheduled.mockClear();
});

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("does not offer scheduling when the server has no supported route", async () => {
  const request = vi.fn(async () => new Response("{}", { status: 404 }));
  vi.stubGlobal("fetch", request);
  render();
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  expect(host.querySelector("button")).toBeNull();
});

it.each([false, true])("shows the audience and local time, confirms once and protects a draft edited during save (%s)", async changed => {
  let finish = () => {};
  const submitted: object[] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    expect(path).toBe("/api/groups/room/tasks/t/schedules");
    const body = JSON.parse(String(init.body));
    if (body.action === "status") return Response.json({ review: false });
    if (body.action === "list") return Response.json({ schedules: [] });
    submitted.push(body);
    return new Promise<Response>(resolve => {
      finish = () => resolve(Response.json({ schedules: [{ ...body, status: "pending" }] }));
    });
  });
  await open();
  expect(submitted).toHaveLength(0);
  expect(host.textContent).toContain("Room members · Dahlia, Indigo");
  expect(host.textContent).toContain("Responders · Dahlia");
  expect(host.querySelector('input[type="datetime-local"]')).toBeTruthy();
  button("Confirm schedule")!.click();
  await vi.waitFor(() => expect(submitted).toHaveLength(1));
  expect(submitted[0]).toMatchObject({ action: "schedule", text: "@Dahlia report", responderIds: ["a"], memberIds: ["a", "b"], confirmed: true });
  if (changed) markDraftEdited("group:room:t");
  finish();
  await vi.waitFor(() => expect(host.querySelector("li")?.textContent).toContain("@Dahlia report"));
  expect(scheduled).toHaveBeenCalledTimes(changed ? 0 : 1);
});

it("shows uncertainty without a resend control and refuses reconfirming a different bot", async () => {
  const old = { id: "x", text: "@Indigo report", memberIds: ["b"], responderIds: ["a"], at: Date.now() + 60_000 };
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) =>
    Response.json(JSON.parse(String(init.body)).action === "status" ? { review: false } :
      { schedules: [{ ...old, status: "review" }, { ...old, id: "y", status: "uncertain" }] }));
  await open();
  expect(host.textContent).toContain("Delivery uncertain");
  button("Review and reconfirm")!.click();
  await vi.waitFor(() => expect(host.textContent).toContain("The original responders must still be available"));
  expect(button("Confirm schedule")).toBeUndefined();
});

it("leaves another linked device's scheduled send read-only", async () => {
  const row = { id: "x", text: "@Indigo report", memberIds: ["b"], responderIds: ["a"], at: Date.now() + 60_000, readOnly: true, status: "review" };
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) =>
    Response.json(JSON.parse(String(init.body)).action === "status" ? { review: false } : { schedules: [row] }));
  await open();
  expect(host.querySelector("li")?.textContent).toContain("Managed on another linked device");
  expect(host.querySelector("li button")).toBeNull();
});

function change(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
  flushSync(() => field.dispatchEvent(new Event("input", { bubbles: true })));
}

const schedule = () => ({
  id: crypto.randomUUID(), revision: crypto.randomUUID(), text: "@Dahlia summarize",
  at: Date.now() + 7_200_000, memberIds: ["a", "b"], responderIds: ["a"], status: "pending",
});

it.each(["pending", "review"])("reviews an edited %s message and new responders before replacing just that revision", async status => {
  const row = { ...schedule(), status };
  const writes: object[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (body.action === "status") return Response.json({ review: false });
    if (body.action === "list") return Response.json({ schedules: [row], canEdit: true });
    writes.push(body);
    return Response.json({ schedules: [{ ...body, status: "pending", revision: crypto.randomUUID() }], canEdit: true });
  });
  await open();
  const composerTime = host.querySelector("input")!.value;
  flushSync(() => button("Edit")!.click());
  const field = host.querySelector("textarea")!;
  expect(field.value).toBe(row.text);
  change(field, "missing mention");
  expect(button("Review changes")!.disabled).toBe(true);
  change(field, " @Indigo explain this ");
  expect(host.textContent).toContain("Responders · Indigo");
  flushSync(() => button("Review changes")!.click());
  expect(host.querySelector("textarea")).toBeNull();
  expect(host.textContent).toContain("@Indigo explain this");
  expect(host.textContent).toContain("Room members · Dahlia, Indigo");
  expect(host.textContent).toContain("Responders · Indigo");
  expect(writes).toEqual([]);
  flushSync(() => button("Edit")!.click());
  expect(host.querySelector("textarea")?.value).toBe(" @Indigo explain this ");
  flushSync(() => button("Review changes")!.click());
  button("Confirm changes")!.click();
  await vi.waitFor(() => expect(host.querySelector("li")?.textContent).toContain("@Indigo explain this"));
  expect(writes).toEqual([{
    action: "edit", id: row.id, revision: row.revision, at: row.at, text: "@Indigo explain this",
    memberIds: ["a", "b"], responderIds: ["b"], confirmed: true,
  }]);
  expect(scheduled).not.toHaveBeenCalled();
  expect(host.textContent).toContain("@Dahlia report");
  expect(host.querySelector("input")!.value).toBe(composerTime);
  expect(button("Edit")).toBeDefined();
});

it("shows Edit only for writable messages on servers that advertise editing", async () => {
  const rows = [{ ...schedule(), status: "uncertain" }, { ...schedule(), readOnly: true }];
  let canEdit: true | undefined = true;
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) =>
    Response.json(JSON.parse(String(init.body)).action === "status" ? { review: false } : { schedules: rows, canEdit }));
  await open();
  expect(host.querySelectorAll("li")).toHaveLength(2);
  expect(button("Edit")).toBeUndefined();
  flushSync(() => host.querySelector<HTMLButtonElement>("dialog header button")!.click());
  rows.splice(0, rows.length, { ...schedule(), status: "pending" });
  canEdit = undefined;
  await open();
  expect(host.querySelectorAll("li")).toHaveLength(1);
  expect(button("Edit")).toBeUndefined();
});

it("retains an unsaved edit for copying after a conflict, without rebasing or retrying it", async () => {
  const row = schedule();
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body));
    requests.push(action);
    if (action === "status") return Response.json({ review: false });
    if (action === "list") return Response.json({ schedules: [row], canEdit: true });
    row.revision = crypto.randomUUID();
    row.text = "@Dahlia new version";
    return Response.json({ error: "stale" }, { status: 409 });
  });
  await open();
  flushSync(() => button("Edit")!.click());
  change(host.querySelector("textarea")!, "@Dahlia unsaved version");
  flushSync(() => button("Review changes")!.click());
  button("Confirm changes")!.click();
  await vi.waitFor(() => expect(button("Check again")?.disabled).toBe(false));
  expect(button("Confirm changes")).toBeUndefined();
  button("Check again")!.click();
  await vi.waitFor(() => expect(host.textContent).toContain("This schedule changed"));
  expect(host.querySelector("textarea")?.value).toBe("@Dahlia unsaved version");
  expect(host.querySelector("textarea")?.readOnly).toBe(true);
  expect(button("Review changes")).toBeUndefined();
  flushSync(() => button("Discard changes")!.click());
  expect(host.querySelector("li")?.textContent).toContain("@Dahlia new version");
  expect(requests).toEqual(["status", "list", "edit", "list"]);
  expect(scheduled).not.toHaveBeenCalled();
});

it("requires a future time and does not accept a stale revision as evidence that the time was updated", async () => {
  const row = { ...schedule(), at: Date.now() - 60_000, status: "review" };
  const writes: object[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (body.action === "status") return Response.json({ review: false });
    if (body.action === "list") return Response.json({ schedules: [row], canEdit: true });
    writes.push(body);
    return Response.json({ schedules: [{ ...body, status: "pending" }], canEdit: true });
  });
  await open();
  const future = host.querySelector("input")!.value;
  flushSync(() => button("Edit")!.click());
  expect(button("Review changes")!.disabled).toBe(true);
  change(host.querySelector("input")!, future);
  flushSync(() => button("Review changes")!.click());
  button("Confirm changes")!.click();
  await vi.waitFor(() => expect(button("Check again")?.disabled).toBe(false));
  expect(writes).toEqual([expect.objectContaining({ action: "edit", id: row.id, text: row.text, at: new Date(future).getTime() })]);
  expect(scheduled).not.toHaveBeenCalled();
});

it("requires another review if automatic routing changes before confirmation", async () => {
  const row = { ...schedule(), text: "Summarize", responderIds: ["a"] };
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body));
    requests.push(action);
    return Response.json(action === "status" ? { review: false } : { schedules: [row], canEdit: true });
  });
  const setLead = (botId: string) => flushSync(() => root.render(createElement(RoomMessageSchedule, {
    group: { ...group, defaultResponder: { kind: "member", botId } }, members, text: "", onScheduled: scheduled,
  })));
  await open();
  setLead("a");
  flushSync(() => button("Edit")!.click());
  flushSync(() => button("Review changes")!.click());
  expect(button("Confirm changes")?.disabled).toBe(false);
  expect(host.textContent).toContain("Responders · Dahlia");
  setLead("b");
  expect(button("Confirm changes")).toBeUndefined();
  expect(button("Review changes")?.disabled).toBe(false);
  expect(host.textContent).toContain("Responders · Indigo");
  expect(requests).toEqual(["status", "list"]);
});

it("returns to the editor without sending if the scheduled time passes during review", async () => {
  const row = schedule();
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body));
    requests.push(action);
    return Response.json(action === "status" ? { review: false } : { schedules: [row], canEdit: true });
  });
  await open();
  flushSync(() => button("Edit")!.click());
  flushSync(() => button("Review changes")!.click());
  const clock = vi.spyOn(Date, "now").mockReturnValue(row.at);
  try {
    flushSync(() => button("Confirm changes")!.click());
    expect(host.textContent).toContain("Choose a future date and time");
    expect(button("Review changes")?.disabled).toBe(true);
    expect(requests).toEqual(["status", "list"]);
  } finally {
    clock.mockRestore();
  }
});

it("can edit a review with a missing responder without cancelling the existing schedule", async () => {
  const row = { ...schedule(), status: "review", text: "@Missing brief", memberIds: ["removed"], responderIds: ["removed"] };
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body));
    requests.push(action);
    return Response.json(action === "status" ? { review: false } : { schedules: [row], canEdit: true });
  });
  await open();
  flushSync(() => button("Review and reconfirm")!.click());
  expect(host.textContent).toContain("Room members have changed");
  expect(button("Confirm schedule")).toBeUndefined();
  flushSync(() => button("Edit")!.click());
  change(host.querySelector("textarea")!, "@Dahlia brief");
  expect(button("Review changes")?.disabled).toBe(false);
  flushSync(() => button("Discard changes")!.click());
  expect(host.querySelector("li")?.textContent).toContain(row.text);
  expect(requests).toEqual(["status", "list"]);
  expect(scheduled).not.toHaveBeenCalled();
});

it("warns that the original schedule remains active and closes the draft when the room becomes inaccessible", async () => {
  const row = schedule();
  const overdue = { ...schedule(), at: Date.now() - 60_000 };
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body));
    if (action === "status") return Response.json({ review: false });
    if (action === "list") return Response.json({ schedules: [row, overdue], canEdit: true });
    return Response.json({ error: "No such room conversation" }, { status: 404 });
  });
  await open();
  expect(host.textContent).toContain("The scheduled time has passed");
  flushSync(() => button("Edit")!.click());
  expect(host.textContent).toContain("The original message can still go out");
  flushSync(() => button("Review changes")!.click());
  button("Confirm changes")!.click();
  await vi.waitFor(() => expect(host.querySelector("dialog")).toBeNull());
  expect(host.textContent).not.toContain(row.text);
  expect(scheduled).not.toHaveBeenCalled();
});

it("offers a fresh read for a malformed schedule list without showing an unsafe edit action", async () => {
  const row = schedule();
  let valid = false;
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body));
    if (action === "status") return Response.json({ review: false });
    return Response.json({ schedules: [valid ? row : { ...row, revision: undefined }], canEdit: true });
  });
  render();
  await vi.waitFor(() => expect(button("Schedule a room message")).toBeDefined());
  button("Schedule a room message")!.click();
  await vi.waitFor(() => expect(button("Check again")?.disabled).toBe(false));
  expect(button("Edit")).toBeUndefined();
  valid = true;
  button("Check again")!.click();
  await vi.waitFor(() => expect(button("Edit")?.disabled).toBe(false));
});
