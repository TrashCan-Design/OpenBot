import { randomUUID } from "node:crypto";
import { z } from "zod";
import { SIDE_NOTE_MAX_CHARS, SIDE_QUESTION_MAX_CHARS, SIDE_QUESTION_MAX_PAIRS, type SideAnswer } from "../../shared/side-question.ts";
import type { ModelSelection } from "../contracts.ts";
import { redactSecretsInText } from "../redact.ts";
import { ownerOrAdmin, type RequestAuth } from "../request-auth.ts";
import { createSideConversations, questionPrompt, saveConversation } from "../side-conversations.ts";
import type { SideJobs } from "../side-jobs.ts";
import type { Store } from "../store.ts";
import type { ThreadStarters } from "../thread-starters.ts";
import type { UsageTrigger } from "../usage-ledger.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface SideQuestionDeps {
  store: Pick<Store, "bot" | "taskByThread" | "activePath" | "createTask" | "importTranscript">;
  sideJobs: Pick<SideJobs, "question">;
  threadStarters: Pick<ThreadStarters, "set">;
  phoneSecretSubmissions: { hasBot(id: string): boolean };
  actorKey(auth: RequestAuth & { kind: "session" }): string;
  levelOf(auth: RequestAuth, botId: string): string;
  usageTriggerFor(auth: RequestAuth): UsageTrigger;
  visibleFor(auth: RequestAuth): { thread(id: string): boolean; bot(id: string): boolean };
  sessionLive(id: string): boolean;
  modelAllowed(selection: ModelSelection): boolean;
  blocked(botId: string, threadId: string): boolean;
  allowedHere(): boolean;
}

const cleanText = (max: number) => z.string().trim().min(1).max(max).refine(value => !value.includes("\0"));
const token = z.string().uuid();
const target = { engine: token, instanceId: z.string().min(1), model: z.string().min(1) };
const request = z.discriminatedUnion("action", [
  z.object({ ...target, action: z.literal("ask"), text: cleanText(SIDE_QUESTION_MAX_CHARS), quoteId: token.optional(),
    sideId: token.optional(), pairs: z.number().int().min(0).max(SIDE_QUESTION_MAX_PAIRS - 1) }).strict(),
  z.object({ ...target, action: z.literal("note"), text: cleanText(SIDE_QUESTION_MAX_CHARS), note: cleanText(SIDE_NOTE_MAX_CHARS) }).strict(),
  z.object({ ...target, action: z.literal("save"), sideId: token, pairs: z.number().int().min(1).max(SIDE_QUESTION_MAX_PAIRS) }).strict(),
]);

