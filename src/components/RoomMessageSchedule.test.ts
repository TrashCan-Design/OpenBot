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
