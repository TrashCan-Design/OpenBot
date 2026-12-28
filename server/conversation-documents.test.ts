import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { closeMessageDb, conversationDocuments as docs, deleteThreads, readThreadTail, recallMemory, recallMessages, searchMessages } from "./message-db.ts";

it("keeps notes outside memory and transcript search, scoped to the same person and thread across restarts", () => {
  const key = { kind: "notes" as const, id: randomUUID(), person: "person1" };
  const draft = { text: "quartzsecret 日\r\nkeep", revision: null };
  const result = docs.save(key, draft);
  expect(result?.text).toBe(draft.text);
  closeMessageDb();
  expect(docs.read(key)).toEqual(result);
  expect(docs.read({ ...key, person: "person2" }).text).toBe("");
  expect(docs.read({ ...key, id: "other" }).text).toBe("");
  expect(searchMessages("quartzsecret")).toEqual([]);
  expect(recallMessages("quartzsecret", [key.id])).toEqual([]);
  expect(recallMemory("quartzsecret", key.person)).toEqual([]);
  expect(JSON.stringify(readThreadTail(key.id, "", 20))).not.toContain("quartzsecret");
  expect(() => deleteThreads([key.id], () => { throw new Error("registry"); })).toThrow("registry");
  expect(docs.read(key)).toEqual(result);
  deleteThreads([key.id]);
  expect(docs.read(key)).toEqual({ text: "", revision: null });
  expect(docs.save(key, result!)).toBeNull();
});

it("stores a single plan for the room and refuses concurrent creation and obsolete approvals", () => {
  const key = { kind: "plan" as const, id: randomUUID() };
  const draft = { revision: null, text: "first" };
  const first = docs.save(key, draft)!;
  expect(docs.save(key, draft)).toBeNull();
  const newer = docs.save(key, { ...first, text: "approved edit" });
  expect(docs.save(key, { ...first, text: "old window" })).toBeNull();
  deleteThreads([key.id]);
  expect(docs.read(key)).toEqual(newer);
  docs.deletePlan(key.id);
  expect(docs.read(key).text).toBe("");
});
