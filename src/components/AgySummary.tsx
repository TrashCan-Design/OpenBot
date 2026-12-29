import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileText, X } from "lucide-react";
import { AGY_QUESTION_LIMIT, validAgyQuestion } from "../../shared/agy";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { t } from "@/lib/i18n";
import { api } from "@/state/api";
import type { Message } from "@/state/store";
import { ACTION_ICON, type MessageMenuItem } from "./MessageActions";

type Preview = { status: "ready"; revision: string; text: string; files: string[]; canAsk?: boolean };
type Job = {
  id: string;
  status: "queued" | "reserved" | "staged" | "running" | "stopping" | "imported" | "completed" | "partial" |
    "cancelled" | "failed" | "uncertain" | "expired";
  pending: boolean;
  stopping: boolean;
  recoverable?: boolean;
  code?: string;
};
type Operation = { action: "inspect" }
  | { action: "summarize"; revision: string; shareAttachments: boolean }
  | { action: "ask"; revision: string; shareAttachments: boolean; question: string }
  | { action: "poll" | "recover" | "cancel"; id: string };

const key = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const button = "rounded-lg px-3 py-2 text-[13px] font-medium text-ink hover:bg-raised disabled:opacity-50";
const primary = "rounded-lg bg-accent px-3 py-2 text-[13px] font-medium text-white disabled:opacity-50";

export function summaryMenu(message: Message, open: () => void): MessageMenuItem[] {
  if (message.kind !== "text" || message.role !== "user" || !uuid.test(message.id) || message.via === "api" ||
      message.automation || message.queued || message.peerAsk || message.relay || message.fromApp || message.steered ||
      message.setupRequest || message.reaction) return [];
  return [{ key: "agy", icon: <FileText {...ACTION_ICON} />, label: t("agy.title"), onSelect: open }];
}

function label(job: Job) {
  if (job.recoverable || job.status === "uncertain") return t("agy.unconfirmed");
  if (job.stopping || job.status === "stopping") return t("agy.stopping");
  if (job.pending) return t(job.status === "queued" ? "agy.queued" : "toolDetail.running");
  if (job.code === "auth_required") return t("agy.signIn");
  switch (job.status) {
    case "completed": return t("toolDetail.completed");
    case "partial": return t("server.agy.partial");
    case "expired": return t("chat.callRecord.expired");
    case "cancelled": return t("approval.status.cancelled");
    default: return t("toolDetail.failed");
  }
}

type Props = { botId: string; threadId: string; requestId: string; onClose(): void };

