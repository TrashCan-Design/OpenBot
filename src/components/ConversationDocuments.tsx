import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ClipboardList, X } from "lucide-react";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { appendComposerDraft } from "@/lib/drafts";
import { t } from "@/lib/i18n";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { api, ApiError } from "@/state/api";
import type { Bot, Group } from "@/state/store";
import { stripLeakedSystemHarnessMessages } from "../../shared/system-message-guard";
import { Select } from "./Select";
import { SideQuestionPanel, useSideQuestionAvailable } from "./SideQuestionPanel";

const noteRequests = new Set<(threadId: string) => void>();

export function requestPrivateNotes(threadId: string) {
  for (const listener of noteRequests) listener(threadId);
}

export function PrivateNotes({ bot }: { bot: Bot }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = (threadId: string) => { if (threadId === bot.threadId) setOpen(true); };
    noteRequests.add(show);
    return () => { noteRequests.delete(show); };
  }, [bot.threadId]);
  return open ? <DocumentEditor key={bot.threadId} bot={bot} onClose={() => setOpen(false)} /> : null;
}

export function RoomPlan({ group }: { group: Group }) {
  const [open, setOpen] = useState(false);
  const owner = useOwnerOrAdmin();
  if (!owner || group.dm) return null;
  return <>
    <button type="button" onClick={() => setOpen(true)}
      className="mb-1 flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-[13px] text-ink-secondary hover:bg-raised/40 hover:text-ink">
      <ClipboardList size={14} />{t("room.plan")}
    </button>
    {open && <DocumentEditor key={group.id} group={group} onClose={() => setOpen(false)} />}
  </>;
}

type Document = { text: string; revision: string | null; linked?: boolean; deviceNoteAvailable?: boolean };
type Target = { bot: Bot; group?: never } | { group: Group; bot?: never };

function validDocument(doc: Document): boolean {
  return typeof doc?.text === "string" && (doc.revision === null || typeof doc.revision === "string");
}

