import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_EXECUTION_POLICY } from "../../shared/execution-policy.ts";
import { DATA_DIR } from "../config.ts";
import { ExecutionStore } from "../execution/job-store.ts";
import { closeMessageDb } from "../message-db.ts";
import type { RequestAuth } from "../request-auth.ts";
import { SharedComputerNotLeasedError } from "../shared-computers.ts";
import type { RouteContext } from "../routes/table.ts";
import { createOwnerFileReviewRoutes } from "../routes/owner-file-reviews.ts";
import { sharedFileComputerHeld } from "../shared-file-effect-claims.ts";
import type { SharedComputers } from "../shared-computers.ts";
import { Store } from "../store.ts";
import { AgyAssignments, type AgyScope } from "./assignments.ts";
import type { AgyDelivery } from "./client.ts";
import { importReply } from "./delivery.ts";
import type { AgyDispatcher } from "./dispatcher.ts";
import { createAgyFileEffects, type AgyFileEffectBridge, type AgyFileTarget } from "./file-effects.ts";
import { digest, prepare } from "./wire.ts";

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const jobId = digest("single-file-effect");
const target: AgyFileTarget = {
  computerId: "0bb9ddba-6cfd-41f6-a89f-6b3a5b788ecb",
  folderId: "1bb9ddba-6cfd-41f6-a89f-6b3a5b788ecb",
  path: "notes/review.md",
};
const owner: RequestAuth = { kind: "session", via: "bearer", scopes: ["admin", "client"],
  session: { id: "device", tokenHash: "", label: "", scopes: ["admin", "client"], createdAt: 1,
    lastSeenAt: 1, expiresAt: 1e14 } };
let store: Store;
let jobs: AgyAssignments;
let execution: ExecutionStore;
let effects: ReturnType<typeof createAgyFileEffects>;
let baseSha: string;
let currentSha: string;
let expectedContent: string;
let writeCount: number;
let readCount: number;
let readFails: boolean;
let writeReplyLost: boolean;
let writeNeverLeased: boolean;
let visible: boolean;
let level: string;
let live: boolean;

function bridge(): AgyFileEffectBridge {
  return {
    async inspect(_auth, requested) {
      expect(requested).toEqual(target);
      return { sha256: currentSha, desktopKey: hash("desktop") };
    },
    async write(_auth, requested, content, expectedSha256, active) {
      expect(requested).toEqual(target);
      expect(expectedSha256).toBe(baseSha);
      expect(active()).toBe(true);
      expect(content).toBe(expectedContent);
      if (writeNeverLeased) throw new SharedComputerNotLeasedError("Computer busy");
      writeCount++;
      currentSha = hash(content);
      if (writeReplyLost) throw new Error("Desktop reply lost");
    },
    async read(_auth, requested) {
      expect(requested).toEqual(target);
      readCount++;
      if (readFails) throw new Error("read unavailable");
      return { sha256: currentSha, desktopKey: hash("desktop") };
    },
  };
}
function start(fileBridge = bridge()) {
  effects = createAgyFileEffects({
    dataDir: DATA_DIR, dispatcher: { artifactSource: (id: string) => jobs.artifactSource(id) } as AgyDispatcher,
    store, bridge: fileBridge, owner: () => live, actorKey: () => "actor",
    visibleFor: () => ({ bot: () => visible, thread: () => visible }), levelOf: () => level,
  });
}
async function call(body: object, auth: RequestAuth = owner) {
  const json = vi.fn();
  await effects.route({ path: "/api/agy/file-effects", method: "POST", auth, json, req: {},
    res: { setHeader: vi.fn() }, readBody: async () => body } as unknown as RouteContext);
  return { status: json.mock.calls[0]?.[1], body: json.mock.calls[0]?.[2] };
}
async function completedArtifact(text = "Reviewed wording.\n") {
  expectedContent = text;
  const bot = store.createBot({ name: "Fixture" }, { seedMessages: false });
  const source = store.appendMessage(bot.threadId, { role: "user", kind: "text", text: "@AGY+out(draft.md) Write a review." });
  const outputs = [{ id: "artifact_1", path: "draft.md" }];
  const scope: AgyScope = {
    ownerId: "delegation-owner", botId: bot.id, threadId: bot.threadId, requestId: source.id,
    grantId: "reviewed", generation: 1, artifactDigest: digest(outputs),
    handoff: { rootId: "root", assignmentId: "root", attempt: 1 },
  };
  const { ref } = prepare({ id: jobId, generation: 1, instructions: "Fixture", outputs }, DEFAULT_EXECUTION_POLICY);
  const content = Buffer.from(text);
  const result: AgyDelivery = { ref, revision: 3, resultDigest: digest({ text: "Done", outputs: [
    { ...outputs[0], size: content.length, sha256: hash(content) },
  ] }), text: "Done", partial: false, outputs: [{
    ...outputs[0]!, size: content.length, sha256: hash(content),
    open: async function* () { yield content; },
  }] };
  jobs.enqueue(jobId, scope);
  jobs.reserve(ref, scope);
  jobs.upload(ref);
  jobs.launch(ref, 1);
  jobs.accept(result);
  const reply = await importReply(store, scope, result, () => {}, false);
  jobs.delivered(result, reply);
  jobs.record(jobId, { status: "completed", revision: 4, resultDigest: result.resultDigest, acknowledged: true }, true);
  return { reply, scope };
}

