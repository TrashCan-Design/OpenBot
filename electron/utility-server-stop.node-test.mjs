import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { stopUtilityServerChild } from "./utility-server-stop.mjs";

function fixture() {
  let resolveExit;
  const exited = new Promise((resolve) => { resolveExit = resolve; });
  const proc = { pid: 12345, kill: () => { resolveExit(); } };
  return { proc, exited };
}

test("Windows tree cleanup leaves the event loop free and waits for the exact child exit", async () => {
  const f = fixture();
  const calls = [];
  let ticks = 0;
  const pulse = setInterval(() => ticks++, 10);
  try {
    const result = await stopUtilityServerChild(f.proc, f.exited, {
      platform: "win32", systemRoot: "C:\\Windows", timeoutMs: 2_000,
      run(command, args, options, callback) {
        calls.push({ command, args, options });
        return execFile(process.execPath, ["-e", "setTimeout(() => {}, 120)"], options, callback);
      },
    });
    assert.equal(result, true);
    assert.ok(ticks > 2);
    assert.equal(calls[0].command, "C:\\Windows\\System32\\taskkill.exe");
    assert.deepEqual(calls[0].args, ["/PID", "12345", "/T", "/F"]);
    assert.equal(calls[0].options.windowsHide, true);
    assert.ok(calls[0].options.timeout <= 2_000);
  } finally { clearInterval(pulse); }
});

test("a failed absolute taskkill falls back before waiting for the server exit", async () => {
  const f = fixture();
  const calls = [];
  assert.equal(await stopUtilityServerChild(f.proc, f.exited, {
    platform: "win32", timeoutMs: 1_000,
    run(command, _args, _options, callback) {
      calls.push(command);
      queueMicrotask(() => callback(calls.length === 1 ? new Error("missing executable") : null));
    },
  }), true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1], "taskkill");
});

test("failed tree commands still kill the owned utility process", async () => {
  const f = fixture();
  assert.equal(await stopUtilityServerChild(f.proc, f.exited, {
    platform: "win32", timeoutMs: 1_000,
    run(_command, _args, _options, callback) { queueMicrotask(() => callback(new Error("denied"))); },
  }), true);
});

test("a wedged tree command is aborted within the stop deadline and reports an unconfirmed exit", async () => {
  let signal;
  let killed = 0;
  const started = Date.now();
  const pulse = setInterval(() => {}, 10);
  try {
    assert.equal(await stopUtilityServerChild({ pid: 12345, kill: () => killed++ }, new Promise(() => {}), {
      platform: "win32", timeoutMs: 50,
      run(_command, _args, options, callback) {
        signal = options.signal;
        signal.addEventListener("abort", () => callback(new Error("aborted")), { once: true });
      },
    }), false);
    assert.equal(signal.aborted, true);
    assert.ok(killed >= 1);
    assert.ok(Date.now() - started < 500);
  } finally { clearInterval(pulse); }
});

test("POSIX keeps the owned-process stop and absent exit tracking refuses a replacement", async () => {
  const f = fixture();
  const run = () => { throw new Error("unexpected subprocess"); };
  assert.equal(await stopUtilityServerChild(f.proc, f.exited, { platform: "linux", timeoutMs: 1_000, run }), true);
  assert.equal(await stopUtilityServerChild(f.proc, undefined, { timeoutMs: 1_000, run }), false);
  assert.equal(await stopUtilityServerChild(null, undefined, { timeoutMs: 1_000, run }), true);
});

test("successful tree cleanup still requires the tracked utility process to exit before the deadline", async () => {
  let killed = 0;
  const pulse = setInterval(() => {}, 10);
  try {
    assert.equal(await stopUtilityServerChild({ pid: 12345, kill: () => killed++ }, new Promise(() => {}), {
      platform: "win32", timeoutMs: 50,
      run(_command, _args, _options, callback) { queueMicrotask(() => callback(null)); },
    }), false);
    assert.ok(killed >= 1);
  } finally { clearInterval(pulse); }
});
