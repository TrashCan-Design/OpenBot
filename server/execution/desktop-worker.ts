import { z } from "zod";
import { dataPreviewResult } from "../../shared/data-preview.ts";
import type { createDataPreview } from "../data/preview.ts";
import { randomUUID } from "node:crypto";
import type { ToolScope } from "../../shared/tool-scope.ts";
import { laptopDataTarget, ROW_SELECTOR } from "./laptop-data.ts";
import { runWorkerData, type DataGrant } from "./worker-data-turn.ts";
import { runWorkerDesktop, type WorkerVps } from "./worker-vps.ts";
import { desktopTarget, type DataToolInput, desktopDecision, desktopStep, type DesktopDecision, type DesktopStep, type DesktopInput, workerAssignment, workerModel, workerResult, type WorkerModel, type WorkerResult } from "../../shared/execution-worker.ts";
import { UnverifiedStopError, type ProviderInstance, type TextGenerationUsage } from "../contracts.ts";
import { redactSecretsInText } from "../redact.ts";
import { workerEffortProvider, workerTextProvider, workerSelectedModel } from "./worker-provider.ts";

const channel = "openbot:primary-worker";
const uuid = z.string().uuid();
const messages = z.discriminatedUnion("action", [
  z.object({ type: z.literal(channel), action: z.literal("catalog"), id: uuid }).strict(),
  z.object({ type: z.literal(channel), action: z.literal("check"), id: uuid, models: z.array(workerModel).max(32) }).strict(),
  z.object({ type: z.literal(channel), action: z.literal("run"), id: uuid, assignment: workerAssignment, dataFile: desktopTarget.optional() }).strict(),
  z.object({ type: z.literal(channel), action: z.literal("decision"), id: uuid, request: uuid, decision: desktopDecision }).strict(),
  z.object({ type: z.literal(channel), action: z.literal("keep"), id: uuid }).strict(),
  z.object({ type: z.literal(channel), action: z.literal("stop"), id: uuid }).strict(),
]);
interface DesktopDeps {
  post(message: object): void;
  bots?(): Array<{ id: string; computer?: string; toolScope?: ToolScope; modelSelection: { instanceId: string; model?: string } }>;
  preview?: ReturnType<typeof createDataPreview>;
  desktops?(): Array<{ target: string; label: string }>;
  connect?(input: DesktopInput, attempt: string, current: () => boolean, step: (request: DesktopStep) => Promise<DesktopDecision>, signal: AbortSignal): Promise<WorkerVps>;
  choices?(): Array<{ instanceId: string; model?: string }>;
  allowed(): boolean;
  provider(id: string): ProviderInstance | null;
}

