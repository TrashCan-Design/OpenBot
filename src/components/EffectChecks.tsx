import { useEffect, useId, useRef, useState } from "react";
import { z } from "zod";
import { Select } from "./Select";
import { effectChecks, githubTarget, receipt, receiptKind, type EffectCheck, type GitHubTarget, type ReceiptKind } from "../../shared/execution-evidence";
import { accessRefused } from "@/lib/admin-scope";
import { activeLocale, t } from "@/lib/i18n";
import { api } from "@/state/store";

const signedReceipt = z.object({ evidence: receipt, signature: z.string().regex(/^[a-zA-Z0-9_-]{86}$/) }).strict();

function readEnvelope(signed: string, id: string, started: number, kinds: ReceiptKind[]) {
  if (!signed || signed.length > 8192 || new TextEncoder().encode(signed).length > 12000) return;
  try {
    const { evidence } = signedReceipt.parse(JSON.parse(signed));
    if (evidence.step === id && evidence.at >= started && kinds.includes(evidence.kind)) return evidence;
  } catch { return; }
}

const when = (at: number) => new Date(at).toLocaleString(activeLocale());

function Observation({ check }: { check: EffectCheck }) {
  if ("evidence" in check) {
    const item = check.evidence;
    return <>
      <div className="font-medium text-ink">{item.kind} · {item.result} · {item.reference}</div>
      <div>{when(item.at)} · {item.revision}</div>
      {"machine" in item ? <>
        <div>{item.machine} · {item.directory} · {item.operation}</div>
        <div>{t("execution.effects.exit")} {item.exit ?? "—"}</div>
        {item.artifacts.map((file, i) => <div key={i}><code>{file}</code></div>)}
        <div>{item.postcondition}</div>
      </> : <div>{item.destination} · {item.account} → {item.recipient}</div>}
      <div>{t("execution.effects.issuer")} <code>{check.issuer}</code></div>
    </>;
  }
  const { request, state, observed, merge } = check;
  const mismatch = observed !== null && observed !== request.expected;
  return <>
    <div className="font-medium text-ink">{t(`execution.effects.${request.kind}`)} #{request.reference} · {state}</div>
    <div className={mismatch ? "font-medium text-danger" : undefined}>{t(observed === null ? "execution.effects.unknown"
      : mismatch ? "execution.effects.mismatch" : "execution.effects.match")}</div>
    <code>{request.repository} · {request.source} → {request.target}</code>
    <div>{t("execution.git.wanted")} <code>{request.expected}</code></div>
    {observed && <div>{t("execution.git.observed")} <code>{observed}</code></div>}
    {merge && <div>{t("execution.effects.merge")} <code>{merge}</code></div>}
  </>;
}

type Props = { id: string; started: number; initial: EffectCheck[]; kinds?: ReceiptKind[]; onRefused: () => void };
const valid = (id: string, started: number) => effectChecks.refine(items => items.every(item =>
  !("evidence" in item) || (item.evidence.step === id && item.evidence.at >= started && item.evidence.at <= item.checkedAt)));

export function EffectChecks(props: Props) {
  if (!valid(props.id, props.started).safeParse(props.initial).success ||
      !z.array(receiptKind).max(5).optional().safeParse(props.kinds).success) {
    return <p role="alert" className="text-danger">{t("execution.effects.error")}</p>;
  }
  return <EffectForm {...props} />;
}

