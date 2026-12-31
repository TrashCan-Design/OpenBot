import { CalendarClock, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { RoomSchedule, RoomScheduleList } from "../../shared/room-schedule";
import { accessRefused } from "@/lib/admin-scope";
import { draftRevision } from "@/lib/drafts";
import { roomRespondersForComposer } from "@/lib/group-routing";
import { activeLocale, t } from "@/lib/i18n";
import { fromLocalDateAndTime, toLocalDateInput, toLocalTimeInput } from "@/lib/routine-calendar";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { api } from "@/state/api";
import type { Bot, Group } from "@/state/store";

type Props = { group: Group; members: Bot[]; text: string; onScheduled: () => void };
type Selection = { row: RoomSchedule; when: string } & (
  | { action: "confirm" }
  | { action: "edit"; text: string; preview?: string }
);
const editable = (row: RoomSchedule) => !row.readOnly && (row.status === "review" || row.status === "pending");
const sameIds = (left: string[], right: string[]) => left.length === right.length && left.every((id, index) => id === right[index]);
const localInput = (at: number) => toLocalDateInput(at) + "T" + toLocalTimeInput(at);
const showTime = (at: number) => new Date(at).toLocaleString(activeLocale(), { dateStyle: "medium", timeStyle: "long" });
const button = "rounded-lg px-3 py-1.5 font-medium hover:bg-raised disabled:opacity-50";
const post = <T,>(path: string, body: object, signal?: AbortSignal) =>
  api<T>(path, { method: "POST", body: JSON.stringify(body), signal, timeoutMs: 15_000 });

async function postList(path: string, body: object, signal?: AbortSignal) {
  const result = await post<RoomScheduleList>(path, body, signal);
  if (!Array.isArray(result.schedules) || !result.schedules.every(row =>
    row && typeof row.id === "string" && typeof row.text === "string" && Number.isSafeInteger(row.at) && row.at > 0 &&
    Number.isFinite(new Date(row.at).getTime()) && Array.isArray(row.memberIds) && Array.isArray(row.responderIds) &&
    (result.canEdit !== true || (typeof row.revision === "string" && !!row.revision)) &&
    ["pending", "review", "uncertain"].includes(row.status))) throw new Error();
  return result;
}

export function RoomMessageSchedule(props: Props) {
  const owner = useOwnerOrAdmin();
  const { group } = props;
  const [available, setAvailable] = useState(false);
  const [review, setReview] = useState(false);
  const [open, setOpen] = useState(false);
  const path = `/api/groups/${group.id}/tasks/${group.threadId}/schedules`;
  const roster = group.memberIds.join(",");
  useEffect(() => {
    if (!owner || open) return;
    const controller = new AbortController();
    void post<{ review: boolean }>(path, { action: "status" }, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setAvailable(typeof result.review === "boolean");
      setReview(result.review);
    }).catch(() => { if (!controller.signal.aborted) setAvailable(false); });
    return () => controller.abort();
  }, [path, roster, open, owner]);
  if (!owner || !available) return null;

  const title = t(review ? "room.schedule.review" : "room.schedule.title");
  return <>
    <button type="button" title={title} aria-label={title} onClick={() => setOpen(true)}
      className="relative flex size-8 shrink-0 items-center justify-center rounded-full text-ink-secondary hover:bg-raised hover:text-ink">
      <CalendarClock size={16} />
      {review && <span className="absolute top-0.5 right-0.5 size-2 rounded-full bg-warning" />}
    </button>
    {open && <ScheduleDialog key={path} {...props} path={path} close={() => setOpen(false)} />}
  </>;
}

