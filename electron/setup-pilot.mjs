import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

const limits = { "openbot-server-linux.tar.gz": 256 << 20, "agy-server-linux-x86_64": 64 << 20 };
const sha = data => createHash("sha256").update(data).digest("hex");
function check(ok) {
  if (!ok) throw new Error("The bundled Linux test packages are missing or have changed. Reinstall the matching Windows test build.");
}

export function pilotManifest(directory, version) {
  const assets = {};
  for (const [name, limit] of Object.entries(limits)) {
    const path = join(directory, name);
    const stat = lstatSync(path);
    check(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 && stat.size <= limit);
    const data = readFileSync(path);
    check(data.length === stat.size);
    assets[name] = { size: data.length, sha256: sha(data) };
  }
  return JSON.stringify({ kind: "openbot-linux-x64-pilot", version, protocol: 1, assets });
}

export function bundledPilot(metadata, resources) {
  if (!Object.hasOwn(metadata, "openbotPilot")) return null;
  const { version, openbotPilot: manifest } = metadata;
  check(typeof manifest === "string" && /^[a-f0-9]{64}$/.test(manifest));
  const directory = join(resources, "linux-pilot");
  const line = pilotManifest(directory, version);
  check(sha(line) === manifest);
  const { assets } = JSON.parse(line);
  const pin = Object.freeze({ version, commit: manifest.slice(0, 40), manifest });
  return {
    pin,
    payload(header) {
      const parts = [Buffer.from(header + line + "\n")];
      for (const [name, asset] of Object.entries(assets)) {
        const path = join(directory, name);
        const stat = lstatSync(path);
        check(stat.isFile() && stat.size === asset.size);
        const data = readFileSync(path);
        check(data.length === asset.size && sha(data) === asset.sha256);
        parts.push(data);
      }
      return Buffer.concat(parts);
    },
  };
}
