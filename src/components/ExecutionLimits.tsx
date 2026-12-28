import { useEffect, useState } from "react";
import {
  EXECUTION_LIMITS, validExecutionLimit, type ExecutionLimits, type ExecutionStatus, type RoutineExecution,
} from "../../shared/execution-policy";
import { t } from "@/lib/i18n";
import { durationLabel } from "@/lib/schedule-label";
import { readSessionState } from "@/lib/session";
import { api } from "@/state/store";
import { Select } from "./Select";

type Field = keyof ExecutionLimits;
const serverFields = Object.keys(EXECUTION_LIMITS) as Field[];
const routineFields = ["queueMinutes", "approvalMinutes", "graceMinutes", "retentionMinutes"] as const;

export function useExecutionStatus(enabled: boolean) {
  const [status, setStatus] = useState<ExecutionStatus | null>(null);
  useEffect(() => {
    setStatus(null);
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    void readSessionState().then(async session => {
      if (signal.aborted || session.kind !== "session" || session.team || session.cloudGuest || !session.scopes.includes("admin")) return;
      const response = await api<ExecutionStatus>("/api/execution", { signal });
      if (!signal.aborted) setStatus(response);
    }).catch(() => {});
    return () => controller.abort();
  }, [enabled]);
  return enabled ? status : null;
}

export function validLimits(limits: Partial<ExecutionLimits>, routine = false) {
  return (routine ? routineFields : serverFields).every(key =>
    (routine && limits[key] === undefined) || validExecutionLimit(key, limits[key]));
}

export function LimitFields({ limits, defaults, onChange }: {
  limits: Partial<ExecutionLimits>;
  defaults?: ExecutionLimits;
  onChange: (key: Field, value: number | undefined) => void;
}) {
  return (
    <fieldset className="mt-3 grid gap-3 sm:grid-cols-2">
      <legend className="mb-2 text-[13px] font-medium text-ink">{t("execution.limits")}</legend>
      {(defaults ? routineFields : serverFields).map(key => {
        const [min, max] = EXECUTION_LIMITS[key];
        const value = limits[key];
        const invalid = !(defaults && value === undefined) && !validExecutionLimit(key, value);
        return (
          <label key={key} className="flex min-w-0 flex-col justify-end gap-1 text-[12px] text-ink">
            <span>{t(`execution.${key}`)} <span className="text-ink-secondary">({min}–{max})</span></span>
            <input type="number" min={min} max={max} step={1} aria-invalid={invalid} required={!defaults}
              className="w-full rounded-lg border border-hairline/50 bg-inset px-3 py-2 text-[13px] text-ink outline-none focus:border-accent aria-invalid:border-danger"
              value={Number.isFinite(value) ? value : ""}
              placeholder={defaults ? t("execution.default", { minutes: defaults[key] }) : undefined}
              onChange={event => onChange(key, defaults && !event.currentTarget.value ? undefined : event.currentTarget.valueAsNumber)} />
          </label>
        );
      })}
    </fieldset>
  );
}

export function useRoutineExecution(enabled: boolean, existing?: RoutineExecution) {
  const status = useExecutionStatus(enabled);
  const [draft, setDraft] = useState<RoutineExecution | undefined>();
  const limits = draft ?? existing ?? {};
  const changes = status && draft && routineFields.some(key => draft[key] !== existing?.[key])
    ? { execution: Object.keys(draft).length ? draft : null } : {};
  return {
    changes,
    valid: !status || validLimits(limits, true),
    defaultLabel: status ? t("execution.default", { minutes: status.policy.executionMinutes }) : enabled ? t("execution.inherit") : undefined,
    controls: status && <LimitFields limits={limits} defaults={status.policy} onChange={(key, value) => {
      if (key === "disconnectMinutes" || key === "executionMinutes") return;
      const next = { ...limits };
      if (value === undefined) delete next[key];
      else next[key] = value;
      setDraft(next);
    }} />,
  };
}

export function RoutineSafetyLimit({ minutes, options, defaultLabel, onChange }: {
  minutes: number | null;
  options: number[];
  defaultLabel?: string;
  onChange: (minutes: number | null) => void;
}) {
  return (
    <label className="flex flex-wrap items-center gap-2 text-[12px] text-ink">
      <span>Stop if still running after</span>
      <Select aria-label="Routine safety limit" value={minutes ?? ""} onChange={event => onChange(event.target.value ? Number(event.target.value) : null)}>
        <option value="">{defaultLabel ?? "No limit"}</option>
        {options.map(value => <option key={value} value={value}>{durationLabel(value)}</option>)}
      </Select>
    </label>
  );
}
