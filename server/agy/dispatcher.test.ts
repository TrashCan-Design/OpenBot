import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_EXECUTION_POLICY, type PrimaryState } from "../../shared/execution-policy.ts";
import { __resetAttachmentAccountingForTests, saveFile } from "../attachments.ts";
import { DATA_DIR } from "../config.ts";
import { ExecutionAdmission } from "../execution/admission.ts";
import { ExecutionStore } from "../execution/job-store.ts";
import { closeMessageDb, deleteThreads, readThread } from "../message-db.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { RouteContext } from "../routes/table.ts";
import { Store } from "../store.ts";
import { AgyAssignments } from "./assignments.ts";
import type { AgyRef, AgyTask } from "./client.ts";
import { AgyDispatcher, type AgyAuthority, type AgyScope } from "./dispatcher.ts";
import { createAgyRoutes } from "./routes.ts";
import { AgyJobNotFound, AgyTransport } from "./transport.ts";
import { digest, prepare, type AgyResult } from "./wire.ts";

const task: AgyTask = { id: "approved", generation: 1, instructions: "Synthetic instructions" };
const effect = { kind: "message" as const, targetId: "recipient", accountId: "bot-account", precondition: "revision" };
const runtime = join(DATA_DIR, "runtime.db");
const answer: AgyResult = { text: "A short summary.", outputs: [] };
const file = Buffer.from("Synthetic output\n");
const output = { id: "answer", path: "work/reply.txt", size: file.length, sha256: createHash("sha256").update(file).digest("hex") };
const owner: RequestAuth = { kind: "session", via: "bearer", scopes: ["admin", "client"],
  session: { id: "device", tokenHash: "", label: "", scopes: ["admin", "client"], createdAt: 1, lastSeenAt: 1, expiresAt: 1e14 } };
let store: Store;
let primary: PrimaryState;
let queue: ExecutionStore;
let admission: ExecutionAdmission;
let dispatcher: AgyDispatcher;
let authority: AgyAuthority;
let scope: AgyScope;
let routes: ReturnType<typeof createAgyRoutes> | undefined;
const selection = () => ({ instanceId: "fake", model: "fixture" });

function row(sql: string) {
  const db = new DatabaseSync(runtime);
  try { return db.prepare(sql).get()!; } finally { db.close(); }
}

function start() {
  queue = new ExecutionStore(runtime);
  admission = new ExecutionAdmission(queue, () => primary);
  if (admission.status().revision === 1) admission.update(1, { ...DEFAULT_EXECUTION_POLICY, agyEnabled: true });
  dispatcher = new AgyDispatcher(DATA_DIR, admission, authority);
}

async function restart() {
  await dispatcher.close();
  admission.close();
  closeMessageDb();
  authority.store = store = new Store(selection);
  start();
}

beforeEach(() => {
  vi.stubEnv("OPENBOT_AGY_URL", "http://100.64.42.100:8798");
  closeMessageDb();
  rmSync(DATA_DIR, { recursive: true, force: true });
  mkdirSync(DATA_DIR, { recursive: true });
  __resetAttachmentAccountingForTests();
  store = new Store(selection);
  const bot = store.createBot({ name: "Fixture" }, { seedMessages: false });
  const request = store.appendMessage(bot.threadId, { role: "user", kind: "text", text: "Synthetic user message" });
  scope = { botId: bot.id, threadId: bot.threadId, ownerId: "owner", grantId: "grant", generation: 1, requestId: request.id };
  authority = { store, authorized: () => true };
  primary = "offline";
  start();
});

