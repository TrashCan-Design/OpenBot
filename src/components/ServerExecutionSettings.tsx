import { useEffect, useRef, useState } from "react";
import type { ExecutionPolicy, ExecutionStatus, ExecutionStep } from "../../shared/execution-policy";
import { accessRefused } from "@/lib/admin-scope";
import { activeLocale, t } from "@/lib/i18n";
import { api, useStore } from "@/state/store";
import { LimitFields, useExecutionStatus, validLimits } from "./ExecutionLimits";
import { DesktopActions, ExecutionHistoryPanel } from "./ExecutionHistory";
import { OwnerFileReviews } from "./OwnerFileReviews";
import { OwnerDevices } from "./OwnerDevices";
import { Card, Switch } from "./SettingsPrimitives";

const action = "cursor-pointer rounded-lg px-3 py-2 text-[13px] font-medium disabled:cursor-not-allowed disabled:opacity-50";

export function ServerExecutionSettings() {
  const { state } = useStore();
  const initial = useExecutionStatus(state.config?.serverExecution === true);
  return initial && <ExecutionCard initial={initial} />;
}

function StepDetails({ step }: { step: ExecutionStep }) {
  const state = {
    queued: "task.queued", paused: "automations.status.paused", blocked: "execution.step.blocked",
    approval: "approval.pending", running: "inspector.run.running", uncertain: "execution.step.uncertain",
    offlineRequired: "execution.step.offlineRequired",
  } as const;
  const executor = { main: "Main", second: "Second", laptop: t("execution.step.laptop"), unknown: "" };
  const time = (at: number) => new Date(at).toLocaleString(activeLocale(), { dateStyle: "medium", timeStyle: "short" });
  return (
    <div className="min-w-0 text-[12px] leading-5">
      <div className="font-medium text-ink">
        {[step.kind === "agy" ? "AGY" : t(`execution.step.${step.kind}`), executor[step.executor], t(state[step.state])].filter(Boolean).join(" · ")}
      </div>
      <div className="text-ink-secondary">
        {[step.started ? t("execution.step.started", { time: time(step.started) }) : "",
          step.deadline ? t("ownerDevices.expires", { time: time(step.deadline) }) : ""].filter(Boolean).join(" · ")}
      </div>
      <DesktopActions actions={step.desktopActions} />
    </div>
  );
}

