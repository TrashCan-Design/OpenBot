import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { createExecutionWorker } from "../../electron/execution-worker.mjs";
import type { ProviderInstance, RuntimeEvent, RuntimeEventListener, TextGenerationOptions } from "../contracts.ts";
import { UnverifiedStopError } from "../contracts.ts";
import { OpenAICompatDriver } from "../drivers/openai-compat.ts";
import { ExecutionAdmission } from "./admission.ts";
import { createDesktopWorker } from "./desktop-worker.ts";
import { ExecutionStore } from "./job-store.ts";
import { PrimaryPresence } from "./placement.ts";
import { withExecution } from "./provider.ts";
import { WorkerRegistry } from "./worker-registry.ts";

const laptopModel = { instanceId: "personal", driverKind: OpenAICompatDriver.driverKind, model: "private-model" };
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const key = publicKey.export({ type: "spki", format: "der" }).toString("base64url");
const config = { origin: "https://server.test", environmentId: randomUUID(), deviceId: "laptop", models: [laptopModel], concurrency: 2 };
const poll = { op: "poll", running: [], models: config.models };
function envelope(body: object, key = privateKey) {
  const message = { version: 1, environmentId: config.environmentId, deviceId: config.deviceId, at: Date.now(), nonce: randomUUID(), ...body };
  return { message, signature: sign(null, Buffer.from(JSON.stringify(message)), key).toString("base64url") };
}

function setup(driverKind = laptopModel.driverKind) {
  const store = new ExecutionStore(":memory:");
  const presence = new PrimaryPresence();
  presence.observe("online", Date.now());
  const queue = new ExecutionAdmission(store, minutes => presence.state(Date.now(), minutes));
  const broker = new WorkerRegistry(key, config.deviceId, queue, presence);
  const send = (data: object, session = "owner") => broker.handle(envelope(data), session, config.environmentId);
  const local = vi.fn(async () => "local answer");
  const localChat = vi.fn(async () => ({ turnId: "server" }));
  let ready = false;
  const events: RuntimeEvent[] = [];
  const instance = withExecution({
    ...laptopModel, driverKind, enabled: true, get isolatedText() { return ready ? local : undefined; },
    generateText: local,
    isolatedChat: local, dispose: async () => {},
    adapter: {
      sendTurn: localChat, stopAll: vi.fn(), hasSession: () => false, capabilities: { effortLevels: ["high"] },
      onEvent: (_listener: RuntimeEventListener) => () => {},
    },
  } as unknown as ProviderInstance, queue, { notify: vi.fn(), routine: () => undefined });
  expect(instance.isolatedText).toBeUndefined();
  ready = true;
  instance.adapter.onEvent(event => { events.push(event); });
  const ask = (options: TextGenerationOptions = {}) => instance.isolatedText!("just this question", { model: laptopModel.model, ...options });
  const close = () => { broker.close(); queue.close(); };
  return { presence, queue, store, broker, send, local, localChat, ask, instance, events, close };
}

