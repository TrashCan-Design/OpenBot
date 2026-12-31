import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { commandReceipt, runCommand } from "./commands.ts";
import { DATA_DIR } from "./config.ts";
import * as mdb from "./message-db.ts";
import { Store } from "./store.ts";

const selection = () => ({ instanceId: "fake", model: "fake" });
const reopen = () => { mdb.closeMessageDb(); return new Store(selection); };
const connection = () => new DatabaseSync(join(DATA_DIR, "messages.db"));

beforeEach(() => {
  mdb.closeMessageDb();
  rmSync(DATA_DIR, { recursive: true, force: true });
  mkdirSync(DATA_DIR, { recursive: true });
});
afterEach(() => mdb.closeMessageDb());

it.each(["bot", "group"])("keeps every thread, note and owner on failed %s deletion, then retries cleanly", kind => {
  const store = new Store(selection);
  const bot = store.createBot();
  const owner = kind === "bot" ? bot : store.createGroup("Room", [bot.id]);
  const first = owner.threadId;
  const second = (kind === "bot" ? store.createTask(owner.id) : store.createGroupTask(owner.id))!.threadId;
  const note = { kind: "notes" as const, id: first, person: "me" };
  const plan = { kind: "plan" as const, id: owner.id };
  mdb.conversationDocuments.save(note, { text: "private", revision: null });
  if (kind === "group") mdb.conversationDocuments.save(plan, { text: "plan", revision: null });
  store.appendMessage(first, { role: "user", kind: "text", text: "blocked" });
  store.appendMessage(second, { role: "user", kind: "text", text: "newest" });
  const changes = vi.fn();
  store.onChange(changes);
  const db = connection();
  const remove = (current: Store) => kind === "bot" ? current.deleteBot(owner.id) : current.deleteGroup(owner.id);
  try {
    db.exec("CREATE TRIGGER reject_delete BEFORE DELETE ON messages WHEN OLD.text = 'blocked' BEGIN SELECT RAISE(ABORT, 'delete refused'); END");
    expect(() => remove(store)).toThrow("delete refused");
    expect(changes).not.toHaveBeenCalled();
    expect(store.messagesFor(second).at(-1)?.text).toBe("newest");
    db.exec("DROP TRIGGER reject_delete");
  } finally { db.close(); }
  const restarted = reopen();
  expect(restarted.messagesFor(first).at(-1)?.text).toBe("blocked");
  expect(restarted.messagesFor(second).at(-1)?.text).toBe("newest");
  expect(mdb.conversationDocuments.read(note).text).toBe("private");
  if (kind === "group") expect(mdb.conversationDocuments.read(plan).text).toBe("plan");
  expect(remove(restarted)).toBe(true);
  const final = reopen();
  expect(final.messagesFor(first)).toEqual([]);
  expect(final.messagesFor(second)).toEqual([]);
  expect(mdb.conversationDocuments.read(note).revision).toBeNull();
  expect(mdb.conversationDocuments.read(plan).revision).toBeNull();
});

it.each([true, false])("resolves an interrupted deletion from the saved registry, owner present %s", present => {
  const store = new Store(selection);
  const bot = store.createBot();
  const owner = { kind: "bot", id: bot.id, threads: [bot.threadId] };
  const db = connection();
  try {
    db.prepare("INSERT INTO command_receipts VALUES (?, ?, ?, ?)").run("conversation.delete.pending", "bot:" + bot.id, 100, JSON.stringify(owner));
  } finally { db.close(); }
  if (!present) writeFileSync(join(DATA_DIR, "bots.json"), "[]");
  const restarted = reopen();
  expect(restarted.messagesFor(bot.threadId).length > 0).toBe(present);
  expect(mdb.readCommandReceipt("conversation.delete.pending", "bot:" + bot.id)).toBeNull();
});

it("clears thread receipt content while preserving duplicate suppression and other results", () => {
  const store = new Store(selection);
  const bot = store.createBot();
  const commands = ["digest.append", "digest.files", "hook.ingest"].map(kind => ({ kind, key: bot.threadId + ":turn:tool" }));
  const other = { kind: "digest.append", key: bot.threadId + "-other:turn" };
  const unrelated = { kind: "launch.acquire", key: bot.threadId + ":turn" };
  for (const command of [...commands, other, unrelated]) runCommand(command, () => ({ text: "summary" }));
  store.deleteBot(bot.id);
  reopen();
  for (const command of commands) {
    expect(commandReceipt(command.kind, command.key)?.result).toBeNull();
    const repeat = vi.fn(() => "unexpected");
    expect(runCommand(command, repeat)).toBeNull();
    expect(repeat).not.toHaveBeenCalled();
  }
  for (const command of [other, unrelated]) expect(commandReceipt(command.kind, command.key)?.result).toEqual({ text: "summary" });
});

it.each(["insert", "relink", "prune"])("rolls back a late frame on failed %s without announcing it", failure => {
  const store = new Store(selection);
  const { threadId } = store.createBot();
  for (let i = 0; i < 4; i++) store.appendMessage(threadId, { role: "bot", kind: "screen", png: "frame" + i });
  const anchor = store.appendMessage(threadId, { role: "user", kind: "text", text: "request" });
  store.appendMessage(threadId, { role: "bot", kind: "text", text: "answer" });
  const original = structuredClone(store.messagesFor(threadId));
  const changes = vi.fn();
  store.onChange(changes);
  const db = connection();
  const condition = failure === "insert" ? "INSERT ON messages" :
    failure === "relink" ? "UPDATE ON messages WHEN OLD.text = 'answer'" : "UPDATE ON messages WHEN OLD.kind = 'screen'";
  try {
    db.exec(`CREATE TRIGGER fail_frame BEFORE ${condition} BEGIN SELECT RAISE(ABORT, 'blocked'); END`);
    expect(() => store.insertMessageAfter(threadId, anchor.id, { role: "bot", kind: "screen", png: "late" })).toThrow("blocked");
    expect(changes).not.toHaveBeenCalled();
    expect(store.messagesFor(threadId)).toEqual(original);
    expect(mdb.readThread(threadId, "").messages).toEqual(original);
    db.exec("DROP TRIGGER fail_frame");
  } finally { db.close(); }
  const frame = store.insertMessageAfter(threadId, anchor.id, { role: "bot", kind: "screen", png: "late" });
  const restarted = reopen();
  expect(restarted.activePath(threadId).at(-2)?.id).toBe(frame.id);
  expect(restarted.messagesFor(threadId).filter(m => m.png)).toHaveLength(4);
});

it("restores the bot registry if SQLite rejects the final commit", () => {
  const store = new Store(selection);
  const bot = store.createBot();
  const db = connection();
  try {
    db.exec(`CREATE TABLE parent (id INTEGER PRIMARY KEY);
      CREATE TABLE dependent (parent INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TRIGGER reject_commit AFTER DELETE ON messages BEGIN INSERT INTO dependent VALUES (1); END;`);
    expect(() => store.deleteBot(bot.id)).toThrow(/foreign key/i);
    expect(store.bot(bot.id)).toBe(bot);
    expect(db.prepare("SELECT count(*) AS n FROM dependent").get()?.n).toBe(0);
    db.exec("DROP TRIGGER reject_commit");
  } finally { db.close(); }
  const restarted = reopen();
  expect(restarted.bot(bot.id)?.threadId).toBe(bot.threadId);
  expect(restarted.messagesFor(bot.threadId)).toHaveLength(1);
  expect(restarted.deleteBot(bot.id)).toBe(true);
});
