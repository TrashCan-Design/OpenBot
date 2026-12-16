import assert from "node:assert/strict";
import test from "node:test";
import { stopUtilityServerProcess } from "./utility-server-stop.mjs";

test("private graceful shutdown and child exit precede any Windows tree kill", async () => {
  let exit;
  const exited = new Promise((resolve) => { exit = resolve; });
  const events = [];
  const proc = { pid: 42, postMessage: (message) => { events.push(message.type); exit(); }, kill: () => events.push("kill") };
  assert.equal(await stopUtilityServerProcess(proc, exited, { platform: "win32", killTree: async () => { events.push("taskkill"); } }), true);
  assert.deepEqual(events, ["openbot:graceful-shutdown"]);
});

test("Windows waits through the grace window before a bounded tree-kill fallback", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let exit;
  const exited = new Promise((resolve) => { exit = resolve; });
  const events = [];
  const proc = { pid: 42, postMessage: () => events.push("graceful"), kill: () => events.push("kill") };
  const stopped = stopUtilityServerProcess(proc, exited, { platform: "win32", timeoutMs: 9_500, killTree: async () => { events.push("taskkill"); exit(); } });
  t.mock.timers.tick(9_499); await Promise.resolve();
  assert.deepEqual(events, ["graceful"]);
  t.mock.timers.tick(1);
  assert.equal(await stopped, true);
  assert.deepEqual(events, ["graceful", "taskkill"]);
});

test("a child that never exits is reported as failed rather than an unbounded wait", async () => {
  const events = [];
  const proc = { pid: 42, postMessage: () => {}, kill: () => events.push("kill") };
  assert.equal(await stopUtilityServerProcess(proc, new Promise(() => {}), { platform: "linux", timeoutMs: 1, killWaitMs: 1 }), false);
  assert.deepEqual(events, ["kill"]);
});
