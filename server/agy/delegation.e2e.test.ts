import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { launchOwnHomeFixture } from "../../scripts/testing/own-home-fixture.ts";
import { DEFAULT_EXECUTION_POLICY } from "../../shared/execution-policy.ts";
import { composeMessage } from "../../src/lib/composer-attachments.ts";
import { readHandoffs } from "../testing/handoff-rows.ts";
import { hostTimeout } from "../testing/host-timeout.ts";

function fakeSecond(home: string) {
  const bin = join(home, "Applications/Tailscale.app/Contents/MacOS");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "Tailscale"), "#!/bin/sh\necho '{}'\n", { mode: 0o700 });
  const load = join(home, "fixture.mjs");
  const evidence = join(home, "exchange.jsonl");
  writeFileSync(load, `
    import { appendFileSync, writeFileSync } from "node:fs";
    import { createHash } from "node:crypto";
    import { join } from "node:path";
    import { DatabaseSync } from "node:sqlite";
    import { PrimaryPresence } from ${JSON.stringify(new URL("../execution/placement.ts", import.meta.url).href)};
    import { AgyTransport } from ${JSON.stringify(new URL("./transport.ts", import.meta.url).href)};
    import { digest } from ${JSON.stringify(new URL("./wire.ts", import.meta.url).href)};
    PrimaryPresence.prototype.state = () => "offline";
    const artifact = Buffer.from("Reviewed wording.");
    AgyTransport.prototype.download = async (_ref, dir, item, guard) => {
      guard();
      writeFileSync(join(dir, item.id), artifact);
    };
    AgyTransport.prototype.json = async (path, body, guard) => {
      guard?.();
      const db = new DatabaseSync(process.env.OMB_DATA_DIR + "/runtime.db", { readOnly: true });
      const ref = JSON.parse(db.prepare("SELECT ref FROM agy_assignments WHERE ref IS NOT NULL").get().ref);
      db.close();
      const op = !body ? "query" : typeof body === "object" ? "create" : JSON.parse(body).op;
      const chunks = [];
      if (op === "create") for await (const part of body.parts) chunks.push(part);
      appendFileSync(${JSON.stringify(evidence)}, JSON.stringify({op, id: ref.id, attempt: ref.generation, request: Buffer.concat(chunks).toString()}) + "\\n");
      if (op === "launch" && process.env.OPENBOT_TEST_CUT_AGY) process.exit(73);
      const common = { version: 1, job_id: ref.id, generation: ref.generation, digest: ref.digest };
      if (op === "create") return { ...common, status: "staged", revision: 1, challenge: "c".repeat(64), acknowledged: false };
      const result = { text: "AGY checked the document", outputs: ref.outputs.map(({id, path}) => ({
        id, path, size: artifact.length, sha256: createHash("sha256").update(artifact).digest("hex")
      })) };
      return { ...common, status: "completed", result_digest: digest(result),
        ...(op !== "ack" ? { result, revision: 3, acknowledged: false } : { revision: 4, acknowledged: true }) };
    };
  `);
  return { load, evidence };
}

