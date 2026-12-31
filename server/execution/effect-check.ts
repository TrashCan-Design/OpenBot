import { createHash, createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import { githubCheck, githubTarget, receipt, receiptKind, type GitHubTarget, type GitHubCheck, type ReceiptKind } from "../../shared/execution-evidence.ts";
import { githubRead } from "./github-read.ts";

const confirm = { confirmed: z.literal(true), id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/) };
export const effectRequest = z.union([
  z.object({ ...confirm, action: z.literal("checkGitHubResult"), request: githubTarget }).strict(),
  z.object({ ...confirm, action: z.literal("verifyReceipt"), signed: z.string().max(8192) }).strict(),
]);

const ref = z.object({ ref: z.string(), sha: z.string(), repo: z.object({ full_name: z.string() }) });
const pull = z.object({
  url: z.string(), number: z.number(), head: ref, base: ref, state: z.enum(["open", "closed"]),
  merged: z.boolean(), merge_commit_sha: z.string().nullable(),
});
const deployment = z.object({
  id: z.number(), url: z.string(), environment: z.string(), ref: z.string(), sha: z.string(),
});
const statuses = z.array(z.object({ deployment_url: z.string(), environment: z.string(), state: z.string() })).length(1);
const workflow = z.object({
  id: z.number(), url: z.string(), repository: z.object({ full_name: z.string() }), head_repository: z.object({ full_name: z.string() }),
  head_branch: z.string(), head_sha: z.string(), path: z.string(), status: z.string(), conclusion: z.string().nullable(),
});

async function observation(request: GitHubTarget, signal: AbortSignal) {
  const { kind, repository, reference, source, target } = request;
  const endpoint = { pull: "pulls", deployment: "deployments", workflow: "actions/runs" }[kind];
  const path = repository + "/" + endpoint + "/" + reference;
  const url = "https://api.github.com/repos/" + path.toLowerCase();
  const sameRepo = (name: string) => name.toLowerCase() === repository.toLowerCase();
  const raw = await githubRead(path, signal);
  if (kind === "pull") {
    const item = pull.parse(raw);
    if (item.url.toLowerCase() !== url || item.number !== Number(reference) || !sameRepo(item.base.repo.full_name) ||
        !sameRepo(item.head.repo.full_name) || item.head.ref !== source || item.base.ref !== target) return;
    if (!item.merged) return { observed: item.head.sha, state: item.state };
    if (item.state === "closed" && item.merge_commit_sha) return { observed: item.head.sha, state: "merged", merge: item.merge_commit_sha };
    return;
  }
  if (kind === "workflow") {
    const item = workflow.parse(raw);
    if (item.url.toLowerCase() !== url || item.id !== Number(reference) || !sameRepo(item.repository.full_name) ||
        !sameRepo(item.head_repository.full_name) || item.head_branch !== source || item.path !== target) return;
    if (item.status === "completed" && item.conclusion) return { observed: item.head_sha, state: item.conclusion };
    if (item.conclusion === null && ["pending", "queued", "in_progress", "waiting", "requested"].includes(item.status)) {
      return { observed: item.head_sha, state: item.status };
    }
    return;
  }
  const item = deployment.parse(raw);
  if (item.url.toLowerCase() !== url || item.id !== Number(reference) || item.environment !== target || item.ref !== source) return;
  const [latest] = statuses.parse(await githubRead(path + "/statuses?per_page=1", signal));
  if (!latest || latest.deployment_url.toLowerCase() !== url || latest.environment !== target) return;
  return { observed: item.sha, state: latest.state };
}

export async function checkGitHubResult(input: GitHubTarget): Promise<GitHubCheck> {
  const request = githubTarget.parse(input);
  const result = await observation(request, AbortSignal.timeout(8_000)).catch(() => undefined);
  const checkedAt = Date.now();
  const parsed = githubCheck.safeParse({ request, ...result, checkedAt });
  return parsed.success ? parsed.data : { request, observed: null, state: "unknown", checkedAt };
}

function receiptKey(kind: ReceiptKind) {
  const encoded = process.env["OPENBOT_RECEIPT_" + kind.toUpperCase() + "_KEY"];
  if (!encoded || !/^[A-Za-z0-9+/]{59}=$/.test(encoded)) return;
  try {
    const key = createPublicKey({ key: Buffer.from(encoded, "base64"), format: "der", type: "spki" });
    if (key.asymmetricKeyType === "ed25519") return key;
  } catch { return; }
}

export function trustedReceiptKinds() {
  return receiptKind.options.filter(kind => receiptKey(kind) !== undefined);
}

export function verifyReceipt(step: string, signed: string) {
  try {
    const envelope = z.object({ evidence: receipt, signature: z.string().regex(/^[a-zA-Z0-9_-]{86}$/) }).strict().parse(JSON.parse(signed));
    const { evidence, signature } = envelope;
    const key = receiptKey(evidence.kind);
    const checkedAt = Date.now();
    if (!key || evidence.step !== step || evidence.at > checkedAt) return;
    const bytes = Buffer.from("OpenBot receipt v1\n" + JSON.stringify(evidence, Object.keys(evidence).sort()));
    if (!verify(null, bytes, key, Buffer.from(signature, "base64url"))) return;
    const issuer = createHash("sha256").update(key.export({ format: "der", type: "spki" })).digest("hex");
    return { evidence, issuer, checkedAt };
  } catch { return; }
}
