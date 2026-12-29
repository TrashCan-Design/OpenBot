import { useRef, useState } from "react";
import type { ExecutionPolicy, ExecutionStatus } from "../../shared/execution-policy";
import { t } from "@/lib/i18n";
import { api, useStore } from "@/state/store";
import { LimitFields, useExecutionStatus, validLimits } from "./ExecutionLimits";
import { OwnerDevices } from "./OwnerDevices";
import { Card, Switch } from "./SettingsPrimitives";

const action = "cursor-pointer rounded-lg px-3 py-2 text-[13px] font-medium disabled:cursor-not-allowed disabled:opacity-50";

export function ServerExecutionSettings() {
  const { state } = useStore();
  const initial = useExecutionStatus(state.config?.serverExecution === true);
  return initial && <ExecutionCard initial={initial} />;
}

function ExecutionCard({ initial }: { initial: ExecutionStatus }) {
  const [status, setStatus] = useState<ExecutionStatus | null>(initial);
  const [draft, setDraft] = useState<ExecutionPolicy>();
  const [verified, setVerified] = useState<string>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const locked = useRef(false);
  if (!status) return null;
  const policy = draft ?? status.policy;
  const laptop = status.laptop;
  const subtitle = laptop && laptop.state !== "ready" ? t(`execution.laptop.${laptop.state}`) : t(`execution.primary.${status.primary}`);
  const edit = (patch: Partial<ExecutionPolicy>) => {
    setSaved(false);
    setDraft({ ...policy, ...patch });
    setVerified(undefined);
  };

  const request = async (operation: "refresh" | "save" | "release", id?: string) => {
    if (locked.current || (operation === "release" && (!id || id !== verified || !status.uncertain.includes(id)))) return;
    locked.current = true;
    setPending(true);
    setVerified(undefined);
    setSaved(false);
    try {
      const next = operation === "release"
        ? await api<ExecutionStatus>("/api/execution/reconcile", { method: "POST", body: JSON.stringify({ id, confirmedStopped: true }) })
        : await api<ExecutionStatus>("/api/execution", operation === "save"
          ? { method: "PUT", body: JSON.stringify({ revision: status.revision, policy }) }
          : undefined);
      setStatus(next);
      setDraft(undefined);
      setError(false);
      setSaved(operation === "save");
    } catch (cause) {
      if (cause && typeof cause === "object" && "status" in cause && (cause.status === 401 || cause.status === 403)) setStatus(null);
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
            <code className="block break-all">{id}</code>
            <label className="flex items-center gap-2">
              <input type="checkbox" disabled={!!draft} checked={verified === id} className="accent-accent"
                onChange={event => setVerified(event.target.checked ? id : undefined)} />
              {t("execution.confirmStopped")}
            </label>
            <button type="button" className={action + " bg-inset"} disabled={verified !== id || !!draft}
              onClick={() => void request("release", id)}>{t("execution.release")}</button>
          </div>
        ))}
      </fieldset>
      <OwnerDevices />
    </Card>
  );
}
