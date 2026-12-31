import { useEffect, useRef, useState } from "react";
import {
  OWNER_DEVICES_PATH, type OwnerDeviceChallenge, type OwnerDevicePreview,
  type OwnerDeviceRequest, type OwnerDeviceStatus, type OwnerFolderPermission,
} from "../../shared/owner-devices";
import { activeLocale, t } from "@/lib/i18n";
import { api } from "@/state/store";

const button = "cursor-pointer rounded-lg bg-inset px-3 py-2 text-[13px] font-medium text-ink disabled:cursor-not-allowed disabled:opacity-50";
const time = (stamp: number) => new Date(stamp).toLocaleString(activeLocale(), { dateStyle: "medium", timeStyle: "short" });

type Device = OwnerDeviceStatus["devices"][number];
type Review = OwnerDevicePreview & { device: Device };

export function OwnerDevices() {
  const [expanded, setExpanded] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [status, setStatus] = useState<OwnerDeviceStatus>();
  const [challenge, setChallenge] = useState<OwnerDeviceChallenge>();
  const [review, setReview] = useState<Review>();
  const [approved, setApproved] = useState(false);
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const current = useRef<AbortController | undefined>(undefined);

  useEffect(() => () => current.current?.abort(), []);
  useEffect(() => {
    if (!challenge) return;
    const timeout = setTimeout(() => setChallenge(undefined), Math.max(0, challenge.expiresAt - Date.now()));
    return () => clearTimeout(timeout);
  }, [challenge]);

  function reset() {
    setReview(undefined);
    setChallenge(undefined);
    setApproved(false);
    setCode("");
    setError(false);
  }

  async function send(input: OwnerDeviceRequest) {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setPending(true);
    reset();
    try {
      const result = await api<OwnerDeviceStatus | OwnerDeviceChallenge | OwnerDevicePreview>(OWNER_DEVICES_PATH, {
        method: "POST", body: JSON.stringify(input), signal: controller.signal, cache: "no-store",
      });
      if (controller.signal.aborted) return;
      if (input.action === "request" && "code" in result) setChallenge(result);
      else if (input.action === "preview" && "schedules" in result) {
        const device = status?.devices.find(item => item.id === input.deviceId && !item.current);
        if (!device) throw new Error();
        setReview({ ...result, device });
      } else if ("linked" in result && Array.isArray(result.devices)) setStatus(result);
      else throw new Error();
    } catch (cause) {
      if (controller.signal.aborted) return;
      setStatus(undefined);
      if (cause && typeof cause === "object" && "status" in cause && [401, 403, 404].includes(Number(cause.status))) {
        setUnavailable(true);
      } else setError(true);
    } finally {
      if (current.current === controller) {
        current.current = undefined;
        setPending(false);
      }
    }
  }

  if (unavailable) return null;
  const binding = status?.revision ? { environmentId: status.environmentId, revision: status.revision } : undefined;
  return <section className="mt-4 space-y-3 border-t border-hairline/60 pt-3 text-[13px] text-ink">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <button type="button" className={button} aria-expanded={expanded} disabled={pending} onClick={() => {
        setExpanded(!expanded);
        setStatus(undefined);
        if (!expanded) void send({ action: "status" });
        else reset();
      }}>{t("ownerDevices.title")}</button>
      {expanded && !review && <button type="button" className={button} disabled={pending}
        onClick={() => void send({ action: "status" })}>{t("workspaces.refresh")}</button>}
    </div>
    {error && <p role="alert" className="text-danger">{t("execution.error")}</p>}
    {expanded && status && <fieldset disabled={pending} className="min-w-0 space-y-3">
      <p className="text-ink-secondary">{t("ownerDevices.scope")}</p>
      {status.canInitialize && <button type="button" className={button}
        onClick={() => void send({ action: "initialize", environmentId: status.environmentId, revision: null, confirmed: true })}>
        {t("ownerDevices.start")}
      </button>}
      {binding && !status.linked && <>
        <p>{t("ownerDevices.instructions")}</p>
        {challenge && <output className="block space-y-1">
          <code className="block text-[18px] font-semibold tracking-wide" dir="ltr">{challenge.code}</code>
          <span className="text-ink-secondary">{t("ownerDevices.expires", { time: time(challenge.expiresAt) })}</span>
        </output>}
        <button type="button" className={button} onClick={() => void send({ action: "request", ...binding })}>
          {t("ownerDevices.request")}
        </button>
      </>}
      {binding && status.linked && !review && <>
        <ul className="divide-y divide-hairline/50">
          {status.devices.map(device => <li key={device.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0">
              <p className="break-words font-medium"><bdi>{device.label}</bdi> · <code>{device.id.slice(0, 8)}</code></p>
              <p className="text-[12px] text-ink-secondary">{t("ownerDevices.expires", { time: time(device.expiresAt) })}</p>
            </div>
            {device.current ? <span>{t("ownerDevices.current")}</span> :
              <button type="button" className={button} onClick={() => void send({ action: "preview", ...binding, deviceId: device.id })}>
                {t("ownerDevices.review")}
              </button>}
            {!device.current && device.folderChoices && <details className="w-full">
              <summary className="cursor-pointer break-words">{t("ownerDevices.folders", { computer: device.folderChoices.computer })}</summary>
              <p className="my-2 text-ink-secondary">{t("ownerDevices.folderScope")}</p>
              {device.folderChoices.folders.map(folder => {
                const change = (permission: OwnerFolderPermission) => void send({
                  action: "folder", ...binding, deviceId: device.id, folderId: folder.id,
                  folderRevision: device.folderChoices!.revision, permission, confirmed: true,
                });
                return <div key={folder.id} className="flex flex-wrap items-center gap-2 py-1">
                  <bdi className="w-full break-words">{folder.name} · {folder.permission === "edit" ? t("ownerDevices.editAllowed") :
                    folder.permission === "search" ? t("ownerDevices.searchAllowed") : t("ownerDevices.noAccess")}</bdi>
                  {folder.permission !== "search" && <button type="button" className={button}
                    onClick={() => change("search")}>{t("ownerDevices.allowSearch")}</button>}
                  {folder.editable && folder.permission !== "edit" && <button type="button" className={button}
                    onClick={() => change("edit")}>{t("ownerDevices.allowEdit")}</button>}
                  {folder.permission !== "none" && <button type="button" className={button}
                    onClick={() => change("none")}>{t("ownerDevices.stopSharing")}</button>}
                </div>;
              })}
            </details>}
          </li>)}
        </ul>
        <label className="block">
          {t("ownerDevices.code")}
          <input type="text" dir="ltr" autoComplete="off" spellCheck={false} maxLength={32} value={code}
            onChange={event => { setCode(event.target.value); setApproved(false); }}
            className="mt-2 block w-full rounded-lg border border-hairline bg-inset px-3 py-2 font-mono uppercase" />
        </label>
        <label className="flex gap-2">
          <input type="checkbox" checked={approved} className="accent-accent" onChange={event => setApproved(event.target.checked)} />
          {t("ownerDevices.confirmCode")}
        </label>
        <button type="button" disabled={!approved || !/^[a-z2-9]{12}$/i.test(code.replace(/[\s-]/g, ""))} className={button}
          onClick={() => void send({ action: "approve", ...binding, code, confirmed: true })}>{t("ownerDevices.link")}</button>
      </>}
      {binding && status.linked && review && <RemovalReview review={review} cancel={reset}
        submit={ids => void send({
          action: "revoke", ...binding, deviceId: review.device.id, scheduleRevision: review.scheduleRevision, confirmed: true,
          transfer: review.schedules.filter(item => item.transferable && ids.has(item.id)).map(({ id, revision }) => ({ id, revision })),
        })} />}
    </fieldset>}
  </section>;
}

function RemovalReview({ review, submit, cancel }: {
  review: Review;
  submit(ids: Set<string>): void;
  cancel(): void;
}) {
  const [selected, setSelected] = useState(new Set<string>());
  const [confirmed, setConfirmed] = useState(false);
  return <div className="space-y-3">
    <p className="font-medium"><bdi>{review.device.label}</bdi> · <code>{review.device.id.slice(0, 8)}</code></p>
    <p>{t("ownerDevices.transfer")}</p>
    {!!review.hidden && <p className="text-warning">{t("ownerDevices.hidden", { count: review.hidden })}</p>}
    <ul className="max-h-60 divide-y divide-hairline/50 overflow-auto">
      {review.schedules.map(item => <li key={item.id}>
        <label className="flex items-start gap-2 py-2">
          <input type="checkbox" className="mt-1 accent-accent" disabled={!item.transferable}
            checked={selected.has(item.id)} onChange={event => {
              const next = new Set(selected);
              if (event.target.checked) next.add(item.id);
              else next.delete(item.id);
              setSelected(next);
              setConfirmed(false);
            }} />
          <span className="min-w-0">
            <span className="block break-words text-[12px] text-ink-secondary">
              {time(item.at)} · <bdi>{item.groupName}</bdi> · <bdi>{item.threadTitle || t("task.untitledConversation")}</bdi>
            </span>
            <span dir="auto" className="block whitespace-pre-wrap break-words">{item.text}</span>
            {item.status === "uncertain" && <span className="text-warning">{t("room.schedule.uncertain")}</span>}
          </span>
        </label>
      </li>)}
    </ul>
    <label className="flex gap-2">
      <input type="checkbox" className="accent-accent" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
      {t("ownerDevices.confirmRemoval", { name: review.device.label })}
    </label>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} onClick={cancel}>{t("common.cancel")}</button>
      <button type="button" className={button + " text-danger"} disabled={!confirmed} onClick={() => submit(selected)}>
        {t("ownerDevices.remove")}
      </button>
    </div>
  </div>;
}
