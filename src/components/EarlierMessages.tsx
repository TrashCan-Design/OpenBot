import type { Ref } from "react";
import { t } from "@/lib/i18n";

export function EarlierMessages({ pending, hasEarlier, onLoad, sentinelRef, loadingColor }: {
  pending: boolean;
  hasEarlier: boolean;
  onLoad: () => void;
  sentinelRef: Ref<HTMLDivElement>;
  loadingColor: "text-ink-secondary" | "text-ink-tertiary";
}) {
  if (pending) {
    return (
      <div className={`flex items-center justify-center gap-2 py-3 text-xs ${loadingColor}`}>
        <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-accent border-t-transparent" />
        <span>{t("chat.loadingEarlier")}</span>
      </div>
    );
  }
  if (!hasEarlier) return null;
  return (
    <div ref={sentinelRef} className="flex justify-center">
      <button type="button" className="ui-pill" onClick={onLoad}>
        {t("chat.loadEarlier")}
      </button>
    </div>
  );
}
