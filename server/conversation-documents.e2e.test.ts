import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { readFileSync } from "node:fs";

it.skipIf(process.platform === "win32")("enforces document access at the server, keeping notes and plans out of snapshots and logs", async () => {
  const fixture = await launchVerificationServer(process.env);
  const { url } = fixture.info;
  const control = (...args: string[]) => runControlOmb([...args, "--url", url]) as Promise<any>;
  async function call(path: string, status: number, token?: string, body?: unknown, method = "POST") {
    const response = await fetch(url + path, {
      method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(response.status, path).toBe(status);
    return response.json() as Promise<any>;
  }
  async function pair(scopes: string[]) {
    const { code } = await call("/api/auth/pairing", 200, undefined, { scopes });
    return (await call("/api/auth/pair", 200, undefined, { code })).token as string;
  }
  try {
    const owner = await pair(["admin", "client"]);
    const other = await pair(["admin", "client"]);
    const phone = await pair(["client"]);
    const { bot } = await control("new-bot", "--name", "Maple");
    const { channel } = await control("new-channel", "--name", "Map", "--members", bot.id);
    const notes = `/api/bots/${bot.id}/tasks/${bot.activeTaskId}/private-notes`;
    const plan = `/api/groups/${channel.id}/plan`;
    const put = (path: string, value: unknown, status = 200) => call(path, status, owner, value, "PUT");
    for (const path of [notes, plan]) {
      const draft = { text: "uniquescratchpad" + path.length, revision: null };
      expect(await call(path, 200, owner)).toEqual({ text: "", revision: null });
      await call(path, 403, phone);
      await call(path, 404);
      await put(path, { text: "blind write" }, 400);
      const saved = await put(path, draft);
      expect(saved).toMatchObject({ text: draft.text, revision: expect.any(String) });
      await put(path, draft, 409);
      expect(await call(path, 200, owner)).toEqual(saved);
      expect((await call(path, 200, other)).text).toBe(path === plan ? draft.text : "");
    }
    await call(notes.replace(bot.activeTaskId, channel.activeTaskId), 404, owner);
    const snapshot = await call("/api/bots", 200, owner, undefined, "GET");
    expect(JSON.stringify(snapshot)).not.toContain("uniquescratchpad");
    await call("/api/auth/logout", 200, owner);
    await call(notes, 401, owner);
    expect(readFileSync(fixture.info.logPath, "utf8")).not.toContain("uniquescratchpad");
  } finally {
    await fixture.close();
  }
}, 60_000);
