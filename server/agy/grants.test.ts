import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { saveFile } from "../attachments.ts";
import { routineRunDefinition } from "../routine-run-definition.ts";
import type { Routine, RoutineRun } from "../routines.ts";
import { AgyGrants, delegatedMaterial, reviewRequest } from "./grants.ts";

const routine: Routine = {
  id: "review", name: "Review", prompt: "@AGY Review my draft.", target: "bot", botId: "writer", runOn: "maus",
  enabled: true, schedule: { type: "daily", time: "09:00", weekdays: [1] }, durationMinutes: 30,
  nextRunAt: 10, createdAt: 1, updatedAt: 1,
};
function occurrence(manual = false, from = routine): RoutineRun {
  return {
    id: "one", routineId: from.id, ...routineRunDefinition(from), createdAt: 2, scheduledFor: 10, status: "running",
    manual, triggerSource: manual ? "manual" : "schedule",
  };
}
let db: DatabaseSync;
let grants: AgyGrants;
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  grants = new AgyGrants(db);
});
afterEach(() => db.close());
const live = (id: string) => id === "paired";

it("requires the marked prompt to be reviewed and binds the schedule, bot, uploads, budget and startup permission", () => {
  const run = occurrence();
  grants.recordRoutine(undefined, routine, routine);
  grants.recordRoutine("paired", routine, { enabled: true });
  expect(grants.routineAllowed(routine, run, live)).toBe(false);
  grants.recordRoutine("paired", routine, routine);
  grants = new AgyGrants(db);
  expect(grants.routineAllowed(routine, run, live)).toBe(true);
  expect(grants.routineAllowed(routine, run, () => false)).toBe(false);
  expect(grants.routineAllowed(routine, { ...run, prompt: "@AGY A different job" }, live)).toBe(false);
  expect(grants.routineAllowed(routine, { ...run, triggerSource: "startup" }, live)).toBe(false);
  expect(grants.routineAllowed(routine, { ...run, triggerSource: "webhook" }, live)).toBe(false);
  for (const patch of [
    { botId: "other" }, { timeoutMinutes: 12 }, { runOnStartup: true },
    { attachments: [{ id: "file", name: "f.txt", kind: "file" as const, path: "/tmp/f.txt", size: 1 }] },
    { schedule: { type: "daily" as const, time: "08:45", weekdays: [5] } },
  ]) {
    const changed = { ...routine, ...patch };
    expect(grants.routineAllowed(changed, occurrence(false, changed), live)).toBe(false);
  }
  grants.recordRoutine(undefined, routine, { name: routine.name });
  expect(grants.routineAllowed(routine, run, live)).toBe(false);
});

it("requires separate, live authorization for each manual occurrence and never infers schedule approval from Run now", () => {
  const paused = { ...routine, enabled: false };
  const run = occurrence(true, paused);
  grants.recordRoutine("paired", paused, paused);
  grants.recordManual(undefined, run);
  expect(grants.routineAllowed(paused, run, live)).toBe(false);
  grants.recordManual("second", run);
  expect(grants.routineAllowed(paused, run, live)).toBe(false);
  const both = (id: string) => live(id) || id === "second";
  expect(grants.routineAllowed(paused, run, both)).toBe(true);
  expect(grants.routineAllowed(paused, { ...run, id: "two" }, both)).toBe(false);
  expect(grants.routineAllowed(routine, occurrence(), both)).toBe(false);
  grants.recordRoutine("paired", routine, { enabled: true });
  expect(grants.routineAllowed(routine, occurrence(), both)).toBe(false);
  grants.recordRoutine("paired", routine, routine);
  expect(grants.routineAllowed(routine, occurrence(), both)).toBe(true);
  grants.recordRoutine("paired", paused, { enabled: false });
  expect(grants.routineAllowed(routine, occurrence(), both)).toBe(false);
});

it("binds the direct grant to the reviewed revision, original root and live owner across restarts", () => {
  expect(reviewRequest(undefined, routine.prompt)).toBeUndefined();
  expect(reviewRequest("paired", "Please ask @AGY about it")).toBeUndefined();
  const grant = reviewRequest("paired", routine.prompt)!;
  grants.recordRequest("root", grant.revision, grant.session);
  grants = new AgyGrants(db);
  expect(grants.requestAllowed("root", grant.revision, live)).toBe(true);
  expect(grants.requestAllowed("other", grant.revision, live)).toBe(false);
  expect(grants.requestAllowed("root", grant.revision, () => false)).toBe(false);
  expect(grants.requestAllowed("root", reviewRequest("paired", "@AGY New text")!.revision, live)).toBe(false);
});

