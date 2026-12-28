import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { rmSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SIDE_IDLE_MS } from "../../shared/side-question.ts";
import { DATA_DIR } from "../config.ts";
import { closeMessageDb, threadHeads } from "../message-db.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { SideJobInstance } from "../side-jobs.ts";
import { Store } from "../store.ts";
import { createSideQuestionRoutes, type SideQuestionDeps } from "./side-question.ts";
import type { RouteContext } from "./table.ts";

const owner: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };
const member: RequestAuth = { kind: "session", via: "bearer", scopes: ["client"],
  session: { id: "session", tokenHash: "", label: "", scopes: ["client"], createdAt: 1, lastSeenAt: 1, expiresAt: 10_000 } };
const selection = { instanceId: "engine", model: "model" };

beforeEach(() => {
  closeMessageDb();
  rmSync(DATA_DIR, { recursive: true, force: true });
});
afterEach(() => {
  vi.useRealTimers();
  closeMessageDb();
});

async function setup() {
  const store = new Store(() => selection);
  const bot = store.createBot({ name: "Writer" });
  const { threadId, id } = bot;
  const message = store.appendMessage(threadId, { kind: "text", role: "user", text: "explicit quote" });
  store.appendMessage(threadId, { kind: "text", role: "user", text: "unrelated transcript" });
  const path = `/api/bots/${id}/tasks/${threadId}/side-question`;
  let instance = { instanceId: selection.instanceId } as SideJobInstance;
  const generateText = vi.fn(async (_prompt: string, _options: { signal?: AbortSignal } | undefined) => "response");
  const deps: SideQuestionDeps = {
    store, levelOf: () => "chat", sessionLive: () => true, actorKey: () => "person", usageTriggerFor: () => ({ kind: "owner" }),
    threadStarters: { set: vi.fn() }, visibleFor: () => ({ thread: () => true, bot: () => true }),
    allowedHere: () => true, blocked: () => false, modelAllowed: () => true, phoneSecretSubmissions: { hasBot: () => false },
    sideJobs: { question: () => ({ instance, generateText }) },
  };
  const routes = createSideQuestionRoutes(deps);
  const response = () => Object.assign(new EventEmitter(), { setHeader: vi.fn(), destroyed: false });
  const request = async (body?: object, auth: RequestAuth = owner, res = response(), dest = path, drop?: string) => {
    const json = vi.fn();
    await routes({ req: {}, res, path: dest, url: new URL(dest + (drop ? "?sideId=" + drop : ""), "http://localhost"),
      method: drop ? "DELETE" : body ? "POST" : "GET", auth, json, readBody: async () => body } as unknown as RouteContext);
    expect(res.setHeader).toHaveBeenCalledWith("cache-control", "no-store");
    return { status: json.mock.calls[0]?.[1], body: json.mock.calls[0]?.[2] };
  };
  const { body: available } = await request();
  const target = { ...selection, engine: available.engine };
  const ask = { ...target, text: "first", pairs: 0, action: "ask" };
  const save = (sideId: string, pairs = 1) => ({ ...target, action: "save", sideId, pairs });
  return { request, target, deps, store, ask, save, path, response, generateText, bot, threadId, quote: message.id,
    replace: () => { instance = { ...instance }; } };
}

it("keeps follow-ups private and creates an independent ask-only thread on explicit save without changing the active task", async () => {
  const { request, store, ask, save, generateText, bot, threadId, quote } = await setup();
  const before = store.messagesFor(threadId).slice();
  const result = await request(ask);
  expect(result.status).toBe(200);
  const sideId = result.body.sideId;
  expect(generateText.mock.calls[0]![0]).not.toContain("explicit quote");
  expect((await request({ ...ask, text: "second", sideId, pairs: 1, quoteId: quote })).status).toBe(200);
  expect(generateText.mock.calls[1]![0]).toContain("explicit quote");
  expect(generateText.mock.calls[1]![0]).toContain("first");
  expect(generateText.mock.calls[1]![0]).not.toContain("unrelated transcript");
  expect(store.tasks(bot.id)).toHaveLength(1);
  expect((await request(save(sideId))).status).toBe(404);
  expect((await request({ ...save(sideId, 2), answer: "forged" })).status).toBe(400);
  const saved = await request(save(sideId, 2));
  expect(saved.status).toBe(201);
  expect((await request(save(sideId, 2))).status).toBe(404);
  expect(store.tasks(bot.id)).toHaveLength(2);
  expect(store.bot(bot.id)?.threadId).toBe(threadId);
  expect(store.taskByThread(bot.id, saved.body.threadId)).toMatchObject({ approvalMode: "ask", alwaysAllow: [], resumeCursors: {} });
  expect(store.messagesFor(threadId)).toEqual(before);
  const restored = new Store(() => selection);
  expect(restored.activePath(saved.body.threadId).map(row => row.text)).toEqual(["first", "response", "second", "response"]);
});

