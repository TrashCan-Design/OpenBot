import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ChevronDown, Database, History, Loader2, Maximize2, Minimize2, Pin } from "lucide-react";
import { DATA_ROUTES, type DataCard as DataCardModel, type DataRunRequest } from "../../../shared/data-surface";
import { api, useStore, type Bot } from "@/state/store";
import { t } from "@/lib/i18n";
import { useColorScheme } from "@/lib/color-scheme";
import { SourcesStrip } from "./SourcesStrip";
import { DataCard, RunningStatus } from "./DataCard";
import { DataResultFooter } from "./DataGrid";
import { SqlEditor } from "./SqlEditor";
import { cardsLatestFirst } from "./data-format";
import { LaptopDataPreview } from "./LaptopDataPreview";

const QUERY_MIN_HEIGHT = 128;
const RESULT_MIN_HEIGHT = 180;
const RESIZE_HANDLE_HEIGHT = 6;
const QUERY_RESIZE_STEP = 24;
function queryBounds(panelHeight: number) {
  const max = Math.max(0, Math.floor(panelHeight - Math.min(RESULT_MIN_HEIGHT, panelHeight / 2) - RESIZE_HANDLE_HEIGHT));
  return { min: Math.min(QUERY_MIN_HEIGHT, max), max };
}
const clampHeight = (height: number, bounds: { min: number; max: number }) => Math.max(bounds.min, Math.min(bounds.max, height));
export const LIVE_RUN_DELAY_MS = 50;
const reason = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

export function DataPanel({ bot, requestedCard }: { bot: Bot; requestedCard?: { id: string; requestId: number } }) {
  return <BotDataPanel key={`${bot.id}:${bot.threadId}`} bot={bot} requestedCard={requestedCard} />;
}

