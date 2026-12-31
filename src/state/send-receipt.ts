import { t } from "@/lib/i18n";
import { api, ApiError } from "./api";
import { sendArrived, sendReconciled } from "./optimistic-send";
import type { Action, AppState, Message } from "./store";

type Submit = Extract<Action, { type: "send" | "sendGroup" }>;
type Steer = Extract<Action, { type: "steerQueued" | "steerGroupQueued" }>;
type Dispatch = (action: Action) => void;

const missing = () => new Error(t("composer.error.sendMissing"));

function userLine(value: unknown): value is Message {
  if (!value || typeof value !== "object") return false;
  const message = value as Partial<Message>;
  return typeof message.id === "string" && message.id !== "" && message.role === "user" && message.kind === "text";
}

function sendConfirmed(state: AppState, threadId: string, sendId: string): boolean {
  const conversation = state.bots.find(bot => bot.threadId === threadId) ?? state.groups.find(group => group.threadId === threadId);
  return sendArrived(conversation?.messages, sendId) || Boolean(state.backgroundThreadEvents[threadId]?.some(
    event => event.type === "messageAdded" && sendArrived([event.message], sendId),
  ));
}

export async function submitChat(
  action: Submit, threadId: string | undefined, sendId: string, ready: Promise<unknown>,
  current: () => AppState, dispatch: Dispatch,
): Promise<void> {
  if (!threadId) throw missing();
  const arrived = () => sendConfirmed(current(), threadId, sendId);
  const { text, replyToId } = action;
  const address = action.type === "send" ? `bots/${action.botId}` : `groups/${action.groupId}`;
  const options = action.type === "send" ? {
    voiceReply: action.voiceReply === true && action.mode !== "goal" ? true : undefined,
    dataContext: action.dataContext, pointed: action.pointed?.length ? action.pointed : undefined,
    mode: action.mode === "goal" ? "goal" : undefined,
  } : { mode: action.mode ?? "chat" };
  const post = () => api(`/api/${address}/messages`, {
    method: "POST", timeoutMs: 30_000,
    body: JSON.stringify({ text, replyToId, threadId, sendId, ...options }),
  });
  await ready;
  try {
    const sent = action.type === "send" ? await sendReconciled(post, arrived) : { body: await post() };
    if (!("body" in sent)) return;
    const body = sent.body;
    if (body?.threadId !== threadId) throw missing();
    if (userLine(body.message) && body.message.sendId === sendId) {
      dispatch({ type: "messageAdded", threadId, message: body.message });
    } else if (body.queued === true && typeof body.queueId === "string" && body.queueId.trim() && !body.message) {
      dispatch({ type: "optimisticMessageRemoved", threadId, sendId });
      dispatch({
        type: "pendingQueued", threadId, queueId: body.queueId, text,
        reason: body.reason === "capacity" || body.reason === "group-turn" ? body.reason : undefined,
      });
    } else throw missing();
  } catch (error) {
    if (arrived()) return;
    if (error instanceof ApiError || (error as Error)?.name === "AbortError") throw error;
    throw missing();
  }
}

export async function steerQueued(
  action: Steer, state: AppState, dispatch: Dispatch, notice: Dispatch,
): Promise<void> {
  const room = action.type === "steerGroupQueued";
  const conversation = room
    ? state.groups.find(group => group.id === action.groupId)
    : state.bots.find(bot => bot.id === action.botId);
  const threadId = action.threadId ?? conversation?.threadId;
  if (!threadId || conversation?.threadId !== threadId || (room && state.pendingQueued[threadId]?.[0]?.queueId !== action.queueId)) {
    throw new Error(t("composer.queued.changed"));
  }
  const address = room ? `groups/${action.groupId}` : `bots/${action.botId}`;
  const body = await api(`/api/${address}/queue/${action.queueId}/steer`, {
    method: "POST", body: JSON.stringify({ threadId }),
  });
  if (body?.threadId !== threadId) throw missing();
  if (body.steered === true) {
    const { messages, queueIds } = body;
    if (!Array.isArray(messages) || !messages.length || !messages.every(userLine) ||
        !Array.isArray(queueIds) || !queueIds.includes(action.queueId) ||
        !queueIds.every(id => typeof id === "string" && id.length > 0)) throw missing();
    for (const message of messages) dispatch({ type: "messageAdded", threadId, message });
    for (const queueId of queueIds) dispatch({ type: "consumePendingQueued", threadId, queueId });
  } else if (body.queued === true) {
    if (body.blockedBy === "images") notice({ type: "notice", notice: { kind: "steer-images", botName: null } });
    else dispatch({ type: "queuedHeld", threadId, queueId: action.queueId });
  } else throw missing();
}
