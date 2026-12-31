import { z } from "zod";
import type { ExecutionPolicy } from "../../shared/execution-policy.ts";

export interface HandoffBudget {
  policy: ExecutionPolicy;
  readyAt: number;
  runId?: string;
}

export interface HandoffClaim extends HandoffBudget {
  rootId: string;
  assignmentId: string;
  attempt: number;
  current(): boolean;
}

export interface SerialHandoffs {
  budget(threadId: string): HandoffBudget;
  teamReview?(assignmentId: string, attempt: number): "held" | "skip" | { note: string; readyAt: number } | undefined;
  dispatched(assignmentId: string, attempt: number): boolean;
  waiting?(threadId: string): boolean;
}

export const agyHandoffSchema = z.object({
  requestId: z.string().min(1).max(256),
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  runId: z.string().min(1).max(256).optional(),
}).strict();

export type AgyHandoff = z.infer<typeof agyHandoffSchema>;
