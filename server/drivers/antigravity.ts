import { antigravityServers } from "./session-tool-budget.ts";
// Google Antigravity through its official ACP server: managed runtime, isolated Google profile,
// model/mode configuration and OAuth.
import { AsyncLocalStorage } from "node:async_hooks";
import type { ApprovalMode } from "../../shared/approval-mode.ts";
import { antigravityMetadata, antigravityTokenPath, pauseAntigravityMetadata } from "./antigravity-account.ts";
import type {
  DriverCreateInput,
  ModelCatalog,
  ProviderDriver,
  ProviderInstance,
  ProviderSnapshot,
  SendTurnInput,
} from "../contracts.ts";
import { createAcpDriver, type AcpConfig, type AcpSupport } from "./acp/core.ts";
import {
  AntigravityAcpClient,
  AntigravityAuthController,
  antigravityProfileAuthenticated,
  prepareAntigravityProfile,
  antigravityProfileDirectory,
  probeAntigravityModels,
  validateAntigravityRuntime,
} from "./antigravity-acp.ts";
import {
  antigravityManagedInstallAvailable,
  antigravityRuntimeArgs,
  installAntigravityRuntime,
  resolveAntigravityRuntime,
} from "./antigravity-runtime.ts";
import { resolveAntigravityReleaseAsset } from "./antigravity-release.ts";
import { VERIFICATION_TEMP_KEY, scheduleAntigravityTempSweep } from "./antigravity-temp.ts";
import { augmentedPath } from "../env-path.ts";
import { antigravityToolDeadline } from "./antigravity-tools.ts";

export const STATIC_ANTIGRAVITY_MODELS: ModelCatalog = {
  default: "gemini-3.8-flash",
  options: [
    {
      id: "gemini-3.8-flash",
      label: "Gemini 3.8 Flash",
      variants: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
      ],
    },
  ],
};

/** Bots saved before the thinking-level option hold `gemini-3.8-flash-{low,medium,high}`; the official runtime
 * offers only the base model with that option, so run the base at the saved level. A runtime that still offers
 * the suffixed id, or a turn that chose its own level, keeps its selection. */
export function normalizeAntigravityTurn(turn: SendTurnInput, offeredModels: readonly string[]): SendTurnInput {
  if (turn.variant !== undefined) return turn;
  const match = turn.model?.match(/^(gemini-3\.8-flash)-(low|medium|high)$/u);
  return match && offeredModels.includes(match[1]) && !offeredModels.includes(match[0])
    ? { ...turn, model: match[1], variant: match[2] }
    : turn;
}

/** Antigravity's session modes: `yolo` for Full, `auto_edit` for auto-accept edits, `default` otherwise (it has no reviewer for Auto). */
export function antigravityPermissionMode(fullAuto: boolean, approvalMode?: ApprovalMode, offered?: readonly string[]): "yolo" | "auto_edit" | "accept-edits" | "default" {
  if ((fullAuto || approvalMode === "full") && offered?.includes("accept-edits") && !offered.includes("yolo")) {
    throw new Error("This Antigravity CLI does not expose a Full access session mode. Choose Ask or Accept edits, or use the standalone Antigravity runtime.");
  }
  if (fullAuto || approvalMode === "full") return "yolo";
  return approvalMode === "edits" ? offered?.includes("accept-edits") ? "accept-edits" : "auto_edit" : "default";
}

interface RefreshTracking {
  signal: AbortSignal;
  clients: Set<AntigravityAcpClient>;
}
const refreshModelsTracking = new AsyncLocalStorage<RefreshTracking>();

const managedAsset = resolveAntigravityReleaseAsset();

