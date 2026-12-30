import { useEffect, useRef, useState } from "react";
import { validBranchTarget, type BranchCheck, type BranchTarget } from "../../shared/execution-policy";
import { accessRefused } from "@/lib/admin-scope";
import { activeLocale, t } from "@/lib/i18n";
import { api } from "@/state/store";

function outcome(item: BranchCheck) {
  return t(item.observed === null ? "execution.git.unknown"
    : item.observed === item.expected ? "execution.git.match" : "execution.git.different");
}

function validCheck(item: BranchCheck) {
  return !!item && typeof item.repository === "string" && typeof item.branch === "string" && typeof item.expected === "string" &&
    validBranchTarget(item) && Number.isSafeInteger(item.checkedAt) && item.checkedAt > 0 && item.checkedAt <= 8.64e15 &&
    (item.observed === null || (typeof item.observed === "string" && /^[a-f0-9]{40}$/.test(item.observed)));
}

type Props = { id: string; initial: BranchCheck[]; onRefused: () => void };
const validChecks = (checks: BranchCheck[]) => Array.isArray(checks) && checks.length <= 5 && checks.every(validCheck);

export function BranchChecks(props: Props) {
  if (!validChecks(props.initial)) {
    return <p role="alert" className="text-danger">{t("execution.git.error")}</p>;
  }
  return <BranchForm {...props} />;
}

function BranchForm({ id, initial, onRefused }: Props) {
  const [checks, setChecks] = useState(initial);
  const [open, setOpen] = useState(false);
  const [repository, setRepository] = useState(initial[0]?.repository ?? "");
  const [branch, setBranch] = useState(initial[0]?.branch ?? "");
  const [expected, setExpected] = useState(initial[0]?.expected ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const current = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => current.current?.abort(), []);
  const target: BranchTarget = { repository: repository.trim(), branch: branch.trim(), expected: expected.trim().toLowerCase() };
  const valid = validBranchTarget(target);

  const check = async () => {
    if (!valid || current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setError(false);
    try {
      const result = await api<{ branchChecks: BranchCheck[] }>("/api/execution/history", {
        method: "POST", body: JSON.stringify({ action: "checkGitHubBranch", confirmed: true, id, ...target }),
        signal: controller.signal, cache: "no-store", timeoutMs: 15_000,
      });
      const latest = result.branchChecks?.[0];
      if (!validChecks(result.branchChecks) || !latest || latest.repository !== target.repository ||
          latest.branch !== target.branch || latest.expected !== target.expected) throw new Error();
      if (!controller.signal.aborted) setChecks(result.branchChecks);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (accessRefused(cause)) onRefused();
      else setError(true);
    } finally {
      current.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  const input = "block w-full min-w-0 rounded-md border border-hairline bg-inset px-2 py-1 font-mono text-ink";
  return <div className="mt-1 min-w-0 [overflow-wrap:anywhere]">
    <button type="button" className="cursor-pointer text-left font-medium text-ink underline underline-offset-2" aria-expanded={open}
      onClick={() => setOpen(!open)}>{t("execution.git.title")}</button>
    {!open && !busy && !error && checks[0] && <p>{checks[0].repository} · {checks[0].branch} · {outcome(checks[0])}
      {" · "}{new Date(checks[0].checkedAt).toLocaleString(activeLocale())}</p>}
    {open && <>
      <p className="my-1">{t("execution.git.notice")}</p>
      <fieldset disabled={busy} className="min-w-0 space-y-1">
        <label className="block">{t("execution.git.repository")}
          <input className={input} value={repository} placeholder="owner/repository" autoComplete="off" autoCapitalize="none" spellCheck={false}
            onChange={e => setRepository(e.target.value)} />
        </label>
        <label className="block">{t("execution.git.branch")}
          <input className={input} value={branch} placeholder="main" autoComplete="off" autoCapitalize="none" spellCheck={false}
            onChange={e => setBranch(e.target.value)} />
        </label>
        <label className="block">{t("execution.git.expected")}
          <input className={input} value={expected} autoComplete="off" autoCapitalize="none" spellCheck={false}
            onChange={e => setExpected(e.target.value)} />
        </label>
        <button type="button" className="cursor-pointer rounded-md bg-inset px-3 py-1 font-medium text-ink disabled:opacity-50"
          disabled={!valid || busy} onClick={() => void check()}>{t("execution.git.check")}</button>
        {!valid && repository && branch && expected && <p>{t("execution.git.invalid")}</p>}
      </fieldset>
    </>}
    {busy && <p role="status">{t("history.loading")}</p>}
    {error && <p role="alert" className="text-danger">{t("execution.git.error")}</p>}
    {open && <ol aria-live="polite" className="divide-y divide-hairline/50">
      {checks.map((item, index) => <li key={index} className="py-2">
        <div className="font-medium text-ink">{outcome(item)}</div>
        <div>{new Date(item.checkedAt).toLocaleString(activeLocale())}</div>
        <code>{item.repository} · {item.branch}</code>
        <div>{t("execution.git.wanted")} <code>{item.expected}</code></div>
        {item.observed && <div>{t("execution.git.observed")} <code>{item.observed}</code></div>}
      </li>)}
    </ol>}
  </div>;
}