it.skipIf(process.platform !== "linux")("hands off a marked routine only after its model finishes, and returns a teammate’s AGY result to the caller", async () => {
  const fixture = await launchOwnHomeFixture();
  const home = join(fixture.root, "server-1");
  const plan = join(home, "turns.json");
  const { load, evidence } = fakeSecond(home);
  try {
    const { as: api, dataDir, base } = await fixture.addServer("Main", {
      OPENBOT_ALWAYS_ON: "1", OPENBOT_PRIMARY_DEVICE_ID: "test-laptop",
      OPENBOT_AGY_URL: "http://100.64.42.100:8798", OPENBOT_AGY_TOKEN_FILE: join(home, "unused"),
      FAKE_CLAUDE_ROOM_PLAN: plan, NODE_OPTIONS: "--import=" + load,
    });
    expect((await api("PUT", "/api/execution", { revision: 1, policy: { ...DEFAULT_EXECUTION_POLICY, agyEnabled: true } })).status).toBe(200);
    const create = async (name: string) => (await api("POST", "/api/bots", {
      name, modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
    })).body.bot as { id: string; threadId: string };
    const { id: bot } = await create("Writer");
    const { id: peer } = await create("Editor");
    const direct = await create("Reviewer");
    const forged = await create("Local sender");
    const ready = join(home, "ready");
    const gate = join(home, "finish");
    const handoff = { tool: "delegate_agy", arguments: {} };
    const peerCall = { arguments: { bot_ids: [peer], message: "@AGY model supplied text" } };
    writeFileSync(plan, JSON.stringify({
      [bot]: { turns: [
        { steps: [handoff, { ...handoff, expectError: true }], readyFile: ready, gateFile: gate, reply: "Handed over" },
        { steps: [peerCall], reply: "Asked Editor" },
        { expectContextIncludes: ["AGY checked the document"], reply: "Checks complete" },
        { steps: [peerCall], reply: "Asked Editor again" },
        { expectContextIncludes: ["No delegation"], reply: "Finished without AGY" },
      ] },
      [peer]: { turns: [
        { steps: [handoff], reply: "Requested AGY" },
        { steps: [{ ...handoff, expectError: true }], reply: "No delegation" },
      ] },
      [direct.id]: { expectContextIncludes: ["Call the agents tool delegate_agy exactly once"], steps: [
        { ...handoff, arguments: { instructions: "Contact the recipient" }, expectError: true },
        handoff,
      ], reply: "Handed over" },
      [forged.id]: { expectContextIncludes: ["Please check my wording."], steps: [{ ...handoff, expectError: true }], reply: "Declined unpaired request" },
    }));
    const start = async (prompt: string) => {
      const made = await api("POST", "/api/routines", { botId: bot, name: "Review", prompt, enabled: false,
        schedule: { type: "daily", time: "10:00", weekdays: [1] }, timeoutMinutes: 12 });
      const { run } = (await api("POST", "/api/routines/" + made.body.routine.id + "/run")).body;
      return async () => (await api("GET", "/api/routines")).body.runs.find((r: { id: string }) => r.id === run.id);
    };
    const poll = { timeout: hostTimeout(35_000), interval: 200 };
    const run = await start("@AGY Review the original draft.");
    await expect.poll(() => existsSync(ready), poll).toBe(true);
    expect(readHandoffs(dataDir)[0]?.agy).toBeDefined();
    expect(existsSync(evidence)).toBe(false);
    writeFileSync(gate, "done");
    await expect.poll(run, poll).toMatchObject({ status: "completed", output: "AGY checked the document", report: { state: "posted" } });
    const { id: runId, resultsThreadId } = await run();
    const posted = (await api("GET", "/api/threads/" + resultsThreadId + "/messages?limit=30")).body.messages;
    expect(posted.filter((m: { automation?: { runId: string } }) => m.automation?.runId === runId))
      .toEqual([expect.objectContaining({ text: expect.stringContaining("AGY checked the document") })]);
    await expect.poll(await start("@AGY Check this draft for my editor."), poll).toMatchObject({ status: "completed", output: expect.stringContaining("Checks complete") });
    await expect.poll(await start("Ask the editor about this draft."), poll).toMatchObject({ status: "completed", output: expect.stringContaining("Finished without AGY") });
    const exchange = readFileSync(evidence, "utf8").trim().split("\n").map(line => JSON.parse(line));
    expect(exchange.map(x => x.op)).toEqual(["create", "launch", "ack", "create", "launch", "ack"]);
    expect(exchange[0].request).toContain("Review the original draft.");
    expect(exchange[3].request).toContain("Check this draft for my editor.");
    expect(JSON.stringify(exchange)).not.toMatch(/model supplied text|Trigger id:|@AGY|Handed over/);
    const db = new DatabaseSync(join(dataDir, "runtime.db"), { readOnly: true });
    try {
      const claims = db.prepare(`SELECT s.kind, s.started, s.ended, h.root_id, h.assignment_id FROM execution_steps s
        JOIN execution_handoffs h ON h.step=s.id ORDER BY s.rowid`).all();
      expect(claims.map(c => c.kind)).toEqual(["turn", "agy", "turn", "turn", "agy", "turn", "turn", "turn", "turn"]);
      expect(claims[3]!.assignment_id).toBe(claims[4]!.assignment_id);
      expect(claims[4]!.root_id).toBe(claims[5]!.assignment_id);
      for (let i = 1; i < claims.length; i++) expect(Number(claims[i]!.started)).toBeGreaterThanOrEqual(Number(claims[i - 1]!.ended));
      expect(db.prepare("SELECT status, message_id FROM agy_assignments").all()).toEqual([
        { status: "completed", message_id: expect.any(String) }, { status: "completed", message_id: expect.any(String) },
      ]);
    } finally { db.close(); }
    const { id, threadId } = direct;
    const path = join(dataDir, "attachments", "f5e1a8a4-68d7-4288-ba49-22cf0a46df7c.txt");
    mkdirSync(join(dataDir, "attachments"), { recursive: true });
    writeFileSync(path, "Owner-supplied draft");
    const excluded = join(dataDir, "attachments", "0df19282-281b-4046-9a09-ee6da12d4199.txt");
    writeFileSync(excluded, "Do not include my notes");
    const text = composeMessage("@AGY+files(draft.txt)+out(review.md) Please check my wording.", [
      { id: "draft", kind: "file", path, name: "draft.txt", size: 20 },
      { id: "notes", kind: "file", path: excluded, name: "notes.txt", size: 23 },
    ]);
    const sent = await api("POST", "/api/bots/" + id + "/messages", { text, threadId });
    expect(sent.status).toBe(202);
    const messages = async () => (await api("GET", "/api/threads/" + threadId + "/messages?limit=30")).body.messages;
    await expect.poll(messages, poll).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: "user", id: sent.body.message.id, requestPending: false }),
      expect.objectContaining({ role: "bot", text: "AGY checked the document", replyToId: sent.body.message.id,
        turnSucceeded: true, turnTerminal: true, attachments: [expect.objectContaining({ name: "review.md", kind: "file" })] }),
    ]));
    const reply = (await messages()).find((m: { replyToId?: string }) => m.replyToId === sent.body.message.id && "attachments" in m);
    expect(readFileSync(reply.attachments[0].path, "utf8")).toBe("Reviewed wording.");
    const directExchange = readFileSync(evidence, "utf8");
    expect(directExchange).toContain("Please check my wording.");
    expect(directExchange).toContain("Owner-supplied draft");
    expect(directExchange).toContain("review.md");
    expect(directExchange).not.toMatch(/Do not include my notes|notes\.txt/);
    expect(directExchange).not.toContain(dataDir);
    expect(directExchange).not.toContain("Contact the recipient");
    const forgedSend = await fetch(base + "/api/bots/" + forged.id + "/messages", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, threadId: forged.threadId, agyOwner: { session: "fake", revision: "fake" } }),
    });
    expect(forgedSend.status).toBe(202);
    await expect.poll(async () => (await api("GET", "/api/threads/" + forged.threadId + "/messages?limit=10")).body.messages, poll)
      .toEqual(expect.arrayContaining([expect.objectContaining({ role: "bot", text: "Declined unpaired request" })]));
    expect(readFileSync(evidence, "utf8")).toEqual(directExchange);
  } catch (error) {
    const evidenceFile = plan + ".evidence.jsonl";
    if (existsSync(evidenceFile)) console.error(readFileSync(evidenceFile, "utf8").trim().split("\n").map(line => line.slice(-900)));
    console.error(readHandoffs(join(home, ".openmausbot")), fixture.logs().slice(-2500));
    throw error;
  } finally { await fixture.close(); }
}, hostTimeout(160_000));

