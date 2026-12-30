import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

type Target = { computerId: string; folderId: string; path: string };

export class SharedFileTargetHeld extends Error {}

type HoldScope = "folder" | "computer";

export type FileReceiptTable = "agy_file_effects" | "owner_shared_text_edits";

export function prepareFileReceipts(db: DatabaseSync, table: FileReceiptTable) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  for (const definition of ["reported INTEGER NOT NULL DEFAULT 0", "desktop_key TEXT", "reviewed_at INTEGER", "reviewed_sha TEXT"]) {
    if (!columns.some(column => column.name === definition.split(" ")[0])) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
    }
  }
}

export function fileReceiptReviewed(row: Record<string, unknown>): boolean {
  return typeof row.reviewed_at === "number" && Number.isSafeInteger(row.reviewed_at) && row.reviewed_at > 0 &&
    typeof row.reviewed_sha === "string" && /^[a-f0-9]{64}$/.test(row.reviewed_sha);
}

function targetHeld(db: DatabaseSync, target: Target, scope: HoldScope): boolean {
  for (const table of ["agy_file_effects", "owner_shared_text_edits"] as const) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) continue;
    for (const row of db.prepare(`SELECT * FROM ${table} WHERE status='uncertain'`).iterate()) {
      if (fileReceiptReviewed(row)) continue;
      const held: unknown = JSON.parse(String(row.target));
      if (!held || typeof held !== "object" || Array.isArray(held)) throw new SharedFileTargetHeld("Shared file action needs review");
      const value = held as Record<string, unknown>;
      if (!value.computerId || !value.folderId || typeof value.path !== "string") throw new SharedFileTargetHeld("Invalid shared file receipt");
      if (value.computerId === target.computerId && (scope === "computer" || value.folderId === target.folderId)) {
        return true;
      }
    }
  }
  return false;
}

function savedHold(dataDir: string, target: Target, scope: HoldScope): boolean {
  const db = new DatabaseSync(join(dataDir, "runtime.db"));
  try { db.exec("PRAGMA busy_timeout=5000"); return targetHeld(db, target, scope); }
  finally { db.close(); }
}

export const sharedFileFolderHeld = (dataDir: string, target: Target): boolean => savedHold(dataDir, target, "folder");
export const sharedFileComputerHeld = (dataDir: string, computerId: string): boolean =>
  savedHold(dataDir, { computerId, folderId: "", path: "" }, "computer");

export function claimSharedFileTarget<T>(db: DatabaseSync, target: Target, insert: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    if (targetHeld(db, target, "folder")) throw new SharedFileTargetHeld("Shared file action needs review");
    const result = insert();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
