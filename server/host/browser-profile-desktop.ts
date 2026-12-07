import { browserEngineKind } from "../browser/config.ts";
import { browserProfilePartitionTarget, type AppConfig } from "../config.ts";
import { vpsSshAliasForBot } from "../vps-hosts.ts";
import { browserRecipientDataDir, browserRecipientOwnerId, type BrowserProfileIdentity } from "../browser-profile-scope.ts";

import { perBotLocalVmTarget } from "../container-computer.ts";
import type { BotRecord } from "../store.ts";
import { createNativeDesktopAdmission, type NativeDesktopAdmissionDeps } from "./native-browser-admission.ts";
import { createNativeBrowserProvider } from "./native-browser.ts";
import type { DualBrowserContext } from "./dual-browser.ts";
import { vpsDesktopConnection } from "../vps-computer.ts";
import type { DesktopTarget } from "../routes/desktop-viewer.ts";
import { viewerTargetId } from "../../shared/desktop-viewer.ts";
import type { RequestAuth } from "../request-auth.ts";

export function profileTeamThreadAuthorized(botId: string, audience: string, hasTask: boolean, members: readonly string[] = []): boolean {
  return audience === "team" && (hasTask || members.includes(botId));
}

type ProfileBot = Pick<BotRecord, "id" | "browser" | "browserProfile" | "cloudBackend" | "vpsDesktopMode" | "vpsAlias">;

export function nativeProfileForBot(config: AppConfig, bot: ProfileBot | null | undefined): BrowserProfileIdentity | undefined {
  if (!bot || bot.browser === false || browserEngineKind(config) !== "dual" || !bot.browserProfile || bot.browserProfile === "guest") return;
  const profile = config.browserProfiles?.find(entry => entry.id === bot.browserProfile);
  if (!profile || profile.browser === "chrome") return;
  return browserProfilePartitionTarget(config, profile.id) ?? undefined;
}

export function profileDesktop(config: AppConfig, dataDir: string, bot: ProfileBot | null | undefined) {
  const profile = nativeProfileForBot(config, bot);
  if (!profile || !bot) return;
  const scope = { botId: bot.id, profile }, ownerId = browserRecipientOwnerId(scope);
  const target = perBotLocalVmTarget(ownerId, browserRecipientDataDir(dataDir, scope));
  const alias = bot.cloudBackend === "vps" ? vpsSshAliasForBot(config, bot) : null;
  const resource = bot.cloudBackend === "vps" ? `computer:vps:${alias ?? "unconfigured"}:${ownerId}` : `computer:vm:${target.key}`;
  return { profile, ownerId, target, alias, resource, controlKey: resource };
}

/** A recipient cannot silently move between members' physical desktops. */
export function assertProfileDesktopMembers(config: AppConfig, dataDir: string, bot: ProfileBot, members: readonly ProfileBot[]): void {
  const expected = profileDesktop(config, dataDir, bot);
  if (!expected) return;
  for (const member of members) {
    const actual = profileDesktop(config, dataDir, member);
    if (actual?.profile.partitionId === expected.profile.partitionId && actual.resource !== expected.resource) throw new Error("Bots sharing a browser profile must use the same Linux desktop host.");
  }
}

export function profileControlMembers(config: AppConfig, dataDir: string, key: string, bots: readonly BotRecord[]): string[] {
  return [...new Set(bots.filter(bot => profileDesktop(config, dataDir, bot)?.controlKey === key).map(bot => bot.id))];
}

export function assertProfileDesktopAudience(config: AppConfig, bot: ProfileBot | null | undefined, audience: string): void {
  if (nativeProfileForBot(config, bot) && audience !== "team") throw Object.assign(new Error("Shared browser desktops are available only to team conversations."), { status: 409 });
}

export async function runProfileDesktopAction(deps: {
  current(): void;
  idle(): void;
  close(current: () => void): Promise<boolean>;
  claim(): () => void;
  run(current: () => void): Promise<void>;
}): Promise<void> {
  const current = () => { deps.current(); deps.idle(); };
  current();
  if (!await deps.close(current)) throw Object.assign(new Error("The shared browser is busy or its close could not be verified."), { status: 409 });
  current();
  const release = deps.claim();
  try { deps.current(); await deps.run(deps.current); deps.current(); }
  finally { release(); }
}

