import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

type Key = { kind: "plan"; id: string } | { kind: "notes"; id: string; person: string };
type Document = { text: string; revision: string | null };

export function createConversationDocuments(database: () => DatabaseSync) {
  const present = () => database().prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'conversation_documents'").get();
  const identity = (key: Key) => [key.kind, key.id, key.kind === "notes" ? key.person : ""];
  return {
    read(key: Key): Document {
      const row = present() && database().prepare(
        "SELECT text, revision FROM conversation_documents WHERE kind = ? AND target = ? AND person = ?",
      ).get(...identity(key));
      return row ? { text: String(row.text), revision: String(row.revision) } : { text: "", revision: null };
    },
    save(key: Key, draft: Document, initialPlanRevision?: string): Document | null {
      const db = database();
      // Private notes and room plans never enter transcript, memory or full-text indexes.
      db.exec(`CREATE TABLE IF NOT EXISTS conversation_documents (
        kind TEXT NOT NULL, target TEXT NOT NULL, person TEXT NOT NULL, revision TEXT NOT NULL, text TEXT NOT NULL,
        PRIMARY KEY (kind, target, person)
      )`);
      const revision = key.kind === "plan" && draft.revision === null && initialPlanRevision ? initialPlanRevision : randomUUID();
      const result = draft.revision === null
        ? db.prepare("INSERT INTO conversation_documents VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING")
          .run(...identity(key), revision, draft.text)
        : db.prepare("UPDATE conversation_documents SET revision = ?, text = ? WHERE kind = ? AND target = ? AND person = ? AND revision = ?")
          .run(revision, draft.text, ...identity(key), draft.revision);
      return result.changes === 1 ? { text: draft.text, revision } : null;
    },
    desktopNoteIndex() {
      if (!present()) return [];
      return database().prepare(`SELECT target, revision FROM conversation_documents
        WHERE kind='notes' AND person='desktop-owner' AND text<>'' ORDER BY target`).all()
        .map(row => ({ thread: String(row.target), revision: String(row.revision) }));
    },
    deleteNotes(threadIds: readonly string[]) {
      if (!present()) return;
      const remove = database().prepare("DELETE FROM conversation_documents WHERE kind = 'notes' AND target = ?");
      for (const id of threadIds) remove.run(id);
    },
    deletePlan(groupId: string) {
      if (present()) database().prepare("DELETE FROM conversation_documents WHERE kind = 'plan' AND target = ?").run(groupId);
    },
  };
}
