import { useEffect, useState } from "react";
import { trajectoryLoggingEnabled } from "@/lib/feature-flags";
import { activeLocale, t } from "@/lib/i18n";
import { api, useStore, type ConfigStatus } from "@/state/store";
import { SettingRow, Switch } from "./SettingsPrimitives";

type Stats = { totalBytes: number; turns: number; steps: number; frameCount: number };
type SavePicker = (options: { suggestedName: string }) => Promise<{ createWritable(): Promise<WritableStream<Uint8Array>> }>;

function usage(stats: Stats) {
  const number = new Intl.NumberFormat(activeLocale(), { maximumFractionDigits: 2 });
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  const unit = Math.min(units.length - 1, Math.floor(Math.log10(Math.max(1, stats.totalBytes)) / 3));
  return t("settings.trajectoryLogging.usage", {
    size: number.format(stats.totalBytes / 1000 ** unit) + " " + units[unit],
    turns: number.format(stats.turns), steps: number.format(stats.steps), frames: number.format(stats.frameCount),
  });
}

async function download() {
  const url = "/api/trajectories/export";
  const name = "openbot-trajectories-" + new Date().toISOString().slice(0, 10) + ".tar.gz";
  const picker = (window as Window & { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
  if (picker) {
    const handle = await picker.call(window, { suggestedName: name }).catch(cause => {
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      throw cause;
    });
    if (!handle) return;
    const response = await fetch(url);
    try {
      if (!response.ok || !response.body) throw new Error();
      await response.body.pipeTo(await handle.createWritable());
    } catch (cause) {
      await response.body?.cancel().catch(() => {});
      throw cause;
    }
    return;
  }
  const response = await fetch(url, { method: "HEAD" });
  if (!response.ok) throw new Error();
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
}

export function TrajectoryLoggingRow() {
  const { state, dispatch } = useStore();
  const on = trajectoryLoggingEnabled(state.config);
  const [stats, setStats] = useState<Stats>();
  const [saving, setSaving] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");
  const [statusError, setStatusError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const result = await api<Stats>("/api/trajectories/status", { signal, background: true });
        if (!signal.aborted) { setStats(result); setStatusError(false); }
      } catch {
        if (!signal.aborted) setStatusError(true);
      }
      if (on && !signal.aborted) timer = setTimeout(refresh, 10000);
    };
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [on]);
  const toggle = async () => {
    setSaving(true);
    setError("");
    try {
      const config = await api<ConfigStatus>("/api/config", { method: "PATCH", body: JSON.stringify({ features: { trajectoryLogging: !on } }) });
      dispatch({ type: "configStatus", config });
    } catch { setError(t("settings.trajectoryLogging.error")); }
    finally { setSaving(false); }
  };
  const save = async () => {
    setDownloading(true);
    setError("");
    try { await download(); }
    catch { setError(t("settings.trajectoryLogging.downloadError")); }
    finally { setDownloading(false); }
  };
  return (
    <SettingRow title={t("settings.trajectoryLogging.title")} subtitle={t("settings.trajectoryLogging.subtitle")}
      message={<>
        {stats && <div className="text-ink-secondary tabular-nums">{usage(stats)}</div>}
        {(error || statusError) && <div role="alert" className="text-danger">{error || t("settings.trajectoryLogging.error")}</div>}
      </>}>
      <div className="flex items-center gap-3">
        <button type="button" className="rounded-md border border-hairline px-3 py-1.5 text-[13px] text-ink hover:bg-hover disabled:opacity-50"
          disabled={!stats?.turns || downloading || statusError} onClick={save}>{t("attach.download")}</button>
        <Switch checked={on} disabled={saving} aria-label={t("settings.trajectoryLogging.title")} onClick={toggle} />
      </div>
    </SettingRow>
  );
}