export function AgySummary({ botId, threadId, requestId, onClose }: Props) {
  const dialog = useRef<HTMLDivElement>(null);
  const request = useRef<{ controller: AbortController; poll: boolean } | null>(null);
  const [view, setView] = useState<Preview | Job>();
  const [share, setShare] = useState(false);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"agy.disabled" | "agy.unavailable">();
  useModalDialog(dialog, onClose);
  const run = useCallback(async (operation: Operation) => {
    const poll = operation.action === "poll";
    if (request.current && (!request.current.poll || poll)) return;
    request.current?.controller.abort();
    const controller = new AbortController();
    const { signal } = controller;
    request.current = { controller, poll };
    if (!poll) {
      setBusy(true);
      setError(undefined);
    }
    const init = { signal, cache: "no-store" as const, timeoutMs: 15_000 };
    const post = <T,>(path: string, data: object) => api<T>(path, { ...init, method: "POST", body: JSON.stringify(data) });
    try {
      let next: Preview | Job;
      if (operation.action === "inspect") {
        setShare(false);
        setQuestion("");
        next = await post<Preview | Job>("/api/agy", { ...operation, botId, threadId, requestId });
      } else {
        const id = operation.action === "summarize" || operation.action === "ask"
          ? (await post<{ id: string }>("/api/agy", { ...operation, botId, threadId, requestId, confirmed: true })).id
          : operation.id;
        if (typeof id !== "string" || !key.test(id)) throw new Error();
        const path = "/api/agy/" + id;
        if (operation.action === "cancel" || operation.action === "recover") await post(path + "/" + operation.action, {});
        if (signal.aborted) return;
        next = await api<Job>(path, { ...init, background: poll });
        if (next.id !== id) throw new Error();
      }
      if (signal.aborted) return;
      if (next.status === "ready") {
        if (!key.test(next.revision) || typeof next.text !== "string" || !Array.isArray(next.files) ||
            next.files.some(name => typeof name !== "string") || !(next.text.trim() || next.files.length)) throw new Error();
      } else if (!key.test(next.id) || typeof next.pending !== "boolean" || typeof next.stopping !== "boolean") throw new Error();
      setView(next);
    } catch (cause) {
      if (!signal.aborted) {
        const disabled = (cause as { body?: { code?: string } } | null)?.body?.code === "agy_disabled";
        setError(disabled ? "agy.disabled" : "agy.unavailable");
        setView(undefined);
      }
    } finally {
      if (!signal.aborted) {
        request.current = null;
        setBusy(false);
      }
    }
  }, [botId, threadId, requestId]);

  useEffect(() => {
    setView(undefined);
    void run({ action: "inspect" });
    return () => {
      request.current?.controller.abort();
      request.current = null;
    };
  }, [run]);

  const job = view?.status !== "ready" ? view : undefined;
  const ask = view?.status === "ready" && view.canAsk === true && !!question.trim();
  const invalidQuestion = ask && !validAgyQuestion(question);
  useEffect(() => {
    if (!job?.pending || job.recoverable || busy) return;
    const timer = setTimeout(() => void run({ action: "poll", id: job.id }), 3000);
    return () => clearTimeout(timer);
  }, [job, busy, run]);

  return createPortal(<div data-thread-overlay className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
    <div ref={dialog} role="dialog" aria-modal="true" tabIndex={-1} aria-label={t("agy.title")}
      className="max-h-[90dvh] w-full max-w-lg space-y-3 overflow-auto rounded-2xl border border-hairline/50 bg-panel p-5 text-[13px] text-ink shadow-2xl">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold">{t("agy.title")}</h2>
        <button type="button" className={button} aria-label={t("common.close")} onClick={onClose}><X size={16} /></button>
      </div>
      {!view && !error && <p role="status">{t("activity.panel.loading")}</p>}
      {error && <>
        <p role="alert" className="text-danger">{t(error)}</p>
        <button type="button" className={button} onClick={() => void run({ action: "inspect" })}>{t("common.checkAgain")}</button>
      </>}
      {view?.status === "ready" && <>
        <p className="text-ink-secondary">{t("agy.explain")}</p>
        {view.text && <p dir="auto" className="max-h-52 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-inset p-3">{view.text}</p>}
        {view.files.length > 0 && <div className="space-y-1.5">
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" className="accent-accent" checked={share} disabled={busy} onChange={event => setShare(event.target.checked)} />
            {t("agy.share")}
          </label>
          <ul className="max-h-32 overflow-auto ps-6 text-ink-secondary">
            {view.files.map((name, index) => <li key={index} className="break-words"><bdi>{name}</bdi></li>)}
          </ul>
        </div>}
        {view.canAsk === true && <label className="block space-y-1.5">
          <span className="font-medium">{t("agy.question")}</span>
          <textarea dir="auto" rows={3} maxLength={AGY_QUESTION_LIMIT} value={question} disabled={busy}
            aria-invalid={invalidQuestion} onChange={event => setQuestion(event.target.value)}
            className="block w-full resize-y rounded-lg border border-hairline bg-inset px-3 py-2 focus:border-accent focus:outline-none" />
          {invalidQuestion ? <span role="alert" className="block text-danger">{t("agy.invalidQuestion")}</span> :
            <span className="block text-ink-secondary">{t("agy.questionHint")}</span>}
        </label>}
        <div className="flex justify-end gap-2">
          <button type="button" className={button} onClick={onClose}>{t("common.close")}</button>
          <button type="button" className={primary} disabled={busy || invalidQuestion || (!view.text.trim() && !share)}
            onClick={() => {
              const scope = { revision: view.revision, shareAttachments: share };
              void run(ask ? { ...scope, action: "ask", question } : { ...scope, action: "summarize" });
            }}>{t("agy.submit")}</button>
        </div>
      </>}
      {job && <>
        <p role="status">{label(job)}</p>
        <div className="flex flex-wrap justify-end gap-2">
          {job.pending && !job.stopping && !["completed", "imported", "partial"].includes(job.status) &&
            <button type="button" className={button + " text-danger"} disabled={busy}
              onClick={() => void run({ action: "cancel", id: job.id })}>{t("chat.stop")}</button>}
          {job.pending && job.recoverable && <button type="button" className={primary} disabled={busy}
            onClick={() => void run({ action: "recover", id: job.id })}>{t("agy.recover")}</button>}
          <button type="button" className={button} onClick={onClose}>{t("common.close")}</button>
        </div>
      </>}
    </div>
  </div>, document.body);
}
