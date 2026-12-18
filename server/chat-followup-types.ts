import type { ResolvedSender, SteerQueueReason } from "../shared/wire.ts";
import type { WorkOrigin } from "./peer-provenance.ts";
import type { Message } from "./store.ts";
import type { UsageTrigger } from "./usage-ledger.ts";

export interface FollowupPayload {
  text: string;
  prompt?: string;
  replyToId?: string;
  sendId?: string;
  dataContext?: Message["dataContext"];
  reason?: SteerQueueReason;
  unattended?: boolean;
  peerAsk?: Message["peerAsk"];
  mode?: "chat" | "goal";
  via?: "api" | "call";
  callId?: string;
  fromApp?: Message["fromApp"];
  sender?: ResolvedSender;
  trigger?: UsageTrigger;
  origin?: WorkOrigin;
  queuedAt?: number;
  rowId?: string;
  queuePosition?: number;
}

export type FollowupStatus = "pending" | "dispatching" | "interrupted" | "cancelled";

export interface ChatFollowup {
  id: string;
  kind: "bot" | "channel" | "aside";
  ownerId: string;
  threadId: string;
  status: FollowupStatus;
  payload: FollowupPayload;
}
