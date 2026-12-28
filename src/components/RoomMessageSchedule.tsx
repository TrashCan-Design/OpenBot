import { CalendarClock, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { RoomSchedule } from "../../shared/room-schedule";
import { draftRevision } from "@/lib/drafts";
import { roomRespondersForComposer } from "@/lib/group-routing";
import { activeLocale, t } from "@/lib/i18n";
import { toLocalDateInput, toLocalTimeInput } from "@/lib/routine-calendar";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { api } from "@/state/api";
import type { Bot, Group } from "@/state/store";

type Props = { group: Group; members: Bot[]; text: string; onScheduled: () => void };
type Result = { schedules: RoomSchedule[] };
const localInput = (at: number) => toLocalDateInput(at) + "T" + toLocalTimeInput(at);
const showTime = (at: number) => new Date(at).toLocaleString(activeLocale(), { dateStyle: "medium", timeStyle: "long" });
const button = "rounded-lg px-3 py-1.5 font-medium hover:bg-raised disabled:opacity-50";
const post = <T,>(path: string, body: object, signal?: AbortSignal) =>
  api<T>(path, { method: "POST", body: JSON.stringify(body), signal, timeoutMs: 15_000 });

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
    {open && <ScheduleDialog {...props} path={path} close={() => setOpen(false)} />}
  </>;
}

