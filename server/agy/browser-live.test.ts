import { expect, it, vi } from "vitest";
import { liveAction, liveBrowser } from "./browser-live.ts";
import type { WorkerVps } from "../execution/worker-vps.ts";

const url = "https://careers.example/jobs/42";
const plan = liveBrowser.parse({
  type: "live-browser", alias: "shared", profile: "work", container: "b".repeat(64), url,
  pages: [url + "/review"], service: "job", advance: ["Continue"], submit: ["Apply", "Submit application"],
  confirmation: ["Application received for #42"], fields: [
    { labels: ["Full name", "Name"], value: "Sam" }, { labels: ["City"], value: "London" },
  ],
});
const text = (label: string) => ({ role: "AXStaticText", label, in_web_content: true });
const button = (label: string, element_token: string) => ({ ...text(label), role: "AXButton", element_token });
const entry = (label: string, element_token: string, value = "") => ({ ...text(label), role: "AXTextField", element_token, value });
const receipt = text(plan.confirmation[0]!);
function fixture(screens: unknown[][], failClick = false) {
  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  const close = vi.fn(), prepare = vi.fn();
  const desktop: WorkerVps = {
    container: plan.container, close, uncertain: () => false, foreground: async () => true,
    uploadPath: async name => "/home/cua/OpenBot-uploads/" + name,
    fileDialog: async () => ({ window_id: 44, pid: 30 }),
    async rpc(frame) {
      const params = (frame as { params: typeof calls[number] }).params;
      calls.push(params);
      if (params.name === "get_window_state") {
        expect(params.arguments.include_screenshot).toBe(false);
        const elements = screens.shift();
        if (!elements) throw new Error("No further observation");
        return { structuredContent: { ...params.arguments, window_title: "Job 42 - qutebrowser", elements }, content: [] };
      }
      if (params.name === "click" && failClick) throw new Error("Lost response");
      return { content: [{ type: "text", text: "Use this bot's qutebrowser window_id 41 (PID 30)." }] };
    },
  };
  const invoke = (run: boolean, config = plan) => liveAction(async () => desktop, config, "bot", "Sam account", "Job 42",
    run, () => true, new AbortController().signal, prepare);
  return { invoke, close, prepare, desktop, calls, inputs: () => calls.filter(c => ["click", "type_text", "press_key"].includes(c.name)).map(c => c.arguments) };
}
const page = (...rows: unknown[]) => [{ role: "AXWebArea", value: url, depth: 0 }, text("Job 42"), text("Sam account"), ...rows];
const empty = { ...plan, fields: [] };

it("resolves changing roles, labels, tokens and order, then independently confirms a receipt", async () => {
  const review = page(button("Submit application", "go"));
  review[0] = { role: "document web", value: plan.pages[0], depth: 0 };
  const session = fixture([
    page(entry("Name *", "name"), entry("City", "stale")),
    page(entry("City", "fresh"), entry("Name", "n2", "Sam"), button("Continue", "early")),
    page(entry("City", "city2", "London"), entry("Name", "n3", "Sam"), button("Continue", "next")),
    review, page(receipt),
  ]);
  await session.invoke(true);
  expect(session.inputs().map(c => [c.element_token, c.text])).toEqual([["name", "Sam"], ["fresh", "London"], ["next", undefined], ["go", undefined]]);
  expect(session.prepare).toHaveBeenCalledTimes(1);
  await expect(session.invoke(false)).resolves.toMatch(/^[a-f0-9]{64}$/);
  expect(session.close).toHaveBeenCalledTimes(2);
  expect(session.inputs()).toHaveLength(4);
});

it("navigates only from the native command entry and reads back its literal contents", async () => {
  const native = (value: string) => ({ ...entry("Command", "native", value), in_web_content: false });
  const session = fixture([[], [], [native(":")], [native(":open -t " + url)], page(button("Apply", "go"))]);
  await session.invoke(true, empty);
  expect(session.inputs().map(c => c.key ?? c.text ?? c.element_token)).toEqual(["Escape", "colon", "open -t " + url, "Return", "go"]);
});

it("binds the reviewed upload to the browser's modal and checks its name on return", async () => {
  const dialog = (path: string) => [{ ...entry("File name:", "picker", path), in_web_content: false }];
  const session = fixture([page(button("Resume", "file")), dialog(""), dialog(""), dialog("/home/cua/OpenBot-uploads/CV.pdf"),
    page(text("CV.pdf"), button("Apply", "send"))]);
  await session.invoke(true, { ...empty, uploads: [{ name: "CV.pdf", labels: ["Resume"], sha256: "a".repeat(64) }] });
  expect(session.inputs().map(c => c.window_id)).toEqual([41, 44, 44, 44, 41]);
});

it.each([
  [page(text("Complete CAPTCHA"), button("Apply", "go"))],
  [page(button("Apply", "a"), button("Apply", "b"))],
  [page(receipt, button("Apply", "go"))],
  [page(entry("Name", "user", "Other"), button("Apply", "go"))],
])("stops for challenge, ambiguity, prior receipt or conflicting data", async screen => {
  const session = fixture([screen]);
  await expect(session.invoke(true, screen.some(e => (e as {role:string}).role === "AXTextField") ? plan : empty)).rejects.toThrow();
  expect(session.inputs()).toEqual([]);
  expect(session.close).toHaveBeenCalledOnce();
});

it("does not replay a click or accept a receipt echoed by a field", async () => {
  const session = fixture([page(button("Apply", "go")), page(entry("Message", "e", receipt.label))], true);
  await expect(session.invoke(true, empty)).rejects.toThrow("Lost response");
  await expect(session.invoke(false, empty)).rejects.toThrow();
  expect(session.inputs()).toHaveLength(1);
});

it("does not allow cross-origin pages, challenge secrets, guest profiles or unreviewed submissions", () => {
  for (const override of [{ pages: ["https://other.example"] }, { fields: [{ labels: ["Password"], value: "a" }] },
    { profile: "guest" }, { advance: ["Submit form"] }, { url: url + ";;quit" }]) {
    expect(liveBrowser.safeParse({ ...plan, ...override }).success).toBe(false);
  }
});

it("reads the assigned window before restoring focus, then resolves the new controls", async () => {
  const session = fixture([page(button("Apply", "old")), page(button("Apply", "fresh"))]);
  session.desktop.foreground = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  await session.invoke(true, empty);
  expect(session.calls.map(c => c.name).slice(2, 5)).toEqual(["get_window_state", "bring_to_front", "get_window_state"]);
  expect(session.inputs()[0]!.element_token).toBe("fresh");
});

it("matches common field purposes on unfamiliar sites without recorded selectors", () => {
  const draft = liveBrowser.parse({ ...empty, fields: [{ purpose: "firstName", value: "Sam" }] });
  expect(draft.fields[0]!.labels).toContain("Given name");
  expect(liveBrowser.safeParse({ ...empty, url: "invalid" }).success).toBe(false);
});
