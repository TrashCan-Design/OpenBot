// SKILL.md reading for the server skill store, the package format and the
// renderer. Pure text, so the same rules validate a skill wherever it is read.

/** Spec rule: lowercase alphanumerics with single hyphens, 1-64 chars,
 * folder name must equal it. The regex IS the traversal gate — no dots, no
 * slashes, no way to name a skill "..". */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SKILL_NAME_MAX = 64;
const SKILL_VERSION_MAX = 64;
export const DESCRIPTION_MAX = 1024;
/** One SKILL.md may be at most this large; the spec recommends <5k tokens. */
export const SKILL_FILE_MAX_BYTES = 256 * 1024;

export function isSkillName(name: string): boolean {
  return name.length >= 1 && name.length <= SKILL_NAME_MAX && SKILL_NAME.test(name);
}

export interface ParsedSkill {
  name: string;
  description: string;
  version?: string;
  license?: string;
  compatibility?: string;
  /** Optional comma-separated frontmatter tags, normalized for browsing. */
  tags?: string[];
  body: string;
}

/** Browsing tags: lowercase slug-ish words, short enough for chip rows. */
const TAG_PATTERN = /^[a-z0-9][a-z0-9-]{0,23}$/;
export const SKILL_TAGS_MAX = 8;

export function parseSkillTags(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const tags = [...new Set(
    raw.split(",").map((tag) => tag.trim().toLowerCase()).filter((tag) => TAG_PATTERN.test(tag)),
  )].slice(0, SKILL_TAGS_MAX);
  return tags.length > 0 ? tags : undefined;
}

/** Unwraps only a matched quote pair, per YAML: "…" unescapes \" \\ \n \r, '…' folds '' to '. */
function unquoteScalar(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2) {
    const last = value.length - 1;
    if (value[0] === '"' && value[last] === '"') {
      let out = "";
      for (let i = 1; i < last; i += 1) {
        const c = value[i]!;
        if (c === "\\" && i + 1 < last) {
          const next = value[i + 1]!;
          if (next === '"' || next === "\\" || next === "n" || next === "r") {
            out += next === "n" ? "\n" : next === "r" ? "\r" : next;
            i += 1;
            continue;
          }
        }
        out += c;
      }
      return out;
    }
    if (value[0] === "'" && value[last] === "'") {
      return value.slice(1, -1).replace(/''/g, "'");
    }
  }
  return value;
}

