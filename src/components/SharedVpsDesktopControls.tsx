import { useEffect, useRef, useState } from "react";
import { api } from "@/state/store";
import { desktopRequest } from "@/lib/desktop-request";
import { usePageVisible } from "@/lib/page-visible";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";

const STATUS_TIMEOUT_MS = 40_000;

export interface SharedDesktopState {
  mode: "shared" | "per-bot";
  controller?: "bot" | "person" | null;
  recovering?: boolean;
  needsRecovery?: boolean;
  resumeAvailable?: boolean;
  recoveryCause?: "viewer" | "action" | "reconnect" | "unknown";
  activeBot?: { id: string; name: string } | null;
  waitingQueue?: Array<{ id: string; name: string }>;
}

export function SharedVpsStatusLine<T extends { ready: boolean; sharedDesktop?: SharedDesktopState; memoryBytes?: number }>(props: {
  active: boolean;
  ready: boolean;
  botId: string;
  desktop?: SharedDesktopState;
  memoryBytes?: number;
  memoryHostBytes?: number;
  memoryDeferred?: boolean;
  session?: string;
  refresh: (signal: AbortSignal) => Promise<T>;
  onStatus: (status: T) => void;
  control: { owned: boolean; connecting?: boolean; releasing?: boolean; pending: boolean; position: number | null };
}) {
  const [note, setNote] = useState<LocaleKey | null>(null);
  const revision = useRef(0);
  const visible = usePageVisible();
  const localSession = Boolean(props.control.owned || props.control.connecting || props.control.releasing);
  const previousSession = useRef(false);
  const wasVisible = useRef(visible);
  useEffect(() => {
    const ended = previousSession.current && !localSession;
    previousSession.current = localSession;
    const woke = !wasVisible.current && visible;
    wasVisible.current = visible;
    const generation = ++revision.current;
    const controller = new AbortController();
    setNote(null);
    if (!props.active || !visible) return;
    const refresh = props.refresh, onStatus = props.onStatus;
    let checking = false;
    const tick = async () => {
      if (checking) return;
      checking = true;
      try {
        const status = await desktopRequest(refresh, controller.signal, STATUS_TIMEOUT_MS);
        if (revision.current !== generation || controller.signal.aborted) return;
        onStatus(status);
        setNote(null);
      } catch {
        if (revision.current === generation && !controller.signal.aborted) setNote("computer.shared.statusUnavailable");
      } finally { checking = false; }
    };
    if (ended || woke) void tick();
    const interval = window.setInterval(() => void tick(), 5_000);
    return () => {
      ++revision.current; controller.abort(); window.clearInterval(interval);
    };
  }, [props.active, props.botId, props.session, visible, localSession]);
  if (!props.active) return null;
  const waiting = props.desktop?.waitingQueue ?? [];
  const waitingForControl = props.control.pending, position = props.control.position;
  const owns = props.control.owned && !props.desktop?.recovering;
  const needsRecovery = props.desktop?.recovering && props.desktop.needsRecovery !== false;
  const availability = needsRecovery ? t("computer.shared.paused") : props.desktop?.recovering || props.control.releasing ? "Finishing handoff…" : !props.ready ? "Offline" : props.control.connecting ? t("desktopViewer.connecting") : owns ? "You have control" : props.desktop?.controller === "person" ? "A person has control" : props.desktop?.activeBot ? `${props.desktop.activeBot.name} is using it` : "Ready";
  return (
    <div className="mb-2 text-[12px] text-ink-secondary" aria-live="polite">
      <span className="font-medium text-ink">Shared VPS Desktop</span>
      {typeof props.memoryBytes === "number" && props.memoryBytes > 0 ? <span>{` · ${(props.memoryBytes / 1024 / 1024 / 1024).toFixed(props.memoryBytes % (1024 * 1024 * 1024) === 0 ? 0 : 1)} GiB RAM`}</span> : null}
      {props.memoryDeferred && typeof props.memoryBytes === "number" && typeof props.memoryHostBytes === "number" ? <div className="mt-1">{t("computer.shared.memoryDeferred", { current: (props.memoryBytes / 1024 / 1024 / 1024).toFixed(props.memoryBytes % (1024 ** 3) === 0 ? 0 : 1), host: (props.memoryHostBytes / 1024 / 1024 / 1024).toFixed(props.memoryHostBytes % (1024 ** 3) === 0 ? 0 : 1) })}</div> : null}
      <span className="ml-2">{availability}</span>
      {waitingForControl && <span className="ml-2">Queued for control{position ? `: position ${position}` : ""}</span>}
      {waiting.length > 0 && <div className="mt-1">Waiting: {waiting.map(entry => entry.name).join(", ")}</div>}
      {note && <div className="mt-1">{t(note)}</div>}
    </div>
  );
}