beforeEach(() => {
  closeMessageDb();
  rmSync(DATA_DIR, { recursive: true, force: true });
  mkdirSync(DATA_DIR, { recursive: true });
  execution = new ExecutionStore(join(DATA_DIR, "runtime.db"));
  store = new Store(() => ({ instanceId: "fake", model: "fixture" }));
  jobs = new AgyAssignments(DATA_DIR);
  baseSha = hash("old file");
  currentSha = baseSha;
  expectedContent = "Reviewed wording.\n";
  writeCount = 0;
  readCount = 0;
  readFails = false;
  writeReplyLost = false;
  writeNeverLeased = false;
  visible = true;
  level = "edit";
  live = true;
  start();
});
afterEach(() => {
  effects.close();
  jobs.close();
  execution.close();
  closeMessageDb();
});

it("requires paired owner review of exact artifact and base hash, then writes once and reads back", async () => {
  await completedArtifact();
  expect(await call({ action: "eligibility", jobId })).toMatchObject({ status: 200, body: { effectReady: true } });
  const preview = await call({ action: "inspect", jobId, target });
  expect(preview).toMatchObject({ status: 200, body: {
    content: "Reviewed wording.\n", name: "draft.md", sha256: hash("Reviewed wording.\n"), baseSha256: baseSha, target,
  } });
  expect((await call({ action: "commit", jobId, target, baseSha256: baseSha, revision: "0".repeat(64), confirmed: true })).status).toBe(409);
  expect((await call({ action: "commit", jobId, target, baseSha256: baseSha, revision: preview.body.revision, confirmed: false })).status).toBe(400);
  expect(writeCount).toBe(0);
  expect((await call({ action: "commit", jobId, target, baseSha256: baseSha, revision: preview.body.revision, confirmed: true })).body.status).toBe("confirmed");
  expect(writeCount).toBe(1);
  expect(readCount).toBe(1);
  const db = new DatabaseSync(join(DATA_DIR, "runtime.db"));
  try {
    expect(db.prepare("SELECT target,base_sha,desired_sha,revision FROM agy_file_effects WHERE job_id=?").get(jobId))
      .toEqual({ target: "", base_sha: "", desired_sha: "", revision: "" });
    expect(db.prepare("SELECT artifact_source FROM agy_assignments WHERE id=?").get(jobId))
      .toEqual({ artifact_source: null });
  } finally { db.close(); }
  expect((await call({ action: "eligibility", jobId })).body.effectReady).toBe(false);
  expect((await call({ action: "commit", jobId, target, baseSha256: baseSha, revision: preview.body.revision, confirmed: true })).status).toBe(409);
  effects.close();
  start();
  expect((await call({ action: "status", jobId })).body.status).toBe("confirmed");
  expect((await call({ action: "recover", jobId })).body.status).toBe("confirmed");
  expect(writeCount).toBe(1);
});

