import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { replaceWholeFile, replaceWindowsFile } from "./shared-atomic-replace.mjs";

function fixture(code, output = "replaced") {
  const calls = [];
  const start = (command, args, options) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => child.emit("close", null);
    let input = "";
    child.stdin = new Writable({
      write(chunk, encoding, next) { input += chunk; next(); },
      final(next) {
        calls.push({ command, args, options, input });
        queueMicrotask(() => {
          child.stdout.emit("data", Buffer.from(output));
          child.emit("close", code);
        });
        next();
      },
    });
    return child;
  };
  return { start, calls };
}

test("Windows replacement invokes a fixed ACL-preserving API with exact paths and expected hash", async () => {
  const { start, calls } = fixture(0);
  const target = "C:\\Shared Folder ü\\report.txt", staged = "C:\\Shared Folder ü\\.openbot-temp.tmp";
  const backup = "C:\\Shared Folder ü\\.openbot-temp.tmp.bak";
  const expected = "a".repeat(64);
  const replacement = "b".repeat(64);
  await replaceWindowsFile(target, staged, backup, expected, replacement, new AbortController().signal, start);
  assert.equal(calls.length, 1);
  assert.match(calls[0].command, /\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
  assert.deepEqual(calls[0].args.slice(0, -1), ["-NoLogo", "-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand"]);
  assert.deepEqual(calls[0].options.stdio, ["pipe", "pipe", "ignore"]);
  assert.deepEqual(JSON.parse(calls[0].input), { target, staged, backup, expected, replacement });
  const script = Buffer.from(calls[0].args.at(-1), "base64").toString("utf16le");
  assert.match(script, /OpenStandardInput\(\), \[Text.Encoding\]::UTF8/);
  assert.match(script, /EntryPoint="ReplaceFileW"/);
  assert.match(script, /\$request\.expected/);
  assert.match(script, /\$request\.replacement/);
  assert.match(script, /\$request\.staged, \$request\.backup, 0,/);
  assert.match(script, /\[IO\.File\]::Move\(\$request\.backup, \$request\.target\)/);
  assert.doesNotMatch(script, /IGNORE_ACL_ERRORS/);
});

test("Windows PowerShell replaces a Unicode path and preserves the original as a backup", { skip: process.platform !== "win32" }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "omb-replace-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const target = path.join(directory, "résumé 文.txt");
  const staged = path.join(directory, "new.tmp");
  const backup = path.join(directory, "original.bak");
  await fs.writeFile(target, "before");
  await fs.writeFile(staged, "after");
  await replaceWindowsFile(target, staged, backup, createHash("sha256").update("before").digest("hex"),
    createHash("sha256").update("after").digest("hex"), new AbortController().signal);
  assert.equal(await fs.readFile(target, "utf8"), "after");
  assert.equal(await fs.readFile(backup, "utf8"), "before");
});

test("Windows replacement requires both a clean exit and an exact acknowledgment", async () => {
  for (const [code, output] of [[0, ""], [0, "replaced twice"], [42, "replaced"], [null, "replaced"]]) {
    const { start } = fixture(code, output);
    await assert.rejects(replaceWindowsFile("original", "staged", "backup", "a".repeat(64), "b".repeat(64),
      new AbortController().signal, start), /outcome is uncertain/);
  }
});

test("Windows replacement rejects a failed expected-hash check", async () => {
  const { start } = fixture(41);
  await assert.rejects(replaceWindowsFile("C:\\file.txt", "C:\\staged.tmp", "C:\\staged.tmp.bak", "a".repeat(64), "b".repeat(64),
    new AbortController().signal, start), /file changed before Windows replacement/);
});

