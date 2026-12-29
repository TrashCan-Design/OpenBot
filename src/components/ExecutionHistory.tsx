import { useState } from "react";
import type { ExecutionHistory, ExecutionHistoryEntry } from "../../shared/execution-policy";
import { activeLocale, t } from "@/lib/i18n";
import { api } from "@/state/store";

const state = {
  queued: "task.queued", parked: "task.waiting", running: "inspector.run.running", uncertain: "execution.step.uncertain",
  expired: "chat.callRecord.expired", completed: "toolDetail.completed", failed: "toolDetail.failed", cancelled: "approval.status.cancelled",
} as const;

function Entry({ entry }: { entry: ExecutionHistoryEntry }) {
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
    </li>
  );
}

export function ExecutionHistoryPanel() {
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
    } catch {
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
          {history.entries.map(entry => <Entry key={entry.id} entry={entry} />)}
        </ol>
        {history.before && <button type="button" className="cursor-pointer py-2 text-ink" disabled={pending}
          onClick={() => void load(history.before)}>{t("chat.more")}</button>}
      </div>}
    </div>
  );
}
