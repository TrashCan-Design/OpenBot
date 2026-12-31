import { expect, it } from "vitest";
import { launchOwnHomeFixture } from "../../scripts/testing/own-home-fixture.ts";
import { DEFAULT_EXECUTION_POLICY } from "../../shared/execution-policy.ts";
import { hostTimeout } from "../testing/host-timeout.ts";

it.skipIf(process.platform !== "linux")("a paired owner controls the server queue independently from the desktop", async () => {
  const fixture = await launchOwnHomeFixture();
  try {
    const { as: request, base } = await fixture.addServer("Main", { OPENBOT_MAX_CONCURRENT_TURNS: "1" });
    const status = async () => (await request("GET", "/api/execution")).body;
    expect((await fetch(base + "/api/execution")).status).toBe(403);
    const poll = { timeout: hostTimeout(30_000), interval: 200 };
    await expect.poll(status, poll).toMatchObject({ revision: 1, policy: DEFAULT_EXECUTION_POLICY, queued: 0, active: false });
    const policy = { ...DEFAULT_EXECUTION_POLICY, paused: true, graceMinutes: 6 };
    const update = (revision: number, paused: boolean) => request("PUT", "/api/execution", { revision, policy: { ...policy, paused } });
    expect((await update(1, true)).status).toBe(200);
    expect((await update(1, false)).status).toBe(409);
    expect((await request("PUT", "/api/execution", { revision: 2, policy: { ...policy, graceMinutes: 0 } })).status).toBe(400);
    expect((await request("POST", "/api/execution/reconcile", { confirmedStopped: false })).status).toBe(400);
    const created = await request("POST", "/api/bots", { name: "Queue test", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } });
    const { id, threadId } = created.body.bot;
    const execution = { queueMinutes: 10, graceMinutes: 7, approvalMinutes: 8, retentionMinutes: 15 };
    const made = await request("POST", "/api/routines", {
      botId: id, name: "Test limits", prompt: "Hello", enabled: false,
      schedule: { type: "daily", time: "10:00", weekdays: [1] }, execution, timeoutMinutes: 15,
    });
    expect(made.body.routine).toMatchObject({ execution, timeoutMinutes: 15 });
    const path = "/api/routines/" + made.body.routine.id;
    expect((await request("PATCH", path, { name: "Test updates" })).body.routine.execution).toEqual(execution);
    expect((await request("PATCH", path, { execution: null })).body.routine.execution).toBeUndefined();
    expect((await request("POST", "/api/bots/" + id + "/messages", { text: "Hello from the queue", threadId })).status).toBe(202);
    await expect.poll(status, poll).toMatchObject({ queued: 1, active: false });
    const { steps } = await status();
    expect(steps).toEqual([{ id: expect.any(String), kind: "turn", state: "paused", executor: "main", deadline: expect.any(Number) }]);
    expect(JSON.stringify(steps)).not.toContain(threadId);
    expect((await request("GET", "/api/execution?links=1")).body.steps).toMatchObject([{ threadId }]);
    expect((await fetch(base + "/api/execution/history")).status).toBe(403);
    expect((await request("GET", "/api/execution/history?before=-1")).status).toBe(400);
    const history = (await request("GET", "/api/execution/history")).body;
    expect(history.entries).toContainEqual(expect.objectContaining({ id: steps[0].id, state: "queued" }));
    expect(JSON.stringify(history)).not.toContain(threadId);
    expect((await request("GET", "/api/execution/history?links=1")).body.entries).toContainEqual(expect.objectContaining({ threadId }));
    const check = { action: "checkGitHubBranch", id: steps[0].id, confirmed: true,
      repository: "tester/example", branch: "main", expected: "a".repeat(40) };
    expect((await fetch(base + "/api/execution/history", { method: "POST", body: JSON.stringify(check) })).status).toBe(403);
    expect((await request("POST", "/api/execution/history", { ...check, confirmed: false })).status).toBe(400);
    expect((await request("POST", "/api/execution/history", check)).status).toBe(409);
    const transcript = async () => (await request("GET", "/api/threads/" + threadId + "/messages?limit=20")).body.messages;
    expect(JSON.stringify(await transcript())).not.toContain("hello from fake claude");
    expect((await update(2, false)).status).toBe(200);
    await expect.poll(async () => JSON.stringify(await transcript()), poll).toContain("hello from fake claude");
    await expect.poll(status, poll).toMatchObject({ revision: 3, queued: 0, active: false, uncertain: [] });
    expect((await request("GET", "/api/execution/history")).body.entries).toContainEqual(
      expect.objectContaining({ id: check.id, state: "completed", branchChecks: [] }));
    const offline = await request("POST", "/api/execution/history", check);
    expect(offline.status).toBe(200);
    expect(offline.body.branchChecks).toEqual([{
      repository: check.repository, branch: check.branch, expected: check.expected,
      observed: null, checkedAt: expect.any(Number),
    }]);
    const deployment = { action: "checkGitHubResult", id: check.id, confirmed: true, request: {
      kind: "deployment", reference: "15", repository: check.repository, source: check.branch, target: "test", expected: check.expected,
    } };
    const checked = await request("POST", "/api/execution/history", deployment);
    expect(checked.status).toBe(200);
    expect(checked.body.effectChecks).toEqual([{ request: deployment.request, checkedAt: expect.any(Number), state: "unknown", observed: null }]);
    const refreshed = await request("GET", "/api/execution/history");
    expect(refreshed.body.entries).toContainEqual(
      expect.objectContaining({ id: check.id, state: "completed", branchChecks: offline.body.branchChecks, effectChecks: checked.body.effectChecks }));
    expect(JSON.stringify(refreshed.body)).not.toContain(threadId);
  } finally {
    await fixture.close();
  }
}, hostTimeout(150_000));