function ScheduleDialog({ group, members, text, onScheduled, path, close }: Props & { path: string; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  const [{ schedules: rows, canEdit }, setResult] = useState<RoomScheduleList>({ schedules: [] });
  const [selection, setSelection] = useState<Selection>();
  const [composerWhen, setComposerWhen] = useState(() => localInput(Date.now() + 3_600_000));
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const [id, setId] = useState(() => crypto.randomUUID());
  const [refresh, setRefresh] = useState(0);
  const edit = selection?.action === "edit" ? selection : undefined;
  const selected = selection?.row;
  const when = selection?.when ?? composerWhen;
  const at = fromLocalDateAndTime(when.slice(0, 10), when.slice(11), selected?.at);
  const validTime = Number.isFinite(at) && localInput(at) === when && at > Date.now();
  const thread = group.tasks?.find(task => task.threadId === group.threadId);
  const roster = group.memberIds.join(",");
  const content = edit?.text.trim() ?? selected?.text ?? text.trim();
  const responders = roomRespondersForComposer(content, members,
    group.defaultResponder.kind === "auto" ? { defaultResponder: { kind: "mentions" } } : group);
  const responderIds = responders.map(bot => bot.id);
  const stale = !!selected && ((!!edit && canEdit !== true) ||
    !rows.some(row => row.id === selected.id && row.revision === selected.revision && editable(row)));
  const eligible = !!content && sameIds(members.map(bot => bot.id), group.memberIds) && !members.some(bot => bot.hidden)
    && responders.length > 0 && !responders.some(bot => group.holds?.[bot.id])
    && (!selected || !!edit || sameIds(selected.responderIds, responderIds));
  const preview = JSON.stringify([at, group.memberIds, members.map(bot => bot.name), responderIds]);
  const reviewing = edit?.preview === preview;
  const latest = useRef(text);
  useLayoutEffect(() => { latest.current = text; }, [text]);

  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useLayoutEffect(() => {
    if (selection?.action === "edit" && !reviewing) ref.current?.querySelector("textarea")?.focus();
  }, [selection?.action, reviewing]);

  const sequence = useRef(0);
  useEffect(() => {
    const order = ++sequence.current;
    const controller = new AbortController();
    setBusy(true);
    setSelection(current => current?.action === "edit" ? { ...current, preview: undefined } : undefined);
    void postList(path, { action: "list" }, controller.signal).then(result => {
      if (order !== sequence.current) return;
      setResult(result);
      setError(false);
    }).catch(cause => { if (order === sequence.current) handleFailure(cause); })
      .finally(() => { if (order === sequence.current) setBusy(false); });
    return () => { sequence.current++; controller.abort(); };
  }, [path, roster, refresh]);

  function handleFailure(cause: unknown) {
    if (accessRefused(cause) || (cause instanceof Error && "status" in cause && cause.status === 404)) close();
    else setError(true);
  }

  function beginEdit(row: RoomSchedule) {
    if (busy || error || canEdit !== true || !editable(row)) return;
    setSelection({ action: "edit", row, when: localInput(row.at), text: row.text });
    ref.current?.scrollTo(0, 0);
  }

  async function submit(cancel?: RoomSchedule) {
    if (busy || error || stale || cancel?.readOnly || (edit && !reviewing) || (!cancel && (!eligible || !validTime))) return;
    if (edit && at <= Date.now()) {
      setSelection({ ...edit, preview: undefined });
      return;
    }
    const draftId = `group:${group.id}:${group.threadId}`;
    const revision = draftRevision(draftId);
    const order = ++sequence.current;
    const action = cancel ? { action: "cancel", id: cancel.id, revision: cancel.revision } : {
      ...(selection ? { action: selection.action, id: selection.row.id, revision: selection.row.revision } : { action: "schedule", id }),
      at, text: content, memberIds: group.memberIds, responderIds, confirmed: true,
    };
    setBusy(true);
    try {
      const result = await postList(path, action);
      if (order !== sequence.current) return;
      const { schedules } = result;
      const accepted = schedules.some(row => row.id === action.id && !row.readOnly && row.status === "pending" &&
        row.text === content && row.at === at && sameIds(row.memberIds, group.memberIds) && sameIds(row.responderIds, responderIds) &&
        (!selected || (row.revision && row.revision !== selected.revision)));
      if (cancel ? schedules.some(row => row.id === cancel.id) : !accepted) throw new Error();
      setResult(result);
      if (!cancel && !selected) {
        if (draftRevision(draftId) === revision && latest.current === text) onScheduled();
        setId(crypto.randomUUID());
      }
      setSelection(undefined);
    } catch (cause) {
      if (order === sequence.current) handleFailure(cause);
    } finally {
      if (order === sequence.current) setBusy(false);
    }
  }

  return (
    <dialog ref={ref} aria-labelledby={label} onCancel={event => { event.preventDefault(); if (!busy) close(); }}
      onKeyDown={event => event.stopPropagation()}
      className="m-auto max-h-[85dvh] w-[min(440px,calc(100%-24px))] overflow-y-auto rounded-2xl border border-hairline bg-panel p-4 text-[13px] text-ink shadow-2xl [overflow-wrap:anywhere] backdrop:bg-black/55 sm:p-5">
      <header className="flex items-center justify-between gap-3">
        <h2 id={label} className="font-semibold text-[16px]">{t(edit ? "room.schedule.editTitle" : "room.schedule.title")}</h2>
        <button type="button" className={button} disabled={busy} aria-label={t("common.close")} onClick={close}><X size={16} /></button>
      </header>
      <p className="mt-2 break-words font-medium">{group.name} · {thread?.title || t("task.untitledConversation")}</p>
      <p className="mt-2 text-ink-secondary">{t("room.schedule.members")} · {members.map(member => member.name).join(", ")}</p>
      {selected && !stale && !sameIds(selected.memberIds, group.memberIds) && <p role="status" className="mt-2 text-warning">{t("room.schedule.changed")}</p>}
      {edit?.row.status === "pending" && !stale && !error && <p className="mt-2 text-warning">
        {t(edit.row.at <= Date.now() ? "room.schedule.elapsed" : "room.schedule.active")}
      </p>}
      {edit && !reviewing ? <label className="mt-3 block font-medium">{t("room.schedule.message")}
        <textarea dir="auto" rows={4} maxLength={20_000} value={edit.text} readOnly={stale || error || busy}
          className="my-1 block w-full resize-y rounded-md border border-hairline bg-inset p-2 font-normal"
          onChange={event => setSelection({ ...edit, text: event.target.value, preview: undefined })} />
      </label> : content && <p dir="auto" className="my-3 max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-inset p-3">{content}</p>}
      {error ? <div role="alert" className="mt-3 text-warning">{t("room.schedule.failed")}
        <button type="button" className={button} disabled={busy} onClick={() => setRefresh(refresh + 1)}>{t("common.checkAgain")}</button>
      </div> : stale ? <p role="alert" className="mt-3 text-warning">{t("room.schedule.stale")}</p> : eligible || edit ? <>
        {eligible ? <p>{t("room.schedule.responders")} · {responders.map(bot => bot.name).join(", ")}</p>
          : <p className="text-ink-secondary">{t("room.schedule.chooseResponder")}</p>}
        {!reviewing && <label className="mt-4 block font-medium">{t("routines.editor.when")}
          <input type="datetime-local" className="my-1 block w-full min-w-0 max-w-full rounded-md border border-hairline bg-inset p-2"
            min={localInput(Date.now())} value={when} disabled={busy} onChange={event => {
              const when = event.target.value;
              if (selection) setSelection({ ...selection, when });
              else setComposerWhen(when);
            }} />
        </label>}
        <p className="mt-1 text-ink-secondary">{validTime ? showTime(at) : t("room.schedule.future")}</p>
        <p className="mt-2 text-xs text-ink-secondary">{t("room.schedule.awake")}</p>
      </> : <p className="my-3 text-ink-secondary">{t(!selected ? "room.schedule.hint"
          : canEdit === true ? "room.schedule.chooseResponder" : "room.schedule.unavailable")}</p>}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {selection && <button type="button" disabled={busy} className={button} onClick={() => setSelection(undefined)}>
          {t(edit ? "room.schedule.discard" : "common.cancel")}
        </button>}
        {edit && reviewing && !error && <button type="button" disabled={busy} className={button}
          onClick={() => setSelection({ ...edit, preview: undefined })}>{t("room.schedule.edit")}</button>}
        {!error && !stale && !eligible && selection?.action === "confirm" && canEdit === true &&
          <button type="button" disabled={busy} className={button} onClick={() => beginEdit(selection.row)}>{t("room.schedule.edit")}</button>}
        {!error && !stale && (eligible || edit) && <button key={reviewing ? "confirm" : "draft"} type="button" disabled={busy || !validTime || !eligible}
          className="rounded-lg bg-accent px-3 py-2 font-medium text-accent-ink disabled:opacity-50"
          onClick={() => edit && !reviewing ? setSelection({ ...edit, preview }) : void submit()}>
          {t(edit ? reviewing ? "room.schedule.confirmChanges" : "room.schedule.reviewChanges" : "room.schedule.confirm")}
        </button>}
      </div>
      {!selection && rows.length > 0 && <ul className="mt-3 divide-y divide-hairline border-t border-hairline">
        {rows.map(row => <li key={row.id} className="py-3">
          <p className="text-xs text-ink-secondary">{t("routines.trigger.schedule")} · {showTime(row.at)}</p>
          <p dir="auto" className="my-1 line-clamp-3 whitespace-pre-wrap break-words">{row.text}</p>
          {row.status === "pending" && row.at <= Date.now() && <p className="text-warning">{t("room.schedule.elapsed")}</p>}
          {row.status === "uncertain" && <p className="text-warning">{t("room.schedule.uncertain")}</p>}
          {row.readOnly ? <p className="text-xs text-ink-secondary">{t("ownerDevices.readOnly")}</p> : <div className="flex flex-wrap justify-end">
            {row.status === "review" && <button type="button" disabled={busy || error} className={button} onClick={() => {
              setSelection({ action: "confirm", row, when: localInput(row.at > Date.now() ? row.at : Date.now() + 3_600_000) });
              ref.current?.scrollTo(0, 0);
            }}>{t("room.schedule.review")}</button>}
            {canEdit === true && editable(row) && <button type="button" disabled={busy || error} className={button}
              onClick={() => beginEdit(row)}>{t("room.schedule.edit")}</button>}
            <button type="button" disabled={busy || error} className={button} onClick={() => void submit(row)}>
              {t(row.status === "uncertain" ? "chat.error.dismiss" : "common.cancel")}
            </button>
          </div>}
        </li>)}
      </ul>}
    </dialog>
  );
}
