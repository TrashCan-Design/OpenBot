import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function copyTree(source, destination) {
  const entry = lstatSync(source);
  if (entry.isSymbolicLink() || !entry.isDirectory() && !entry.isFile()) throw new Error("Companion viewer assets must be regular package entries.");
  if (entry.isFile()) { copyFileSync(source, destination); return; }
  mkdirSync(destination, { recursive: true });
  for (const name of readdirSync(source)) copyTree(join(source, name), join(destination, name));
}

export function stageCompanionViewerAssets(outputDirectory, { packageRoot = dirname(dirname(require.resolve("@novnc/novnc"))) } = {}) {
  const metadata = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
  if (metadata.name !== "@novnc/novnc" || metadata.version !== "1.7.0") throw new Error("Companion viewer requires pinned noVNC 1.7.0 assets.");
  for (const name of ["package.json", "LICENSE.txt", "core/rfb.js", "vendor/pako/LICENSE"]) {
    if (!lstatSync(join(packageRoot, name)).isFile() || lstatSync(join(packageRoot, name)).isSymbolicLink()) throw new Error("Companion viewer package is incomplete.");
  }
  mkdirSync(outputDirectory, { recursive: true });
  const scratch = mkdtempSync(join(outputDirectory, ".novnc-stage-")), staged = join(scratch, "novnc"), destination = join(outputDirectory, "novnc"), previous = join(scratch, "previous");
  try {
    mkdirSync(staged);
    for (const name of ["core", "vendor", "package.json", "LICENSE.txt"]) copyTree(join(packageRoot, name), join(staged, name));
    mkdirSync(join(staged, "docs"));
    for (const name of readdirSync(join(packageRoot, "docs")).filter(name => name.startsWith("LICENSE"))) copyTree(join(packageRoot, "docs", name), join(staged, "docs", name));
    if (existsSync(join(packageRoot, "AUTHORS"))) copyTree(join(packageRoot, "AUTHORS"), join(staged, "AUTHORS"));
    if (existsSync(destination)) {
      if (!lstatSync(destination).isDirectory() || lstatSync(destination).isSymbolicLink()) throw new Error("Companion viewer destination is not a regular directory.");
      renameSync(destination, previous);
    }
    try { renameSync(staged, destination); }
    catch (error) { if (existsSync(previous)) renameSync(previous, destination); throw error; }
    return destination;
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const destination = stageCompanionViewerAssets(join(sourceRoot, "dist-companion"));
  console.log(`Companion viewer assets ready: ${destination}`);
}
