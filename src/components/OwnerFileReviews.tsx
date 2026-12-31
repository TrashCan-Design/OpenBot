import { useEffect, useRef, useState } from "react";
import {
  OWNER_FILE_REVIEWS_PATH, type OwnerFileInspection, type OwnerFileReview, type OwnerFileReviewRequest,
} from "../../shared/owner-file-reviews";
import { activeLocale, t } from "@/lib/i18n";
import { api } from "@/state/store";

const button = "cursor-pointer rounded-lg bg-inset px-3 py-2 text-[13px] font-medium text-ink disabled:cursor-not-allowed disabled:opacity-50";

export function OwnerFileReviews() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<OwnerFileReview[]>([]);
  const [inspection, setInspection] = useState<OwnerFileInspection>();
  const [stopped, setStopped] = useState(false);
  const [checkedBackup, setCheckedBackup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<"error" | "reviewed">();
  const current = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => current.current?.abort(), []);

  const reset = () => {
    setInspection(undefined);
    setMessage(undefined);
    setStopped(false);
    setCheckedBackup(false);
    setItems([]);
  };
  async function send(input: OwnerFileReviewRequest) {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    reset();
    setBusy(true);
    try {
      const result = await api<{ items: OwnerFileReview[] } | OwnerFileInspection | { status: "reviewed" }>(OWNER_FILE_REVIEWS_PATH, {
        method: "POST", body: JSON.stringify(input), signal: controller.signal, cache: "no-store", timeoutMs: 60_000,
      });
      if (controller.signal.aborted) return;
      if (input.action === "list" && "items" in result && Array.isArray(result.items)) setItems(result.items);
      else if (input.action === "inspect" && "revision" in result && result.id === input.id && result.kind === input.kind &&
          result.revision && /^[a-f0-9]{64}$/.test(result.sha256)) setInspection(result);
      else if (input.action === "release" && "status" in result && result.status === "reviewed") setMessage("reviewed");
      else throw new Error();
    } catch {
      if (!controller.signal.aborted) setMessage("error");
    } finally {
      if (current.current === controller) {
        current.current = undefined;
        setBusy(false);
      }
    }
  }
  return <section className="mt-4 space-y-3 border-t border-hairline/60 pt-3 text-[13px] text-ink">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <button type="button" className={button} aria-expanded={open} onClick={() => {
        setOpen(!open);
        if (!open) void send({ action: "list" });
        else {
          current.current?.abort();
          current.current = undefined;
          setBusy(false);
          reset();
        }
      }}>{t("fileReview.title")}</button>
      {open && <button type="button" className={button} disabled={busy}
        onClick={() => void send({ action: "list" })}>{t("workspaces.refresh")}</button>}
    </div>
    {open && (busy ? <p role="status">{t("activity.panel.loading")}</p> :
      message === "error" ? <p role="alert" className="text-danger">{t("fileReview.error")}</p> :
      message === "reviewed" ? <p role="status">{t("fileReview.reviewed")}</p> :
      inspection ? <div className="space-y-3">
        <Destination item={inspection} />
        <p className="break-all text-ink-secondary">SHA-256 <code>{inspection.sha256}</code></p>
        <p>{t("fileReview.instructions")}</p>
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={stopped} className="mt-1 accent-accent" onChange={event => setStopped(event.target.checked)} />
          {t("fileReview.stopped")}
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={checkedBackup} className="mt-1 accent-accent" onChange={event => setCheckedBackup(event.target.checked)} />
          {t("fileReview.checked")}
        </label>
        <button type="button" className={button} disabled={!stopped || !checkedBackup} onClick={() => void send({
          action: "release", kind: inspection.kind, id: inspection.id, revision: inspection.revision, stopped: true, checkedBackup: true,
        })}>{t("fileReview.release")}</button>
      </div> :
      items.length ? <ul className="divide-y divide-hairline/50">
        {items.map(item => <li className="space-y-2 py-2" key={item.kind + item.id}>
          <Destination item={item} />
          <button type="button" className={button} onClick={() => void send({
            action: "inspect", id: item.id, kind: item.kind,
          })}>{t("fileReview.inspect")}</button>
        </li>)}
      </ul> : <p>{t("fileReview.empty")}</p>)}
  </section>;
}

function Destination({ item }: { item: OwnerFileReview }) {
  return <div className="break-all">
    <p><bdi>{item.computer}</bdi> · <bdi>{item.folder}</bdi> · <bdi>{item.path}</bdi></p>
    <p className="text-ink-secondary">{item.kind === "agy" ? "AGY" : t("fileReview.edit")} · {new Date(item.startedAt).toLocaleString(activeLocale())}</p>
  </div>;
}