export function createSideQuestionRoutes(deps: SideQuestionDeps): RouteHandler {
  const { store, sideJobs } = deps;
  const conversations = createSideConversations();
  const engines = new WeakMap<object, string>();
  const running = new Set<string>();

  function access(auth: RequestAuth, botId: string, threadId: string) {
    if (!deps.allowedHere() || (auth.kind === "session" ? !deps.sessionLive(auth.session.id) : auth.trust === "service")) return null;
    const visible = deps.visibleFor(auth);
    if (!visible.bot(botId) || !visible.thread(threadId) || !["chat", "edit"].includes(deps.levelOf(auth, botId))) return null;
    const bot = store.bot(botId);
    const task = store.taskByThread(botId, threadId);
    if (!bot || bot.hidden || !task || task.archivedAt) return null;
    const selection = task.modelSelection ?? bot.modelSelection;
    if (!deps.modelAllowed(selection)) return null;
    const writer = sideJobs.question(botId, threadId, selection, deps.usageTriggerFor(auth));
    if (!writer) return null;
    const engine = engines.get(writer.instance) ?? randomUUID();
    engines.set(writer.instance, engine);
    const actor = auth.kind === "session" ? ["session", auth.session.id, deps.actorKey(auth)] : ["owner", auth.companionDevice];
    const owner = JSON.stringify([actor, botId, threadId, engine, selection.instanceId, selection.model]);
    return { writer, owner, engine, selection };
  }

  return async ({ path, method, req, res, auth, json, readBody, url }) => {
    const matched = /^\/api\/bots\/([\w-]+)\/tasks\/([\w-]+)\/side-question$/.exec(path);
    if (!matched) return PASS;
    res.setHeader("cache-control", "no-store");
    const [, botId, threadId] = matched;
    const unavailable = () => json(res, 404, { error: "Side chat unavailable" });
    const invalid = () => json(res, 400, { error: "Invalid side question" });
    const busy = () => json(res, 409, { error: "Side chat busy" });
    let body: unknown;
    if (method === "POST") {
      try { body = await readBody(req, 128_000); } catch { return invalid(); }
    }
    const current = access(auth, botId, threadId);
    if (!current) return unavailable();
    const { writer, engine, owner, selection } = current;
    if (method === "GET") return json(res, 200, { engine, threadId, instanceId: selection.instanceId, model: selection.model });
    if (method === "DELETE") {
      const side = conversations.get(owner, url.searchParams.get("sideId") ?? "");
      if (side) conversations.drop(side);
      return json(res, 200, {});
    }
    if (method !== "POST") return json(res, 405, { error: "Unsupported method" });
    const parsed = request.safeParse(body);
    if (!parsed.success) return invalid();
    const input = parsed.data;
    if (input.engine !== engine || input.instanceId !== selection.instanceId || input.model !== selection.model) return unavailable();
    const side = "sideId" in input && input.sideId ? conversations.get(owner, input.sideId) : undefined;
    if ("sideId" in input && input.sideId && !side) return unavailable();
    if ("pairs" in input && input.pairs !== (side?.pairs.length ?? 0)) return unavailable();
    if (input.action === "save") {
      if (!side) return unavailable();
      if (running.has(botId) || deps.phoneSecretSubmissions.hasBot(botId)) return busy();
      try {
        const task = saveConversation(store, botId, selection, side);
        if (!task) return unavailable();
        conversations.drop(side);
        if (auth.kind === "session") deps.threadStarters.set(task.threadId, deps.actorKey(auth));
        return json(res, 201, { threadId: task.threadId });
      } catch {
        return json(res, 500, { error: "Save failed" });
      }
    }
    if (input.action === "note" && !ownerOrAdmin(auth)) return unavailable();
    let quote: string | undefined;
    if (input.action === "ask" && input.quoteId) {
      const row = store.activePath(threadId).find(message => message.id === input.quoteId);
      if (row?.kind !== "text" || !row.text || row.text.length > SIDE_QUESTION_MAX_CHARS) return unavailable();
      quote = row.text;
    }
    if (running.has(botId) || deps.blocked(botId, threadId)) return busy();
    if (res.destroyed || res.writableEnded) return;
    const stop = new AbortController();
    const disconnected = () => stop.abort();
    res.once("close", disconnected);
    const timeoutMs = 120_000;
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(timeoutMs)]);
    running.add(botId);
    try {
      const prompt = questionPrompt(input.text, side, quote, input.action === "note" ? input.note : undefined);
      const result = await writer.generateText(prompt, { signal, timeoutMs });
      signal.throwIfAborted();
      if (access(auth, botId, threadId)?.owner !== owner || (side && !conversations.get(owner, side.id))) return unavailable();
      const text = redactSecretsInText(result.trim()).slice(0, 20_000);
      if (!text || text.includes("\0")) throw new Error("Invalid text");
      if (input.action === "note") return json(res, 200, { text } satisfies SideAnswer);
      const saved = side ?? conversations.start(owner);
      conversations.append(saved, input.text, text);
      return json(res, 200, { sideId: saved.id, text } satisfies SideAnswer);
    } catch (error) {
      if (res.destroyed || res.writableEnded) return;
      const capped = error instanceof Error && "code" in error && error.code === "spend_cap";
      return json(res, capped ? 409 : 502, { error: "Side question failed" });
    } finally {
      running.delete(botId);
      res.off("close", disconnected);
    }
  };
}
