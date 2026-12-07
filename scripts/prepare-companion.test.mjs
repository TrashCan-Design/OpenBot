import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "vitest";
import { stageCompanionViewerAssets } from "./prepare-companion.mjs";

const require = createRequire(import.meta.url), packageRoot = dirname(dirname(require.resolve("@novnc/novnc")));
function fixture(run) {
  const directory = mkdtempSync(join(tmpdir(), "openbot-companion-assets-"));
  try { return run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test("stages actual pinned noVNC modules and license bytes without a node_modules runtime path", () => fixture(directory => {
  const staged = stageCompanionViewerAssets(directory);
  for (const name of ["core/rfb.js", "vendor/pako/lib/zlib/inflate.js", "LICENSE.txt", "vendor/pako/LICENSE", "docs/LICENSE.MPL-2.0"]) assert.deepEqual(readFileSync(join(staged, name)), readFileSync(join(packageRoot, name)));
  assert.equal(JSON.parse(readFileSync(join(staged, "package.json"), "utf8")).version, "1.7.0");
  assert.equal(stageCompanionViewerAssets(directory), staged);
}));

test("refuses a changed vendor version and retains the previous complete assets", () => fixture(directory => {
  const staged = stageCompanionViewerAssets(directory), vendor = join(directory, "vendor-copy");
  const before = readFileSync(join(staged, "core/rfb.js"));
  cpSync(packageRoot, vendor, { recursive: true });
  writeFileSync(join(vendor, "package.json"), JSON.stringify({ name: "@novnc/novnc", version: "0.0.0" }));
  assert.throws(() => stageCompanionViewerAssets(directory, { packageRoot: vendor }), /pinned/);
  assert.deepEqual(readFileSync(join(staged, "core/rfb.js")), before);
}));

test("refuses linked vendor files and never replaces complete assets with them", () => fixture(directory => {
  const staged = stageCompanionViewerAssets(directory), vendor = join(directory, "vendor-copy");
  cpSync(packageRoot, vendor, { recursive: true });
  rmSync(join(vendor, "core/rfb.js"));
  symlinkSync(join(staged, "core/rfb.js"), join(vendor, "core/rfb.js"));
  assert.throws(() => stageCompanionViewerAssets(directory, { packageRoot: vendor }), /incomplete|regular/);
  assert.deepEqual(readFileSync(join(staged, "core/rfb.js")), readFileSync(join(packageRoot, "core/rfb.js")));
}));
