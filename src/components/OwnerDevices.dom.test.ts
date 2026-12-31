// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OWNER_DEVICES_PATH, type OwnerDeviceStatus } from "../../shared/owner-devices";
import { setLocale } from "@/lib/i18n";
import { OwnerDevices } from "./OwnerDevices";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/state/store", () => ({ api: request }));

const binding = { revision: "rev", environmentId: "main" };
const expiresAt = Date.now() + 300_000;
const linked: OwnerDeviceStatus = {
  ...binding, linked: true, canInitialize: false,
  devices: [
    { id: "desktop", current: true, label: "Work laptop", expiresAt },
    { id: "phone", current: false, label: "Previous phone", expiresAt },
  ],
};
const unlinked = { ...linked, linked: false, devices: [] };
let host: HTMLDivElement, root: Root;
const button = (label: string) => [...host.querySelectorAll("button")].find(b => b.textContent === label)!;
const click = async (element: HTMLElement) => { await act(async () => element.click()); };
const checkbox = (index: number) => host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[index]!;
const latest = () => JSON.parse(request.mock.lastCall![1].body);
const open = async (status = linked) => {
  request.mockResolvedValueOnce(status);
  await click(button("Linked devices"));
  expect(request.mock.lastCall![0]).toBe(OWNER_DEVICES_PATH);
  expect(latest()).toEqual({ action: "status" });
};

beforeEach(async () => {
  setLocale("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  request.mockReset();
  await act(async () => root.render(createElement(OwnerDevices)));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("limits each folder decision to the selected linked device and desktop registration", async () => {
  const status = (permission: "none" | "edit", revision: string): OwnerDeviceStatus => ({
    ...linked, devices: [linked.devices[0]!, { ...linked.devices[1]!, folderChoices: {
      revision, computer: "Work laptop", folders: [
        { id: "docs", name: "Documents", editable: true, permission },
        { id: "logs", name: "Logs", editable: false, permission: "none" },
      ],
    } }],
  });
  await open(status("none", "first"));
  await click(host.querySelector("summary")!);
  expect([...host.querySelectorAll("button")].filter(b => b.textContent === "Allow search and edits")).toHaveLength(1);
  expect(button("Stop sharing")).toBeUndefined();
  request.mockResolvedValueOnce(status("edit", "next"));
  await click(button("Allow search and edits"));
  const choice = { action: "folder", ...binding, deviceId: "phone", folderId: "docs", confirmed: true };
  expect(latest()).toEqual({ ...choice, folderRevision: "first", permission: "edit" });
  request.mockResolvedValueOnce(status("none", "last"));
  await click(button("Stop sharing"));
  expect(latest()).toEqual({ ...choice, folderRevision: "next", permission: "none" });
  expect(button("Stop sharing")).toBeUndefined();
});

it("requires an explicit first link and ties approval to the entered code", async () => {
  expect(request).not.toHaveBeenCalled();
  await open({ ...unlinked, canInitialize: true, revision: null });
  request.mockResolvedValueOnce(linked);
  await click(button("Link this device first"));
  expect(latest()).toEqual({ action: "initialize", environmentId: "main", revision: null, confirmed: true });
  const code = "ABCD-EFGH-JKLM";
  const field = host.querySelector<HTMLInputElement>('input[type="text"]')!;
  const fill = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await fill("short");
  await click(checkbox(0));
  expect(button("Link device").disabled).toBe(true);
  await fill(code);
  expect(button("Link device").disabled).toBe(true);
  await click(checkbox(0));
  request.mockResolvedValueOnce(linked);
  await click(button("Link device"));
  expect(latest()).toEqual({ action: "approve", ...binding, code, confirmed: true });
  expect(field.value).toBe("");
});

it("shows one code on the new device and forgets it as soon as the panel closes", async () => {
  await open(unlinked);
  expect(host.textContent).not.toContain("Previous phone");
  request.mockResolvedValueOnce({ code: "ABCD-EFGH-JKLM", expiresAt });
  await click(button("Create link code"));
  expect(latest()).toEqual({ action: "request", ...binding });
  expect(host.textContent).toContain("ABCD-EFGH-JKLM");
  await click(button("Linked devices"));
  expect(host.textContent).not.toContain("ABCD-EFGH-JKLM");
  await open();
  expect(host.textContent).toContain("Previous phone");
  expect(host.textContent).not.toContain("ABCD-EFGH-JKLM");
});

it("requires the exact reviewed selection, leaves uncertain sends alone and clears stale private data", async () => {
  await open();
  expect([...host.querySelectorAll("button")].filter(b => b.textContent === "Review and remove")).toHaveLength(1);
  const item = { id: "one", status: "pending", revision: "v1", text: "private draft", at: expiresAt,
    groupName: "Planning", threadTitle: "Delivery", transferable: true };
  request.mockResolvedValueOnce({
    scheduleRevision: "list", hidden: 1, schedules: [item, { ...item, id: "two", status: "uncertain", transferable: false }],
  });
  await click(button("Review and remove"));
  expect(latest()).toEqual({ action: "preview", ...binding, deviceId: "phone" });
  expect(host.textContent).toContain("private draft");
  expect(host.textContent).toContain("Delivery uncertain");
  expect(checkbox(1).disabled).toBe(true);
  expect(button("Remove device").disabled).toBe(true);
  await click(checkbox(2));
  expect(button("Remove device").disabled).toBe(false);
  await click(checkbox(0));
  expect(button("Remove device").disabled).toBe(true);
  await click(checkbox(2));
  request.mockRejectedValueOnce({ status: 409 });
  await click(button("Remove device"));
  expect(latest()).toEqual({
    action: "revoke", ...binding, deviceId: "phone", scheduleRevision: "list", transfer: [{ id: "one", revision: "v1" }], confirmed: true,
  });
  expect(host.textContent).not.toContain("private draft");
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  request.mockRejectedValueOnce({ status: 403 });
  await click(button("Refresh"));
  expect(host.textContent).toBe("");
});
