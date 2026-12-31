import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import type { WireGroup, WireMessage } from "../shared/wire.ts";

it.skipIf(process.platform === "win32")("keeps a closed room thread readable but refuses new turns, including older apps and reactions", async () => {
  const directory = mkdtempSync(join(tmpdir(), "openbot-room-closure-"));
  const gate = join(directory, "finish");
  const fixture = await launchVerificationServer({ FAKE_CLAUDE_MODE: "slow", FAKE_CLAUDE_SLOW_FINISH_GATE: gate });
  const { url } = fixture.info;
  const control = (...args: string[]) => runControlOmb([...args, "--url", url]) as Promise<any>;
  async function api(path: string, status: number, body?: unknown, token?: string, method = body ? "POST" : "GET") {
    const response = await fetch(url + path, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(response.status, path).toBe(status);
    return response.json() as Promise<any>;
  }
  async function pair(scopes: string[]) {
    const { code } = await api("/api/auth/pairing", 200, { scopes });
    return (await api("/api/auth/pair", 200, { code })).token as string;
  }
  try {
    const owner = await pair(["admin", "client"]);
    const phone = await pair(["client"]);
    const { bot } = await control("new-bot", "--name", "Cedar");
    const { channel } = await control("new-channel", "--name", "Planning", "--members", bot.id);
    const threadId = channel.activeTaskId;
    const room = "/api/groups/" + channel.id;
    const task = room + "/tasks/" + threadId;
    const history = async () => (await api("/api/threads/" + threadId + "/messages", 200)).messages as WireMessage[];
    const snapshot = async () => {
      const groups = (await api("/api/bots?messages=0", 200)).groups as WireGroup[];
      return groups.find(group => group.id === channel.id)?.tasks?.find(item => item.threadId === threadId);
    };
    const change = (closed: boolean, status: number, token?: string) => api(task, status, { closed }, token, "PATCH");
    await api(room + "/messages", 202, { text: "First request", threadId });
    await change(true, 409, owner);
    writeFileSync(gate, "finish");
    await expect.poll(async () => (await snapshot())?.working, { timeout: 25_000 }).toBe(false);
    const messages = await history();
    const line = messages.find(message => message.role === "bot" && message.kind === "text");
    expect(line).toBeDefined();
    await change(true, 403, phone);
    await change(true, 403);
    await api(task, 400, { closed: "true" }, owner, "PATCH");
    await api(task, 400, { closed: true, title: "Mixed" }, owner, "PATCH");
    await change(true, 200, owner);
    const closedAt = (await snapshot())?.closedAt;
    expect(closedAt).toBeTypeOf("number");
    await change(false, 403, phone);
    await api(room + "/messages", 409, { text: "Old app" }, phone);
    await api(room + "/messages", 409, { text: "Stop @Cedar", threadId, mode: "goal" }, owner);
    await api("/api/threads/" + threadId + "/messages/" + line!.id + "/reactions", 409, { emoji: "👍" }, owner);
    await api(room + "/tasks", 201, { title: "New work" });
    await api(room + "/messages", 409, { text: "Stale window", threadId }, owner);
    await api(task, 200, {});
    expect((await snapshot())?.closedAt).toBe(closedAt);
    expect(await history()).toEqual(messages);
    await change(false, 200, owner);
    expect((await snapshot())?.closedAt).toBeUndefined();
    await api(room + "/messages", 202, { text: "Reopened", threadId });
    expect((await history()).some(message => message.text === "Reopened")).toBe(true);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 60_000);