function connect(a: ReturnType<typeof setup>, provider: ProviderInstance, options: { environmentId?: string; rejectOnce?: boolean } = {}) {
  let state = "idle", journal: unknown;
  const actions: object[] = [];
  const proc = Object.assign(new EventEmitter(), { postMessage: (msg: object) => { actions.push(msg); worker.receive(msg); } });
  const worker = createDesktopWorker({ provider: () => provider, allowed: () => true, post: msg => proc.emit("message", msg) });
  const client = createExecutionWorker({
    config, key: privateKey, home: () => config, server: () => proc, idle: () => state,
    journal: { read: () => { if (!journal) throw Object.assign(new Error(), { code: "ENOENT" }); return journal; }, write: data => { journal = data; } },
    fetch: async (url, init) => {
      if (String(url) === config.origin + "/api/auth/session") return Response.json({ kind: "session", own: true });
      if (String(url) === config.origin + "/.well-known/openmausbot/environment") {
        return Response.json({ environmentId: options.environmentId ?? config.environmentId });
      }
      expect(String(url)).toBe(config.origin + "/api/execution/worker");
      const envelope = JSON.parse(String(init!.body));
      if (options.rejectOnce && envelope.message.op === "accept") {
        options.rejectOnce = false;
        return Response.json({}, { status: 403 });
      }
      const body = a.broker.handle(envelope, "owner", config.environmentId);
      return Response.json(body ?? {}, { status: body ? 200 : 403 });
    },
  });
  return { client, actions, idle(mode: string) { state = mode; }, journal: () => journal };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("hands Codex one inline replay with the requested effort and keeps native sessions off the wire", async () => {
  const model = { ...laptopModel, driverKind: "codex" };
  const a = setup(model.driverKind);
  const input = {
    threadId: "codex", model: model.model, text: "User: earlier\n\nCurrent turn", system: "Brief", effort: "high" as const,
    transcript: [{ role: "user" as const, text: "earlier" }], toolScope: { allow: [] }, cwd: "/private",
  };
  const pending = a.instance.adapter.sendTurn(input);
  const offer = a.queue.offerLaptop([model]);
  expect(offer?.kind).toBe("chat");
  const task = a.queue.claimLaptop(offer!.id, [model], {
    result: Promise.resolve({ status: "completed", text: "answer" }), cancel: vi.fn(),
  });
  expect(task?.input).toEqual({ ...model, text: input.text, system: "Brief", effort: "high", kind: "chat" });
  await pending;
  const resume = a.instance.adapter.sendTurn({ ...input, resumeCursor: "secret" });
  expect(a.queue.offerLaptop([model])).toBeUndefined();
  await a.instance.adapter.interruptTurn(input.threadId);
  await expect(resume).rejects.toThrow(/cancelled/);
  expect(a.localChat).not.toHaveBeenCalled();
  a.close();
});

it("routes an explicit helper model and cancels queued questions when the provider is removed", async () => {
  const a = setup();
  const generate = a.instance.generateText!;
  const pending = generate("bounded", { model: laptopModel.model, timeoutMs: 5000 });
  const offer = a.queue.offerLaptop(config.models);
  expect(offer?.kind).toBe("question");
  a.queue.claimLaptop(offer!.id, config.models, {
    result: Promise.resolve({ status: "completed", text: "from Windows" }), cancel: vi.fn(),
  });
  await expect(pending).resolves.toBe("from Windows");
  const cancelled = a.ask();
  await a.instance.dispose();
  await expect(cancelled).rejects.toThrow(/cancelled/);
  expect(a.queue.status().queued).toBe(0);
  expect(a.local).not.toHaveBeenCalled();
  a.close();
});

it("leaves rejected offers available and records only an accepted launch on the verified home", async () => {
  const a = setup();
  const workerText = vi.fn(async () => "one answer");
  const provider = { ...laptopModel, models: { options: [{ id: laptopModel.model }] }, enabled: true, workerText } as unknown as ProviderInstance;
  const options = { environmentId: randomUUID() as string, rejectOnce: true };
  const { client, journal } = connect(a, provider, options);
  const pending = a.ask();
  await client.tick();
  expect(options.rejectOnce).toBe(true);
  options.environmentId = config.environmentId;
  await client.tick();
  expect(options.rejectOnce).toBe(false);
  expect(journal()).toBeUndefined();
  expect(workerText).not.toHaveBeenCalled();
  await client.tick();
  expect(await pending).toBe("one answer");
  expect(workerText).toHaveBeenCalledOnce();
  expect(journal()).toHaveLength(1);
  client.close();
  a.close();
});

it("discards a late successful result after the worker limit while retaining usage", async () => {
  vi.useFakeTimers();
  const a = setup();
  const onUsage = vi.fn();
  const pending = a.ask({ onUsage });
  const response = a.send(poll);
  if (!response || !("offer" in response) || !response.offer) throw new Error("no offer");
  const { id, attempt } = response.offer;
  const job = a.send({ op: "accept", id, attempt });
  if (!job || !("deadline" in job)) throw new Error("no job");
  for (let t = Date.now(); t < job.deadline; t += 20_000) {
    vi.setSystemTime(t);
    a.send({ ...poll, running: [{ id, attempt }] });
  }
  vi.setSystemTime(job.deadline + 1);
  expect(a.send({ op: "finish", id, attempt, result: { status: "completed", text: "late", usage: { output: 1 } } })).toEqual({ ok: true });
  await expect(pending).rejects.toThrow(/did not complete/);
  expect(onUsage).toHaveBeenCalledWith({ model: laptopModel.model, output: 1 });
  expect(a.store.state(id)).toBe("cancelled");
  a.close();
});

it("requires a fresh signed owner heartbeat for this workspace, device, attempt and session", async () => {
  const a = setup();
  const pending = a.ask();
  const check = (value: object) => a.broker.handle(value, "owner", config.environmentId);
  expect(check(envelope(poll, generateKeyPairSync("ed25519").privateKey))).toBeUndefined();
  for (const invalid of [{ deviceId: "other" }, { environmentId: randomUUID() }, { at: Date.now() - 16_000 }, { command: "shell" }]) {
    expect(a.send({ ...poll, ...invalid })).toBeUndefined();
  }
  const signed = envelope(poll);
  const first = check(signed);
  expect(check(signed)).toBeUndefined();
  expect(JSON.stringify(first)).not.toContain("just this question");
  if (!first || !("offer" in first) || !first.offer) throw new Error("missing offer");
  const { id, attempt } = first.offer;
  const accept = { op: "accept", id, attempt };
  expect(a.send(accept, "other")).toBeUndefined();
  a.presence.observe("unknown", Date.now());
  expect(a.send(accept)).toBeUndefined();
  a.presence.observe("online", Date.now());
  expect(a.send(accept)).toBeUndefined();
  const next = a.send(poll);
  if (!next || !("offer" in next) || !next.offer) throw new Error("missing second offer");
  const claim = { id, attempt: next.offer.attempt };
  expect(a.send({ ...claim, op: "accept" })).toMatchObject({ input: { text: "just this question" } });
  expect(a.send({ ...claim, op: "accept" })).toBeUndefined();
  expect(a.send({ ...claim, op: "finish", result: { status: "completed", text: "answer" } }, "other")).toBeUndefined();
  expect(a.send({ ...claim, op: "finish", result: { status: "completed", text: "answer" } })).toEqual({ ok: true });
  expect(await pending).toBe("answer");
  expect(a.local).not.toHaveBeenCalled();
  a.close();
});

it("runs two approved questions concurrently through Electron, waits while locked and charges usage once", async () => {
  const a = setup();
  const replies: Array<(value: string) => void> = [];
  const isolatedText = vi.fn((_text, options: TextGenerationOptions) => {
    options.onUsage?.({ model: laptopModel.model, input: 5, output: 6 });
    return new Promise<string>(resolve => replies.push(resolve));
  });
  const { client, idle, journal } = connect(a, { ...laptopModel, models: { options: [{ id: laptopModel.model }] }, enabled: true, isolatedText } as unknown as ProviderInstance);
  const onUsage = vi.fn();
  const first = a.ask({ onUsage }), second = a.ask();
  idle("locked");
  await client.tick();
  expect(isolatedText).not.toHaveBeenCalled();
  expect(a.queue.status().laptop).toEqual({ state: "locked", active: 0 });
  idle("idle");
  await client.tick();
  await client.tick();
  expect(isolatedText).toHaveBeenCalledTimes(2);
  expect(a.queue.status().laptop).toEqual({ state: "ready", active: 2 });
  expect(journal()).toHaveLength(2);
  expect(JSON.stringify(journal())).not.toContain("just this question");
  replies[1]!("second");
  replies[0]!("first");
  expect(await Promise.all([first, second])).toEqual(["first", "second"]);
  expect(onUsage).toHaveBeenCalledExactlyOnceWith({ input: 5, output: 6, model: laptopModel.model });
  expect(a.queue.status()).toMatchObject({ active: false, queued: 0 });
  expect(a.local).not.toHaveBeenCalled();
  client.close();
  a.close();
});

it("runs a tool-free chat through the real HTTP adapter, excluding credentials, integrations and local paths", async () => {
  const a = setup();
  const requests: any[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (!String(url).endsWith("/chat/completions")) return new Response("", { status: 404 });
    requests.push(JSON.parse(String(init.body)));
    return Response.json({ choices: [{ message: { content: "answer" } }], usage: { prompt_tokens: 7, completion_tokens: 3 } });
  });
  const provider = await OpenAICompatDriver.create({
    instanceId: laptopModel.instanceId, displayName: "Test", enabled: true,
    config: OpenAICompatDriver.decodeConfig({ url: "https://model.test/v1", apiKeyEnv: "MINIMAX_API_KEY", model: laptopModel.model }),
    environment: { MINIMAX_API_KEY: "test-local-key" },
  });
  const { client, actions } = connect(a, provider);
  const turn = a.instance.adapter.sendTurn({
    threadId: "one", model: laptopModel.model, text: "new question", system: "system", toolScope: { allow: [] },
    transcript: [{ role: "assistant", text: "earlier" }], cwd: "/private/dir",
    integrations: { hooks: { url: "https://secret.test", token: "do-not-send" } },
  });
  await client.tick();
  await vi.waitFor(() => expect(a.events).toContainEqual(expect.objectContaining({ type: "turn.completed", ok: true })));
  expect((await turn).turnId).not.toBe("server");
  expect(a.events).toContainEqual(expect.objectContaining({ type: "item.completed", text: "answer" }));
  expect(requests).toHaveLength(1);
  expect(requests[0].messages.map((m: { content: string }) => m.content)).toEqual(["system", "earlier", "new question"]);
  expect(requests[0].tools).toBeUndefined();
  expect(JSON.stringify(actions)).not.toMatch(/test-local-key|do-not-send|private\/dir/);
  expect(a.localChat).not.toHaveBeenCalled();
  client.close();
  await provider.dispose();
  a.close();
});

