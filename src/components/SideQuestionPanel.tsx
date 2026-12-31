import { ArrowUp, MessageCircleQuestion, Square, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { sendsMessage, useSendKey } from "@/lib/send-key";
import { api, ApiError } from "@/state/api";
import type { Bot, Message } from "@/state/store";
import { SIDE_IDLE_MS, SIDE_NOTE_MAX_CHARS, SIDE_QUESTION_MAX_CHARS, SIDE_QUESTION_MAX_PAIRS, type SideAnswer, type SideTurn } from "../../shared/side-question";
import { ELEVATED_CARD } from "./elevated";

type Target = Pick<Bot, "id" | "threadId" | "modelSelection">;
interface Service {
  engine: string;
  model: string;
  instanceId: string;
  threadId: string;
}

function useService(bot?: Target) {
  const path = bot ? `/api/bots/${bot.id}/tasks/${bot.threadId}/side-question` : "";
  const model = bot?.modelSelection.model;
  const instanceId = bot?.modelSelection.instanceId;
  const threadId = bot?.threadId;
  const [service, setService] = useState<Service & { path: string }>();
  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    void api<Service>(path, { background: true, cache: "no-store", signal: abort.signal }).then(info => {
      if (!abort.signal.aborted && info?.engine && info.threadId === threadId && info.model === model && info.instanceId === instanceId) {
        setService({ ...info, path });
      }
    }).catch(() => {});
    return () => abort.abort();
  }, [path, threadId, instanceId, model]);
  return service && service.path === path && service.instanceId === instanceId && service.model === model ? service : null;
}

export function useSideQuestionAvailable(bot?: Target) {
  return Boolean(useService(bot));
}

interface PanelProps {
  bot: Target;
  quote?: Pick<Message, "id" | "kind" | "text"> | null;
  onInsert?: (answer: string) => void;
  privateNote?: string;
  onDismiss?: () => void;
}

export function SideQuestionPanel(props: PanelProps) {
  const [open, setOpen] = useState(false);
  const service = useService(props.bot);
  const trigger = useRef<HTMLButtonElement>(null);
  const visible = open || props.privateNote !== undefined;
  const close = () => {
    setOpen(false);
    props.onDismiss?.();
    if (open) requestAnimationFrame(() => trigger.current?.focus());
  };
  if (!service) return null;
  return visible
    ? <Drawer key={JSON.stringify(service)} {...props} service={service} close={close} />
    : <button type="button" ref={trigger} onClick={() => setOpen(true)}
        className="mb-1 inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-ink-secondary hover:bg-control hover:text-ink">
        <MessageCircleQuestion size={14} aria-hidden="true" />{t("sideQuestion.title")}
      </button>;
}