export function createProfileDesktopLifecycle(deps: {
  config: AppConfig;
  dataDir: string;
  bot(id: string): BotRecord | null | undefined;
  bots(): readonly BotRecord[];
  authorized(bot: BotRecord, thread: string): boolean;
  session(bot: BotRecord): string;
  provision(context: DualBrowserContext, current: () => void): Promise<void>;
  idle(bot: BotRecord, physical: NonNullable<ReturnType<typeof profileDesktop>>, session: string): void;
  close(session: string, current: () => void, actor: BotRecord): Promise<boolean>;
  claim(physical: NonNullable<ReturnType<typeof profileDesktop>>): () => void;
  stop(bot: BotRecord, physical: NonNullable<ReturnType<typeof profileDesktop>>): Promise<void>;
}) {
  async function prepare(bot: BotRecord, threadId: string | undefined, current: () => void): Promise<void> {
    const physical = profileDesktop(deps.config, deps.dataDir, bot); if (!physical) return;
    const thread = threadId ?? bot.threadId;
    const guard = () => {
      current(); const fresh = deps.bot(bot.id), target = profileDesktop(deps.config, deps.dataDir, fresh);
      if (!fresh || target?.resource !== physical.resource || target.profile.profileId !== physical.profile.profileId || !deps.authorized(fresh, thread)) throw new Error("The shared profile desktop assignment changed.");
    };
    guard(); assertProfileDesktopMembers(deps.config, deps.dataDir, bot, deps.bots());
    await deps.provision({ botId: bot.id, threadId: thread, session: deps.session(bot), dataDir: deps.dataDir, profile: physical.profile }, guard); guard();
  }
  async function action(bot: BotRecord, action: "run" | "start" | "stop", current: () => void): Promise<void> {
    const physical = profileDesktop(deps.config, deps.dataDir, bot); if (!physical) throw new Error("The named browser desktop is unavailable.");
    const session = deps.session(bot);
    const guard = () => {
      current(); const fresh = deps.bot(bot.id);
      if (!fresh || profileDesktop(deps.config, deps.dataDir, fresh)?.resource !== physical.resource || !deps.authorized(fresh, bot.threadId)) throw Object.assign(new Error("The named browser desktop assignment changed."), { status: 409 });
    };
    await runProfileDesktopAction({ current: guard, idle: () => deps.idle(bot, physical, session), close: check => deps.close(session, check, bot), claim: () => deps.claim(physical),
      run: async check => { if (action === "stop") await deps.stop(bot, physical); else await prepare(bot, bot.threadId, check); check(); },
    });
  }
  return { prepare, action };
}

export function profileDesktopIsWatched(config: AppConfig, dataDir: string, bot: BotRecord | null | undefined, bots: readonly BotRecord[], watched: (bot: BotRecord) => boolean): boolean {
  const physical = profileDesktop(config, dataDir, bot);
  return (physical ? bots.filter(member => profileDesktop(config, dataDir, member)?.resource === physical.resource) : bot ? [bot] : []).some(watched);
}

export function profileResourceIsChanging(config: AppConfig, dataDir: string, resource: string, bots: readonly BotRecord[], session: (bot: BotRecord) => string, changing: (bot: BotRecord) => boolean): boolean {
  return bots.some(bot => {
    const physical = profileDesktop(config, dataDir, bot);
    return Boolean(physical && (physical.resource === resource || `browser:${session(bot)}` === resource) && changing(bot));
  });
}

export function profileDesktopMutationBusy(config: AppConfig, dataDir: string, profileId: string, bots: readonly BotRecord[], deps: {
  sessionLive(partitionId: string): boolean;
  resourceBusy(resource: string): boolean;
  controlHeld(key: string): boolean;
  controlOwnerHeld?(ownerId: string): boolean;
  memberBusy(bot: BotRecord): boolean;
}): boolean {
  const physical = profileDesktop(config, dataDir, { id: "profile-mutation", browserProfile: profileId });
  return Boolean(physical && (deps.sessionLive(physical.profile.partitionId) || deps.resourceBusy(physical.resource) || deps.controlHeld(physical.controlKey) || deps.controlOwnerHeld?.(physical.ownerId) || bots.some(bot => {
    const target = profileDesktop(config, dataDir, bot);
    return target?.profile.partitionId === physical.profile.partitionId && (deps.resourceBusy(target.resource) || deps.controlHeld(target.controlKey) || deps.memberBusy(bot));
  })));
}

