import { useEffect, useRef, useState } from "react";
import { api } from "@/state/store";
import { desktopRequest } from "@/lib/desktop-request";
import { usePageVisible } from "@/lib/page-visible";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";

export interface SharedDesktopState {
  mode: "shared" | "per-bot";
  controller?: "bot" | "person" | null;
  recovering?: boolean;
  needsRecovery?: boolean;
  recoveryCause?: "viewer" | "action" | "reconnect" | "unknown";
  activeBot?: { id: string; name: string } | null;
  waitingQueue?: Array<{ id: string; name: string }>;
}

export function SharedVpsStatusLine<T extends { ready: boolean; sharedDesktop?: SharedDesktopState; memoryBytes?: number }>(props: {
  active: boolean;
  ready: boolean;
  outdated?: boolean;
  botId: string;
  desktop?: SharedDesktopState;
  memoryBytes?: number;
  memoryHostBytes?: number;
  memoryDeferred?: boolean;
  session?: string;
  refresh: (signal: AbortSignal) => Promise<T>;
  onStatus: (status: T) => void;
  control: { owned: boolean; pending: boolean; position: number | null; take(): void; release(): void; cancel(): void };
}) {
  const [note, setNote] = useState<LocaleKey | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const takeAfterRecovery = useRef(false);
  const pollRevision = useRef(0);
  const revision = useRef(0);
  const visible = usePageVisible();
  const recovery = useRef<AbortController | null>(null);
  useEffect(() => {
    const generation = ++revision.current;
    const controller = new AbortController();
    takeAfterRecovery.current = false;
    setNote(null); setConfirmStop(false); setRecovering(false);
    if (!props.active || !visible) return;
    const refresh = props.refresh, onStatus = props.onStatus;
    let checking = false;
    const tick = async () => {
      if (checking || recovery.current) return;
      const poll = pollRevision.current;
      checking = true;
      try {
        const status = await desktopRequest(refresh, controller.signal, 10_000);
        if (revision.current !== generation || controller.signal.aborted || poll !== pollRevision.current) return;
        onStatus(status);
        setNote(previous => status.sharedDesktop?.recovering && previous === "computer.shared.recoveryFailed" ? previous : null);
      } catch {
        if (revision.current === generation && !controller.signal.aborted && poll === pollRevision.current) setNote("computer.shared.statusUnavailable");
      } finally { checking = false; }
    };
    const interval = window.setInterval(() => void tick(), 5_000);
    return () => {
      ++revision.current; controller.abort(); window.clearInterval(interval); recovery.current?.abort();
    };
  }, [props.active, props.botId, props.session, visible]);
  useEffect(() => {
    if (!props.desktop?.recovering) setConfirmStop(false);
    if (takeAfterRecovery.current && props.ready && !props.desktop?.recovering && !recovering) {
      takeAfterRecovery.current = false;
      props.control.take();
    }
  }, [props.desktop?.recovering, props.ready, recovering, props.control]);
  const recover = (take: boolean) => {
    if (!confirmStop || recovery.current) return;
    const controller = new AbortController(), generation = revision.current;
    const refresh = props.refresh, onStatus = props.onStatus;
    ++pollRevision.current;
    recovery.current = controller;
    setRecovering(true); setNote(null);
    void desktopRequest(signal => api(`/api/bots/${props.botId}/computer/recover`, { method: "POST", body: JSON.stringify({ confirmStop: true }), signal }), controller.signal, 120_000)
      .then(async () => {
        if (controller.signal.aborted || revision.current !== generation) return;
        setConfirmStop(false);
        const status = await desktopRequest(refresh, controller.signal, 10_000);
        if (controller.signal.aborted || revision.current !== generation) return;
        takeAfterRecovery.current = take && status.ready && status.sharedDesktop?.mode === "shared" && !status.sharedDesktop.recovering;
        onStatus(status);
      })
      .catch(() => { if (!controller.signal.aborted && revision.current === generation) setNote("computer.shared.recoveryFailed"); })
      .finally(() => { if (recovery.current === controller) { recovery.current = null; if (revision.current === generation) setRecovering(false); } });
  };
  if (!props.active) return null;
  const waiting = props.desktop?.waitingQueue ?? [];
  const waitingForControl = props.control.pending, position = props.control.position;
  const owns = props.control.owned && !props.desktop?.recovering;
  const needsRecovery = props.desktop?.recovering && props.desktop.needsRecovery !== false;
  const availability = recovering ? "Reconnecting…" : needsRecovery ? "Recovery required" : props.desktop?.recovering ? "Finishing handoff…" : !props.ready ? "Offline" : owns ? "You have control" : props.desktop?.controller === "person" ? "A person has control" : props.desktop?.activeBot ? `${props.desktop.activeBot.name} is using it` : "Ready";
  return (
    <div className="mb-2 rounded-lg bg-card px-3 py-2 text-[12px] text-ink-secondary" aria-live="polite">
      <span className="font-medium text-ink">Shared VPS Desktop</span>
      {typeof props.memoryBytes === "number" && props.memoryBytes > 0 ? <span>{` · ${(props.memoryBytes / 1024 / 1024 / 1024).toFixed(props.memoryBytes % (1024 * 1024 * 1024) === 0 ? 0 : 1)} GiB RAM`}</span> : null}
      {props.memoryDeferred && typeof props.memoryBytes === "number" && typeof props.memoryHostBytes === "number" ? <div className="mt-1">{t("computer.shared.memoryDeferred", { current: (props.memoryBytes / 1024 / 1024 / 1024).toFixed(props.memoryBytes % (1024 ** 3) === 0 ? 0 : 1), host: (props.memoryHostBytes / 1024 / 1024 / 1024).toFixed(props.memoryHostBytes % (1024 ** 3) === 0 ? 0 : 1) })}</div> : null}
      <span className="ml-2">{availability}</span><span className="ml-2">{owns ? "Input is on" : "Input is off"}</span>
      {waitingForControl && <span className="ml-2">Queued for control{position ? `: position ${position}` : ""}</span>}
      {waiting.length > 0 && <div className="mt-1">Waiting: {waiting.map(entry => entry.name).join(", ")}</div>}
      <div className="mt-2 flex flex-wrap gap-2">
        {!owns && !waitingForControl && !props.desktop?.recovering && <button type="button" className="rounded-lg bg-control px-3 py-2 text-ink" disabled={!props.ready} onClick={props.control.take}>{t("computer.takeControl")}</button>}
        {waitingForControl && <button type="button" className="rounded-lg bg-control px-3 py-2 text-ink" onClick={props.control.cancel}>Cancel request</button>}
        {owns && <button type="button" className="rounded-lg bg-control px-3 py-2 text-ink" onClick={props.control.release}>Release control</button>}
      </div>
      {needsRecovery && <div className="mt-2 space-y-2">
        {props.desktop?.activeBot ? <p>Stop {props.desktop.activeBot.name}’s current turn before reconnecting.</p> : <>
          <p>{props.desktop?.recoveryCause === "viewer"
            ? t("computer.shared.viewerUnconfirmed")
            : "Input is paused for everyone because a previous action or disconnect could not be confirmed."}</p>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5" checked={confirmStop} disabled={recovering} onChange={event => setConfirmStop(event.target.checked)} />
            I understand that stopping this desktop ends running work and loses unsaved changes. Saved files stay in the same container.
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="rounded-lg bg-control px-3 py-2 text-ink disabled:opacity-50" disabled={!confirmStop || recovering} onClick={() => recover(false)}>{props.outdated ? t("vm.safety.stop") : "Stop and reconnect desktop"}</button>
            {!props.outdated && <button type="button" className="rounded-lg bg-accent px-3 py-2 text-accent-ink disabled:opacity-50" disabled={!confirmStop || recovering || waitingForControl} onClick={() => recover(true)}>Reconnect and take control</button>}
          </div>
        </>}
      </div>}
      {note && <div className="mt-1">{t(note)}</div>}
    </div>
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
