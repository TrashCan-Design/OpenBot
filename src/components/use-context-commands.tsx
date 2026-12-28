import { useState } from "react";
import { contextCommands, type SlashSkill } from "@/lib/composer-commands";
import { compactedSinceReading } from "@/lib/context-warning";
import { t } from "@/lib/i18n";
import { contextDetail, contextShare } from "@/lib/usage";
import { visibleMessages, type Bot } from "@/state/store";
import { ConfirmDialog } from "./ConfirmDialog";
import { useCompact } from "./ContextWarning";

export function useContextCommands(bot: Bot | undefined, blocked: boolean, skills: readonly SlashSkill[], active: boolean) {
  const [target, setTarget] = useState<{ botId: string; threadId: string; mode: "compact" | "context" }>();
  const { pending, run } = useCompact();
  const usage = bot?.tasks?.find(task => task.threadId === bot.threadId)?.usage;
  const available = bot && !bot.switchingTo && usage && (active || target);
  const messages = available ? visibleMessages(bot) : [];
  const detail = available && !compactedSinceReading(messages) ? contextDetail(usage) : null;
  const percent = detail && usage ? contextShare(usage)?.percent : undefined;
  const canCompact = Boolean(detail && percent !== undefined && messages.length && !blocked && !pending && !bot?.busy);
  const items = contextCommands(skills, detail, canCompact ? t("contextWarning.compactNow") : null);
  const close = () => setTarget(undefined);
  const compact = target?.mode === "compact";
  const current = bot && target && target.botId === bot.id && target.threadId === bot.threadId;
  const dialog = current && detail && (!compact || canCompact) ? (
    <ConfirmDialog open tone="neutral" title={compact ? t("contextWarning.compactNow") : t("chat.usage.menu")}
      body={compact ? t("contextWarning.threadHint", { name: bot.name, percent: percent! }) : detail}
      cancelLabel={t("common.cancel")} confirmLabel={compact ? t("contextWarning.compactNow") : t("common.ok")}
      onCancel={close} onConfirm={() => {
        close();
        if (compact && canCompact) run(`/api/bots/${bot.id}/compact`, { threadId: target.threadId });
      }} />
  ) : null;
  const open = (mode: "compact" | "context") => {
    if (bot && items.some(item => item.id === mode)) setTarget({ botId: bot.id, threadId: bot.threadId, mode });
  };
  return { items, open, dialog };
}
