import { AppWindow, Brain, FileText, Folder, Globe, Zap } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { t } from "@/lib/i18n";
import { usePageOpener } from "@/lib/page-open";
import { shortPath } from "@/lib/short-path";
import { SIDEBAR_INLINE, useMediaQuery } from "@/lib/use-media-query";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { useCanWriteIn } from "@/lib/cloud-guest";
import { isOwnerOrAdmin, readSessionState } from "@/lib/session";
import { appendComposerDraft } from "@/lib/drafts";
import { skillAuthoringEnabled } from "@/lib/feature-flags";
import { liveToolIds } from "@/lib/tool-liveness";
import { askText, runSkill, runSteps, runSummary, showRun, skillPrompt } from "@/lib/verify-steps";
import { useShowRunCard } from "@/lib/run-card-preferences";
import { api, openBotThread, useStore, visibleMessages, type Bot, type Message } from "@/state/store";
import { Select } from "../Select";
import { isArchived, orderedThreadList } from "../SidebarThreadRow";
import { AttachedFileChip } from "../AttachmentPreview";
import { recentChangedFiles, sharedFileReferences } from "../ComputerFilesPane";
import { useDesktopCapabilities } from "../DesktopCapabilities";
import { useManagedSkills } from "../bot-settings/SkillsSection";
import type { SimplePageId } from "./page-registry";
import { Card, CardLabel, NavRow } from "./rows";
import { panelMemoryNotes } from "./memory-notes";
import { useMemoryDoc } from "./use-memory-doc";

export interface LibraryItems {
  pages: Array<{ messageId: string; title: string; url: string }>;
  apps: Array<{ messageId: string; title: string }>;
  shared: Array<NonNullable<ReturnType<ReturnType<typeof sharedFileReferences>["get"]>>>;
  unshared: string[];
}

/** What the bot made in the open conversation, newest first: its live published pages, its apps, and its files. */
export function libraryItems(bot: Bot, messages: readonly Message[] = visibleMessages(bot)): LibraryItems {
  const pages: LibraryItems["pages"] = [];
  const apps: LibraryItems["apps"] = [];
  const seenPages = new Set<string>();
  for (const message of [...messages].reverse()) {
    const page = message.publishedPage;
    if (page?.state === "live" && page.url && !seenPages.has(page.url)) {
      seenPages.add(page.url);
      pages.push({ messageId: message.id, title: page.title || page.url, url: page.url });
    }
    if (message.kind === "app" && message.app?.doc) apps.push({ messageId: message.id, title: message.app.title });
  }
  const references = sharedFileReferences(bot);
  const shared: LibraryItems["shared"] = [];
  const seenFiles = new Set<string>();
  for (const reference of references.values()) {
    if (seenFiles.has(reference.file.path)) continue;
    seenFiles.add(reference.file.path);
    shared.push(reference);
  }
  const unshared = recentChangedFiles(bot).filter((path) => !references.has(path));
  return { pages, apps, shared, unshared };
}

const fileName = (path: string) => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);

