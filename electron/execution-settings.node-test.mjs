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

function fixture(t, answers, allowed = true, fetch, desktops, desktopModels = models, imageModels, previews, catalogModels = models, dataGrants) {
  const dir = mkdtempSync(join(tmpdir(), "openbot-enrollment-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storage = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: data => data.toString() };
  const settings = workerSettings(dir, storage);
  const calls = [];
  const proc = new EventEmitter();
  proc.postMessage = msg => {
    assert.equal(msg.action, "catalog");
    proc.emit("message", { type: msg.type, id: msg.id, result: { models: catalogModels, desktops, desktopModels, imageModels, previews, dataGrants } });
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

test("skipping every permission explicitly offers to retain or remove existing grants", async t => {
  const { controls, settings, calls } = fixture(t, [0, 1, 0, 1, 1, 0, 1, 0]);
  await controls.menu.install();
  const saved = settings.load();
  await controls.menu.manage();
  assert.equal(calls.at(-1), "Turn off laptop execution?");
  assert.deepEqual(settings.load(), saved);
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

test("shared VPS access requires a separate bot choice and is cleared on revocation", async t => {
  const desktops = [{ label: "Research", target: "a".repeat(64) }, { label: "Editor", target: "b".repeat(64) }];
  const { controls, settings } = fixture(t, [0, 1, 0, 1, 1], true, undefined, desktops);
  await controls.menu.install();
  assert.deepEqual(settings.load().desktops, [desktops[0].target]);
  await controls.menu.manage();
  assert.equal(settings.load().enabled, false);
  assert.equal(settings.load().desktops, undefined);
});

test("cancelling desktop selection grants neither model nor VPS access", async t => {
  const { controls, settings } = fixture(t, [0, 1, 2], true, undefined, [{ label: "Research", target: "a".repeat(64) }]);
  await controls.menu.install();
  assert.equal(settings.load().enabled, false);
  assert.equal(settings.load().desktops, undefined);
});

test("a text-only model never prompts for desktop access on behalf of a different model", async t => {
  const computers = [{ label: "Research", target: "a".repeat(64) }];
  const { controls, settings, calls } = fixture(t, [0, 1, 0], true, undefined, computers, [{ ...models[0], model: "different" }]);
  await controls.menu.install();
  assert.equal(settings.load().enabled, true);
  assert.equal(settings.load().desktops, undefined);
  assert(!calls.some(message => message.includes("shared VPS")));
});

test("image access requires a separate grant and is removed when changing to text only", async t => {
  const { controls, settings } = fixture(t, [0, 0, 0, 0, 0, 0, 1], true, undefined, [], [], models);
  await controls.menu.install();
  assert.deepEqual(settings.load().imageModels, models);
  await controls.menu.manage();
  assert.deepEqual(settings.load().models, models);
  assert.equal(settings.load().imageModels, undefined);
  settings.save({ ...settings.load(), imageModels: [{ ...models[0], model: "unapproved" }] });
  assert.throws(() => settings.load(), /Invalid laptop settings/);
});

test("local Data access requires a separate bot grant and is cleared on revocation", async t => {
  const previews = [{ botId: "data-bot", target: "a".repeat(64), label: "Data" },
    { botId: "other-bot", target: "b".repeat(64), label: "Other Data" }];
  const { controls, settings } = fixture(t, [0, 1, 0, 1, 1], true, undefined, [], [], undefined, previews);
  await controls.menu.install();
  assert.deepEqual(settings.load().previews, [previews[0].target]);
  await controls.menu.manage();
  assert.equal(settings.load().previews, undefined);
  settings.save({ ...settings.load(), previews: ["invalid"] });
  assert.throws(() => settings.load(), /Invalid laptop settings/);
});

test("local Data preview works with its own grant when no model is ready", async t => {
  const previews = [{ botId: "data-bot", target: "a".repeat(64), label: "Data" }];
  const probes = [];
  const { controls, settings } = fixture(t, [0, 0, 1], true, async (url, init) => {
    const { message } = JSON.parse(init.body);
    probes.push({ url, message });
    return Response.json({ ready: true, challenge: message.challenge });
  }, [], [], [], previews, []);
  await controls.menu.install();
  assert.deepEqual(settings.load().models, []);
  assert.deepEqual(settings.load().previews, [previews[0].target]);
  assert.equal(settings.load().concurrency, 1);
  assert.equal(await controls.ready(target), true);
  assert.equal(probes.length, 1);
  await controls.menu.manage();
  assert.equal(settings.load().enabled, false);
  assert.equal(await controls.ready(target), false);
});

test("grants a model access to one Data file independently of previews and removes it on revocation", async t => {
  const grant = { ...models[0], target: "a".repeat(64), file: "b".repeat(64) };
  const entries = [{ ...grant, label: "Reports" }, { ...grant, label: "Other", model: "unapproved" }];
  const { controls, settings, calls } = fixture(t, [0, 1, 1, 0, 1], true, undefined, undefined, models,
    undefined, [{ target: grant.file, label: "Reports" }], models, entries);
  await controls.menu.install();
  assert.deepEqual(settings.load().dataGrants, [grant]);
  assert.equal(settings.load().previews, undefined);
  assert.equal(calls.filter(message => message === "Let this model read this bot’s laptop Data?").length, 1);
  await controls.menu.manage();
  assert.equal(settings.load().dataGrants, undefined);
  settings.save({ ...settings.load(), dataGrants: [grant] });
  assert.throws(() => settings.load(), /Invalid laptop settings/);
});