function ScheduleDialog({ group, members, text, onScheduled, path, close }: Props & { path: string; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  const [rows, setRows] = useState<RoomSchedule[]>([]);
  const [selected, setSelected] = useState<RoomSchedule>();
  const [when, setWhen] = useState(() => localInput(Date.now() + 3_600_000));
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const [id, setId] = useState(() => crypto.randomUUID());
  const [refresh, setRefresh] = useState(0);
  const at = new Date(when).getTime();
  const validTime = Number.isFinite(at) && localInput(at) === when && at > Date.now();
  const thread = group.tasks?.find(task => task.threadId === group.threadId);
  const roster = group.memberIds.join(",");
  const content = selected?.text ?? text.trim();
  const responders = roomRespondersForComposer(content, members,
    group.defaultResponder.kind === "auto" ? { defaultResponder: { kind: "mentions" } } : group);
  const responderIds = responders.map(bot => bot.id);
  const eligible = content && members.length === group.memberIds.length && !members.some(bot => bot.hidden)
    && responders.length > 0 && !responders.some(bot => group.holds?.[bot.id])
    && (!selected || selected.responderIds.join(",") === responderIds.join(","));
  const latest = useRef(text);
  useLayoutEffect(() => { latest.current = text; }, [text]);

  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const sequence = useRef(0);
  useEffect(() => {
    const order = ++sequence.current;
    const controller = new AbortController();
    setBusy(true);
    setSelected(undefined);
    void post<Result>(path, { action: "list" }, controller.signal).then(({ schedules }) => {
      if (order !== sequence.current) return;
      setRows(schedules);
      setError(false);
    }).catch(() => { if (order === sequence.current) setError(true); })
      .finally(() => { if (order === sequence.current) setBusy(false); });
    return () => { sequence.current++; controller.abort(); };
  }, [path, roster, refresh]);

  async function submit(cancel?: RoomSchedule) {
    if (busy || error || cancel?.readOnly || selected?.readOnly || (!cancel && (!eligible || !validTime))) return;
    const draftId = `group:${group.id}:${group.threadId}`;
    const revision = draftRevision(draftId);
    const order = ++sequence.current;
    const action = cancel ? { action: "cancel", id: cancel.id, revision: cancel.revision } : {
      ...(selected ? { action: "confirm", id: selected.id, revision: selected.revision } : { action: "schedule", id }),
      at, text: content, memberIds: group.memberIds, responderIds, confirmed: true,
    };
    setBusy(true);
    try {
      const { schedules } = await post<Result>(path, action);
      if (order !== sequence.current) return;
      const accepted = schedules.some(row => row.id === action.id && row.status === "pending" && row.text === content && row.at === at);
      if (cancel ? schedules.some(row => row.id === cancel.id) : !accepted) throw new Error();
      setRows(schedules);
      if (!cancel && !selected) {
        if (draftRevision(draftId) === revision && latest.current === text) onScheduled();
        setId(crypto.randomUUID());
      }
      setSelected(undefined);
    } catch {
      if (order === sequence.current) setError(true);
    } finally {
      if (order === sequence.current) setBusy(false);
    }
  }

  return (
    <dialog ref={ref} aria-labelledby={label} onCancel={event => { event.preventDefault(); if (!busy) close(); }}
      onKeyDown={event => event.stopPropagation()}
      className="m-auto max-h-[85dvh] w-[min(440px,calc(100%-24px))] overflow-y-auto rounded-2xl border border-hairline bg-panel p-5 text-[13px] text-ink shadow-2xl backdrop:bg-black/55">
      <header className="flex items-center justify-between gap-3">
        <h2 id={label} className="font-semibold text-[16px]">{t("room.schedule.title")}</h2>
        <button type="button" className={button} disabled={busy} aria-label={t("common.close")} onClick={close}><X size={16} /></button>
      </header>
      <p className="mt-2 break-words font-medium">{group.name} · {thread?.title || t("task.untitledConversation")}</p>
      <p className="mt-2 text-ink-secondary">{t("room.schedule.members")} · {members.map(member => member.name).join(", ")}</p>
      {content && <p dir="auto" className="my-3 max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-inset p-3">{content}</p>}
      {error ? <div role="alert" className="mt-3 text-warning">{t("room.schedule.failed")}
        <button type="button" className={button} disabled={busy} onClick={() => setRefresh(refresh + 1)}>{t("common.checkAgain")}</button>
      </div> : eligible ? <>
        <p>{t("room.schedule.responders")} · {responders.map(bot => bot.name).join(", ")}</p>
        <label className="mt-4 block font-medium">{t("routines.editor.when")}
          <input type="datetime-local" className="my-1 block w-full rounded-md border border-hairline bg-inset p-2"
            min={localInput(Date.now())} value={when} onChange={event => setWhen(event.target.value)} disabled={busy} />
        </label>
        <p className="text-xs text-ink-secondary">{validTime && showTime(at)}</p>
        <p className="mt-2 text-xs text-ink-secondary">{t("room.schedule.awake")}</p>
        <div className="mt-3 flex justify-end gap-2">
          {selected && <button type="button" disabled={busy} className={button} onClick={() => setSelected(undefined)}>{t("common.cancel")}</button>}
          <button type="button" disabled={busy || !validTime} className="rounded-lg bg-accent px-3 py-2 font-medium text-accent-ink disabled:opacity-50"
            onClick={() => void submit()}>{t("room.schedule.confirm")}</button>
        </div>
      </> : <p className="my-3 text-ink-secondary">{t(selected ? "room.schedule.unavailable" : "room.schedule.hint")}</p>}
      {rows.length > 0 && <ul className="mt-3 divide-y divide-hairline border-t border-hairline">
        {rows.map(row => <li key={row.id} className="py-3">
          <p className="text-xs text-ink-secondary">{t("routines.trigger.schedule")} · {showTime(row.at)}</p>
          <p dir="auto" className="my-1 line-clamp-3 whitespace-pre-wrap break-words">{row.text}</p>
          {row.status === "uncertain" && <p className="text-warning">{t("room.schedule.uncertain")}</p>}
          {row.readOnly ? <p className="text-xs text-ink-secondary">{t("ownerDevices.readOnly")}</p> : <div className="flex flex-wrap justify-end">
            {row.status === "review" && <button type="button" disabled={busy || error} className={button} onClick={() => {
              setSelected(row);
              setWhen(localInput(row.at > Date.now() ? row.at : Date.now() + 3_600_000));
              ref.current?.scrollTo(0, 0);
            }}>{t("room.schedule.review")}</button>}
            <button type="button" disabled={busy || error} className={button} onClick={() => void submit(row)}>
              {t(row.status === "uncertain" ? "chat.error.dismiss" : "common.cancel")}
            </button>
          </div>}
        </li>)}
      </ul>}
    </dialog>
  );
}