it("preserves a UTF-8 byte order mark in a reviewed artifact", async () => {
  const content = "\uFEFFReviewed wording.\r\n";
  await completedArtifact(content);
  const preview = await call({ action: "inspect", jobId, target });
  expect(preview.body.content).toBe(content);
  expect((await call({ action: "commit", jobId, target, baseSha256: baseSha,
    revision: preview.body.revision, confirmed: true })).body.status).toBe("confirmed");
  expect(currentSha).toBe(hash(content));
});

it("recovers a reported write through read only after restart", async () => {
  await completedArtifact();
  const preview = await call({ action: "inspect", jobId, target });
  readFails = true;
  const started = await call({ action: "commit", jobId, target, baseSha256: baseSha, revision: preview.body.revision, confirmed: true });
  expect(started).toMatchObject({ status: 202, body: { status: "uncertain" } });
  expect(writeCount).toBe(1);
  effects.close();
  start();
  expect((await call({ action: "inspect", jobId, target })).status).toBe(409);
  expect((await call({ action: "commit", jobId, target, baseSha256: baseSha,
    revision: preview.body.revision, confirmed: true })).status).toBe(409);
  expect(writeCount).toBe(1);
  readFails = false;
  expect((await call({ action: "recover", jobId })).body.status).toBe("confirmed");
  expect(writeCount).toBe(1);
});

it("keeps a lost desktop write reply uncertain even when readback matches", async () => {
  await completedArtifact();
  const preview = await call({ action: "inspect", jobId, target });
  writeReplyLost = true;
  expect((await call({ action: "commit", jobId, target, baseSha256: baseSha,
    revision: preview.body.revision, confirmed: true })).body.status).toBe("uncertain");
  effects.close();
  start();
  expect((await call({ action: "recover", jobId })).body.status).toBe("uncertain");
  expect(writeCount).toBe(1);
});

it("allows the original desktop to close a lost receipt without inventing confirmation or enabling replay", async () => {
  await completedArtifact();
  const preview = await call({ action: "inspect", jobId, target });
  const commit = { action: "commit", jobId, target, baseSha256: baseSha, revision: preview.body.revision, confirmed: true };
  writeReplyLost = true;
  expect((await call(commit)).status).toBe(202);
  let key = hash("other");
  let registration = { id: target.computerId, name: "Laptop", atomicFileReplace: true,
    folders: [{ id: target.folderId, name: "Docs", fileText: true, write: true }] };
  const computers = {
    registeredBy: () => ({ registration, online: true, person: "actor", busy: false }),
    list: () => [registration],
    fileDesktopKey: () => key,
    requestOnline: vi.fn(async (operation: { action: string }) => {
      expect(operation.action).toBe("read_file");
      return { content: [{ type: "text", text: JSON.stringify({ sha256: currentSha }) }] };
    }),
  };
  const route = createOwnerFileReviewRoutes({ dataDir: DATA_DIR, computers: computers as unknown as SharedComputers,
    current: () => live, principal: () => "actor" });
  const review = async (body: object) => {
    const json = vi.fn();
    await route({ path: "/api/owner/shared-files/review", method: "POST", auth: owner, json, req: {},
      res: { setHeader: vi.fn() }, readBody: async () => body } as unknown as RouteContext);
    return { status: json.mock.calls[0]?.[1], body: json.mock.calls[0]?.[2] };
  };
  const inspect = { action: "inspect", kind: "agy", id: jobId };
  expect((await review({ action: "list" })).body.items).toEqual([]);
  expect((await review(inspect)).status).toBe(409);
  expect(computers.requestOnline).not.toHaveBeenCalled();
  key = hash("desktop");
  const release = { ...inspect, action: "release", stopped: true, checkedBackup: true,
    revision: (await review(inspect)).body.revision };
  registration = { ...registration };
  expect((await review(release)).status).toBe(409);
  expect(sharedFileComputerHeld(DATA_DIR, target.computerId)).toBe(true);
  release.revision = (await review(inspect)).body.revision;
  expect((await review(release)).body).toEqual({ status: "reviewed" });
  effects.close();
  start();
  expect(sharedFileComputerHeld(DATA_DIR, target.computerId)).toBe(false);
  expect((await call({ action: "recover", jobId })).body.status).toBe("reviewed");
  expect((await call({ action: "status", jobId })).body.status).toBe("reviewed");
  expect((await call(commit)).status).toBe(409);
  expect(jobs.artifactSource(jobId)).toBeUndefined();
  expect(writeCount).toBe(1);
  const db = new DatabaseSync(join(DATA_DIR, "runtime.db"));
  try {
    expect(db.prepare("SELECT status,reported,reviewed_sha FROM agy_file_effects WHERE job_id=?").get(jobId))
      .toEqual({ status: "uncertain", reported: 0, reviewed_sha: currentSha });
  } finally { db.close(); }
});