interface ProfileDesktopHostDeps {
  config: AppConfig;
  dataDir: string;
  bot(id: string): BotRecord | null | undefined;
  bots(): readonly BotRecord[];
  localTarget(botId: string, threadId: string): ReturnType<typeof perBotLocalVmTarget>;
  desktopOwner(bot: BotRecord): string;
  controlHeld(bot: BotRecord): boolean;
  browserHeld(session: string): boolean;
  personHeld(resource: string): boolean;
  threadAuthorized(bot: BotRecord, threadId: string): boolean;
  session(bot: BotRecord, threadId: string): string;
  busy(context: DualBrowserContext, bot: BotRecord): boolean;
  admission: Pick<NativeDesktopAdmissionDeps, "resources" | "generations" | "audienceOf" | "boundComputer" | "bind">;
}

export function createProfileDesktopAdmission(deps: ProfileDesktopHostDeps) {
  function actorCurrent(context: DualBrowserContext): void {
    if (!context.profile) return;
    const bot = deps.bot(context.botId), profile = nativeProfileForBot(deps.config, bot);
    if (!bot || context.dataDir !== deps.dataDir || profile?.profileId !== context.profile.profileId || profile.partitionId !== context.profile.partitionId ||
      deps.admission.audienceOf(context.threadId) !== "team" || !deps.threadAuthorized(bot, context.threadId) || deps.session(bot, context.threadId) !== context.session) throw new Error("The shared browser actor or conversation is no longer assigned.");
  }
  function physicalActor(context: DualBrowserContext): BotRecord {
    const bot = deps.bot(context.botId);
    if (bot && (!context.profile || nativeProfileForBot(deps.config, bot)?.partitionId === context.profile.partitionId)) {
      assertProfileDesktopMembers(deps.config, deps.dataDir, bot, deps.bots()); return bot;
    }
    const member = context.profile && deps.bots().find(candidate => nativeProfileForBot(deps.config, candidate)?.partitionId === context.profile!.partitionId);
    if (!member) throw new Error("The browser has no assigned desktop member.");
    assertProfileDesktopMembers(deps.config, deps.dataDir, member, deps.bots()); return member;
  }
  const admission = createNativeDesktopAdmission({
    ...deps.admission,
    resource: context => {
      const bot = physicalActor(context);
      return profileDesktop(deps.config, deps.dataDir, bot)?.resource ?? (bot.cloudBackend === "vps"
        ? `computer:vps:${vpsSshAliasForBot(deps.config, bot)}:${deps.desktopOwner(bot)}` : `computer:vm:${deps.localTarget(bot.id, context.threadId).key}`);
    },
    humanHeld: (context, resource) => deps.personHeld(resource) || deps.controlHeld(physicalActor(context)) || deps.browserHeld(context.session),
    humanControls: context => deps.controlHeld(physicalActor(context)) || deps.browserHeld(context.session),
    viewerControls: (context, resource) => deps.browserHeld(context.session) && !deps.personHeld(resource) && !deps.controlHeld(physicalActor(context)),
    busy: context => deps.busy(context, physicalActor(context)),
  });
  const currentFor = (context: DualBrowserContext, current: () => void) => () => { current(); actorCurrent(context); };
  return {
    ...admission,
    guestCurrent(context: DualBrowserContext): void { actorCurrent(context); admission.guestCurrent(context); },
    guestEgressCurrent(context: DualBrowserContext): void { actorCurrent(context); admission.guestEgressCurrent(context); },
    guestExportCurrent(context: DualBrowserContext): void { actorCurrent(context); admission.guestExportCurrent(context); },
    guestViewerCurrent(context: DualBrowserContext): void { actorCurrent(context); admission.guestViewerCurrent(context); },
    guestAdmit(context: DualBrowserContext, current: () => void) { actorCurrent(context); return admission.guestAdmit(context, currentFor(context, current)); },
    guestViewerAdmit(context: DualBrowserContext, current: () => void) { actorCurrent(context); return admission.guestViewerAdmit(context, currentFor(context, current)); },
  };
}

export function createProfileDesktopHost(deps: ProfileDesktopHostDeps) {
  const admission = createProfileDesktopAdmission(deps);
  const provider = createNativeBrowserProvider({
    ...admission, cfg: deps.config, localTarget: deps.localTarget,
    botComputer: botId => { const bot = deps.bot(botId); return bot?.cloudBackend === "vps" ? "vps" : bot?.computer; },
    vpsAlias: botId => { const bot = deps.bot(botId); return bot ? vpsSshAliasForBot(deps.config, bot) : null; },
    vpsMode: botId => deps.bot(botId)?.vpsDesktopMode ?? "per-bot",
  });
  return { provider, close: admission.closeAll };
}

