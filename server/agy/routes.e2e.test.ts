import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchOwnHomeFixture } from "../../scripts/testing/own-home-fixture.ts";
import { hostTimeout } from "../testing/host-timeout.ts";
import { DEFAULT_EXECUTION_POLICY } from "../../shared/execution-policy.ts";

it.skipIf(process.platform !== "linux")("a paired owner can review and withdraw one AGY summary with no offline confirmation", async () => {
  const fixture = await launchOwnHomeFixture();
  try {
    const home = join(fixture.root, "server-1");
    const data = join(home, ".openmausbot");
    mkdirSync(data, { recursive: true });
    const bin = join(home, "Applications/Tailscale.app/Contents/MacOS");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "Tailscale"), "#!/bin/sh\necho '{}'\n", { mode: 0o700 });
    const marker = "A private fixture line";
    const question = "List the facts in this message.";
    const source = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", `
      import { Store } from "./server/store.ts";
      const store = new Store(() => ({ instanceId: "claude", model: "claude-sonnet-5" }));
      const bot = store.createBot({ name: "Fixture" }, { seedMessages: false });
      const line = store.appendMessage(bot.threadId, { role: "user", kind: "text", text: ${JSON.stringify(marker)} });
      const another = store.appendMessage(bot.threadId, { role: "user", kind: "text", text: "More " + line.text });
      console.log(JSON.stringify({ botId: bot.id, threadId: bot.threadId, requestId: line.id, anotherId: another.id }));
    `], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, OMB_DATA_DIR: data } }));
    const { as: api, base } = await fixture.addServer("Main", {
      OPENBOT_ALWAYS_ON: "1", OPENBOT_PRIMARY_DEVICE_ID: "unreachable-test-laptop",
      OPENBOT_AGY_URL: "http://100.64.42.100:8798", OPENBOT_AGY_TOKEN_FILE: join(home, "missing"),
    });
    expect((await api("GET", "/api/config")).body.agySummary).toBe(true);
    expect((await fixture.local("GET", "/api/config")).body.agySummary).toBeUndefined();
    const { anotherId, ...ids } = source;
    const inspect = { ...ids, action: "inspect" };
    expect((await fetch(base + "/api/agy", {
      method: "POST", body: JSON.stringify(inspect), headers: { "content-type": "application/json" },
    })).status).toBe(403);
    expect(await api("POST", "/api/agy", inspect)).toMatchObject({ status: 409, body: { code: "agy_disabled" } });
    const policy = { ...DEFAULT_EXECUTION_POLICY, agyEnabled: true };
    expect((await api("PUT", "/api/execution", { revision: 1, policy })).status).toBe(200);
    const preview = await api("POST", "/api/agy", inspect);
    expect(preview.body).toEqual({ status: "ready", canAsk: true, revision: expect.any(String), text: marker, files: [] });
    const submit = { ...ids, action: "summarize", confirmed: true, shareAttachments: false, revision: preview.body.revision };
    const started = await api("POST", "/api/agy", submit);
    expect(started.status).toBe(202);
    expect((await api("POST", "/api/agy", submit)).status).toBe(409);
    const id = started.body.id;
    expect((await api("POST", "/api/agy", inspect)).body).toEqual({ id, status: "queued", pending: true, stopping: false });
    const path = "/api/agy/" + id;
    expect((await api("POST", path + "/cancel", {})).status).toBe(202);
    await expect.poll(async () => (await api("GET", path)).body).toEqual({ id, status: "cancelled", pending: false, stopping: false });
    const review = { ...inspect, requestId: anotherId };
    const { revision } = (await api("POST", "/api/agy", review)).body;
    const ask = { ...submit, action: "ask", requestId: anotherId, question, revision };
    expect((await api("POST", "/api/agy", { ...ask, confirmed: false })).status).toBe(400);
    const asked = await api("POST", "/api/agy", ask);
    expect(asked.status).toBe(202);
    expect(asked.body.id).not.toBe(id);
    expect((await api("POST", "/api/agy", review)).body).toMatchObject({ id: asked.body.id, status: "queued" });
    expect((await api("POST", "/api/agy/" + asked.body.id + "/cancel", {})).status).toBe(202);
    await expect.poll(async () => (await api("POST", "/api/agy", review)).body.status).toBe("cancelled");
    expect(fixture.logs()).not.toContain(question);
    expect(fixture.logs()).not.toContain(marker);
  } finally {
    await fixture.close();
  }
}, hostTimeout(120_000));
