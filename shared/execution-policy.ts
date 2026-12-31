import type { EffectCheck, ReceiptKind } from "./execution-evidence.ts";

export const EXECUTION_LIMITS = {
  executionMinutes: [5, 240],
  queueMinutes: [1, 10_080],
  approvalMinutes: [1, 240],
  graceMinutes: [1, 60],
  disconnectMinutes: [1, 60],
  retentionMinutes: [1, 1440],
} as const;

export type ExecutionLimits = Record<keyof typeof EXECUTION_LIMITS, number>;
export type RoutineExecution = Partial<Omit<ExecutionLimits, "disconnectMinutes" | "executionMinutes">>;
export interface ExecutionPolicy extends ExecutionLimits {
  paused: boolean;
  agyEnabled: boolean;
}

export const DEFAULT_EXECUTION_POLICY: Readonly<ExecutionPolicy> = Object.freeze({
  paused: false, agyEnabled: false, executionMinutes: 60, queueMinutes: 1440,
  approvalMinutes: 15, graceMinutes: 5, disconnectMinutes: 2, retentionMinutes: 1440,
});

export type PrimaryState = "unconfigured" | "online" | "offline" | "unknown";
export type LaptopState = "unenrolled" | "disconnected" | "locked" | "busy" | "unavailable" | "ready";
/** A worker's report about an authorized VPS action. Missing results do not establish whether the action ran. */
export interface DesktopAction {
  operation: string;
  tool: string;
  authorizedAt: number;
  result: "unverified" | "completed" | "failed";
}

/** Owner-only progress. Times are Unix milliseconds. Never include prompts, user paths or tool arguments. */
export interface ExecutionStep {
  teamReview?: true;
  recoverableTurn?: true;
  threadId?: string;
  runId?: string;
  id: string;
  kind: "turn" | "helper" | "agy";
  executor: "main" | "second" | "laptop" | "unknown";
  state: "queued" | "paused" | "blocked" | "offlineRequired" | "approval" | "running" | "uncertain";
  started?: number;
  deadline?: number;
  desktopActions?: DesktopAction[];
}

export interface BranchTarget {
  repository: string;
  branch: string;
  expected: string;
}

export function validBranchTarget({ repository, branch, expected }: BranchTarget) {
  return /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(repository) &&
    !repository.endsWith("/.") && !repository.endsWith("/..") &&
    /^[A-Za-z0-9_][A-Za-z0-9_./-]{0,239}$/.test(branch) && !branch.includes("..") &&
    branch.split("/").every(part => !!part && !part.startsWith(".") && !part.endsWith(".") && !part.endsWith(".lock")) &&
    /^[a-f0-9]{40}$/.test(expected);
}

/** A point-in-time public GitHub observation. A match cannot identify the pusher or establish process cleanup. */
export interface BranchCheck extends BranchTarget {
  observed: string | null;
  checkedAt: number;
}

export interface ExecutionHistoryEntry {
  threadId?: string;
  /** Up to five recent VPS actions, newest first. Releasing a hold cannot confirm a missing result. */
  desktopActions?: DesktopAction[];
  /** Present only on turns eligible for an owner-requested check. Newest first. */
  branchChecks?: BranchCheck[];
  /** Independent observations never release a hold or authorize a retry. */
  effectChecks?: EffectCheck[];
  receiptKinds?: ReceiptKind[];
  id: string;
  kind: ExecutionStep["kind"];
  executor: ExecutionStep["executor"];
  state: "queued" | "parked" | "running" | "uncertain" | "completed" | "failed" | "cancelled" | "expired";
  ready: number;
  started?: number;
  ended?: number;
  handoff?: { root: string; assignment: string; parent?: string; attempt: number; activeMs?: number };
}

export interface ExecutionHistory {
  entries: ExecutionHistoryEntry[];
  before?: number;
}

export interface ExecutionStatus {
  steps?: ExecutionStep[];
  laptop?: { state: LaptopState; active: number };
  revision: number;
  policy: ExecutionPolicy;
  primary: PrimaryState;
  queued: number;
  active: boolean;
  uncertain: string[];
}

export function validExecutionLimit(key: keyof ExecutionLimits, value: unknown): value is number {
  const [min, max] = EXECUTION_LIMITS[key];
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

export function parseRoutineExecution(input: unknown): RoutineExecution | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const result: RoutineExecution = {};
  for (const [key, value] of Object.entries(input)) {
    if (key !== "queueMinutes" && key !== "approvalMinutes" && key !== "graceMinutes" && key !== "retentionMinutes") return null;
    if (!validExecutionLimit(key, value)) return null;
    result[key] = value;
  }
  return result;
}
