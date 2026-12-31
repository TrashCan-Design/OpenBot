import { useState } from "react";
import type { DesktopAction, ExecutionHistory, ExecutionHistoryEntry } from "../../shared/execution-policy";
import { accessRefused } from "@/lib/admin-scope";
import { activeLocale, t } from "@/lib/i18n";
import { api } from "@/state/store";
import { EffectChecks } from "./EffectChecks";
import { BranchChecks } from "./BranchChecks";

const state = {
  queued: "task.queued", parked: "task.waiting", running: "inspector.run.running", uncertain: "execution.step.uncertain",
  expired: "chat.callRecord.expired", completed: "toolDetail.completed", failed: "toolDetail.failed", cancelled: "approval.status.cancelled",
} as const;

export function DesktopActions({ actions }: { actions?: DesktopAction[] }) {
  if (!actions?.length) return null;
  const time = (at: number) => new Date(at).toLocaleString(activeLocale(), { dateStyle: "medium", timeStyle: "short" });
  return (
    <ol className="mt-1 space-y-1 text-ink-secondary">
      {actions.map(({ operation, tool, authorizedAt, result }) => (
        <li key={operation} className="break-words">
          <code>VPS · {tool}</code> · {time(authorizedAt)} · <span className={result === "unverified" ? "font-medium text-ink" : undefined}>
            {t(`toolDetail.${result}`)}
          </span>
        </li>
      ))}
    </ol>
  );
}

function Entry({ entry, onRefused }: { entry: ExecutionHistoryEntry; onRefused: () => void }) {
  const { id, executor, kind, handoff, ready, started, ended } = entry;
  const machine = { main: "Main", second: "Second", laptop: t("execution.step.laptop"), unknown: "" };
  const time = (at: number) => new Date(at).toLocaleString(activeLocale());
  const identifier = (value: string) => <code title={value}>{value.slice(0, 8)}</code>;
  return (
    <li className="py-2 text-[12px] leading-5 text-ink-secondary">
      <div className="font-medium text-ink">
        {[kind === "agy" ? "AGY" : t(`execution.step.${kind}`), machine[executor], t(state[entry.state])].filter(Boolean).join(" · ")}
        {" · "}{identifier(id)}
      </div>
      <div>{t("task.queued")} {time(ready)}</div>
      {started !== undefined && <div>{t("execution.step.started", { time: time(started) })}</div>}
      {ended !== undefined && <div>{t(state[entry.state])} {time(ended)}</div>}
      {handoff && <div>
        {identifier(handoff.root)}
        {handoff.parent && handoff.parent !== handoff.root && <> → {identifier(handoff.parent)}</>}
        {handoff.assignment !== handoff.root && <> → {identifier(handoff.assignment)}</>}
        {" · #"}{handoff.attempt}
        {handoff.activeMs !== undefined && <> · {handoff.activeMs.toLocaleString(activeLocale())} ms</>}
      </div>}
      <DesktopActions actions={entry.desktopActions} />
      {entry.effectChecks && started !== undefined &&
        <EffectChecks id={id} started={started} initial={entry.effectChecks} kinds={entry.receiptKinds} onRefused={onRefused} />}
      {entry.branchChecks && <BranchChecks id={id} initial={entry.branchChecks} onRefused={onRefused} />}
    </li>
  );
}

export function ExecutionHistoryPanel({ onRefused }: { onRefused: () => void }) {
  const [history, setHistory] = useState<ExecutionHistory>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const load = async (before?: number) => {
    if (pending) return;
    setPending(true);
    setError(false);
    try {
      const page = await api<ExecutionHistory>("/api/execution/history" + (before ? "?before=" + before : ""));
      setHistory({ ...page, entries: [...(before && history ? history.entries : []), ...page.entries] });
    } catch (cause) {
      if (accessRefused(cause)) onRefused();
      setHistory(undefined);
      setError(true);
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="mt-2 text-[13px]">
      <button type="button" className="cursor-pointer text-ink" aria-expanded={!!history} disabled={pending}
        onClick={() => history ? setHistory(undefined) : void load()}>{t("botPanel.page.history")}</button>
      {error && <p role="alert" className="text-danger">{t("execution.error")}</p>}
      {pending && <span role="status"> {t("history.loading")}</span>}
      {history && <div className="max-h-72 overflow-y-auto">
        {!history.entries.length && <p>{t("history.empty")}</p>}
        <ol className="divide-y divide-hairline/50">
          {history.entries.map(entry => <Entry key={entry.id} entry={entry} onRefused={onRefused} />)}
        </ol>
        {history.before && <button type="button" className="cursor-pointer py-2 text-ink" disabled={pending}
          onClick={() => void load(history.before)}>{t("chat.more")}</button>}
      </div>}
    </div>
  );
}