const support: AcpSupport = {
  sessionServers: antigravityServers,
  driverKind: "antigravityAgent",
  // Named for what people look for: Google moved personal Gemini subscriptions (free, AI Pro, AI Ultra) from Gemini CLI to Antigravity on 2026-06-18.
  displayName: "Google Gemini (Antigravity)",
  models: STATIC_ANTIGRAVITY_MODELS,
  defaultCli: "agy",
  nativeSource: "antigravity.acp",
  loginNote: "Antigravity needs a Google account — choose Sign in with Google in engine setup",
  install: {
    docsUrl: "https://github.com/agentclientprotocol/registry/tree/main/antigravity-acp",
    ...(managedAsset
      ? { managed: { label: "Install official Antigravity", downloadBytes: managedAsset.archiveBytes } }
      : {}),
  },
  images: true,
  spawnArgs: () => [],
  selectModel: { configId: "model" },
  modelVariants: true,
  normalizeSessionSelection: normalizeAntigravityTurn,
  // Google's server reads its new-session default from this variable (agy_acp_server 1.4.3
  // model_selection.get_default_model_id); a later switch re-fetches the model list (1.3-1.8 s).
  sessionModelEnv: "AGY_ACP_DEFAULT_MODEL",
  sessionScopedApproval: true,
  resumeMethod: "resume",
  clientFileSystem: true,
  redactStderr: true,
  sanitizeToolPayload: true,
  toolDeadline: update => antigravityToolDeadline(update),
  resolveModelsOnCreate: false,

  resolveCommand: async (env, config, instanceId) => {
    const runtime = await resolveAntigravityRuntime(config.cli, env);
    const profile = await prepareAntigravityProfile({ instanceId, runtime, baseEnv: env });
    if (profile.tempDirectory) scheduleAntigravityTempSweep(instanceId);
    return {
      command: runtime.executablePath,
      args: antigravityRuntimeArgs(runtime),
      env: profile.environment,
    };
  },

  resolveModels: async (env, config, instanceId) => {
    const tracking = refreshModelsTracking.getStore();
    if (tracking?.signal.aborted) throw new Error("Antigravity model discovery was canceled.");
    const runtime = await resolveAntigravityRuntime(config.cli, env);
    if (tracking?.signal.aborted) throw new Error("Antigravity model discovery was canceled.");
    const profile = await prepareAntigravityProfile({ instanceId, runtime, baseEnv: env });
    if (tracking?.signal.aborted) throw new Error("Antigravity model discovery was canceled.");
    if (!(await antigravityProfileAuthenticated(profile))) throw new Error(support.loginNote);
    return probeAntigravityModels({
      runtime,
      profile,
      fallbackDefault: STATIC_ANTIGRAVITY_MODELS.default,
      signal: tracking?.signal,
      onClient: (client) => tracking?.clients.add(client),
      onClientRetired: (client) => tracking?.clients.delete(client),
    });
  },

  pickAuthMethod: (methods) => methods.some((method) => method.id === "oauth-personal")
    ? "oauth-personal"
    : null,
  authFailure: "fail",
  requireAuthenticationBeforeSpawn: true,
  isAuthenticated: async (env, config, instanceId) => {
    try {
      const runtime = await resolveAntigravityRuntime(config.cli, env);
      const profile = await prepareAntigravityProfile({ instanceId, runtime, baseEnv: env });
      return antigravityProfileAuthenticated(profile);
    } catch {
      return false;
    }
  },
  snapshot: async (env, config, instanceId): Promise<ProviderSnapshot> => {
    try {
      const runtime = await resolveAntigravityRuntime(config.cli, env);
      const profile = await prepareAntigravityProfile({ instanceId, runtime, baseEnv: env });
      return {
        state: "available",
        version: runtime.version,
        authenticated: await antigravityProfileAuthenticated(profile),
      };
    } catch (error) {
      return { state: "unavailable", reason: error instanceof Error ? error.message : String(error) };
    }
  },

  configureSession: async ({ request, sessionId, config, turn, configOptions }) => {
    if (!Array.isArray(configOptions) || !configOptions.some(option => option?.id === "mode")) {
      return;
    }
    const modeOption = configOptions.find(option => option?.id === "mode");
    const offered = modeOption && "options" in modeOption && Array.isArray(modeOption.options)
      ? modeOption.options.flatMap((option: unknown) => option && typeof option === "object" && "value" in option && typeof option.value === "string" ? [option.value] : [])
      : undefined;
    const wanted = antigravityPermissionMode(config.fullAuto, turn.approvalMode, offered);
    const result = await request("session/set_config_option", {
      sessionId,
      configId: "mode",
      value: wanted,
    });
    const mode = Array.isArray(result?.configOptions)
      ? result.configOptions.find((option: any) => option?.id === "mode")?.currentValue
      : undefined;
    if (mode !== wanted) throw new Error(`Antigravity did not apply ${wanted} permission mode.`);
  },
};

const AcpAntigravityDriver = createAcpDriver(support);

