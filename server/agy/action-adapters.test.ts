import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { approvedActions, type Action } from "./actions.ts";
import type { WorkerVps } from "../execution/worker-vps.ts";

const posixTest = it.runIf(typeof process.getuid === "function");
const jobId = "a".repeat(64), botId = randomUUID();
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const folders: string[] = [];
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "approved-"));
  folders.push(directory);
  const actions = approvedActions(directory, process.getuid!());
  const save = (extension: string, value: string) => {
    writeFileSync(join(directory, "demo." + extension), value, { mode: 0o700 });
    return digest(value);
  };
  const plan = (kind: Action["kind"], adapter: unknown, targetId = "recipient", accountId = "owner") => {
    const scope = { kind, accountId, targetId, precondition: "approved draft" };
    const revision = save("json", JSON.stringify({ ...scope, botId, adapter }));
    const action = { kind, profile: "demo", revision };
    return { action, scope, run: () => actions.invoke("run", action, botId, jobId), verify: () => actions.invoke("verify", action, botId, jobId) };
  };
  save("token", "fixture");
  return { actions, directory, plan, save };
}
afterEach(() => {
  vi.unstubAllGlobals();
  for (const directory of folders.splice(0)) rmSync(directory, { recursive: true, force: true });
});

posixTest.each(["application", "deploy"] as const)("pins a %s endpoint and independently checks its exact receipt", async kind => {
  const { plan, actions } = fixture();
  const adapter = { type: "webhook", submit: "https://jobs.example/send", status: "https://jobs.example/results/", payload: { data: "approved" } };
  const { run, verify, scope, action } = plan(kind, adapter);
  const identity = { ...scope, revision: action.revision, jobId };
  const success = { ...identity, state: "confirmed", receiptId: "accepted" };
  const http = vi.fn().mockResolvedValueOnce(new Response(null, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ ...success, accountId: "other" })).mockResolvedValueOnce(Response.json(success));
  vi.stubGlobal("fetch", http);
  expect(() => actions.resolve({ ...action, kind: "command" }, botId)).toThrow();
  await run();
  expect(JSON.parse(http.mock.calls[0]![1].body)).toEqual({ ...identity, payload: adapter.payload });
  await expect(verify()).rejects.toThrow();
  expect(await verify()).toEqual({ state: "confirmed", receiptId: "accepted" });
  expect(http.mock.calls.map(([url, options]) => [url, options.method])).toEqual([
    [adapter.submit, "POST"], [adapter.status + jobId, "GET"], [adapter.status + jobId, "GET"],
  ]);
  await expect(plan(kind, { ...adapter, status: "https://other.example/" }).run()).rejects.toThrow();
});

posixTest("allows a pinned command on just its enrolled host and checks a job-specific artifact", async () => {
  const { plan, save, directory } = fixture();
  const program = save("program", '#!/bin/sh\numask 077\nprintf "%s" "$1" > "$OPENBOT_RESULT"\nchmod 600 "$OPENBOT_RESULT"\n');
  const uid = process.getuid!();
  const adapter = { type: "command", program, host: hostname(), uid, args: ["a b"], cwd: directory, resultDir: directory, resultSha256: digest("a b") };
  await expect(plan("command", adapter, "other", String(uid)).run()).rejects.toThrow();
  const task = plan("command", adapter, hostname(), String(uid));
  await expect(task.verify()).rejects.toThrow();
  await task.run();
  expect(await task.verify()).toEqual({ state: "confirmed", receiptId: jobId });
  await expect(task.run()).rejects.toThrow();
  writeFileSync(join(directory, jobId), "changed");
  await expect(task.verify()).rejects.toThrow();
  save("program", "changed");
  await expect(task.run()).rejects.toThrow();
});

