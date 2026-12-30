import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RequestAuth } from "../request-auth.ts";
import type { SharedComputers } from "../shared-computers.ts";
import { SharedComputerNotLeasedError } from "../shared-computers.ts";
import type { RouteContext } from "./table.ts";
import { createOwnerSharedTextEditRoutes } from "./owner-shared-text-edits.ts";
import { createOwnerFileReviewRoutes } from "./owner-file-reviews.ts";
import { sharedFileComputerHeld } from "../shared-file-effect-claims.ts";

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const owner = { kind: "session", scopes: ["admin"] } as unknown as RequestAuth;
const target = { computerId: randomUUID(), folderId: randomUUID(), path: "notes/plan.md" };
const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

function fixture(options: { fileText?: boolean; write?: boolean; atomicFileReplace?: boolean } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "owner-shared-edit-"));
  directories.push(dataDir);
  let live = true;
  let content = "Before: one\nAfter: two\n";
  let loseWriteReply = false;
  let failWrite = false;
  let unleasedWrite = false;
  let principal = "owner";
  const requestOnline = vi.fn(async (operation: Record<string, unknown>, _principal: string, active: () => boolean) => {
    if (!active()) throw new Error("Owner left");
    if (operation.action === "read_file") {
      return { content: [{ type: "text", text: JSON.stringify({ content: operation.start_line === 1 ? content.replace(/^\uFEFF/u, "") : "",
        bytes: Buffer.byteLength(content), sha256: sha(content), truncated: false }) }] };
    }
    if (operation.action === "write_file") {
      if (sha(content) !== operation.expected_sha256) throw new Error("File changed");
      if (unleasedWrite) throw new SharedComputerNotLeasedError("Computer busy");
      if (failWrite) throw new Error("Write unavailable");
      content = String(operation.content);
      if (loseWriteReply) throw new Error("Reply lost");
      return { content: [{ type: "text", text: JSON.stringify({ written: true, sha256: sha(content) }) }] };
    }
    throw new Error("Unexpected operation");
  });
  const computers = { list: () => [{ id: target.computerId, atomicFileReplace: options.atomicFileReplace ?? true,
    folders: [{ id: target.folderId, fileText: options.fileText ?? true, write: options.write ?? true }] }],
  fileDesktopKey: () => sha("desktop"), requestOnline } as unknown as SharedComputers;
  const route = createOwnerSharedTextEditRoutes({ dataDir, computers, principal: () => principal, current: () => live });
  async function call(body: unknown, auth: RequestAuth = owner) {
    const json = vi.fn();
    await route({ path: "/api/owner/shared-files/edit", method: "POST", auth, req: {}, res: { setHeader: vi.fn() }, json,
      readBody: async () => body } as unknown as RouteContext);
    return { status: json.mock.calls[0]?.[1], body: json.mock.calls[0]?.[2] };
  }
  return { call, requestOnline, dataDir, computers, revoke: () => { live = false; }, switchOwner: (name: string) => { principal = name; },
    change: (text: string) => { content = text; }, failWrite: () => { failWrite = true; },
    unleasedWrite: () => { unleasedWrite = true; },
    loseReply: () => { loseWriteReply = true; }, content: () => content };
}