export const AntigravityDriver: ProviderDriver<AcpConfig> = {
  ...AcpAntigravityDriver,
  async create(input: DriverCreateInput<AcpConfig>): Promise<ProviderInstance> {
    const base = await AcpAntigravityDriver.create(input);
    scheduleAntigravityTempSweep(input.instanceId);
    scheduleAntigravityTempSweep(VERIFICATION_TEMP_KEY);
    const auth = new AntigravityAuthController();
    let installFailure: string | undefined, disposed = false, fullyDisposed = false;
    const pauseResumes = new Map<string, () => void>();
    let authRetired = false, baseDisposed = false;
    let disposingPromise: Promise<void> | undefined;
    const activeRefreshControllers = new Set<AbortController>();
    const activeRefreshTasks = new Set<Promise<void>>();
    const activeRefreshClients = new Set<AntigravityAcpClient>();
    const metadataTokens = [false, true].map(cli => antigravityTokenPath(antigravityProfileDirectory(input.instanceId), cli));
    const retireModelRefreshes = async () => {
      for (const controller of activeRefreshControllers) controller.abort();
      await Promise.allSettled(activeRefreshTasks);
      await Promise.all([...activeRefreshClients].map(async (client) => {
        const stopped = await client.closeAndWait();
        if (!stopped) throw new Error("Antigravity model discovery process retirement could not be verified.");
        activeRefreshClients.delete(client);
      }));
    };
    const runDispose = async () => {
      if (fullyDisposed) return;
      disposed = true;
      const results = await Promise.allSettled([
        retireModelRefreshes(),
        (async () => {
          for (const token of metadataTokens) if (!pauseResumes.has(token)) pauseResumes.set(token, await pauseAntigravityMetadata(token));
        })(),
        (async () => {
          if (authRetired) return;
          await auth.cancel();
          authRetired = true;
        })(),
        (async () => {
          if (baseDisposed) return;
          await base.dispose();
          baseDisposed = true;
        })(),
      ]);
      const errors = results
        .filter((result): result is PromiseRejectedResult => result.status === "rejected")
        .map((result) => result.reason);
      if (errors.length > 0) {
        throw errors.length === 1
          ? errors[0]
          : new AggregateError(errors, errors.map((error) => error instanceof Error ? error.message : String(error)).join("; "));
      }
      for (const resume of pauseResumes.values()) resume();
      pauseResumes.clear();
      fullyDisposed = true;
    };
    const runtimeAndProfile = async () => {
      if (disposed) throw new Error("Antigravity provider was disposed.");
      // A GUI launch's raw PATH may omit the official runtime the model picker found.
      const environment = { ...process.env, ...input.environment, PATH: augmentedPath() };
      const runtime = await resolveAntigravityRuntime(input.config.cli, environment);
      if (disposed) throw new Error("Antigravity provider was disposed.");
      const profile = await prepareAntigravityProfile({
        instanceId: input.instanceId,
        runtime,
        baseEnv: environment,
      });
      if (disposed) throw new Error("Antigravity provider was disposed.");
      return { runtime, profile };
    };
    return {
      ...base,
      get models() {
        return base.models;
      },
      ...(base.refreshModels
        ? {
            refreshModels: async () => {
              if (disposed) return;
              const controller = new AbortController();
              activeRefreshControllers.add(controller);
              const task = refreshModelsTracking.run(
                { signal: controller.signal, clients: activeRefreshClients },
                () => base.refreshModels!(),
              );
              activeRefreshTasks.add(task);
              try {
                await task;
              } finally {
                activeRefreshTasks.delete(task);
                activeRefreshControllers.delete(controller);
              }
            },
          }
        : {}),
      snapshot: async () => {
        if (disposed) return { state: "unavailable", reason: "Antigravity provider is retiring." };
        const snapshot = await base.snapshot();
        if (snapshot.state === "available") installFailure = undefined;
        delete snapshot.account;
        const environment = { ...process.env, ...input.environment, PATH: augmentedPath() };
        const runtime = snapshot.state === "available" && !disposed ? await resolveAntigravityRuntime(input.config.cli, environment).catch(() => undefined) : undefined;
        const metadataToken = antigravityTokenPath(antigravityProfileDirectory(input.instanceId), runtime?.kind === "cli");
        const metadata = runtime && !disposed ? await antigravityMetadata(metadataToken, { environment, ...(runtime.kind === "cli" ? { executable: runtime.executablePath } : {}), current: () => !disposed }) : undefined;
        if (metadata?.account && snapshot.state === "available" && snapshot.authenticated !== false && !disposed) {
          snapshot.account = metadata.account;
        } else {
          delete snapshot.account;
        }
        return snapshot.state === "unavailable" && installFailure
          ? { ...snapshot, reason: installFailure }
          : snapshot;
      },
      ...(antigravityManagedInstallAvailable()
        ? {
            installRuntime: async () => {
              installFailure = undefined;
              try {
                await installAntigravityRuntime({ validate: validateAntigravityRuntime });
              } catch (error) {
                installFailure = error instanceof Error ? error.message : String(error);
                throw error;
              }
            },
          }
        : {}),
      startAuthentication: async () => {
        const { runtime, profile } = await runtimeAndProfile();
        return auth.start(runtime, profile);
      },
      completeAuthentication: async (flowId, callbackUrl) => auth.complete(flowId, callbackUrl),
      cancelAuthentication: async () => auth.cancel(),
      dispose: async () => {
        if (!disposingPromise) {
          const attempt = runDispose().finally(() => {
            if (disposingPromise === attempt) disposingPromise = undefined;
          });
          disposingPromise = attempt;
        }
        return disposingPromise;
      },
    };
  },
};
