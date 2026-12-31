import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import type { WireMessage } from "../shared/wire.ts";

it.skipIf(process.platform === "win32")("binds scheduled posts to the original room, requires reconfirmation after a roster change and never blocks ordinary Send", async () => {
  const fixture = await launchVerificationServer(process.env);
  const { url } = fixture.info;
  const cli = (...args: string[]) => runControlOmb([...args, "--url", url]) as Promise<any>;
  const api = async (path: string, body?: object, token?: string, status = 200, method = body ? "POST" : "GET") => {
    const response = await fetch(url + path, {
      method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const result = await response.json() as any;
    expect(response.status, path).toBe(status);
    return result;
  };
  const pair = async (scopes: string[]) => {
    const { code } = await api("/api/auth/pairing", { scopes });
    return (await api("/api/auth/pair", { code })).token as string;
  };
  try {
    const owner = await pair(["admin", "client"]);
    const limited = await pair(["client"]);
    const { bot } = await cli("new-bot", "--name", "Dahlia");
    const extra = (await cli("new-bot", "--name", "Cardamom")).bot;
    const { channel } = await cli("new-channel", "--name", "Standup", "--members", bot.id);
    const group = "/api/groups/" + channel.id;
    const thread = group + "/tasks/" + channel.activeTaskId;
    const path = thread + "/schedules";
    const schedule = { action: "schedule", id: randomUUID(), confirmed: true, at: Date.now() + 120_000,
      text: "@Dahlia report", memberIds: [bot.id], responderIds: [bot.id] };
    await api(path, schedule, undefined, 403);
    await api(path, schedule, limited, 403);
    expect(await api(path, schedule, owner)).toMatchObject({ canEdit: true });
    await api(thread, { closed: true }, owner, 409, "PATCH");
    await api(group, { memberIds: [bot.id, extra.id] }, owner, 200, "PATCH");
    await api(group, { memberIds: [bot.id] }, owner, 200, "PATCH");
    const listed = await api(path, { action: "list" }, owner);
    expect(listed.canEdit).toBe(true);
    const [entry] = listed.schedules;
    expect(entry.status).toBe("review");
    const confirmed = await api(path, { ...schedule, action: "confirm", revision: entry.revision }, owner);
    const edit = { ...schedule, action: "edit", revision: confirmed.schedules[0].revision, text: "@Dahlia revised report" };
    await api(path, edit, limited, 403);
    await api(path, edit, await pair(["admin", "client"]), 409);
    const { task } = await api(group + "/tasks", { title: "Other work" }, owner, 201);
    await api(group + "/tasks/" + task.threadId + "/schedules", edit, owner, 409);
    const edited = await api(path, { ...edit, at: Date.now() + 1_000 }, owner);
    expect(edited).toMatchObject({ canEdit: true, schedules: [{ id: schedule.id, text: edit.text, status: "pending" }] });
    expect(edited.schedules[0].revision).not.toBe(edit.revision);
    await api(path, edit, owner, 409);
    const messages = async (id: string) => (await api("/api/threads/" + id + "/messages")).messages as WireMessage[];
    await expect.poll(async () => (await messages(channel.activeTaskId)).some(m =>
      m.role === "bot" && m.kind === "text" && m.from?.botId === bot.id), { timeout: 30_000 }).toBe(true);
    expect((await api(path, { action: "list" }, owner)).schedules).toEqual([]);
    const posts = (await messages(channel.activeTaskId)).filter(m => m.role === "user");
    expect(posts).toMatchObject([{ text: edit.text, sendId: "scheduled-" + schedule.id }]);
    expect(await messages(task.threadId)).toHaveLength(0);
    await api(group + "/messages", { text: "@Dahlia hello", threadId: task.threadId }, owner, 202);
  } finally {
    await fixture.close();
  }
}, 60_000);
