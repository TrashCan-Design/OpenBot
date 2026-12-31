// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_EXECUTION_POLICY, type ExecutionStatus, type RoutineExecution } from "../../shared/execution-policy";
import { setLocale } from "@/lib/i18n";
import { useRoutineExecution } from "./ExecutionLimits";
import { ServerExecutionSettings } from "./ServerExecutionSettings";

const fixture = vi.hoisted(() => ({ api: vi.fn(), session: vi.fn(), config: { serverExecution: true } }));
vi.mock("@/state/store", () => ({ api: fixture.api, useStore: () => ({ state: { config: fixture.config } }) }));
vi.mock("@/lib/session", () => ({ readSessionState: fixture.session }));

const id = "87de8359-2acf-48c2-a27f-548a39af50e0";
const status: ExecutionStatus = {
  revision: 3, policy: DEFAULT_EXECUTION_POLICY, primary: "unknown", active: false, queued: 2, uncertain: [id],
};
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  setLocale("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fixture.config.serverExecution = true;
  fixture.api.mockReset().mockResolvedValue(status);
  fixture.session.mockReset().mockResolvedValue({ kind: "session", scopes: ["admin"] });
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  container.remove();
  vi.unstubAllGlobals();
});

const show = async () => { await act(async () => root.render(createElement(ServerExecutionSettings))); };
const button = (text: string) => [...container.querySelectorAll("button")].find(element => element.textContent === text)!;
const field = (name: string) => [...container.querySelectorAll("label")].find(label => label.textContent?.startsWith(name))!.querySelector("input")!;
const click = async (element: HTMLElement) => { await act(async () => element.click()); };
const fill = async (element: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("server execution settings", () => {
  it("requires a current inspection and both acknowledgements to close a shared file hold", async () => {
    await show();
    const item = { kind: "edit", id, computer: "Laptop", folder: "Documents", path: "private.md", startedAt: Date.now() };
    const inspection = { ...item, sha256: "a".repeat(64), revision: "current" };
    const sent = () => JSON.parse(fixture.api.mock.lastCall![1].body);
    fixture.api.mockResolvedValueOnce({ items: [item] }).mockResolvedValueOnce(inspection);
    await click(button("Unconfirmed file changes"));
    expect(sent()).toEqual({ action: "list" });
    await click(button("Check current file"));
    expect(sent()).toEqual({ action: "inspect", id, kind: "edit" });
    expect(container.textContent).toContain(inspection.sha256);
    await click(field("I verified that the write"));
    expect(button("Release folder hold").disabled).toBe(true);
    await click(field("I checked the destination"));
    expect(button("Release folder hold").disabled).toBe(false);
    fixture.api.mockResolvedValueOnce({ status: "reviewed" });
    await click(button("Release folder hold"));
    expect(sent()).toEqual({ action: "release", kind: "edit", id, revision: "current", stopped: true, checkedBackup: true });
    expect(container.textContent).toContain("original write remains unconfirmed");
    expect(container.textContent).not.toContain(item.path);
    expect(button("Release folder hold")).toBeUndefined();
  });

  it("updates visible work until it settles without replacing a draft or a checked recovery", async () => {
    vi.useFakeTimers();
    const tick = async () => { await act(async () => vi.advanceTimersByTimeAsync(10_000)); };
    await show();
    expect(fixture.api).toHaveBeenCalledTimes(1);
    await click(container.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
    await tick();
    expect(fixture.api).toHaveBeenCalledTimes(1);
    await click(container.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
    await fill(field("Notify after"), "22");
    await tick();
    expect(fixture.api).toHaveBeenCalledTimes(1);
    expect(field("Notify after").value).toBe("22");
    await click(button("Cancel"));
    fixture.api.mockResolvedValueOnce({ ...status, active: true, queued: 0, uncertain: [] });
    await tick();
    expect(container.textContent).toContain("Running 1 · Queued 0");
    fixture.api.mockResolvedValueOnce({ ...status, queued: 0, uncertain: [] });
    await tick();
    expect(container.textContent).toContain("Running 0 · Queued 0");
    await tick();
    expect(fixture.api).toHaveBeenCalledTimes(3);
  });

  it("shows a locked laptop and counts concurrent Windows tasks on refresh", async () => {
    fixture.api.mockResolvedValueOnce({ ...status, primary: "online", laptop: { state: "locked", active: 0 } });
    await show();
    expect(container.textContent).toContain("Unlock the primary laptop");
    fixture.api.mockResolvedValueOnce({ ...status, primary: "online", active: true, laptop: { state: "ready", active: 2 } });
    await click(button("Refresh"));
    expect(container.textContent).toContain("Running 2 · Queued 2");
  });

  it("shows the executor, pending approval, offline dependency and original start time for a recovery", async () => {
    fixture.api.mockResolvedValueOnce({ ...status, steps: [
      { id: "desk", executor: "laptop", kind: "turn", state: "approval", deadline: 1_800_000_000_000 },
      { id: "agy", executor: "second", kind: "agy", state: "offlineRequired", deadline: 1_800_000_100_000 },
      { id, executor: "main", kind: "helper", state: "uncertain", started: 1_790_000_000_000 },
    ] });
    await show();
    expect(container.textContent).toContain("Conversation · Primary laptop · Pending approval");
    expect(container.textContent).toContain("AGY · Second · Waiting for the primary laptop to go offline");
    expect(container.textContent).toContain("Background task · Main · Stop unconfirmed");
    expect(container.textContent).toContain("Started ");
    expect(container.textContent).toContain("Expires ");
    expect(button("Release this slot").disabled).toBe(true);
    await click(button("Refresh"));
    expect(container.textContent).not.toContain("Stop unconfirmed");
    expect(container.textContent).not.toContain("Background task");
  });

  it("shows recent VPS receipts next to the held task without assuming a missing result succeeded", async () => {
    fixture.api.mockResolvedValueOnce({ ...status, steps: [
      { id, executor: "laptop", kind: "turn", state: "uncertain", desktopActions: [
        { operation: "two", tool: "click", authorizedAt: 1_800_000_001_000, result: "unverified" },
        { operation: "one", tool: "type_text", authorizedAt: 1_800_000_000_000, result: "completed" },
      ] },
    ] });
    await show();
    const rows = [...container.querySelectorAll("li")].map(row => row.textContent);
    expect(rows[0]).toMatch(/VPS · click.*No result/);
    expect(rows[1]).toMatch(/VPS · type_text.*Completed/);
    expect(button("Release this slot").disabled).toBe(true);
  });

  it("keeps unconfigured installations entirely inactive", async () => {
    fixture.config.serverExecution = false;
    await show();
    expect(fixture.session).not.toHaveBeenCalled();
    expect(fixture.api).not.toHaveBeenCalled();
    expect(container.textContent).toBe("");
  });

  it.each([
    { kind: "loopback" }, { kind: "session", scopes: ["read"] },
    { kind: "session", scopes: ["admin"], cloudGuest: true },
    { kind: "session", scopes: ["admin"], team: { role: "owner" } },
  ])("hides controls outside a paired personal session (%j)", async session => {
    fixture.session.mockResolvedValue(session);
    await show();
    expect(fixture.api).not.toHaveBeenCalled();
    expect(container.textContent).toBe("");
  });

  it("requires owner confirmation from the server before displaying settings", async () => {
    fixture.api.mockRejectedValue({ status: 403 });
    await show();
    expect(fixture.api).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe("");
  });

  it("validates integer limits and saves the exact revision without changing any other settings", async () => {
    await show();
    expect(container.textContent).toContain("Waiting for primary laptop status");
    expect(container.textContent).toContain("Running 0 · Queued 2");
    expect(field("Notify after").value).toBe("15");
    expect(field("Extra time").value).toBe("5");
    expect(button("Save").disabled).toBe(true);
    for (const invalid of ["0", "30.5", "241", ""]) {
      await fill(field("Notify after"), invalid);
      expect(button("Save").disabled).toBe(true);
    }
    await fill(field("Notify after"), "21");
    await click(container.querySelector<HTMLButtonElement>('button[aria-label="Pause new server tasks"]')!);
    const policy = { ...status.policy, paused: true, approvalMinutes: 21 };
    fixture.api.mockResolvedValueOnce({ ...status, revision: 4, policy });
    await click(button("Save"));
    expect(fixture.api).toHaveBeenLastCalledWith("/api/execution", { method: "PUT", body: JSON.stringify({ revision: 3, policy }) });
    expect(field("Notify after").value).toBe("21");
    expect(container.textContent).toContain("Saved");
  });

  it("refreshes after a conflict and drops owner controls upon access loss", async () => {
    await show();
    await fill(field("Maximum run time"), "70");
    fixture.api.mockRejectedValueOnce({ status: 409 });
    await click(button("Save"));
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(fixture.api).toHaveBeenCalledTimes(2);
    fixture.api.mockResolvedValueOnce({ ...status, revision: 8, policy: { ...status.policy, executionMinutes: 99 } });
    await click(button("Refresh"));
    expect(field("Maximum run time").value).toBe("99");
    fixture.api.mockRejectedValueOnce({ status: 403 });
    await click(button("Refresh"));
    expect(container.textContent).toBe("");
  });

  it("only continues an acknowledged turn with the reviewed remaining work", async () => {
    fixture.api.mockResolvedValueOnce({ ...status, uncertain: [id], steps: [
      { id, kind: "turn", executor: "main", state: "uncertain", recoverableTurn: true },
    ] });
    await show();
    expect(container.querySelector("textarea")).toBeNull();
    await click(container.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
    const resume = button("Continue with these instructions");
    expect(resume.disabled).toBe(true);
    const note = container.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, "  Check the totals  ");
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(resume.disabled).toBe(false);
    fixture.api.mockResolvedValueOnce({ ...status, uncertain: [] });
    await click(resume);
    expect(fixture.api).toHaveBeenLastCalledWith("/api/execution/reconcile", {
      method: "POST", body: JSON.stringify({ id, confirmedStopped: true, remainingWork: "Check the totals" }),
    });
  });

  it("requires checking the exact stopped task before releasing a slot", async () => {
    fixture.api.mockResolvedValueOnce({ ...status, uncertain: [id, "another"] });
    await show();
    const buttons = [...container.querySelectorAll("button")].filter(b => b.textContent === "Release this slot");
    const release = buttons[0]!;
    expect(release.disabled).toBe(true);
    await click(container.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
    expect(release.disabled).toBe(false);
    expect(buttons[1]!.disabled).toBe(true);
    expect(fixture.api).toHaveBeenCalledTimes(1);
    fixture.api.mockResolvedValueOnce({ ...status, uncertain: [] });
    await click(release);
    expect(fixture.api).toHaveBeenLastCalledWith("/api/execution/reconcile", {
      method: "POST", body: JSON.stringify({ id, confirmedStopped: true }),
    });
    expect(container.textContent).not.toContain(id);
  });
});

function RoutineEditor({ existing }: { existing?: RoutineExecution }) {
  const execution = useRoutineExecution(fixture.config.serverExecution, existing);
  return createElement("div", null, execution.controls, createElement("output", { "data-valid": execution.valid }, JSON.stringify(execution.changes)));
}

it("inherits the server limits and sends only deliberate changes or an explicit reset", async () => {
  await act(async () => root.render(createElement(RoutineEditor, { existing: { graceMinutes: 10 } })));
  const output = container.querySelector("output")!;
  expect(output.textContent).toBe("{}");
  expect(field("Extra time").value).toBe("10");
  expect(field("Maximum queue wait").placeholder).toBe("Server default · 1440 min");
  expect(container.querySelectorAll('input[type="number"]')).toHaveLength(4);
  await fill(field("Maximum queue wait"), "20000");
  expect(output.dataset.valid).toBe("false");
  await fill(field("Maximum queue wait"), "120");
  expect(output.dataset.valid).toBe("true");
  expect(JSON.parse(output.textContent!)).toEqual({ execution: { graceMinutes: 10, queueMinutes: 120 } });
  await fill(field("Maximum queue wait"), "");
  expect(output.textContent).toBe("{}");
  await fill(field("Extra time"), "");
  expect(JSON.parse(output.textContent!)).toEqual({ execution: null });
});

it("loads owner history on demand and appends older dependencies", async () => {
  await show();
  const entry = { kind: "turn", ready: 123, started: 234, ended: 345, executor: "main", state: "completed" };
  fixture.api.mockResolvedValueOnce({ entries: [{ ...entry, id: "newer", handoff: {
    root: "initial", parent: "middle", assignment: "child", attempt: 2, activeMs: 55,
  } }], before: 7 });
  await click(button("History"));
  expect(fixture.api).toHaveBeenLastCalledWith("/api/execution/history");
  expect(container.textContent).toContain("initial → middle → child · #2 · 55 ms");
  fixture.api.mockResolvedValueOnce({ entries: [{ ...entry, id: "older" }] });
  await click(button("More"));
  expect(fixture.api).toHaveBeenLastCalledWith("/api/execution/history?before=7");
  expect(container.textContent).toContain("older");
  expect(container.textContent).toContain("newer");
  await click(button("History"));
  expect(container.textContent).not.toContain("older");
});

it("checks only a complete owner-selected public branch and keeps the existing recovery hold", async () => {
  await show();
  const turn = { id, kind: "turn", ready: 100, started: 123, executor: "laptop", state: "uncertain" };
  fixture.api.mockResolvedValueOnce({ entries: [{ ...turn, branchChecks: [] }] });
  await click(button("History"));
  await click(button("Check a public GitHub branch"));
  const check = () => button("Check on GitHub");
  const target = { repository: "example/project", branch: "release/1", expected: "a".repeat(40) };
  expect(check().disabled).toBe(true);
  await fill(field("Public repository"), target.repository);
  await fill(field("Branch"), "../invalid");
  await fill(field("Expected commit"), target.expected.toUpperCase());
  expect(check().disabled).toBe(true);
  await fill(field("Branch"), target.branch);
  expect(check().disabled).toBe(false);
  expect(fixture.api).toHaveBeenCalledTimes(2);
  const matched = { ...target, checkedAt: 200, observed: target.expected };
  fixture.api.mockResolvedValueOnce({ branchChecks: [matched] });
  await click(check());
  expect(fixture.api.mock.lastCall![0]).toBe("/api/execution/history");
  expect(fixture.api.mock.lastCall![1].method).toBe("POST");
  expect(JSON.parse(fixture.api.mock.lastCall![1].body)).toEqual({ action: "checkGitHubBranch", confirmed: true, id, ...target });
  expect(container.textContent).toContain("Branch matched");
  expect(button("Release this slot").disabled).toBe(true);
  fixture.api.mockResolvedValueOnce({ branchChecks: [
    { ...matched, observed: null }, { ...matched, observed: "b".repeat(40) }, matched,
  ] });
  await click(check());
  expect(container.textContent).toContain("Could not verify the branch");
  expect(container.textContent).toContain("Branch pointed to another commit");
  expect(container.textContent).toContain("b".repeat(40));
  fixture.api.mockResolvedValueOnce({ branchChecks: [{ ...matched, branch: "wrong" }] });
  await click(check());
  expect(container.textContent).toContain("Could not save the check");
  expect(container.textContent).not.toContain("wrong");
  fixture.api.mockRejectedValueOnce(new Error("private diagnostic"));
  await click(check());
  expect(container.textContent).toContain("Could not save the check");
  expect(container.textContent).not.toContain("private diagnostic");
  await click(button("Check a public GitHub branch"));
  expect(container.textContent).toContain("Could not save the check");
  expect(container.textContent).not.toContain("Could not verify the branch");
  expect(button("Release this slot").disabled).toBe(true);
  await click(button("History"));
  fixture.api.mockResolvedValueOnce({ entries: [turn] });
  await click(button("History"));
  expect(check()).toBeUndefined();
});

it("shows recent laptop VPS receipts in history after the step ends", async () => {
  await show();
  fixture.api.mockResolvedValueOnce({ entries: [{
    id, kind: "turn", ready: 100, started: 123, ended: 300, executor: "laptop", state: "failed",
    desktopActions: [
      { operation: "two", tool: "click", authorizedAt: 200, result: "unverified" },
      { operation: "one", tool: "type_text", authorizedAt: 150, result: "completed" },
    ],
  }] });
  await click(button("History"));
  const receipts = [...container.querySelectorAll("li li")].map(row => row.textContent);
  expect(receipts).toHaveLength(2);
  expect(receipts[0]).toMatch(/VPS · click.*No result/);
  expect(receipts[1]).toMatch(/VPS · type_text.*Completed/);
  expect(button("Release this slot").disabled).toBe(true);
});

it.each([401, 403])("clears all owner settings on branch check refusal (%i) despite a late refresh", async statusCode => {
  await show();
  const matched = { repository: "example/project", branch: "main", expected: "a".repeat(40), observed: "a".repeat(40), checkedAt: 200 };
  fixture.api.mockResolvedValueOnce({ entries: [{
    id, kind: "turn", ready: 100, started: 123, executor: "laptop", state: "uncertain", branchChecks: [matched],
  }] });
  await click(button("History"));
  expect(container.textContent).toContain("Branch matched");
  await click(button("Check a public GitHub branch"));
  let finish = () => {};
  fixture.api.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(status); }));
  await click(button("Refresh"));
  fixture.api.mockRejectedValueOnce({ status: statusCode });
  await click(button("Check on GitHub"));
  expect(container.textContent).toBe("");
  await act(async () => finish());
  expect(container.textContent).toBe("");
});

it("shows the revision separately from the deployment status and rejects unrelated responses", async () => {
  await show();
  const turn = { id, kind: "turn", ready: 100, started: 123, executor: "laptop", state: "uncertain", effectChecks: [] };
  fixture.api.mockResolvedValueOnce({ entries: [turn] });
  await click(button("History"));
  await click(button("Check an external result"));
  const select = container.querySelector("fieldset select") as HTMLSelectElement;
  expect(select.querySelector('option[value="receipt"]')).toBeNull();
  await act(async () => {
    select.value = "deployment";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const request = { kind: "deployment", repository: "owner/example", reference: "45", source: "main", target: "stage", expected: "a".repeat(40) };
  await fill(field("Public repository"), request.repository);
  await fill(field("Source branch"), request.source);
  await fill(field("Environment"), request.target);
  await fill(field("Expected commit"), request.expected);
  await fill(field("Number or run ID"), "01");
  expect(button("Check on GitHub").disabled).toBe(true);
  await fill(field("Number or run ID"), request.reference);
  const result = { request, checkedAt: 200, state: "success", observed: "b".repeat(40) };
  fixture.api.mockResolvedValueOnce({ effectChecks: [result] });
  await click(button("Check on GitHub"));
  expect(JSON.parse(fixture.api.mock.lastCall![1].body)).toEqual({ action: "checkGitHubResult", confirmed: true, id, request });
  expect(container.textContent).toContain("Deployment #45 · success");
  expect(container.textContent).toContain("Different revision");
  expect(button("Release this slot").disabled).toBe(true);
  fixture.api.mockResolvedValueOnce({ effectChecks: [{ ...result, request: { ...request, target: "production" } }] });
  await click(button("Check on GitHub"));
  expect(container.textContent).toContain("Could not verify and save");
  expect(container.textContent).not.toContain("production");
});

it("offers signed receipts only for configured categories and removes the envelope after a check", async () => {
  await show();
  const turn = { id, kind: "turn", ready: 100, started: 123, executor: "main", state: "completed", effectChecks: [], receiptKinds: ["message"] };
  fixture.api.mockResolvedValueOnce({ entries: [turn] });
  await click(button("History"));
  await click(button("Check an external result"));
  const select = container.querySelector("fieldset select") as HTMLSelectElement;
  await act(async () => {
    select.value = "receipt";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const evidence = { kind: "message", step: id, reference: "sent-1", revision: "v1", at: 150, account: "sender", recipient: "reader", destination: "mail", result: "confirmed" };
  const signed = JSON.stringify({ evidence, signature: "a".repeat(86) });
  const input = container.querySelector("textarea")!;
  const paste = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await paste(signed.replace("message", "application"));
  expect(button("Verify receipt").disabled).toBe(true);
  await paste(signed);
  fixture.api.mockResolvedValueOnce({ effectChecks: [{ evidence, checkedAt: 200, issuer: "a".repeat(64) }] });
  await click(button("Verify receipt"));
  expect(JSON.parse(fixture.api.mock.lastCall![1].body)).toEqual({ action: "verifyReceipt", confirmed: true, id, signed });
  expect(input.value).toBe("");
  expect(container.textContent).toContain("sender → reader");
});