export function createDesktopWorker(deps: DesktopDeps) {
  const running = new Map<string, AbortController>();
  const leases = new Map<string, () => void>();
  const seen = new Map<string, number>();
  const pending = new Map<string, { id: string; finish(value: DesktopDecision): void }>();
  function ask(id: string, step: DesktopStep, signal: AbortSignal): Promise<DesktopDecision> {
    if (signal.aborted || !desktopStep.safeParse(step).success) return Promise.resolve("stopped");
    const request = randomUUID();
    return new Promise(resolve => {
      const stop = () => finish("stopped");
      const timer = setTimeout(stop, 8_000);
      function finish(value: DesktopDecision) {
        clearTimeout(timer);
        pending.delete(request);
        signal.removeEventListener("abort", stop);
        resolve(value);
      }
      pending.set(request, { id, finish });
      signal.addEventListener("abort", stop, { once: true });
      try { deps.post({ type: channel, id, request, step }); } catch { stop(); }
    });
  }
  const previews = () => {
    try { return deps.preview?.choices().slice(0, 32) ?? []; } catch { return []; }
  };
  const dataGrants = (models: WorkerModel[]): DataGrant[] => {
    const bots = deps.bots?.() ?? [];
    if (!bots.length || !models.length) return [];
    return previews().flatMap(({ botId, label, target: file }) => {
      const bot = bots.find(item => item.id === botId);
      if (!bot) return [];
      const { instanceId, model } = bot.modelSelection;
      const provider = deps.provider(instanceId);
      if (!provider?.enabled || !provider.workerData) return [];
      const selected = models.find(m => m.instanceId === instanceId && m.driverKind === provider.driverKind &&
        m.model === (model ?? provider.models.default));
      if (!selected || !provider.models.options.some(item => item.id === selected.model)) return [];
      const target = laptopDataTarget(bot, selected);
      return target ? [{ instanceId, driverKind: selected.driverKind, model: selected.model, file, botId, label, target }] : [];
    });
  };
  const imageModels = (models: WorkerModel[]) => models.filter(m => deps.provider(m.instanceId)?.workerImages?.(m.model));
  const receive = async (raw: unknown) => {
    const parsed = messages.safeParse(raw);
    if (!parsed.success) return;
    const msg = parsed.data;
    const { id } = msg;
    const reply = (result: object) => deps.post({ type: channel, id, result });
    if (msg.action === "decision") {
      const waiter = pending.get(msg.request);
      if (waiter?.id === id) waiter.finish(msg.decision);
      return;
    }
    if (msg.action === "keep") return leases.get(id)?.();
    if (msg.action === "stop") return running.get(id)?.abort();
    if (msg.action === "catalog") {
      const models: WorkerModel[] = [];
      for (const { instanceId, model } of deps.choices?.() ?? []) {
        if (models.some(m => m.instanceId === instanceId && m.model === model)) continue;
        const provider = deps.provider(instanceId);
        if (!provider?.enabled || !workerTextProvider(provider) || !(provider.isolatedText || provider.workerText) ||
            !model || !workerSelectedModel(provider, model) || !provider.models.options.some(m => m.id === model && (!provider.workerText || !m.custom))) continue;
        const parsed = workerModel.safeParse({ instanceId, driverKind: provider.driverKind, model });
        if (parsed.success) models.push(parsed.data);
        if (models.length === 32) break;
      }
      const desktopModels = models.filter(model => deps.provider(model.instanceId)?.workerDesktop);
      return reply({ models, dataGrants: dataGrants(models), previews: previews(), imageModels: imageModels(models), desktopModels, desktops: desktopModels.length ? deps.desktops?.().slice(0, 32) : [] });
    }
    if (msg.action === "check") {
      const models = deps.allowed() ? msg.models.filter(m => {
        const provider = deps.provider(m.instanceId);
        return provider?.enabled && workerTextProvider(provider) && provider.driverKind === m.driverKind &&
          (provider.isolatedText || provider.workerText) &&
          workerSelectedModel(provider, m.model) && provider.models.options.some(entry => entry.id === m.model && (!provider.workerText || !entry.custom));
      }) : [];
      return reply({ models, dataGrants: dataGrants(models), previews: deps.allowed() ? previews() : [], imageModels: imageModels(models), desktops: models.some(m => deps.provider(m.instanceId)?.workerDesktop) ? deps.desktops?.().slice(0, 32) : [] });
    }
    const { input, startBy, deadline, attempt } = msg.assignment;
    const now = Date.now();
    for (const [key, expiry] of seen) if (now > expiry) seen.delete(key);
    if (id !== attempt || seen.has(attempt) || running.has(id)) return;
    if (running.size >= 8 || !deps.allowed() || startBy < now || startBy > now + 30_000 ||
        deadline <= now || deadline > now + 241 * 60_000) return reply({ status: "failed" });
    if (input.kind === "preview") {
      const { botId, target } = input.preview;
      if (!deps.preview || !previews().some(item => item.target === target && item.botId === botId)) return reply({ status: "failed" });
      seen.set(attempt, startBy);
      const controller = new AbortController();
      running.set(id, controller);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(Math.min(deadline - now, 20_000))]);
      try {
        const rows = dataPreviewResult.parse(await deps.preview.run(input.preview, signal));
        if (!deps.allowed() || signal.aborted || !previews().some(item => item.target === target && item.botId === botId)) {
          return reply({ status: "cancelled" });
        }
        const text = JSON.stringify(rows);
        return reply(text.length <= 128_000 ? { status: "completed", text } : { status: "failed" });
      } catch {
        return reply({ status: signal.aborted ? "cancelled" : "failed" });
      } finally {
        running.delete(id);
      }
    }
    const provider = deps.provider(input.instanceId);
    if (!provider?.enabled || !workerTextProvider(provider) || provider.driverKind !== input.driverKind ||
        !workerSelectedModel(provider, input.model) || !provider.models.options.some(entry => entry.id === input.model && (!provider.workerText || !entry.custom)) ||
        (input.kind === "chat" && input.images && !provider.workerImages?.(input.model)) ||
        (input.kind === "chat" && input.effort && (!workerEffortProvider(provider.driverKind) ||
          !provider.adapter.capabilities.effortLevels?.includes(input.effort)))) return reply({ status: "failed" });
    seen.set(attempt, startBy);
    const controller = new AbortController();
    running.set(id, controller);
    let expires = now + 15_000;
    let expiry: NodeJS.Timeout | undefined;
    const withTools = input.kind === "desktop" || input.kind === "data";
    if (withTools) {
      const renew = () => {
        const at = Date.now();
        if (at >= expires || at < expires - 15_000) return controller.abort();
        expires = at + 15_000;
        clearTimeout(expiry);
        expiry = setTimeout(() => controller.abort(), 15_000);
        expiry.unref();
      };
      leases.set(id, renew);
      renew();
    }
    const signal = withTools ? controller.signal : AbortSignal.any([controller.signal, AbortSignal.timeout(deadline - now)]);
    let usage: WorkerResult["usage"];
    const onUsage = ({ input, output, cachedInput, costUsd }: TextGenerationUsage) => { usage = { input, output, cachedInput, costUsd }; };
    const options = { signal, onUsage, model: input.model, timeoutMs: deadline - now };
    const live = () => !signal.aborted && Date.now() < expires && Date.now() >= expires - 15_000 &&
      deps.allowed() && provider === deps.provider(input.instanceId);
    const step = (request: DesktopStep) => ask(id, request, signal);
    const dataTurn = async (job: DataToolInput) => {
      const grant = () => live() && dataGrants([job]).find(entry => entry.target === job.target && entry.file === msg.dataFile);
      const entry = grant();
      if (!entry || !deps.preview) throw new Error("Data permission unavailable");
      const choice = { botId: entry.botId, target: entry.file };
      const text = await runWorkerData({ paging: deps.bots?.().find(b => b.id === entry.botId)?.toolScope?.allow?.includes(ROW_SELECTOR), input: job, preview: deps.preview, choice, current: () => !!grant(), provider, signal, onUsage, step });
      if (!grant()) throw new Error("Data permission changed");
      return text;
    };
    const desktopTurn = async (job: DesktopInput) => {
      const current = () => live() && !!deps.desktops?.().some(entry => entry.target === job.target);
      if (!current() || !provider.workerDesktop || !deps.connect) throw new Error("Desktop access unavailable");
      const desktop = await deps.connect(job, attempt, current, step, signal);
      try {
        return await runWorkerDesktop({ input: job, desktop, current, provider, signal, onUsage, step });
      } finally { desktop.close(); }
    };
    let result: WorkerResult;
    try {
      const text = input.kind === "question"
        ? await (provider.workerText ?? provider.isolatedText)?.call(provider, input.text, options)
        : input.kind === "desktop" ? await desktopTurn(input)
        : input.kind === "data" ? await dataTurn(input) : await provider.isolatedChat?.(input, options);
      const safe = text && redactSecretsInText(text);
      result = !deps.allowed() || signal.aborted || provider !== deps.provider(input.instanceId)
        ? { status: "cancelled", usage }
        : safe?.trim() ? { status: "completed", text: safe, usage } : { status: "failed", usage };
    } catch (error) {
      result = { status: error instanceof UnverifiedStopError ? "uncertain" : signal.aborted ? "cancelled" : "failed", usage };
    } finally {
      clearTimeout(expiry);
      leases.delete(id);
      running.delete(id);
    }
    reply(workerResult.safeParse(result).success ? result : { status: "failed" });
  };
  return {
    receive(message: unknown) {
      if ((message as { type?: string } | null)?.type !== channel) return false;
      void receive(message).catch(() => {});
      return true;
    },
    stop() { for (const controller of running.values()) controller.abort(); },
  };
}
