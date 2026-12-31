import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { hostname } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { fixedRequest, secureUrl } from "../fixed-request.ts";
import { liveAction, liveBrowser } from "./browser-live.ts";
import { application, submitApplication } from "./action-application.ts";
import { browser, browserAction, type BrowserConnection } from "./action-browser.ts";
import { github, githubAction } from "./action-github.ts";
import { check } from "./wire.ts";

const hex = z.string().regex(/^[a-f0-9]{64}$/);
const absolute = z.string().refine(isAbsolute);
const command = z.object({
  type: z.literal("command"), host: z.string().min(1), uid: z.number().int().nonnegative(),
  program: hex, args: z.array(z.string().max(2048)).max(64), cwd: absolute, resultDir: absolute, resultSha256: hex,
}).strict();
const webhook = z.object({
  type: z.literal("webhook"), submit: secureUrl, status: secureUrl,
  payload: z.record(z.string(), z.unknown()), header: z.literal("X-API-Key").optional(),
}).strict().refine(v => new URL(v.submit).origin === new URL(v.status).origin && !new URL(v.status).search && v.status.endsWith("/"));
const hostProgram = z.object({
  type: z.literal("host-api"), jobs: secureUrl, program: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/),
  sha256: hex, resultSha256: hex, args: z.array(z.string().max(2048)).max(64),
}).strict().refine(plan => !new URL(plan.jobs).search && plan.jobs.endsWith("/"));
export const adapter = z.union([browser, liveBrowser, command, webhook, github, application, hostProgram]);
type Plan = z.infer<typeof adapter>;
type Identity = { kind: string; targetId: string; accountId: string; precondition: string };

export function compatible(plan: Plan, scope: Identity) {
  switch (plan.type) {
    case "application-api": return scope.kind === "application";
    case "live-browser":
    case "browser": return scope.kind === (plan.service === "job" ? "application" : "message");
    case "github": return plan.operation.kind === scope.kind;
    case "webhook": return ["application", "message", "deploy", "build"].includes(scope.kind);
    case "host-api": return ["command", "deploy", "build", "install"].includes(scope.kind);
    case "command": return ["command", "deploy", "build", "install", "edit"].includes(scope.kind) &&
      plan.host === hostname() && plan.uid === process.getuid?.() && scope.accountId === String(plan.uid) && scope.targetId === plan.host;
  }
}

export async function invokeAdapter(plan: Plan, scope: Identity, botId: string, jobId: string, revision: string, run: boolean,
  program: string, token: () => string, current: () => boolean, signal: AbortSignal, prepare: () => void, connect?: BrowserConnection) {
  signal.throwIfAborted();
  check(current() && compatible(plan, scope));
  if (plan.type === "live-browser") {
    check(connect);
    return liveAction(connect, plan, botId, scope.accountId, scope.targetId, run, current, signal, prepare);
  }
  if (plan.type === "browser") {
    check(connect);
    return browserAction(connect, plan, botId, run, current, signal, prepare);
  }
  if (plan.type === "application-api") return submitApplication(plan, scope.accountId, scope.targetId, jobId, token(), run, signal, prepare);
  if (plan.type === "github") return githubAction(plan.operation, scope.targetId, scope.accountId, jobId, token(), run, signal, current, prepare);
  if (plan.type === "host-api") {
    const { program, sha256 } = plan;
    const identity = { ...scope, jobId, revision, program, sha256 };
    if (run) {
      prepare();
      await fixedRequest(plan.jobs, token(), signal, {
        method: "POST", key: jobId, body: { ...identity, args: plan.args }, discard: true,
      });
      return;
    }
    const result = z.object({ state: z.literal("completed"), exitCode: z.literal(0), resultSha256: hex }).passthrough()
      .parse(await fixedRequest(plan.jobs + jobId, token(), signal));
    check(result.resultSha256 === plan.resultSha256 && Object.entries(identity).every(([key, value]) => result[key] === value));
    return jobId;
  }
  if (plan.type === "webhook") {
    const identity = { ...scope, jobId, revision };
    if (run) {
      prepare();
      await fixedRequest(plan.submit, token(), signal, { method: "POST", header: plan.header, key: jobId, body: { ...identity, payload: plan.payload }, discard: true });
      return;
    }
    const result = z.object({ receiptId: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/), state: z.literal("confirmed") }).passthrough()
      .parse(await fixedRequest(plan.status + jobId, token(), signal, { header: plan.header }));
    check(Object.entries(identity).every(([key, value]) => result[key] === value));
    return result.receiptId;
  }
  const output = join(plan.resultDir, jobId);
  check(realpathSync(plan.cwd) === plan.cwd && realpathSync(plan.resultDir) === plan.resultDir);
  if (run) {
    check(!existsSync(output) && current());
    prepare();
    const proc = promisify(execFile)(program, plan.args, { cwd: plan.cwd, signal, timeout: 15_000, killSignal: "SIGKILL",
      env: { PATH: "/usr/bin:/bin", OPENBOT_RESULT: output, OPENBOT_JOB: jobId }, maxBuffer: 65536 });
    proc.child.stdin?.end();
    await proc;
    return;
  }
  const file = openSync(output, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(file);
    check(info.isFile() && info.uid === plan.uid && info.nlink === 1 && info.size <= 1048576 && !(info.mode & 0o022));
    check(createHash("sha256").update(readFileSync(file)).digest("hex") === plan.resultSha256);
    return jobId;
  } finally { closeSync(file); }
}