function EffectForm({ id, started, initial, kinds = [], onRefused }: Props) {
  const kindId = useId();
  const [checks, setChecks] = useState(initial);
  const first = initial[0];
  const latest = first && "request" in first ? first.request : undefined;
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<GitHubTarget["kind"] | "receipt">(latest?.kind ?? "pull");
  const [fields, setFields] = useState({ repository: latest?.repository ?? "", reference: latest?.reference ?? "",
    source: latest?.source ?? "", target: latest?.target ?? "", expected: latest?.expected ?? "" });
  const [signed, setSigned] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const current = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => current.current?.abort(), []);
  const isReceipt = kind === "receipt";
  const target = githubTarget.safeParse({ kind, repository: fields.repository.trim(), reference: fields.reference.trim(),
    source: fields.source.trim(), target: fields.target.trim(), expected: fields.expected.trim().toLowerCase() });
  const evidence = isReceipt && readEnvelope(signed, id, started, kinds);
  const enabled = isReceipt ? !!evidence : target.success;

  async function check() {
    if (current.current || !enabled) return;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setError(false);
    const payload = isReceipt ? { action: "verifyReceipt", signed } : { action: "checkGitHubResult", request: target.data };
    try {
      const response = await api<{ effectChecks: EffectCheck[] }>("/api/execution/history", {
        method: "POST", body: JSON.stringify({ ...payload, id, confirmed: true }),
        signal: controller.signal, cache: "no-store", timeoutMs: 15_000,
      });
      const items = valid(id, started).parse(response.effectChecks);
      const latest = items[0];
      if (!latest || (isReceipt
        ? !("evidence" in latest) || JSON.stringify(latest.evidence) !== JSON.stringify(evidence)
        : !("request" in latest) || JSON.stringify(latest.request) !== JSON.stringify(target.data))) throw new Error();
      if (!controller.signal.aborted) {
        setChecks(items);
        setSigned("");
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (accessRefused(cause)) onRefused();
      else setError(true);
    } finally {
      current.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const input = "block w-full min-w-0 rounded-md border border-hairline bg-inset px-2 py-1 font-mono text-ink";
  const labels = { repository: t("execution.git.repository"), reference: t("execution.effects.reference"),
    source: t("execution.effects.source"), expected: t("execution.git.expected"),
    target: t(kind === "pull" ? "execution.effects.base" : kind === "workflow" ? "execution.effects.path" : "execution.effects.environment") };
  return <div className="mt-1 min-w-0 [overflow-wrap:anywhere]">
    <button type="button" className="cursor-pointer text-left font-medium text-ink underline underline-offset-2" aria-expanded={open}
      onClick={() => { setOpen(!open); setSigned(""); }}>{t("execution.effects.title")}</button>
    {open && <>
      <p><code>{id}</code></p>
      <fieldset disabled={busy} className="min-w-0 space-y-1">
        <div>
          <label className="block" htmlFor={kindId}>{t("execution.effects.kind")}</label>
          <Select id={kindId} className="w-full" size="sm" value={kind} onChange={event => {
            setKind(event.target.value as typeof kind);
            setFields({ ...fields, reference: "", target: "" });
            setSigned("");
            setError(false);
          }}>
            <option value="pull">{t("execution.effects.pull")}</option>
            <option value="deployment">{t("execution.effects.deployment")}</option>
            <option value="workflow">{t("execution.effects.workflow")}</option>
            {!!kinds.length && <option value="receipt">{t("execution.effects.receipt")}</option>}
          </Select>
        </div>
        {isReceipt ? <>
          <p>{t("execution.effects.local")} {kinds.join(", ")}</p>
          <label className="block">{t("execution.effects.receipt")}
            <textarea className={input} value={signed} autoComplete="off" spellCheck={false} rows={4}
              onChange={event => setSigned(event.target.value)} />
          </label>
        </> : <>
          <p>{t("execution.effects.notice")}</p>
          {(["repository", "reference", "source", "target", "expected"] as const).map(key => <label key={key} className="block">
            {labels[key]}<input className={input} value={fields[key]} autoComplete="off" spellCheck={false} autoCapitalize="none"
              onChange={event => setFields({ ...fields, [key]: event.target.value })} />
          </label>)}
        </>}
        <button type="button" className="cursor-pointer rounded-md bg-inset px-3 py-1 font-medium text-ink disabled:opacity-50"
          disabled={!enabled || busy} onClick={() => void check()}>{t(isReceipt ? "execution.effects.verify" : "execution.git.check")}</button>
      </fieldset>
    </>}
    {busy && <p role="status">{t("history.loading")}</p>}
    {error && <p role="alert" className="text-danger">{t("execution.effects.error")}</p>}
    {open && <ol aria-live="polite" className="divide-y divide-hairline/50">
      {checks.map((item, i) => <li key={i} className="py-2"><Observation check={item} /><div>{when(item.checkedAt)}</div></li>)}
    </ol>}
  </div>;
}