type RecoveryStatus = { sharedDesktop?: SharedDesktopState; managed?: boolean; imageMatches?: boolean };

export function SharedVpsRecoverySettings({ botId }: { botId: string }) {
  const [status, setStatus] = useState<RecoveryStatus | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const request = useRef<AbortController | null>(null);
  const path = `/api/bots/${botId}/computer`;
  useEffect(() => {
    const controller = new AbortController();
    setConfirmed(false); setFailed(false); setBusy(false); setStatus(null);
    void desktopRequest(signal => api(path, { background: true, signal }) as Promise<RecoveryStatus>, controller.signal, STATUS_TIMEOUT_MS)
      .then(data => { if (!controller.signal.aborted) setStatus(data); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => { controller.abort(); request.current?.abort(); request.current = null; };
  }, [path, refresh]);
  const desktop = status?.sharedDesktop;
  const blocked = desktop?.mode === "shared" && desktop.recovering && desktop.needsRecovery !== false;
  if (!blocked && !failed) return null;
  const outdated = status?.managed && status.imageMatches === false;
  const recover = async () => {
    if (!confirmed || !blocked || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setFailed(false);
    try {
      await desktopRequest(signal => api(`${path}/recover`, { method: "POST", body: JSON.stringify({ confirmStop: true }), signal }), controller.signal, 120_000);
      if (!controller.signal.aborted) setRefresh(n => n + 1);
    } catch {
      if (!controller.signal.aborted) { setFailed(true); setConfirmed(false); }
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  };
  return (
    <section className="space-y-3 rounded-2xl bg-card p-4 text-[13px] text-ink-secondary">
      <h3 className="font-medium text-ink">Shared VPS Desktop</h3>
      {blocked && (desktop.activeBot ? <p>{t("computer.shared.stopBot", { name: desktop.activeBot.name })}</p> : <>
        <p>{desktop.recoveryCause === "viewer" ? t("computer.shared.viewerUnconfirmed") : t("computer.shared.unknownAction")}</p>
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />
          {t("computer.shared.confirmReset")}
        </label>
        <button type="button" className="rounded-lg bg-control px-3 py-2 text-ink disabled:opacity-50" disabled={!confirmed || busy} onClick={() => void recover()}>
          {busy ? "Please wait…" : outdated ? t("vm.safety.stop") : t("computer.shared.reset")}
        </button>
      </>)}
      {failed && <div role="alert">{status ? t("computer.shared.recoveryFailed") : t("computer.shared.checkFailed")}</div>}
      {(failed || desktop?.activeBot) && <button type="button" className="text-accent" onClick={() => setRefresh(n => n + 1)}>{t("vm.main.recheck")}</button>}
    </section>
  );
}

export function SharedVpsModePicker(props: {
  mode: "per-bot" | "shared";
  disabled: boolean;
  onChange: (mode: "per-bot" | "shared") => void;
}) {
  return (
    <div role="group" aria-label="VPS desktop mode" className="mt-3 flex flex-wrap gap-2 text-[12px]">
      {(["per-bot", "shared"] as const).map(mode => (
        <button key={mode} type="button" aria-pressed={props.mode === mode} disabled={props.disabled}
          onClick={() => props.onChange(mode)}
          className={cn("rounded-lg px-3 py-2 disabled:opacity-50", props.mode === mode ? "bg-accent text-white" : "bg-control text-ink hover:bg-raised-hover")}>
          {mode === "shared" ? "Shared VPS Desktop" : "Per-Bot VPS"}
        </button>
      ))}
      {props.mode === "shared" && <span className="w-full text-ink-secondary">Uses the default VPS SSH alias. All shared bots use this desktop and its files.</span>}
    </div>
  );
}
