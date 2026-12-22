import { useEffect, useRef, useState } from "react";
import { Hand, Loader2, Minimize2, RefreshCw, Send } from "lucide-react";
import type RFB from "@novnc/novnc";
import { cn } from "@/lib/cn";
import { connectDesktop, DesktopUnreachable, type DesktopStreamStage, typeOnDesktop } from "@/lib/desktop-connection";
import { t } from "@/lib/i18n";
import { LocalizedPanelError, panelErrorText } from "@/lib/computer-messages";
import { useCaptionChrome, useDesktopCapabilities } from "./DesktopCapabilities";

type Connection = "connecting" | "connected" | "disconnected";
type Failure = { stage: DesktopUnreachable["stage"] | DesktopStreamStage | "timeout"; status?: number };

export function LiveDesktop({ target, threadId, botId, controlLeaseId, name, poster, expanded, onExpandedChange, onHandBack, handingBack, onUnreachable, shared, suspended, onReady }: {
  target: string;
  threadId: string;
  botId: string;
  controlLeaseId: string;
  name: string;
  /** The last watched frame, shown until the first live one arrives. */
  poster: string | null;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onHandBack: () => void;
  handingBack: boolean;
  onUnreachable: (diagnostic: Error) => void;
  shared?: boolean;
  suspended?: boolean;
  onReady?: (ready: boolean) => void;
}) {
  const screen = useRef<HTMLDivElement>(null);
  const rfb = useRef<RFB | null>(null);
  const [connection, setConnection] = useState<Connection>("connecting");
  const identity = JSON.stringify([target, threadId, botId, controlLeaseId]);
  const [retryState, setRetryState] = useState({ identity, attempt: 0 });
  const attempt = retryState.identity === identity ? retryState.attempt : 0;
  const reconnect = () => setRetryState({ identity, attempt: attempt + 1 });
  const [failure, setFailure] = useState<Failure | null>(null);
  const [text, setText] = useState("");
  const live = useRef<string | null>(null);
  const context = useRef(identity);
  const { dragProps, noDragStyle } = useCaptionChrome();
  const macInset = useDesktopCapabilities().capabilities.windowChrome === "mac-inset";
  const unreachable = useRef(onUnreachable);
  unreachable.current = onUnreachable;

  useEffect(() => {
    if (context.current !== identity) { context.current = identity; live.current = null; setText(""); }
    const controller = new AbortController();
    let client: RFB | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stage: DesktopStreamStage | undefined;
    let failed = false;
    const lost = (cause?: unknown) => {
      if (failed || controller.signal.aborted) return;
      failed = true;
      clearTimeout(deadline);
      const detail: Failure = cause instanceof DesktopUnreachable ? { stage: cause.stage, status: cause.status }
        : { stage: stage ?? (cause instanceof DOMException && cause.name === "TimeoutError" ? "timeout" : "stream") };
      controller.abort();
      client?.disconnect();
      if (rfb.current === client) rfb.current = null;
      setFailure(shared ? null : detail);
      setConnection(shared ? "connecting" : "disconnected");
      if (attempt === 0) retry = setTimeout(() => setRetryState({ identity, attempt: 1 }), 1_000);
      else if (shared) unreachable.current(desktopFailureError(detail));
      else if (live.current !== identity) retry = setTimeout(() => unreachable.current(desktopFailureError(detail)), 5_000);
    };
    const deadline = setTimeout(() => lost(new DOMException("Desktop request timed out", "TimeoutError")), shared ? 12_000 : 45_000);
    setConnection("connecting"); setFailure(null);
    void connectDesktop(screen.current!, target, {
      threadId,
      botId, controlLeaseId, waitForFrame: shared,
      signal: controller.signal,
      events: {
        stage: value => { stage = value; },
        connected: () => {
          if (controller.signal.aborted || failed) return;
          clearTimeout(deadline);
          live.current = identity;
          setFailure(null);
          setConnection("connected");
        },
        disconnected: () => lost(),
      },
    }).then((connected) => {
      if (controller.signal.aborted) return connected.disconnect();
      client = connected;
      rfb.current = connected;
    }, cause => lost(cause));
    return () => {
      controller.abort();
      clearTimeout(deadline);
      clearTimeout(retry);
      client?.disconnect();
      if (rfb.current === client) rfb.current = null;
    };
  }, [target, threadId, botId, controlLeaseId, identity, attempt, shared]);

  const interactive = connection === "connected" && !suspended;
  useEffect(() => {
    if (shared && rfb.current) rfb.current.viewOnly = !interactive;
    onReady?.(interactive);
    return () => onReady?.(false);
  }, [interactive, onReady, shared]);

  useEffect(() => {
    if (connection === "connected") rfb.current?.focus({ preventScroll: true });
  }, [expanded, connection]);

  const label = t("computer.viewerTitle", { name });
  const pill = interactive && (
    <span className="pointer-events-none flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1 text-[11px] font-medium text-white shadow-sm">
      <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
      {t("computer.inControl")}
    </span>
  );
  const iconButton = "flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-50";

  return (
    <div
      data-live-desktop
      data-state={connection}
      data-expanded={expanded ? "true" : undefined}
      className={cn(expanded ? "fixed inset-0 z-[65] flex flex-col bg-app" : "relative h-full w-full")}
      onKeyDown={(event) => {
        if (expanded && event.key === "Escape" && !(event.target instanceof HTMLCanvasElement)) onExpandedChange(false);
      }}
    >
      {expanded && (
        <header {...dragProps} className={cn("flex shrink-0 flex-wrap items-center gap-2 border-b border-hairline/40 bg-panel px-3 py-2", macInset && "pl-[86px]")}>
          <span className="min-w-0 truncate text-[13px] font-medium text-ink">{label}</span>
          {pill}
          <form
            style={noDragStyle}
            className="ml-auto flex min-w-0 items-center gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (!rfb.current || !interactive || !text) return;
              typeOnDesktop(rfb.current, text);
              setText("");
            }}
          >
            <input
              value={text}
              onChange={(event) => setText(event.target.value)}
              maxLength={4096}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder={t("desktopViewer.text")}
              aria-label={t("desktopViewer.text")}
              className="w-44 min-w-0 rounded-lg border border-hairline bg-inset px-2.5 py-1.5 text-[12px] text-ink outline-none focus:border-focus max-sm:w-28"
            />
            <button type="submit" disabled={!interactive || !text} title={t("desktopViewer.send")} aria-label={t("desktopViewer.send")} className={cn(iconButton, "bg-control text-ink hover:bg-raised-hover")}>
              <Send size={14} aria-hidden="true" />
            </button>
          </form>
          <button type="button" style={noDragStyle} onClick={() => onExpandedChange(false)} className={cn(iconButton, "bg-control text-ink hover:bg-raised-hover")}>
            <Minimize2 size={14} aria-hidden="true" />
            <span className="max-sm:hidden">{t("desktopViewer.exitFullscreen")}</span>
          </button>
          <button type="button" style={noDragStyle} onClick={onHandBack} disabled={handingBack} className={cn(iconButton, "bg-accent font-medium text-accent-ink hover:brightness-110")}>
            {handingBack ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Hand size={14} aria-hidden="true" />}
            {t("computer.handBack")}
          </button>
        </header>
      )}
      <div className={cn("relative overflow-hidden bg-inset", expanded ? "min-h-0 flex-1" : "h-full w-full")}>
        {poster && connection !== "connected" && (
          <img src={poster} alt="" aria-hidden="true" className="absolute inset-0 h-full w-full object-contain opacity-50" />
        )}
        <div ref={screen} role="application" aria-label={label} className="absolute inset-0" />
        {(connection === "connecting" || suspended) && (
          <div role="status" className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 text-[12px] text-ink-secondary">
            <Loader2 size={16} className="animate-spin" aria-hidden="true" />
            {t("desktopViewer.connecting")}
          </div>
        )}
        {connection === "disconnected" && (
          <div role="alert" className="absolute inset-x-0 bottom-0 flex flex-col items-center gap-2 bg-card/95 p-3 text-center text-[12px] text-ink-secondary">
            <span>{failure ? panelErrorText(desktopFailureError(failure)) : t("desktopViewer.disconnected")}</span>
            <button type="button" onClick={reconnect} className="flex items-center gap-1.5 rounded-md bg-control px-3 py-1.5 text-ink hover:bg-raised-hover">
              <RefreshCw size={13} aria-hidden="true" />
              {t("desktopViewer.reconnect")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function desktopFailureError({ stage, status }: Failure): Error {
  if (stage !== "join" && stage !== "metadata" && stage !== "stream" && stage !== "timeout") {
    return new LocalizedPanelError(`desktopViewer.failure.${stage}`);
  }
  return new LocalizedPanelError("desktopViewer.connectionFailed", undefined, undefined, () => ({
    stage: t(`desktopViewer.failureStage.${stage}`), status: status ? ` (HTTP ${status})` : "",
  }));
}