test("an interrupted Windows replacement cleans its staged file while leaving the original", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "omb-replace-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const target = path.join(directory, "note.txt");
  await fs.writeFile(target, "before");
  const original = await fs.stat(target, { bigint: true });
  await assert.rejects(replaceWholeFile({ target, data: Buffer.from("after"), original,
    expected: createHash("sha256").update("before").digest("hex"), signal: new AbortController().signal,
    verify: async () => {}, releaseOriginal: async () => {}, platform: "win32",
    windowsReplace: async () => { throw new Error("transport interrupted"); },
  }), /outcome is uncertain/);
  assert.equal(await fs.readFile(target, "utf8"), "before");
  assert.deepEqual(await fs.readdir(directory), ["note.txt"]);
});

test("a verified Windows replacement removes its recovery backup", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "omb-replace-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const target = path.join(directory, "note.txt");
  await fs.writeFile(target, "before");
  const original = await fs.stat(target, { bigint: true });
  const result = await replaceWholeFile({ target, data: Buffer.from("after"), original,
    expected: createHash("sha256").update("before").digest("hex"), signal: new AbortController().signal,
    verify: async () => {}, releaseOriginal: async () => {}, platform: "win32",
    windowsReplace: async (target, staged, backup) => {
      await fs.rename(target, backup);
      await fs.rename(staged, target);
    },
  });
  assert.equal(await fs.readFile(target, "utf8"), "after");
  assert.equal(result.bytes, 5);
  assert.deepEqual(await fs.readdir(directory), ["note.txt"]);
});

test("a Windows replacement retains a concurrent edit in its backup for review", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "omb-replace-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const target = path.join(directory, "note.txt");
  await fs.writeFile(target, "before");
  const original = await fs.stat(target, { bigint: true });
  await assert.rejects(replaceWholeFile({ target, data: Buffer.from("after"), original,
    expected: createHash("sha256").update("before").digest("hex"), signal: new AbortController().signal,
    verify: async () => {}, releaseOriginal: async () => {}, platform: "win32",
    windowsReplace: async (target, staged, backup) => {
      await fs.writeFile(target, "concurrent edit");
      await fs.rename(target, backup);
      await fs.rename(staged, target);
    },
  }), /inspect the recovery backup/);
  assert.equal(await fs.readFile(target, "utf8"), "after");
  const backup = (await fs.readdir(directory)).find(name => name.endsWith(".bak"));
  assert.ok(backup);
  assert.equal(await fs.readFile(path.join(directory, backup), "utf8"), "concurrent edit");
});

test("an unverified Windows result keeps the displaced original for recovery", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "omb-replace-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const target = path.join(directory, "note.txt");
  await fs.writeFile(target, "before");
  const original = await fs.stat(target, { bigint: true });
  await assert.rejects(replaceWholeFile({ target, data: Buffer.from("after"), original,
    expected: createHash("sha256").update("before").digest("hex"), signal: new AbortController().signal,
    verify: async () => {}, releaseOriginal: async () => {}, platform: "win32",
    windowsReplace: async (target, staged, backup) => {
      await fs.rename(target, backup);
      await fs.rename(staged, target);
      await fs.writeFile(target, "another change");
    },
  }), /outcome needs review/);
  assert.equal(await fs.readFile(target, "utf8"), "another change");
  const backup = (await fs.readdir(directory)).find(name => name.endsWith(".bak"));
  assert.ok(backup);
  assert.equal(await fs.readFile(path.join(directory, backup), "utf8"), "before");
});

test("the staged helper refuses POSIX files whose ACLs and xattrs it cannot preserve", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "omb-replace-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const target = path.join(directory, "note.txt");
  await fs.writeFile(target, "before");
  const original = await fs.stat(target, { bigint: true });
  await assert.rejects(replaceWholeFile({ target, data: Buffer.from("after"), original,
    expected: createHash("sha256").update("before").digest("hex"), signal: new AbortController().signal,
    verify: async () => {}, releaseOriginal: async () => {}, platform: "linux",
  }), /only on Windows/);
  assert.equal(await fs.readFile(target, "utf8"), "before");
  assert.deepEqual(await fs.readdir(directory), ["note.txt"]);
});
