import { useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { useBotEditor } from "./BotEditorContext";

type Preview = { name: string; text: string; warnings: string[]; revision: string };
type RecoveryRequest = { action: "scan" } | { action: "preview"; name: string } | { action: "recover"; name: string; revision: string };

export function SkillRecovery({ botId, refresh }: { botId: string; refresh: (cancelled?: () => boolean) => Promise<void> }) {
  const owner = useOwnerOrAdmin();
  const { request, draft } = useBotEditor();
  const [names, setNames] = useState<string[]>();
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), [botId]);

  if (!owner || draft) return null;
  const reset = () => {
    setNames(undefined);
    setPreview(undefined);
    setFailed(false);
  };
  const run = async (body: RecoveryRequest) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setFailed(false);
    try {
      const path = `/api/bots/${encodeURIComponent(botId)}/skill-recovery`;
      const options = { method: "POST", body: JSON.stringify(body), signal: controller.signal };
      if (body.action === "scan") {
        const result = await request<{ names: string[] }>(path, options);
        if (!Array.isArray(result.names)) throw new Error("Missing skill list");
        setNames(result.names);
      } else if (body.action === "preview") {
        const result = await request<Preview>(path, options);
        if (result.name !== body.name || !result.text || !result.revision || !Array.isArray(result.warnings)) throw new Error("Incomplete preview");
        setPreview(result);
      } else {
        const result = await request<{ recovered: string }>(path, options);
        if (controller.signal.aborted) return;
        if (result.recovered !== body.name) throw new Error("Unconfirmed recovery");
        reset();
        await refresh(() => controller.signal.aborted);
      }
    } catch {
      reset();
      setFailed(true);
    } finally {
      pending.current = null;
      setBusy(false);
    }
  };

  const action = "text-[13px] font-medium text-accent hover:underline disabled:opacity-50";
  return (
    <section className="flex flex-col items-start gap-2 px-3 py-2 text-[13px] text-ink-secondary">
      {!names && <button type="button" className={action} disabled={busy} onClick={() => void run({ action: "scan" })}>{t("skills.recovery.scan")}</button>}
      {names && !preview && (names.length ? names.map((name) => (
        <button key={name} type="button" className={action} disabled={busy} onClick={() => void run({ action: "preview", name })}>
          {t("skills.recovery.preview", { name })}
        </button>
      )) : <p>{t("skills.recovery.empty")}</p>)}
      {preview && (
        <>
          <p>{t("skills.recovery.review")}</p>
          {preview.warnings.map((warning) => <p key={warning} className="text-warning">{warning}</p>)}
          <pre tabIndex={0} className="max-h-64 w-full overflow-auto whitespace-pre-wrap break-words rounded-lg bg-inset p-3 font-mono text-[12px] text-ink">{preview.text}</pre>
          <button type="button" className={action} disabled={busy} onClick={() => void run({ action: "recover", name: preview.name, revision: preview.revision })}>
            {t("skills.recovery.recover", { name: preview.name })}
          </button>
        </>
      )}
      {names && <button type="button" className={action} disabled={busy} onClick={reset}>{t("common.cancel")}</button>}
      {busy && <p role="status">{t("skills.loading")}</p>}
      {failed && <p role="alert" className="text-warning">{t("skills.recovery.failed")}</p>}
    </section>
  );
}
