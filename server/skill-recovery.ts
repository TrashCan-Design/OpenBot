import { createHash, createHmac, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync, type Stats } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import { DATA_DIR } from "./config.ts";
import { redactSecretsInText } from "./redact.ts";
import { isSkillName, parseSkillMd, scanSkillText, skillManifestSchema, SKILL_FILE_MAX_BYTES, stagedStoreSchema, writeManifest } from "./skills.ts";
import { workspaceDir, WORKSPACES_DIR } from "./workspace.ts";

const name = z.string().refine(isSkillName);
export const recoveryRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("scan") }).strict(),
  z.object({ action: z.literal("preview"), name }).strict(),
  z.object({ action: z.literal("recover"), name, revision: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
]);
const key = randomBytes(32);
const blocked = { error: "Skill recovery unavailable. Check the folder and scan again." };
const otherIndex = z.record(z.string(), z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }));

export function recoveryReview(botId: string, skill: string) {
  if (!process.getuid || !isSkillName(skill)) return null;
  try {
    const { skills, manifest, fingerprint } = readState(botId);
    const entry = manifest[skill];
    if (entry?.source !== "local-recovery") return null;
    const current = candidate(skills, skill);
    if (!current || current.sha256 !== entry.sha256 || readState(botId).fingerprint !== fingerprint) return null;
    const token = createHmac("sha256", key)
      .update(JSON.stringify(["enable", botId, skill, current.sha256, current.id, current.parent, fingerprint])).digest("hex");
    return { text: current.text, recoveryToken: token };
  } catch {
    return null;
  }
}

function identity(stat: Stats) {
  return [stat.dev, stat.ino, stat.uid, stat.ctimeMs, stat.size].join(":");
}

function directory(path: string, optional = false) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat && optional) return "-";
  if (!stat?.isDirectory() || stat.uid !== process.getuid?.()) throw new Error("Unsafe directory");
  return identity(stat);
}

function read(path: string, limit: number, budget?: { bytes: number }) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || stat.size > limit) throw new Error("Unsafe file");
  if (budget) {
    budget.bytes -= stat.size;
    if (budget.bytes < 0) throw new Error("Scan limit exceeded");
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const id = identity(stat);
    if (identity(fstatSync(fd)) !== id) throw new Error("File changed");
    const bytes = Buffer.alloc(stat.size);
    if (readSync(fd, bytes, 0, stat.size, 0) !== stat.size || identity(fstatSync(fd)) !== id || identity(lstatSync(path)) !== id) {
      throw new Error("File changed");
    }
    const text = bytes.toString("utf8");
    if (!Buffer.from(text).equals(bytes)) throw new Error("Invalid text");
    return { text, id };
  } finally {
    closeSync(fd);
  }
}

function stateFile(path: string, empty: unknown = {}): unknown {
  return lstatSync(path, { throwIfNoEntry: false }) ? JSON.parse(read(path, 4 * 1024 * 1024).text) : empty;
}

function children(path: string, max: number) {
  const dir = opendirSync(path);
  const names: string[] = [];
  try {
    for (let file = dir.readSync(); file; file = dir.readSync()) {
      if (names.length >= max) throw new Error("Folder too large");
      names.push(file.name);
    }
    return names;
  } finally {
    dir.closeSync();
  }
}