export function profileDesktopViewers(deps: {
  config: AppConfig;
  dataDir: string;
  bot(id: string): BotRecord | null | undefined;
  targets(): ReturnType<typeof perBotLocalVmTarget>[];
  targetFor(botId: string, threadId?: string): ReturnType<typeof perBotLocalVmTarget>;
  local(target: ReturnType<typeof perBotLocalVmTarget>): DesktopTarget;
  owner(bot: BotRecord): string;
  controlKey(bot: BotRecord): string;
  held(key: string): boolean;
  owns(key: string, lease: string): boolean;
  threadExists(botId: string, threadId: string): boolean;
  shared: { allows(alias: string, session: string): boolean; owns(alias: string, lease: string): boolean; touchCurrent(alias: string): void };
}) {
  const sharedAlias = (bot: BotRecord) => !nativeProfileForBot(deps.config, bot) && bot.cloudBackend === "vps" && bot.vpsDesktopMode === "shared" ? vpsSshAliasForBot(deps.config, bot) : null;
  return {
    requiresLease(id: string): boolean {
      if (id.startsWith("vps/")) return Boolean(nativeProfileForBot(deps.config, deps.bot(id.slice(4))));
      return deps.targets().some(target => viewerTargetId(target) === id && deps.config.browserProfiles?.some(profile => {
        const scoped = profileDesktop(deps.config, deps.dataDir, { id: "profile-viewer", browserProfile: profile.id });
        return scoped?.target.key === target.key;
      }));
    },
    authorize(id: string, auth: RequestAuth): boolean {
      const bot = id.startsWith("vps/") ? deps.bot(id.slice(4)) : undefined, alias = bot && sharedAlias(bot);
      return !alias || deps.shared.allows(alias, auth.kind === "session" ? auth.session.id : "loopback");
    },
    target(id: string): DesktopTarget | undefined {
      if (id.startsWith("vps/")) {
        const botId = id.slice(4), bot = deps.bot(botId);
        if (bot?.cloudBackend !== "vps") return;
        const owner = deps.owner(bot), alias = vpsSshAliasForBot(deps.config, bot), key = deps.controlKey(bot);
        const current = () => {
          const fresh = deps.bot(botId);
          if (!fresh || fresh.cloudBackend !== "vps" || deps.owner(fresh) !== owner || vpsSshAliasForBot(deps.config, fresh) !== alias || deps.controlKey(fresh) !== key) throw new Error("The VPS desktop assignment changed.");
        };
        return { key: JSON.stringify([id, alias, owner, key]), resolve: async () => {
          current(); const connection = await vpsDesktopConnection(owner, current);
          if (!connection) throw Object.assign(new Error("VPS viewer is not open"), { status: 409 });
          const shared = sharedAlias(bot);
          return shared ? { ...connection, touch: () => deps.shared.touchCurrent(shared), live: () => connection.live() && deps.held(key) } : connection;
        } };
      }
      const target = deps.targets().find(target => viewerTargetId(target) === id);
      return target && deps.local(target);
    },
    lease(id: string, botId: string, lease: string, threadId?: string): (() => boolean) | undefined {
      const bot = deps.bot(botId);
      if (!bot) return;
      const selectedThread = threadId ?? bot.threadId;
      if (!deps.threadExists(botId, selectedThread)) return;
      const key = deps.controlKey(bot), owner = deps.owner(bot), alias = vpsSshAliasForBot(deps.config, bot), shared = sharedAlias(bot);
      if (bot.cloudBackend === "vps" ? id !== `vps/${botId}` : viewerTargetId(deps.targetFor(botId, selectedThread)) !== id) return;
      const holds = () => {
        const fresh = deps.bot(botId);
        if (!fresh || deps.controlKey(fresh) !== key || deps.owner(fresh) !== owner || !deps.threadExists(botId, selectedThread)) return false;
        if (fresh.cloudBackend === "vps") return id === `vps/${botId}` && vpsSshAliasForBot(deps.config, fresh) === alias && (shared ? deps.shared.owns(shared, lease) : deps.owns(key, lease));
        return viewerTargetId(deps.targetFor(botId, selectedThread)) === id && deps.owns(key, lease);
      };
      return holds() ? Object.assign(holds, { threadId: selectedThread }) : undefined;
    },
  };
}
