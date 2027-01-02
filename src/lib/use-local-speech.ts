import { useEffect, useRef, useState } from "react";
import type { Message } from "@/state/store";
import { t } from "./i18n";

export function spokenAnswer(messages: Message[], sendId: string) {
  const source = messages.findLast(m => m.role === "user" && m.sendId === sendId);
  if (!source || source.steered) return;
  return messages.find(m => m.role === "bot" && m.kind === "text" && m.turnTerminal && m.turnSucceeded !== undefined &&
    m.requestMessageId === source.id);
}

export function speechText(text: string) {
  return text.slice(0, 8000).replace(/```[\s\S]*?(?:```|$)/g, "")
    .replace(/\[([^\]\n]+)\]\([^)]*\)/g, "$1").replace(/https?:\/\/\S+/g, "")
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, "").replace(/[*#`_]/g, "").trim().slice(0, 1200);
}

export function useLocalSpeech(draftId: string, text: string, edit: (value: string) => void, messages: Message[], blocked: boolean, eligible = true, busy = false) {
  const bridge = window.ogb?.localSpeech;
  const meter = useRef<SVGSVGElement>(null);
  const [voice, setVoice] = useState(false);
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<"starting" | "listening" | "speaking" | "waiting" | "resuming" | "idle">("idle");
  const session = useRef<string | undefined>(undefined);
  const [automatic, setAutomatic] = useState(false);
  const [completed, setCompleted] = useState<string | undefined>(undefined);
  const pending = useRef<string | undefined>(undefined);
  const active = useRef<{ id: string; unsubscribe?: () => void } | undefined>(undefined);
  const current = useRef({ draftId, text, edit, blocked, eligible, busy });
  current.current = { draftId, text, edit, blocked, eligible, busy };
  function cancel() {
    const task = active.current;
    active.current = undefined;
    pending.current = undefined;
    task?.unsubscribe?.();
    const voiceId = session.current;
    session.current = undefined;
    const id = task?.id ?? voiceId;
    if (id) void bridge?.run({ id, mode: "cancel", voiceId }).catch(() => {});
    setAutomatic(false);
    setCompleted(undefined);
    setVoice(false);
    setPhase("idle");
  }
  function reset() {
    cancel();
    setError("");
  }
  useEffect(() => {
    if (!bridge) return;
    reset();
    const hide = () => { if (document.hidden) reset(); };
    document.addEventListener("visibilitychange", hide);
    return () => { document.removeEventListener("visibilitychange", hide); cancel(); };
  }, [draftId, blocked, bridge]);

  function start(read: string | undefined, withVoice: boolean) {
    if (!bridge || current.current.blocked || document.hidden) return;
    const id = crypto.randomUUID();
    const base = current.current.text;
    if (!read && withVoice) session.current ??= id;
    const voiceId = session.current;
    const auto = !!voiceId && !read && !base && current.current.eligible && !current.current.busy;
    setAutomatic(auto);
    let last = base;
    let paused = false;
    const live = () => active.current?.id === id && current.current.draftId === draftId;
    setPhase(read ? "speaking" : "starting");
    const unsubscribe = read ? undefined : bridge.subscribe(line => {
      if (!live() || line.id !== id || current.current.text !== last || document.hidden) return;
      if (line.ready) setPhase("listening");
      if (line.level !== undefined && Number.isFinite(line.level)) {
        meter.current?.style.setProperty("--speech-level", String(Math.min(1, Math.max(0, line.level))));
      }
      if (!line.text?.trim()) {
        if (line.partial === false && last !== base) {
          paused = false;
          current.current.text = last = base;
          current.current.edit(base);
          setVoice(false);
        }
        return;
      }
      last = base ? base + (/\s$/.test(base) ? "" : " ") + line.text : line.text;
      paused = line.partial === false && line.paused === true;
      current.current.text = last;
      current.current.edit(last);
      setVoice(withVoice);
    });
    active.current = { id, unsubscribe };
    void bridge.run({ id, mode: read ? "read" : "listen", text: read, voiceId }).catch(() => false).then(ok => {
      if (!live()) return;
      unsubscribe?.();
      active.current = undefined;
      setPhase("idle");
      setAutomatic(false);
      if (!ok || current.current.blocked || document.hidden) {
        reset();
        if (!ok) setError(t("composer.speech.failed"));
      } else if (read) {
        if (voiceId && session.current === voiceId) setPhase("resuming");
        else reset();
      } else if (last === base) {
        reset();
        setError(t("composer.speech.empty"));
      } else if (auto && paused && current.current.text === last && current.current.eligible && !current.current.busy) {
        setCompleted(last);
      }
    });
  }

  useEffect(() => {
    if (phase !== "resuming" || !session.current) return;
    if (!eligible || text || blocked) return reset();
    if (!busy) return start(undefined, true);
    const timer = setTimeout(reset, 5000);
    return () => clearTimeout(timer);
  }, [phase, eligible, text, blocked, busy]);
  useEffect(() => {
    if (!pending.current || blocked || phase !== "waiting") return;
    const answer = spokenAnswer(messages, pending.current);
    if (!answer) return;
    pending.current = undefined;
    const line = answer.turnSucceeded === false ? "" : speechText(answer.text ?? "");
    if (line) start(line, false);
    else reset();
  }, [messages, phase, blocked]);
  useEffect(() => {
    if (phase !== "waiting") return;
    const id = pending.current;
    const timer = setTimeout(() => { if (id && pending.current === id) reset(); }, 180_000);
    return () => clearTimeout(timer);
  }, [phase]);
  useEffect(() => {
    if (!text) setVoice(false);
  }, [text]);
  return {
    enabled: !!bridge, meter, voice, error, phase: phase === "resuming" ? "waiting" as const : phase, cancel, reset, automatic, completed,
    takeCompleted: () => {
      setCompleted(undefined);
      return !!session.current && !document.hidden && !blocked && eligible && !busy && !!completed && completed === text;
    },
    listen: (speak: boolean) => { reset(); start(undefined, speak); },
    finish: () => {
      const task = active.current;
      if (session.current) reset();
      else if (task) void bridge?.run({ id: task.id, mode: "finish" }).catch(() => {
        if (active.current === task) reset();
      });
    },
    sent: (id: string, speak: boolean) => {
      if (!speak || active.current) reset();
      setCompleted(undefined);
      setVoice(false);
      if (speak) {
        pending.current = id;
        setPhase("waiting");
      }
    },
    failed: (id: string) => { if (pending.current === id) reset(); },
  };
}