it("holds the queue when either executor cannot prove a process stopped", async () => {
  const a = setup();
  const workerText = async () => { throw new UnverifiedStopError(); };
  const { client } = connect(a, { ...laptopModel, models: { options: [{ id: laptopModel.model }] }, enabled: true, workerText } as unknown as ProviderInstance);
  const failed = expect(a.ask()).rejects.toThrow(/did not complete/);
  await client.tick();
  await failed;
  expect(a.queue.status().uncertain).toHaveLength(1);
  client.close();
  a.close();
  const main = new ExecutionAdmission(new ExecutionStore(":memory:"));
  await expect(main.helper(workerText)).rejects.toBeInstanceOf(UnverifiedStopError);
  expect(main.status().uncertain).toHaveLength(1);
  main.close();
});

it("prevents offline reuse when the laptop disappears after claiming work", async () => {
  vi.useFakeTimers();
  const a = setup();
  const pending = a.ask();
  const offered = a.send(poll);
  if (!offered || !("offer" in offered) || !offered.offer) throw new Error("no offer");
  const { id, attempt } = offered.offer;
  a.send({ op: "accept", id, attempt });
  const failed = expect(pending).rejects.toThrow(/did not complete/);
  const waiting = a.queue.acquire({ kind: "turn" });
  for (let i = 0; i < 15; i++) {
    await vi.advanceTimersByTimeAsync(10_000);
    a.presence.observe("offline", Date.now());
    a.broker.tick();
    a.queue.wake();
  }
  await failed;
  expect(a.queue.status()).toMatchObject({ active: false, primary: "offline", queued: 1, uncertain: [id] });
  expect(a.send({ op: "finish", id, attempt, result: { status: "completed", text: "late" } })).toBeUndefined();
  expect(a.queue.reconcile(id)).toBe(true);
  expect(a.queue.status()).toMatchObject({ primary: "online", queued: 1 });
  for (let i = 0; i < 13; i++) {
    await vi.advanceTimersByTimeAsync(10_000);
    a.presence.observe("offline", Date.now());
    a.queue.wake();
  }
  (await waiting).finish("completed");
  a.close();
});
