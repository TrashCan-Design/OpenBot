import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import * as atomic from "./atomic.ts";
import { DATA_DIR } from "./config.ts";
import { recoverPrivateSkill, recoveryReview } from "./skill-recovery.ts";
import { listSkills } from "./skills.ts";
import { workspaceDir } from "./workspace.ts";

afterEach(() => { vi.restoreAllMocks(); });

const name = "weekly";
const text = "---\nname: weekly\ndescription: Write a weekly report.\n---\nDraft a summary.";
const setup = (id: string) => {
  const root = join(workspaceDir(id), "skills");
  const file = join(root, name, "SKILL.md");
  const state = join(DATA_DIR, "skill-state", id);
  const manifest = join(state, "skills.json");
  mkdirSync(join(root, name), { recursive: true });
  mkdirSync(state, { recursive: true });
  writeFileSync(file, text);
  return { root, file, manifest };
};
const preview = (id: string) => {
  const result = recoverPrivateSkill(id, { action: "preview", name }, () => []);
  if (!("revision" in result) || !result.revision) throw new Error("Preview unavailable");
  return { action: "recover", name, revision: result.revision } as const;
};

it.skipIf(process.platform === "win32")("keeps interrupted recovery disabled and the original bytes intact", () => {
  const id = "partial";
  const { file, manifest } = setup(id);
  const request = preview(id);
  const write = vi.spyOn(atomic, "writeFileAtomic").mockImplementationOnce(() => { throw new Error("disk full"); });
  expect(recoverPrivateSkill(id, request, () => [])).toHaveProperty("error");
  expect(write).toHaveBeenCalledOnce();
  expect(existsSync(manifest)).toBe(false);
  expect(readFileSync(file, "utf8")).toBe(text);
  expect(listSkills(id)).toEqual([]);
  expect(recoverPrivateSkill(id, preview(id), () => [])).toEqual({ recovered: name });
  expect(listSkills(id)).toMatchObject([{ name, enabled: false }]);
  const token = recoveryReview(id, name)?.recoveryToken;
  expect(token).toBeTruthy();
  writeFileSync(file, text + " Changed.");
  expect(recoveryReview(id, name)).toBeNull();
  renameSync(file, join(DATA_DIR, "changed-skill"));
  writeFileSync(file, text);
  expect(recoveryReview(id, name)?.recoveryToken).not.toBe(token);
});

it.skipIf(process.platform === "win32")("refuses new name collisions, duplicate content and legacy approval files without migrating", () => {
  const id = "collision";
  const { root, manifest } = setup(id);
  const request = preview(id);
  expect(recoverPrivateSkill(id, request, () => [name])).toHaveProperty("error");
  mkdirSync(join(root, "alias"));
  writeFileSync(join(root, "alias", "SKILL.md"), text);
  expect(recoverPrivateSkill(id, { action: "scan" }, () => [])).toEqual({ names: [] });
  writeFileSync(join(root, "skills.json"), "{}");
  expect(recoverPrivateSkill(id, { action: "scan" }, () => [])).toHaveProperty("error");
  expect(readFileSync(join(root, "skills.json"), "utf8")).toBe("{}");
  expect(existsSync(manifest)).toBe(false);
});
