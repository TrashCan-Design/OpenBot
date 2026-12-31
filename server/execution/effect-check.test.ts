import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { createExecutionRoutes } from "../routes/execution.ts";
import type { RouteContext } from "../routes/table.ts";
import { ExecutionAdmission } from "./admission.ts";
import { ExecutionStore } from "./job-store.ts";
import { checkGitHubResult, trustedReceiptKinds, verifyReceipt } from "./effect-check.ts";

const target = {
  kind: "pull" as const, repository: "owner/repo", source: "work", target: "main", reference: "123", expected: "a".repeat(40),
};
const root = "https://api.github.com/repos/owner/repo";
const repo = { full_name: target.repository };
const item = {
  number: 123, url: root + "/pulls/123", state: "open", merged: false, merge_commit_sha: "b".repeat(40),
  head: { ref: "work", sha: target.expected, repo }, base: { ref: "main", sha: "c".repeat(40), repo },
};
const command = { action: "checkGitHubResult", id: "turn", confirmed: true, request: target };
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function fixture() {
  const store = new ExecutionStore(":memory:");
  const admission = new ExecutionAdmission(store);
  cleanups.push(() => admission.close());
  const access = { owner: true, enabled: true };
  const route = createExecutionRoutes(admission, () => access.owner, () => access.enabled);
  store.queue("turn", "turn", 10, 100);
  store.claimLaptop("turn", 20);
  store.finish("turn", "uncertain", 30);
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(item));
  vi.stubGlobal("fetch", fetcher);
  const send = async (body?: object, via = "bearer") => {
    const json = vi.fn();
    await route({
      path: "/api/execution/history", method: body ? "POST" : "GET", url: new URL("http://localhost/"),
      res: { setHeader: vi.fn() }, auth: { kind: "session", session: {}, via }, readBody: async () => body, json,
    } as unknown as RouteContext);
    return { status: json.mock.calls[0]![1], body: json.mock.calls[0]![2] };
  };
  return { store, fetcher, access, send };
}

it("checks the public PR identity, excludes test merges and preserves the hold", async () => {
  const { send, store, fetcher } = fixture();
  const open = await send(command);
  expect(open.status).toBe(200);
  expect(open.body.effectChecks).toEqual([{ request: target, checkedAt: expect.any(Number), observed: target.expected, state: "open" }]);
  expect(fetcher).toHaveBeenCalledWith(item.url, expect.objectContaining({ method: "GET", redirect: "error", credentials: "omit" }));
  fetcher.mockResolvedValueOnce(Response.json({ ...item, merged: true, state: "closed" }));
  const merged = await send(command);
  expect(merged.body.effectChecks[0]).toMatchObject({ state: "merged", merge: item.merge_commit_sha });
  for (const change of [
    { number: 10 }, { url: item.url + "0" }, { base: item.head },
    { head: { ...item.head, repo: { full_name: "fork/repo" } } },
    { state: "closed", merged: true, merge_commit_sha: null }, { body: "z".repeat(262144) },
  ]) {
    fetcher.mockResolvedValueOnce(Response.json({ ...item, ...change }));
    expect((await send(command)).body.effectChecks[0]).toMatchObject({ state: "unknown", observed: null });
  }
  expect(store.history().entries[0]?.effectChecks).toHaveLength(5);
  expect(store.uncertain()).toEqual(["turn"]);
});

it("checks deployment and status separately without following service-provided URLs", async () => {
  const { fetcher } = fixture();
  const request = { ...target, kind: "deployment" as const, target: "stage" };
  const url = root + "/deployments/123";
  const deployment = { id: 123, environment: "stage", url, ref: target.source, sha: "b".repeat(40), statuses_url: "https://untrusted.invalid" };
  const status = { environment: "stage", deployment_url: url, state: "success" };
  for (const change of [{}, { state: "pending" }, { state: "failure" }, { environment: "prod" }, { deployment_url: url + "4" }]) {
    fetcher.mockResolvedValueOnce(Response.json(deployment)).mockResolvedValueOnce(Response.json([{ ...status, ...change }]));
    const result = await checkGitHubResult(request);
    expect(fetcher.mock.calls.at(-1)?.[0]).toBe(url + "/statuses?per_page=1");
    expect(result.state).toBe(change.environment || change.deployment_url ? "unknown" : change.state ?? "success");
    if (result.state !== "unknown") expect(result.observed).toBe(deployment.sha);
  }
  fetcher.mockResolvedValueOnce(Response.json({ ...deployment, environment: "other" }));
  expect((await checkGitHubResult(request)).state).toBe("unknown");
  expect(fetcher).toHaveBeenCalledTimes(11);
});