it("refuses an AGY write while an owner edit to the same file is uncertain", async () => {
  await completedArtifact();
  const preview = await call({ action: "inspect", jobId, target });
  const db = new DatabaseSync(join(DATA_DIR, "runtime.db"));
  try {
    db.exec("CREATE TABLE owner_shared_text_edits (target TEXT NOT NULL, status TEXT NOT NULL)");
    db.prepare("INSERT INTO owner_shared_text_edits VALUES (?, 'uncertain')").run(JSON.stringify(target));
  } finally { db.close(); }
  expect(await call({ action: "commit", jobId, target, baseSha256: baseSha,
    revision: preview.body.revision, confirmed: true })).toEqual({
    status: 409, body: { error: "Shared file action needs review before another write" },
  });
  expect(writeCount).toBe(0);
});

it("releases an AGY hold when the desktop never leased the write", async () => {
  await completedArtifact();
  const preview = await call({ action: "inspect", jobId, target });
  writeNeverLeased = true;
  expect(await call({ action: "commit", jobId, target, baseSha256: baseSha,
    revision: preview.body.revision, confirmed: true })).toEqual({
    status: 409, body: { error: "AGY file action did not start; review and retry" },
  });
  expect(await call({ action: "status", jobId })).toEqual({ status: 404,
    body: { error: "AGY file action unavailable" } });
  expect(writeCount).toBe(0);
});

it("withholds artifact and write authority after visibility or owner access changes", async () => {
  await completedArtifact();
  expect((await call({ action: "eligibility", jobId, target }, { kind: "loopback", scopes: ["admin"] })).status).toBe(403);
  level = "chat";
  expect((await call({ action: "eligibility", jobId })).body.effectReady).toBe(false);
  level = "edit";
  visible = false;
  expect((await call({ action: "inspect", jobId, target })).status).toBe(404);
  visible = true;
  live = false;
  expect((await call({ action: "inspect", jobId, target })).status).toBe(403);
  expect(writeCount).toBe(0);
});

it("does not offer an output that exceeds the shared writer's byte limit", async () => {
  await completedArtifact("a".repeat(256 * 1024 + 1));
  expect((await call({ action: "eligibility", jobId })).body.effectReady).toBe(false);
  expect((await call({ action: "inspect", jobId, target })).status).toBe(404);
  expect(writeCount).toBe(0);
});

it("does not open an emptied saved output", async () => {
  const { reply, scope } = await completedArtifact();
  const file = store.activePath(scope.threadId).find(message => message.id === reply.id)!.attachments![0]!;
  writeFileSync(file.path, "");
  expect((await call({ action: "eligibility", jobId })).body.effectReady).toBe(false);
  expect((await call({ action: "inspect", jobId, target })).status).toBe(404);
  expect(writeCount).toBe(0);
});
