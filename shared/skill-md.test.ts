import { describe, expect, it } from "vitest";

import {
  parseSkillMd,
  readSkillFrontmatter,
  yamlFrontmatterValue,
} from "./skill-md.ts";

describe("shared/skill-md YAML frontmatter parsing", () => {
  it("parses folded block scalars (>, >-, >+) without storing the indicator literally", () => {
    const raw = [
      "---",
      "name: sql-audit",
      "description: >-",
      "  Use when auditing SQL migrations",
      "  and verifying index safety.",
      "",
      "  Includes rollback checks.",
      "---",
      "",
      "# SQL Audit",
    ].join("\n");

    const parsed = parseSkillMd(raw);
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) return;
    expect(parsed.description).toBe("Use when auditing SQL migrations and verifying index safety.\nIncludes rollback checks.");
    expect(parsed.body).toContain("# SQL Audit");
  });

  it("parses literal block scalars (|, |-, |+) and preserves line breaks and chomping", () => {
    const clipped = [
      "---",
      "name: release-notes",
      "description: |",
      "  Line one.",
      "  Line two.",
      "---",
      "Body",
    ].join("\n");
    const fm = readSkillFrontmatter(clipped);
    expect(fm?.fields.description).toBe("Line one.\nLine two.\n");
    const parsed = parseSkillMd(clipped);
    expect("error" in parsed).toBe(false);
    if (!("error" in parsed)) expect(parsed.description).toBe("Line one.\nLine two.");

    const kept = [
      "---",
      "name: keep-newlines",
      "description: |+",
      "  First line.",
      "",
      "---",
      "Body",
    ].join("\n");
    expect(readSkillFrontmatter(kept)?.fields.description).toBe("First line.\n\n");

    const stripped = [
      "---",
      "name: strip-newlines",
      "description: |-",
      "  Exact line.",
      "",
      "---",
      "Body",
    ].join("\n");
    expect(readSkillFrontmatter(stripped)?.fields.description).toBe("Exact line.");
  });

  it("supports explicit indentation indicators, inline comments on block headers, and more-indented lines", () => {
    const raw = [
      "---",
      "name: custom-indent",
      "description: >-2 # folded with explicit indent",
      "  Intro line",
      "  continues here.",
      "    - item one",
      "    - item two",
      "---",
      "Body",
    ].join("\n");

    const parsed = parseSkillMd(raw);
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) return;
    expect(parsed.description).toBe("Intro line continues here.\n  - item one\n  - item two");
  });

  it("rejects block scalar indicators with no indented body instead of accepting '>' or '|'", () => {
    for (const indicator of [">", ">-", ">+", "|", "|-", "|+"]) {
      const raw = [
        "---",
        "name: empty-block",
        `description: ${indicator}`,
        "license: MIT",
        "---",
        "Body",
      ].join("\n");
      const parsed = parseSkillMd(raw);
      expect("error" in parsed).toBe(true);
    }
  });

  it("extracts metadata.version and falls back to top-level version", () => {
    const withMetadata = [
      "---",
      "name: versioned-skill",
      "description: Checks migrations.",
      "metadata:",
      '  version: "1.7.2"',
      "  author: example",
      "---",
      "Body",
    ].join("\n");
    const parsedMeta = parseSkillMd(withMetadata);
    expect("error" in parsedMeta).toBe(false);
    if ("error" in parsedMeta) return;
    expect(parsedMeta.version).toBe("1.7.2");

    const withTopLevel = [
      "---",
      "name: top-version",
      "description: Checks deployments.",
      "version: 2.0.0-rc.1",
      "---",
      "Body",
    ].join("\n");
    const parsedTop = parseSkillMd(withTopLevel);
    expect("error" in parsedTop).toBe(false);
    if ("error" in parsedTop) return;
    expect(parsedTop.version).toBe("2.0.0-rc.1");

    const withBoth = [
      "---",
      "name: both-versions",
      "description: Prefers metadata.version.",
      "version: 0.9.0",
      "metadata:",
      "  version: 1.0.0",
      "---",
      "Body",
    ].join("\n");
    const parsedBoth = parseSkillMd(withBoth);
    expect("error" in parsedBoth).toBe(false);
    if ("error" in parsedBoth) return;
    expect(parsedBoth.version).toBe("1.0.0");
  });

  it("handles UTF-8 BOM, CRLF line endings, yamlFrontmatterValue round-trip, and treats YAML anchors/tags as literal text", () => {
    const raw = "\uFEFF---\r\nname: windows-skill\r\ndescription: >\r\n  Handles CRLF\r\n  and &anchor *alias !!js/function safely.\r\nmetadata:\r\n  version: '3.1.0'\r\n---\r\nBody\r\n";
    const parsed = parseSkillMd(raw);
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) return;
    expect(parsed.description).toBe("Handles CRLF and &anchor *alias !!js/function safely.");
    expect(parsed.version).toBe("3.1.0");

    const tricky = 'Has "quotes", #hash, : colon\nand newline';
    const roundTripped = parseSkillMd(`---\nname: round-trip\ndescription: ${yamlFrontmatterValue(tricky)}\n---\nBody\n`);
    expect("error" in roundTripped).toBe(false);
    if (!("error" in roundTripped)) expect(roundTripped.description).toBe(tricky);
  });

  it("round-trips a description containing a carriage return", () => {
    const description = "First\rSecond";
    const raw = `---\nname: round-trip\ndescription: ${yamlFrontmatterValue(description)}\n---\n`;
    expect(parseSkillMd(raw)).toMatchObject({ description });
  });

  it("keeps single-line descriptions literal and limits the full block", () => {
    const description = 'C:\\reports\\run #1 "quoted"\r\nline 2';
    expect(parseSkillMd(`---\nname: notes\ndescription: ${yamlFrontmatterValue(description)}\n---\n`)).toMatchObject({ description });
    expect(parseSkillMd("---\nname: notes\ndescription: Plain #1\n---\n")).toMatchObject({ description: "Plain #1" });
    expect(parseSkillMd(`---\nname: notes\ndescription: >-\n  ${"a".repeat(1025)}\n---\n`)).toHaveProperty("error");
  });
});