it("requires the workflow path, repository and revision and keeps incomplete runs distinct", async () => {
  const { fetcher } = fixture();
  const request = { ...target, kind: "workflow" as const, target: ".github/workflows/build.yml" };
  const run = {
    id: 123, url: root + "/actions/runs/123", head_branch: "work", head_sha: target.expected, path: request.target,
    repository: repo, head_repository: repo, status: "completed", conclusion: "success",
  };
  for (const [patch, state] of [
    [{}, "success"], [{ status: "in_progress", conclusion: null }, "in_progress"],
    [{ path: "other" }, "unknown"], [{ status: "in_progress" }, "unknown"], [{ head_sha: "bad" }, "unknown"],
  ] as const) {
    fetcher.mockResolvedValueOnce(Response.json({ ...run, ...patch }));
    expect((await checkGitHubResult(request)).state).toBe(state);
  }
});

it("guards checks before lookup and before saving without automatically retrying", async () => {
  const { send, access, fetcher, store } = fixture();
  for (const patch of [{ source: "../x" }, { repository: "a/a?token" }, { target: "a/../b" }, { reference: "01" }, { url: root }]) {
    expect((await send({ ...command, request: { ...target, ...patch } })).status).toBe(400);
  }
  expect((await send({ ...command, confirmed: false })).status).toBe(400);
  expect((await send(command, "ticket")).status).toBe(403);
  expect(fetcher).not.toHaveBeenCalled();
  fetcher.mockImplementationOnce(async () => { access.owner = false; return Response.json(item); });
  expect((await send(command)).status).toBe(403);
  access.owner = true;
  fetcher.mockImplementationOnce(async () => { access.enabled = false; return Response.json(item); });
  expect((await send(command)).status).toBe(503);
  expect(store.history().entries[0]?.effectChecks).toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

const message = {
  kind: "message", reference: "sent-4", destination: "mail", account: "sender", recipient: "reader", revision: "rev1",
  step: "turn", at: 25, result: "confirmed",
};
function source() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const signed = (evidence: object) => {
    const bytes = Buffer.from("OpenBot receipt v1\n" + JSON.stringify(evidence, Object.keys(evidence).sort()));
    const signature = sign(null, bytes, privateKey).toString("base64url");
    return JSON.stringify({ evidence, signature });
  };
  return { signed, key };
}

it("binds signed results to the configured issuer, category, step, timestamp and exact content", async () => {
  const { send, store, fetcher } = fixture();
  const { signed, key } = source();
  const check = (value: string) => send({ id: "turn", action: "verifyReceipt", signed: value, confirmed: true });
  vi.stubEnv("OPENBOT_RECEIPT_MESSAGE_KEY", key);
  vi.stubEnv("OPENBOT_RECEIPT_APPLICATION_KEY", source().key);
  expect((await send()).body.entries[0].receiptKinds).toContain("message");
  expect((await check(signed(message))).body.effectChecks[0]).toMatchObject({ evidence: message, issuer: expect.any(String) });
  for (const invalid of [
    signed(message).replace("reader", "other"), signed({ ...message, step: "other" }), signed({ ...message, kind: "application" }),
    signed({ ...message, at: Date.now() + 100000 }), signed({ ...message, token: "private" }), source().signed(message),
  ]) expect((await check(invalid)).status).toBe(400);
  expect((await check(signed({ ...message, at: 19 }))).status).toBe(409);
  vi.stubEnv("OPENBOT_RECEIPT_MESSAGE_KEY", "not-a-key");
  expect(trustedReceiptKinds()).not.toContain("message");
  expect((await check(signed(message))).status).toBe(400);
  const page = store.history();
  expect(page.entries[0]!.effectChecks).toHaveLength(1);
  expect(JSON.stringify(page)).not.toContain("signature");
  expect(fetcher).not.toHaveBeenCalled();
  expect(store.uncertain()).toEqual(["turn"]);
});

it("accepts application and host-specific receipts without upgrading an interrupted install", () => {
  const { signed, key } = source();
  vi.stubEnv("OPENBOT_RECEIPT_APPLICATION_KEY", key);
  const application = { ...message, kind: "application", recipient: "posting-1" };
  expect(verifyReceipt("turn", signed(application))?.evidence).toEqual(application);
  for (const kind of ["build", "command", "install"]) {
    vi.stubEnv("OPENBOT_RECEIPT_" + kind.toUpperCase() + "_KEY", key);
    const fact = {
      kind, step: "turn", reference: "run-1", revision: "v1", at: 30, result: "unknown",
      machine: "pc", directory: "/work", operation: "package", exit: null, artifacts: ["name"], postcondition: "unchecked",
    };
    expect(verifyReceipt("turn", signed(fact))?.evidence).toEqual(fact);
    expect(verifyReceipt("turn", signed({ ...fact, result: "confirmed" }))).toBeUndefined();
    expect(verifyReceipt("turn", signed({ ...fact, result: "confirmed", exit: 0 }))?.evidence.result).toBe("confirmed");
  }
});