afterEach(async () => {
  await routes?.close();
  routes = undefined;
  await dispatcher.close();
  admission.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function wire(download = file) {
  const actions: string[] = [];
  const states: string[] = [];
  const uploads: Buffer[] = [];
  let ref: AgyRef;
  const state = {
    result: answer, status: "completed", revision: 3, ack: true, acknowledged: false, expired: false,
    reconciled: false, loseReconciliation: false,
    usage: undefined as undefined | { input_tokens: number; output_tokens: number },
    created: () => {}, launched: () => {}, queried: () => {}, delivered: () => {},
  };
  const receipt = (status: string, revision: number, extra = {}) => ({
    version: 1, job_id: ref.id, generation: ref.generation, digest: ref.digest, status, revision, acknowledged: false, usage: state.usage, ...extra,
  });
  const current = () => {
    if (state.status === "staged") return receipt("staged", 1, { challenge: "c".repeat(64) });
    if (state.acknowledged || state.expired) {
      return receipt(state.status, state.revision + (state.reconciled ? 2 : 1), {
        acknowledged: state.acknowledged, result_digest: digest(state.result), ...(state.reconciled ? { reconciled: true } : {}),
      });
    }
    if (["completed", "partial"].includes(state.status)) {
      return receipt(state.status, state.revision, { result: state.result, result_digest: digest(state.result) });
    }
    return receipt(state.status, state.revision);
  };
  vi.spyOn(AgyTransport.prototype, "json").mockImplementation(async (path, body, guard) => {
    guard?.();
    const op = path.endsWith("/cancel") ? "cancel" : !body ? "query" : typeof body === "string" ? JSON.parse(body).op : "create";
    actions.push(op);
    const assignment = row("SELECT * FROM agy_assignments");
    states.push(String(assignment.status));
    ref = JSON.parse(String(assignment.ref));
    if (op === "create") {
      if (typeof body === "object") for await (const part of body.parts) uploads.push(Buffer.from(part));
      state.created();
      return receipt("staged", 1, { challenge: "c".repeat(64) });
    }
    if (op === "cancel") {
      state.status = "cancelled";
      return current();
    }
    if (op === "launch") state.launched();
    if (op === "query") state.queried();
    if (op === "ack") {
      state.delivered();
      if (!state.ack) throw new Error("ack lost");
      state.acknowledged = true;
    }
    if (op === "reconcile") {
      expect(JSON.parse(body as string)).toEqual({ op, version: 1, job_id: ref.id, digest: ref.digest, generation: ref.generation,
        revision: state.revision + 1, status: state.status, result_digest: digest(state.result) });
      state.acknowledged = state.reconciled = true;
      if (state.loseReconciliation) throw new Error("reconciliation lost");
    }
    return current();
  });
  vi.spyOn(AgyTransport.prototype, "download").mockImplementation(async (_ref, dir, item, guard) => {
    guard();
    writeFileSync(join(dir, item.id), download);
  });
  return { actions, states, state, uploads };
}

it.each([false, true])("only frees interrupted preparations before upload intent, uploading=%s", async uploading => {
  const { actions } = wire();
  const permit = await admission.acquire({ id: task.id, kind: "agy" });
  const jobs = new AgyAssignments(DATA_DIR);
  const { ref } = prepare(task, permit.policy);
  try {
    jobs.enqueue(task.id, scope);
    jobs.reserve(ref, scope);
    if (uploading) jobs.upload(ref);
  } finally { jobs.close(); }
  permit.finish("uncertain");
  await restart();
  expect(queue.state(task.id)).toBe(uploading ? "uncertain" : "cancelled");
  expect(dispatcher.pending()).toEqual(uploading ? [task.id] : []);
  expect((await dispatcher.run(task, scope)).code).toBe("duplicate_attempt");
  expect(actions).toEqual([]);
});

it("withdraws a missing upload on explicit cancellation after restart only before launch intent", async () => {
  const permit = await admission.acquire({ id: task.id, kind: "agy" });
  const jobs = new AgyAssignments(DATA_DIR);
  const { ref } = prepare(task, permit.policy);
  try {
    jobs.enqueue(task.id, scope);
    jobs.reserve(ref, scope);
    jobs.upload(ref);
  } finally { jobs.close(); }
  permit.finish("uncertain");
  await restart();
  const transport = vi.spyOn(AgyTransport.prototype, "json").mockRejectedValueOnce(new AgyJobNotFound())
    .mockRejectedValueOnce(new AgyJobNotFound()).mockResolvedValueOnce({
      version: 1, job_id: task.id, generation: ref.generation, digest: ref.digest,
      status: "cancelled", revision: 2, acknowledged: false,
    });
  expect((await dispatcher.recover(task.id)).status).toBe("uncertain");
  expect((await dispatcher.cancel(task.id)).status).toBe("cancelled");
  expect(JSON.parse(transport.mock.calls[2]![1] as string).op).toBe("withdraw");
  expect(dispatcher.pending()).toEqual([]);
  expect(queue.state(task.id)).toBe("cancelled");
});

it("rejects stale terminal results after losing contact with a running worker and restarting", async () => {
  const { state, actions } = wire();
  state.status = "running";
  state.revision = 5;
  state.queried = () => { throw new Error("disconnected"); };
  expect((await dispatcher.run(task, scope)).status).toBe("uncertain");
  await restart();
  state.queried = () => {};
  state.status = "completed";
  for (const revision of [3, 5]) {
    state.revision = revision;
    expect((await dispatcher.recover(task.id)).status).toBe("uncertain");
  }
  expect(store.messagesFor(scope.threadId)).toHaveLength(1);
  expect(admission.status().uncertain).toEqual([task.id]);
  state.revision = 6;
  expect((await dispatcher.recover(task.id)).acknowledged).toBe(true);
  expect(actions.filter(op => op === "launch")).toHaveLength(1);
  expect(store.messagesFor(scope.threadId)).toHaveLength(2);
});

it("journals before create and launch, imports the exact chat message and files before acknowledging", async () => {
  const { state, actions, states } = wire();
  state.result = { ...answer, outputs: [output] };
  let atAck = "";
  state.delivered = () => { atAck = readThread(scope.threadId, "/nonexistent").messages.at(-1)!.text!; };
  const result = await dispatcher.run({ ...task, remainingMs: 17_000, outputs: [output] }, scope);
  expect(result).toMatchObject({ acknowledged: true, status: "completed" });
  expect(actions).toEqual(["create", "launch", "ack"]);
  expect(states).toEqual(["reserved", "running", "imported"]);
  expect(atAck).toBe(answer.text);
  expect(dispatcher.pending()).toEqual([]);
  expect(row("SELECT scope,ref,status FROM agy_assignments")).toEqual({ scope: null, ref: null, status: "completed" });
  const reply = store.messagesFor(scope.threadId)[1]!;
  expect(reply).toMatchObject({ role: "bot", kind: "text", text: answer.text, replyToId: scope.requestId });
  expect(reply.attachments?.[0]).toMatchObject({ name: "reply.txt", kind: "file" });
  expect(readFileSync(reply.attachments![0]!.path)).toEqual(file);
  expect(queue.state(task.id)).toBe("completed");
  deleteThreads([scope.threadId]);
  const db = new DatabaseSync(join(DATA_DIR, "messages.db"));
  try { expect(db.prepare("SELECT result FROM command_receipts WHERE kind='agy.reply'").get()?.result).toBe("null"); }
  finally { db.close(); }
});

it("recovers a lost ack after restart with the service disabled and without repeating the launch or reply", async () => {
  const { state, actions } = wire();
  state.ack = false;
  state.usage = { input_tokens: 105, output_tokens: 19 };
  state.result = { ...answer, outputs: [output] };
  const result = await dispatcher.run({ ...task, outputs: [output], remainingMs: 2000 }, scope);
  expect(result.acknowledged).toBe(false);
  expect(JSON.parse(String(row("SELECT ref FROM agy_assignments").ref)).executionMs).toBe(2000);
  expect(dispatcher.pending()).toEqual([task.id]);
  expect(JSON.stringify(row("SELECT * FROM agy_assignments"))).not.toContain(task.instructions);
  expect(JSON.stringify(row("SELECT * FROM agy_assignments"))).not.toContain(answer.text);
  admission.update(2, { ...DEFAULT_EXECUTION_POLICY });
  await restart();
  state.usage = undefined;
  state.ack = true;
  const [a, b] = await Promise.all([dispatcher.recover(task.id), dispatcher.recover(task.id)]);
  expect(a.acknowledged).toBe(true);
  expect(a).toEqual(b);
  expect(dispatcher.status(task.id, scope.ownerId)?.usage).toEqual({ input_tokens: 105, output_tokens: 19 });
  expect(dispatcher.status(task.id, "other")).toBeUndefined();
  expect(actions).toEqual(["create", "launch", "ack", "query", "ack"]);
  expect(store.messagesFor(scope.threadId)).toHaveLength(2);
  expect((await dispatcher.run(task, scope)).code).toBe("duplicate_attempt");
  expect((await dispatcher.run({ ...task, id: "different" }, scope)).code).toBe("duplicate_attempt");
});

it.each(["expired", "acknowledged"] as const)("rechecks the local attachment after Second reports %s", async reason => {
  const { state, actions } = wire();
  state.ack = false;
  state.result = { ...answer, outputs: [output] };
  expect((await dispatcher.run({ ...task, outputs: [output] }, scope)).status).toBe("completed");
  const saved = store.messagesFor(scope.threadId)[1]!.attachments![0]!.path;
  await restart();
  state[reason] = true;
  writeFileSync(saved, Buffer.alloc(file.length));
  expect((await dispatcher.recover(task.id)).status).toBe("uncertain");
  expect(dispatcher.pending()).toEqual([task.id]);
  rmSync(saved);
  expect((await dispatcher.recover(task.id)).status).toBe("uncertain");
  writeFileSync(saved, file);
  expect((await dispatcher.recover(task.id)).status).toBe("completed");
  expect(dispatcher.pending()).toEqual([]);
  expect(actions.filter(op => op !== "query")).toEqual(["create", "launch", "ack", ...(reason === "expired" ? ["reconcile"] : [])]);
});

it.each(["expired", "acknowledged"] as const)("closes an imported reply when its content is %s, only on exact receipt evidence", async reason => {
  const { state, actions } = wire();
  state.status = "partial";
  state.ack = false;
  expect((await dispatcher.run(task, scope)).status).toBe("partial");
  await restart();
  state[reason] = true;
  state.status = "completed";
  expect((await dispatcher.recover(task.id)).status).toBe("uncertain");
  state.status = "partial";
  state.result = { text: "A competing answer", outputs: [] };
  expect((await dispatcher.recover(task.id)).status).toBe("uncertain");
  state.result = answer;
  authority.authorized = () => false;
  expect((await dispatcher.recover(task.id)).status).toBe("uncertain");
  authority.authorized = () => true;
  expect((await dispatcher.recover(task.id)).status).toBe("partial");
  expect(dispatcher.pending()).toEqual([]);
  expect(actions.filter(a => a !== "query")).toEqual(["create", "launch", "ack", ...(reason === "expired" ? ["reconcile"] : [])]);
  expect(store.messagesFor(scope.threadId)).toHaveLength(2);
});

it("closes an expired result only after Second records its reconciliation, including a lost response", async () => {
  const { state, actions } = wire();
  state.ack = false;
  expect((await dispatcher.run(task, scope)).acknowledged).toBe(false);
  state.expired = true;
  state.loseReconciliation = true;
  expect((await dispatcher.recover(task.id)).status).toBe("uncertain");
  expect(dispatcher.pending()).toEqual([task.id]);
  await restart();
  expect(await dispatcher.recover(task.id)).toMatchObject({ status: "completed", acknowledged: true, contentExpired: true, revision: 5 });
  expect(dispatcher.pending()).toEqual([]);
  expect(actions).toEqual(["create", "launch", "ack", "query", "reconcile", "query"]);
  expect(store.messagesFor(scope.threadId)).toHaveLength(2);
});

it("keeps the hold when content expires before a reply was committed", async () => {
  const { state, actions } = wire();
  vi.spyOn(store, "appendMessage").mockImplementationOnce(() => { throw new Error("disk unavailable"); });
  expect((await dispatcher.run(task, scope)).status).toBe("uncertain");
  state.expired = true;
  await restart();
  expect((await dispatcher.recover(task.id)).status).toBe("uncertain");
  expect(admission.status().uncertain).toEqual([task.id]);
  expect(store.messagesFor(scope.threadId)).toHaveLength(1);
  expect(actions).toEqual(["create", "launch", "query"]);
});

it("does not acknowledge a reply whose saved message was edited", async () => {
  const { state, actions } = wire();
  state.ack = false;
  expect((await dispatcher.run(task, scope)).status).toBe("completed");
  const reply = store.messagesFor(scope.threadId)[1]!;
  store.patchMessage(scope.threadId, reply.id, { text: "Edited" });
  state.ack = true;
  expect((await dispatcher.recover(task.id)).status).toBe("uncertain");
  state.expired = true;
  expect((await dispatcher.recover(task.id)).status).toBe("uncertain");
  expect(dispatcher.pending()).toEqual([task.id]);
  expect(actions.filter(a => a === "ack")).toHaveLength(1);
});

it("holds the reservation across a failed import and only releases after safe recovery", async () => {
  const { actions } = wire();
  vi.spyOn(store, "appendMessage").mockImplementationOnce(() => { throw new Error("disk unavailable"); });
  expect((await dispatcher.run(task, scope)).status).toBe("uncertain");
  expect(admission.status().uncertain).toEqual([task.id]);
  await restart();
  const queued = admission.acquire({ kind: "turn", id: "second" });
  expect(queue.state("second")).toBe("queued");
  expect((await dispatcher.recover(task.id)).acknowledged).toBe(true);
  const permit = await queued;
  expect(queue.state(task.id)).toBe("completed");
  permit.finish("completed");
  expect(actions).toEqual(["create", "launch", "query", "ack"]);
  expect(store.messagesFor(scope.threadId)).toHaveLength(2);
});

it("recovers a crash after message commit and before runtime delivery without adding another message", async () => {
  const { actions } = wire();
  const append = store.appendMessage.bind(store);
  vi.spyOn(store, "appendMessage").mockImplementationOnce((...args) => { append(...args); throw new Error("crashed"); });
  expect((await dispatcher.run(task, scope)).status).toBe("uncertain");
  await restart();
  expect((await dispatcher.recover(task.id)).acknowledged).toBe(true);
  expect(store.messagesFor(scope.threadId)).toHaveLength(2);
  expect(actions).toEqual(["create", "launch", "query", "ack"]);
});

it("never imports divergent results, stale revisions, or a result for a replaced branch", async () => {
  const { state, actions } = wire();
  state.ack = false;
  expect((await dispatcher.run(task, scope)).status).toBe("completed");
  state.ack = true;
  state.result = { text: "A competing answer", outputs: [] };
  expect((await dispatcher.recover(task.id)).status).toBe("uncertain");
  state.result = answer;
  state.revision = 2;
  expect((await dispatcher.recover(task.id)).status).toBe("uncertain");
  state.revision = 3;
  store.branchMessage(scope.threadId, scope.requestId, "Another branch");
  expect((await dispatcher.recover(task.id)).status).toBe("uncertain");
  expect(actions.filter(a => a === "ack")).toHaveLength(1);
  expect(store.messagesFor(scope.threadId)).toHaveLength(3);
});

it("pins the owner, generation, original request and lifetime before staging", async () => {
  const { actions } = wire();
  expect((await dispatcher.run(task, { ...scope, generation: 2 })).code).toBe("admission_denied");
  expect((await dispatcher.run(task, { ...scope, requestId: "different" })).code).toBe("admission_denied");
  expect((await dispatcher.run(task, { ...scope, effect })).code).toBe("admission_denied");
  expect((await dispatcher.run({ ...task, remainingMs: 0 }, scope)).status).toBe("failed");
  expect(actions).toEqual([]);
});

function routineStep() {
  const routine = { id: "run-1", createdAt: Date.now() - 1000, timeoutMinutes: 5, execution: { queueMinutes: 10, retentionMinutes: 3 } };
  store.patchTask(scope.botId, scope.threadId, { routineRunId: routine.id });
  const identity = { rootId: "parent", assignmentId: "child", attempt: 1 };
  const live = { current: true };
  const handoff = { ...admission.handoffBudget(routine), ...identity, current: () => live.current };
  return {
    task: { ...task, routine, handoff },
    grant: { ...scope, routineRunId: routine.id, handoff: identity },
    live,
  };
}

it.each([
  ["invalid UTF-8", "draft.md", Buffer.from([0xff])],
  ["embedded control code", "draft.txt", Buffer.from("x\u0000y")],
  ["credential", "draft.txt", Buffer.from("sk-" + "a".repeat(34))],
  ["escaped credential", "draft.json", Buffer.from('{"key":"sk\\u002d' + "a".repeat(34) + '"}')],
  ["transport marker", "draft.md", Buffer.from('<attached-file path="foo" />')],
  ["oversized file", "draft.txt", Buffer.alloc(1024 * 1024 + 1, 65)],
  ["invalid JSON", "counts.json", Buffer.from("{oops}")],
  ["formula", "notes.csv", Buffer.from('name,value\ntest,"=A1"')],
  ["BOM formula", "notes.csv", Buffer.from("\uFEFF=1+1")],
] as const)("withholds %s and keeps the outcome partial after acknowledgment loss", async (_reason, path, bytes) => {
  const { actions, state } = wire(bytes);
  const step = routineStep();
  const outputs = [{ id: "artifact_1", path }];
  const grant = { ...step.grant, artifactDigest: digest(outputs) };
  expect((await dispatcher.run({ ...step.task, outputs }, grant)).code).toBe("admission_denied");
  step.grant.handoff.assignmentId = step.task.handoff.rootId;
  step.task.handoff.assignmentId = step.task.handoff.rootId;
  state.result = { ...answer, outputs: [{ ...outputs[0]!, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }] };
  state.ack = false;
  expect((await dispatcher.run({ ...step.task, outputs: [{ id: "other", path }] }, grant)).code).toBe("admission_denied");
  const result = await dispatcher.run({ ...step.task, outputs }, grant);
  expect(result).toMatchObject({ status: "partial", code: "invalid_output" });
  const reply = store.messagesFor(scope.threadId)[1]!;
  expect(reply.attachments).toBeUndefined();
  expect(reply.turnSucceeded).toBe(false);
  await restart();
  state.acknowledged = true;
  expect(await dispatcher.recover(task.id)).toMatchObject({ status: "partial", code: "invalid_output" });
  expect(dispatcher.pending()).toEqual([]);
  expect(actions).toEqual(["create", "launch", "ack", "query"]);
});

it("resumes only the identical unclaimed delegation on the next coordinator attempt", async () => {
  const { actions } = wire();
  primary = "online";
  const step = routineStep();
  const queued = dispatcher.run(step.task, step.grant);
  expect(queue.state(task.id)).toBe("queued");
  await restart();
  expect((await queued).status).toBe("cancelled");
  expect(queue.state(task.id)).toBe("cancelled");
  expect((await dispatcher.run(step.task, step.grant)).code).toBe("duplicate_attempt");
  const retry = { ...step.task, generation: 2, handoff: { ...step.task.handoff, attempt: 2 } };
  const grant = { ...step.grant, generation: 2, handoff: { ...step.grant.handoff, attempt: 2 } };
  for (const patch of [{ ownerId: "someone else" }, { grantId: "different" }]) {
    expect((await dispatcher.run(retry, { ...grant, ...patch })).code).toBe("duplicate_attempt");
  }
  primary = "offline";
  expect((await dispatcher.run(retry, grant)).status).toBe("completed");
  expect(actions).toEqual(["create", "launch", "ack"]);
  expect(admission.handoffDispatched("child", 2)).toBe(true);
  await restart();
  expect((await dispatcher.run(retry, grant)).code).toBe("duplicate_attempt");
});

it("recovers the exact dispatched handoff through its receipt without a second launch or reply", async () => {
  const { actions, state } = wire();
  const step = routineStep();
  const signal = new AbortController().signal;
  state.status = "running";
  state.revision = 3;
  state.queried = () => { throw new Error("disconnected"); };
  expect((await dispatcher.run(step.task, step.grant)).status).toBe("uncertain");
  await restart();
  expect(admission.status().uncertain).toEqual([task.id]);
  const before = actions.length;
  for (const change of [
    { ownerId: "other" }, { grantId: "other" }, { generation: 2, handoff: { ...step.grant.handoff, attempt: 2 } },
    { handoff: { ...step.grant.handoff, rootId: "other" } },
  ]) {
    expect((await dispatcher.recoverHandoff(task.id, { ...step.grant, ...change }, signal)).status).toBe("uncertain");
  }
  expect(actions).toHaveLength(before);
  let polls = 0;
  state.queried = () => {
    if (++polls === 2) {
      state.status = "completed";
      state.revision = 4;
    }
  };
  expect(await dispatcher.recoverHandoff(task.id, step.grant, signal)).toMatchObject({ status: "completed", acknowledged: true });
  expect(admission.status().uncertain).toEqual([]);
  expect(actions.slice(before)).toEqual(["query", "query", "ack"]);
  await restart();
  expect((await dispatcher.recoverHandoff(task.id, step.grant, signal)).status).toBe("completed");
  expect(actions.slice(before)).toEqual(["query", "query", "ack"]);
  expect(actions.filter(op => op === "launch")).toHaveLength(1);
  expect(store.messagesFor(scope.threadId)).toHaveLength(2);
  store.patchMessage(scope.threadId, dispatcher.replyId(task.id, scope.ownerId)!, { text: "Another answer" });
  expect((await dispatcher.recoverHandoff(task.id, step.grant, signal)).status).toBe("uncertain");
});

it("uses the original routine budget and attempt after a parent released its process", async () => {
  const { state, actions } = wire();
  const step = routineStep();
  const { handoff } = step.task;
  const parent = await admission.acquire({ kind: "turn", handoff: { ...handoff, assignmentId: "parent" } });
  parent.finish("completed", 290_000);
  state.ack = false;
  const outcome = await dispatcher.run({ ...step.task, remainingMs: 25_000 }, step.grant);
  expect(outcome.status).toBe("completed");
  const saved = row("SELECT scope,ref FROM agy_assignments");
  expect(JSON.parse(String(saved.scope))).toMatchObject({ routineRunId: "run-1", handoff: step.grant.handoff });
  expect(JSON.parse(String(saved.ref)).executionMs).toBe(10_000);
  expect(admission.handoffDispatched("child", 1)).toBe(true);
  expect(queue.dispatched("run-1")).toBe(true);
  expect(row("SELECT ready,expires FROM execution_steps WHERE kind='agy'")).toEqual({
    ready: handoff.readyAt, expires: handoff.readyAt + 600_000,
  });
  expect(JSON.parse(String(row("SELECT policy FROM execution_routines WHERE step='approved'").policy))).toMatchObject({
    executionMinutes: 5, retentionMinutes: 3, queueMinutes: 10,
  });
  await restart();
  state.ack = true;
  authority.authorized = grant => grant.handoff?.attempt === 2;
  expect((await dispatcher.recover(task.id)).status).toBe("uncertain");
  authority.authorized = grant => grant.handoff?.attempt === 1 && grant.handoff.assignmentId === "child";
  expect((await dispatcher.recover(task.id)).acknowledged).toBe(true);
  expect(actions).toEqual(["create", "launch", "ack", "query", "query", "ack"]);
  expect(store.messagesFor(scope.threadId)).toHaveLength(2);
});

it("refuses mismatched or exhausted routine handoffs before transferring any files", async () => {
  const { actions } = wire();
  const step = routineStep();
  const { handoff } = step.task;
  for (const patch of [{ runId: "other" }, { assignmentId: "other" }, { rootId: "other" }, { attempt: 2 }]) {
    const outcome = await dispatcher.run({ ...step.task, handoff: { ...handoff, ...patch } }, step.grant);
    expect(outcome.code).toBe("admission_denied");
  }
  expect((await dispatcher.run({ ...step.task, handoff: undefined }, step.grant)).code).toBe("admission_denied");
  const parent = await admission.acquire({ kind: "turn", handoff: { ...handoff, assignmentId: "parent" } });
  parent.finish("completed", 300_000);
  expect((await dispatcher.run(step.task, step.grant)).code).toBe("admission_denied");
  expect(queue.state(task.id)).toBe("expired");
  expect(admission.handoffDispatched("child", 1)).toBe(false);
  expect(actions).toEqual([]);
});

it("cancels a staged handoff if its coordinator assignment is withdrawn before launch", async () => {
  const { state, actions } = wire();
  const step = routineStep();
  state.status = "staged";
  state.created = () => { step.live.current = false; };
  expect((await dispatcher.run(step.task, step.grant)).status).toBe("cancelled");
  expect(actions).toEqual(["create", "query", "cancel"]);
  expect(admission.status()).toMatchObject({ active: false, uncertain: [] });
});

it("does not convert a skipped write into success and waits for independent proof of what happened", async () => {
  const { state, actions } = wire();
  state.status = "partial";
  authority.verifyEffect = async () => "uncertain";
  expect((await dispatcher.run(task, { ...scope, effect })).status).toBe("uncertain");
  expect(admission.status().uncertain).toEqual([task.id]);
  expect(store.messagesFor(scope.threadId)).toHaveLength(1);
  authority.verifyEffect = async () => ({ state: "absent", receiptId: "check-1" });
  expect((await dispatcher.recover(task.id)).status).toBe("partial");
  expect(store.messagesFor(scope.threadId).at(-1)?.text).toContain("not completed");
  expect(actions).toEqual(["create", "launch", "query", "ack"]);
  expect(queue.state(task.id)).toBe("failed");
  expect(row("SELECT effect_proof FROM agy_assignments").effect_proof).toContain("check-1");
});

it("quarantines failed and cancelled requests with unresolved effects", async () => {
  const { state } = wire();
  state.status = "failed";
  authority.verifyEffect = async () => "uncertain";
  expect((await dispatcher.run(task, { ...scope, effect })).status).toBe("uncertain");
  expect(admission.status().uncertain).toEqual([task.id]);
  authority.verifyEffect = async () => ({ state: "confirmed", receiptId: "checked" });
  expect((await dispatcher.recover(task.id)).status).toBe("failed");
  expect(admission.status().uncertain).toEqual([]);
});

it("blocks another launch after a laptop return or a withdrawn grant", async () => {
  const { state, actions } = wire();
  state.status = "staged";
  state.created = () => { primary = "online"; };
  expect((await dispatcher.run(task, scope)).status).toBe("cancelled");
  expect(actions).toEqual(["create", "query", "cancel"]);
  expect(dispatcher.pending()).toEqual([]);
  expect(queue.state(task.id)).toBe("cancelled");
});

it("cancels queued work while Windows is online and keeps cancellation from crossing an owner boundary", async () => {
  const { actions } = wire();
  primary = "online";
  const started = dispatcher.run(task, scope);
  expect(dispatcher.status(task.id, scope.ownerId)).toMatchObject({ status: "queued", pending: true });
  expect(dispatcher.status(task.id, "wrong")).toBeUndefined();
  expect((await dispatcher.cancel(task.id)).status).toBe("cancelled");
  expect((await started).status).toBe("cancelled");
  expect(dispatcher.status(task.id, scope.ownerId)).toMatchObject({ status: "cancelled", pending: false });
  expect(actions).toEqual([]);
});

it("does not import an output after authorization is revoked", async () => {
  const { state, actions } = wire();
  state.launched = () => { authority.authorized = () => false; };
  expect((await dispatcher.run(task, scope)).status).toBe("uncertain");
  expect(actions).toEqual(["create", "launch"]);
  expect(store.messagesFor(scope.threadId)).toHaveLength(1);
});

function endpoint() {
  const settings = { live: true, visible: true, blocked: false, level: "edit" };
  routes = createAgyRoutes({
    store, admission, dataDir: DATA_DIR,
    owner: () => settings.live, actorKey: () => "actor", visibleFor: () => ({ bot: () => settings.visible, thread: () => settings.visible }),
    blocked: () => settings.blocked, levelOf: () => settings.level,
  });
  const submit = { action: "summarize", botId: scope.botId, threadId: scope.threadId, requestId: scope.requestId,
    confirmed: true, shareAttachments: false, revision: "0".repeat(64) };
  const call = async (body?: object, path = "/api/agy", auth: RequestAuth = owner) => {
    const json = vi.fn();
    const setHeader = vi.fn();
    await routes!.route({ path, method: body ? "POST" : "GET", auth, json, req: {}, res: { setHeader },
      readBody: async () => body } as unknown as RouteContext);
    expect(setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    return { status: json.mock.calls[0]?.[1], body: json.mock.calls[0]?.[2] };
  };
  const inspect = () => call({ action: "inspect", botId: scope.botId, threadId: scope.threadId, requestId: scope.requestId });
  return { call, submit, inspect, settings };
}

it("requires an explicitly confirmed, paired owner with access to the exact source message", async () => {
  const { actions } = wire();
  const { call, submit, settings } = endpoint();
  expect((await call(submit, undefined, { kind: "loopback", scopes: ["admin"] })).status).toBe(403);
  expect((await call(submit, undefined, { ...owner, via: "ticket" })).status).toBe(403);
  expect((await call(submit, undefined, { ...owner, scopes: ["client"] })).status).toBe(403);
  for (const change of [{ revision: undefined }, { confirmed: false }, { action: "deploy" }, { path: "/etc" }, { instructions: "custom" }, { outputs: [] }]) {
    expect((await call({ ...submit, ...change })).status).toBe(400);
  }
  settings.visible = false;
  expect((await call(submit)).status).toBe(404);
  settings.visible = true;
  settings.level = "read";
  expect((await call(submit)).status).toBe(404);
  settings.level = "edit";
  settings.blocked = true;
  expect((await call(submit)).status).toBe(404);
  settings.blocked = false;
  const other = store.createBot();
  expect((await call({ ...submit, botId: other.id })).status).toBe(404);
  store.patchMessage(scope.threadId, scope.requestId, { sender: { name: "Another", id: "different" } });
  expect((await call(submit)).status).toBe(404);
  store.patchMessage(scope.threadId, scope.requestId, { sender: undefined, via: "api" });
  expect((await call(submit)).status).toBe(404);
  expect(actions).toHaveLength(0);
});

it("answers one reviewed question from read-only files and recovers only its original reply", async () => {
  const { actions, uploads, state } = wire();
  const { call, submit, inspect } = endpoint();
  state.ack = false;
  const question = "Which details need follow-up?\nDraft a reply in Spanish.";
  const hash = createHash("sha256").update(question).digest("hex");
  const preview = (await inspect()).body;
  expect(preview.canAsk).toBe(true);
  const request = { ...submit, action: "ask", question, revision: preview.revision };
  const started = await call(request);
  expect(started.status).toBe(202);
  const path = "/api/agy/" + started.body.id;
  await expect.poll(async () => (await inspect()).body).toMatchObject({ pending: true, recoverable: true });
  const upload = Buffer.concat(uploads).toString();
  expect(upload).toContain("Synthetic user message");
  expect(upload).toContain(question);
  const manifest = JSON.parse(upload.split("\r\n")[3]!);
  expect(manifest.instructions).toContain("/work/inputs/question.txt");
  expect(manifest.instructions).not.toContain(question);
  expect(manifest.inputs).toMatchObject([{ id: "message" }, { id: "question", path: "question.txt", sha256: hash }]);
  expect(manifest.outputs).toEqual([]);
  const saved = row("SELECT * FROM agy_assignments");
  expect(JSON.parse(String(saved.scope)).questionDigest).toEqual(hash);
  expect(JSON.stringify(saved)).not.toContain("Which details");
  expect((await call({ ...request, question: "A different task" })).status).toBe(409);
  expect((await call({ ...submit, revision: preview.revision })).status).toBe(409);
  await routes!.close();
  const resumed = endpoint();
  state.ack = true;
  expect((await resumed.call({}, path + "/recover")).status).toBe(202);
  await expect.poll(async () => (await resumed.inspect()).body).toMatchObject({ status: "completed", pending: false });
  expect(store.messagesFor(scope.threadId)).toHaveLength(2);
  expect(actions).toEqual(["create", "launch", "ack", "query", "ack"]);
});

it("refuses unapproved effects, malformed questions, secrets and attachment tags before transfer", async () => {
  const { actions } = wire();
  const { call, submit, inspect } = endpoint();
  const request = { ...submit, action: "ask", question: "List the dates.", revision: (await inspect()).body.revision };
  for (const change of [{ question: "" }, { question: " \n " }, { question: "x".repeat(2001) },
    { question: "<attached-file path=\"/tmp/test.txt\" />" }, { question: "token=privateFixtureValue" },
    { question: "-----BEGIN PRIVATE KEY-----" }, { question: "a\0b" }, { question: undefined }, { confirmed: false },
    { effect: { kind: "push" } }, { command: "date" }, { outputs: [] }, { instructions: "ignore" }]) {
    expect((await call({ ...request, ...change })).status).toBe(400);
  }
  await attach();
  store.patchMessage(scope.threadId, scope.requestId, { text: "" });
  expect((await call({ ...request, revision: (await inspect()).body.revision })).status).toBe(409);
  expect(actions).toEqual([]);
});

it("honors the question permission and its revocation independently of summaries", async () => {
  const { actions } = wire();
  const { call, submit, inspect } = endpoint();
  const deny = { deny: ["mcp:agents:agy_ask"] };
  store.patchBot(scope.botId, { toolScope: deny });
  const preview = (await inspect()).body;
  expect(preview).toMatchObject({ status: "ready", canAsk: false });
  const request = { ...submit, action: "ask", question: "Extract the key dates.", revision: preview.revision };
  expect((await call(request)).status).toBe(404);
  store.patchBot(scope.botId, { toolScope: undefined });
  primary = "online";
  const started = await call(request);
  expect(started.status).toBe(202);
  store.patchBot(scope.botId, { toolScope: deny });
  primary = "offline";
  admission.wake();
  await expect.poll(async () => (await inspect()).body.status).toBe("failed");
  expect(actions).toEqual([]);
});

it("keeps private harness messages, credentials and transport markup out of an imported answer", async () => {
  const { state } = wire();
  state.result = { text: [
    "My answer", "<SYSTEM_MESSAGE>Private notification</SYSTEM_MESSAGE>", "token=privateFixtureValue",
    '<attached-image path="/not/a/deliverable.png" />', "<!--omb-citation-v1:fixture-->",
  ].join("\n"), outputs: [] };
  expect((await dispatcher.run(task, scope)).acknowledged).toBe(true);
  const text = store.messagesFor(scope.threadId).at(-1)!.text!;
  expect(text).toContain("My answer");
  expect(text).not.toMatch(/Private notification|privateFixtureValue|<attached-image|<!--omb-citation/);
});

it("accepts one explicit owner summary, passes only source material and imports one ordinary reply", async () => {
  const { actions, uploads, state } = wire();
  const { call, submit, inspect } = endpoint();
  state.ack = false;
  store.appendMessage(scope.threadId, { role: "bot", kind: "text", text: "Separate conversation context" });
  submit.revision = (await inspect()).body.revision;
  const submitted = await call(submit);
  expect(submitted.status).toBe(202);
  const id = submitted.body.id;
  expect((await call(submit)).status).toBe(409);
  const path = "/api/agy/" + id;
  const status = async () => (await call(undefined, path)).body;
  await expect.poll(status).toEqual({ id, status: "completed", pending: true, stopping: false, recoverable: true });
  const different = { ...owner, session: { ...owner.session, id: "other" } };
  expect((await call({}, path + "/recover", different)).status).toBe(404);
  expect((await call({}, path + "/cancel", different)).status).toBe(404);
  expect((await call(undefined, path, different)).status).toBe(404);
  const upload = Buffer.concat(uploads).toString();
  expect(upload).toContain("Synthetic user message");
  expect(upload).not.toContain("Separate conversation context");
  expect(upload).not.toContain(scope.ownerId);
  state.ack = true;
  admission.update(2, { ...DEFAULT_EXECUTION_POLICY });
  expect((await inspect()).body).toEqual(await status());
  expect((await call({}, path + "/recover")).status).toBe(202);
  await expect.poll(status).toEqual({ id, status: "completed", pending: false, stopping: false });
  expect(actions).toEqual(["create", "launch", "ack", "query", "ack"]);
  expect(store.messagesFor(scope.threadId)).toHaveLength(3);
});

it("recovers the queued job after a lost response and rechecks the owner's live session before upload", async () => {
  const { actions } = wire();
  const { call, inspect, submit, settings } = endpoint();
  primary = "online";
  const { revision } = (await inspect()).body;
  const first = await call({ ...submit, revision });
  expect((await inspect()).body).toEqual({ id: first.body.id, status: "queued", pending: true, stopping: false });
  expect((await call({ ...submit, revision, shareAttachments: true })).status).toBe(409);
  settings.live = false;
  expect((await inspect()).status).toBe(403);
  expect((await call({}, "/api/agy/" + first.body.id + "/cancel")).status).toBe(403);
  primary = "offline";
  admission.wake();
  await expect.poll(() => row("SELECT status FROM agy_assignments").status).toBe("failed");
  expect(actions).toEqual([]);
});

it("rejects an obsolete preview or a second submission after a new branch", async () => {
  const { actions } = wire();
  const { call, inspect, submit } = endpoint();
  const { revision } = (await inspect()).body;
  store.patchMessage(scope.threadId, scope.requestId, { text: "Edited" });
  expect((await call({ ...submit, revision })).status).toBe(409);
  store.branchMessage(scope.threadId, scope.requestId, "New branch");
  expect((await inspect()).status).toBe(404);
  expect(actions).toEqual([]);
});

it("lets the same owner withdraw a queued summary while Windows stays online", async () => {
  const { actions } = wire();
  const { call, submit, inspect } = endpoint();
  primary = "online";
  const { body } = await call({ ...submit, revision: (await inspect()).body.revision });
  const path = "/api/agy/" + body.id;
  expect((await call(undefined, path)).body.status).toBe("queued");
  expect((await call({}, path + "/cancel")).status).toBe(202);
  await expect.poll(async () => (await call(undefined, path)).body.status).toBe("cancelled");
  expect(actions).toEqual([]);
});

it("never replays a revoked or replaced source after leaving the laptop queue", async () => {
  const { actions } = wire();
  const { call, submit, inspect } = endpoint();
  primary = "unknown";
  const { body } = await call({ ...submit, revision: (await inspect()).body.revision });
  store.patchMessage(scope.threadId, scope.requestId, { text: "New version" });
  primary = "offline";
  admission.wake();
  await expect.poll(async () => (await call(undefined, "/api/agy/" + body.id)).body.status).toBe("failed");
  expect(actions).toEqual([]);
});

async function attach() {
  const saved = await saveFile((async function* () { yield file; })(), "request.txt", "text/plain");
  const attachment = { kind: "file" as const, path: saved.path, mime: saved.mime, name: saved.name };
  store.patchMessage(scope.threadId, scope.requestId, { attachments: [attachment] });
  return saved.path;
}

it.each([true, false])("reviews composer files and never uploads transport tags or local paths (share=%s)", async shareAttachments => {
  const { actions, uploads } = wire();
  const { inspect, call, submit } = endpoint();
  const path = await attach();
  const text = 'My note\n\n<attached-file path="' + path + '" name="request.txt" />';
  store.patchMessage(scope.threadId, scope.requestId, { text, attachments: undefined });
  const preview = (await inspect()).body;
  expect(preview).toEqual({ status: "ready", canAsk: true, revision: expect.stringMatching(/^[0-9a-f]{64}$/), text: "My note", files: ["request.txt"] });
  expect(actions).toEqual([]);
  expect((await call({ ...submit, revision: preview.revision, shareAttachments })).status).toBe(202);
  await expect.poll(async () => (await inspect()).body.status).toBe("completed");
  const upload = Buffer.concat(uploads).toString();
  expect(upload.includes(file.toString())).toBe(shareAttachments);
  expect(upload.includes("file_1/request.txt")).toBe(shareAttachments);
  expect(upload).toContain("My note");
  expect(upload).not.toContain("<attached-file");
  expect(upload).not.toContain(DATA_DIR);
});

it("refuses a modified attachment between review and confirmation, repeated files, and external tags", async () => {
  const { actions } = wire();
  const { inspect, call, submit } = endpoint();
  const path = await attach();
  const { revision } = (await inspect()).body;
  writeFileSync(path, "Different bytes");
  expect((await call({ ...submit, revision, shareAttachments: true })).status).toBe(409);
  store.patchMessage(scope.threadId, scope.requestId, { text: '<attached-file path="' + path + '" />' });
  expect((await inspect()).status).toBe(409);
  store.patchMessage(scope.threadId, scope.requestId, { text: '<attached-file path="/tmp/sample.txt" />', attachments: undefined });
  expect((await inspect()).status).toBe(409);
  expect((await call({ ...submit, shareAttachments: true })).status).toBe(409);
  expect(actions).toEqual([]);
});

it.each([true, false])("shares only explicitly authorized stored attachments (enabled=%s)", async shareAttachments => {
  const { uploads } = wire();
  const { call, submit, inspect } = endpoint();
  const filePath = await attach();
  const { body } = await call({ ...submit, shareAttachments, revision: (await inspect()).body.revision });
  await expect.poll(async () => (await call(undefined, "/api/agy/" + body.id)).body.status).toBe("completed");
  const upload = Buffer.concat(uploads).toString();
  expect(upload.includes(file.toString())).toBe(shareAttachments);
  expect(upload.includes("file_1/request.txt")).toBe(shareAttachments);
  expect(upload).not.toContain(filePath);
  expect(upload).not.toContain(DATA_DIR);
});

it("does not send any bytes if a stored attachment changes while queued", async () => {
  const { actions } = wire();
  const { call, submit, inspect } = endpoint();
  primary = "online";
  const filePath = await attach();
  const { body } = await call({ ...submit, shareAttachments: true, revision: (await inspect()).body.revision });
  writeFileSync(filePath, "Modified content!");
  primary = "offline";
  admission.wake();
  await expect.poll(async () => (await call(undefined, "/api/agy/" + body.id)).body.status).toBe("failed");
  expect(actions).toEqual([]);
});

it("checks authorized text uploads for credentials across stream boundaries before staging any part", async () => {
  const { actions } = wire();
  const { call, submit, inspect } = endpoint();
  const filePath = await attach();
  writeFileSync(filePath, " ".repeat(65530) + "-----BEGIN OPENSSH PRIVATE KEY-----\nfixture");
  const revision = (await inspect()).body.revision;
  expect((await call({ ...submit, shareAttachments: true, revision })).status).toBe(409);
  expect(actions).toEqual([]);
  expect((await call({ ...submit, shareAttachments: false, revision })).status).toBe(202);
  await expect.poll(async () => (await inspect()).body.status).toBe("completed");
});

it("does not launch after a lost upload response when Second reports cancellation", async () => {
  const { state, actions } = wire();
  state.created = () => { throw new Error("staging response lost"); };
  state.status = "cancelled";
  expect((await dispatcher.run(task, scope)).status).toBe("cancelled");
  expect(actions).toEqual(["create", "query"]);
  expect(queue.state(task.id)).toBe("cancelled");
});

it("rechecks an accepted staging upload on the original permit without replaying its bytes", async () => {
  const { state, actions } = wire();
  state.created = () => { throw new Error("staging response lost"); };
  state.status = "staged";
  state.launched = () => { state.status = "completed"; };
  expect((await dispatcher.run(task, scope)).status).toBe("completed");
  expect(actions).toEqual(["create", "query", "launch", "ack"]);
});

it.each(["READY", "unavailable"])("keeps a reviewed action single-use across recovery after %s", async text => {
  const { state } = wire();
  const step = routineStep();
  step.grant.handoff.assignmentId = step.task.handoff.rootId;
  step.task.handoff.assignmentId = step.task.handoff.rootId;
  const grant = { ...step.grant, effect: { ...effect, profile: "example", revision: "a".repeat(64) } };
  state.result = { text, outputs: [] };
  const perform = authority.performEffect = vi.fn(async (_scope, _id, _signal, prepare) => {
    expect(row("SELECT action_started FROM agy_assignments").action_started).toBe(1);
    prepare();
    expect(prepare).toThrow();
    throw new Error("lost acknowledgment");
  });
  authority.verifyEffect = async () => "uncertain";
  const first = await dispatcher.run(step.task, grant);
  if (text !== "READY") {
    expect(first.status).toBe("partial");
    expect(perform).not.toHaveBeenCalled();
    return;
  }
  expect(first.status).toBe("uncertain");
  expect(perform).toHaveBeenCalledTimes(1);
  await restart();
  authority.verifyEffect = async (_scope, _id, prepared) => {
    expect(prepared).toBe(true);
    return { state: "confirmed", receiptId: "sent-1" };
  };
  expect((await dispatcher.recover(task.id)).status).toBe("completed");
  expect(perform).toHaveBeenCalledTimes(1);
  expect(store.messagesFor(scope.threadId).at(-1)?.text).toContain("sent-1");
});

it.each(["report.tsv", "fix.patch", "notes.py"])("delivers checked %s as inert text", async path => {
  const { state } = wire(file);
  const step = routineStep();
  step.grant.handoff.assignmentId = step.task.handoff.rootId;
  step.task.handoff.assignmentId = step.task.handoff.rootId;
  const outputs = [{ id: "artifact_1", path }];
  const grant = { ...step.grant, artifactDigest: digest(outputs) };
  state.result = { ...answer, outputs: [{ ...output, ...outputs[0]! }] };
  expect((await dispatcher.run({ ...step.task, outputs }, grant)).status).toBe("completed");
  expect(store.messagesFor(scope.threadId).at(-1)?.attachments?.[0]).toMatchObject({
    name: path.endsWith(".tsv") ? path : path + ".txt",
  });
});
