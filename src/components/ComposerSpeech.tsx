import { Mic, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { startLiveCall } from "@/lib/live-call-media";
import type { useLocalSpeech } from "@/lib/use-local-speech";
import { SIMPLE_CONTROL } from "./composer-simple";

export function SpeechMenu({ local, target }: {
  local: ReturnType<typeof useLocalSpeech>;
  target?: { botId: string; threadId: string };
}) {
  if (!local.enabled || (!local.menu && !local.voice && !local.error && local.phase === "idle")) return null;
  return (
    <div className="pointer-events-auto mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-raised p-2 text-[13px] text-ink" role="group" aria-label={t("composer.speech.choose")}>
      {local.menu ? <>
        <button className="rounded-lg bg-ink/10 px-3 py-2" onClick={() => local.listen(false)}>{t("composer.speech.dictate")}</button>
        {target && <>
          <button className="rounded-lg px-3 py-2 hover:bg-ink/10" onClick={() => local.listen(true)}>{t("composer.speech.voice")}</button>
          <button className="rounded-lg px-3 py-2 hover:bg-ink/10" onClick={() => {
            local.reset();
            void startLiveCall(target);
          }}>{t("composer.speech.online")}</button>
        </>}
      </> : <span role="status">{local.error || t(local.phase === "idle" ? "composer.speech.review" : local.automatic && local.phase === "listening" ? "composer.speech.automatic" : `composer.speech.${local.phase}`)}</span>}
      <button className="ml-auto p-2" onClick={local.reset} aria-label={t("composer.speech.cancel")}><X size={15} /></button>
    </div>
  );
}

export function MicrophoneButton({ toggleMic, recording, simpleDock, plain }: {
  toggleMic: () => void;
  recording: boolean;
  simpleDock: boolean;
  plain: boolean;
}) {
  return (
    <button
      onClick={toggleMic}
      aria-label={recording ? t("composer.dictation.stop") : t("composer.dictation.start")}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full",
        simpleDock ? "size-7" : "size-8",
        recording
          ? "animate-pulse bg-danger/20 text-danger"
          : plain ? "text-ink-secondary hover:bg-raised hover:text-ink" : SIMPLE_CONTROL,
      )}
      title={recording ? t("composer.dictation.stopHint") : t("composer.dictation.hint")}
    >
      <Mic size={16} strokeWidth={1.75} absoluteStrokeWidth className="[&_rect]:fill-current" />
    </button>
  );
}