posixTest("requires a matching successful GitHub Actions run and refuses a changed branch", async () => {
  const { plan } = fixture();
  const head = "a".repeat(40), repo = "owner/repo";
  const task = plan("deploy", { type: "github", operation: { kind: "deploy", workflow: "release.yml", branch: "main", head } }, repo);
  let state = "in_progress", current = head;
  const http = vi.fn(async (url: string, options: RequestInit) => {
    if (url.endsWith("/user")) return Response.json({ login: "owner" });
    if (url.endsWith("/heads/main")) return Response.json({ ref: "refs/heads/main", object: { type: "commit", sha: current } });
    if (url.endsWith("/dispatches") && options.method === "POST") return new Response(null, { status: 204 });
    return Response.json({ workflow_runs: [{ id: 12, repository: { full_name: repo }, event: "workflow_dispatch",
      display_title: "OpenBot " + jobId, head_sha: head, head_branch: "main", status: state, conclusion: state === "completed" ? "success" : null }] });
  });
  vi.stubGlobal("fetch", http);
  await task.run();
  expect(JSON.parse(String(http.mock.calls[2]![1].body))).toEqual({ ref: "main", inputs: { openbot_job: jobId, openbot_sha: head } });
  await expect(task.verify()).rejects.toThrow();
  state = "completed";
  expect(await task.verify()).toEqual({ state: "confirmed", receiptId: "12" });
  current = "b".repeat(40);
  await expect(task.run()).rejects.toThrow();
  expect(http.mock.calls.filter(([, options]) => options.method === "POST")).toHaveLength(1);
});

posixTest.each([["job", "career.example"], ["email", "mail.example"], ["linkedin", "www.linkedin.com"], ["whatsapp", "web.whatsapp.com"]])(
  "checks each approved %s screen before input and reads a separate receipt", async (service, host) => {
    const { actions, plan } = fixture();
    const container = "c".repeat(64);
    const adapter = { type: "browser", service, url: "https://" + host + "/draft", alias: "shared", profile: "work", container,
      steps: [{ title: "Draft", image: digest("reviewed"), input: { x: 42, y: 10 } }], confirmationTitle: "Sent", confirmation: digest("done") };
    const { action } = plan(service === "job" ? "application" : "message", adapter);
    let screen = "changed";
    const calls: string[] = [];
    const connect = vi.fn(async (): Promise<WorkerVps> => ({
      container, close() {}, uncertain: () => false,
      async rpc(frame) {
        const { name, arguments: args } = (frame as { params: { name: string; arguments: Record<string, unknown> } }).params;
        calls.push(name);
        if (name === "get_window_state") return { content: [{ type: "image", data: Buffer.from(screen).toString("base64") }] };
        if (name === "click") {
          expect(args).toEqual({ window_id: 41, pid: 30, x: 42, y: 10, delivery_mode: "foreground" });
          screen = "done";
        }
        return { content: [{ type: "text", text: "window_id 41 (PID 30)" }] };
      },
    }));
    const invoke = (mode: "run" | "verify") => actions.invoke(mode, action, botId, jobId, undefined, connect);
    await expect(invoke("run")).rejects.toThrow();
    expect(calls).not.toContain("click");
    screen = "reviewed";
    await expect(invoke("verify")).rejects.toThrow();
    await invoke("run");
    expect(await invoke("verify")).toEqual({ state: "confirmed", receiptId: digest("done") });
    expect(calls.filter(name => name === "click")).toHaveLength(1);
    expect(calls.slice(-7)).toEqual(["get_window_state", "verify_visible_page", "click", "open_bot_browser", "open_bot_browser", "get_window_state", "verify_visible_page"]);
  });

posixTest("submits provider field names and independently checks a job portal's application status", async () => {
  const { plan } = fixture();
  const http = vi.fn().mockResolvedValueOnce(new Response(null, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ data: { role: 42, key: jobId, applicant: "owner", state: "draft", id: 7 } }))
    .mockResolvedValueOnce(Response.json({ data: { role: 42, key: jobId, applicant: "owner", state: "submitted", id: 7 } }));
  vi.stubGlobal("fetch", http);
  const task = plan("application", {
    type: "application-api", submit: "https://ats.example/apply", status: "https://ats.example/by-key/",
    fields: { account: "candidate", position: "opening", reference: "key" }, payload: { resume_id: 17 },
    receipt: { position: "data.role", reference: "data.key", account: "data.applicant", id: "data.id", state: "data.state", submitted: "submitted" },
  }, "42");
  await task.run();
  expect(JSON.parse(http.mock.calls[0]![1].body)).toEqual({ opening: "42", candidate: "owner", key: jobId, resume_id: 17 });
  await expect(task.verify()).rejects.toThrow();
  expect(await task.verify()).toEqual({ state: "confirmed", receiptId: "7" });
});

