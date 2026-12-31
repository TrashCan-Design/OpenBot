import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { claimSharedFileTarget, sharedFileComputerHeld, sharedFileFolderHeld, SharedFileTargetHeld } from "./shared-file-effect-claims.ts";

const target = { computerId: "computer", folderId: "folder", path: "notes.md" };
const other = { ...target, path: "other.md" };
const databases: DatabaseSync[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function database() {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec(`CREATE TABLE agy_file_effects (target TEXT NOT NULL, status TEXT NOT NULL);
    CREATE TABLE owner_shared_text_edits (target TEXT NOT NULL, status TEXT NOT NULL)`);
  return db;
}

describe("shared file effect claims", () => {
  it("holds a target across AGY actions and owner edits until confirmation", () => {
    const db = database();
    claimSharedFileTarget(db, target, () => db.prepare("INSERT INTO agy_file_effects VALUES (?, 'uncertain')")
      .run(JSON.stringify(target)));
    expect(() => claimSharedFileTarget(db, target, () => db.prepare("INSERT INTO owner_shared_text_edits VALUES (?, 'uncertain')")
      .run(JSON.stringify(target)))).toThrow(SharedFileTargetHeld);
    expect(() => claimSharedFileTarget(db, { ...target, path: "NOTES.MD" }, () => db.prepare("INSERT INTO owner_shared_text_edits VALUES (?, 'uncertain')")
      .run(JSON.stringify(target)))).toThrow(SharedFileTargetHeld);
    expect(db.prepare("SELECT COUNT(*) AS count FROM owner_shared_text_edits").get()).toEqual({ count: 0 });
    expect(() => claimSharedFileTarget(db, other, () => db.prepare("INSERT INTO owner_shared_text_edits VALUES (?, 'uncertain')")
      .run(JSON.stringify(other)))).toThrow(SharedFileTargetHeld);
    db.exec("UPDATE agy_file_effects SET status='confirmed'");
    claimSharedFileTarget(db, other, () => db.prepare("INSERT INTO owner_shared_text_edits VALUES (?, 'uncertain')")
      .run(JSON.stringify(other)));
    db.exec("UPDATE owner_shared_text_edits SET status='confirmed'");
    expect(() => claimSharedFileTarget(db, target, () => db.prepare("INSERT INTO agy_file_effects VALUES (?, 'uncertain')")
      .run(JSON.stringify(target)))).not.toThrow();
  });

  it("holds an owner edit against later AGY actions and rolls back a failed insert", () => {
    const db = database();
    claimSharedFileTarget(db, target, () => db.prepare("INSERT INTO owner_shared_text_edits VALUES (?, 'uncertain')")
      .run(JSON.stringify(target)));
    expect(() => claimSharedFileTarget(db, target, () => db.prepare("INSERT INTO agy_file_effects VALUES (?, 'uncertain')")
      .run(JSON.stringify(target)))).toThrow(SharedFileTargetHeld);
    expect(() => claimSharedFileTarget(db, { ...other, folderId: "different" }, () => { throw new Error("insert failed"); })).toThrow("insert failed");
    expect(() => claimSharedFileTarget(db, other, () => db.prepare("INSERT INTO agy_file_effects VALUES (?, 'uncertain')")
      .run(JSON.stringify(other)))).toThrow(SharedFileTargetHeld);
  });

  it("checks a persisted hold for bot file tools", () => {
    const directory = mkdtempSync(join(tmpdir(), "shared-file-hold-"));
    directories.push(directory);
    expect(sharedFileFolderHeld(directory, target)).toBe(false);
    const db = new DatabaseSync(join(directory, "runtime.db"));
    databases.push(db);
    db.exec("CREATE TABLE owner_shared_text_edits (target TEXT NOT NULL, status TEXT NOT NULL)");
    db.prepare("INSERT INTO owner_shared_text_edits VALUES (?, 'uncertain')").run(JSON.stringify(target));
    expect(sharedFileFolderHeld(directory, { ...target, path: "NOTES.MD" })).toBe(true);
    expect(sharedFileFolderHeld(directory, { ...target, path: "./NOTES.MD" })).toBe(true);
    expect(sharedFileFolderHeld(directory, { ...target, path: "notes.txt." })).toBe(true);
    expect(sharedFileFolderHeld(directory, other)).toBe(true);
    expect(sharedFileFolderHeld(directory, { ...target, folderId: "different" })).toBe(false);
    expect(sharedFileComputerHeld(directory, target.computerId)).toBe(true);
    expect(sharedFileComputerHeld(directory, "different")).toBe(false);
  });
});
