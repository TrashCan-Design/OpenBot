import { afterEach, expect, it, vi } from "vitest";
import { createExecutionRoutes } from "../routes/execution.ts";
import type { RouteContext } from "../routes/table.ts";
import { ExecutionAdmission } from "./admission.ts";
import { ExecutionStore } from "./job-store.ts";

const input = {
  action: "checkGitHubBranch", confirmed: true, id: "turn", repository: "Tester/Example",
  branch: "release/1.2", expected: "a".repeat(40),
};
const remote = (sha = input.expected) => ({
  ref: "refs/heads/release/1.2",
  object: { type: "commit", sha, url: "https://api.github.com/repos/tester/example/git/commits/" + sha },
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
  vi.unstubAllGlobals();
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
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(remote()));
  vi.stubGlobal("fetch", fetcher);
  const send = async (body: object = input, via = "bearer") => {
    const json = vi.fn();
    await route({
      path: "/api/execution/history", method: "POST", res: { setHeader: vi.fn() },
      auth: { kind: "session", session: {}, via }, readBody: async () => body, json,
    } as unknown as RouteContext);
    return { status: json.mock.calls[0]![1], checks: json.mock.calls[0]![2].branchChecks };
  };
  return { store, fetcher, access, send };
}

it("checks the requested public ref without credentials and leaves the original hold unchanged", async () => {
  const { send, store, fetcher } = fixture();
  const outcome = await send();
  expect(outcome.status).toBe(200);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledWith("https://api.github.com/repos/Tester/Example/git/ref/heads/release/1.2", {
    method: "GET", credentials: "omit", redirect: "error", cache: "no-store", signal: expect.any(AbortSignal),
    headers: { Accept: "application/vnd.github+json", "User-Agent": "OpenBot" },
  });
  expect(outcome.checks).toEqual([{ repository: input.repository, branch: input.branch, expected: input.expected,
    observed: input.expected, checkedAt: expect.any(Number) }]);
  const different = "b".repeat(40);
  fetcher.mockResolvedValueOnce(Response.json(remote(different)));
  expect((await send()).checks[0].observed).toBe(different);
  expect(store.history().entries[0]!.branchChecks).toHaveLength(2);
  expect(store.uncertain()).toEqual(["turn"]);
});

it("keeps missing, mismatched, oversized and unreachable responses inconclusive", async () => {
  const { send, store, fetcher } = fixture();
  const ref = remote();
  for (const response of [
    new Response(null, { status: 404 }), new Response(null, { status: 429 }),
    Response.json({ ...ref, ref: "refs/heads/other" }),
    Response.json({ ...ref, object: { ...ref.object, type: "tag" } }),
    Response.json({ ...ref, object: { ...ref.object, url: ref.object.url.replace("tester", "different") } }),
    Response.json({ ...ref, extra: "x".repeat(16_384) }), new Response("invalid"),
  ]) {
    fetcher.mockResolvedValueOnce(response);
    expect((await send()).checks[0].observed).toBeNull();
  }
  fetcher.mockRejectedValueOnce(new Error("private diagnostic"));
  const result = await send();
  expect(result.checks).toHaveLength(5);
  expect(JSON.stringify(result)).not.toContain("diagnostic");
  expect(store.uncertain()).toEqual(["turn"]);
});

it("rejects unconfirmed, malformed, ineligible and unauthorized checks before any request", async () => {
  const { send, store, fetcher, access } = fixture();
  for (const patch of [
    { confirmed: false }, { repository: "org/.." }, { repository: "org/private?token=123" },
    { branch: "release/../other" }, { branch: "feat/%2f" }, { branch: ".git" }, { branch: "main#other" },
    { expected: "abc" }, { observed: input.expected }, { url: "https://example.invalid/" },
  ]) expect((await send({ ...input, ...patch })).status).toBe(400);
  store.queue("pending", "turn", 10, 100);
  for (const id of ["pending", "missing"]) expect((await send({ ...input, id })).status).toBe(409);
  expect((await send(input, "ticket")).status).toBe(403);
  access.enabled = false;
  expect((await send()).status).toBe(503);
  access.enabled = true;
  access.owner = false;
  expect((await send()).status).toBe(403);
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([["owner", 403], ["enabled", 503]] as const)("discards a late response when %s is revoked and allows a subsequent check", async (key, status) => {
  const { send, store, fetcher, access } = fixture();
  let reply!: (value: Response) => void;
  fetcher.mockReturnValueOnce(new Promise<Response>(resolve => { reply = resolve; }));
  const first = send();
  expect((await send()).status).toBe(429);
  access[key] = false;
  reply(Response.json(remote()));
  expect((await first).status).toBe(status);
  expect(store.history().entries[0]!.branchChecks).toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  access[key] = true;
  expect((await send()).checks[0].observed).toBe(input.expected);
});

it("bounds public requests across turns and associates out-of-order observations with their original turns", async () => {
  const { send, store, fetcher } = fixture();
  expect(store.reconcile("turn", 35)).toBe(true);
  const turns = ["first", "second", "third", "fourth", "fifth"];
  for (const id of turns) {
    store.queue(id, "turn", 40, 100);
    expect(store.claimLaptop(id, 50)).toBe(true);
    store.finish(id, "completed", 60);
  }
  const replies = new Map<string, (value: Response) => void>();
  fetcher.mockImplementation(url => new Promise(resolve => {
    replies.set(String(url).split("/").at(-1)!, resolve);
  }));
  const request = (id: string) => send({ ...input, id, branch: id });
  const pending = turns.slice(0, 4).map(request);
  expect((await request("fifth")).status).toBe(429);
  expect(fetcher).toHaveBeenCalledTimes(4);
  for (const id of turns.slice(0, 4).reverse()) {
    replies.get(id)!(Response.json({ ...remote(), ref: "refs/heads/" + id }));
  }
  await Promise.all(pending);
  const entries = store.history().entries;
  for (const id of turns.slice(0, 4)) {
    expect(entries.find(entry => entry.id === id)?.branchChecks).toMatchObject([{ branch: id, observed: input.expected }]);
  }
  expect(entries.find(entry => entry.id === "fifth")?.branchChecks).toEqual([]);
});