it("rejects files replaced between owner review and the bot tool call, even at the same path and size", async () => {
  const upload = await saveFile((async function* () { yield Buffer.from("draft"); })(), "draft.txt", "text/plain");
  const body = '@AGY+files Review.\n\n<attached-file path="' + upload.path + '" name="draft.txt" />';
  const grant = reviewRequest("paired", body);
  expect(grant).toBeDefined();
  const withFile = { ...routine, prompt: "@AGY+files Check my draft.",
    attachments: [{ id: "file", name: "draft.txt", kind: "file" as const, path: upload.path, size: 5 }] };
  grants.recordRoutine("paired", withFile, withFile);
  const run = occurrence(false, withFile);
  expect(grants.routineAllowed(withFile, run, live)).toBe(true);
  writeFileSync(upload.path, "other");
  expect(reviewRequest("paired", body)).not.toEqual(grant);
  expect(grants.routineAllowed(withFile, run, live)).toBe(false);
});

it("grants only the named uploads and binds output names to the reviewed routine", async () => {
  const uploads = await Promise.all(["draft", "private", "notes"].map(async id => {
    const { path, name, bytes } = await saveFile((async function* () { yield Buffer.from(id); })(), id + ".txt", "text/plain");
    return { id, path, name, size: bytes, kind: "file" as const, mime: "text/plain" };
  }));
  const prompt = "@AGY+files(notes.txt,draft.txt)+out(summary.md,counts.json) Review both.";
  const { material, outputs } = delegatedMaterial(prompt, uploads);
  expect(material.text).toBe("Review both.");
  expect(material.files.map(file => file.name)).toEqual(["notes.txt", "draft.txt"]);
  expect(outputs.map(out => out.path)).toEqual(["summary.md", "counts.json"]);
  expect(delegatedMaterial("@AGY+out(safe.txt) Write a note.", uploads).material.files).toEqual([]);
  expect(delegatedMaterial("@AGY+files Review.", uploads).material.files).toHaveLength(3);
  expect(reviewRequest("paired", "@AGY+files Review.")).toBeUndefined();
  for (const names of ["draft.txt,draft.txt", "absent.txt", "Draft.txt", "", "draft.txt,"]) {
    expect(() => delegatedMaterial("@AGY+files(" + names + ") Review.", uploads)).toThrow();
  }
  expect(() => delegatedMaterial(prompt, uploads.map(file => file.id === "private" ? { ...file, name: "draft.txt" } : file))).toThrow();
  const saved = { ...routine, prompt, attachments: uploads };
  grants.recordRoutine("paired", saved, saved);
  expect(grants.routineAllowed(saved, occurrence(false, saved), live)).toBe(true);
  for (const revised of [prompt.replace("summary.md", "summary.txt"), prompt.replace("draft.txt", "private.txt")]) {
    const changed = { ...saved, prompt: revised };
    expect(grants.routineAllowed(changed, occurrence(false, changed), live)).toBe(false);
  }
  writeFileSync(uploads[1]!.path, "unrelated");
  expect(grants.routineAllowed(saved, occurrence(false, saved), live)).toBe(true);
  writeFileSync(uploads[0]!.path, "different");
  expect(grants.routineAllowed(saved, occurrence(false, saved), live)).toBe(false);
});

it("refuses ambiguous or unsafe artifact declarations at owner review", () => {
  for (const path of ["", "../note.txt", "x/note.txt", "a.txt,b.txt,", "nul.md", "com1.csv", "x.exe", ".env", "x.txt.cmd",
    "a.md,A.md", "out.md,out.md", "a.txt, b.txt", "x.a.md", "x:y.json", "x\u0000y.json", "a".repeat(81) + ".txt",
    Array.from({ length: 11 }, (_, n) => n + ".txt").join(",")]) {
    expect(reviewRequest("paired", "@AGY+out(" + path + ") Write a note.")).toBeUndefined();
  }
  expect(reviewRequest("paired", "@AGY+out(note.md) ")).toBeUndefined();
  expect(reviewRequest("paired", "@AGY+out(note.md) Write a note.")).toBeDefined();
});
