import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchOwnHomeFixture } from "../../scripts/testing/own-home-fixture.ts";
import { hostTimeout } from "../testing/host-timeout.ts";

it.skipIf(process.platform !== "linux")("hands a paired owner's tool-free turn to the pinned laptop and stores the answer once", async () => {
  const fixture = await launchOwnHomeFixture();
  try {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const deviceId = "fixture-windows";
    const model = { instanceId: "personal", driverKind: "openai-compat", model: "model-test" };
    const home = join(fixture.root, "server-1");
    const bin = join(home, "Applications/Tailscale.app/Contents/MacOS");
    mkdirSync(bin, { recursive: true });
    const state = { BackendState: "Running", Self: { ID: "main", Online: true }, Peer: { laptop: { ID: deviceId, Online: true } } };
    writeFileSync(join(bin, "Tailscale"), "#!/bin/sh\necho '" + JSON.stringify(state) + "'\n", { mode: 0o700 });
    const data = join(home, ".openmausbot");
    mkdirSync(data, { recursive: true });
    const disabled = Object.fromEntries(["codex", "cursor", "githubCopilot", "openaiCompat", "qwen", "hermes", "pi", "claude"].map(id => [id, { driver: "fixture-disabled" }]));
    writeFileSync(join(data, "config.json"), JSON.stringify({
      instances: { ...disabled, personal: { driver: model.driverKind, config: { model: model.model, url: "https://engine.test/v1", key: "fixture-only-key" } } },
    }));
    const main = await fixture.addServer("Main", {
      OPENBOT_ALWAYS_ON: "1", OPENBOT_PRIMARY_DEVICE_ID: deviceId,
      OPENBOT_PRIMARY_WORKER_KEY: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    });
    const { as: api } = main;
    const { environmentId } = (await api("GET", "/api/auth/session")).body;
    const path = "/api/execution/worker";
    const signed = (data: object) => {
      const message = { ...data, version: 1, environmentId, deviceId, at: Date.now(), nonce: randomUUID() };
      return { message, signature: sign(null, Buffer.from(JSON.stringify(message)), privateKey).toString("base64url") };
    };
    const call = (data: object) => api("POST", path, signed(data));
    const poll = { op: "poll", running: [], models: [model] };
    const options = { timeout: hostTimeout(20_000), interval: 200 };
    await expect.poll(async () => (await api("GET", "/api/execution")).body.primary, options).toBe("online");
    expect((await api("POST", path, poll)).status).toBe(403);
    const probe = { op: "probe", challenge: randomUUID() };
    expect((await call(probe)).body).toEqual({ challenge: probe.challenge, ready: true });
    expect((await call(poll)).status).toBe(200);
    const created = await api("POST", "/api/bots", {
      name: "Laptop probe", modelSelection: { instanceId: model.instanceId, model: model.model }, settings: { toolScope: { allow: [] } },
    });
    expect(created.status, JSON.stringify(created.body.error)).toBe(201);
    const { id: botId, threadId } = created.body.bot;
    const sent = await api("POST", "/api/bots/" + botId + "/messages", { threadId, text: "My laptop question" });
    expect(sent.status, JSON.stringify(sent.body.error)).toBe(202);
    await expect.poll(async () => (await api("GET", "/api/execution")).body.queued, options).toBe(1);
    expect((await call(probe)).body).toEqual({ challenge: probe.challenge, ready: false });
    const offered = await call(poll);
    expect(offered.body.offer).toMatchObject({ ...model, kind: "chat" });
    const { id, attempt } = offered.body.offer;
    const accept = signed({ op: "accept", id, attempt });
    expect((await fetch(main.base + path, {
      method: "POST", body: JSON.stringify(accept), headers: { "content-type": "application/json" },
    })).status).toBe(403);
    const job = await api("POST", path, accept);
    expect(job.body.input.text).toContain("My laptop question");
    expect(JSON.stringify(job.body)).not.toContain("fixture-only-key");
    expect((await api("POST", path, accept)).status).toBe(403);
    const result = { op: "finish", id, attempt, result: { status: "completed", text: "Answer from the enrolled laptop" } };
    expect((await call(result)).status).toBe(200);
    expect((await call(result)).status).toBe(403);
    await expect.poll(async () => {
      const transcript = (await api("GET", "/api/threads/" + threadId + "/messages?limit=20")).body;
      return transcript.messages.filter((m: { text: string }) => m.text === result.result.text).length;
    }, options).toBe(1);
    expect((await api("GET", "/api/execution")).body).toMatchObject({ active: false, queued: 0, uncertain: [] });
  } finally {
    await fixture.close();
  }
}, hostTimeout(120_000));
