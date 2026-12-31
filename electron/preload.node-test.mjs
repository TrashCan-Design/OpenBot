import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";

// Node tests run without Electron: satisfy preload's require("electron") from the require cache; the real preload still runs.
const require = createRequire(import.meta.url);

const listeners = new Map();
const exposed = { name: null, api: null };
const invocations = [];
const fakeIpcRenderer = {
  on: (channel, handler) => {
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel).add(handler);
  },
  removeListener: (channel, handler) => {
    listeners.get(channel)?.delete(handler);
  },
  invoke: async (...args) => { invocations.push(args); },
  send: () => undefined,
};
const fakeElectron = {
  ipcRenderer: fakeIpcRenderer,
  contextBridge: {
    exposeInMainWorld: (name, api) => {
      exposed.name = name;
      exposed.api = api;
    },
  },
  webUtils: { getPathForFile: () => "" },
};

const electronEntry = require.resolve("electron");
require.cache[electronEntry] = {
  id: electronEntry,
  filename: electronEntry,
  loaded: true,
  exports: fakeElectron,
};
require("./preload.cjs");

const emit = (channel, ...args) => {
  for (const handler of listeners.get(channel) ?? []) handler({}, ...args);
};
const subscriberCount = (channel) => listeners.get(channel)?.size ?? 0;

test("exposes the full local-shell bridge on window.ogb", () => {
  assert.equal(exposed.name, "ogb");
  assert.equal(typeof exposed.api, "object");
  assert.equal(typeof exposed.api.onOpenAppSettings, "function");
});

test("openLogsFolder asks main for its own logs folder and names no path", async () => {
  const before = invocations.length;
  await exposed.api.openLogsFolder("C:\\Windows\\System32");
  assert.deepEqual(invocations.slice(before), [["desktop:open-logs"]]);
});

test("copyText forwards only the text over the explicit clipboard:write-text channel", async () => {
  const before = invocations.length;
  await exposed.api.copyText("hello");
  assert.deepEqual(invocations.slice(before), [["clipboard:write-text", "hello"]]);
  assert.equal("ipcRenderer" in exposed.api, false);
});

test("browser control forwards a separate per-device capability, not the cloud grant", async () => {
  const before = invocations.length;
  await exposed.api.companion.browserControl("phone-1", true);
  await exposed.api.companion.browserControl("phone-1", false);
  assert.deepEqual(invocations.slice(before), [
    ["companion:browser-control", "phone-1", true],
    ["companion:browser-control", "phone-1", false],
  ]);
});

test("the talk bridge asks main over its own channels with only what it understands", async () => {
  const before = invocations.length;
  await exposed.api.talkShortcut.state();
  await exposed.api.talkShortcut.set({ enabled: false, key: "ctrl-shift-space", extra: "x" });
  await exposed.api.callActive(true);
  await exposed.api.callActive("yes");
  assert.deepEqual(invocations.slice(before), [["talk-shortcut:state"], ["talk-shortcut:set", { enabled: false, key: "ctrl-shift-space" }], ["call:active", true], ["call:active", false]]);
});

test("account prepare asks for the secure address over its own channel and sends nothing from the page", async () => {
  const before = invocations.length;
  await exposed.api.companionAccount.prepare({ endpoint: "https://evil.example.test" });
  assert.deepEqual(invocations.slice(before), [["companion-account:prepare"]]);
});

test("onOpenAppSettings subscribes to the exact app:open-settings channel, forwards every emit, and unsubscribes cleanly", () => {
  // main.mjs sends "app:open-settings"; a different name would leave the shortcut inert while menu tests still pass.
  const cbCalls = [];
  const unsubscribe = exposed.api.onOpenAppSettings(() => cbCalls.push(1));
  assert.equal(subscriberCount("app:open-settings"), 1);

  emit("app:open-settings");
  emit("app:open-settings");
  assert.equal(cbCalls.length, 2);

  unsubscribe();
  assert.equal(subscriberCount("app:open-settings"), 1, "the preload retains its cold-start listener");
  emit("app:open-settings");
  assert.equal(cbCalls.length, 2);
});

