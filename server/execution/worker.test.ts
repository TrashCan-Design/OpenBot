import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { laptopImages } from "./laptop-images.ts";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { createExecutionWorker } from "../../electron/execution-worker.mjs";
import type { ProviderInstance, RuntimeEvent, RuntimeEventListener, TextGenerationOptions } from "../contracts.ts";
import { UnverifiedStopError } from "../contracts.ts";
import { OpenAICompatDriver } from "../drivers/openai-compat.ts";
import { ComputerControl } from "../computer-control.ts";
import { SharedVpsGateway } from "../shared-vps-gateway.ts";
import { SharedVpsSeat } from "../shared-vps-seat.ts";
import { TurnResources } from "../turn-resources.ts";
import { desktopKey, LaptopDesktop, laptopDataTarget } from "./laptop-desktop.ts";
import { bindWorkerVps } from "./worker-vps.ts";
import { enableGeminiWorker } from "../drivers/gemini-worker.ts";
import { prepareTurn } from "./preparation.ts";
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
    ...laptopModel, driverKind, enabled: true,
    models: { default: laptopModel.model, options: [{ id: laptopModel.model, label: laptopModel.model }] },
    get isolatedText() { return ready ? local : undefined; },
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

function connect(a: ReturnType<typeof setup>, provider: ProviderInstance, options: { environmentId?: string; rejectOnce?: boolean; dropReceipt?: number; loseResponse?: number;
  models?: Array<typeof laptopModel>;
  bots?: Parameters<typeof createDesktopWorker>[0]["bots"];
  dataGrants?: Array<typeof laptopModel & { file: string; target: string }>;
  images?: boolean; target?: string; open?: Parameters<typeof createDesktopWorker>[0]["connect"];
  preview?: NonNullable<Parameters<typeof createDesktopWorker>[0]["preview"]>; previewGrant?: boolean;
  networkDown?: boolean; clock?: () => number } = {}) {
  let state = "idle", journal: unknown;
  const actions: object[] = [];
  const proc = Object.assign(new EventEmitter(), { postMessage: (msg: object) => { actions.push(msg); worker.receive(msg); } });
  const worker = createDesktopWorker({
    preview: options.preview, bots: options.bots,
    desktops: () => options.target ? [{ target: options.target, label: "VPS" }] : [],
    connect: options.open, provider: () => provider, allowed: () => true, post: msg => proc.emit("message", msg) });
  const client = createExecutionWorker({
    config: { ...config, models: options.models ?? config.models, dataGrants: options.dataGrants, imageModels: options.images ? options.models ?? config.models : undefined,
      previews: options.previewGrant ? options.preview?.choices().map(item => item.target) : undefined,
      desktops: options.target ? [options.target] : [] }, key: privateKey, home: () => config, server: () => proc, idle: () => state,
    now: options.clock,
    journal: { read: () => { if (!journal) throw Object.assign(new Error(), { code: "ENOENT" }); return journal; }, write: data => { journal = data; } },
    fetch: async (url, init) => {
      if (String(url) === config.origin + "/api/auth/session") return Response.json({ kind: "session", own: true });
      if (String(url) === config.origin + "/.well-known/openmausbot/environment") {
        return Response.json({ environmentId: options.environmentId ?? config.environmentId });
      }
      expect(String(url)).toBe(config.origin + "/api/execution/worker");
      if (options.networkDown) throw new TypeError("Connection lost");
      const envelope = JSON.parse(String(init!.body));
      if (options.rejectOnce && envelope.message.op === "accept") {
        options.rejectOnce = false;
        return Response.json({}, { status: 403 });
      }
      const body = a.broker.handle(envelope, "owner", config.environmentId);
      if (envelope.message.step?.action === "complete" && options.loseResponse && --options.loseResponse === 0) {
        throw new TypeError("Connection lost after delivery");
      }
      if (envelope.message.step?.action === "complete" && options.dropReceipt && --options.dropReceipt === 0) {
        return Response.json({ decision: "stopped" });
      }
      return Response.json(body ?? {}, { status: body ? 200 : 403 });
    },
  });
  return { client, actions, idle(mode: string) { state = mode; }, journal: () => journal };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each(["geminiAgent", "piAgent"])("keeps an unsupported %s tool-free turn in the laptop queue", async driverKind => {
  const a = setup(driverKind);
  const pending = a.instance.adapter.sendTurn({ threadId: driverKind, model: laptopModel.model,
    text: "Do not use tools", toolScope: { allow: [] } });
  expect(a.queue.offerLaptop([{ ...laptopModel, driverKind }])).toBeUndefined();
  expect(a.localChat).not.toHaveBeenCalled();
  await a.instance.adapter.interruptTurn(driverKind);
  await expect(pending).rejects.toThrow();
  a.close();
});

it("refuses a laptop offer for a model absent from the server instance catalog", async () => {
  const a = setup();
  const pending = a.instance.adapter.sendTurn({ threadId: "model-absent", model: "other-model",
    text: "Use this exact model", toolScope: { allow: [] } });
  expect(a.queue.offerLaptop([{ ...laptopModel, model: "other-model" }])).toBeUndefined();
  expect(a.localChat).not.toHaveBeenCalled();
  await a.instance.adapter.interruptTurn("model-absent");
  await expect(pending).rejects.toThrow();
  a.close();
});

it("does not advertise or run a forged ACP worker chat", async () => {
  const id = randomUUID();
  const isolatedChat = vi.fn(async () => "unexpected");
  const post = vi.fn();
  const worker = createDesktopWorker({ post, allowed: () => true,
    choices: () => [{ instanceId: laptopModel.instanceId, model: laptopModel.model }],
    provider: () => ({ ...laptopModel, driverKind: "geminiAgent", enabled: true,
      models: { default: laptopModel.model, options: [{ id: laptopModel.model, label: laptopModel.model }] },
      isolatedChat, isolatedText: vi.fn() }) as unknown as ProviderInstance });
  expect(worker.receive({ type: "openbot:primary-worker", action: "catalog", id })).toBe(true);
  await vi.waitFor(() => expect(post).toHaveBeenCalledWith({ type: "openbot:primary-worker", id,
    result: expect.objectContaining({ models: [] }) }));
  expect(worker.receive({ type: "openbot:primary-worker", action: "run", id,
    assignment: { id, attempt: id, startBy: Date.now() + 10_000, deadline: Date.now() + 60_000,
      input: { ...laptopModel, driverKind: "geminiAgent", kind: "chat", text: "Try" } } })).toBe(true);
  await vi.waitFor(() => expect(post).toHaveBeenCalledWith({ type: "openbot:primary-worker", id,
    result: { status: "failed" } }));
  expect(isolatedChat).not.toHaveBeenCalled();
});

it.each(["codex", "claudeAgent"])("hands %s one inline replay and keeps native sessions off the wire", async driverKind => {
  const model = { ...laptopModel, driverKind };
  const a = setup(model.driverKind);
  const input = {
    threadId: driverKind, model: model.model, text: "User: earlier\n\nCurrent turn", system: "Brief",
    effort: "high" as const,
    transcript: [{ role: "user" as const, text: "earlier" }], toolScope: { allow: [] }, cwd: "/private", sessionReset: true,
  };
  const pending = a.instance.adapter.sendTurn(input);
  const offer = a.queue.offerLaptop([model]);
  expect(offer?.kind).toBe("chat");
  const task = a.queue.claimLaptop(offer!.id, [model], {
    result: Promise.resolve({ status: "completed", text: "answer" }), cancel: vi.fn(),
  });
  expect(task?.input).toEqual({ ...model, text: input.text, system: "Brief", effort: "high", kind: "chat" });
  await pending;
  const recoveryText = "User: earlier\nAssistant: previous\n\nLatest turn";
  const resume = a.instance.adapter.sendTurn({ ...input, text: "Latest turn", sessionReset: false,
    resumeCursor: "secret", recoveryText });
  const resumedOffer = a.queue.offerLaptop([model]);
  expect(resumedOffer?.kind).toBe("chat");
  const resumed = a.queue.claimLaptop(resumedOffer!.id, [model], {
    result: Promise.resolve({ status: "completed", text: "resumed answer" }), cancel: vi.fn(),
  });
  expect(resumed?.input).toEqual({ ...model, text: recoveryText, system: "Brief", effort: "high", kind: "chat" });
  await resume;
  const incomplete = a.instance.adapter.sendTurn({ ...input, text: "Latest turn", sessionReset: false });
  expect(a.queue.offerLaptop([model])).toBeUndefined();
  await a.instance.adapter.interruptTurn(input.threadId);
  await expect(incomplete).rejects.toThrow(/cancelled/);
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
  if (!job || !("deadline" in job) || job.deadline === undefined) throw new Error("no job");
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

it("runs a local Data preview only for the separately granted bot and target", async () => {
  const a = setup();
  const target = "a".repeat(64);
  const preview = { choices: () => [{ botId: "data-bot", target, label: "Data" }],
    run: vi.fn(async () => ({ tables: [] })) } as NonNullable<Parameters<typeof createDesktopWorker>[0]["preview"]>;
  const input = { botId: "data-bot", target };
  const pending = a.queue.acquire({ kind: "helper", laptop: { kind: "preview", preview: input } });
  const unavailable = { ...laptopModel, enabled: false } as unknown as ProviderInstance;
  const unapproved = connect(a, unavailable, { preview });
  await unapproved.client.tick();
  expect(a.queue.status().queued).toBe(1);
  expect(preview.run).not.toHaveBeenCalled();
  unapproved.client.close();

  expect(a.send({ ...poll, models: [], previews: [{ botId: "other-bot", target, label: "Other Data" }] })).toEqual({ keep: [] });
  const approved = connect(a, unavailable, { preview, previewGrant: true });
  await approved.client.tick();
  const permit = await pending;
  expect(permit.laptop).toBeDefined();
  expect(await permit.laptop!.result).toEqual({ status: "completed", text: JSON.stringify({ tables: [] }) });
  permit.finish("completed");
  expect(preview.run).toHaveBeenCalledOnce();
  expect(a.queue.status().queued).toBe(0);
  approved.client.close();
  a.close();
});

it("does not replay a long laptop provider call after contact is lost", async () => {
  const a = setup();
  let clock = Date.now();
  const options = { networkDown: false, clock: () => clock };
  const workerText = vi.fn(async (_text: string, input: TextGenerationOptions) => new Promise<string>(resolve => {
    input.signal?.addEventListener("abort", () => resolve(""), { once: true });
  }));
  const provider = { ...laptopModel, models: { options: [{ id: laptopModel.model }] }, enabled: true,
    workerText } as unknown as ProviderInstance;
  const { client } = connect(a, provider, options);
  const pending = a.ask();
  await client.tick();
  await vi.waitFor(() => expect(workerText).toHaveBeenCalledOnce());
  options.networkDown = true;
  clock += 16_000;
  await client.tick();
  a.broker.tick(Date.now() + 26_000);
  await expect(pending).rejects.toThrow(/did not complete/);
  expect(workerText).toHaveBeenCalledOnce();
  expect(a.queue.status().uncertain).toHaveLength(1);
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

it("invalidates the active server claim when a signed heartbeat arrives between network observations", async () => {
  vi.useFakeTimers();
  const a = setup();
  const offline = () => {
    for (let i = 0; i <= 12; i++) {
      vi.setSystemTime(Date.now() + 10_000);
      a.presence.observe("offline", Date.now());
    }
  };
  offline();
  const server = await a.queue.acquire({ kind: "turn", threadId: "server" });
  expect(server.current()).toBe(true);
  expect(a.send(poll)).toEqual({ keep: [] });
  offline();
  expect(a.queue.status().primary).toBe("offline");
  expect(server.current()).toBe(false);
  expect(a.queue.computerAllowed("server")).toBe(false);
  server.finish("cancelled");
  a.close();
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

function desktopTask(a: ReturnType<typeof setup>, approvalMode: "ask" | "full" = "full", autoStartVps = false) {
  const owner = { threadId: "work", generation: randomUUID() };
  const alias = "private-vps";
  const resources = new TurnResources(), seat = new SharedVpsSeat(resources, new ComputerControl());
  const bot = { id: "operator", autoStartVps, toolScope: { allow: ["mcp:computer:get_desktop_state", "mcp:computer:click"] } };
  const target = desktopKey(bot, alias)!;
  let current = true;
  const desktop = new LaptopDesktop({ model: laptopModel, target, botId: bot.id, alias, owner, resources, seat, autoStartVps, current: () => current });
  const turn = prepareTurn(a.queue, { routine: () => undefined, notify: vi.fn() }, {
    instance: a.instance, threadId: owner.threadId, desktop, current: () => current, publish: vi.fn(),
  }).then(preparation => a.instance.adapter.sendTurn({
    preparation, threadId: owner.threadId, botId: bot.id, model: laptopModel.model, text: "Use the shared computer",
    approvalMode, toolScope: bot.toolScope,
  }));
  return { turn, seat, owner, bot, alias, target, revoke() { current = false; } };
}

it.each(["received", "retry", "lost"])("requires Main approval per tool and honors a %s desktop receipt", async receipt => {
  const a = setup();
  const confirmed = receipt !== "lost";
  const terminal = vi.fn();
  a.instance.adapter.onEvent(event => { if (event.type === "turn.completed") terminal(a.queue.status()); });
  const task = desktopTask(a, "ask");
  const calls: string[] = [], requests: any[] = [];
  const resources = new TurnResources(), seat = new SharedVpsSeat(resources, new ComputerControl());
  const gateway = new SharedVpsGateway(seat, () => ({
    tools: async () => ["get_desktop_state", "click", "type_text"].map(name => ({
      name, inputSchema: { type: "object", properties: name === "click" ? { x: { type: "integer" } } : {} },
    })),
    call: async (_method, params) => {
      const { name } = params as { name: string };
      calls.push(name);
      return name === "get_desktop_state"
        ? { content: [{ type: "image", mimeType: "image/jpeg", data: "/9j/2Q==" }] }
        : { content: [{ type: "text", text: "Clicked" }] };
    },
    close: async () => {},
  }));
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    const n = requests.length;
    const message = n > 2 ? { content: "Done on the shared desktop." } : { content: null, tool_calls: [{
      id: "call" + n, type: "function", function: { name: n === 1 ? "computer_get_desktop_state" : "computer_click",
        arguments: n === 1 ? "{}" : '{"x":4}' },
    }] };
    return Response.json({ choices: [{ message, finish_reason: n > 2 ? "stop" : "tool_calls" }], usage: { prompt_tokens: 3, completion_tokens: 1 } });
  });
  const provider = await OpenAICompatDriver.create({
    ...laptopModel, displayName: "Test", enabled: true,
    config: OpenAICompatDriver.decodeConfig({ url: "https://model.test/v1", apiKeyEnv: "MINIMAX_API_KEY", model: laptopModel.model }),
    environment: { MINIMAX_API_KEY: "local-secret" },
  });
  const { client, actions } = connect(a, provider, {
    target: task.target,
    dropReceipt: confirmed ? undefined : 2,
    loseResponse: receipt === "retry" ? 2 : undefined,
    open: async (_, attempt, current) => bindWorkerVps({ alias: task.alias, container: "a".repeat(64), toolScope: task.bot.toolScope },
      { threadId: attempt, generation: attempt }, current, gateway, seat, resources, vi.fn()),
  });
  try {
    expect(a.queue.offerLaptop(config.models)).toBeUndefined();
    expect(a.queue.offerLaptop(config.models, ["b".repeat(64)])).toBeUndefined();
    await client.tick();
    await task.turn;
    for (let i = 0; i < 2; i++) {
      const card = () => a.events.filter(event => event.type === "request.opened")[i];
      await vi.waitFor(() => expect(card(), JSON.stringify(a.events)).toBeDefined(), { timeout: 8000 });
      const opened = card()!;
      expect(calls.length).toBe(i);
      expect(opened.allowSession).toBe(false);
      const { requestId } = opened;
      if (!requestId) throw new Error("Missing desktop approval id");
      const answer = () => a.instance.adapter.respondToRequest("work", requestId, { behavior: "allow" });
      expect(await answer()).toBe("allowed-once");
      expect(await answer()).toBe("unavailable");
    }
    await vi.waitFor(() => expect(a.events.at(-1)).toMatchObject({ type: "turn.completed", ok: confirmed }), { timeout: 8000 });
    if (confirmed) {
      expect(a.events.at(-1)).toMatchObject({ usage: { input: 9, output: 3 } });
      expect(a.events.at(-2)).toMatchObject({ text: "Done on the shared desktop." });
    } else {
      expect(a.events.at(-2)).toMatchObject({ type: "runtime.error" });
      expect(requests).toHaveLength(2);
    }
    expect(requests[0].tools.map((tool: any) => tool.function.name)).toEqual(["computer_get_desktop_state", "computer_click"]);
    expect(calls).toEqual(["get_desktop_state", "click"]);
    expect(a.events.filter(event => event.type === "item.completed" && event.itemType === "tool")).toHaveLength(2);
    expect(JSON.stringify(actions)).not.toMatch(/private-vps|local-secret|sshAlias/);
    expect(a.localChat).not.toHaveBeenCalled();
    expect(task.seat.currentOwner(task.alias)).toBeNull();
    expect(task.seat.unresolved(task.alias)).toEqual([]);
    expect(terminal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ active: false, uncertain: confirmed ? [] : [expect.any(String)] }));
    if (!confirmed) {
      const steps = a.queue.ownerStatus().steps;
      expect(steps?.[0]?.desktopActions).toEqual([{
        operation: expect.any(String), authorizedAt: expect.any(Number), tool: "click", result: "completed",
      }]);
      expect(JSON.stringify(steps)).not.toMatch(/private-vps|local-secret|args|container|shared computer/);
    }
  } finally {
    client.close();
    await provider.dispose();
    await gateway.close();
    a.close();
  }
}, 30_000);

async function claimedDesktop(approvalMode: "ask" | "full" = "full", a = setup(), autoStartVps = false) {
  const task = desktopTask(a, approvalMode, autoStartVps);
  const response = a.send({ ...poll, desktops: [task.target] });
  if (!response || !("offer" in response) || !response.offer) throw new Error("no desktop offer");
  const { id, attempt } = response.offer;
  const ref = { id, attempt };
  expect(a.send({ ...ref, op: "accept" })).toMatchObject({ waiting: true });
  await task.turn;
  expect(a.send({ ...ref, op: "start" })).toMatchObject({ input: { kind: "desktop" } });
  const step = (step: object, session?: string) => a.send({ ...ref, op: "step", step }, session);
  const request = (name: string) => {
    const operation = randomUUID();
    expect(step({ action: "request", operation, name, args: {}, container: "a".repeat(64) })).toEqual({ decision: "wait" });
    return operation;
  };
  const claim = (operation: string, session?: string) => step({ action: "claim", operation }, session);
  const complete = (operation: string) => step({ action: "complete", operation, ok: true });
  const observe = () => {
    const operation = request("get_desktop_state");
    expect(claim(operation)).toEqual({ decision: "allow" });
    expect(complete(operation)).toEqual({ decision: "received" });
  };
  return { a, task, ref, request, claim, complete, observe, step };
}

it("does not grant a desktop operation if Main cannot record its authorization", async () => {
  const { a, task, ref, request, claim, observe } = await claimedDesktop();
  observe();
  vi.spyOn(a.store, "authorizeDesktopAction").mockReturnValueOnce(false);
  const operation = request("click");
  expect(claim(operation)).toEqual({ decision: "stopped" });
  expect(task.seat.unresolved(task.alias)).toEqual([]);
  expect(a.events.some(event => event.type === "item.started" && event.itemId === operation)).toBe(false);
  a.send({ ...ref, op: "finish", result: { status: "completed", text: "wrong" } });
  await vi.waitFor(() => expect(a.store.state(ref.id)).toBe("cancelled"));
  a.close();
});

it("acknowledges a duplicate result only for the same attempt, session and outcome", async () => {
  const { a, ref, request, claim, complete, observe, step } = await claimedDesktop();
  observe();
  const operation = request("click");
  expect(claim(operation)).toEqual({ decision: "allow" });
  expect(complete(operation)).toEqual({ decision: "received" });
  expect(step({ action: "complete", operation, ok: false })).toEqual({ decision: "stopped" });
  expect(step({ action: "complete", operation, ok: true }, "other")).toBeUndefined();
  expect(a.send({ op: "step", ...ref, attempt: randomUUID(), step: { action: "complete", operation, ok: true } })).toBeUndefined();
  expect(complete(operation)).toEqual({ decision: "received" });
  expect(claim(operation)).toEqual({ decision: "stopped" });
  expect(a.events.filter(event => event.type === "item.completed" && event.itemId === operation)).toHaveLength(1);
  a.send({ ...ref, op: "finish", result: { status: "completed", text: "done" } });
  await vi.waitFor(() => expect(a.store.state(ref.id)).toBe("completed"));
  expect(complete(operation)).toBeUndefined();
  a.close();
});

it("requires fresh observations after a takeover, then quarantines an unconfirmed desktop change", async () => {
  const { a, task, ref, request, claim, complete, observe } = await claimedDesktop();
  const { seat, alias } = task;
  expect(claim(request("click"))).toEqual({ decision: "observe" });
  observe();
  const pending = request("click");
  const lease = randomUUID();
  await seat.take(alias, lease);
  expect(claim(pending, "other")).toBeUndefined();
  expect(claim(pending)).toEqual({ decision: "wait" });
  seat.release(alias, lease);
  expect(claim(pending)).toEqual({ decision: "observe" });
  observe();
  const operation = request("click");
  expect(claim(operation)).toEqual({ decision: "allow" });
  expect(claim(operation)).toEqual({ decision: "stopped" });
  expect(complete(randomUUID())).toEqual({ decision: "stopped" });
  expect(seat.unresolved(alias)).toHaveLength(1);
  a.send({ ...ref, op: "finish", result: { status: "completed", text: "not confirmed" } });
  await vi.waitFor(() => expect(a.queue.status().uncertain).toEqual([ref.id]));
  expect(seat.needsRecovery(alias)).toBe(true);
  expect(a.queue.ownerStatus().steps).toEqual([{
    id: ref.id, kind: "turn", state: "uncertain", executor: "laptop", started: expect.any(Number),
    desktopActions: [{ operation, authorizedAt: expect.any(Number), tool: "click", result: "unverified" }],
  }]);
  expect(a.events.at(-1)).toMatchObject({ type: "turn.completed", ok: false });
  expect(a.events.some(event => "text" in event && event.text === "not confirmed")).toBe(false);
  a.close();
});

it.each(["lost presence", "pending approval"])("refuses a success report while the desktop has %s", async reason => {
  const { a, ref, request } = await claimedDesktop("ask");
  request("get_desktop_state");
  if (reason === "lost presence") {
    a.presence.observe("unknown", Date.now());
    expect(a.send({ ...poll, running: [ref] })).toMatchObject({ keep: [] });
  }
  expect(a.send({ ...ref, op: "finish", result: { status: "completed", text: "premature" } })).toEqual({ ok: true });
  await vi.waitFor(() => expect(a.store.state(ref.id)).toBe("cancelled"));
  expect(a.events.at(-1)).toMatchObject({ type: "turn.completed", ok: false });
  expect(a.events.some(event => "text" in event && event.text === "premature")).toBe(false);
  expect(a.queue.waiting("work")).toBe(false);
  a.close();
});

it("binds approval to one action, refuses session grants and drops access on revocation", async () => {
  const { a, task, request, claim, ref } = await claimedDesktop("ask");
  const operation = request("get_desktop_state");
  const requestId = a.events.find(event => event.type === "request.opened")?.requestId;
  if (!requestId) throw new Error("Missing desktop approval id");
  const answer = (always: boolean) => a.instance.adapter.respondToRequest("work", requestId, { behavior: "allow", always });
  expect(await answer(true)).toBe("unavailable");
  expect(claim(operation)).toEqual({ decision: "wait" });
  expect(await answer(false)).toBe("allowed-once");
  task.revoke();
  expect(claim(operation)).toBeUndefined();
  expect(a.send({ ...ref, op: "finish", result: { status: "completed", text: "late" } })).toEqual({ ok: true });
  await vi.waitFor(() => expect(a.store.state(ref.id)).toBe("cancelled"));
  expect(task.seat.currentOwner(task.alias)).toBeNull();
  a.close();
});

it("holds a five-minute laptop turn through the full approval window and stops after its remaining active time", async () => {
  vi.useFakeTimers();
  const a = setup();
  const status = a.queue.status();
  a.queue.update(status.revision, { ...status.policy, executionMinutes: 5 });
  const { ref, request, claim, complete } = await claimedDesktop("ask", a);
  const heartbeat = async (seconds: number) => {
    for (let i = 0; i < seconds; i += 10) {
      await vi.advanceTimersByTimeAsync(10_000);
      a.presence.observe("online", Date.now());
      expect(a.send({ ...poll, running: [ref] })).toMatchObject({ keep: [ref.attempt] });
    }
  };
  await heartbeat(240);
  const operation = request("get_desktop_state");
  const id = a.events.find(event => event.type === "request.opened")?.requestId;
  if (!id) throw new Error("Missing desktop approval id");
  expect(a.queue.ownerStatus().steps).toEqual([{
    id: ref.id, kind: "turn", state: "approval", executor: "laptop", started: Date.now() - 240_000, deadline: Date.now() + 1200_000,
  }]);
  await heartbeat(1200);
  expect(a.events.filter(event => event.type === "runtime.notice")).toHaveLength(1);
  expect(await a.instance.adapter.respondToRequest("work", id, { behavior: "allow" })).toBe("allowed-once");
  expect(claim(operation)).toEqual({ decision: "allow" });
  expect(complete(operation)).toEqual({ decision: "received" });
  await heartbeat(50);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(a.send({ ...poll, running: [ref] })).toMatchObject({ keep: [] });
  expect(a.send({ ...ref, op: "finish", result: { status: "completed", text: "late" } })).toEqual({ ok: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(a.store.state(ref.id)).toBe("cancelled");
  expect(a.events.at(-1)).toMatchObject({ type: "turn.completed", ok: false });
  a.close();
});

it.each(["expired", "locked"])("stops the laptop desktop before provider dispatch when the session is %s", async mode => {
  vi.useFakeTimers();
  const a = setup();
  const task = desktopTask(a);
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  const close = vi.fn();
  const fetch = vi.fn(async (_url: string) => Response.json({ choices: [{ message: { content: "unexpected" } }] }));
  vi.stubGlobal("fetch", fetch);
  const provider = await OpenAICompatDriver.create({
    ...laptopModel, displayName: "Test", enabled: true,
    config: OpenAICompatDriver.decodeConfig({ url: "https://model.test/v1", apiKeyEnv: "MINIMAX_API_KEY", model: laptopModel.model }),
    environment: { MINIMAX_API_KEY: "local-secret" },
  });
  const { client, idle } = connect(a, provider, {
    target: task.target,
    open: async () => {
      await ready;
      return { close, container: "a".repeat(64), rpc: async () => { throw new Error("Desktop no longer authorized"); }, uncertain: () => false };
    },
  });
  try {
    await client.tick();
    await task.turn;
    await vi.advanceTimersByTimeAsync(10_000);
    await client.tick();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(client.busy()).toBe(true);
    if (mode === "locked") {
      idle("locked");
      await client.tick();
    } else {
      await vi.advanceTimersByTimeAsync(5_000);
      await client.tick();
    }
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(close).toHaveBeenCalledOnce();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["https://model.test/v1/models"]);
    expect(client.busy()).toBe(false);
    expect(a.events.at(-1)).toMatchObject({ type: "turn.completed", ok: false });
    expect(a.queue.status()).toMatchObject({ active: false, uncertain: [] });
  } finally {
    release();
    client.close();
    await provider.dispose();
    a.close();
  }
});

it("keeps image bytes out of offers and only releases them to a separately approved vision model", async () => {
  const a = setup();
  const root = mkdtempSync(join(tmpdir(), "openbot-worker-images-"));
  const path = join(root, "private.jpg");
  const input = { kind: "chat" as const, ...laptopModel, text: "Review this image" };
  const image = { path, mime: "image/jpeg" as const, bytes: 4 };
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (!String(url).endsWith("/chat/completions")) return new Response("", { status: 404 });
    requests.push(String(init.body));
    return Response.json({ choices: [{ message: { content: "received" } }] });
  });
  const provider = await OpenAICompatDriver.create({
    instanceId: laptopModel.instanceId, displayName: "Test", enabled: true,
    config: OpenAICompatDriver.decodeConfig({ url: "https://model.test/v1", apiKeyEnv: "MINIMAX_API_KEY", model: laptopModel.model }),
    environment: { MINIMAX_API_KEY: "test-local-key" },
  });
  const plain = connect(a, provider);
  const worker = connect(a, provider, { images: true });
  try {
    writeFileSync(path, Buffer.from("/9j/2Q==", "base64"));
    expect(laptopImages(tmpdir(), [image])).toBeUndefined();
    expect(laptopImages(root, Array(5).fill(image))).toBeUndefined();
    const turn = a.queue.acquire({ kind: "turn", laptop: input, laptopImages: laptopImages(root, [image]) });
    expect(a.queue.offerLaptop(config.models)).toBeUndefined();
    await plain.client.tick();
    expect(plain.journal()).toBeUndefined();
    const offer = a.queue.offerLaptop(config.models, [], config.models);
    expect(offer).toEqual({ id: expect.any(String), ...laptopModel, kind: "chat", images: true });
    await worker.client.tick();
    const permit = await turn;
    await expect(permit.laptop!.result).resolves.toMatchObject({ status: "completed", text: "received" });
    permit.finish("completed");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain("data:image/jpeg;base64,/9j/2Q==");
    expect(JSON.stringify(worker.actions)).not.toContain("private.jpg");
    expect(JSON.stringify(worker.journal())).not.toContain("/9j/2Q==");
    const changed = a.queue.acquire({ kind: "turn", laptop: input, laptopImages: laptopImages(root, [image]) });
    const failure = expect(changed).rejects.toThrow("image changed");
    writeFileSync(path, Buffer.from("ffd8ffe1", "hex"));
    await worker.client.tick();
    await failure;
    expect(requests).toHaveLength(1);
    expect(a.queue.status()).toMatchObject({ active: false, queued: 0, uncertain: [] });
  } finally {
    plain.client.close();
    worker.client.close();
    await provider.dispose();
    a.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("binds a one-time startup to the desktop grant and still requires a fresh screen before clicks", async () => {
  const name = "start_shared_desktop";
  const attempt = { action: "request", operation: randomUUID(), name, args: {}, container: "a".repeat(64) };
  const plain = await claimedDesktop();
  expect(plain.step(attempt)).toEqual({ decision: "stopped" });
  plain.a.close();
  const { a, task, ref, request, claim, complete, observe, step } = await claimedDesktop("full", setup(), true);
  expect(task.target).not.toBe(plain.task.target);
  expect(step({ ...attempt, args: { alias: "other" } })).toEqual({ decision: "stopped" });
  const operation = request(name);
  expect(claim(operation)).toEqual({ decision: "allow" });
  expect(task.seat.unresolved(task.alias)).toHaveLength(1);
  expect(complete(operation)).toEqual({ decision: "received" });
  expect(step(attempt)).toEqual({ decision: "stopped" });
  expect(claim(request("click"))).toEqual({ decision: "observe" });
  observe();
  expect(a.queue.ownerStatus().steps?.[0]?.desktopActions).toMatchObject([{ tool: name, result: "completed" }]);
  a.send({ ...ref, op: "finish", result: { status: "completed", text: "ready" } });
  await vi.waitFor(() => expect(a.store.state(ref.id)).toBe("completed"));
  a.close();
});

it.each(["approved", "replaced", "revoked", "paged"])("enforces a separate Data grant and one-time approval with the file %s", async outcome => {
  const a = setup();
  const paging = outcome === "paged";
  const bot = { id: "report", computer: "off", toolScope: { allow: ["mcp:data:data_describe", ...(paging ? ["mcp:data:data_rows"] : [])] },
    modelSelection: { instanceId: laptopModel.instanceId, model: laptopModel.model } };
  const target = laptopDataTarget(bot, laptopModel)!;
  expect(target).toBeTruthy();
  expect(laptopDataTarget({ ...bot, computer: "cloud" }, laptopModel)).toBeUndefined();
  expect(laptopDataTarget({ ...bot, toolScope: { allow: ["mcp:data:*"] } }, laptopModel)).toBeUndefined();
  expect(laptopDataTarget({ ...bot, toolScope: { ...bot.toolScope, deny: ["mcp:data:*"] } }, laptopModel)).toBeUndefined();
  expect(laptopDataTarget(bot, { ...laptopModel, model: "other" })).not.toBe(target);
  const owner = { threadId: "report", generation: randomUUID() };
  let current = true;
  const desktop = new LaptopDesktop({ kind: "data", model: laptopModel, botId: bot.id, owner, target, current: () => current });
  const pending = prepareTurn(a.queue, { routine: () => undefined, notify: vi.fn() }, {
    instance: a.instance, threadId: owner.threadId, desktop, current: () => true, publish: vi.fn(),
  }).then(preparation => a.instance.adapter.sendTurn({
    preparation, threadId: owner.threadId, botId: bot.id, model: laptopModel.model, text: "Summarize daily sales",
    approvalMode: "ask", toolScope: bot.toolScope,
  }));
  let file = "f".repeat(64);
  const preview = { choices: () => [{ botId: bot.id, target: file, label: "Report" }],
    run: vi.fn(async () => {
      if (outcome === "revoked") current = false;
      return { tables: [], page: { columns: [{ name: "total", type: "INTEGER" }, { name: "password", type: "TEXT" }],
      rows: [[1543, "private-value"]], rowCount: 1, offset: 0 } };
    }) };
  const requests: any[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    expect(init.redirect).toBe("error");
    requests.push(JSON.parse(String(init.body)));
    const message = requests.length === 1 ? { content: null, tool_calls: [{
      id: "call", type: "function", function: { name: paging ? "data_data_rows" : "data_data_describe", arguments: paging ? '{"target":"sales","offset":40}' : '{"target":"sales"}' },
    }] } : { content: "Daily report complete" };
    return Response.json({ choices: [{ message, finish_reason: requests.length === 1 ? "tool_calls" : "stop" }] });
  });
  const provider = await OpenAICompatDriver.create({
    ...laptopModel, displayName: "Test", enabled: true,
    config: OpenAICompatDriver.decodeConfig({ url: "https://model.test/v1", apiKeyEnv: "MINIMAX_API_KEY", model: laptopModel.model }),
    environment: { MINIMAX_API_KEY: "local-only-key" },
  });
  const options = { preview, bots: () => [bot] };
  const previewOnly = connect(a, provider, { ...options, previewGrant: true, target });
  await previewOnly.client.tick();
  expect(a.queue.status().queued).toBe(1);
  expect(requests).toHaveLength(0);
  previewOnly.client.close();
  const { client } = connect(a, provider, { ...options, dataGrants: [{ ...laptopModel, file, target }] });
  try {
    await client.tick();
    await pending;
    const card = () => a.events.find(event => event.type === "request.opened");
    await vi.waitFor(() => expect(card(), JSON.stringify(a.events)).toBeDefined(), { timeout: 8000 });
    const opened = card()!;
    expect(opened).toMatchObject({ tool: paging ? "mcp__data__data_rows" : "mcp__data__data_describe", allowSession: false });
    expect(requests[0].tools.map((tool: any) => tool.function.name)).toEqual(paging ? ["data_data_describe", "data_data_rows"] : ["data_data_describe"]);
    expect(preview.run).not.toHaveBeenCalled();
    if (outcome === "replaced") file = "a".repeat(64);
    expect(await a.instance.adapter.respondToRequest(owner.threadId, opened.requestId!, { behavior: "allow" })).toBe("allowed-once");
    await vi.waitFor(() => expect(a.events.at(-1)).toMatchObject({ type: "turn.completed", ok: paging || outcome === "approved" }), { timeout: 8000 });
    expect(a.localChat).not.toHaveBeenCalled();
    if (!paging && outcome !== "approved") {
      expect(preview.run).toHaveBeenCalledTimes(outcome === "revoked" ? 1 : 0);
      expect(requests).toHaveLength(1);
    } else {
      expect(preview.run).toHaveBeenCalledExactlyOnceWith({ target: file, table: "sales", botId: bot.id, ...(paging ? { offset: 40 } : {}) }, expect.any(AbortSignal));
      expect(JSON.stringify(requests[1])).toContain("1543");
      expect(JSON.stringify(requests[1])).not.toMatch(/private-value|local-only-key/);
      expect(a.events.at(-2)).toMatchObject({ text: "Daily report complete" });
    }
  } finally {
    client.close();
    a.close();
    await provider.dispose();
  }
});

it("routes an enrolled Gemini chat through the signed laptop worker with the key confined to its provider request", async () => {
  const model = { ...laptopModel, driverKind: "geminiAgent", model: "gemini-2.5-flash" };
  const a = setup(model.driverKind);
  const models = { default: model.model, options: [{ id: model.model, label: model.model }] };
  Object.assign(a.instance, { models });
  const grant = { OPENBOT_GEMINI_WORKER_API: "1" };
  enableGeminiWorker(a.instance, grant);
  const laptop = { ...model, enabled: true, models } as unknown as ProviderInstance;
  enableGeminiWorker(laptop, { ...grant, GEMINI_API_KEY: "worker-only-key" });
  const request = vi.fn(async () => Response.json({
    candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: "Laptop reply" }] } }],
  }));
  vi.stubGlobal("fetch", request);
  const { client, actions } = connect(a, laptop, { models: [model] });
  try {
    const pending = a.instance.adapter.sendTurn({ threadId: "gemini", model: model.model, text: "hello", toolScope: { allow: [] } });
    expect(a.queue.offerLaptop([model])?.kind).toBe("chat");
    await client.tick();
    await pending;
    await vi.waitFor(() => expect(a.events).toContainEqual(expect.objectContaining({ type: "turn.completed", ok: true })));
    expect(JSON.stringify(actions)).not.toContain("worker-only-key");
    expect(request).toHaveBeenCalledTimes(1);
    expect(a.localChat).not.toHaveBeenCalled();
  } finally { client.close(); a.close(); }
});
