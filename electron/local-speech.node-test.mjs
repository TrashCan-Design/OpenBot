import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { installLocalSpeech } from "./local-speech.mjs";

const resourcesPath = "/test/OpenBot Pilot/resources";

function fixture() {
  const messages = [], children = [];
  let run;
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: (_, line) => messages.push(line) });
  const close = installLocalSpeech({
    resourcesPath, ipcMain: { handle: (_, handler) => { run = handler; } },
    localOrHome: (_, handler) => handler,
    launch: (path, args, options) => {
      const child = Object.assign(new EventEmitter(), { path, args, options, stdin: new PassThrough(), stdout: new PassThrough(),
        kill: () => { child.killed = true; } });
      children.push(child);
      return child;
    },
  });
  return { send: (mode, id, text, owner = sender) => run({ sender: owner }, { mode, id, text }), sender, children, messages, close };
}

test("only the owning window and matching capture can stop the mic", async () => {
  const f = fixture(), id = randomUUID();
  const listening = f.send("listen", id);
  const child = f.children[0];
  assert.equal(f.send("cancel", randomUUID()), false);
  assert.equal(f.send("cancel", id, "", { isDestroyed: () => false }), false);
  child.stdout.write('{"text":"hello"}\n');
  assert.deepEqual(f.messages, [{ id, text: "hello" }]);
  f.sender.emit("destroyed");
  assert.equal(await listening, false);
  assert.equal(child.killed, true);
  child.stdout.write('{"text":"late"}\n');
  assert.equal(f.messages.length, 1);
});

test("forwards finite microphone levels only to the active listener", async () => {
  const f = fixture(), id = randomUUID();
  const listening = f.send("listen", id);
  const child = f.children[0];
  child.stdout.write('{"level":0.65}\n{"level":0}\n{"level":"invalid"}\n');
  assert.deepEqual(f.messages, [{ id, level: 0.65 }, { id, level: 0 }]);
  f.close();
  assert.equal(await listening, false);
  child.stdout.write('{"level":0.7}\n');
  assert.equal(f.messages.length, 2);
});

test("replaces capture, bounds text and passes no speech on the command line", async () => {
  const f = fixture(), id = randomUUID();
  assert.equal(f.send("read", id, "x".repeat(1201)), false);
  assert.equal(f.send("unknown", id), false);
  const first = f.send("listen", id);
  const next = f.send("read", randomUUID(), "private reply");
  assert.equal(await first, false);
  assert.ok(!f.children[1].args.join(" ").includes("private reply"));
  f.children[0].emit("close", 0);
  f.children[1].emit("close", 0);
  assert.equal(await next, true);
  assert.equal(f.sender.listenerCount("destroyed"), 0);
});

test("dictation and playback use the isolated runtime in the application resources", async () => {
  const f = fixture();
  const folder = join(resourcesPath, "local-voice");
  for (const mode of ["listen", "read"]) {
    const result = f.send(mode, randomUUID(), "private text");
    const child = f.children.at(-1);
    assert.equal(child.path, join(folder, "python.exe"));
    assert.deepEqual(child.args, ["-I", "-B", "-u", join(folder, "worker.py")]);
    assert.equal(child.options.cwd, folder);
    assert.equal(child.options.windowsHide, true);
    child.emit("close", 0);
    assert.equal(await result, true);
  }
});

test("a missing runtime fails without fallback and releases the microphone owner", async () => {
  const f = fixture();
  const result = f.send("listen", randomUUID());
  f.children[0].emit("error", Object.assign(new Error("Missing interpreter"), { code: "ENOENT" }));
  assert.equal(await result, false);
  assert.equal(f.children.length, 1);
  assert.equal(f.sender.listenerCount("destroyed"), 0);
  const retry = f.send("listen", randomUUID());
  f.children[1].emit("close", 0);
  assert.equal(await retry, true);
});
