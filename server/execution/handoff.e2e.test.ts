import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { launchOwnHomeFixture } from "../../scripts/testing/own-home-fixture.ts";
import { readHandoffs } from "../testing/handoff-rows.ts";
import { hostTimeout } from "../testing/host-timeout.ts";

it.skipIf(process.platform !== "linux")("runs a routine's teammates one at a time and returns both results to its original turn", async () => {
  const fixture = await launchOwnHomeFixture();
  try {
    const plan = join(fixture.root, "agents.json");
    const { as: request, dataDir } = await fixture.addServer("Main", { OPENBOT_MAX_CONCURRENT_TURNS: "1", FAKE_CLAUDE_ROOM_PLAN: plan });
    const bot = async (name: string) => (await request("POST", "/api/bots", {
      name, modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
    })).body.bot.id as string;
    const owner = await bot("Owner");
    const first = await bot("Researcher");
    const second = await bot("Editor");
    const gate = join(fixture.root, "finish");
    writeFileSync(plan, JSON.stringify({
      [owner]: {
        steps: [{ arguments: { bot_ids: [first, second], message: "Check the document." } }],
        gateFile: gate, reply: "Asked my team", resumeReply: "Both checks returned",
      },
      [first]: { reply: "References checked" },
      [second]: { reply: "Spelling checked" },
    }));
    const made = await request("POST", "/api/routines", {
      botId: owner, name: "Document review", prompt: "Ask the researcher and editor to check the document.", enabled: false,
      schedule: { type: "daily", time: "10:00", weekdays: [1] }, execution: { queueMinutes: 20 }, timeoutMinutes: 12,
    });
    const { run } = (await request("POST", "/api/routines/" + made.body.routine.id + "/run")).body;
    const rows = () => readHandoffs(dataDir);
    const poll = { timeout: hostTimeout(40_000), interval: 200 };
    await expect.poll(() => rows().map(row => [row.botId, row.status]), poll)
      .toEqual([[owner, "source"], [first, "queued"], [second, "queued"]]);
    writeFileSync(gate, "done");
    await expect.poll(async () => (await request("GET", "/api/routines")).body.runs.find((r: { id: string }) => r.id === run.id), poll)
      .toMatchObject({ status: "completed", output: expect.stringContaining("Both checks returned") });
    const evidence = readFileSync(plan + ".evidence.jsonl", "utf8").trim().split("\n").map(line => JSON.parse(line));
    expect(evidence.map(turn => turn.botId)).toEqual([owner, first, second, owner]);
    const returned = JSON.stringify(evidence.at(-1));
    expect(returned).toContain("References checked");
    expect(returned).toContain("Spelling checked");
    const [root, research, edit] = rows();
    expect(rows().map(row => [row.status, row.executions])).toEqual([["completed", 2], ["completed", 1], ["completed", 1]]);
    const db = new DatabaseSync(join(dataDir, "runtime.db"), { readOnly: true });
    try {
      const claims = db.prepare(`SELECT h.*, s.started, s.ended, r.policy FROM execution_handoffs h
        JOIN execution_steps s ON s.id=h.step JOIN execution_routines r ON r.step=s.id
        WHERE r.run_id=? ORDER BY s.rowid`).all(run.id);
      expect(claims.map(c => c.assignment_id)).toEqual([root!.id, research!.id, edit!.id, root!.id]);
      for (const [i, claim] of claims.entries()) {
        expect(claim.root_id).toBe(root!.id);
        expect(JSON.parse(String(claim.policy))).toMatchObject({ executionMinutes: 12, queueMinutes: 20 });
        expect(Number(claim.active_ms)).toBeGreaterThan(0);
        if (i) expect(Number(claim.started)).toBeGreaterThanOrEqual(Number(claims[i - 1]!.ended));
      }
    } finally { db.close(); }
  } finally {
    await fixture.close();
  }
}, hostTimeout(150_000));
