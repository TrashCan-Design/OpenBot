import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { Header, Pax } from "tar";
import { files, type TrajectoryStorage } from "./storage.ts";

function header(path: string, size: number, mtime: Date) {
  const block = Buffer.alloc(512);
  const entry = new Header({ path, size, mtime, type: "File", mode: 0o600 });
  if (entry.encode(block)) return Buffer.concat([new Pax({ path, size, mtime }).encode(), block]);
  return block;
}

const padding = (size: number) => Buffer.alloc((512 - size % 512) % 512);

export async function* trajectoryArchive(storage: TrajectoryStorage, snapshot: Awaited<ReturnType<TrajectoryStorage["snapshot"]>>, date: Date) {
  const manifest = Buffer.from(JSON.stringify({ schema: "openbot.trajectory.v1", exported_at: date.toISOString(), ...snapshot.stats }));
  yield header("manifest.json", manifest.length, date);
  yield manifest;
  yield padding(manifest.length);
  for await (const name of files(storage.root)) {
    const path = join(storage.root, name);
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await file.stat();
      const size = snapshot.size(path, stat.size);
      if (!stat.isFile() || stat.nlink !== 1 || !size) continue;
      yield header(name.startsWith("frames/") ? name : "trajectories/" + name, size, stat.mtime);
      let remaining = size;
      for await (const chunk of file.createReadStream({ start: 0, end: size - 1, autoClose: false })) {
        remaining -= chunk.length;
        yield chunk;
      }
      if (remaining) throw new Error("Incomplete trajectory archive entry");
      yield padding(size);
    } finally { await file.close(); }
  }
  yield Buffer.alloc(1024);
}
