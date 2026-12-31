import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { CHECKSUMS, READY, REPOSITORY, RUNNER, SERVER, describeFile, metadata } from "./package-headless.mjs";

function runGh(args) {
  return execFileSync("gh", args, { encoding: "utf8", timeout: 180_000, maxBuffer: 8 * 1024 * 1024 });
}

export function publishHeadless({ directory, version, commit, repository, gh = runGh }) {
  const expected = metadata(directory, { version, commit, repository });
  for (const [name, contents] of Object.entries(expected)) {
    if (readFileSync(join(directory, name), "utf8") !== contents) throw new Error(`Stale or damaged ${name}`);
  }
  const tag = `v${version}`;
  const pair = [SERVER, RUNNER, CHECKSUMS];
  const names = [...pair, READY];
  const files = new Map(names.map(name => [name, describeFile(join(directory, name))]));
  const api = path => JSON.parse(gh(["api", `repos/${REPOSITORY}/${path}`]));

  function uploaded() {
    const ref = api(`git/ref/tags/${tag}`);
    if (ref.ref !== `refs/tags/${tag}` || ref.object?.type !== "commit" || ref.object?.sha !== commit) {
      throw new Error(`The installer tag ${tag} does not identify this build`);
    }
    const release = api(`releases/tags/${tag}`);
    if (release.tag_name !== tag || release.draft !== false || release.prerelease !== false || !Array.isArray(release.assets)) {
      throw new Error(`Expected a published stable release for ${tag}`);
    }
    const seen = new Set();
    for (const asset of release.assets) {
      const expected = files.get(asset.name);
      if (!expected) continue;
      if (seen.has(asset.name) || asset.state !== "uploaded" || asset.size !== expected.size || asset.digest !== `sha256:${expected.sha256}`) {
        throw new Error(`Conflicting release asset: ${asset.name}`);
      }
      seen.add(asset.name);
    }
    if (seen.has(READY) && seen.size !== names.length) throw new Error("Incomplete release already marked ready");
    return seen;
  }

  function upload(missing) {
    gh(["release", "upload", tag, ...missing.map(name => join(directory, name)), "--repo", REPOSITORY]);
  }

  let seen = uploaded();
  const missing = pair.filter(name => !seen.has(name));
  if (missing.length) {
    upload(missing);
    seen = uploaded();
  }
  if (!pair.every(name => seen.has(name))) throw new Error("Server pair upload is incomplete");
  if (!seen.has(READY)) {
    upload([READY]);
    if (!uploaded().has(READY)) throw new Error("Missing readiness manifest after upload");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_REPOSITORY, GITHUB_SHA } = process.env;
  if (GITHUB_EVENT_NAME !== "push" || GITHUB_REF !== "refs/heads/codex/windows-installer") {
    throw new Error("Linux assets may publish only on an installer branch push");
  }
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  publishHeadless({ directory: resolve(process.argv[2]), version, commit: GITHUB_SHA, repository: GITHUB_REPOSITORY });
}
