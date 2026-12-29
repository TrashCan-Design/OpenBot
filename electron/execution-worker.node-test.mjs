import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { createExecutionWorker } from "./execution-worker.mjs";

test("a malformed accepted Data preview is cancelled before local execution", async () => {
  const preview = { botId: "data-bot", target: "a".repeat(64), label: "Data" };
  for (const flaw of ["missing-preview", "missing-deadline"]) {
    const environmentId = randomUUID();
    const id = randomUUID();
    const attempt = randomUUID();
    const calls = [];
    const proc = new EventEmitter();
    proc.postMessage = message => {
      assert.equal(message.action, "check");
      queueMicrotask(() => proc.emit("message", { type: message.type, id: message.id,
        result: { models: [], previews: [preview] } }));
    };
    const fetch = async (url, init) => {
      const route = new URL(url).pathname;
      if (route === "/api/auth/session") return Response.json({ kind: "session", own: true });
      if (route === "/.well-known/openmausbot/environment") return Response.json({ environmentId });
      const command = JSON.parse(init.body).message;
      calls.push(command);
      if (command.op === "poll") return Response.json({ keep: [], offer: { id, attempt, kind: "preview",
        target: preview.target, botId: preview.botId } });
      if (command.op === "accept") return Response.json({ id, attempt, startBy: Date.now() + 10_000,
        ...(flaw === "missing-deadline" ? {} : { deadline: Date.now() + 20_000 }),
        input: flaw === "missing-preview" ? { kind: "preview" } : { kind: "preview", preview } });
      if (command.op === "finish") return Response.json({ ok: true });
      throw new Error(`Unexpected worker operation ${command.op}`);
    };
    let written = false;
    const worker = createExecutionWorker({
      config: { origin: "https://main.test", environmentId, deviceId: "primary", models: [],
        previews: [preview.target], concurrency: 1, enabled: true },
      key: generateKeyPairSync("ed25519").privateKey,
      home: () => ({ origin: "https://main.test", environmentId }),
      server: () => proc, idle: () => "idle", fetch,
      journal: { read: () => [], write: () => { written = true; } },
    });
    await worker.tick();
    assert.deepEqual(calls.map(call => call.op), ["poll", "accept", "finish"], flaw);
    assert.equal(calls.at(-1).result.status, "cancelled", flaw);
    assert.equal(written, false, flaw);
    assert.equal(worker.busy(), false, flaw);
    worker.close();
  }
});