describe("paired owner shared text edits", () => {
  it("reviews legacy receipts on the original desktop even when the AGY dispatcher is disabled", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "owner-edit-migration-"));
    directories.push(dataDir);
    const operationId = randomUUID();
    const jobId = sha("previous job");
    const db = new DatabaseSync(join(dataDir, "runtime.db"));
    try {
      db.exec(`CREATE TABLE owner_shared_text_edits (
        operation_id TEXT PRIMARY KEY, owner_hash TEXT NOT NULL, target TEXT NOT NULL,
        desired_sha TEXT NOT NULL, status TEXT NOT NULL, checked_at INTEGER NOT NULL);
        CREATE UNIQUE INDEX owner_shared_text_edits_target ON owner_shared_text_edits(owner_hash,target) WHERE status='uncertain';
        CREATE TABLE agy_file_effects (job_id TEXT PRIMARY KEY, owner_hash TEXT NOT NULL, target TEXT NOT NULL,
          desired_sha TEXT NOT NULL, status TEXT NOT NULL, checked_at INTEGER NOT NULL);
        CREATE TABLE agy_assignments (id TEXT PRIMARY KEY, artifact_source TEXT)`);
      db.prepare("INSERT INTO owner_shared_text_edits VALUES (?,?,?,?,'uncertain',?)")
        .run(operationId, sha("owner"), JSON.stringify(target), sha("original"), Date.now());
      db.prepare("INSERT INTO agy_file_effects VALUES (?,?,?,?,'uncertain',?)")
        .run(jobId, sha(JSON.stringify(["agy.file.effect.owner", "owner"])), JSON.stringify(target), sha("output"), Date.now());
      db.prepare("INSERT INTO agy_assignments VALUES (?, 'source')").run(jobId);
    } finally { db.close(); }
    const registration = { id: target.computerId, name: "Laptop", atomicFileReplace: true,
      folders: [{ id: target.folderId, name: "Notes", fileText: true, write: true }] };
    let principal = "other";
    const requestOnline = vi.fn(async () => ({ content: [{ type: "text", text: JSON.stringify({ sha256: sha("restored") }) }] }));
    const computers = { list: () => [registration], registeredBy: () => ({ registration, person: principal, online: true, busy: false }),
      fileDesktopKey: () => sha("desktop"), requestOnline } as unknown as SharedComputers;
    const deps = { dataDir, computers, principal: () => principal, current: () => true };
    createOwnerSharedTextEditRoutes(deps);
    const review = createOwnerFileReviewRoutes(deps);
    const request = async (body: object) => {
      const json = vi.fn();
      await review({ path: "/api/owner/shared-files/review", method: "POST", auth: { ...owner, session: { id: "laptop" } },
        req: {}, res: { setHeader: vi.fn() }, json, readBody: async () => body } as unknown as RouteContext);
      return json.mock.calls[0]?.[2];
    };
    expect((await request({ action: "list" })).items).toEqual([]);
    principal = "owner";
    const receipts = [{ kind: "edit", id: operationId }, { kind: "agy", id: jobId }];
    expect((await request({ action: "list" })).items).toMatchObject(receipts.map(item => ({ ...item, path: target.path })));
    for (const item of receipts) {
      const { revision } = await request({ ...item, action: "inspect" });
      expect(sharedFileComputerHeld(dataDir, target.computerId)).toBe(true);
      expect(await request({ ...item, action: "release", revision, checkedBackup: true, stopped: true })).toEqual({ status: "reviewed" });
    }
    createOwnerSharedTextEditRoutes(deps);
    expect(sharedFileComputerHeld(dataDir, target.computerId)).toBe(false);
    expect(requestOnline).toHaveBeenCalledTimes(4);
    const saved = new DatabaseSync(join(dataDir, "runtime.db"));
    try {
      expect(saved.prepare("SELECT artifact_source FROM agy_assignments WHERE id=?").get(jobId)).toEqual({ artifact_source: null });
    } finally { saved.close(); }
  });

  it("previews a selected text file and commits one exact, conditional replacement", async () => {
    const f = fixture();
    const preview = await f.call({ action: "inspect", target });
    expect(preview).toEqual({ status: 200, body: { status: "ready", content: f.content(), sha256: sha(f.content()) } });
    const operationId = randomUUID();
    const edit = { action: "commit", operationId, target, baseSha256: sha(f.content()),
      oldText: "one", newText: "three", confirmed: true };
    expect(await f.call(edit)).toEqual({ status: 200, body: { operationId, status: "confirmed" } });
    expect(f.content()).toBe("Before: three\nAfter: two\n");
    expect(f.requestOnline).toHaveBeenCalledWith(expect.objectContaining({ action: "write_file", expected_sha256: edit.baseSha256,
      content: f.content() }), "owner", expect.any(Function));
    expect(await f.call(edit)).toEqual({ status: 409, body: { error: "Shared text edit already dispatched" } });
    expect(await f.call({ action: "status", operationId })).toEqual({ status: 200,
      body: { operationId, status: "confirmed" } });
  });

  it("keeps a lost desktop reply uncertain even when the destination has the desired hash", async () => {
    const f = fixture();
    f.loseReply();
    const operationId = randomUUID();
    const edit = { action: "commit", operationId, target, baseSha256: sha(f.content()),
      oldText: "one", newText: "three", confirmed: true };
    expect((await f.call(edit)).body).toEqual({ operationId, status: "uncertain" });
    expect((await f.call({ action: "status", operationId })).body).toEqual({ operationId, status: "uncertain" });
    expect(f.requestOnline.mock.calls.filter(([operation]) => operation.action === "write_file")).toHaveLength(1);
  });

  it("preserves a UTF-8 byte order mark and CRLF while replacing an exact passage", async () => {
    const f = fixture();
    f.change("\uFEFFBefore: one\r\nAfter: two\r\n");
    expect((await f.call({ action: "inspect", target })).body).toEqual({
      status: "ready", content: f.content(), sha256: sha(f.content()),
    });
    const operationId = randomUUID();
    expect((await f.call({ action: "commit", operationId, target, baseSha256: sha(f.content()),
      oldText: "one", newText: "three", confirmed: true })).status).toBe(200);
    expect(f.content()).toBe("\uFEFFBefore: three\r\nAfter: two\r\n");
  });

  it("keeps an uncertain receipt after the destination changes and blocks replay", async () => {
    const f = fixture();
    f.failWrite();
    const operationId = randomUUID();
    const edit = { action: "commit", operationId, target, baseSha256: sha("Before: one\nAfter: two\n"),
      oldText: "one", newText: "three", confirmed: true };
    expect((await f.call(edit)).status).toBe(202);
    expect((await f.call(edit)).status).toBe(409);
    expect((await f.call({ ...edit, operationId: randomUUID() })).status).toBe(409);
    const restarted = createOwnerSharedTextEditRoutes({ dataDir: f.dataDir, computers: f.computers,
      principal: () => "owner", current: () => true });
    const json = vi.fn();
    await restarted({ path: "/api/owner/shared-files/edit", method: "POST", auth: owner, req: {},
      res: { setHeader: vi.fn() }, json, readBody: async () => ({ action: "status", operationId }) } as unknown as RouteContext);
    expect(json.mock.calls[0]?.[1]).toBe(202);
    expect(json.mock.calls[0]?.[2]).toEqual({ operationId, status: "uncertain" });
    expect(f.requestOnline.mock.calls.filter(([operation]) => operation.action === "write_file")).toHaveLength(1);
  });

  it("refuses a new owner edit while an AGY action to the same file is uncertain", async () => {
    const f = fixture();
    const db = new DatabaseSync(join(f.dataDir, "runtime.db"));
    try {
      db.exec("CREATE TABLE agy_file_effects (target TEXT NOT NULL, status TEXT NOT NULL)");
      db.prepare("INSERT INTO agy_file_effects VALUES (?, 'uncertain')").run(JSON.stringify(target));
    } finally { db.close(); }
    const operationId = randomUUID();
    const response = await f.call({ action: "commit", operationId, target, baseSha256: sha(f.content()),
      oldText: "one", newText: "three", confirmed: true });
    expect(response).toEqual({ status: 409, body: { error: "Shared file action needs review before another edit", code: "never_leased" } });
    expect((await f.call({ action: "status", operationId })).status).toBe(404);
    expect(f.requestOnline.mock.calls.filter(([operation]) => operation.action === "write_file")).toHaveLength(0);
  });

  it("releases a hold when the desktop never leased the write", async () => {
    const f = fixture();
    f.unleasedWrite();
    const operationId = randomUUID();
    expect(await f.call({ action: "commit", operationId, target, baseSha256: sha(f.content()),
      oldText: "one", newText: "three", confirmed: true })).toEqual({
      status: 409, body: { error: "Shared text edit did not start; review and retry", code: "never_leased" },
    });
    expect(await f.call({ action: "status", operationId })).toEqual({ status: 404,
      body: { error: "Shared text edit unavailable" } });
  });

  it("keeps another owner's pending receipt private", async () => {
    const f = fixture();
    f.loseReply();
    const operationId = randomUUID();
    expect((await f.call({ action: "commit", operationId, target, baseSha256: sha(f.content()),
      oldText: "one", newText: "three", confirmed: true })).status).toBe(202);
    f.switchOwner("another-owner");
    expect(await f.call({ action: "status", operationId })).toEqual({ status: 403,
      body: { error: "Shared text edit belongs to another owner" } });
  });

  it("distinguishes preflight refusals from an uncertain write so the phone can refresh", async () => {
    const f = fixture();
    const operationId = randomUUID();
    const edit = { action: "commit", operationId, target, baseSha256: sha(f.content()),
      oldText: "one", newText: "three", confirmed: true };
    f.change("Before: one\nEdited locally\n");
    for (const attempt of [edit, { ...edit, target: { ...target, folderId: randomUUID() } }]) {
      expect(await f.call(attempt)).toMatchObject({ status: 409, body: { code: "never_leased" } });
      expect((await f.call({ action: "status", operationId })).status).toBe(404);
    }
    expect(f.requestOnline.mock.calls.every(([operation]) => operation.action === "read_file")).toBe(true);
    expect((await f.call({ ...edit, operationId: randomUUID(), baseSha256: sha(f.content()) })).body.status).toBe("confirmed");
  });

  it("refuses revoked sessions, unwritable folders and ambiguous or stale edits", async () => {
    const readOnly = fixture({ write: false });
    expect((await readOnly.call({ action: "inspect", target })).status).toBe(409);
    const oldDesktop = fixture({ atomicFileReplace: false });
    expect((await oldDesktop.call({ action: "inspect", target })).status).toBe(409);
    const f = fixture();
    const baseSha256 = sha(f.content());
    expect((await f.call({ action: "commit", operationId: randomUUID(), target, baseSha256,
      oldText: "o", newText: "x", confirmed: true })).status).toBe(409);
    f.change("Changed elsewhere\n");
    expect((await f.call({ action: "commit", operationId: randomUUID(), target, baseSha256,
      oldText: "one", newText: "three", confirmed: true })).status).toBe(409);
    f.revoke();
    expect((await f.call({ action: "inspect", target })).status).toBe(403);
  });
});
