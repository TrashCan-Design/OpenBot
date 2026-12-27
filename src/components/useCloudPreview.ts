import { useEffect, useRef, type RefObject } from "react";
import { listenLiveFrames } from "@/lib/live-events";
import { api, ApiError } from "@/state/store";
import { isRemoteScreenshotContention } from "@/lib/remote-desktop";
import { LocalizedPanelError } from "@/lib/computer-messages";
import { desktopRequest } from "@/lib/desktop-request";

export function useCloudPreview({ active, polling, botId, threadId, threadPath, session, shared, busy, previewRetry, setPolledFrame, setPreviewError, setPreviewRefreshing }: {
  active: boolean;
  polling: boolean;
  botId: string;
  threadId: string;
  session: string;
  shared: boolean;
  threadPath: (suffix: string) => string;
  busy: RefObject<boolean | undefined>;
  previewRetry: number;
  setPolledFrame: (frame: { png: string; mime: string }) => void;
  setPreviewError: (error: Error | null) => void;
  setPreviewRefreshing: (refreshing: boolean) => void;
}) {
  const lastLiveAt = useRef(0);
  useEffect(() => {
    lastLiveAt.current = 0;
    if (!active) return;
    return listenLiveFrames({
      onFrame: (frame) => {
        if (frame.kind !== "screen" || frame.surface === "browser" || frame.botId !== botId || frame.threadId !== threadId) return;
        lastLiveAt.current = Date.now();
        setPolledFrame({ png: frame.png, mime: frame.mime ?? "image/png" });
        setPreviewError(null);
        setPreviewRefreshing(false);
      },
    });
  }, [active, botId, threadId, session, previewRetry, setPolledFrame, setPreviewError, setPreviewRefreshing]);

  useEffect(() => {
    if (!active || !polling) {
      setPreviewRefreshing(false);
      return;
    }
    let inFlight = false;
    let lastAttemptAt = -Infinity;
    let retryDelay: number | null = null;
    let contentionSince: number | null = null;
    const controller = new AbortController();
    setPreviewError(null);
    const hasLiveFrame = () => busy.current && lastLiveAt.current > 0 && Date.now() - lastLiveAt.current < 10_000;
    setPreviewRefreshing(!hasLiveFrame());
    const shoot = async () => {
      if (inFlight || controller.signal.aborted) return;
      if (Date.now() - lastAttemptAt < (retryDelay ?? (busy.current ? 4000 : 30_000))) return;
      if (hasLiveFrame()) return;
      inFlight = true;
      retryDelay = null;
      const startedAt = Date.now();
      try {
        const { png, format } = await desktopRequest(signal => api(threadPath("computer/screenshot"), {
          method: "POST",
          signal,
        }), controller.signal, shared ? 30_000 : 90_000);
        if (!controller.signal.aborted && lastLiveAt.current <= startedAt) {
          if (typeof png !== "string" || !png.trim()) throw new LocalizedPanelError("computer.err.emptyFrame");
          setPolledFrame({ png, mime: format === "jpeg" ? "image/jpeg" : "image/png" });
          setPreviewError(null);
          setPreviewRefreshing(false);
          contentionSince = null;
        }
      } catch (e) {
        if (!controller.signal.aborted && lastLiveAt.current <= startedAt) {
          if (e instanceof ApiError && isRemoteScreenshotContention(e)) {
            contentionSince ??= Date.now();
            const waiting = Date.now() - contentionSince;
            retryDelay = shared ? Math.min(5_000, 1_000 + waiting) : 1_000;
            const prolonged = waiting >= 10_000;
            setPreviewError(prolonged ? e : null);
            setPreviewRefreshing(!prolonged);
          } else {
            contentionSince = null;
            setPreviewRefreshing(false);
            setPreviewError(e instanceof Error && e.name === "TimeoutError"
              ? new LocalizedPanelError("computer.err.frameTimeout")
              : e instanceof Error ? e : new LocalizedPanelError("computer.err.screenUnavailable"));
          }
        }
      } finally {
        inFlight = false;
        lastAttemptAt = Date.now();
      }
    };
    void shoot();
    const timer = setInterval(shoot, 1000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [active, polling, threadPath, session, shared, previewRetry, busy, setPolledFrame, setPreviewError, setPreviewRefreshing]);
}
