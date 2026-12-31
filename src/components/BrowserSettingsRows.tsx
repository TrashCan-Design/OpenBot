import { useState } from "react";

import { browserAvailable, browserUnavailableReason, builtInBrowserEnabled } from "@/lib/feature-flags";
import { t } from "@/lib/i18n";
import { api, useStore, type ConfigStatus } from "@/state/store";
import { AdminOnly } from "./AdminOnly";
import { SettingRow, Switch } from "./SettingsPrimitives";

export function BuiltInBrowserRow() {
  const { state, dispatch } = useStore();
  const browser = builtInBrowserEnabled(state.config);
  const desktopBrowser = browserAvailable(state.config);
  const browserInstallable = state.config?.browserEngine?.installable === true;
  const browserBlockedOnWindows = window.ogb?.platform === "win32" && !desktopBrowser && !browserInstallable;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const toggle = async (next: boolean) => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const config: ConfigStatus = await api("/api/config", {
        method: "PATCH",
        body: JSON.stringify({ features: { browser: next } }),
      });
      dispatch({ type: "configStatus", config });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.experimental.error"));
    } finally {
      setSaving(false);
    }
  };

  return (<>
    <SettingRow
      title={t("settings.experimental.browserAria")}
      subtitle={desktopBrowser
        ? browser
        ? t("settings.experimental.browserOn")
        : t("settings.experimental.browserOff")
        : browserBlockedOnWindows
        ? t("settings.experimental.browserWindows")
        : browserUnavailableReason(state.config)}
      message={error ? <p role="alert" className="text-danger">{error}</p> : null}
    >
      <Switch
          checked={browser}
          aria-label={t("settings.experimental.browserAria")}
          disabled={saving || (!browser && !desktopBrowser && !browserInstallable)}
          onClick={() => void toggle(!browser)}
          className="disabled:cursor-wait disabled:opacity-50"
      />
    </SettingRow>
    <AdminOnly><BrowserCompatibilityRow /></AdminOnly>
  </>);
}

function BrowserCompatibilityRow() {
  const [status, setStatus] = useState<"idle" | "confirm" | "saving" | "done" | "error">("idle");
  const clear = async () => {
    if (status !== "confirm") { setStatus("confirm"); return; }
    setStatus("saving");
    try {
      await api("/api/browser-engine/reset-compatibility", { method: "POST", body: JSON.stringify({ confirm: true }) });
      setStatus("done");
    } catch { setStatus("error"); }
  };
  return (
    <SettingRow title="Browser compatibility" subtitle="Forget which browsers worked on each site for all bots. Sign-ins stay intact."
      message={status === "error" ? <p role="alert">{t("settings.experimental.error")}</p> : status === "done" ? <p role="status">Cleared</p> : null}>
      <button type="button" className="shrink-0 rounded-lg bg-control px-3 py-2 text-sm text-ink hover:brightness-110" disabled={status === "saving"}
        onClick={() => void clear()} onBlur={() => { if (status === "confirm") setStatus("idle"); }}>
        {status === "confirm" ? "Confirm reset" : "Reset"}
      </button>
    </SettingRow>
  );
}

/** browserEngine.engine: the bots' browsers run on OpenBot's own Chrome driver instead of agent-browser. */
export function NewBrowserSettings() {
  const { state, dispatch } = useStore();
  const engine = state.config?.browserEngine;
  const on = engine?.engine === "chrome";
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const toggle = async () => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const config: ConfigStatus = await api("/api/config", {
        method: "PATCH",
        body: JSON.stringify({ browserEngine: { engine: on ? "agent-browser" : "chrome" } }),
      });
      dispatch({ type: "configStatus", config });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.experimental.error"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-4 border-t border-hairline/30 pt-4" data-testid="new-browser-settings">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-[14px] font-medium text-ink">{t("settings.experimental.newBrowser")}</div>
          <div className="mt-0.5 text-[12px] leading-relaxed text-ink-secondary">{t("settings.experimental.newBrowserDetail")}</div>
        </div>
        <Switch
          checked={on}
          aria-label={t("settings.experimental.newBrowserAria")}
          disabled={saving}
          onClick={() => void toggle()}
          className="disabled:cursor-wait disabled:opacity-50"
        />
      </div>
      {engine?.engine === "dual" ? <p className="mt-2 text-[12px] text-ink-secondary" role="status">{[engine.native?.obscura.available ? "Obscura 0.2.8" : engine.native?.obscura.missing.join(", "), engine.native?.qutebrowser.available ? "Qutebrowser" : engine.native?.qutebrowser.missing.join(", ")].filter(Boolean).join(" · ") || engine.reason}</p> : null}
      {error ? <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p> : null}
    </div>
  );
}
