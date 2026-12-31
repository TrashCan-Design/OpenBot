import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { validSharedOperation } from "./computer-sharing.mjs";
import { executeSharedOperation } from "./shared-computer-access.mjs";
import { describeSharedOperation } from "./lending-activity.mjs";

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "ob-text-")));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const folder = { id: randomUUID(), name: "Notes", path: path.join(root, "notes"), write: false, fileText: true };
  await fs.mkdir(folder.path);
  const grant = { id: randomUUID(), enabled: true, folders: [folder], protectedPaths: [path.join(folder.path, "private")] };
  const file = name => path.join(folder.path, name);
  const controller = new AbortController();
  const run = async input => {
    const op = { folder_id: folder.id, computer_id: grant.id, ...input };
    const result = await executeSharedOperation(grant, op, controller.signal);
    return JSON.parse(result.content[0].text);
  };
  return { file, folder, grant, run, controller };
}

test("read-only literal search returns visible paths relative to the selected folder and never logs the needle", async t => {
  const { folder, file, run, grant } = await fixture(t);
  for (const dir of [".hidden", "private", "nested", "node_modules"]) {
    await fs.mkdir(file(dir));
    await fs.writeFile(file(dir + "/test.md"), "\uFEFFone\r\nPrice .* 🌱\r\n");
  }
  await fs.writeFile(file(".env"), ".*");
  await fs.writeFile(file("binary"), ".*\0header");
  await fs.writeFile(file("large.txt"), ".*" + "a".repeat(2 * 1024 * 1024));
  await fs.writeFile(file("other.md"), "no match");
  const input = { action: "search_text", pattern: ".*" };
  const result = await run(input);
  assert.deepEqual(result.matches, [{ path: "nested/test.md", line: 2, excerpt: "Price .* 🌱" }]);
  assert.equal(result.truncated, false);
  assert.equal(describeSharedOperation(grant, { ...input, folder_id: folder.id }), "Notes");
  assert.deepEqual((await run({ ...input, path: "nested/test.md" })).matches, result.matches);
  await assert.rejects(run({ ...input, path: "private" }), /protected|credentials/);
  await assert.rejects(run({ ...input, folder_id: randomUUID() }), /not been shared/);
  await assert.rejects(run({ ...input, path: ".env" }), /Invalid|relative/);
  folder.home = true;
  await assert.rejects(run(input), /support|project/);
});

test("legacy, invalid, mixed and cancelled requests fail closed", async t => {
  const { folder, file, run, grant, controller } = await fixture(t);
  await fs.writeFile(file("note.txt"), "private");
  const valid = { action: "read_file", computer_id: grant.id, folder_id: folder.id, path: "note.txt", start_line: 1 };
  for (const invalid of [
    { ...valid, path: "C:/a" }, { ...valid, path: "../a" }, { ...valid, path: "\\notes" }, { ...valid, path: "AUX.txt" },
    { ...valid, path: ".git/config" }, { ...valid, start_line: -1 }, { ...valid, end_line: 1.5 },
    { ...valid, encoding: "base64" }, { ...valid, action: "write_file" }, { ...valid, content: "x" },
  ]) {
    assert.equal(validSharedOperation(invalid, grant.id), false);
    await assert.rejects(run(invalid));
  }
  assert.equal(validSharedOperation(valid, grant.id), true);
  folder.fileText = undefined;
  await assert.rejects(run(valid), /support|project/);
  assert.equal((await run({ action: "read_file", path: "note.txt" })).content, "private");
  folder.fileText = true;
  controller.abort();
  await assert.rejects(run({ action: "search_text", pattern: "private" }), { name: "AbortError" });
});

test("decomposed listings use NFC only when both spellings identify the same file", async t => {
  const { file, folder, run } = await fixture(t);
  const listed = "Cafe\u0301.txt";
  const canonical = listed.normalize("NFC");
  await fs.writeFile(file(canonical), "latte\n");
  await fs.writeFile(file("../different"), "other");
  const [entry] = await fs.readdir(folder.path, { withFileTypes: true });
  entry.name = listed;
  t.mock.method(fs, "readdir", async () => [entry]);
  t.mock.method(fs, "opendir", async () => [entry]);
  const lstat = fs.lstat;
  let actual = file(canonical);
  t.mock.method(fs, "lstat", (target, options) => lstat(target === file(listed) ? actual : target, options));
  const names = async () => (await run({ action: "list_files" })).entries.map(item => item.name);
  const search = { action: "search_text", pattern: "latte" };
  const read = { action: "read_file", start_line: 1 };
  assert.deepEqual(await names(), [canonical]);
  assert.deepEqual((await run(search)).matches, [{ path: canonical, line: 1, excerpt: "latte" }]);
  assert.equal((await run({ ...read, path: canonical })).content, "latte\n");
  await assert.rejects(run({ ...read, path: listed }), /Invalid/);
  actual = file("../different");
  assert.deepEqual(await names(), [listed]);
  assert.deepEqual((await run(search)).matches, []);
  actual = file(canonical);
  folder.fileText = false;
  assert.deepEqual(await names(), [listed]);
});

