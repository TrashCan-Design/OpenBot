// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { ApiError } from "@/state/api";
import { AgyFileEffect } from "./AgyFileEffect";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/state/api", () => ({ api, ApiError: class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
} }));
const jobId = "b".repeat(64);
const baseSha256 = "a".repeat(64);
const target = { computerId: "7a7ab363-f5b4-4c49-bf2d-0d2fc2b71fae",
  folderId: "616c93ef-838d-44f0-b601-e96295ef388d", path: "notes/review.md" };
const preview = { status: "ready", jobId, name: "result.md", content: "Reviewed output", sha256: "c".repeat(64),
  baseSha256, target, revision: "d".repeat(64) };
const dialog = () => document.querySelector<HTMLDivElement>('[role="dialog"]')!;
const button = (label: string) => [...dialog().querySelectorAll("button")].find(item => item.textContent === label);
const body = (index: number) => JSON.parse(api.mock.calls[index]![1].body);
let root: Root;

beforeEach(() => {
  setLocale("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.mockReset();
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("reviews one exact AGY output and destination, submits once, then only verifies an uncertain result", async () => {
  api.mockRejectedValueOnce(new ApiError("missing", 404)).mockResolvedValueOnce({ effectReady: true }).mockResolvedValueOnce({ computers: [{
    id: target.computerId, name: "Laptop", online: true, atomicFileReplace: true,
    scopes: { folders: [{ id: target.folderId, name: "Notes", write: true, fileText: true }] },
  }] }).mockResolvedValueOnce(preview).mockResolvedValueOnce({ status: "uncertain", jobId })
    .mockResolvedValueOnce({ status: "confirmed", jobId });
  await act(async () => root.render(createElement(AgyFileEffect, { jobId, onClose: vi.fn() })));
  expect(body(0)).toEqual({ action: "status", jobId });
  expect(body(1)).toEqual({ action: "eligibility", jobId });
  const field = dialog().querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, target.path);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Review file action")!.click());
  expect(body(3)).toEqual({ action: "inspect", jobId, target });
  expect(dialog().textContent).toContain("Reviewed output");
  expect(dialog().textContent).toContain(baseSha256);
  await act(async () => { button("Replace the file with this output")!.click(); button("Replace the file with this output")!.click(); });
  expect(body(4)).toEqual({ action: "commit", jobId, target, baseSha256, revision: preview.revision, confirmed: true });
  expect(api).toHaveBeenCalledTimes(5);
  expect(button("Replace the file with this output")).toBeUndefined();
  await act(async () => button("Check file result")!.click());
  expect(body(5)).toEqual({ action: "recover", jobId });
  expect(dialog().textContent).toContain("matches the reviewed AGY output");
});

it("reopens a saved uncertain action for verification without another commit", async () => {
  api.mockResolvedValueOnce({ status: "uncertain", jobId }).mockResolvedValueOnce({ status: "confirmed", jobId });
  await act(async () => root.render(createElement(AgyFileEffect, { jobId, onClose: vi.fn() })));
  expect(body(0)).toEqual({ action: "status", jobId });
  expect(button("Replace the file with this output")).toBeUndefined();
  expect(button("Review file action")).toBeUndefined();
  await act(async () => button("Check file result")!.click());
  expect(body(1)).toEqual({ action: "recover", jobId });
  expect(api).toHaveBeenCalledTimes(2);
});

it("shows a closed review without offering to verify or repeat the write", async () => {
  api.mockResolvedValueOnce({ status: "reviewed", jobId });
  await act(async () => root.render(createElement(AgyFileEffect, { jobId, onClose: vi.fn() })));
  expect(dialog().textContent).toContain("original write remains unconfirmed");
  expect(button("Check file result")).toBeUndefined();
  expect(button("Replace the file with this output")).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(1);
});

it("returns to review when a changed destination was refused before dispatch", async () => {
  api.mockRejectedValueOnce(new ApiError("missing", 404))
    .mockResolvedValueOnce({ effectReady: true })
    .mockResolvedValueOnce({ computers: [{ id: target.computerId, name: "Laptop", online: true, atomicFileReplace: true,
      scopes: { folders: [{ id: target.folderId, name: "Notes", write: true, fileText: true }] } }] })
    .mockResolvedValueOnce(preview)
    .mockRejectedValueOnce(new ApiError("review changed", 409))
    .mockRejectedValueOnce(new ApiError("missing", 404))
    .mockResolvedValueOnce({ ...preview, baseSha256: "e".repeat(64), revision: "f".repeat(64) });
  await act(async () => root.render(createElement(AgyFileEffect, { jobId, onClose: vi.fn() })));
  const field = dialog().querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, target.path);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Review file action")!.click());
  await act(async () => button("Replace the file with this output")!.click());
  expect(body(4)).toMatchObject({ action: "commit", jobId });
  expect(body(5)).toEqual({ action: "status", jobId });
  expect(dialog().textContent).toContain("Review the destination again");
  expect(button("Check file result")).toBeUndefined();
  await act(async () => button("Review file action")!.click());
  expect(body(6)).toEqual({ action: "inspect", jobId, target });
  expect(dialog().textContent).toContain("e".repeat(64));
  expect(api.mock.calls.filter((call) => typeof call[1].body === "string" && JSON.parse(call[1].body).action === "commit")).toHaveLength(1);
});

it("hides folders on a desktop without verified replacement support", async () => {
  api.mockRejectedValueOnce(new ApiError("missing", 404))
    .mockResolvedValueOnce({ effectReady: true })
    .mockResolvedValueOnce({ computers: [{ id: target.computerId, name: "Older laptop", online: true,
      atomicFileReplace: false, scopes: { folders: [{ id: target.folderId, name: "Notes", write: true, fileText: true }] } }] });
  await act(async () => root.render(createElement(AgyFileEffect, { jobId, onClose: vi.fn() })));
  expect(dialog().textContent).toContain("Connect a computer and share a writable text folder");
  expect(dialog().querySelector("input")).toBeNull();
});