posixTest.each(["repository", "commit", "push", "pull_request", "merge"] as const)("reads back a GitHub %s operation from the approved repository", async kind => {
  const { plan } = fixture();
  const repo = "owner/demo", branch = "feature", head = "1".repeat(40), next = "2".repeat(40), baseHead = "3".repeat(40);
  const pull = { branch, head, base: "main", baseHead };
  const previousBlob = "4".repeat(40);
  const operation = {
    repository: { private: true },
    commit: { branch, head, previousBlob, path: "draft.txt", message: "Update", text: "Reviewed" },
    push: { branch, head, commit: next },
    pull_request: { ...pull, title: "Update", body: "Approved" },
    merge: { ...pull, number: 18 },
  }[kind];
  const task = plan(kind, { type: "github", operation: { kind, ...operation } }, repo);
  let posted = false;
  const item = { number: 18, head: { ref: branch, sha: head, repo: { full_name: repo } },
    base: { ref: "main", sha: baseHead, repo: { full_name: repo } }, body: "Approved\n\n<!-- OpenBot " + jobId + " -->", state: "open" };
  const http = vi.fn(async (url: string, options: RequestInit) => {
    if (options.method !== "GET") {
      expect(posted).toBe(false);
      posted = true;
      if (kind === "push") expect(JSON.parse(String(options.body))).toEqual({ force: false, sha: next });
      return new Response(null, { status: 204 });
    }
    if (url.endsWith("/user")) return Response.json({ login: "owner" });
    if (url.endsWith("/" + repo)) return Response.json({ id: 7, full_name: repo, private: true, description: "OpenBot " + jobId });
    if (url.includes("/git/ref/heads/")) {
      const base = url.endsWith("/main");
      const changed = posted && (kind === "commit" || kind === "push");
      return Response.json({ ref: "refs/heads/" + (base ? "main" : branch), object: { type: "commit", sha: base ? baseHead : changed ? next : head } });
    }
    if (url.includes("/contents/")) return Response.json({ sha: posted ? createHash("sha1").update("blob 8\0Reviewed").digest("hex") : previousBlob });
    if (url.includes("/commits/")) return Response.json({ parents: [{ sha: head }], commit: { message: "Update\n\nOpenBot " + jobId } });
    if (url.includes("/pulls?")) return Response.json([item]);
    return Response.json({ ...item, merged: posted, merge_commit_sha: next });
  });
  vi.stubGlobal("fetch", http);
  await task.run();
  expect(posted).toBe(true);
  expect(await task.verify()).toMatchObject({ state: "confirmed" });
});

posixTest("separates a remote command from deployment permission and rejects another host's completion", async () => {
  const { plan, actions } = fixture();
  const adapter = { type: "host-api", jobs: "https://worker.example/jobs/", program: "test", sha256: "b".repeat(64), args: ["suite"], resultSha256: digest("pass") };
  const task = plan("command", adapter, "build-host", "builder");
  const { action, scope } = task;
  expect(() => actions.resolve({ ...action, kind: "deploy" }, botId)).toThrow();
  const proof = { ...scope, revision: action.revision, jobId, state: "completed", exitCode: 0,
    program: adapter.program, sha256: adapter.sha256, resultSha256: adapter.resultSha256 };
  const http = vi.fn().mockResolvedValueOnce(new Response(null, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ ...proof, targetId: "other" })).mockResolvedValueOnce(Response.json(proof));
  vi.stubGlobal("fetch", http);
  await task.run();
  await expect(task.verify()).rejects.toThrow();
  expect(await task.verify()).toEqual({ state: "confirmed", receiptId: jobId });
  expect(http.mock.calls.map(x => x[1].method)).toEqual(["POST", "GET", "GET"]);
});
