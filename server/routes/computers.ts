import { z, type ZodString } from "zod";
import type { ComputerControl } from "../computer-control.ts";
import { isValidSshAlias, localVmMaxInstances, localVmMode, type AppConfig } from "../config.ts";
import {
  containerComputerAction,
  containerComputerExists,
  containerComputerScreenshot,
  containerComputerStatus,
  SHARED_LOCAL_VM_TARGET,
  setupCommands,
  type LocalVmTarget,
  type Runtime,
} from "../container-computer.ts";
import { viewerTargetId } from "../../shared/desktop-viewer.ts";
import { localVmViewerStatus } from "../desktop-viewer-targets.ts";
import { keepFirefoxProfileBeforeRemove } from "../local-vm-profiles.ts";
import type { ComputerIdleTimer } from "../computer-idle.ts";
import type { LocalVmLease } from "../local-vm-lease.ts";
import { ownerOrAdmin, type RequestAuth } from "../request-auth.ts";
import { sharedVpsOwnerId } from "../shared-vps.ts";
import type { RoutineManager } from "../routines.ts";
import type { SessionRegistry } from "../sessions.ts";
import { type BotRecord, type Store } from "../store.ts";
import type { TeamComputerRecord, TeamComputers } from "../team-computers.ts";
import * as vps from "../vps-computer.ts";
import { vpsAliasesInPlay, vpsConfigForBot, vpsSshAliasForBot } from "../vps-hosts.ts";
import type { BusyFlag, RemoteComputerProvider } from "./config.ts";
import { createComputerFramesRoutes } from "./computer-frames.ts";
import { createComputerUsageRoutes } from "./computer-usage.ts";
import { PASS, type RouteHandler } from "./table.ts";

/** "Delete" and "Delete and recreate" keep the desktop's website sign-ins: its Firefox profile moves into the workspace first. */
async function keepSignInsBeforeRemove(target: LocalVmTarget): Promise<void> {
  const before = await containerComputerStatus(undefined, undefined, target);
  await keepFirefoxProfileBeforeRemove(target, before, () => containerComputerAction("stop", undefined, undefined, target));
}

export interface ComputerRouteDeps {
  store: Pick<Store, "bot" | "bots" | "sections">;
  cfg: AppConfig;
  sessions: Pick<SessionRegistry, "isLive">;
  teamComputers: Pick<TeamComputers, "get" | "create" | "assign" | "setProblem" | "list">;
  computerControl: Pick<ComputerControl, "snapshot" | "take" | "release" | "acquireLease" | "releaseLease" | "ownsLease">;
  routines(): Pick<RoutineManager, "activeRunForBot"> | null;
  controlLeaseIdSchema: ZodString;
  computerLifecycleBusyBots: Pick<Set<string>, "has">;
  computerProviderConfigTransitions: Pick<Set<RemoteComputerProvider>, "has">;
  localVmActiveThreads: Pick<Map<string, string>, "has">;
  localVmLifecycleBusy: Pick<Set<string>, "has" | "add" | "delete">;
  localVmSeen: Pick<Set<string>, "add">;
  localVmImageBusy: BusyFlag;
  localVmProvisionBusy: BusyFlag;
  localVmModeChangeBusy: Pick<BusyFlag, "get">;
  localVmOwnerBusy(botId: string): boolean;
  localVmIdleMs(): number;
  localVmLeaseFor(target: LocalVmTarget): Pick<LocalVmLease, "current">;
  localVmIdleFor(target: LocalVmTarget): Pick<ComputerIdleTimer, "touch" | "cancel">;
  localVmTargetForBot(botId: string): LocalVmTarget;
  localVmTargetForStatus(botId: string, threadId?: string): LocalVmTarget;
  localVmPayload(target: LocalVmTarget, auth: RequestAuth): Promise<unknown>;
  localVmInventoryPayload(): Promise<unknown>;
  existingPerBotLocalVmCount(runtime: Runtime): Promise<number>;
  teamComputerInUse(computer: TeamComputerRecord): boolean;
  managedComputerOwners(): vps.ManagedVpsOwner[];
  providerTransitionMessage(provider: RemoteComputerProvider): string;
  botHasActiveTurn(botId: string): boolean;
  botComputerControlKey(bot: BotRecord): string;
  botComputerControlSnapshot(botId: string): { held: boolean };
  computerPreviewBot(botId: string, url: URL): BotRecord | null;
  computerPreviewSurface(bot: BotRecord, threadId?: string): Promise<string | undefined>;
  prepareProfileDesktop?(bot: BotRecord, threadId: string | undefined, current: () => void): Promise<void>;
  namedProfileDesktop?(bot: BotRecord): boolean;
  actionProfileDesktop?(bot: BotRecord, action: "run" | "start" | "stop", current: () => void): Promise<void>;
  /** `allowPreview`: a desktop link only reads the screen, so a panel's preview in flight does not refuse it. */
  claimBotComputerLifecycle(botId: string, allowPreview?: boolean): () => void;
  claimManagedVpsMutation(containerName: string): () => void;
  assertSharedVpsIdle(alias: string): void;
}

