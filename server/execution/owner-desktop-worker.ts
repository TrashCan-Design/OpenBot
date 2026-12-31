import type { ToolScope } from "../../shared/tool-scope.ts";
import type { ProviderInstance } from "../contracts.ts";
import { createDataPreview } from "../data/preview.ts";
import type { ProviderRegistry } from "../harness/registry.ts";
import { createDesktopWorker } from "./desktop-worker.ts";
import type { createWorkerComputers } from "./worker-vps.ts";

type BotChoice = { id: string; name?: string; computer?: string; toolScope?: ToolScope; modelSelection: { instanceId: string; model?: string } };

export function createOwnerDesktopWorker(deps: {
  post(message: object): void;
  computers: Pick<ReturnType<typeof createWorkerComputers>, "desktops" | "connect">;
  bots(): BotChoice[];
  registry: Pick<ProviderRegistry, "instances" | "get" | "lastSnapshot">;
  allowed(): boolean;
  policyAllowed(instance: ProviderInstance): boolean;
  assertBudget(): void;
}) {
  return createDesktopWorker({
    post: deps.post, desktops: deps.computers.desktops, connect: deps.computers.connect,
    bots: deps.bots,
    preview: createDataPreview({ bots: deps.bots }),
    choices: () => [
      ...deps.bots().map(bot => bot.modelSelection),
      ...deps.registry.instances().map(instance => ({ instanceId: instance.instanceId, model: instance.models.default })),
    ],
    allowed: deps.allowed,
    provider: id => {
      const instance = deps.registry.get(id), snapshot = deps.registry.lastSnapshot(id);
      if (!instance || snapshot?.state !== "available" || snapshot.authenticated !== true || !deps.policyAllowed(instance)) return null;
      try { deps.assertBudget(); } catch { return null; }
      return instance;
    },
  });
}
