import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { launchOwnHomeFixture } from "../../scripts/testing/own-home-fixture.ts";
import { OWNER_DEVICES_PATH, type OwnerDevicePreview } from "../../shared/owner-devices.ts";
import { hostTimeout } from "../testing/host-timeout.ts";

it.skipIf(process.platform !== "linux")("links paired devices without merging private drafts or side chats, then transfers only the selected send", async () => {
  const fixture = await launchOwnHomeFixture();
  try {
    const { as: home, base, token: laptop } = await fixture.addServer("Main", { OPENBOT_MAX_CONCURRENT_TURNS: "1" });
    const call = async (token: string, path: string, body: unknown, status = 200, method = "POST") => {
      const response = await fetch(base + path, {
        method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      const answer = await response.json() as any;
      expect(response.status, path + ": " + JSON.stringify(answer.error)).toBe(status);
      return answer;
    };
    async function pair(scopes = ["admin", "client"]) {
      const { code } = await call(laptop, "/api/auth/pairing", { scopes });
      const request = { code, label: "OpenBot app", attemptId: randomUUID() };
      const { token } = await call("", "/api/auth/pair", request);
      expect((await call("", "/api/auth/pair", request)).token).toBe(token);
      return token as string;
    }
    const phone = await pair(), third = await pair(), guest = await pair(["client"]);
    const devices = (token: string, body: object = { action: "status" }, status = 200) => call(token, OWNER_DEVICES_PATH, body, status);
    await devices("", undefined, 403);
    await devices(guest, undefined, 403);
    const { environmentId } = await devices(laptop);
    const bot = (await home("POST", "/api/bots", { name: "Maple", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } })).body.bot;
    const task = `/api/bots/${bot.id}/tasks/${bot.threadId}`;
    const notes = task + "/private-notes";
    const draft = (token: string, text: string, revision: string | null = null, status = 200) =>
      call(token, notes, { revision, text }, status, "PUT");
    const first = await draft(laptop, "laptop-unique-marker");
    const divergent = await draft(phone, "phone-unique-marker");
    const init = { action: "initialize", revision: null, environmentId, confirmed: true };
    await devices(laptop, { ...init, environmentId: randomUUID() }, 409);
    const created = await devices(laptop, init);
    expect(created).toMatchObject({ linked: true, devices: [{ current: true }] });
    expect((await devices(phone)).devices).toEqual([]);
    expect((await call(laptop, notes, {})).text).toBe("");
    expect(await call(laptop, notes + "/device", {})).toEqual(first);
    const imported = await call(laptop, notes + "/import", { revision: first.revision, confirmed: true });
    expect(imported.text).toBe(first.text);
    const request = { action: "request", environmentId, revision: created.revision };
    const { code } = await devices(phone, request);
    const approve = { ...request, action: "approve", code, confirmed: true };
    await devices(phone, approve, 403);
    await devices(third, approve, 403);
    const linked = await devices(laptop, approve);
    expect(linked.devices).toHaveLength(2);
    await devices(laptop, { ...approve, revision: linked.revision }, 409);
    expect(await call(phone, notes, {})).toMatchObject({ ...imported, linked: true, deviceNoteAvailable: true });
    expect(await call(phone, notes + "/device", {})).toEqual(divergent);
    await call(phone, notes + "/import", { revision: divergent.revision, confirmed: true }, 409);
    await call(third, notes + "/device", {}, 404);
    await call(third, notes + "/import", { revision: divergent.revision, confirmed: true }, 404);
    expect((await call(third, notes, {})).text).toBe("");
    await draft(phone, "shared-unique-marker", imported.revision);
    await draft(laptop, "race", imported.revision, 409);
    expect((await call(laptop, notes, {})).text).toBe("shared-unique-marker");
    const side = task + "/side-question";
    const { engine, model, instanceId } = await call(laptop, side, undefined, 200, "GET");
    const { sideId } = await call(laptop, side, { action: "ask", text: "side-only", pairs: 0, engine, model, instanceId });
    await call(phone, side, { action: "save", pairs: 1, sideId, engine, model, instanceId }, 404);

    const group = (await home("POST", "/api/groups", {
      memberIds: [bot.id], name: "Books", setup: { bulletin: "", defaultResponder: { kind: "member", botId: bot.id } },
    })).body.group;
    const path = `/api/groups/${group.id}/tasks/${group.threadId}/schedules`;
    const send = {
      action: "schedule", id: randomUUID(), at: Date.now() + 600_000, confirmed: true,
      memberIds: [bot.id], responderIds: [bot.id], text: "check the numbers",
    };
    const [entry] = (await call(laptop, path, send)).schedules;
    const selection = { id: entry.id, revision: entry.revision };
    expect((await call(phone, path, { action: "list" })).schedules).toMatchObject([{ ...selection, readOnly: true }]);
    expect((await call(third, path, { action: "list" })).schedules).toEqual([]);
    await call(phone, path, { action: "cancel", ...selection }, 409);
    const preview = { action: "preview", revision: linked.revision, environmentId, deviceId: created.devices[0].id };
    const { scheduleRevision } = await devices(phone, preview);
    await call(laptop, path, { ...send, id: randomUUID() });
    const retire = { ...preview, action: "revoke", scheduleRevision, confirmed: true, transfer: [selection] };
    await devices(phone, retire, 409);
    const current: OwnerDevicePreview = await devices(phone, preview);
    expect(current.schedules).toHaveLength(2);
    retire.scheduleRevision = current.scheduleRevision;
    await devices(phone, { ...retire, transfer: [selection, selection] }, 409);
    expect((await devices(phone, retire)).devices).toMatchObject([{ current: true }]);
    await devices(phone, retire, 409);
    await call(laptop, notes, {}, 401);
    expect((await call(phone, notes, {})).text).toBe("shared-unique-marker");
    const transferred = (await call(phone, path, { action: "list" })).schedules;
    expect(transferred).toMatchObject([{ id: entry.id, status: "pending" }]);
    expect(transferred[0].revision).not.toBe(selection.revision);
    expect(fixture.logs()).not.toMatch(/laptop-unique-marker|phone-unique-marker|shared-unique-marker/);
    expect(fixture.logs()).not.toContain(code);
  } finally {
    await fixture.close();
  }
}, hostTimeout(150_000));