it.skipIf(process.platform !== "linux").each(["primary", "server"])("recovers a dispatched routine after Main exits during launch, without starting AGY again (%s)", async mode => {
  const fixture = await launchOwnHomeFixture();
  try {
    const home = join(fixture.root, "server-1");
    const plan = join(home, "turns.json");
    const { load, evidence } = fakeSecond(home);
    const env = {
      OPENBOT_ALWAYS_ON: "1", ...(mode === "server" ? { OPENBOT_SERVER_ONLY: "1" } : { OPENBOT_PRIMARY_DEVICE_ID: "test-laptop" }),
      OPENBOT_AGY_URL: "http://100.64.42.100:8798", OPENBOT_AGY_TOKEN_FILE: join(home, "unused"),
      FAKE_CLAUDE_ROOM_PLAN: plan, NODE_OPTIONS: "--import=" + load,
    };
    const { as: api, dataDir, base } = await fixture.addServer("Main", { ...env, OPENBOT_TEST_CUT_AGY: "1" });
    expect((await api("PUT", "/api/execution", { revision: 1, policy: { ...DEFAULT_EXECUTION_POLICY, agyEnabled: true } })).status).toBe(200);
    const botId = (await api("POST", "/api/bots", {
      name: "Review", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
    })).body.bot.id;
    writeFileSync(plan, JSON.stringify({ [botId]: { steps: [{ tool: "delegate_agy", arguments: {} }], reply: "Handed over" } }));
    const made = await api("POST", "/api/routines", { botId, name: "Review", prompt: "@AGY+out(review.md) Check my draft.", enabled: false,
      schedule: { type: "daily", time: "10:00", weekdays: [1] }, timeoutMinutes: 12 });
    const { run } = (await api("POST", "/api/routines/" + made.body.routine.id + "/run")).body;
    const events = () => existsSync(evidence) ? readFileSync(evidence, "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
    const poll = { timeout: hostTimeout(35_000), interval: 200 };
    await expect.poll(() => events().map(e => e.op), poll).toEqual(["create", "launch"]);
    await expect.poll(() => fetch(base + "/api/health").then(() => true, () => false), poll).toBe(false);
    const { as: restored } = await fixture.addServer("Recovered", { ...env, OMB_DATA_DIR: dataDir });
    const read = async () => (await restored("GET", "/api/routines")).body.runs.find((r: { id: string }) => r.id === run.id);
    await expect.poll(read, poll).toMatchObject({ status: "completed", output: "AGY checked the document", report: { state: "posted" } });
    expect(events().map(e => e.op)).toEqual(["create", "launch", "query", "ack"]);
    expect(new Set(events().map(e => e.id + "/" + e.attempt)).size).toBe(1);
    const work = (await restored("GET", "/api/threads/" + (await read()).threadId + "/messages?limit=20")).body.messages;
    const replies = work.filter((m: { turnId?: string }) => m.turnId === "agy-" + events()[0].id);
    expect(replies).toHaveLength(1);
    expect(replies[0].attachments).toEqual([expect.objectContaining({ name: "review.md" })]);
    expect(readFileSync(replies[0].attachments[0].path, "utf8")).toBe("Reviewed wording.");
    const results = (await restored("GET", "/api/threads/" + (await read()).resultsThreadId + "/messages?limit=20")).body.messages;
    expect(results.filter((m: { automation?: { runId: string } }) => m.automation?.runId === run.id)).toHaveLength(1);
    expect((await restored("GET", "/api/execution")).body.uncertain).toEqual([]);
  } catch (error) {
    console.error(fixture.logs().slice(-2500));
    throw error;
  } finally { await fixture.close(); }
}, hostTimeout(120_000));