test("an organisation action arriving before React subscriptions is delivered exactly once after mount", async () => {
  emit("app:open-settings", "organization");
  const calls = [];
  const unsubscribe = exposed.api.onOpenAppSettings(section => calls.push(["app", section]));
  const unsubscribePanel = exposed.api.onOpenAppSettings(section => calls.push(["panel", section]));
  assert.deepEqual(calls, []);
  await Promise.resolve();
  assert.deepEqual(calls, [["app", "organization"], ["panel", "organization"]]);
  unsubscribe(); unsubscribePanel();
  const late = exposed.api.onOpenAppSettings(section => calls.push(["late", section]));
  await Promise.resolve();
  assert.equal(calls.length, 2, "later subscriptions must not reopen Settings");
  late();
});

test("a transient subscription cannot consume a cold-start action before the actual mount", async () => {
  emit("app:open-settings", "organization");
  const calls = [];
  exposed.api.onOpenAppSettings(section => calls.push(section))();
  await Promise.resolve();
  assert.deepEqual(calls, []);
  const unsubscribe = exposed.api.onOpenAppSettings(section => calls.push(section));
  await Promise.resolve();
  assert.deepEqual(calls, ["organization"]);
  unsubscribe();
});

test("native Settings requests accept only the fixed organisation section, Cloud link and plain Cloud settings", () => {
  const calls = [];
  const unsubscribe = exposed.api.onOpenAppSettings(section => calls.push(section));
  emit("app:open-settings", "organization");
  emit("app:open-settings", "cloud");
  emit("app:open-settings", "cloud-settings");
  emit("app:open-settings", "transfer");
  emit("app:open-settings", "https://other.example");
  emit("app:open-settings", "cloudAccount");
  emit("app:open-settings", "openmausbot://cloud");
  emit("app:open-settings", { section: "organization", url: "https://other.example" });
  emit("app:open-settings", ["cloud"]);
  assert.deepEqual(calls, ["organization", "cloud", "cloud-settings", "transfer", undefined, undefined, undefined, undefined, undefined]);
  unsubscribe();
});

test("a Settings page name from Switch to This computer reaches Settings, also before React subscribes", async () => {
  const calls = [];
  const unsubscribe = exposed.api.onOpenAppSettings(section => calls.push(section));
  try {
    emit("app:open-settings", "app");
    emit("app:open-settings", "account");
    emit("app:open-settings", "phone");
  } finally { unsubscribe(); }
  assert.deepEqual(calls, ["app", "account", "phone"]);
  emit("app:open-settings", "account");
  const later = exposed.api.onOpenAppSettings(section => calls.push(section));
  await Promise.resolve();
  assert.deepEqual(calls.slice(3), ["account"]);
  later();
});

test("a Cloud link arriving before React subscriptions is delivered exactly once after mount", async () => {
  emit("app:open-settings", "https://other.example");
  emit("app:open-settings", "cloud");
  const calls = [];
  const unsubscribe = exposed.api.onOpenAppSettings(section => calls.push(section));
  await Promise.resolve();
  assert.deepEqual(calls, ["cloud"]);
  unsubscribe();
  const late = exposed.api.onOpenAppSettings(section => calls.push(section));
  await Promise.resolve();
  assert.deepEqual(calls, ["cloud"], "later subscriptions must not reopen Settings");
  late();
});

const preloadSource = readFileSync(new URL("./preload.cjs", import.meta.url), "utf8");
const localFixtureOrigin = "http://127.0.0.1:8799";

function preloadFixture(argv, origin = localFixtureOrigin) {
  let bridge;
  const channels = new Set();
  vm.runInNewContext(preloadSource, {
    process: { platform: "linux", argv }, location: { origin },
    require: () => ({ contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
      ipcRenderer: { on: channel => channels.add(channel), removeListener() {}, send() {}, sendSync: () => false, invoke: async () => {} },
      webUtils: {} }),
  });
  return { bridge, channels };
}