/** One-line YAML scalar that parseSkillMd reads back unchanged: plain when unambiguous, else double-quoted. */
export function yamlFrontmatterValue(value: string): string {
  const plain =
    value.length > 0 &&
    value === value.trim() &&
    !/[\n\r]/.test(value) &&
    !value.includes('"') &&
    !/^["'&*!|>%@`]/.test(value) &&
    !/^[-?:](\s|$)/.test(value) &&
    !/^[[\]{}#,]/.test(value) &&
    !value.includes(": ") &&
    !value.endsWith(":") &&
    !value.includes(" #") &&
    !/["']$/.test(value);
  return plain ? value : `"${value.replace(/(["\\\n])/g, (c) => (c === "\n" ? "\\n" : `\\${c}`)).replace(/\r/g, "\\r")}"`;
}

export function parseSkillMd(raw: string): ParsedSkill | { error: string } {
  const frontmatter = readSkillFrontmatter(raw);
  if (!frontmatter) return { error: "SKILL.md has no YAML frontmatter (--- block) at the top" };
  const { fields, metadata } = frontmatter;
  const name = fields.name ?? "";
  const description = frontmatter.blockDescription ? fields.description?.trim() : fields.description;
  if (!isSkillName(name)) {
    return { error: `frontmatter name ${JSON.stringify(name)} is not a valid skill name (lowercase, hyphens, max ${SKILL_NAME_MAX})` };
  }
  if (!description || description.length > DESCRIPTION_MAX) {
    return { error: `frontmatter description is required and must be at most ${DESCRIPTION_MAX} characters` };
  }
  const rawVersion = metadata?.version?.trim() || fields.version?.trim() || "";
  const version =
    rawVersion && rawVersion.length <= SKILL_VERSION_MAX && !/[\r\n\0]/.test(rawVersion)
      ? rawVersion
      : undefined;
  return {
    name,
    description,
    ...(version ? { version } : {}),
    license: fields.license || undefined,
    compatibility: fields.compatibility || undefined,
    tags: parseSkillTags(fields.tags),
    body: frontmatter.body,
  };
}

export const SKILL_HEADER = /^\uFEFF?---\r?\n/;

const BLOCK_SCALAR_HEADER = /^([|>])(?:([+-])([1-9])?|([1-9])([+-])?)?(?:[ \t]+#.*)?[ \t]*$/;

function leadingSpaces(line: string): number {
  let n = 0;
  while (n < line.length && line[n] === " ") n += 1;
  return n;
}

function readBlockScalar(
  lines: readonly string[],
  startIndex: number,
  header: RegExpMatchArray,
  parentIndent = -1,
): { value: string; nextIndex: number } {
  const style = header[1] as "|" | ">";
  const chomp = (header[2] ?? header[5] ?? "") as "" | "-" | "+";
  const explicitIndent = header[3] ?? header[4];
  const baseIndent = parentIndent >= 0 ? parentIndent : 0;
  let indent: number | null = explicitIndent ? baseIndent + Number(explicitIndent) : null;

  const collected: string[] = [];
  let cursor = startIndex;
  while (cursor + 1 < lines.length) {
    const next = lines[cursor + 1]!;
    if (next.trim() === "") {
      collected.push(next);
      cursor += 1;
      continue;
    }
    const spaces = leadingSpaces(next);
    if (spaces <= parentIndent || spaces === 0) break;
    if (indent === null) indent = spaces;
    if (spaces < indent) break;
    collected.push(next);
    cursor += 1;
  }

  const blockIndent = indent ?? 0;
  const contentLines = collected.map(line => leadingSpaces(line) >= blockIndent ? line.slice(blockIndent) : "");
  let trailingBlanks = 0;
  while (contentLines.at(-1) === "") {
    contentLines.pop();
    trailingBlanks++;
  }
  if (!contentLines.length) return { value: chomp === "+" ? "\n".repeat(trailingBlanks) : "", nextIndex: cursor };

  let text: string;
  if (style === "|") {
    text = contentLines.join("\n");
  } else {
    let out = "";
    let blankRun = 0;
    let hasContent = false;
    let prevMoreIndented = false;
    for (const line of contentLines) {
      if (line === "") {
        blankRun += 1;
        continue;
      }
      const moreIndented = /^[ \t]/.test(line);
      if (!hasContent) {
        if (blankRun > 0) out += "\n".repeat(blankRun);
        out += line;
        hasContent = true;
      } else if (prevMoreIndented || moreIndented) {
        out += "\n".repeat(blankRun + 1) + line;
      } else if (blankRun > 0) {
        out += "\n".repeat(blankRun) + line;
      } else {
        out += ` ${line}`;
      }
      blankRun = 0;
      prevMoreIndented = moreIndented;
    }
    text = out;
  }

  if (chomp === "-") return { value: text, nextIndex: cursor };
  if (chomp === "+") return { value: `${text}${"\n".repeat(1 + trailingBlanks)}`, nextIndex: cursor };
  return { value: `${text}\n`, nextIndex: cursor };
}

/** Top-level fields, multiline descriptions and one level of metadata. Returns null without a frontmatter block. */
export function readSkillFrontmatter(raw: string): { fields: Record<string, string>; metadata?: Record<string, string>; blockDescription?: boolean; body: string } | null {
  if (!SKILL_HEADER.test(raw)) return null;
  let blockDescription = false;
  const match = raw.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return null;
  const fields: Record<string, string> = {};
  const metadata: Record<string, string> = {};
  const lines = match[1]!.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const kv = lines[i]!.match(/^([A-Za-z][\w-]*):[ \t]*(.*)$/);
    if (!kv) continue;
    const key = kv[1]!.toLowerCase();
    const rest = kv[2]!;

    if (key === "metadata" && (rest.trim() === "" || rest.trim().startsWith("#"))) {
      let childIndent: number | null = null;
      while (i + 1 < lines.length) {
        const next = lines[i + 1]!;
        const trimmed = next.trim();
        if (trimmed === "" || trimmed.startsWith("#")) {
          i += 1;
          continue;
        }
        const spaces = leadingSpaces(next);
        if (spaces === 0) break;
        if (childIndent === null) childIndent = spaces;
        if (spaces === childIndent) {
          const sub = next.slice(spaces).match(/^([A-Za-z][\w.-]*):[ \t]*(.*)$/);
          if (sub) {
            const subRest = sub[2]!;
            const subBlock = subRest.match(BLOCK_SCALAR_HEADER);
            if (subBlock) {
              const parsed = readBlockScalar(lines, i + 1, subBlock, childIndent);
              metadata[sub[1]!.toLowerCase()] = parsed.value;
              i = parsed.nextIndex;
              continue;
            }
            const subVal = unquoteScalar(subRest);
            if (subVal !== "") metadata[sub[1]!.toLowerCase()] = subVal;
          }
        }
        i += 1;
      }
      continue;
    }

    const block = key === "description" && rest.match(BLOCK_SCALAR_HEADER);
    if (key === "description") blockDescription = Boolean(block);
    if (block) {
      const parsed = readBlockScalar(lines, i, block);
      fields[key] = parsed.value;
      i = parsed.nextIndex;
    } else {
      fields[key] = unquoteScalar(rest);
    }
  }
  return { fields, ...(Object.keys(metadata).length ? { metadata } : {}), ...(blockDescription ? { blockDescription } : {}), body: match[2] ?? "" };
}

/** Static red flags before a human review. Presence is a warning shown in
 * the review screen, never a silent rejection — the reviewer decides. These
 * are the three patterns the public registry audits actually caught. */
export function scanSkillText(raw: string): string[] {
  const warnings: string[] = [];
  if (/[A-Za-z0-9+/]{120,}={0,2}/.test(raw)) {
    warnings.push("contains a long base64-looking blob — a common wrapper for hidden instructions or payloads");
  }
  if (/\b(curl|wget)\b[^\n]{0,200}\|\s*(ba|z|da)?sh\b/.test(raw)) {
    warnings.push("pipes a download straight into a shell (curl|sh) — never enable without understanding why");
  }
  // zero-width and bidi-control characters hide text from the reviewer while
  // the model still reads it — the invisible-instruction trick
  if (/[​-‏‪-‮⁠-⁤﻿]/.test(raw)) {
    warnings.push("contains invisible Unicode characters (zero-width or bidi controls) — text you cannot see");
  }
  return warnings;
}