it("ends conversations on dismissal, access loss, another session, thread switch or provider replacement", async () => {
  const { request, deps, ask, save, store, bot, path, replace, threadId } = await setup();
  const sideId = (await request(ask)).body.sideId;
  expect((await request(save(sideId), member)).status).toBe(404);
  await request(undefined, member, undefined, path, sideId);
  const other = store.createTask(bot.id, "new", false)!;
  expect((await request(save(sideId), owner, undefined, path.replace(threadId, other.threadId))).status).toBe(404);
  deps.levelOf = () => "view";
  expect((await request(save(sideId))).status).toBe(404);
  deps.levelOf = () => "chat";
  deps.phoneSecretSubmissions.hasBot = () => true;
  expect((await request(save(sideId))).status).toBe(409);
  await request(undefined, owner, undefined, path, sideId);
  expect((await request(save(sideId))).status).toBe(404);
  replace();
  expect((await request(ask)).status).toBe(404);
});

it("ignores late answers on permission revocation, prevents overlapping work, and cancels only the pending provider call", async () => {
  const { request, deps, ask, response, generateText } = await setup();
  let finish = (_text: string) => {};
  generateText.mockImplementation(() => new Promise<string>(resolve => { finish = resolve; }));
  const pending = request(ask, member);
  await vi.waitFor(() => expect(generateText).toHaveBeenCalledOnce());
  expect((await request(ask)).status).toBe(409);
  deps.sessionLive = () => false;
  finish("unavailable");
  expect((await pending).status).toBe(404);
  const connection = response();
  const stopped = request(ask, owner, connection);
  await vi.waitFor(() => expect(generateText).toHaveBeenCalledTimes(2));
  connection.destroyed = true;
  connection.emit("close");
  expect(generateText.mock.calls[1]![1]?.signal?.aborted).toBe(true);
  finish("cancelled");
  expect((await stopped).body).toBeUndefined();
});

it("never stores or reuses a note, never echoes an error from the provider, and requires owner scope", async () => {
  const { request, target, ask, store, generateText, threadId } = await setup();
  const note = "synthetic note text";
  const input = { ...target, action: "note", text: "Explain", note };
  const before = store.messagesFor(threadId).slice();
  expect((await request(input, member)).status).toBe(404);
  expect((await request({ ...input, sideId: randomUUID() })).status).toBe(400);
  expect((await request(input)).body).toEqual({ text: "response" });
  expect(generateText.mock.calls[0]![0]).toContain(note);
  generateText.mockRejectedValueOnce(new Error(note));
  const failed = await request(input);
  expect(failed.status).toBe(502);
  expect(JSON.stringify(failed.body)).not.toContain(note);
  await request(ask);
  expect(generateText.mock.calls[2]![0]).not.toContain(note);
  expect(store.messagesFor(threadId)).toEqual(before);
});

it("refuses missing or stale targets, invalid quotes, capacity limits and mismatched models without a provider call", async () => {
  const { request, deps, ask, generateText } = await setup();
  expect((await request({ ...ask, model: "other" })).status).toBe(404);
  expect((await request({ ...ask, quoteId: randomUUID() })).status).toBe(404);
  expect((await request(ask, { ...owner, trust: "service" })).status).toBe(404);
  deps.blocked = () => true;
  expect((await request(ask)).status).toBe(409);
  deps.modelAllowed = () => false;
  expect((await request(ask)).status).toBe(404);
  deps.modelAllowed = () => true;
  deps.sideJobs.question = () => null;
  expect((await request()).status).toBe(404);
  expect(generateText).not.toHaveBeenCalled();
});

it("expires a side chat after an idle hour", async () => {
  const { request, ask, save } = await setup();
  vi.useFakeTimers();
  const result = await request(ask);
  vi.advanceTimersByTime(SIDE_IDLE_MS + 1);
  expect((await request(save(result.body.sideId))).status).toBe(404);
});

it("removes the imported rows if committing a new task fails", async () => {
  const { request, ask, save, store } = await setup();
  const result = await request(ask);
  const heads = threadHeads();
  const create = store.createTask.bind(store);
  vi.spyOn(store, "createTask").mockImplementationOnce((...args) => {
    const prepared = args[8]!;
    args[8] = task => { prepared(task); throw new Error("registry unavailable"); };
    return create(...args);
  });
  expect((await request(save(result.body.sideId))).status).toBe(500);
  expect(threadHeads()).toEqual(heads);
  expect((await request(save(result.body.sideId))).status).toBe(201);
});
