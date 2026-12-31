import { createHash, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { launchOwnHomeFixture } from "../../scripts/testing/own-home-fixture.ts";
import { OWNER_DEVICES_PATH } from "../../shared/owner-devices.ts";
import { OWNER_FILE_REVIEWS_PATH } from "../../shared/owner-file-reviews.ts";
import { hostTimeout } from "../testing/host-timeout.ts";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

it.skipIf(process.platform !== "linux")("shares only an approved desktop folder with a live linked device and rechecks access at lease", async () => {
  const fixture = await launchOwnHomeFixture();
  try {
    const { base, token: laptop, as: home } = await fixture.addServer("Main", { OPENBOT_MAX_CONCURRENT_TURNS: "1" });
    const call = async (token: string, path: string, body?: unknown, status = 200, secret?: string) => {
      const response = await fetch(base + path, {
        method: body === undefined ? "GET" : "POST", signal: AbortSignal.timeout(hostTimeout(10_000)),
        headers: { "content-type": "application/json", ...(token && { authorization: "Bearer " + token }),
          ...(secret && { "x-omb-computer-secret": secret }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const answer = await response.json() as any;
      expect(response.status, path + " " + (answer.error ?? "")).toBe(status);
      return answer;
    };
    const pair = async (label: string) => {
      const { code } = await call(laptop, "/api/auth/pairing", { scopes: ["client", "admin"] });
      return (await call("", "/api/auth/pair", { code, label })).token as string;
    };
    const phone = await pair("Phone"), third = await pair("Other");
    const devices = (token: string, body: object = { action: "status" }, status = 200) => call(token, OWNER_DEVICES_PATH, body, status);
    const { environmentId } = await devices(laptop);
    const created = await devices(laptop, { action: "initialize", environmentId, revision: null, confirmed: true });
    const { code } = await devices(phone, { action: "request", environmentId, revision: created.revision });
    const linked = await devices(laptop, { action: "approve", environmentId, revision: created.revision, code, confirmed: true });
    const deviceId = linked.devices[1].id;
    expect((await home("PATCH", "/api/config", { features: { sharedComputers: true } })).status).toBe(200);
    const computerId = randomUUID(), folderId = randomUUID(), secret = "a".repeat(64);
    const registration = {
      id: computerId, name: "Laptop", terminal: true, computer: true, environmentId, atomicFileReplace: true,
      folders: [{ id: folderId, name: "Notes", write: true, fileText: true },
        { id: randomUUID(), name: "Other", write: false, fileText: true }, { id: randomUUID(), name: "Home", write: true }],
    };
    const computers = "/api/shared-computers";
    const connect = () => call(laptop, computers + "/connect", registration, 200, secret);
    const desktop = (action: string, body: object = {}) => call(laptop, computers + "/" + computerId + "/" + action, body, 200, secret);
    const target = { computerId, folderId, path: "note.md" };
    const search = (status: number) => call(phone, "/api/owner/shared-files/search", { computerId, folderId, pattern: "note" }, status);
    const edit = (body: object, status = 200) => call(phone, "/api/owner/shared-files/edit", body, status);
    await connect();
    expect((await call(phone, computers)).computers).toEqual([]);
    await search(409);
    const choices = (await devices(laptop)).devices[1].folderChoices;
    expect(choices.folders.map((folder: { name: string }) => folder.name)).toEqual(["Notes", "Other"]);
    const grant = { action: "folder", environmentId, revision: linked.revision, deviceId, folderId,
      folderRevision: choices.revision, permission: "search", confirmed: true };
    await devices(phone, { ...grant, deviceId: created.devices[0].id }, 409);
    await devices(laptop, { ...grant, folderId: registration.folders[1]!.id, permission: "edit" }, 409);
    const granted = await devices(laptop, grant);
    await devices(laptop, grant, 409);
    expect((await call(third, computers)).computers).toEqual([]);
    expect((await call(phone, computers)).computers).toMatchObject([{ id: computerId, scopes: {
      terminal: false, screen: false, internet: false, chrome: false, folders: [{ id: folderId, write: false }],
    } }]);
    await edit({ action: "inspect", target }, 409);
    const respond = async (action: string, data: object) => {
      const { job } = await desktop("poll");
      expect(job.operation).toMatchObject({ action, folder_id: folderId });
      expect((await desktop("lease", { jobId: job.id })).active).toBe(true);
      await desktop("result", { jobId: job.id, result: { content: [{ type: "text", text: JSON.stringify(data) }] } });
      return job.operation;
    };
    const searching = search(200);
    await respond("search_text", { matches: [], truncated: false });
    expect((await searching).matches).toEqual([]);
    const change = (state: typeof linked, permission: string, status = 200) => devices(laptop,
      { ...grant, folderRevision: state.devices[1].folderChoices.revision, permission }, status);
    const firstGrant = await change(granted, "edit");
    const oldText = '"'.repeat(64 * 1024);
    const newText = "\\".repeat(64 * 1024);
    const largeEdit = { action: "commit", operationId: randomUUID(), target, baseSha256: hash(oldText),
      oldText, newText, confirmed: true };
    const interrupted = edit(largeEdit, 409);
    await respond("read_file", { content: oldText, bytes: oldText.length, sha256: hash(oldText), truncated: false });
    const queued = (await desktop("poll")).job;
    expect(queued.operation.content).toBe(newText);
    const readOnly = await change(firstGrant, "search");
    expect((await desktop("lease", { jobId: queued.id })).active).toBe(false);
    await desktop("result", { jobId: queued.id, result: {} });
    expect((await interrupted).code).toBe("never_leased");
    expect((await edit({ ...largeEdit, operationId: randomUUID() }, 409)).code).toBe("never_leased");
    await edit({ action: "status", operationId: largeEdit.operationId }, 404);
    const editing = await change(readOnly, "edit");
    const commit = edit({ action: "commit", operationId: randomUUID(), target, baseSha256: hash("old"),
      oldText: "old", newText: "new", confirmed: true });
    await respond("read_file", { content: "old", bytes: 3, sha256: hash("old"), truncated: false });
    expect(await respond("write_file", { written: true, sha256: hash("new") })).toMatchObject({ content: "new", expected_sha256: hash("old") });
    await respond("read_file", { sha256: hash("new") });
    expect((await commit).status).toBe("confirmed");
    const operationId = randomUUID();
    const unresolved = { action: "commit", operationId, target, baseSha256: hash("new"),
      oldText: "new", newText: "last", confirmed: true };
    const writing = edit(unresolved, 202);
    await respond("read_file", { content: "new", bytes: 3, sha256: hash("new"), truncated: false });
    const lease = (await desktop("poll")).job;
    expect(lease.operation.action).toBe("write_file");
    expect((await desktop("lease", { jobId: lease.id })).active).toBe(true);
    const review = (body: object, status = 200, token = laptop) => call(token, OWNER_FILE_REVIEWS_PATH, body, status);
    const inspect = { action: "inspect", kind: "edit", id: operationId };
    await review(inspect, 409);
    await desktop("result", { jobId: lease.id, result: { isError: true, content: [] } });
    expect((await writing).status).toBe("uncertain");
    await review({ action: "list" }, 409, phone);
    await review({ action: "list" }, 409, third);
    expect((await review({ action: "list" })).items).toMatchObject([{ id: operationId, path: "note.md" }]);
    const check = async () => {
      const inspecting = review(inspect);
      await respond("read_file", { sha256: hash("last") });
      return { ...inspect, action: "release", revision: (await inspecting).revision, stopped: true, checkedBackup: true };
    };
    const release = await check();
    await review({ ...release, checkedBackup: false }, 400);
    await review({ ...release, stopped: false }, 400);
    await review({ ...release, revision: randomUUID() }, 409);
    const stale = review(release, 409);
    await respond("read_file", { sha256: hash("local change") });
    await stale;
    expect((await edit({ action: "status", operationId }, 202)).status).toBe("uncertain");
    const finalReview = await check();
    const releasing = review(finalReview);
    await respond("read_file", { sha256: hash("last") });
    expect(await releasing).toEqual({ status: "reviewed" });
    expect((await edit({ action: "status", operationId })).status).toBe("reviewed");
    expect((await review({ action: "list" })).items).toEqual([]);
    await review(finalReview, 409);
    await edit(unresolved, 409);
    const nextEdit = edit({ ...unresolved, operationId: randomUUID(), baseSha256: hash("last"), oldText: "last", newText: "fresh" });
    await respond("read_file", { content: "last", bytes: 4, sha256: hash("last"), truncated: false });
    await respond("write_file", { written: true, sha256: hash("fresh") });
    await respond("read_file", { sha256: hash("fresh") });
    expect((await nextEdit).status).toBe("confirmed");
    const pending = search(409);
    const { job } = await desktop("poll");
    const removed = await change(editing, "none");
    const renewed = await change(removed, "search");
    expect((await desktop("lease", { jobId: job.id })).active).toBe(false);
    await desktop("result", { jobId: job.id, result: {} });
    await pending;
    await connect();
    expect((await call(phone, computers)).computers).toEqual([]);
    await change(renewed, "edit", 409);
    await change(await devices(laptop), "search");
    const binding = { revision: linked.revision, environmentId, deviceId: created.devices[0].id };
    const { scheduleRevision } = await devices(phone, { ...binding, action: "preview" });
    await devices(phone, { ...binding, action: "revoke", scheduleRevision, confirmed: true, transfer: [] });
    expect((await call(phone, computers)).computers).toEqual([]);
    await search(409);
  } finally {
    await fixture.close();
  }
}, hostTimeout(150_000));
