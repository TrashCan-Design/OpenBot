import type { DatabaseSync } from "node:sqlite";
import { holdsCredential } from "../../shared/redact.ts";
import { mimeFor } from "../message-file.ts";
import { routineRunDefinition } from "../routine-run-definition.ts";
import type { Routine, RoutineRun } from "../routines.ts";
import type { Message } from "../store.ts";
import { actionKind } from "./actions.ts";
import { messageMaterial, messagePreview } from "./inputs.ts";
import { check, digest } from "./wire.ts";

export const agyMarker = /^@AGY(\+files(?:\(([a-z0-9_.,-]+)\))?)?(?:\+out\(([a-z0-9_.,-]+)\))?(?:\+act\(([a-z_]+),([a-z][a-z0-9_-]{0,47}),([a-f0-9]{64})\))?\s+/i;
export const agyHandoffPrompt = "The owner explicitly requested @AGY. Call the agents tool delegate_agy exactly once with no arguments. " +
  "Main supplies the original request and authorized inputs to AGY. End your turn after the call. " +
  "If unavailable, report the failure. Do not perform the task locally or call other tools.";
export type AgyOwner = { session: string; revision: string };

export function routineUploads(routine: Pick<Routine, "attachments">) {
  return routine.attachments?.map(({ path, kind, name }) => ({ path, kind, name, mime: mimeFor(path).split(";")[0]! }));
}

export function delegatedMaterial(text: string, attachments?: Message["attachments"]) {
  const marker = agyMarker.exec(text);
  check(marker);
  const [, share, selection, names, kind, profile, revision] = marker;
  const action = kind && profile && revision ? { kind: actionKind.parse(kind), profile, revision } : undefined;
  check(!action || !names);
  const material = messageMaterial({ text: text.slice(marker[0].length), attachments: share ? attachments : undefined });
  check(material.text.trim() && !holdsCredential(material.text));
  if (!share) material.files = [];
  else check(material.files.length > 0);
  if (selection) {
    const selected = selection.split(",");
    check(selected.length <= 50 && new Set(selected).size === selected.length);
    material.files = selected.map(name => {
      const matches = material.files.filter(file => file.name === name);
      check(matches.length === 1);
      return matches[0]!;
    });
  }
  const paths = names?.split(",") ?? [];
  check(paths.length <= 10 && new Set(paths.map(path => path.toLowerCase())).size === paths.length);
  const outputs = paths.map((path, index) => {
    check(/^[a-z0-9][a-z0-9_-]{0,79}\.(txt|md|json|csv|tsv|py|js|ts|java|kt|rs|go|sql|yaml|yml|toml|diff|patch)$/i.test(path) && !holdsCredential(path));
    check(!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(path));
    return { id: "artifact_" + (index + 1), path };
  });
  return { material, outputs, action, share: !!share };
}

export function reviewedMaterial(text: string, attachments?: Message["attachments"]) {
  try {
    const { material, share } = delegatedMaterial(text, attachments);
    return share ? digest([text, messagePreview({ id: "" }, material).revision]) : digest(text);
  } catch { return; }
}

export function reviewRequest(session: string | undefined, text: string): AgyOwner | undefined {
  if (!session) return;
  const revision = reviewedMaterial(text);
  return revision ? { session, revision } : undefined;
}

function material(run: ReturnType<typeof routineRunDefinition>) {
  return digest([run.botId, run.target, run.runOn, run.prompt, run.routineName, run.timeoutMinutes, run.durationMinutes,
    run.execution, run.access, run.deliver, run.attachments?.map(file => [file.id, file.path, file.name, file.kind, file.size]) ?? []]);
}

function definition(routine: Routine) {
  const revision = reviewedMaterial(routine.prompt, routineUploads(routine));
  if (!revision) return;
  return digest([routine.id, routine.createdAt, revision, material(routineRunDefinition(routine)), routine.schedule,
    !!routine.runOnStartup, routine.overlap, routine.checks, !!routine.continuity, routine.sourceThreadId]);
}

type Kind = "routine" | "manual" | "request";

export class AgyGrants {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS agy_grants (
      kind TEXT NOT NULL, id TEXT NOT NULL, revision TEXT NOT NULL, owner_session TEXT NOT NULL,
      scheduled INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(kind,id)
    )`);
  }

  private save(kind: Kind, id: string, revision: string, session: string, scheduled = false) {
    this.db.prepare(`INSERT OR REPLACE INTO agy_grants(kind,id,revision,owner_session,scheduled) VALUES(?,?,?,?,?)`)
      .run(kind, id, revision, session, Number(scheduled));
  }

  private owner(kind: Kind, id: string, revision: string, scheduled = false) {
    const row = this.db.prepare(`SELECT owner_session FROM agy_grants WHERE kind=? AND id=? AND revision=? AND scheduled>=?`)
      .get(kind, id, revision, Number(scheduled));
    return typeof row?.owner_session === "string" ? row.owner_session : undefined;
  }

  recordRoutine(session: string | undefined, routine: Routine, body: unknown) {
    const reviewed = body && typeof body === "object" && "prompt" in body && typeof body.prompt === "string" &&
      body.prompt.trim() === routine.prompt;
    const revision = session && agyMarker.test(routine.prompt) && definition(routine);
    if (session && reviewed && revision) {
      this.save("routine", routine.id, revision, session, routine.enabled);
      return;
    }
    const moved = body && typeof body === "object" && "resultsThreadId" in body;
    const prior = !moved && revision && this.owner("routine", routine.id, revision, routine.enabled);
    if (prior && revision) this.save("routine", routine.id, revision, prior, routine.enabled);
    else this.db.prepare("DELETE FROM agy_grants WHERE kind='routine' AND id=?").run(routine.id);
  }

  recordManual(session: string | undefined, run: RoutineRun) {
    if (session && run.manual && agyMarker.test(run.prompt ?? "")) this.save("manual", run.id, material(run), session);
  }

  routineAllowed(routine: Routine, run: RoutineRun, live: (session: string) => boolean) {
    if (routine.id !== run.routineId || material(run) !== material(routineRunDefinition(routine))) return false;
    const revision = definition(routine);
    const owner = revision && this.owner("routine", routine.id, revision, !run.manual);
    if (!owner || !live(owner)) return false;
    if (!run.manual) return run.triggerSource === "schedule" || (run.triggerSource === "startup" && routine.runOnStartup === true);
    const manual = this.owner("manual", run.id, material(run));
    return run.triggerSource === "manual" && !!manual && live(manual);
  }

  recordRequest(rootId: string, revision: string, session: string) {
    this.save("request", rootId, revision, session);
  }

  requestAllowed(rootId: string, revision: string, live: (session: string) => boolean) {
    const session = this.owner("request", rootId, revision);
    return !!session && live(session);
  }
}