function ExecutionCard({ initial }: { initial: ExecutionStatus }) {
  const [status, setStatus] = useState<ExecutionStatus | null>(initial);
  const [draft, setDraft] = useState<ExecutionPolicy>();
  const [verified, setVerified] = useState<string>();
  const [remaining, setRemaining] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const locked = useRef(false);
  useEffect(() => {
    if (!status || draft || verified || pending || error ||
        !(status.active || status.queued || status.uncertain.length || status.steps?.length)) return;
    const controller = new AbortController();
    const { signal } = controller;
    let refreshing = false;
    const refresh = async () => {
      if (document.hidden || refreshing || locked.current) return;
      refreshing = true;
      try {
        const next = await api<ExecutionStatus>("/api/execution", { signal });
        if (!signal.aborted && !locked.current) setStatus(current => current && next);
      } catch (cause) {
        if (signal.aborted || locked.current) return;
        if (accessRefused(cause)) setStatus(null);
        else setError(true);
      } finally {
        refreshing = false;
      }
    };
    const timer = setInterval(refresh, 10_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      controller.abort();
    };
  }, [status, draft, verified, pending, error]);
  if (!status) return null;
  const policy = draft ?? status.policy;
  const laptop = status.laptop;
  const steps = status.steps?.filter(step => step.state !== "uncertain");
  const recovery = new Map(status.steps?.filter(step => step.state === "uncertain").map(step => [step.id, step]));
  const subtitle = laptop && laptop.state !== "ready" ? t(`execution.laptop.${laptop.state}`) : t(`execution.primary.${status.primary}`);
  const edit = (patch: Partial<ExecutionPolicy>) => {
    setSaved(false);
    setDraft({ ...policy, ...patch });
    setRemaining("");
    setVerified(undefined);
  };

  const request = async (operation: "refresh" | "save" | "release", id?: string, skipInterruptedStep?: true, remainingWork?: string) => {
    if (locked.current || (operation === "release" && (!id || id !== verified || !status.uncertain.includes(id)))) return;
    locked.current = true;
    setPending(true);
    setVerified(undefined);
    setSaved(false);
    try {
      const next = operation === "release"
        ? await api<ExecutionStatus>("/api/execution/reconcile", { method: "POST", body: JSON.stringify({ id, confirmedStopped: true, skipInterruptedStep, remainingWork }) })
        : await api<ExecutionStatus>("/api/execution", operation === "save"
          ? { method: "PUT", body: JSON.stringify({ revision: status.revision, policy }) }
          : undefined);
      setStatus(current => current && next);
      setDraft(undefined);
      setError(false);
      setSaved(operation === "save");
    } catch (cause) {
      if (accessRefused(cause)) setStatus(null);
      else setError(true);
    } finally {
      locked.current = false;
      setPending(false);
    }
  };

  return (
    <Card title={t("execution.title")} subtitle={subtitle}>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-ink-secondary" aria-live="polite">
        <span>{t("execution.status", { active: Math.max(laptop?.active ?? 0, Number(status.active)), queued: status.queued })}</span>
        <button type="button" disabled={pending || (!!draft && !error)} className={action + " bg-inset text-ink"}
          onClick={() => void request("refresh")}>{t("workspaces.refresh")}</button>
      </div>
      {!!steps?.length && (
        <ol className="mt-2 max-h-60 divide-y divide-hairline/50 overflow-y-auto">
          {steps.map(step => (
            <li key={step.id} className="flex items-baseline justify-between gap-3 py-2">
              <StepDetails step={step} />
              <code className="text-[11px] text-ink-secondary" title={step.id}>{step.id.slice(0, 8)}</code>
            </li>
          ))}
        </ol>
      )}
      <ExecutionHistoryPanel onRefused={() => setStatus(null)} />
      {error && <p role="alert" className="mt-2 text-[12px] text-danger">{t("execution.error")}</p>}
      <fieldset disabled={pending || error} className="mt-3 flex min-w-0 flex-col gap-3">
        {(["paused", "agyEnabled"] as const).map(key => (
          <label key={key} className="flex items-center justify-between gap-3 text-[13px] text-ink">
            {t(`execution.${key}`)}
            <Switch checked={policy[key]} aria-label={t(`execution.${key}`)} onClick={() => edit({ [key]: !policy[key] })} />
          </label>
        ))}
        <LimitFields limits={policy} onChange={(key, value) => edit({ [key]: value })} />
        <div className="flex items-center gap-2">
          <button type="button" className={action + " bg-accent text-white"} disabled={!draft || !validLimits(policy)}
            onClick={() => void request("save")}>{t("common.save")}</button>
          {draft && <button type="button" className={action + " text-ink"} onClick={() => setDraft(undefined)}>{t("common.cancel")}</button>}
          {saved && <span role="status" className="text-[12px] text-ink-secondary">{t("common.saved")}</span>}
        </div>
        {status.uncertain.map(id => (
          <div key={id} className="space-y-2 rounded-lg border border-hairline/50 p-3 text-[12px] text-ink">
            {recovery.has(id) && <StepDetails step={recovery.get(id)!} />}
            <code className="block break-all">{id}</code>
            <label className="flex items-center gap-2">
              <input type="checkbox" disabled={!!draft} checked={verified === id} className="accent-accent"
                onChange={event => { setRemaining(""); setVerified(event.target.checked ? id : undefined); }} />
              {t("execution.confirmStopped")}
            </label>
            <button type="button" className={action + " bg-inset"} disabled={verified !== id || !!draft}
              onClick={() => void request("release", id)}>{t("execution.release")}</button>
            {recovery.get(id)?.recoverableTurn && verified === id && <>
              <textarea aria-label={t("execution.remainingWork")} placeholder={t("execution.remainingWork")} maxLength={2000}
                className="w-full rounded border border-hairline/40 bg-inset p-2" value={remaining} onChange={e => setRemaining(e.target.value)} />
              <button type="button" className={action + " bg-inset"} disabled={!remaining.trim() || !!draft}
                onClick={() => void request("release", id, undefined, remaining.trim())}>{t("execution.continueRemaining")}</button>
            </>}
            {recovery.get(id)?.teamReview && <button type="button" className={action + " bg-inset"} disabled={verified !== id || !!draft}
              onClick={() => void request("release", id, true)}>{t("execution.skipInterrupted")}</button>}
          </div>
        ))}
      </fieldset>
      <OwnerDevices />
      <OwnerFileReviews />
    </Card>
  );
}
