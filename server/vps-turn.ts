import { newId } from "./contracts.ts";
import { permissionTimeout } from "./execution/approval-deadline.ts";
import { desktopKey } from "./execution/laptop-desktop.ts";
import { wakeVpsHost } from "./execution/worker-wake.ts";
import { optionCardsForTools } from "./message-db.ts";
import { buildNotification } from "./notify.ts";
import type { ApprovalBus } from "./peer-approval.ts";
import { floorBlockForToolCall } from "./safety-floor-gate.ts";
import { conversationLanguage, serverLine } from "./server-lines.ts";
import { sharedVpsOwnerId } from "./shared-vps.ts";
import type { SharedVpsSeat } from "./shared-vps-seat.ts";
import type { BotRecord, Store } from "./store.ts";
import type { TurnOwner, TurnResources } from "./turn-resources.ts";
import { vpsSshAlias, type AppConfig } from "./config.ts";
import { inspectVpsForAuto, vpsComputerAction } from "./vps-computer.ts";
import { configuredVpsPower } from "./vps-power.ts";

interface Turn {
  bot: BotRecord;
  owner: TurnOwner;
  resources: TurnResources;
  seat: SharedVpsSeat;
  bus: ApprovalBus;
  full(): boolean;
  current(): boolean;
}

const tool = "start_shared_vps_host";
const pending = new Map<string, { threadId: string; finish(allowed: boolean, cancelled?: boolean): void }>();

export function answerPowerAsk(id: string, behavior: string) {
  const ask = pending.get(id);
  if (!ask) return false;
  ask.finish(behavior === "allow");
  return true;
}

export function cancelPowerAsks(threadId: string) {
  for (const ask of pending.values()) if (ask.threadId === threadId) ask.finish(false, true);
}

export function dismissPowerAsks(store: Store) {
  let count = 0;
  for (const { threadId, messageId } of optionCardsForTools([tool])) {
    const card = store.messagesFor(threadId).find(row => row.id === messageId)?.card;
    if (!card?.requestId || card.answered || card.dismissed || pending.has(card.requestId)) continue;
    if (store.patchMessage(threadId, messageId, { card: { ...card, answered: "deny", dismissed: true } })) count++;
  }
  return count;
}

function approvePower(turn: Turn, automatic: boolean): Promise<boolean> {
  const { bot, owner: { threadId }, bus: { store, notify } } = turn;
  const language = conversationLanguage(threadId);
  const title = serverLine(language, "server.vps.start");
  const subtitle = serverLine(language, "server.vps.charges", { bot: bot.name });
  if (automatic) return Promise.resolve(!floorBlockForToolCall({ threadId, botId: bot.id, tool, summary: title, input: {} }));
  const room = store.groupByThread(threadId);
  const requestId = newId();
  const message = store.appendMessage(threadId, {
    role: "bot", kind: "options",
    ...(room ? { from: { botId: bot.id, name: bot.name, color: bot.color } } : {}),
    card: { tool, requestId, title, subtitle, options: ["Allow once", "Deny"], requestType: "permission" },
  });
  return new Promise(resolve => {
    const timer = setTimeout(() => pending.get(requestId)?.finish(false, true), permissionTimeout(threadId));
    timer.unref?.();
    pending.set(requestId, {
      threadId,
      finish(allowed, cancelled = false) {
        if (!pending.delete(requestId)) return;
        clearTimeout(timer);
        const card = store.messagesFor(threadId).find(row => row.id === message.id)?.card;
        if (!card || card.requestId !== requestId || card.answered || card.dismissed) return resolve(false);
        const saved = store.patchMessage(threadId, message.id, {
          card: { ...card, answered: allowed ? "allow" : "deny", dismissed: cancelled },
        });
        resolve(!!saved && allowed);
      },
    });
    notify?.(buildNotification("approval", bot, threadId, title, {
      avatarUrl: bot.avatarUrl, ...(room && !room.dm ? { group: { id: room.id, name: room.name } } : {}),
    }));
  });
}

export async function prepareTurnVps(config: AppConfig, desktop: string, turn: Turn,
  powerFor = configuredVpsPower, inspect = inspectVpsForAuto, lifecycle = vpsComputerAction) {
  const { bot, owner, seat, resources } = turn;
  const alias = vpsSshAlias(config);
  if (!alias || !bot.autoStartVps || desktop !== sharedVpsOwnerId(alias)) return lifecycle("provision", config, desktop);
  const power = powerFor(alias, bot.id);
  if (!power) return lifecycle("provision", config, desktop);
  const key = desktopKey(bot, alias);
  const { computer, cloudBackend, vpsDesktopMode } = bot;
  const status = await inspect(config, desktop);
  if (status.daemonUp) {
    if (!turn.current() || seat.recovering(alias) || seat.requested(alias)) throw new Error("VPS preparation cancelled");
    return lifecycle("provision", config, desktop);
  }
  const automatic = turn.full();
  const current = () => {
    const { store } = turn.bus;
    const live = store.projectBotForTask(bot.id, owner.threadId) ?? store.bot(bot.id);
    return !!live && !!key && live.computer === computer && live.cloudBackend === cloudBackend &&
      live.vpsDesktopMode === vpsDesktopMode && desktopKey(live, alias) === key && turn.current() && (!automatic || turn.full());
  };
  return wakeVpsHost({
    alias, owner, seat, resources, config, status, current, signal: new AbortController().signal,
    async step(step) {
      if (step.action === "request") return await approvePower(turn, automatic) ? "allow" : "deny";
      if (step.action !== "complete") return "stopped";
      if (step.ok) turn.bus.store.appendMessage(owner.threadId, {
        role: "bot", kind: "text", text: serverLine(conversationLanguage(owner.threadId), "server.vps.started"),
        from: { botId: bot.id, name: bot.name, color: bot.color },
      });
      return "received";
    },
  }, power, inspect, lifecycle);
}
