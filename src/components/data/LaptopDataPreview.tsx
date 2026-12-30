import { useEffect, useRef, useState } from "react";
import { Laptop } from "lucide-react";
import { dataPreviewResult, type DataPreviewResult } from "../../../shared/data-preview";
import { DATA_ROUTES } from "../../../shared/data-surface";
import { api } from "@/state/store";
import { t } from "@/lib/i18n";

interface Choice { target: string; label: string }

export function LaptopDataPreview({ botId, choices, connected }: { botId: string; choices: Choice[]; connected: boolean }) {
  const [selected, setSelected] = useState<Choice | null>(null);
  const [table, setTable] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<DataPreviewResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  const close = () => {
    pending.current?.abort();
    pending.current = null;
    setSelected(null);
    setTable(null);
    setResult(null);
    setError(null);
    setLoading(false);
  };
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    const modal = dialog.current;
    const opener = trigger.current;
    if (!selected || !modal) return;
    modal.showModal();
    return () => {
      modal.close();
      if (opener?.isConnected) opener.focus();
    };
  }, [selected]);
  useEffect(() => {
    if (selected && (!connected || !choices.some(choice => choice.target === selected.target))) close();
  }, [connected, choices, selected]);

  const load = async (choice: Choice, nextTable: string | null, nextOffset = 0) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setSelected(choice);
    setTable(nextTable);
    setOffset(nextOffset);
    setResult(null);
    setError(null);
    setLoading(true);
    try {
      const response = await api<unknown>(DATA_ROUTES.laptopPreview(botId), {
        method: "POST", signal: controller.signal,
        body: JSON.stringify({ botId, target: choice.target, ...(nextTable ? { table: nextTable, offset: nextOffset } : {}) }),
      });
      if (pending.current === controller && !controller.signal.aborted) setResult(dataPreviewResult.parse(response));
    } catch (cause) {
      if (pending.current === controller && !controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (pending.current === controller) { pending.current = null; setLoading(false); }
    }
  };

  if (!choices.length || !connected || (selected && !choices.some(choice => choice.target === selected.target))) return null;
  return <>
    <details data-testid="laptop-data-choices">
      <summary ref={trigger} role="button" aria-label={t("data.laptopPreview")} title={t("data.laptopPreview")}
        className="flex cursor-pointer list-none items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] text-ink-secondary hover:bg-inset hover:text-ink">
        <Laptop size={14} aria-hidden="true" /><span className="hidden @min-[640px]/data:inline">{t("data.laptopPreview")}</span>
      </summary>
      <div role="menu" className="absolute right-2 bottom-full z-30 mb-1 max-h-[min(20rem,calc(100cqh-3rem))] w-72 max-w-[calc(100%-1rem)] overflow-y-auto rounded-xl border border-hairline/50 bg-menu p-1.5 shadow-xl">
        {choices.map(choice => <button key={choice.target} type="button" role="menuitem" className="block w-full rounded-lg px-2 py-1.5 text-left text-[12px] break-words hover:bg-inset"
          onClick={event => { event.currentTarget.closest("details")?.removeAttribute("open"); void load(choice, null); }}>{choice.label}</button>)}
      </div>
    </details>
    {selected && <dialog ref={dialog} role="dialog" aria-modal="true" aria-label={t("data.laptopPreview")} data-testid="laptop-data-preview"
      onCancel={close} onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }}
      className="fixed inset-0 m-0 flex h-dvh max-h-none w-dvw max-w-none flex-col gap-3 overflow-hidden border-0 bg-card p-4 text-ink shadow-xl">
      <div className="flex items-center justify-between gap-3">
        <strong className="truncate text-[14px]">{selected.label}</strong>
        <button type="button" autoFocus onClick={close} className="rounded-lg px-2 py-1 text-[12px] hover:bg-inset">{t("common.close")}</button>
      </div>
      {loading && <p role="status" className="text-[12px]">{t("data.loading")}</p>}
      {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
      {result && <div className="flex min-h-0 flex-1 gap-3 overflow-hidden">
        <nav aria-label={t("data.sources.label")} className="w-48 shrink-0 overflow-y-auto border-r border-hairline/50 pr-2">
          {result.tables.map(item => <button key={item.name} type="button" aria-current={table === item.name ? "true" : undefined}
            className="block w-full truncate rounded-lg px-2 py-1.5 text-left text-[12px] hover:bg-inset"
            onClick={() => void load(selected, item.name)}>{item.name}</button>)}
        </nav>
        <div className="min-w-0 flex-1 overflow-auto">
          {result.page && <>
            <table className="min-w-full border-collapse text-left text-[12px]"><thead><tr>
              {result.page.columns.map(column => <th key={column.name} className="whitespace-nowrap border-b border-hairline/50 px-2 py-1">{column.name}</th>)}
            </tr></thead><tbody>{result.page.rows.map((row, index) => <tr key={offset + index}>
              {row.map((cell, column) => <td key={column} className="max-w-80 truncate border-b border-hairline/30 px-2 py-1">{cell === null ? "" : String(cell)}</td>)}
            </tr>)}</tbody></table>
            <div className="flex items-center gap-2 py-2 text-[12px]">
              <span>{t("data.sources.rows", { count: result.page.rowCount })}</span>
              <button type="button" disabled={offset === 0} onClick={() => void load(selected, table, Math.max(0, offset - 20))}>{t("data.laptopPrevious")}</button>
              <button type="button" disabled={offset + result.page.rows.length >= result.page.rowCount} onClick={() => void load(selected, table, offset + 20)}>{t("data.laptopNext")}</button>
            </div>
          </>}
        </div>
      </div>}
    </dialog>}
  </>;
}
