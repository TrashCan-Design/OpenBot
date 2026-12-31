import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useStore } from "@/state/store";
import { chatAction, currentChat, emptyHistory, navigableBot, observeChat, type ChatLocation } from "@/lib/chat-history";
import { useReactor } from "@/lib/cloud-guest";
import { t } from "@/lib/i18n";

interface Navigation {
  tabs: ReadonlySet<string>;
  toggleTabs(id: string): void;
  open(target: ChatLocation): boolean;
  back?: ChatLocation;
  forward?: ChatLocation;
}
const NavigationContext = createContext<Navigation | null>(null);
export const useChatNavigation = () => useContext(NavigationContext);

export function ChatNavigation({ children }: { children: ReactNode }) {
  const { state, dispatch } = useStore();
  const reactor = useReactor();
  const scope = state.connected && state.hydrated ? JSON.stringify([reactor, state.config?.team?.id]) : null;
  const [history, setHistory] = useState(emptyHistory);
  const [tabs, setTabs] = useState<ReadonlySet<string>>(new Set());
  const requested = useRef<ChatLocation | undefined>(undefined);
  const pendingRoom = useRef<{ target: ChatLocation; previous: string } | undefined>(undefined);
  const composing = useRef<EventTarget | null>(null);

  useEffect(() => {
    const begin = (event: Event) => { composing.current = event.target; };
    const end = (event: Event) => { if (composing.current === event.target) composing.current = null; };
    document.addEventListener("compositionstart", begin, true);
    document.addEventListener("compositionend", end, true);
    document.addEventListener("blur", end, true);
    return () => {
      document.removeEventListener("compositionstart", begin, true);
      document.removeEventListener("compositionend", end, true);
      document.removeEventListener("blur", end, true);
    };
  }, []);

  useLayoutEffect(() => {
    if (tabs.size) {
      const kept = [...tabs].filter(id => scope !== null && history.scope === scope && !state.deletingBots[id]
        && state.bots.some(bot => bot.id === id && navigableBot(bot)));
      if (kept.length !== tabs.size) setTabs(new Set(kept));
    }
    const pending = pendingRoom.current;
    if (pending && scope !== null && scope === history.scope && !state.error
      && state.selectedId === pending.target.id && currentChat(state)?.threadId === pending.previous
      && chatAction(state, pending.target)) return;
    pendingRoom.current = undefined;
    const next = observeChat(history, state, scope, requested.current);
    if (next !== history) {
      requested.current = undefined;
      setHistory(next);
    }
  }, [history, scope, state, tabs]);

  const toggleTabs = (id: string) => setTabs((previous) => {
    const next = new Set(previous);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const ready = scope !== null && scope === history.scope;
  const active = ready && currentChat(state);
  const back = active ? history.entries[history.index - 1] : undefined;
  const forward = active ? history.entries[history.index + 1] : undefined;
  function open(target: ChatLocation) {
    if (!ready || composing.current) return false;
    const action = chatAction(state, target);
    if (!action) return false;
    requested.current = target === back || target === forward ? target : undefined;
    pendingRoom.current = undefined;
    if (action.type === "switchGroupTask" && (state.selectedId !== target.id || state.activeView !== "chat")) {
      const room = state.groups.find(group => group.id === target.id);
      if (!room) return false;
      pendingRoom.current = { target, previous: room.threadId };
      dispatch({ type: "select", id: target.id });
    }
    dispatch(action);
    return true;
  }
  return <NavigationContext.Provider value={ready ? { tabs, toggleTabs, open, back, forward } : null}>{children}</NavigationContext.Provider>;
}

export function ChatHistoryButtons() {
  const nav = useChatNavigation();
  if (!nav?.back && !nav?.forward) return null;
  return <>
    {(["back", "forward"] as const).map((step) => {
      const target = nav[step];
      const label = t(step === "back" ? "chat.history.back" : "chat.history.forward");
      const Icon = step === "back" ? ArrowLeft : ArrowRight;
      return <button key={step} type="button" aria-label={label} title={label} disabled={!target}
        onMouseDown={(event) => event.preventDefault()} onClick={() => target && nav.open(target)}
        className="flex size-7 shrink-0 items-center justify-center rounded-md text-ink-secondary enabled:hover:bg-raised enabled:hover:text-ink disabled:opacity-40">
        <Icon size={15} aria-hidden="true" />
      </button>;
    })}
  </>;
}
