import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import type { WireMessage } from "../shared/wire.ts";

it("keeps a running turn, its transcript and an owner-only one-shot note separate from a saved side chat", async () => {
  const directory = mkdtempSync(join(tmpdir(), "side-question-"));
  const gate = join(directory, "finish");
  const textDump = join(directory, "one-shot.json");
  const fixture = await launchVerificationServer({
    FAKE_CLAUDE_VERSION: "2.1.296", FAKE_CLAUDE_MODE: "slow", FAKE_CLAUDE_SLOW_FINISH_GATE: gate, FAKE_CLAUDE_TEXT_DUMP: textDump,
  });
  const { url } = fixture.info;
  const cli = (...args: string[]) => runControlOmb([...args, "--url", url]) as Promise<any>;
  const api = async (path: string, body?: unknown, token?: string, status = 200) => {
    const response = await fetch(url + path, {
      headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
    expect(response.status, path).toBe(status);
    return response.json() as Promise<any>;
  };
  const transcript = async (id: string) => (await api("/api/threads/" + id + "/messages")).messages as WireMessage[];
  const pair = async (scopes: string[]) => {
    const { code } = await api("/api/auth/pairing", { scopes });
    return (await api("/api/auth/pair", { code })).token as string;
  };
  try {
    expect((await cli("doctor")).ok).toBe(true);
    const { bot } = await cli("new-bot", "--name", "Dawn");
    const owner = await pair(["admin", "client"]);
    const mobile = await pair(["client"]);
    const thread = bot.activeTaskId;
    const path = `/api/bots/${bot.id}/tasks/${thread}/side-question`;
    await cli("send", "--bot", bot.id, "--text", "MAIN_ONLY");
    await expect.poll(() => existsSync(fixture.fixtureDumpPath), { timeout: 15_000 }).toBe(true);
    const { engine, model, instanceId } = await api(path, undefined, mobile);
    const target = { engine, model, instanceId };
    const first = await api(path, { ...target, action: "ask", text: "SIDE_ONLY", pairs: 0 }, mobile);
    expect(first).toMatchObject({ text: "fake generated text", sideId: expect.any(String) });
    const save = { ...target, action: "save", sideId: first.sideId, pairs: 1 };
    await api(path, save, owner, 404);
    const note = { ...target, action: "note", note: "NOTE_ONLY", text: "Explain" };
    await api(path, note, mobile, 404);
    expect(await api(path, note, owner)).toEqual({ text: "fake generated text" });
    const { argv, prompt } = JSON.parse(readFileSync(textDump, "utf8"));
    expect(prompt).toContain("NOTE_ONLY");
    expect(prompt).not.toMatch(/SIDE_ONLY|MAIN_ONLY/);
    expect(argv).toEqual(expect.arrayContaining(["--tools", "--strict-mcp-config", "--no-session-persistence"]));
    expect(argv).not.toContain("NOTE_ONLY");
    const saved = await api(path, save, mobile, 201);
    await api(path, save, mobile, 404);
    expect((await transcript(saved.threadId)).map(row => row.text)).toEqual(["SIDE_ONLY", "fake generated text"]);
    expect(JSON.stringify(await transcript(thread))).not.toMatch(/NOTE_ONLY|SIDE_ONLY/);
    const original = (await api("/api/bots?messages=0")).bots.find((row: { id: string }) => row.id === bot.id);
    expect(original).toMatchObject({ busy: true, threadId: thread });
    writeFileSync(gate, "finish");
    await cli("wait", "--bot", bot.id, "--timeout", "20");
    expect(JSON.stringify(await transcript(thread))).not.toMatch(/NOTE_ONLY|SIDE_ONLY/);
    expect(readFileSync(fixture.info.logPath, "utf8")).not.toMatch(/NOTE_ONLY|SIDE_ONLY/);
    expect(readFileSync(fixture.fixtureDumpPath, "utf8")).not.toMatch(/NOTE_ONLY|SIDE_ONLY/);
  } finally {
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
  expect(existsSync(fixture.info.dataDir)).toBe(false);
}, 60_000);
