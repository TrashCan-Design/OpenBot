import { githubRead } from "./github-read.ts";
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
  const parsed = reference.parse(await githubRead(repository + "/git/ref/heads/" + branch, AbortSignal.timeout(8_000), 16_384));
  const url = root + "/commits/" + parsed.object.sha;
  if (parsed.ref !== "refs/heads/" + branch || parsed.object.url.toLowerCase() !== url.toLowerCase()) return null;
  return parsed.object.sha;
}

export async function checkBranch({ repository, branch, expected }: BranchTarget): Promise<BranchCheck> {
  if (!validBranchTarget({ repository, branch, expected })) throw new Error("Invalid branch target");
  const observed = await head(repository, branch).catch(() => null);
  return { repository, branch, expected, observed, checkedAt: Date.now() };
}
