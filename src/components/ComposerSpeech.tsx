import { useState } from "react";
import { AudioLines, Check, ChevronDown, Mic, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { useLocalSpeech } from "@/lib/use-local-speech";
import { SidebarPopoverMenu } from "./SidebarPopoverMenu";
import { SIMPLE_CONTROL } from "./composer-simple";

type LocalSpeech = ReturnType<typeof useLocalSpeech>;

export function SpeechStatus({ local }: { local: LocalSpeech }) {
  if (!local.enabled) return null;
  if (local.error) return (
    <div role="alert" className="pointer-events-auto mb-2 ml-auto flex w-fit items-center gap-2 rounded-xl bg-raised pl-3 text-[13px] text-ink">
      {local.error}
      <button type="button" className="p-2" onClick={local.reset} aria-label={t("common.close")}><X size={15} /></button>
    </div>
  );
  if (local.phase === "idle" && !local.voice) return null;
  const status = {
    idle: "composer.speech.review",
    starting: "composer.speech.starting",
    listening: "composer.speech.listening",
    speaking: "composer.speech.speaking",
    waiting: "composer.speech.waiting",
  } as const;
  return (
    <span role="status" className="sr-only">
      {t(status[local.phase])}
      {local.automatic && local.phase === "listening" && ` ${t("composer.speech.voiceHint")}`}
    </span>
  );
}

function ActiveWave({ local }: { local: LocalSpeech }) {
  return (
    <svg ref={local.meter} viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"
      className="speech-wave fill-current" data-phase={local.phase}>
      {[6, 14, 22, 10, 17, 6].map((height, index) => (
        <rect key={index} x={1 + 4 * index} y={12 - height / 2} width="2" height={height} rx="1"
          style={{ animationDelay: `${index * -137}ms` }} />
      ))}
    </svg>
  );
}

export function LocalSpeechButton({ local, allowVoice }: { local: LocalSpeech; allowVoice: boolean }) {
  const [voiceMode, setVoiceMode] = useState(false);
  const voice = allowVoice && voiceMode;
  const capturing = local.phase === "starting" || local.phase === "listening";
  const active = local.phase !== "idle" || local.voice;
  const split = allowVoice && !active;
  const label = active ? t(voice ? "composer.speech.cancel" : "composer.dictation.stop")
    : t(voice ? "composer.speech.voice" : "composer.dictation.start");
  const start = (speak: boolean) => {
    setVoiceMode(speak);
    local.listen(speak);
  };
  const modes = [
    { key: "dictate", label: t("composer.speech.dictate"), note: t("composer.speech.dictateHint"), icon: <AudioLines />, speak: false },
    { key: "voice", label: t("composer.speech.voice"), note: t("composer.speech.voiceHint"), icon: <AudioLines />, speak: true },
  ];
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <button type="button" aria-label={label} title={label}
        onClick={() => capturing ? local.finish() : active ? local.reset() : start(voice)}
        className={cn("grid size-8 place-items-center", split ? "rounded-l-3xl rounded-r-lg" : "rounded-full",
          active ? "bg-blue-500/15 text-blue-500" : "bg-control text-ink hover:bg-raised-hover")}>
        {active ? <ActiveWave local={local} /> : <AudioLines size={16} aria-hidden="true" />}
      </button>
      {split && <SidebarPopoverMenu
        ariaLabel={t("composer.speech.choose")}
        triggerTitle={t("composer.speech.choose")}
        triggerClassName="grid size-8 place-items-center rounded-l-lg rounded-r-3xl bg-control text-ink-secondary hover:bg-raised-hover hover:text-ink"
        renderTrigger={({ open }) => <ChevronDown size={13} className={cn("transition-transform", open && "rotate-180")} />}
        items={modes.map(({ speak, ...item }) => ({
          ...item, active: speak === voice, trailing: speak === voice ? <Check size={14} className="text-accent" /> : undefined,
          onSelect: () => start(speak),
        }))}
      />}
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
