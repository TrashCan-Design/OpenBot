import { z } from "zod";
import { validBranchTarget, type BranchCheck, type BranchTarget } from "../../shared/execution-policy.ts";

const commit = z.string().regex(/^[a-f0-9]{40}$/);
export const branchRequest = z.object({
  action: z.literal("checkGitHubBranch"),
  confirmed: z.literal(true),
  id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  repository: z.string(), branch: z.string(), expected: commit,
}).strict().refine(validBranchTarget);

const reference = z.object({
  ref: z.string(),
  object: z.object({ type: z.literal("commit"), sha: commit, url: z.string() }),
});

async function head(repository: string, branch: string): Promise<string | null> {
  const root = "https://api.github.com/repos/" + repository + "/git";
  const response = await fetch(root + "/ref/heads/" + branch, {
    method: "GET", redirect: "error", credentials: "omit", cache: "no-store",
    headers: { Accept: "application/vnd.github+json", "User-Agent": "OpenBot" },
    signal: AbortSignal.timeout(8_000),
  });
  if (response.status !== 200 || response.redirected || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.length;
      if (bytes > 16_384) return null;
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel();
  }
  const parsed = reference.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  const url = root + "/commits/" + parsed.object.sha;
  if (parsed.ref !== "refs/heads/" + branch || parsed.object.url.toLowerCase() !== url.toLowerCase()) return null;
  return parsed.object.sha;
}

export async function checkBranch({ repository, branch, expected }: BranchTarget): Promise<BranchCheck> {
  if (!validBranchTarget({ repository, branch, expected })) throw new Error("Invalid branch target");
  const observed = await head(repository, branch).catch(() => null);
  return { repository, branch, expected, observed, checkedAt: Date.now() };
}