function Drawer({ service, quote, onInsert, privateNote, close }: PanelProps & {
  service: Service & { path: string }; close: () => void;
}) {
  const { path, engine, instanceId, model } = service;
  const single = privateNote !== undefined;
  const [draft, setDraft] = useState("");
  const [turns, setTurns] = useState<SideTurn[]>([]);
  const [include, setInclude] = useState<string>();
  const [busy, setBusy] = useState<"ask" | "save">();
  const [error, setError] = useState("");
  const [ended, setEnded] = useState(false);
  const [saved, setSaved] = useState(false);
  const side = useRef<string | undefined>(undefined);
  const request = useRef<AbortController | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const dismiss = useRef(close);
  const log = useRef<HTMLDivElement>(null);
  const sendKey = useSendKey();
  const pairs = turns.length / 2;
  const last = turns.at(-1);
  const quoted = !single && quote?.kind === "text" && quote.text?.trim() && quote.text.length <= SIDE_QUESTION_MAX_CHARS ? quote : undefined;
  const canAsk = !busy && !ended && draft.trim() && (!single || (privateNote.trim() && privateNote.length <= SIDE_NOTE_MAX_CHARS));

  useEffect(() => () => {
    request.current?.abort();
    if (side.current) void api(`${path}?sideId=${encodeURIComponent(side.current)}`, { method: "DELETE", keepalive: true }).catch(() => {});
  }, [path]);
  useLayoutEffect(() => { dismiss.current = close; });
  useEffect(() => { field.current?.focus(); }, []);
  useEffect(() => {
    const timeout = window.setTimeout(() => dismiss.current(), SIDE_IDLE_MS);
    return () => window.clearTimeout(timeout);
  }, [busy, turns]);
  useLayoutEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns, busy, error]);

  const stop = () => {
    request.current?.abort();
    request.current = null;
    setBusy(undefined);
    if (single) setEnded(true);
  };

  async function submit(action: "ask" | "save") {
    if (request.current || (action === "ask" && !canAsk)) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(action);
    setError("");
    const text = draft.trim();
    const common = { engine, instanceId, model };
    const target = { ...common, sideId: side.current, pairs };
    const body = action === "save" ? { ...target, action }
      : single ? { ...common, action: "note", note: privateNote, text }
      : { ...target, action, text, ...(include && include === quoted?.id ? { quoteId: include } : {}) };
    try {
      const reply = await api<SideAnswer & { threadId?: string }>(path, {
        method: "POST", body: JSON.stringify(body), signal: controller.signal, timeoutMs: 125_000,
      });
      if (controller.signal.aborted) return;
      if (action === "save") {
        if (!reply?.threadId) throw new Error("Missing conversation");
        side.current = undefined;
        setSaved(true);
        setEnded(true);
      } else {
        if (!reply?.text || (!single && !reply.sideId)) throw new Error("Missing reply");
        side.current = reply.sideId;
        setTurns(current => [...current, { role: "user", text }, { role: "bot", text: reply.text }]);
        setDraft("");
        setInclude(undefined);
        if (single || pairs + 1 >= SIDE_QUESTION_MAX_PAIRS) setEnded(true);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      const expired = cause instanceof ApiError && cause.status === 404;
      if (expired || single) setEnded(true);
      setError(action === "save" ? t("sideQuestion.saveFailed") : expired ? t("sideQuestion.ended") : t("sideQuestion.failed"));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(undefined);
      }
    }
  }

  return (
    <section aria-label={t("sideQuestion.title")} className={`mb-2 flex max-h-[min(50vh,420px)] flex-col rounded-xl p-3 text-[13px] ${ELEVATED_CARD}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-medium text-ink">{t("sideQuestion.title")}</h2>
          <p className="text-xs text-ink-secondary">{single ? t("sideQuestion.note") : t("sideQuestion.notice")}</p>
        </div>
        <button type="button" aria-label={t("common.close")} className="ui-icon-button shrink-0" onClick={close} disabled={busy === "save"}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>
      <div ref={log} className="mt-2 min-h-0 space-y-2 overflow-y-auto overscroll-contain" role="log">
        {turns.map(({ role, text }, i) => <p key={i} dir="auto" className={`whitespace-pre-wrap break-words ${role === "user" ? "font-medium text-ink" : "text-ink-secondary"}`}>{text}</p>)}
        {busy === "ask" && <p role="status">{t("chat.thinking")}</p>}
        {saved && <p role="status">{t("common.saved")}</p>}
        {error && <p role="alert" className="text-danger">{error}</p>}
      </div>
      {!single && last && <div className="my-2 flex flex-wrap items-center gap-1">
        {onInsert && <button type="button" className="ui-button ui-button-sm" disabled={!!busy} onClick={() => onInsert(last.text)}>{t("sideQuestion.insert")}</button>}
        {!saved && <button type="button" className="ui-button ui-button-sm" disabled={!!busy} onClick={() => void submit("save")}>{t("sideQuestion.save")}</button>}
      </div>}
      {!ended && <>
        {quoted && <label className="my-1 flex items-center gap-2 text-xs text-ink-secondary">
          <input type="checkbox" checked={include === quoted.id} disabled={!!busy} onChange={event => setInclude(event.target.checked ? quoted.id : undefined)} />
          {t("sideQuestion.context")}
        </label>}
        <div className="flex items-end gap-2 border-t border-hairline pt-2">
          <textarea rows={2} dir="auto" ref={field} value={draft} onChange={event => setDraft(event.target.value)}
            maxLength={SIDE_QUESTION_MAX_CHARS} disabled={!!busy} aria-label={t("sideQuestion.field")} placeholder={t("sideQuestion.field")}
            className="min-w-0 flex-1 resize-none rounded-md bg-transparent p-1 text-ink"
            onKeyDown={event => {
              event.stopPropagation();
              if (sendsMessage(event.nativeEvent, sendKey)) {
                event.preventDefault();
                void submit("ask");
              }
            }} />
          {busy === "ask"
            ? <button type="button" className="ui-icon-button" aria-label={t("chat.stop")} onClick={stop}><Square size={15} /></button>
            : <button type="button" className="ui-icon-button" aria-label={t("chat.send")} disabled={!canAsk} onClick={() => void submit("ask")}><ArrowUp size={16} /></button>}
        </div>
      </>}
    </section>
  );
}