test("line reads use the whole-file hash, strip the BOM only for display, and preserve exact newlines during edits", async t => {
  const { folder, file, run } = await fixture(t);
  const text = "\uFEFFprice\r\nfirst\r\nsecond\r\nthird\r\n";
  await fs.writeFile(file("note.txt"), text);
  const read = { action: "read_file", path: "note.txt" };
  const selected = await run({ ...read, start_line: 2, end_line: 3 });
  assert.equal(selected.content, "first\r\nsecond\r\n");
  assert.equal(selected.sha256, (await run(read)).sha256);
  assert.equal((await run({ ...read, end_line: 1 })).content, "price\r\n");
  assert.equal((await run({ ...read, start_line: 10 })).content, "");
  const edit = { action: "edit_file", path: read.path, expected_sha256: selected.sha256, old_text: selected.content, new_text: "one\ntwo\n" };
  await assert.rejects(run(edit), /read-only/);
  folder.write = true;
  await run(edit);
  assert.equal(await fs.readFile(file(read.path), "utf8"), "\uFEFFprice\r\none\r\ntwo\r\nthird\r\n");
  await assert.rejects(run({ ...edit, old_text: "price" }), /changed/);
  await fs.writeFile(file(read.path), "abc\0def");
  await assert.rejects(run({ ...read, start_line: 1 }), /text/);
  await assert.rejects(run({ ...edit, old_text: "abc", expected_sha256: (await run(read)).sha256 }), /text/);
  assert.equal(await fs.readFile(file(read.path), "utf8"), "abc\0def");
});

test("a hash-only line range handles a long first line without returning file content", async t => {
  const { file, run } = await fixture(t);
  const content = "a".repeat(100_000);
  await fs.writeFile(file("long.md"), content);
  const read = { action: "read_file", path: "long.md" };
  await assert.rejects(run({ ...read, start_line: 1, end_line: 1 }), /64 KiB/);
  const hashed = await run({ ...read, start_line: Number.MAX_SAFE_INTEGER, end_line: Number.MAX_SAFE_INTEGER });
  assert.equal(hashed.content, "");
  assert.equal(hashed.sha256, createHash("sha256").update(content).digest("hex"));
});

test("exact edits spanning part of a CRLF preserve both newline boundaries", async t => {
  const { folder, file, run } = await fixture(t);
  folder.write = true;
  const name = "note.txt";
  const before = "\uFEFFa\r\nb\r\n";
  await fs.writeFile(file(name), before);
  const { sha256 } = await run({ action: "read_file", path: name, start_line: 1 });
  const edit = (old_text, new_text) => run({ action: "edit_file", path: name, old_text, new_text, expected_sha256: sha256 });
  for (const [oldText, newText, result] of [
    ["\nb", "\nc", "\uFEFFa\r\nc\r\n"],
    ["\nb", "\r\nc\nd", "\uFEFFa\r\nc\r\nd\r\n"],
    ["\nb\r", "\nc\r", "\uFEFFa\r\nc\r\n"],
  ]) {
    await edit(oldText, newText);
    assert.equal(await fs.readFile(file(name), "utf8"), result);
    await fs.writeFile(file(name), before);
  }
  await assert.rejects(edit("\nb", "c"), /line ending/);
  await assert.rejects(edit("b\r", "c"), /line ending/);
  assert.equal(await fs.readFile(file(name), "utf8"), before);
});

test("bounded search clips only the excerpt and reports additional matching lines", async t => {
  const { file, run } = await fixture(t);
  await fs.writeFile(file("long.txt"), "🌱".repeat(5500) + "needle\nneedle\n");
  const result = await run({ action: "search_text", pattern: "needle", max_matches: 1 });
  assert.equal(result.truncated, true);
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].line, 1);
  assert.ok(result.matches[0].excerpt.length <= 220 && result.matches[0].excerpt.isWellFormed());
  assert.ok(result.matches[0].excerpt.includes("needle"));
  await fs.writeFile(file("many.txt"), "item\n".repeat(500));
  const range = await run({ action: "read_file", path: "many.txt", start_line: 1, end_line: 500 });
  assert.equal(range.truncated, true);
  assert.equal(range.end_line, 200);
  assert.equal(range.content, "item\n".repeat(200));
});

test("search skips links, cannot leave the selected folder and refuses an identity swap during read", { skip: process.platform === "win32" }, async t => {
  const { file, run } = await fixture(t);
  await fs.writeFile(file("../secret"), "secret");
  await fs.link(file("../secret"), file("multiply-linked"));
  await fs.symlink(file("../secret"), file("escape"));
  await fs.symlink(file(".."), file("elsewhere"), "dir");
  const search = { action: "search_text", pattern: "secret" };
  assert.deepEqual((await run(search)).matches, []);
  await assert.rejects(run({ ...search, path: "elsewhere" }));
  await fs.writeFile(file("target"), "secret");
  const original = fs.open;
  t.mock.method(fs, "open", async (target, ...args) => {
    const handle = await original(target, ...args);
    if (target === file("target")) {
      await fs.rename(file("target"), file("moved"));
      await fs.symlink(file("../secret"), file("target"));
    }
    return handle;
  });
  await assert.rejects(run({ action: "read_file", path: "target", start_line: 1 }), /link|changed/);
});
