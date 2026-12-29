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
  dispatched(assignmentId: string, attempt: number): boolean;
}