export function LibraryTab({ bot, onOpen }: { bot: Bot; onOpen: (page: SimplePageId) => void }) {
  const { dispatch } = useStore();
  const owner = useOwnerOrAdmin();
  const { capabilities } = useDesktopCapabilities();
  const openPage = usePageOpener();
  const phone = !useMediaQuery(SIDEBAR_INLINE, true);
  const skills = useManagedSkills(bot);
  const memory = useMemoryDoc(bot);
  const { pages, apps, shared, unshared } = useMemo(() => libraryItems(bot), [bot]);
  const showInChat = (messageId: string) => {
    dispatch({ type: "focusMessage", threadId: bot.threadId, messageId });
    if (phone) dispatch({ type: "toggleSettings", open: false });
  };
  const skillsOn = skills.skills.filter((skill) => skill.enabled).length;
  const notes = memory.docs ? panelMemoryNotes(memory.docs).length : null;
  const memoryValue = bot.memoryEnabled === false ? t("botPanel.memory.off")
    : notes === null ? (memory.error ? t("botPanel.memory.nothingYet") : undefined)
    : notes === 0 ? t("botPanel.memory.nothingYet")
    : notes === 1 ? t("botPanel.memory.note") : t("botPanel.memory.notes", { count: notes });
  const keeps = (
    <Card anchor="keeps">
      <NavRow data-panel-page="memory" icon={Brain} title={t("botPanel.memoryRow")} value={memoryValue} onClick={() => onOpen("memory")} />
      <NavRow
        data-panel-page="skills"
        icon={Zap}
        title={t("botSettings.simple.skills")}
        value={skills.loading ? undefined : skillsOn > 0 ? skillsOn : t("botPanel.none")}
        onClick={() => onOpen("skills")}
      />
      <NavRow
        data-panel-page="folder"
        icon={Folder}
        title={t("computer.files.folder")}
        value={bot.cwd ? shortPath(bot.cwd, capabilities.host?.homeDir) : t("botPanel.folder.private")}
        onClick={() => onOpen("folder")}
      />
    </Card>
  );

  const more = owner && <OwnerOutputs key={`${bot.id}:${bot.threadId}`} bot={bot} />;
  if (pages.length + apps.length + shared.length + unshared.length === 0) {
    return (
      <div data-panel-tabpanel="library">
        <p data-panel-empty="library" className="px-3 py-7 text-center text-[13px] leading-[18px] text-ink-tertiary">
          {t("botPanel.library.empty")}
        </p>
        {more}
        {keeps}
      </div>
    );
  }
  return (
    <div data-panel-tabpanel="library">
      {pages.length > 0 && (
        <Card label={t("botPanel.library.pages")} anchor="pages">
          {pages.map((page) => (
            <NavRow key={page.url} data-panel-row="page" icon={Globe} title={<span className="block truncate">{page.title}</span>} hint={<span className="block truncate">{page.url}</span>} onClick={() => openPage(page.url)} />
          ))}
        </Card>
      )}
      {apps.length > 0 && (
        <Card label={t("botPanel.library.apps")} anchor="apps">
          {apps.map((app) => (
            <NavRow key={app.messageId} data-panel-row="app" icon={AppWindow} title={<span className="block truncate">{app.title}</span>} onClick={() => showInChat(app.messageId)} />
          ))}
        </Card>
      )}
      {shared.length + unshared.length > 0 && (
        <section data-panel-card="files">
          <CardLabel>{t("botPanel.library.files")}</CardLabel>
          <ul className="flex flex-col gap-1.5">
            {shared.map((reference) => (
              <li key={`${reference.message.messageId}:${reference.file.path}`} className="min-w-0">
                <AttachedFileChip file={reference.file} message={reference.message} linked={reference.file.linked} className="w-full max-w-none" />
              </li>
            ))}
            {unshared.map((path) => (
              <li key={path} title={t("computer.files.notSharedHint")} className="flex min-w-0 items-center gap-2 rounded-lg border border-hairline/40 px-2.5 py-2">
                <FileText size={14} className="shrink-0 text-ink-secondary" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{fileName(path)}</span>
                <span className="shrink-0 text-[11px] text-ink-tertiary">{t("computer.files.notShared")}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="mt-3 text-center text-[12px] text-ink-tertiary">{t("botPanel.library.scope")}</p>
      {more}
      {keeps}
    </div>
  );
}

function OwnerOutputs({ bot }: { bot: Bot }) {
  const { dispatch, state } = useStore();
  const [selected, setSelected] = useState("");
  const showCard = useShowRunCard();
  const canWrite = useCanWriteIn(bot.threadId, bot.yourAccess);
  const tasks = orderedThreadList((bot.tasks ?? []).filter((task) =>
    task.threadId !== bot.threadId && !task.routineRunId && !isArchived(task)));
  const task = tasks.find((item) => item.threadId === selected);
  const messages = useMemo(() => visibleMessages(bot), [bot]);
  const steps = useMemo(() => runSteps(messages, liveToolIds(messages, bot)), [messages, bot]);
  const counts = runSummary(steps);
  const canSave = canWrite && showCard && skillAuthoringEnabled(state.config)
    && state.instances.some((instance) => instance.instanceId === bot.modelSelection.instanceId && instance.capabilities?.agentsMcp)
    && !bot.busy && !bot.switchingTo && !bot.awaitingThreadSnapshot && showRun(steps)
    && counts.passed > 0 && counts.running === 0 && counts.unverified === 0 && !runSkill(messages, steps);
  if (!canSave && !tasks.length) return null;

  return (
    <section className="mt-3 flex flex-col gap-2">
      {canSave && (
        <Card>
          <NavRow icon={Zap} title={t("chat.verify.save")} hint={counts.label} onClick={() => {
            appendComposerDraft(`bot:${bot.id}:${bot.threadId}`, skillPrompt(steps, askText(messages)));
            dispatch({ type: "toggleSettings", open: false });
          }} />
        </Card>
      )}
      {tasks.length > 0 && (
        <Select aria-label={t("botPanel.library.other")} value={task?.threadId ?? ""} onChange={(event) => setSelected(event.target.value)}>
          <option value="">{t("botPanel.library.other")}</option>
          {tasks.map((item) => <option value={item.threadId} key={item.threadId}>{item.title || t("task.newShort")}</option>)}
        </Select>
      )}
      {task && <ThreadOutputs key={`${selected}:${task.updatedAt}`} bot={bot} threadId={selected} />}
    </section>
  );
}

type OutputPage = { messages: Message[]; activeLeafId?: string | null };

function ThreadOutputs({ bot, threadId }: { bot: Bot; threadId: string }) {
  const { dispatch } = useStore();
  const [page, setPage] = useState<OutputPage | null>();
  useEffect(() => {
    let cancelled = false;
    void readSessionState().then(async (session) => {
      if (cancelled || !isOwnerOrAdmin(session)) return null;
      return api<OutputPage>(`/api/threads/${encodeURIComponent(threadId)}/messages?limit=50`);
    }).then((result) => {
      if (!cancelled) setPage(result);
    }, () => {
      if (!cancelled) setPage(null);
    });
    return () => { cancelled = true; };
  }, [threadId]);
  if (page === undefined) return <p role="status">{t("botPanel.library.loading")}</p>;
  if (!Array.isArray(page?.messages) || (page.activeLeafId && !page.messages.some((message) => message.id === page.activeLeafId))) {
    return <p role="alert">{t("botPanel.library.unavailable")}</p>;
  }
  const { pages, apps, shared } = libraryItems({ ...bot, threadId, messages: page.messages, activeLeafId: page.activeLeafId ?? undefined });
  const outputs = [
    ...pages.map((item) => ({ ...item, icon: Globe })),
    ...apps.map((item) => ({ ...item, icon: AppWindow })),
    ...shared.map(({ file, message }) => ({ messageId: message.messageId, title: fileName(file.path), icon: FileText })),
  ];
  if (!outputs.length) return <p className="text-[13px] text-ink-tertiary">{t("botPanel.library.noRecent")}</p>;
  return (
    <Card label={t("botPanel.library.recent")}>
      {outputs.map(({ title, icon, messageId }, index) => (
        <NavRow key={`${messageId}:${index}`} icon={icon} title={<span className="block truncate">{title}</span>}
          hint={t("inbox.action.openInChat")} onClick={() => {
            openBotThread(dispatch, bot, threadId, false);
            dispatch({ type: "focusMessage", threadId, messageId });
            dispatch({ type: "toggleSettings", open: false });
          }} />
      ))}
    </Card>
  );
}
