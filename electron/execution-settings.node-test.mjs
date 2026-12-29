import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLaptopControls } from "./execution-settings.mjs";
import { workerSettings } from "./execution-worker.mjs";

const target = { status: "service-verified", origin: "https://main.test", environmentId: randomUUID(), deviceId: "primary" };
const models = [{ instanceId: "mine", driverKind: "openai-compat", model: "reader" }];

function fixture(t, answers, allowed = true, fetch) {
  const dir = mkdtempSync(join(tmpdir(), "openbot-enrollment-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storage = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: data => data.toString() };
  const settings = workerSettings(dir, storage);
  const calls = [];
  const proc = new EventEmitter();
  proc.postMessage = msg => {
    assert.equal(msg.action, "catalog");
    proc.emit("message", { type: msg.type, id: msg.id, result: { models } });
  };
  const controls = createLaptopControls({
    app: { getPath: () => dir }, storage, server: () => proc, available: () => allowed, fetch,
    install: async () => { calls.push("install"); return target; },
    dialog: { showMessageBox: async opts => {
      calls.push(opts.message);
      return { response: opts.buttons ? answers.shift() : 0 };
    } },
    start() {
      try { if (!settings.load().enabled) return; } catch { return; }
      calls.push("start");
      return { busy: () => false, close: () => calls.push("close") };
    },
  });
  t.after(() => controls.close());
  return { controls, settings, calls };
}

test("server assignment alone cannot approve model use and a cancelled selection stays disabled", async t => {
  const { controls, settings, calls } = fixture(t, [2, 0, 4]);
  await controls.menu.install();
  assert.equal(settings.load().enabled, false);
  await controls.menu.manage();
  assert.equal(settings.load().enabled, false);
  assert(!calls.includes("start"));
});

test("seals approved models to the verified target, and turning off removes the grant", async t => {
  const { controls, settings, calls } = fixture(t, [0, 1, 1]);
  await controls.menu.install();
  assert.deepEqual(settings.load(), {
    origin: target.origin, environmentId: target.environmentId, deviceId: "primary", enabled: true, models, concurrency: 2,
  });
  assert.equal(calls.filter(call => call === "start").length, 1);
  await controls.menu.manage();
  assert.equal(settings.load().enabled, false);
  assert.deepEqual(settings.load().models, []);
  assert.equal(calls.at(-1), "close");
});

test("setup never opens the host selector or pairing dialog while computer control is in use", async t => {
  const { controls, calls } = fixture(t, [], false);
  await controls.menu.install();
  assert(!calls.includes("install"));
  assert(!calls.includes("start"));
});

test("a move needs a fresh signed round trip to the exact approved server", async t => {
  const probes = [];
  const { controls } = fixture(t, [0, 1, 1], true, async (url, init) => {
    const { message, signature } = JSON.parse(init.body);
    probes.push({ url, message, signature });
    return Response.json({ challenge: probes[0].message.challenge, ready: true });
  });
  await controls.menu.install();
  assert.equal(await controls.ready({ ...target, origin: "https://other.test" }), false);
  assert.equal(await controls.ready({ ...target, environmentId: randomUUID() }), false);
  assert.equal(probes.length, 0);
  assert.equal(await controls.ready(target), true);
  assert.equal(probes[0].url, target.origin + "/api/execution/worker");
  assert.equal(probes[0].message.op, "probe");
  assert.equal(probes[0].message.deviceId, target.deviceId);
  assert.ok(probes[0].signature);
  assert.equal(await controls.ready(target), false);
  await controls.menu.manage();
  assert.equal(await controls.ready(target), false);
  assert.equal(probes.length, 2);
});
