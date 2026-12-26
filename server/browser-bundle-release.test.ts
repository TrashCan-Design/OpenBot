import { afterEach, describe, expect, it } from "vitest";
import { copyFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { OBSCURA_RELEASE, obscuraNoticePayloads } from "./browser-bundle-release.ts";

const temporary: string[] = [];
afterEach(() => { for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true }); });
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "openbot-native-notices-")); temporary.push(directory);
  for (const notice of OBSCURA_RELEASE.notices) copyFileSync(new URL(`../third_party/browser/${notice.file}`, import.meta.url), join(directory, notice.file));
  return directory;
}

describe("verified native image notice payloads", () => {
  it("embeds every complete pinned notice as reproducible compressed bytes", () => {
    const directory = fixture(), result = obscuraNoticePayloads(directory);
    expect(result.map((entry) => entry.file)).toEqual(OBSCURA_RELEASE.notices.map((entry) => entry.file));
    for (const entry of result) expect(gunzipSync(Buffer.from(entry.gzipBase64, "base64"))).toEqual(readFileSync(join(directory, entry.file)));
    expect(obscuraNoticePayloads(directory)).toEqual(result);
  });
  it("fails closed on modified or absent notices without trying a different source", () => {
    const directory = fixture(), file = join(directory, OBSCURA_RELEASE.notices[0].file);
    writeFileSync(file, "unapproved license");
    expect(() => obscuraNoticePayloads(directory)).toThrow(/pinned verification/);
    rmSync(file);
    expect(() => obscuraNoticePayloads(directory)).toThrow();
  });
  it("rejects symbolic notices before reading their targets", () => {
    const directory = fixture(), file = join(directory, OBSCURA_RELEASE.notices[0].file);
    rmSync(file);
    symlinkSync(new URL(`../third_party/browser/${OBSCURA_RELEASE.notices[0].file}`, import.meta.url), file);
    expect(() => obscuraNoticePayloads(directory)).toThrow(/invalid/);
  });
});
