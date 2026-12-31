import { createHash } from "node:crypto";
import { z } from "zod";
import { fixedRequest } from "../fixed-request.ts";
import { check } from "./wire.ts";

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const segment = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}$/).refine(v => !v.includes(".."));
const path = z.string().min(1).max(512).refine(v => v.split("/").every(s => segment.safeParse(s).success));
const branch = { branch: path, head: sha };
const pull = { ...branch, base: path, baseHead: sha };
const workflow = { ...branch, workflow: segment, inputs: z.record(z.string(), z.string()).optional() };
export const github = z.object({
  type: z.literal("github"),
  operation: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("repository"), private: z.boolean() }).strict(),
    z.object({ kind: z.literal("commit"), ...branch, path, previousBlob: sha, text: z.string(), message: z.string().min(1) }).strict(),
    z.object({ kind: z.literal("push"), ...branch, commit: sha }).strict(),
    z.object({ kind: z.literal("pull_request"), ...pull, title: z.string().min(1), body: z.string() }).strict(),
    z.object({ kind: z.literal("merge"), ...pull, number: z.number().int().positive() }).strict(),
    z.object({ kind: z.literal("deploy"), ...workflow }).strict(),
    z.object({ kind: z.literal("build"), ...workflow }).strict(),
  ]),
}).strict();

export async function githubAction(op: z.infer<typeof github>["operation"], repo: string, account: string, job: string,
  token: string, run: boolean, signal: AbortSignal, current: () => boolean, prepare: () => void) {
  const parts = repo.split("/");
  check(parts.length === 2 && parts.every(s => segment.safeParse(s).success));
  const root = "/repos/" + repo;
  const request = (route: string, method?: "POST" | "PUT" | "PATCH", body?: unknown) => {
    check(current());
    return fixedRequest("https://api.github.com" + route, token, signal, { method, body, discard: !!method, key: method ? job : undefined });
  };
  const get = async (route: string) => z.record(z.string(), z.unknown()).parse(await request(route));
  const mutate = async (route: string, method: "POST" | "PUT" | "PATCH", body: unknown) => {
    prepare();
    await request(route, method, body);
    return undefined;
  };
  check((await get("/user")).login === account);
  if (op.kind === "repository") {
    check(parts[0] === account);
    if (run) return mutate("/user/repos", "POST", { name: parts[1], private: op.private, description: "OpenBot " + job });
    const result = await get(root);
    check(result.full_name === repo && result.private === op.private && result.description === "OpenBot " + job);
    return String(z.number().int().positive().parse(result.id));
  }
  const ref = async (name: string) => {
    const result = await get(root + "/git/ref/heads/" + name);
    check(result.ref === "refs/heads/" + name);
    return z.object({ type: z.literal("commit"), sha }).parse(result.object).sha;
  };
  const head = await ref(op.branch);
  if (run) check(head === op.head);
  if (op.kind === "push") {
    check(op.commit !== op.head);
    if (run) return mutate(root + "/git/refs/heads/" + op.branch, "PATCH", { sha: op.commit, force: false });
    check(head === op.commit);
    return head;
  }
  if (op.kind === "commit") {
    const route = root + "/contents/" + op.path;
    const file = await get(route + "?ref=" + head);
    const message = op.message + "\n\nOpenBot " + job;
    if (run) {
      check(file.sha === op.previousBlob);
      return mutate(route, "PUT", { message, branch: op.branch, sha: op.previousBlob, content: Buffer.from(op.text).toString("base64") });
    }
    const commit = z.object({ parents: z.array(z.object({ sha })).length(1), commit: z.object({ message: z.string() }) }).parse(await get(root + "/commits/" + head));
    const blob = createHash("sha1").update("blob " + Buffer.byteLength(op.text) + "\0" + op.text).digest("hex");
    check(commit.parents[0]!.sha === op.head && commit.commit.message === message && file.sha === blob);
    return head;
  }
  if (op.kind === "pull_request" || op.kind === "merge") {
    const route = root + "/pulls";
    const side = z.object({ ref: path, sha, repo: z.object({ full_name: z.string() }) });
    const pr = z.object({ number: z.number().int().positive(), head: side, base: side, body: z.string().nullable(), state: z.string() });
    if (run) check(await ref(op.base) === op.baseHead);
    if (op.kind === "pull_request") {
      const body = op.body + "\n\n<!-- OpenBot " + job + " -->";
      if (run) return mutate(route, "POST", { title: op.title, head: op.branch, base: op.base, body });
      const query = new URLSearchParams({ head: parts[0] + ":" + op.branch, base: op.base, state: "all" });
      const matches = z.array(pr).parse(await request(route + "?" + query)).filter(p => p.body === body &&
        p.head.repo.full_name === repo && p.base.repo.full_name === repo && p.head.sha === op.head && p.base.ref === op.base && p.head.ref === op.branch);
      check(matches.length === 1);
      return String(matches[0]!.number);
    }
    const value = await get(route + "/" + op.number);
    const item = pr.parse(value);
    check(item.head.repo.full_name === repo && item.base.repo.full_name === repo && item.head.sha === op.head &&
      item.head.ref === op.branch && item.base.ref === op.base && item.number === op.number);
    if (run) {
      check(item.state === "open" && value.merged === false && item.base.sha === op.baseHead);
      return mutate(route + "/" + op.number + "/merge", "PUT", { sha: op.head, merge_method: "merge", commit_message: "OpenBot " + job });
    }
    check(value.merged === true);
    const merged = sha.parse(value.merge_commit_sha);
    const proof = z.object({ commit: z.object({ message: z.string() }) }).parse(await get(root + "/commits/" + merged));
    check(proof.commit.message.endsWith("OpenBot " + job));
    return merged;
  }
  const route = root + "/actions/workflows/" + op.workflow;
  if (run) return mutate(route + "/dispatches", "POST", { ref: op.branch, inputs: { ...op.inputs, openbot_job: job, openbot_sha: op.head } });
  const query = new URLSearchParams({ branch: op.branch, head_sha: op.head, event: "workflow_dispatch" });
  const runs = z.array(z.object({ display_title: z.string(), head_sha: sha, head_branch: z.string().nullable(), event: z.string(),
    status: z.string(), conclusion: z.string().nullable(), id: z.number().int().positive(),
    repository: z.object({ full_name: z.string() }) })).parse((await get(route + "/runs?" + query)).workflow_runs);
  const matches = runs.filter(r => r.display_title === "OpenBot " + job && r.head_sha === op.head && r.event === "workflow_dispatch" &&
    r.head_branch === op.branch && r.repository.full_name === repo);
  check(matches.length === 1 && matches[0]!.status === "completed" && matches[0]!.conclusion === "success");
  return String(matches[0]!.id);
}
