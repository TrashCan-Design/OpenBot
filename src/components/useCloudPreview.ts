import { useEffect, type RefObject } from "react";
import { api, ApiError } from "@/state/store";
import { isRemoteScreenshotContention } from "@/lib/remote-desktop";
import { LocalizedPanelError } from "@/lib/computer-messages";
import { desktopRequest } from "@/lib/desktop-request";

export function useCloudPreview({ active, threadPath, shared, busy, lastLiveAt, previewRetry, setPolledFrame, setPreviewError, setPreviewRefreshing }: {
  active: boolean;
  shared: boolean;
  threadPath: (suffix: string) => string;
  busy: RefObject<boolean | undefined>;
  lastLiveAt: RefObject<number>;
  previewRetry: number;
  setPolledFrame: (frame: { png: string; mime: string }) => void;
  setPreviewError: (error: Error | null) => void;
  setPreviewRefreshing: (refreshing: boolean) => void;
}) {
  useEffect(() => {
    if (!active) return;
    let inFlight = false;
    let lastAttemptAt = -Infinity;
    let retryDelay: number | null = null;
    let contentionSince: number | null = null;
    const controller = new AbortController();
    setPreviewError(null);
    setPreviewRefreshing(true);
    const shoot = async () => {
      if (inFlight || controller.signal.aborted) return;
      if (Date.now() - lastAttemptAt < (retryDelay ?? (busy.current ? 4000 : 30_000))) return;
      if (busy.current && Date.now() - lastLiveAt.current < 10_000) return;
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
            retryDelay = shared ? 5000 : 1000;
            contentionSince ??= Date.now();
            const prolonged = Date.now() - contentionSince >= 10_000;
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
  }, [active, threadPath, shared, previewRetry, busy, lastLiveAt, setPolledFrame, setPreviewError, setPreviewRefreshing]);
}