function BotDataPanel({ bot, requestedCard }: { bot: Bot; requestedCard?: { id: string; requestId: number } }) {
  const { state, dispatch } = useStore();
  const sheet = state.dataSheets[bot.id];
  const readOnly = state.dataExecutionAvailable?.[bot.id] === false;
  const theme = useColorScheme();
  const [loadError, setLoadError] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [selection, setSelection] = useState<{ cardId: string } | null>(() => requestedCard ? { cardId: requestedCard.id } : null);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const query = useRef<HTMLDivElement>(null);
  const queryId = useId();
  const [panelHeight, setPanelHeight] = useState(0);
  const [queryHeight, setQueryHeight] = useState<number | null>(null);
  const resizeFrom = useRef<{ pointerId: number; y: number; height: number } | null>(null);
  const bounds = queryBounds(panelHeight);
  // Only a live edit is aborted at once (the server keeps the old result); a first run is superseded on the server,
  // never aborted into "failed".
  const liveRequest = useRef<{ controller: AbortController; live: boolean } | null>(null);
  const runTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [creating, setCreating] = useState<{ source: DataCardModel | null; sql: string; id?: string } | null>(null);
  const typed = useRef<string | null>(null);
  const [shown, setShown] = useState({ sql: "", revision: 0 });
  const requested = useRef<string | null | undefined>(undefined);
  const previousConnection = useRef(state.connected);
  const requestKey = requestedCard ? JSON.stringify([requestedCard.id, requestedCard.requestId]) : null;
  useEffect(() => {
    const update = () => setFullscreen(Boolean(panel.current) && document.fullscreenElement === panel.current);
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);
  const toggleFullscreen = async () => {
    if (!panel.current) return;
    try {
      if (document.fullscreenElement === panel.current) await document.exitFullscreen();
      else await panel.current.requestFullscreen();
      setFullscreenError(false);
    } catch { setFullscreenError(true); }
  };

  useEffect(() => {
    const reconnected = previousConnection.current === false && state.connected === true;
    previousConnection.current = state.connected;
    const refresh = reconnected || requested.current === undefined || (requested.current !== requestKey && requestedCard && !sheet?.cards.some((card) => card.id === requestedCard.id));
    requested.current = requestKey;
    if (!refresh) return;
    setLoadError(null);
    dispatch({ type: "loadDataSheet", botId: bot.id, onError: setLoadError });
  }, [bot.id, sheet, dispatch, requestKey, requestedCard?.id, state.connected]);

  const cards = useMemo(() => cardsLatestFirst(sheet?.cards ?? []), [sheet?.cards]);
  const tables = (readOnly ? undefined : state.dataTables[bot.id]) ?? sheet?.sources ?? [];
  const laptopPreviews = state.dataLaptopPreviews?.[bot.id] ?? [];
  const selectedCard = selection ? cards.find((card) => card.id === selection.cardId) : null;
  const created = creating?.id ? cards.find(card => card.id === creating.id) : undefined;
  const missingCreatedId = !created && !readOnly ? creating?.id : undefined;
  const card = creating ? created ?? creating.source : selection ? selectedCard ?? null : cards[0] ?? null;
  const target = card && card.sql !== undefined && card.kind !== "text" ? card : null;
  const shownSql = target?.sql ?? "";
  const externalRevision = target?.by === "bot" && target.status === "ready" ? target.result ?? target.updatedAt : undefined;
  const unavailable = sheet && selection && !selectedCard;
  const selectionKey = selection?.cardId ?? null;

  useEffect(() => {
    if (!missingCreatedId) return;
    let current = true;
    const unavailable = (message: string) => {
      if (!current) return;
      setCreating(null);
      setRunError(message);
    };
    dispatch({
      type: "loadDataSheet", botId: bot.id, onError: unavailable,
      onLoaded: sheet => {
        if (!sheet.cards.some(card => card.id === missingCreatedId)) unavailable(t("data.resultUnavailable"));
      },
    });
    return () => { current = false; };
  }, [bot.id, missingCreatedId, dispatch]);

  const dropPendingRun = () => {
    if (runTimer.current === null) return;
    clearTimeout(runTimer.current);
    runTimer.current = null;
  };
  const forgetRun = () => {
    if (liveRequest.current?.live) liveRequest.current.controller.abort();
    liveRequest.current = null;
    setRunning(false);
  };
  const run = async (sql: string) => {
    if (readOnly) return;
    forgetRun();
    const controller = new AbortController();
    const live = Boolean(target?.result);
    liveRequest.current = { controller, live };
    setRunning(true);
    setRunError(null);
    if (!target) setCreating({ source: card, sql });
    const request: DataRunRequest = target ? { cardId: target.id, sql, ...(live ? { live: true } : {}) } : { sql };
    try {
      const body = await api<{ card?: { id: string }; result?: { id: string } } | undefined>(DATA_ROUTES.run(bot.id), { method: "POST", body: JSON.stringify(request), signal: controller.signal });
      const id = body?.card?.id ?? body?.result?.id;
      if (!target && liveRequest.current?.controller === controller) {
        setCreating(id ? { source: card, sql, id } : null);
      }
    } catch (cause) {
      const current = liveRequest.current?.controller === controller;
      if (!target && current) {
        setCreating(null);
        if (typed.current !== null && typed.current !== sql) {
          void run(typed.current);
          return;
        }
      }
      if (current && sql.trim()) setRunError(reason(cause));
    } finally {
      if (liveRequest.current?.controller === controller) {
        liveRequest.current = null;
        setRunning(false);
      }
    }
  };
  const edit = (sql: string) => {
    if (readOnly) return;
    typed.current = sql;
    if (creating) return;
    if (target) dispatch({ type: "dataView", view: { botId: bot.id, threadId: bot.threadId, cardId: target.id, ...(sql !== target.sql ? { draftSql: sql } : {}) } });
    dropPendingRun();
    runTimer.current = setTimeout(() => { runTimer.current = null; void run(sql); }, LIVE_RUN_DELAY_MS);
  };
  const cancel = () => {
    dropPendingRun();
    liveRequest.current?.controller.abort();
    liveRequest.current = null;
    setCreating(null);
    setRunning(false);
    if (!target || readOnly) return;
    api(DATA_ROUTES.cancel(bot.id), { method: "POST", body: JSON.stringify({ cardId: target.id }) }).catch((cause) => setRunError(reason(cause)));
  };

  const select = (next: typeof selection) => {
    if (next?.cardId === selection?.cardId && !creating) return;
    dropPendingRun();
    forgetRun();
    setCreating(null);
    setSelection(next);
  };
  useEffect(() => () => { dropPendingRun(); forgetRun(); dispatch({ type: "dataView", view: null }); }, [bot.id, bot.threadId, dispatch]);
  const last = useRef<{ requestKey: string | null; selection: string | null; targetId: string | null; external: string | undefined; readOnly: boolean } | null>(null);
  useEffect(() => {
    const previous = last.current;
    if (requestedCard && previous?.requestKey !== requestKey && (creating || selectionKey !== requestedCard.id)) {
      last.current = null;
      select({ cardId: requestedCard.id });
      return;
    }
    const targetId = target?.id ?? null;
    last.current = { requestKey, selection: selectionKey, targetId, external: externalRevision, readOnly };
    if (created && creating && !readOnly) {
      setCreating(null);
      if (selectionKey || cards[0]?.id !== created.id) {
        last.current.selection = created.id;
        setSelection({ cardId: created.id });
      }
      if (target?.by === "person") {
        if (typed.current !== null && typed.current !== creating.sql) void run(typed.current);
        return;
      }
    }
    const botUpdated = externalRevision !== undefined && previous?.external !== externalRevision;
    const switched = previous === null || previous.selection !== selectionKey || previous.targetId !== targetId || previous.readOnly !== readOnly;
    if (!switched && !botUpdated) return;
    setCreating(null);
    dropPendingRun();
    forgetRun();
    setRunError(null);
    typed.current = null;
    setShown((current) => ({ sql: shownSql, revision: current.revision + 1 }));
  }, [requestKey, selectionKey, target?.id, target?.by, externalRevision, shownSql, created, readOnly]);
  useEffect(() => {
    dispatch({ type: "dataView", view: target
      ? { botId: bot.id, threadId: bot.threadId, cardId: target.id, ...(typed.current !== null && typed.current !== target.sql ? { draftSql: typed.current } : {}) }
      : null });
  }, [bot.id, bot.threadId, target?.id, target?.sql, shown.revision, dispatch]);
  useEffect(() => {
    if (!panel.current) return;
    const read = () => {
      const height = panel.current?.offsetHeight ?? 0;
      setPanelHeight(height);
      setQueryHeight((current) => clampHeight(current ?? query.current?.offsetHeight ?? QUERY_MIN_HEIGHT, queryBounds(height)));
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(panel.current);
    return () => observer.disconnect();
  }, []);
  const startResize = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || resizeFrom.current) return;
    event.preventDefault();
    resizeFrom.current = { pointerId: event.pointerId, y: event.clientY, height: query.current?.offsetHeight ?? QUERY_MIN_HEIGHT };
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveResize = (event: PointerEvent<HTMLDivElement>) => {
    const start = resizeFrom.current;
    if (!start || start.pointerId !== event.pointerId) return;
    setQueryHeight(clampHeight(start.height + start.y - event.clientY, bounds));
  };
  const endResize = (event: PointerEvent<HTMLDivElement>) => {
    if (resizeFrom.current?.pointerId !== event.pointerId) return;
    resizeFrom.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const resizeByKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const delta = event.key === "ArrowUp" ? QUERY_RESIZE_STEP : event.key === "ArrowDown" ? -QUERY_RESIZE_STEP : 0;
    if (!delta) return;
    event.preventDefault();
    setQueryHeight((current) => clampHeight((current ?? query.current?.offsetHeight ?? QUERY_MIN_HEIGHT) + delta, bounds));
  };

  const empty = sheet && cards.length === 0 && !selection;
  const control = "flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] text-ink-secondary hover:bg-inset hover:text-ink";
  const controls = <>
        <details data-testid="data-history">
          <summary role="button" className={`${control} cursor-pointer list-none [&::-webkit-details-marker]:hidden`} aria-label={t("data.history")} title={t("data.history")}>
            <History size={14} aria-hidden="true" /><span className="hidden @min-[460px]/data:inline">{t("data.history")}</span><ChevronDown size={12} aria-hidden="true" />
          </summary>
          <div className="absolute right-2 bottom-full z-30 mb-1 flex max-h-[min(20rem,calc(100cqh-3rem))] w-72 max-w-[calc(100%-1rem)] flex-col overflow-y-auto rounded-xl border border-hairline/50 bg-menu p-1.5 shadow-xl" role="menu" aria-label={t("data.history")}>
            <button type="button" role="menuitemradio" aria-checked={selection === null} className={`${control} text-left`} onClick={(event) => { select(null); event.currentTarget.closest("details")?.removeAttribute("open"); }}>{t("data.latest")}</button>
            {cards.map((candidate) => (
              <button key={candidate.id} type="button" role="menuitemradio" aria-checked={selection !== null && card?.id === candidate.id} className={`${control} text-left`}
                onClick={(event) => { select({ cardId: candidate.id }); event.currentTarget.closest("details")?.removeAttribute("open"); }}>
                <span className="min-w-0 flex-1 truncate">{candidate.title}</span>
                {candidate.pinned && <Pin size={12} aria-label={t("data.card.pin")} />}
                {candidate.status === "running" && <Loader2 size={12} className="animate-spin" aria-label={t("data.card.running")} />}
              </button>
            ))}
          </div>
        </details>
        <LaptopDataPreview botId={bot.id} choices={laptopPreviews} connected={state.connected} />
        <button type="button" className={control} aria-label={t(fullscreen ? "desktopViewer.exitFullscreen" : "desktopViewer.fullscreen")} title={t(fullscreen ? "desktopViewer.exitFullscreen" : "desktopViewer.fullscreen")} onClick={() => void toggleFullscreen()}>
          {fullscreen ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
        </button>
  </>;
  const queryError = runError ?? (fullscreenError ? t("desktopViewer.fullscreenFailed") : null);

  return (
    <div ref={panel} className="@container/data relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card text-ink fullscreen:h-full fullscreen:w-full" data-testid="data-panel">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden [container-type:size]" data-testid="data-result">
        {!sheet && !loadError && (
          <p className="flex items-center justify-center gap-2 py-10 text-[13px] text-ink-secondary" role="status">
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />{t("data.loading")}
          </p>
        )}
        {loadError && <p role="alert" className="rounded-xl border border-danger/30 bg-danger/10 px-3 py-2 text-[12px] text-danger">{t("data.loadFailed", { reason: loadError })}</p>}
        {unavailable && <p role="status" className="px-3 py-8 text-center text-[13px] text-ink-secondary">{t("data.resultUnavailable")}</p>}
        {empty && (
          <div className="flex flex-col items-center gap-3 py-12 text-center" data-testid="data-empty">
            <Database size={22} className="text-ink-secondary" aria-hidden="true" />
            <p className="text-[13px] text-ink-secondary">{t(readOnly ? "data.readOnly" : "data.empty")}</p>
          </div>
        )}
        {card && <DataCard key={card.id} bot={bot} card={card} theme={theme} controls={controls} running={running || !!missingCreatedId} onCancel={cancel} readOnly={readOnly} />}
        {!card && <div className="mt-auto"><DataResultFooter controls={<>{(running || !!missingCreatedId) && <RunningStatus onCancel={cancel} />}{controls}</>} /></div>}
      </div>
      <div role="separator" aria-orientation="horizontal" aria-label={t("data.editor.resize")} aria-controls={queryId}
        aria-valuemin={bounds.min} aria-valuemax={bounds.max} aria-valuenow={queryHeight ?? undefined} tabIndex={0}
        onPointerDown={startResize} onPointerMove={moveResize} onPointerUp={endResize} onPointerCancel={endResize}
        onLostPointerCapture={() => { resizeFrom.current = null; }} onKeyDown={resizeByKey} data-testid="data-query-resize"
        className="group flex h-1.5 shrink-0 cursor-row-resize touch-none items-center justify-center border-t border-hairline/40 hover:bg-accent/10 focus-visible:bg-accent/10 focus-visible:outline-none">
        <span className="h-0.5 w-8 rounded-full bg-hairline group-hover:bg-accent/60 group-focus-visible:bg-accent/60" />
      </div>
      <div ref={query} id={queryId} style={{ height: queryHeight ?? undefined }} className="flex min-h-0 shrink-0 flex-col overflow-hidden px-3 py-2" data-testid="data-query">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {readOnly
            ? <pre aria-label={t("data.editor.label")} className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-inset px-3 py-2 font-mono text-[12px]">{shownSql}</pre>
            : sheet && <SqlEditor sql={shown.sql} externalRevision={String(shown.revision)} onChange={edit} />}
          <p role={queryError ? "alert" : undefined} title={queryError ?? undefined} className="mt-1 h-4 shrink-0 truncate text-[12px] text-danger" data-testid="data-query-error">{queryError}</p>
        </div>
        <div className="shrink-0"><SourcesStrip sources={tables} /></div>
      </div>
    </div>
  );
}
