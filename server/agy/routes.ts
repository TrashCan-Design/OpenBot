import { z } from "zod";
import { validAgyQuestion } from "../../shared/agy.ts";
import { allowsTool, narrowsNativeTools } from "../../shared/tool-scope.ts";
import { ATTACHMENTS_DIR } from "../attachments.ts";
import type { ExecutionAdmission } from "../execution/admission.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { Routine, RoutineRun } from "../routines.ts";
import { redactSecretsInText } from "../redact.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import type { Message } from "../store.ts";
import { sourceMessage, type ChatStore } from "./delivery.ts";
import { actions } from "./actions.ts";
import { createAgyDelegation, delegationAllowed, type DelegationHost } from "./delegation.ts";
import { AgyDispatcher, type AgyScope } from "./dispatcher.ts";
import { createAgyFileEffects, type AgyFileEffectBridge } from "./file-effects.ts";
import { messageMaterial, messagePreview, messageTask, textInput } from "./inputs.ts";
import { check, digest, type AgyTask } from "./wire.ts";

type Session = Extract<RequestAuth, { kind: "session" }>;
interface RouteDeps {
  dataDir: string;
  admission: ExecutionAdmission;
  delegation?: DelegationHost;
  store: ChatStore;
  owner(auth: RequestAuth): boolean;
  actorKey(auth: Session): string;
  visibleFor(auth: RequestAuth): { bot(id: string): boolean; thread(id: string): boolean };
  levelOf(auth: RequestAuth, botId: string): string;
  blocked(botId: string, threadId: string): boolean;
  fileEffect?: AgyFileEffectBridge;
  browser?: import("./action-browser.ts").BrowserConnection;
}
const sourceIds = {
  botId: z.string().uuid(), threadId: z.string().uuid(), requestId: z.string().uuid(),
};
const confirmed = {
  ...sourceIds, confirmed: z.literal(true), shareAttachments: z.boolean(), revision: z.string().regex(/^[a-f0-9]{64}$/),
};
const request = z.discriminatedUnion("action", [
  z.object({ ...sourceIds, action: z.literal("inspect") }).strict(),
  z.object({ ...confirmed, action: z.literal("summarize") }).strict(),
  z.object({ ...confirmed, action: z.literal("ask"),
    question: z.string().refine(text => validAgyQuestion(text) && !text.includes(ATTACHMENTS_DIR)) }).strict(),
]);
function grant(message: Message, share: boolean, questionDigest?: string) {
  const source = [message.id, message.text, share ? message.attachments : null];
  return (share ? "files_" : "text_") + digest(questionDigest ? [...source, questionDigest] : source);
}

