import type { DatabaseSync } from "node:sqlite";

export function describeMissingFts5(error: unknown): Error | null {
  const message = error instanceof Error ? error.message : String(error);
  if (!/no such module:\s*fts5/i.test(message)) return null;
  return new Error(
    `OpenBot needs SQLite with FTS5, which is built into Node 24 and newer (and into the app). ` +
    `This Node (${process.version}) has none: install Node 24 or newer. (${message})`,
  );
}

function ensureIndex(db: DatabaseSync, table: "messages" | "memory_files", fts: "messages_fts" | "memory_fts"): void {
  const names = [fts, `${fts}_ai`, `${fts}_ad`, `${fts}_au`];
  const objects = db.prepare("SELECT name, sql FROM sqlite_schema WHERE name IN (?, ?, ?, ?)").all(...names);
  const complete = objects.length === names.length;
  const condition = "WHEN old.rowid IS NOT new.rowid OR old.text IS NOT new.text";
  const current = objects.some(row => row.name === `${fts}_au` && String(row.sql).includes(condition));
  if (complete && current) {
    // External-content FTS5 tables read unfiltered rows from the source even if the index is empty.
    const populated = db.prepare(`SELECT 1 FROM ${fts}_docsize LIMIT 1`).get();
    if (populated || !db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get()) return;
  }
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS ${fts} USING fts5(
      text, content='${table}', content_rowid='rowid', tokenize='unicode61'
    );
    CREATE TRIGGER IF NOT EXISTS ${fts}_ai AFTER INSERT ON ${table} BEGIN
      INSERT INTO ${fts}(rowid, text) VALUES (new.rowid, new.text);
    END;
    CREATE TRIGGER IF NOT EXISTS ${fts}_ad AFTER DELETE ON ${table} BEGIN
      INSERT INTO ${fts}(${fts}, rowid, text) VALUES ('delete', old.rowid, old.text);
    END;
    DROP TRIGGER IF EXISTS ${fts}_au;
    CREATE TRIGGER ${fts}_au AFTER UPDATE ON ${table} ${condition} BEGIN
      INSERT INTO ${fts}(${fts}, rowid, text) VALUES ('delete', old.rowid, old.text);
      INSERT INTO ${fts}(rowid, text) VALUES (new.rowid, new.text);
    END;
  `);
  if (complete) {
    try {
      db.exec(`INSERT INTO ${fts}(${fts}, rank) VALUES ('integrity-check', 1)`);
      return;
    } catch (error) {
      // FTS5 reports an external content mismatch as SQLITE_CORRUPT_VTAB.
      if ((error as { errcode?: number }).errcode !== 267) throw error;
    }
  }
  db.exec(`INSERT INTO ${fts}(${fts}) VALUES ('rebuild')`);
}

export function ensureMessageIndexes(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS memory_files (
      bot_id TEXT NOT NULL,
      path TEXT NOT NULL,
      text TEXT NOT NULL,
      mtime_ms INTEGER NOT NULL,
      bytes INTEGER NOT NULL,
      PRIMARY KEY (bot_id, path)
    )`);
    ensureIndex(db, "messages", "messages_fts");
    ensureIndex(db, "memory_files", "memory_fts");
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw describeMissingFts5(error) ?? error;
  }
}
