// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import type { Message } from "@/state/store";
import { AgySummary, summaryMenu } from "./AgySummary";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/state/api", () => ({ api }));

const source = {
  botId: "661d093b-2723-4f76-8c29-2665e6ceaa14", threadId: "c86575d7-38cc-4c99-a3a4-a49d9c0ecec5",
  requestId: "691f582b-4aa5-43f4-b89c-09661f362b4b",
};
const revision = "a".repeat(64);
const preview = { status: "ready", text: "My message", files: ["report.pdf"], revision };
const id = "b".repeat(64);
const path = "/api/agy/" + id;
const queued = { id, status: "queued", pending: true, stopping: false };
const submitted = (shareAttachments: boolean) => ({ ...source, action: "summarize", confirmed: true, revision, shareAttachments });
const dialog = () => document.querySelector<HTMLDivElement>('[role="dialog"]')!;
const button = (label: string) => [...dialog().querySelectorAll("button")].find(item => item.textContent === label);
const click = async (label: string) => { await act(async () => button(label)!.click()); };
const ask = async (question: string) => {
  const field = dialog().querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, question);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const body = (index: number) => JSON.parse(api.mock.calls[index]![1].body);
const show = async (requestId = source.requestId) => {
  await act(async () => root.render(createElement(AgySummary, { ...source, requestId, onClose: vi.fn() })));
};

let root: Root;
beforeEach(() => {
  setLocale("en");
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.mockReset();
  root = createRoot(document.createElement("div"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("only offers a summary for a saved user line", () => {
  const line: Message = { id: source.requestId, text: "Review", at: 1, role: "user", kind: "text" };
  const open = vi.fn();
  expect(summaryMenu(line, open)).toHaveLength(1);
  for (const patch of [{ id: "optimistic-" + line.id }, { role: "bot" as const }, { queued: true }, { via: "api" as const }, { steered: true }]) {
    expect(summaryMenu({ ...line, ...patch }, open)).toEqual([]);
  }
  expect(open).not.toHaveBeenCalled();
  summaryMenu(line, open)[0]!.onSelect();
  expect(open).toHaveBeenCalledOnce();
});

it.each([true, false])("reviews exactly one line before sharing files (%s), then tracks and stops it", async share => {
  api.mockResolvedValueOnce(preview).mockResolvedValueOnce({ id }).mockResolvedValueOnce(queued);
  await show();
  expect(api).toHaveBeenCalledOnce();
  expect(body(0)).toEqual({ ...source, action: "inspect" });
  expect(dialog().textContent).toContain("report.pdf");
  expect(dialog().textContent).toContain("My message");
  expect(dialog().querySelector("textarea")).toBeNull();
  const checkbox = dialog().querySelector("input")!;
  expect(checkbox.checked).toBe(false);
  if (share) await act(async () => checkbox.click());
  await act(async () => { button("Send to AGY")!.click(); button("Send to AGY")!.click(); });
  expect(api).toHaveBeenCalledTimes(3);
  expect(body(1)).toEqual(submitted(share));
  expect(api.mock.calls[2]![0]).toBe(path);
  expect(dialog().textContent).toContain("Queued");
  expect(button("Send to AGY")).toBeUndefined();
  api.mockResolvedValueOnce({ ...queued, status: "running" });
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(api).toHaveBeenLastCalledWith(path, expect.objectContaining({ background: true }));
  expect(dialog().textContent).toContain("Running");
  api.mockResolvedValueOnce({ id }).mockResolvedValueOnce({ ...queued, stopping: true });
  await click("Stop");
  expect(api.mock.calls[4]![0]).toBe(path + "/cancel");
  expect(dialog().textContent).toContain("Waiting for AGY to stop");
  expect(button("Stop")).toBeUndefined();
  api.mockResolvedValueOnce({ ...queued, status: "cancelled", pending: false });
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(dialog().textContent).toContain("Cancelled");
  expect(api).toHaveBeenCalledTimes(7);
});

it("sends only the reviewed question, blocks secrets and leaves optional files unshared", async () => {
  api.mockResolvedValueOnce({ ...preview, canAsk: true }).mockResolvedValueOnce({ id }).mockResolvedValueOnce(queued);
  await show();
  expect(dialog().querySelector("textarea")!.maxLength).toBe(2000);
  await ask("password=privateFixtureValue");
  expect(button("Send to AGY")!.disabled).toBe(true);
  expect(dialog().querySelector('[role="alert"]')).not.toBeNull();
  await ask("Which dates are missing?");
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
  expect(api).toHaveBeenCalledOnce();
  await click("Send to AGY");
  expect(body(1)).toEqual({ ...submitted(false), action: "ask", question: "Which dates are missing?" });
  expect(api.mock.calls[2]![0]).toBe(path);
});

it("clears a private draft and attachment choice before a different message can be sent", async () => {
  api.mockResolvedValue({ ...preview, canAsk: true });
  await show();
  await ask("Private draft");
  await act(async () => dialog().querySelector("input")!.click());
  await show("another");
  expect(dialog().querySelector("textarea")!.value).toBe("");
  expect(dialog().querySelector("input")!.checked).toBe(false);
  await ask("  ");
  await click("Send to AGY");
  expect(body(2)).toEqual({ ...submitted(false), requestId: "another" });
});

it("requires an explicit file grant for an attachment-only message", async () => {
  api.mockResolvedValueOnce({ ...preview, text: "", canAsk: true });
  await show();
  await ask("Which dates are missing?");
  expect(button("Send to AGY")!.disabled).toBe(true);
  await act(async () => dialog().querySelector("input")!.click());
  expect(button("Send to AGY")!.disabled).toBe(false);
});

it("keeps a paused server read-only and checks again without submitting", async () => {
  api.mockRejectedValueOnce({ status: 409, body: { code: "agy_disabled" } }).mockResolvedValueOnce(preview);
  await show();
  expect(dialog().textContent).toContain("Settings");
  expect(button("Send to AGY")).toBeUndefined();
  await click("Check again");
  expect(body(0)).toEqual(body(1));
  expect(button("Send to AGY")).toBeDefined();
});

it("checks the existing receipt after lost acceptance and never resubmits a task", async () => {
  api.mockResolvedValueOnce(preview).mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce({ ...queued, status: "completed", recoverable: true });
  await show();
  await click("Send to AGY");
  expect(dialog().querySelector('[role="alert"]')).not.toBeNull();
  expect(button("Send to AGY")).toBeUndefined();
  await click("Check again");
  expect(body(2)).toEqual(body(0));
  expect(button("Stop")).toBeUndefined();
  expect(button("Send to AGY")).toBeUndefined();
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(api).toHaveBeenCalledTimes(3);
  api.mockResolvedValueOnce({ id }).mockResolvedValueOnce({ ...queued, status: "completed", pending: false });
  await click("Check result");
  expect(api.mock.calls[3]![0]).toBe(path + "/recover");
  expect(api.mock.calls[4]![0]).toBe(path);
  expect(dialog().textContent).toContain("Completed");
  expect(button("Check result")).toBeUndefined();
});

it("dismisses a stale preview when another message opens or access expires", async () => {
  let finish!: (value: object) => void;
  api.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(queued).mockRejectedValueOnce({ status: 403 });
  await show();
  await show("second");
  expect(api.mock.calls[0]![1].signal.aborted).toBe(true);
  await act(async () => finish(preview));
  expect(dialog().textContent).not.toContain(preview.text);
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(button("Stop")).toBeUndefined();
  expect(button("Send to AGY")).toBeUndefined();
  expect(dialog().querySelector('[role="alert"]')).not.toBeNull();
});