test("primary and legacy local-origin flags restrict the private bridge to their exact origin", () => {
  for (const prefix of ["--openbot-local-origin=", "--omb-local-origin="]) {
    const argv = [`${prefix}${localFixtureOrigin}`];
    const local = preloadFixture(argv).bridge;
    assert.equal(local.app.ownPage, true);
    assert.equal(typeof local.remoteClient.pair, "function");
    const remote = preloadFixture(argv, "https://remote.example.test").bridge;
    assert.equal(remote.app.ownPage, false);
    assert.equal("remoteClient" in remote, false);
    assert.equal("companion" in remote, false);
    assert.equal("copyText" in remote, false);
  }
});

test("the primary origin wins over a legacy origin in either argument order", () => {
  const primary = `--openbot-local-origin=${localFixtureOrigin}`;
  const legacy = "--omb-local-origin=https://remote.example.test";
  for (const argv of [[primary, legacy], [legacy, primary]]) {
    assert.equal(preloadFixture(argv).bridge.app.ownPage, true);
    const remote = preloadFixture(argv, "https://remote.example.test").bridge;
    assert.equal(remote.app.ownPage, false);
    assert.equal("companion" in remote, false);
  }
});

test("an explicitly empty local origin grants no private bridge and does not fall back to legacy", () => {
  for (const argv of [["--omb-local-origin="], ["--openbot-local-origin="],
    ["--omb-local-origin=" + localFixtureOrigin, "--openbot-local-origin="]]) {
    const { bridge } = preloadFixture(argv);
    assert.equal(bridge.app.ownPage, false);
    assert.equal("remoteClient" in bridge, false);
    assert.equal("companion" in bridge, false);
  }
});

test("either remote-client marker reports remote mode and disables local backup collection", () => {
  const origin = `--openbot-local-origin=${localFixtureOrigin}`;
  const company = "--omb-company-desktop=1";
  for (const markers of [["--openbot-remote-client"], ["--openmausbot-remote-client"],
    ["--openbot-remote-client", "--openmausbot-remote-client"]]) {
    const { bridge, channels } = preloadFixture([origin, company, ...markers]);
    assert.equal(bridge.remoteClient.active, true);
    assert.equal(channels.has("company-backups:collect-client-state"), false);
  }
  const { bridge, channels } = preloadFixture([origin, company]);
  assert.equal(bridge.remoteClient.active, false);
  assert.equal(channels.has("company-backups:collect-client-state"), true);
});

test("Windows requires a gesture, then allows one rearm after each matching successful playback", async () => {
  const activation = { isActive: false };
  let speech, visibility;
  const doc = { hidden: false, addEventListener: (_, handler) => { visibility = handler; } };
  vm.runInNewContext(preloadSource, {
    process: { platform: "win32", argv: ["--openbot-local-origin=" + localFixtureOrigin] },
    navigator: { userActivation: activation }, document: doc, location: { origin: localFixtureOrigin },
    require: () => ({ contextBridge: { exposeInMainWorld: (_, api) => { speech = api.localSpeech; } },
      ipcRenderer: { on() {}, sendSync: () => false, invoke: async () => true } }),
  });
  const listen = { id: "one", mode: "listen", voiceId: "one" };
  const read = { ...listen, id: "reply", mode: "read", text: "Answer" };
  assert.equal(await speech.run(listen), false);
  activation.isActive = true;
  assert.equal(await speech.run(listen), true);
  activation.isActive = false;
  assert.equal(await speech.run(listen), false);
  assert.equal(await speech.run({ ...read, voiceId: "other" }), false);
  assert.equal(await speech.run(read), true);
  assert.equal(await speech.run({ ...listen, id: "two" }), true);
  assert.equal(await speech.run(read), true);
  doc.hidden = true;
  visibility();
  doc.hidden = false;
  assert.equal(await speech.run(listen), false);
});