export function createComputerRoutes(deps: ComputerRouteDeps): RouteHandler {
  const {
    store, cfg, computerControl, controlLeaseIdSchema, computerLifecycleBusyBots,
    computerProviderConfigTransitions, localVmActiveThreads, localVmLifecycleBusy, localVmSeen, localVmImageBusy,
    localVmProvisionBusy, localVmModeChangeBusy, localVmOwnerBusy, localVmIdleMs, localVmLeaseFor, localVmIdleFor,
    localVmTargetForBot, localVmTargetForStatus, localVmPayload, localVmInventoryPayload, existingPerBotLocalVmCount,
    managedComputerOwners, providerTransitionMessage,
    botComputerControlKey, computerPreviewBot, computerPreviewSurface,
    claimManagedVpsMutation,
  } = deps;
  const usage = createComputerUsageRoutes();
  const frames = createComputerFramesRoutes();
  return async (context) => {
    if (await usage(context) !== PASS) return;
    if (await frames(context) !== PASS) return;
    const { req, res, url, path, method, auth, json, readBody } = context;
    let m: RegExpMatchArray | null = null;
    if (path === "/api/team-computers" || path.startsWith("/api/team-computers/")) {
      res.setHeader("cache-control", "private, no-store");
      return json(res, 410, { error: "Boat is unavailable in OpenBot" });
    }

    if (path === "/api/computers/boxes" || path.startsWith("/api/computers/boxes/")) {
      res.setHeader("cache-control", "private, no-store");
      return json(res, 410, { error: "Boat is unavailable in OpenBot" });
    }
    if (method === "GET" && path === "/api/computers/vps") {
      res.setHeader("cache-control", "private, no-store");
      // Computers live on the default server and on each bot's own: list them all, tagged by alias.
      return json(res, 200, await vps.listManagedVpsComputers(
        cfg,
        managedComputerOwners(),
        undefined,
        vpsAliasesInPlay(cfg, store.bots),
      ));
    }
    m = path.match(/^\/api\/computers\/vps\/([\w-]+)\/remove$/);
    if (m && method === "POST") {
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      const body = await readBody(req);
      if (computerProviderConfigTransitions.has("vps")) {
        return json(res, 409, { error: providerTransitionMessage("vps") });
      }
      if (typeof body?.confirmName !== "string" || body.confirmName.length > 100) {
        return json(res, 400, { error: "confirmName must be the VPS computer name shown in Settings" });
      }
      const alias = body?.alias;
      if (alias !== undefined && !isValidSshAlias(alias)) {
        return json(res, 400, { error: "alias must be a simple SSH config alias" });
      }
      // An explicit alias may only name a server the inventory scans: anything else would open
      // docker-over-SSH to an arbitrary host from the user's SSH config.
      if (alias !== undefined && !vpsAliasesInPlay(cfg, store.bots).includes(alias)) {
        return json(res, 400, { error: "alias must be the default server or a bot's own SSH alias" });
      }
      const releaseComputerLifecycle = claimManagedVpsMutation(m[1]);
      try {
        return json(res, 200, await vps.removeManagedVpsComputer(
          alias ? { vps: { sshAlias: alias } } : cfg,
          managedComputerOwners(),
          m[1],
          body.confirmName,
        ));
      } finally {
        releaseComputerLifecycle();
      }
    }

    m = path.match(/^\/api\/bots\/([\w-]+)\/computer\/replace$/);
    if (m && method === "POST") {
      if (!ownerOrAdmin(auth)) return json(res, 403, { error: "Only an administrator can replace the shared desktop" });
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      const body = await readBody(req);
      const botId = m[1], bot = store.bot(botId);
      if (!bot) return json(res, 404, { error: "no such bot" });
      const alias = vpsSshAliasForBot(cfg, bot);
      if (!alias) return json(res, 409, { error: "Configure the shared VPS before replacing its desktop" });
      const owner = sharedVpsOwnerId(alias);
      const current = () => {
        const member = store.bot(botId);
        if (req.aborted || res.destroyed || auth.kind === "session" && !deps.sessions.isLive(auth.session.id) ||
            member?.computer !== "cloud" || member.cloudBackend !== "vps" || member.vpsDesktopMode !== "shared" ||
            deps.namedProfileDesktop?.(member) !== false || vpsSshAliasForBot(cfg, member) !== alias ||
            computerLifecycleBusyBots.has(botId) || computerProviderConfigTransitions.has("vps")) {
          throw Object.assign(new Error("The shared VPS desktop selection or session changed. Refresh before replacing it."), { status: 409 });
        }
        deps.assertSharedVpsIdle(alias);
      };
      current();
      if (body?.confirmName !== vps.vpsContainerName(owner) || typeof body.containerId !== "string" || !/^[a-f0-9]{64}$/i.test(body.containerId)) {
        return json(res, 400, { error: "Confirm the current shared desktop name and container ID before replacing it" });
      }
      const release = claimManagedVpsMutation(body.confirmName);
      try {
        const status = await vps.replaceSharedVpsComputer(vpsConfigForBot(cfg, bot), owner, body.containerId, current);
        return json(res, 200, status);
      } finally {
        release();
      }
    }

    if (method === "GET" && path === "/api/local-computer") {
      return json(res, 200, await localVmPayload(SHARED_LOCAL_VM_TARGET, auth));
    }
    if (method === "GET" && path === "/api/local-computer/instances") {
      res.setHeader("cache-control", "private, no-store");
      return json(res, 200, await localVmInventoryPayload());
    }
    m = path.match(/^\/api\/local-computer\/(pull|run|start|stop|remove)$/);
    if (m && method === "POST") {
      // JSON-only makes these non-simple requests: a hostile page cannot form-post them, and with no CORS the preflight stops them.
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      const action = z.enum(["pull", "run", "start", "stop", "remove"]).parse(m[1]);
      if (localVmImageBusy.get() || localVmModeChangeBusy.get() || localVmLifecycleBusy.has(SHARED_LOCAL_VM_TARGET.key)) {
        return json(res, 409, { error: "another Local VM setup action is still running" });
      }
      if (localVmMode(cfg) === "per-bot" && action === "run") {
        return json(res, 409, { error: "Per-bot mode creates each desktop from that bot's Computer panel" });
      }
      if (localVmMode(cfg) === "pool" && action === "run") {
        return json(res, 409, { error: "Pool mode creates its desktops automatically from conversation turns" });
      }
      const vmOwner = localVmLeaseFor(SHARED_LOCAL_VM_TARGET).current(localVmOwnerBusy);
      if (vmOwner && (action === "stop" || action === "remove" || action === "run")) {
        return json(res, 409, { error: "the Local VM is being used by a bot — stop that turn first" });
      }
      // A lease can lapse under a long, quiet turn, so also refuse while the thread registry or a setup action pins it.
      if ((action === "stop" || action === "remove") && (localVmActiveThreads.has(SHARED_LOCAL_VM_TARGET.key) || localVmLifecycleBusy.has(SHARED_LOCAL_VM_TARGET.key))) {
        return json(res, 409, { error: localVmActiveThreads.has(SHARED_LOCAL_VM_TARGET.key) ? "the Local VM is being used by a bot — stop that turn first" : "another Local VM setup action is still running" });
      }
      if (action === "pull") localVmImageBusy.set(true);
      else localVmLifecycleBusy.add(SHARED_LOCAL_VM_TARGET.key);
      try {
        if (action === "remove") await keepSignInsBeforeRemove(SHARED_LOCAL_VM_TARGET);
        const status = await containerComputerAction(action, undefined, undefined, SHARED_LOCAL_VM_TARGET);
        if (action === "run" || action === "start") {
          localVmSeen.add(SHARED_LOCAL_VM_TARGET.key);
          localVmIdleFor(SHARED_LOCAL_VM_TARGET).touch();
        }
        if (action === "stop" || action === "remove") localVmIdleFor(SHARED_LOCAL_VM_TARGET).cancel();
        return json(res, 200, {
          ...localVmViewerStatus(status, auth),
          commands: setupCommands(status.runtime, process.platform, SHARED_LOCAL_VM_TARGET),
          idle_timeout_ms: localVmIdleMs(),
          mode: localVmMode(cfg),
          max_instances: localVmMaxInstances(cfg),
        });
      } finally {
        if (action === "pull") localVmImageBusy.set(false);
        else localVmLifecycleBusy.delete(SHARED_LOCAL_VM_TARGET.key);
      }
    }
    if (method === "POST" && path === "/api/local-computer/screenshot") {
      localVmIdleFor(SHARED_LOCAL_VM_TARGET).touch();
      res.setHeader("cache-control", "private, no-store");
      return json(res, 200, {
        image: await containerComputerScreenshot(undefined, undefined, SHARED_LOCAL_VM_TARGET),
      });
    }

    m = path.match(/^\/api\/bots\/([\w-]+)\/local-computer$/);
    if (m && method === "GET") {
      const bot = computerPreviewBot(m[1], url);
      if (!bot) return json(res, 404, { error: "no such bot" });
      return json(res, 200, await localVmPayload(localVmTargetForStatus(bot.id, bot.threadId), auth));
    }
    m = path.match(/^\/api\/bots\/([\w-]+)\/local-computer\/(run|start|stop|remove)$/);
    if (m && method === "POST") {
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      const bot = store.bot(m[1]);
      if (!bot) return json(res, 404, { error: "no such bot" });
      if (computerLifecycleBusyBots.has(bot.id)) {
        return json(res, 409, { error: "this bot's computer is being changed or deleted — wait for it to finish" });
      }
      const action = z.enum(["run", "start", "stop", "remove"]).parse(m[2]);
      const target = localVmTargetForBot(bot.id);
      if (deps.namedProfileDesktop?.(bot)) {
        if (action === "remove") return json(res, 409, { error: "Delete the named browser profile in Browser profiles to remove its shared desktop and sign-ins." });
        if (!deps.actionProfileDesktop) return json(res, 503, { error: "The named browser profile desktop is unavailable." });
        const profile = bot.browserProfile;
        const current = () => {
          const fresh = store.bot(bot.id), next = fresh && localVmTargetForBot(fresh.id);
          if (req.aborted || res.destroyed || !fresh || fresh.browserProfile !== profile || !deps.namedProfileDesktop?.(fresh) || next?.key !== target.key || next.workspaceDir !== target.workspaceDir || next.quteProfile?.source !== target.quteProfile?.source) throw Object.assign(new Error("The shared browser profile desktop changed."), { status: 409 });
        };
        try { current(); await deps.actionProfileDesktop(bot, action, current); current(); const payload = await localVmPayload(target, auth); current(); return json(res, 200, payload); }
        catch (error) { if ((error as { status?: unknown } | null)?.status === 409) return json(res, 409, { error: "The shared browser profile desktop is busy or changed. Try again when it is free." }); throw error; }
      }
      if (target.key === SHARED_LOCAL_VM_TARGET.key) {
        return json(res, 409, { error: "Shared mode manages this desktop in App Settings → Computers" });
      }
      if (localVmImageBusy.get() || localVmModeChangeBusy.get() || localVmLifecycleBusy.has(target.key)) {
        return json(res, 409, { error: "this bot's Local VM setup action is still running" });
      }
      if (action === "run" && localVmProvisionBusy.get()) {
        return json(res, 409, { error: "another per-bot Local VM is being created — retry after it finishes" });
      }
      const vmOwner = localVmLeaseFor(target).current(localVmOwnerBusy);
      if (vmOwner) return json(res, 409, { error: "this bot is using its Local VM — stop the turn first" });
      if ((action === "stop" || action === "remove") && (localVmActiveThreads.has(target.key) || localVmLifecycleBusy.has(target.key))) {
        return json(res, 409, { error: localVmActiveThreads.has(target.key) ? "this bot is using its Local VM — stop the turn first" : "this bot's Local VM setup action is still running" });
      }
      // Fenced before the first await, so two requests cannot both pass the limit.
      localVmLifecycleBusy.add(target.key);
      if (action === "run") localVmProvisionBusy.set(true);
      try {
        if (action === "run") {
          const before = await containerComputerStatus(undefined, undefined, target);
          if (!before.runtime) return json(res, 409, { error: before.problem ?? "No container runtime is installed" });
          if (!(await containerComputerExists(before.runtime, target))) {
            const count = await existingPerBotLocalVmCount(before.runtime);
            if (count >= localVmMaxInstances(cfg)) {
              return json(res, 409, {
                error: `The per-bot Local VM limit is ${localVmMaxInstances(cfg)} — delete an unused bot VM or raise the limit in App Settings`,
              });
            }
          }
        }
        if (action === "remove") await keepSignInsBeforeRemove(target);
        const status = await containerComputerAction(action, undefined, undefined, target);
        if (action === "run" || action === "start") {
          localVmSeen.add(target.key);
          localVmIdleFor(target).touch();
        }
        if (action === "stop" || action === "remove") localVmIdleFor(target).cancel();
        return json(res, 200, {
          ...localVmViewerStatus(status, auth),
          commands: setupCommands(status.runtime, process.platform, target),
          idle_timeout_ms: localVmIdleMs(),
          mode: localVmMode(cfg),
          max_instances: localVmMaxInstances(cfg),
        });
      } finally {
        if (action === "run") localVmProvisionBusy.set(false);
        localVmLifecycleBusy.delete(target.key);
      }
    }
    m = path.match(/^\/api\/bots\/([\w-]+)\/local-computer\/screenshot$/);
    if (m && method === "POST") {
      const bot = computerPreviewBot(m[1], url);
      if (!bot) return json(res, 404, { error: "no such bot" });
      const thread = url.searchParams.get("threadId") ?? bot.threadId;
      if (!thread) return json(res, 409, { error: "This conversation is not using the Local VM" });
      const target = localVmTargetForStatus(bot.id, thread), profile = bot.browserProfile;
      const current = async () => {
        const fresh = computerPreviewBot(bot.id, url);
        if (!fresh || fresh.threadId !== thread || fresh.browserProfile !== profile || await computerPreviewSurface(fresh, thread) !== "vm") return false;
        const latest = computerPreviewBot(bot.id, url), actual = latest && localVmTargetForStatus(latest.id, thread);
        return !req.aborted && !res.destroyed && Boolean(latest && latest.threadId === thread && latest.browserProfile === profile && actual?.key === target.key && actual.workspaceDir === target.workspaceDir && actual.quteProfile?.source === target.quteProfile?.source) && (auth.kind !== "session" || deps.sessions.isLive(auth.session.id));
      };
      if (!await current()) return json(res, 409, { error: "This conversation is not using the Local VM" });
      localVmIdleFor(target).touch();
      const image = await containerComputerScreenshot(undefined, undefined, target);
      if (!await current()) return json(res, 409, { error: "The computer or conversation changed. Request a new screenshot." });
      res.setHeader("cache-control", "private, no-store");
      return json(res, 200, { image });
    }
    // Granted only to the control lease holding this bot's computer, and only with admin scope. The loopback companion
    // sidecar gets the noVNC address (VNC password included); a directly paired phone gets only the lease-bound proxy.
    m = path.match(/^\/api\/bots\/([\w-]+)\/local-computer\/join$/);
    if (m && method === "POST") {
      const requestedBotId = m[1];
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      const bot = computerPreviewBot(requestedBotId, url);
      if (!bot) return json(res, 404, { error: "no such bot" });
      const threadId = url.searchParams.has("threadId") ? bot.threadId : undefined;
      if (threadId && await computerPreviewSurface(bot, threadId) !== "vm") {
        return json(res, 409, { error: "This conversation is not using the Local VM" });
      }
      const target = localVmTargetForStatus(bot.id, threadId);
      if (!target.key.startsWith("bot:")) {
        return json(res, 409, { error: "Phone control requires a dedicated desktop. Select per-bot mode in Settings → Computers." });
      }
      const lease = controlLeaseIdSchema.safeParse(url.searchParams.get("controlLeaseId") ?? undefined);
      if (!lease.success) return json(res, 400, { error: "controlLeaseId is required" });
      const controlBot = store.bot(bot.id);
      if (!controlBot || !computerControl.ownsLease(botComputerControlKey(controlBot), lease.data)) {
        return json(res, 409, { error: "Take control of this computer first" });
      }
      const selectedProfile = bot.browserProfile, selectedThread = bot.threadId;
      const current = () => {
        const freshBot = computerPreviewBot(requestedBotId, url), freshTarget = freshBot && localVmTargetForStatus(freshBot.id, threadId);
        if (req.aborted || res.destroyed || !freshBot || freshBot.browserProfile !== selectedProfile || freshBot.threadId !== selectedThread || freshTarget?.key !== target.key || freshTarget.workspaceDir !== target.workspaceDir || freshTarget.quteProfile?.source !== target.quteProfile?.source || !computerControl.ownsLease(botComputerControlKey(freshBot), lease.data)) throw Object.assign(new Error("The computer or control lease changed. Open the viewer again."), { status: 409 });
      };
      let status: Awaited<ReturnType<typeof containerComputerStatus>>;
      try { current(); await deps.prepareProfileDesktop?.(bot, threadId, current); current(); status = await containerComputerStatus(undefined, undefined, target); current(); }
      catch (error) { if ((error as { status?: unknown } | null)?.status === 409) return json(res, 409, { error: "The computer or control lease changed. Open the viewer again." }); throw error; }
      const viewer = localVmViewerStatus(status, auth);
      if (!status.ready || !status.managed || status.container !== "running" || status.network !== "loopback"
        || !viewer.viewer_url) {
        return json(res, 409, { error: status.problem ?? "The Local VM is not ready" });
      }
      localVmIdleFor(target).touch();
      res.setHeader("cache-control", "private, no-store");
      if (auth.kind === "loopback" && req.headers["x-openbot-companion"] !== "1" && req.headers["x-openmausbot-companion"] !== "1" && status.viewer_url) return json(res, 200, { joinUrl: status.viewer_url });
      const socket = new URLSearchParams({ botId: bot.id, threadId: selectedThread, controlLeaseId: lease.data });
      return json(res, 200, {
        socketPath: `api/desktop-viewer/${viewerTargetId(target)}/websockify?${socket}`,
        password: status.viewer_url ? new URLSearchParams(new URL(status.viewer_url).hash.slice(1)).get("password") : null,
      });
    }
    return PASS;
  };
}
