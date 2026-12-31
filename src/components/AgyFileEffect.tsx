import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Select } from "./Select";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { t } from "@/lib/i18n";
import { ApiError, api } from "@/state/api";

type Target = { computerId: string; folderId: string; path: string };
type Choice = { id: string; label: string; computerId: string; folderId: string };
type Preview = { status: "ready"; jobId: string; name: string; content: string; sha256: string;
  baseSha256: string; target: Target; revision: string };
type Outcome = { status: "confirmed" | "uncertain" | "reviewed"; jobId: string };

const hash = /^[a-f0-9]{64}$/;
const action = "/api/agy/file-effects";
const button = "rounded-lg px-3 py-2 text-[13px] font-medium text-ink hover:bg-raised disabled:opacity-50";
const primary = "rounded-lg bg-accent px-3 py-2 text-[13px] font-medium text-white disabled:opacity-50";

export function AgyFileEffect({ jobId, onClose }: { jobId: string; onClose(): void }) {
  const folderId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);
  const submitted = useRef(false);
  const [choices, setChoices] = useState<Choice[]>();
  const [choice, setChoice] = useState("");
  const [path, setPath] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [outcome, setOutcome] = useState<Outcome>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [reviewChanged, setReviewChanged] = useState(false);
  useModalDialog(dialog, onClose);
  const post = <T,>(body: object, signal: AbortSignal) => api<T>(action, {
    method: "POST", body: JSON.stringify({ ...body, jobId }), signal, cache: "no-store", timeoutMs: 60_000,
  });
  const begin = () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(false);
    setReviewChanged(false);
    return controller.signal;
  };
  const finish = (signal: AbortSignal) => {
    if (!signal.aborted) setBusy(false);
  };

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    void (async () => {
      try {
        let prior: Outcome | undefined;
        try {
          prior = await post<Outcome>({ action: "status" }, controller.signal);
        } catch (cause) {
          if (!(cause instanceof ApiError && cause.status === 404)) throw cause;
        }
        if (controller.signal.aborted) return;
        if (prior) {
          if (prior.jobId !== jobId || !["confirmed", "uncertain", "reviewed"].includes(prior.status)) throw new Error("Invalid file action status");
          submitted.current = true;
          setOutcome(prior);
          return;
        }
        const eligible = await post<{ effectReady: boolean }>({ action: "eligibility" }, controller.signal);
        if (!eligible.effectReady) throw new Error("unavailable");
        const list = await api<{ computers: { id: string; name: string; online: boolean; atomicFileReplace: boolean;
          scopes: { folders: { id: string; name: string; write: boolean; fileText: boolean }[] } }[] }>(
          "/api/shared-computers", { signal: controller.signal, cache: "no-store", timeoutMs: 15_000 });
        if (controller.signal.aborted) return;
        const found = list.computers.filter(computer => computer.online && computer.atomicFileReplace).flatMap(computer =>
          computer.scopes.folders.filter(folder => folder.write && folder.fileText).map(folder => ({
            id: `${computer.id}\n${folder.id}`, label: `${computer.name} · ${folder.name}`,
            computerId: computer.id, folderId: folder.id,
          })));
        setChoices(found);
        setChoice(found[0]?.id ?? "");
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally { finish(controller.signal); }
    })();
    return () => { request.current?.abort(); request.current = null; };
  }, [jobId]);

  const inspect = async () => {
    const selected = choices?.find(item => item.id === choice);
    if (!selected || !path.trim() || submitted.current) return;
    const signal = begin();
    try {
      const target = { computerId: selected.computerId, folderId: selected.folderId, path: path.trim() };
      const next = await post<Preview>({ action: "inspect", target }, signal);
      if (signal.aborted) return;
      if (next.status !== "ready" || next.jobId !== jobId || next.target.computerId !== target.computerId ||
          next.target.folderId !== target.folderId || next.target.path !== target.path || !hash.test(next.revision) ||
          !hash.test(next.baseSha256) || !hash.test(next.sha256) || typeof next.content !== "string") throw new Error();
      setPreview(next);
    } catch { if (!signal.aborted) setError(true); }
    finally { finish(signal); }
  };
  const commit = async () => {
    if (!preview || submitted.current || busy) return;
    submitted.current = true;
    const signal = begin();
    try {
      const next = await post<Outcome>({ action: "commit", target: preview.target, baseSha256: preview.baseSha256,
        revision: preview.revision, confirmed: true }, signal);
      if (signal.aborted) return;
      if (next.jobId !== jobId || !["confirmed", "uncertain", "reviewed"].includes(next.status)) throw new Error();
      setOutcome(next);
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof ApiError && (cause.status === 404 || cause.status === 409)) {
        try {
          const saved = await post<Outcome>({ action: "status" }, signal);
          if (signal.aborted) return;
          if (saved.jobId === jobId && ["confirmed", "uncertain", "reviewed"].includes(saved.status)) {
            setOutcome(saved);
            return;
          }
        } catch (statusCause) {
          if (signal.aborted) return;
          if (statusCause instanceof ApiError && statusCause.status === 404) {
            submitted.current = false;
            setPreview(undefined);
            setReviewChanged(cause.status === 409);
            setError(true);
            return;
          }
        }
      }
      setOutcome({ status: "uncertain", jobId });
    } finally { finish(signal); }
  };
  const recover = async () => {
    if (busy || !submitted.current) return;
    const signal = begin();
    try {
      const next = await post<Outcome>({ action: "recover" }, signal);
      if (signal.aborted) return;
      if (next.jobId !== jobId || !["confirmed", "uncertain", "reviewed"].includes(next.status)) throw new Error();
      setOutcome(next);
    } catch { if (!signal.aborted) setOutcome({ status: "uncertain", jobId }); }
    finally { finish(signal); }
  };

  return createPortal(<div data-thread-overlay className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4">
    <div ref={dialog} role="dialog" aria-modal="true" tabIndex={-1} aria-label={t("agy.fileAction")}
      className="max-h-[90dvh] w-full max-w-xl space-y-3 overflow-auto rounded-2xl border border-hairline/50 bg-panel p-5 text-[13px] text-ink shadow-2xl">
      <h2 className="text-[15px] font-semibold">{t("agy.fileAction")}</h2>
      {!choices && !error && !outcome && <p role="status">{t("activity.panel.loading")}</p>}
      {error && <p role="alert" className="text-danger">{t(reviewChanged ? "agy.fileReviewChanged" : "agy.fileUnavailable")}</p>}
      {choices?.length === 0 && <p>{t("agy.fileNoFolder")}</p>}
      {choices && choices.length > 0 && !preview && !submitted.current && <>
        <div className="space-y-1">
          <label className="block" htmlFor={folderId}>{t("agy.fileFolder")}</label>
          <Select id={folderId} className="w-full" value={choice} disabled={busy} onChange={event => setChoice(event.target.value)}>
            {choices.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </Select>
        </div>
        <label className="block space-y-1"><span>{t("agy.filePath")}</span>
          <input value={path} disabled={busy} onChange={event => setPath(event.target.value)}
            className="w-full rounded-lg border border-hairline bg-inset px-3 py-2" placeholder="notes/review.md" />
        </label>
        <button type="button" className={primary} disabled={busy || !path.trim()} onClick={() => void inspect()}>{t("agy.fileInspect")}</button>
      </>}
      {preview && !outcome && <>
        <p>{t("agy.fileReview")}</p>
        <p className="break-all"><bdi>{preview.name}</bdi> → <bdi>{preview.target.path}</bdi></p>
        <p className="break-all text-ink-secondary">{t("agy.fileBaseHash")}: <code>{preview.baseSha256}</code></p>
        <pre className="max-h-[42dvh] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-inset p-3">{preview.content}</pre>
        {!submitted.current && <button type="button" className={primary} disabled={busy} onClick={() => void commit()}>{t("agy.fileCommit")}</button>}
      </>}
      {outcome && <p role="status">{t(outcome.status === "confirmed" ? "agy.fileConfirmed" : outcome.status === "reviewed" ? "fileReview.reviewed" : "agy.fileUncertain")}</p>}
      {outcome?.status === "uncertain" && <button type="button" className={button} disabled={busy} onClick={() => void recover()}>{t("agy.fileRecover")}</button>}
      <div className="flex justify-end"><button type="button" className={button} onClick={onClose}>{t("common.close")}</button></div>
    </div>
  </div>, document.body);
}