export function createAgyRoutes(deps: RouteDeps) {
  const { store, admission } = deps;
  const actors = new Map<string, Session>();
  const current = (auth: RequestAuth): auth is Session => auth.kind === "session" && auth.via !== "ticket" &&
    !auth.session.token && auth.scopes.includes("admin") && deps.owner(auth);
  const ownerId = (auth: Session) => digest([auth.session.id, deps.actorKey(auth)]);
  const canAsk = (botId: string) => allowsTool(store.bot(botId)?.toolScope, { kind: "mcp", server: "agents", name: "agy_ask" });
  const allowed = (auth: Session, scope: AgyScope, phase: "execute" | "deliver") => {
    const { botId, threadId, grantId } = scope;
    if (!current(auth) || scope.ownerId !== ownerId(auth) || scope.effect || scope.routineRunId || scope.handoff) return false;
    const visible = deps.visibleFor(auth);
    if (!visible.bot(botId) || !visible.thread(threadId) || !["chat", "edit"].includes(deps.levelOf(auth, botId))) return false;
    const bot = store.bot(botId);
    if (!bot || store.groupByThread(threadId) || narrowsNativeTools(bot.toolScope) ||
        !allowsTool(bot.toolScope, { kind: "mcp", server: "agents", name: "agy_summary" })) return false;
    const source = sourceMessage(store, scope);
    if (!source || source.aside || source.peerAsk || source.automation || source.webhookPost || source.steered || source.relayed || source.fromApp || source.setupRequest ||
        source.via === "api" || source.requestPending || source.sender && source.sender.id !== deps.actorKey(auth)) return false;
    if (source.text && redactSecretsInText(source.text) !== source.text) return false;
    if (scope.questionDigest && !canAsk(botId)) return false;
    if (grantId !== grant(source, grantId.startsWith("files_"), scope.questionDigest)) return false;
    return phase === "deliver" || !deps.blocked(botId, threadId);
  };
  const dispatcher: AgyDispatcher = new AgyDispatcher(deps.dataDir, admission, {
    async performEffect(scope, id, signal, prepare) {
      const effect = scope.effect;
      check(effect?.profile && effect.revision);
      await actions.invoke("run", { ...effect, profile: effect.profile, revision: effect.revision }, scope.botId, id, signal,
        deps.browser, () => delegationAllowed({ ...deps, grants: dispatcher.grants }, scope), prepare);
    },
    async verifyEffect(scope, id, prepared) {
      const effect = scope.effect;
      check(effect?.profile && effect.revision);
      return await actions.invoke("verify", { ...effect, profile: effect.profile, revision: effect.revision }, scope.botId, id, undefined,
        deps.browser, () => delegationAllowed({ ...deps, grants: dispatcher.grants }, scope), () => check(prepared)) ?? "uncertain";
    },
    store, authorized: (scope, phase) => {
      if (scope.handoff) return delegationAllowed({ ...deps, grants: dispatcher.grants }, scope);
      const auth = actors.get(scope.grantId);
      return !!auth && allowed(auth, scope, phase);
    },
  });
  const fileEffects = deps.fileEffect && createAgyFileEffects({
    dataDir: deps.dataDir, dispatcher, store, bridge: deps.fileEffect, owner: deps.owner,
    actorKey: deps.actorKey, visibleFor: deps.visibleFor, levelOf: deps.levelOf,
  });

  const route: RouteHandler = async (context) => {
    const { method, path, auth, req, res, json, readBody } = context;
    if (path === "/api/agy/file-effects") return fileEffects ? fileEffects.route(context) : PASS;
    const job = /^\/api\/agy\/([a-f0-9]{64})(?:\/(cancel|recover))?$/.exec(path);
    if (path !== "/api/agy" && !job) return PASS;
    res.setHeader("Cache-Control", "private, no-store");
    const unavailable = () => json(res, 404, { error: "AGY request unavailable" });
    const conflict = () => json(res, 409, { error: "AGY request cannot start" });
    if (!current(auth)) return json(res, 403, { error: "A paired owner device is required" });
    const owner = ownerId(auth);
    if (job) {
      const [, id, action] = job;
      const status = dispatcher.status(id, owner);
      if (!status) return unavailable();
      if (method === "GET" && !action) return json(res, 200, { id, ...status });
      if (method !== "POST" || !action) return json(res, 405, { error: "Method not allowed" });
      if (!status.pending) return json(res, 200, { id, ...status });
      if (action === "cancel") {
        void dispatcher.cancel(id);
      } else {
        const scope = dispatcher.pendingScope(id, owner);
        if (!scope || !allowed(auth, scope, "deliver")) return unavailable();
        if (actors.has(scope.grantId)) return conflict();
        actors.set(scope.grantId, auth);
        void dispatcher.recover(id).finally(() => actors.delete(scope.grantId));
      }
      return json(res, 202, { id });
    }
    if (method !== "POST") return json(res, 405, { error: "Method not allowed" });
    const parsed = request.safeParse(await readBody(req, 16 * 1024));
    if (!parsed.success) return json(res, 400, { error: "Invalid AGY request" });
    const { botId, threadId, requestId } = parsed.data;
    const shareAttachments = parsed.data.action !== "inspect" && parsed.data.shareAttachments;
    const scope: AgyScope = { ownerId: owner, botId, threadId, requestId, generation: 1, grantId: "" };
    if (!current(auth)) return unavailable();
    const visible = deps.visibleFor(auth);
    if (!visible.bot(botId) || !visible.thread(threadId)) return unavailable();
    const source = sourceMessage(store, scope);
    if (!source) return unavailable();
    const question = parsed.data.action === "ask" ? textInput(source, "question", parsed.data.question) : undefined;
    if (question) scope.questionDigest = question.sha256;
    scope.grantId = grant(source, shareAttachments, scope.questionDigest);
    if (!allowed(auth, scope, "deliver")) return unavailable();
    const { policy, primary } = admission.status();
    const id = digest(["agy.summary", botId, threadId, requestId]);
    const existing = dispatcher.status(id, owner);
    if (parsed.data.action === "inspect" && existing) return json(res, 200, { id, ...existing });
    if (parsed.data.action === "inspect" && (!policy.agyEnabled || policy.paused)) {
      return json(res, 409, { error: "New AGY requests disabled", code: "agy_disabled" });
    }
    if (!allowed(auth, scope, "execute")) return unavailable();
    if (!policy.agyEnabled || policy.paused || (primary === "unconfigured" && !admission.serverOnly) ||
        actors.has(scope.grantId) || existing) return conflict();
    let task: AgyTask;
    try {
      const material = messageMaterial(source);
      const preview = messagePreview(source, material);
      if (parsed.data.action === "inspect") return json(res, 200, { status: "ready", ...preview, canAsk: canAsk(botId) });
      const { revision } = parsed.data;
      if (revision !== preview.revision) return conflict();
      task = { id, generation: scope.generation,
        ...await messageTask(source, material, shareAttachments, () => check(allowed(auth, scope, "execute")), question) };
      if (shareAttachments && preview.revision !== messagePreview(source, material).revision) return conflict();
    } catch { return json(res, 409, { error: "Message or attachment unavailable" }); }
    if (res.destroyed || res.writableEnded) return;
    if (!allowed(auth, scope, "execute") || !admission.status().policy.agyEnabled || actors.has(scope.grantId) || dispatcher.status(id, owner)) return conflict();
    actors.set(scope.grantId, auth);
    void dispatcher.run(task, scope)
      .finally(() => actors.delete(scope.grantId));
    if (!dispatcher.status(id, owner)) return conflict();
    return json(res, 202, { id });
  };

  const ownerSession = (auth: RequestAuth) => current(auth) ? auth.session.id : undefined;
  return {
    route, ownerSession, ...createAgyDelegation({ ...deps, grants: dispatcher.grants }, dispatcher),
    recordRoutine: (auth: RequestAuth, routine: Routine, body: unknown) => dispatcher.grants.recordRoutine(ownerSession(auth), routine, body),
    recordManual: (auth: RequestAuth, run: RoutineRun) => dispatcher.grants.recordManual(ownerSession(auth), run),
    close: () => { fileEffects?.close(); return dispatcher.close(); },
  };
}
