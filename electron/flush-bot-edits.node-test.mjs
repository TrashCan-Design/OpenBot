import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { flushBotEdits } from "./flush-bot-edits.mjs";

test("desktop quit waits for the renderer's ordered bot saves", async () => {
  const window = new EventTarget();
  const save = Promise.withResolvers();
  window.addEventListener("openbot:flush-bot-edits", event => event.detail.push(save.promise));
  const win = { isDestroyed: () => false, webContents: { executeJavaScript: source => runInNewContext(source, { window, CustomEvent }) } };
  let done = false;
  const flushing = flushBotEdits(win).then(result => { done = true; return result; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, false);
  save.resolve();
  assert.equal(await flushing, true);
});

test("a hung or destroyed renderer cannot deadlock quit", async () => {
  const win = { isDestroyed: () => false, webContents: { executeJavaScript: () => new Promise(() => {}) } };
  assert.equal(await flushBotEdits(win, 5), false);
  assert.equal(await flushBotEdits({ isDestroyed: () => true }), true);
});
