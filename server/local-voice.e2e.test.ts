import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";

it("retries a voice send once, links the spoken reply, and keeps the next typed prompt ordinary", async () => {
  const server = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, { scripted: true });
  const { url, dataDir } = server.info;
  const cli = (...args: string[]) => runControlOmb([...args, "--url", url]);
  try {
    const { bot } = await cli("new-bot", "--name", "Listener") as { bot: { id: string; activeTaskId: string } };
    const threadId = bot.activeTaskId;
    const plan = join(dataDir, "room-plan.json");
    const turns = [
      { text: "The blue train arrives at 9 tomorrow.", voiceReply: true, reply: "- Your train arrives at nine tomorrow." },
      { text: "Was it blue?", voiceReply: undefined, reply: "Yes, blue." },
    ];
    writeFileSync(plan, JSON.stringify({ [bot.id]: { turns: turns.map(({ reply }) => ({ reply })) } }));
    for (const { text, voiceReply, reply } of turns) {
      const sendId = randomUUID();
      const post = () => fetch(url + "/api/bots/" + bot.id + "/messages", {
        method: "POST", headers: { origin: url, "content-type": "application/json" },
        body: JSON.stringify({ threadId, text, sendId, voiceReply }),
      });
      for (let i = 0; i < (voiceReply ? 2 : 1); i++) {
        const sent = await post();
        expect(sent.status).toBe(202);
        expect(await sent.json()).toMatchObject({ threadId, message: { sendId, text } });
      }
      await cli("wait", "--bot", bot.id, "--task", threadId, "--timeout", "30");
      const result = await fetch(url + "/api/threads/" + threadId + "/messages?limit=50", { headers: { origin: url } });
      const { messages } = await result.json() as { messages: Record<string, unknown>[] };
      const users = messages.filter(m => m.role === "user" && m.sendId === sendId);
      expect(users).toHaveLength(1);
      expect(messages.filter(m => m.requestMessageId === users[0]!.id && m.turnTerminal)).toMatchObject([
        { role: "bot", kind: "text", turnSucceeded: true, text: reply },
      ]);
    }
    const prompts = readFileSync(plan + ".evidence.jsonl", "utf8").trim().split("\n").map(line => JSON.stringify(JSON.parse(line).prompt));
    expect(prompts.map(prompt => prompt.includes("the listener will hear your answer aloud"))).toEqual([true, false]);
  } finally { await server.close(); }
}, 120_000);

it("keeps a failed outcome write atomic and lets the next message run", async () => {
  const server = await launchVerificationServer();
  const { url, dataDir, logPath } = server.info;
  const cli = (...args: string[]) => runControlOmb([...args, "--url", url]);
  let db: DatabaseSync | undefined;
  try {
    const { bot } = await cli("new-bot", "--name", "Recovery") as { bot: { id: string; activeTaskId: string } };
    const threadId = bot.activeTaskId;
    db = new DatabaseSync(join(dataDir, "messages.db"));
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TRIGGER refuse_result BEFORE UPDATE ON messages
      WHEN json_extract(NEW.json, '$.turnSucceeded') = 1 AND json_extract(NEW.json, '$.turnTerminal') = 1
      BEGIN SELECT RAISE(ABORT, 'fixture refused result'); END`);
    const send = async (text: string) => {
      const sent = await fetch(url + "/api/bots/" + bot.id + "/messages", {
        method: "POST", headers: { origin: url, "content-type": "application/json" },
        body: JSON.stringify({ threadId, text, sendId: randomUUID(), voiceReply: true }),
      });
      expect(await sent.json()).toMatchObject({ threadId, message: { text } });
    };
    await send("First question");
    await vi.waitFor(() => expect(readFileSync(logPath, "utf8")).toContain("fixture refused result"), { timeout: 30_000 });
    db.exec("DROP TRIGGER refuse_result");
    await cli("wait", "--bot", bot.id, "--task", threadId, "--timeout", "30");
    const results = db.prepare("SELECT json_extract(json, '$.turnSucceeded') ok FROM messages WHERE thread_id = ? AND json_extract(json, '$.turnTerminal') = 1");
    expect(results.all(threadId)).toEqual([]);
    await send("Next question");
    await vi.waitFor(() => expect(results.all(threadId)).toEqual([{ ok: 1 }]), { timeout: 30_000 });
  } finally { db?.close(); await server.close(); }
}, 120_000);
