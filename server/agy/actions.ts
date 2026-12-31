import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { adapter, compatible, invokeAdapter } from "./action-adapters.ts";
import type { BrowserConnection } from "./action-browser.ts";
import { check } from "./wire.ts";

const hex = z.string().regex(/^[a-f0-9]{64}$/);
const label = z.string().min(1).max(256).regex(/^[^\p{C}]+$/u);
export const actionKind = z.enum(["application", "message", "repository", "commit", "push", "pull_request", "merge", "deploy", "build", "install", "command", "edit"]);
const base = z.object({
  kind: actionKind, botId: z.string().uuid(), targetId: label, accountId: label, precondition: label,
}).strict();
const profile = z.union([base.extend({ run: hex, verify: hex }), base.extend({ adapter })]);
const receipt = z.object({
  jobId: hex, revision: hex, state: z.enum(["absent", "confirmed"]), receiptId: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/),
}).strict();
const tag = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/);
export type Action = { profile: string; revision: string; kind: z.infer<typeof actionKind> };
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export function approvedActions(directory = "/etc/openbot/agy-actions.d", uid = 0) {
  function read(name: string) {
    const path = join(directory, name);
    const dir = lstatSync(directory);
    const file = lstatSync(path);
    check(realpathSync(path) === path && dir.isDirectory() && dir.uid === uid && !(dir.mode & 0o022) &&
      file.isFile() && file.nlink === 1 && file.uid === uid && !(file.mode & 0o6022) && file.size > 0 && file.size <= 65536);
    return readFileSync(path);
  }

  function load(action: Action, botId: string) {
    const name = tag.parse(action.profile);
    const bytes = read(name + ".json");
    check(hash(bytes) === action.revision);
    const plan = profile.parse(JSON.parse(bytes.toString("utf8")));
    check(plan.kind === action.kind && plan.botId === botId);
    if ("adapter" in plan) {
      check(compatible(plan.adapter, plan) && !(lstatSync(join(directory, name + ".json")).mode & 0o007));
      if (plan.adapter.type === "command") check(hash(read(name + ".program")) === plan.adapter.program);
    } else check(plan.run !== plan.verify &&
      hash(read(name + ".run")) === plan.run && hash(read(name + ".verify")) === plan.verify);
    return plan;
  }
  function resolve(action: Action, botId: string) {
    const plan = load(action, botId);
    return { kind: action.kind, profile: action.profile, revision: action.revision, targetId: plan.targetId, accountId: plan.accountId, precondition: plan.precondition };
  }

  async function invoke(mode: "run" | "verify", action: Action, botId: string, jobId: string, signal?: AbortSignal,
    connect?: BrowserConnection, authorized = () => true, prepare = () => {}) {
    hex.parse(jobId);
    const plan = load(action, botId);
    if ("adapter" in plan) {
      const deadline = AbortSignal.timeout(plan.adapter.type === "live-browser" && mode === "run" ? 180_000 : 60_000);
      const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
      const current = () => {
        try { return !stop.aborted && authorized() && !!load(action, botId); } catch { return false; }
      };
      const token = () => {
        const name = action.profile + ".token";
        check(!(lstatSync(join(directory, name)).mode & 0o007));
        return read(name).toString("utf8").trim();
      };
      if (mode === "verify") prepare();
      const { kind, targetId, accountId, precondition } = plan;
      const id = await invokeAdapter(plan.adapter, { kind, targetId, accountId, precondition }, botId, jobId, action.revision, mode === "run",
        join(directory, action.profile + ".program"), token, current, stop, prepare, connect);
      if (mode === "run") return;
      check(id && current());
      return { state: "confirmed" as const, receiptId: id };
    }
    signal?.throwIfAborted();
    check(authorized());
    prepare();
    // Only administrator-installed programs receive the immutable job and plan IDs. No model output enters argv or stdin.
    const result = promisify(execFile)(join(directory, action.profile + "." + mode), [jobId, action.revision], {
      cwd: directory, timeout: 15_000, signal, killSignal: "SIGKILL", maxBuffer: 4096, env: { PATH: "/usr/bin:/bin" },
    });
    result.child.stdin?.end();
    const { stdout } = await result;
    if (mode === "run") return;
    signal?.throwIfAborted();
    check(authorized());
    const proof = receipt.parse(JSON.parse(stdout));
    check(proof.jobId === jobId && proof.revision === action.revision);
    return { state: proof.state, receiptId: proof.receiptId };
  }
  return { resolve, invoke };
}

export const actions = approvedActions();