function readState(botId: string) {
  const workspace = workspaceDir(botId);
  const skills = join(workspace, "skills");
  const state = join(DATA_DIR, "skill-state");
  const privateState = join(state, botId);
  const library = join(DATA_DIR, "skills-library");
  const roots = [DATA_DIR, WORKSPACES_DIR, workspace, skills].map((path) => directory(path));
  for (const path of [state, privateState, library]) roots.push(directory(path, true));
  // Legacy indexes are bot-writable. Recovery must neither migrate them nor trust their approval bits.
  if (["skills.json", "staged.json"].some((file) => lstatSync(join(skills, file), { throwIfNoEntry: false }))) {
    throw new Error("Legacy index");
  }
  const raw = stateFile(join(privateState, "skills.json"));
  const manifest = skillManifestSchema.parse(raw);
  if (!isDeepStrictEqual(raw, manifest) || Object.keys(manifest).some((entry) => !isSkillName(entry))) throw new Error("Unknown manifest");
  const staged = stagedStoreSchema.parse(stateFile(join(privateState, "staged.json"), { writes: {} }));
  const imported = otherIndex.parse(stateFile(join(state, "imported-skills.json")));
  const shared = otherIndex.parse(stateFile(join(library, "index.json")));
  const used = new Set<string>();
  for (const index of [manifest, imported, shared]) {
    for (const [entry, value] of Object.entries(index)) {
      used.add(entry);
      used.add(value.sha256);
    }
  }
  for (const write of Object.values(staged.writes)) {
    used.add(write.name);
    used.add(write.sha256);
  }
  const fingerprint = createHash("sha256").update(JSON.stringify([roots, manifest, staged, imported, shared])).digest("hex");
  return { skills, used, manifest, fingerprint };
}

function candidate(root: string, folder: string, budget?: { bytes: number }) {
  const path = join(root, folder);
  const parent = directory(path);
  const entries = children(path, 1);
  if (entries[0] !== "SKILL.md") return null;
  const { text, id } = read(join(path, "SKILL.md"), SKILL_FILE_MAX_BYTES, budget);
  if (directory(path) !== parent || redactSecretsInText(text) !== text) return null;
  const parsed = parseSkillMd(text);
  if ("error" in parsed) return null;
  const sha256 = createHash("sha256").update(text).digest("hex");
  return { parsed, text, sha256, parent, id };
}

export function recoverPrivateSkill(
  botId: string, request: z.infer<typeof recoveryRequest>, existing: () => string[],
) {
  if (!/^[\w-]+$/.test(botId) || !process.getuid) return blocked;
  try {
    const { skills, used, manifest, fingerprint } = readState(botId);
    const candidates = new Map<string, NonNullable<ReturnType<typeof candidate>>>();
    const entries = children(skills, 512);
    const budget = { bytes: 8 * 1024 * 1024 };
    for (const folder of entries) {
      if (!isSkillName(folder) || used.has(folder) || folder === "constructor") continue;
      try {
        const found = candidate(skills, folder, budget);
        if (!found) continue;
        if (found.parsed.name !== folder) used.add(found.parsed.name);
        else if (!used.has(found.sha256)) candidates.set(folder, found);
      } catch {
        if (budget.bytes < 0) return blocked;
      }
    }
    if (candidates.size) for (const entry of existing()) used.add(entry);
    for (const entry of used) candidates.delete(entry);
    if (candidates.size && readState(botId).fingerprint !== fingerprint) return blocked;
    if (request.action === "scan") return { names: [...candidates.keys()].sort() };
    const found = candidates.get(request.name);
    if (!found) return blocked;
    const { text, parsed, sha256, parent, id } = found;
    const revision = createHmac("sha256", key).update(JSON.stringify([botId, fingerprint, parent, id, sha256])).digest("hex");
    const warnings = scanSkillText(text);
    const checked = candidate(skills, request.name);
    if (!checked || checked.id !== id || checked.parent !== parent || checked.sha256 !== sha256) return blocked;
    if (request.action === "preview") return { name: request.name, text, warnings, revision };
    if (revision !== request.revision) return blocked;
    // Adopt the existing file in place. An interrupted atomic manifest write cannot lose its contents or activate it.
    writeManifest(botId, { ...manifest, [request.name]: {
      description: parsed.description, enabled: false, source: "local-recovery", sha256, importedAt: new Date().toISOString(),
      warnings, skippedFiles: [], license: parsed.license, compatibility: parsed.compatibility,
    } });
    return { recovered: request.name };
  } catch {
    return blocked;
  }
}