function DocumentEditor({ group, bot, onClose }: Target & { onClose(): void }) {
  const title = t(group ? "room.plan" : "chat.privateNotes");
  const path = group ? `/api/groups/${group.id}/plan` : `/api/bots/${bot.id}/tasks/${bot.threadId}/private-notes`;
  const dialog = useRef<HTMLDivElement>(null);
  const [saved, setSaved] = useState<Document>();
  const [previous, setPrevious] = useState<Document>();
  const [draft, setDraft] = useState("");
  const [proposal, setProposal] = useState("");
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<"conflict" | "failed">();
  const [pending, setPending] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const dirty = !!saved && saved.text !== draft;
  const canShare = useSideQuestionAvailable(bot);
  const close = () => {
    if (pending) return;
    if (dirty) setDiscarding(true);
    else onClose();
  };
  useModalDialog(dialog, close);
  useEffect(() => {
    const controller = new AbortController();
    void api<Document>(path, { method: "POST", signal: controller.signal, cache: "no-store" }).then(doc => {
      if (controller.signal.aborted) return;
      if (!validDocument(doc)) return setError("failed");
      setSaved(doc);
      setDraft(doc.text);
    }, () => { if (!controller.signal.aborted) setError("failed"); });
    return () => controller.abort();
  }, [path]);

  const save = async () => {
    if (!saved || !dirty || pending) return;
    setPending(true);
    try {
      const doc = await api<Document>(path, { method: "PUT", body: JSON.stringify({ text: draft, revision: saved.revision }) });
      if (!validDocument(doc) || doc.text !== draft || !doc.revision) return setError("failed");
      setSaved(doc);
      onClose();
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 409 ? "conflict" : "failed");
    } finally {
      setPending(false);
    }
  };
  const deviceNote = async () => {
    if (!bot || !saved?.linked || !saved.deviceNoteAvailable || pending || sharing || dirty) return;
    if (previous && (saved.revision || !previous.revision)) return;
    setPending(true);
    try {
      const note = await api<Document>(path + (previous ? "/import" : "/device"), {
        method: "POST", cache: "no-store",
        ...(previous && { body: JSON.stringify({ revision: previous.revision, confirmed: true }) }),
      });
      if (!validDocument(note) || !note.revision || (previous && previous.text !== note.text)) throw new Error();
      if (!previous) setPrevious(note);
      else {
        setSaved({ ...note, linked: true });
        setDraft(note.text);
        setPrevious(undefined);
      }
      setError(undefined);
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 409 ? "conflict" : "failed");
    } finally {
      setPending(false);
    }
  };
  const task = group?.tasks?.find(item => item.threadId === group.threadId);
  const proposals = group && !group.working ? group.messages.flatMap(message => {
    if (message.role !== "bot" || message.kind !== "text" || !message.from || !group.memberIds.includes(message.from.botId)) return [];
    const text = stripLeakedSystemHarnessMessages(message.text ?? "").trim();
    return text && text.length <= 16_000 ? [{ id: message.id, name: message.from.name, text }] : [];
  }).reverse() : [];
  const button = "rounded-lg px-3 py-2 text-[13px] text-ink-secondary hover:bg-raised disabled:opacity-40";
  const primary = "rounded-lg bg-accent px-3 py-2 text-[13px] font-medium text-white disabled:opacity-40";
  return createPortal(<div data-thread-overlay className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
    <div ref={dialog} role="dialog" aria-modal="true" tabIndex={-1} aria-label={title}
      className="max-h-[90dvh] w-full max-w-[600px] overflow-auto rounded-2xl border border-hairline/50 bg-panel p-5 text-ink shadow-2xl">
      <div className="flex items-center justify-between gap-3">
        <h2 className="truncate text-[15px] font-semibold">{title} · {group?.name ?? bot?.name}</h2>
        <button type="button" aria-label={t("common.close")} onClick={close} className={button}><X size={16}/></button>
      </div>
      <p className="mb-3 text-[13px] text-ink-secondary">{t(group ? "room.planHint" : "chat.notesHint")}</p>
      {saved && <>
        {bot && saved.linked && <p className="mb-2 text-[13px] text-ink-secondary">{t("ownerDevices.notes")}</p>}
        {bot && saved.linked && saved.deviceNoteAvailable && <div className="mb-2 space-y-2">
          {previous && <p dir="auto" className="max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-inset p-2 text-[13px]">
            {previous.text}
          </p>}
          {(!previous || !saved.revision) && <button type="button" className={button + " bg-raised"}
            disabled={pending || sharing || dirty || error === "conflict"} onClick={() => void deviceNote()}>
            {t(previous ? "ownerDevices.copy" : "ownerDevices.previous")}
          </button>}
        </div>}
        {proposals.length > 0 && <Select className="mb-2 w-full" aria-label={t("room.planProposal")}
          value={proposal} disabled={pending || (dirty && draft !== proposals.find(item => item.id === proposal)?.text)} onChange={event => {
            setProposal(event.target.value);
            setDraft(proposals.find(item => item.id === event.target.value)?.text ?? saved.text);
          }}>
          <option value="">{t("room.planProposal")}</option>
          {proposals.map(item => <option value={item.id} key={item.id}>{item.name} · {item.text.slice(0, 72)}</option>)}
        </Select>}
        {proposal && saved.text && <details className="mb-2 text-[13px] text-ink-secondary">
          <summary>{t("room.currentPlan")}</summary><p className="whitespace-pre-wrap break-words">{saved.text}</p>
        </details>}
        <textarea aria-label={title} disabled={pending || sharing} autoComplete="off" spellCheck={false} dir="auto" maxLength={16000}
          className="min-h-36 w-full rounded-lg border border-hairline/50 bg-inset p-3 text-sm leading-relaxed focus:border-focus"
          rows={10} value={draft} onChange={event => { setDraft(event.target.value); setDiscarding(false); }} />
      </>}
      {error && <p role="alert" className="text-sm text-danger">{t(error === "conflict" ? "chat.documentConflict" : "chat.documentError")}</p>}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {discarding ? <>
          <button className={button} onClick={() => setDiscarding(false)}>{t("common.cancel")}</button>
          <button className={primary} onClick={onClose}>{t("memory.discard")}</button>
        </> : <>
          {bot && !sharing && canShare && saved && !dirty && draft.trim() && <button className={button} onClick={() => setSharing(true)}>{t("chat.shareNote")}</button>}
          {group && saved && !dirty && !task?.closedAt && <button className={button} onClick={() => {
            appendComposerDraft(`group:${group.id}:${group.threadId}`, [t("room.planRequest"), saved.text].filter(Boolean).join("\n\n"));
            onClose();
          }}>{t("room.planDraft")}</button>}
          <button className={button} disabled={pending} onClick={close}>{t("common.cancel")}</button>
          <button className={primary} disabled={pending || !dirty || error === "conflict"} onClick={() => void save()}>
            {t(proposal ? "room.acceptPlan" : "common.save")}
          </button>
        </>}
      </div>
      {sharing && bot && saved && <SideQuestionPanel bot={bot} privateNote={saved.text} onDismiss={() => setSharing(false)} />}
    </div>
  </div>, document.body);
}
