import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats as FileStats } from "node:fs";
import { chmod, lstat, mkdir, open, opendir, readFile, rename, rm, writeFile, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";

export const emptyStats = () => ({ turns: 0, steps: 0, jsonlBytes: 0, frameCount: 0, frameBytes: 0, totalBytes: 0 });
export type Stats = ReturnType<typeof emptyStats>;
const missing = (err: unknown) => (err as NodeJS.ErrnoException).code === "ENOENT";
const mode = { mode: 0o600 };
const noFollow = constants.O_NOFOLLOW ?? 0;

async function directory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory()) throw new Error("Invalid trajectory directory");
  if (process.platform !== "win32" && (stat.mode & 0o077)) await chmod(path, 0o700);
  return path;
}

async function* entries(path: string) {
  try {
    if (!(await lstat(path)).isDirectory()) throw new Error("Invalid trajectory directory");
    for await (const entry of await opendir(path)) yield entry;
  } catch (error) { if (!missing(error)) throw error; }
}

export async function* files(root: string) {
  for await (const day of entries(root)) {
    if (!day.isDirectory() || !/^\d{4}-\d\d-\d\d$/.test(day.name)) continue;
    for await (const file of entries(join(root, day.name))) {
      if (file.isFile() && /^[\w.-]+\.jsonl$/.test(file.name)) yield day.name + "/" + file.name;
    }
  }
  for await (const prefix of entries(join(root, "frames"))) {
    if (!prefix.isDirectory() || !/^[0-9a-f]{2}$/.test(prefix.name)) continue;
    for await (const file of entries(join(root, "frames", prefix.name))) {
      if (file.isFile() && file.name.startsWith(prefix.name) && /^[0-9a-f]{64}\.(png|jpg|webp)$/.test(file.name)) {
        yield "frames/" + prefix.name + "/" + file.name;
      }
    }
  }
}

export function threadFile(thread: string) {
  return (/^[\w-][\w.-]{0,69}$/.test(thread) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(thread)
    ? thread : createHash("sha256").update(thread).digest("hex")) + ".jsonl";
}

async function withRepairFile(path: string, expected: FileStats, repair: (file: FileHandle) => Promise<void>) {
  // Windows append handles lack the FILE_WRITE_DATA access required for truncation.
  const file = await open(path, constants.O_RDWR | noFollow);
  try {
    const current = await file.stat();
    if (!current.isFile() || current.nlink !== 1 || current.dev !== expected.dev ||
      current.ino !== expected.ino || current.size !== expected.size) {
      throw new Error("Trajectory changed during recovery");
    }
    await repair(file);
  } finally { await file.close(); }
}

async function recoverTail(root: string, path: string, file: FileHandle, stat: FileStats) {
  const { size } = stat;
  if (!size) return false;
  const last = Buffer.alloc(1);
  if ((await file.read(last, 0, 1, size - 1)).bytesRead !== 1) throw new Error("Incomplete trajectory read");
  if (last.toString() === "\n") return false;
  const block = Buffer.alloc(65536);
  let start = size;
  while (start > 0) {
    const length = Math.min(start, block.length);
    start -= length;
    if ((await file.read(block, 0, length, start)).bytesRead !== length) throw new Error("Incomplete trajectory read");
    const newline = block.subarray(0, length).lastIndexOf(10);
    if (newline >= 0) {
      start += newline + 1;
      break;
    }
  }
  const tail = () => file.createReadStream({ start, end: size - 1, autoClose: false });
  if (last.toString() === "}") {
    let text = "";
    for await (const chunk of tail().setEncoding("utf8")) text += chunk;
    try {
      const record = JSON.parse(text);
      if (record?.schema === "openbot.trajectory.v1" && Array.isArray(record.steps)) {
        await withRepairFile(path, stat, async handle => {
          if ((await handle.write("\n", size)).bytesWritten !== 1) throw new Error("Incomplete trajectory recovery");
        });
        return true;
      }
    } catch (err) { if (!(err instanceof SyntaxError)) throw err; }
  }
  const backup = await open(join(root, randomUUID() + ".partial"), "wx", mode.mode);
  try {
    for await (const chunk of tail()) await backup.writeFile(chunk);
    if ((await backup.stat()).size !== size - start) throw new Error("Incomplete trajectory recovery");
  } finally { await backup.close(); }
  await withRepairFile(path, stat, handle => handle.truncate(start));
  return true;
}

async function countEpisodes(root: string, path: string, stats: Stats) {
  const file = await open(path, constants.O_RDONLY | noFollow);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || !stat.size) return;
    await recoverTail(root, path, file, stat);
    const lines = createInterface({ input: file.createReadStream({ start: 0, autoClose: false }), crlfDelay: Infinity });
    for await (const line of lines) {
      try {
        const record = JSON.parse(line);
        if (record?.schema === "openbot.trajectory.v1" && Array.isArray(record.steps)) {
          stats.turns++;
          stats.steps += record.steps.length;
        }
      } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    }
    stats.jsonlBytes += (await file.stat()).size;
  } finally { await file.close(); }
}

async function rebuild(root: string) {
  const stats = emptyStats();
  for await (const name of files(root)) {
    const path = join(root, name);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1) continue;
    if (name.endsWith(".jsonl")) {
      await countEpisodes(root, path, stats);
    } else {
      stats.frameCount++;
      stats.frameBytes += stat.size;
    }
  }
  stats.totalBytes = stats.jsonlBytes + stats.frameBytes;
  return stats;
}

export class TrajectoryStorage {
  readonly root: string;
  private stats?: Stats;
  private tail = Promise.resolve();
  private pending = 0;
  private failure = false;
  private readonly exports = new Set<Map<string, number>>();

  constructor(dataDir: string) { this.root = join(dataDir, "trajectories"); }

  private async load() {
    if (this.stats) return this.stats;
    const pending = await lstat(join(this.root, "stats.pending")).catch(error => {
      if (!missing(error)) throw error;
    });
    if (pending) {
      const stats = await rebuild(this.root);
      await this.save(stats);
      return this.stats = stats;
    }
    try {
      const file = join(this.root, "stats.json");
      const stat = await lstat(file);
      if (stat.isFile() && stat.size < 4096) {
        const values = JSON.parse(await readFile(file, "utf8"));
        const stats = emptyStats();
        for (const key of Object.keys(stats) as (keyof Stats)[]) stats[key] = values?.[key];
        if (Object.values(stats).every(n => Number.isSafeInteger(n) && n >= 0) &&
          stats.totalBytes === stats.frameBytes + stats.jsonlBytes) return this.stats = stats;
      }
    } catch (error) { if (!missing(error) && !(error instanceof SyntaxError)) throw error; }
    const stats = await rebuild(this.root);
    if (stats.totalBytes) await this.save(stats);
    return this.stats = stats;
  }

  private async changing(path: string, size: number) {
    for (const offsets of this.exports) if (!offsets.has(path)) offsets.set(path, size);
    await writeFile(join(this.root, "stats.pending"), "", { ...mode, flag: "wx" });
  }

  private async save(stats: Stats) {
    const tmp = join(this.root, randomUUID() + ".tmp");
    try {
      await writeFile(tmp, JSON.stringify(stats), { ...mode, flag: "wx" });
      await rename(tmp, join(this.root, "stats.json"));
      await rm(join(this.root, "stats.pending"), { force: true });
    } catch (error) { await rm(tmp, { force: true }); throw error; }
  }

  private queue(bytes: number, work: () => Promise<void>) {
    if (this.pending + bytes > 96 * 1024 * 1024) {
      this.failure = true;
      return false;
    }
    this.pending += bytes;
    this.tail = this.tail.then(work).catch(() => {
      this.failure = true;
      this.stats = undefined;
      console.error("Trajectory write failed. Check storage and directory permissions.");
    }).finally(() => { this.pending -= bytes; });
    return true;
  }

  async flush() { await this.tail; }

  private readStats<T>(read: (stats: Stats) => T): Promise<T> {
    const task = this.tail.then(async () => {
      if (this.failure) {
        this.failure = false;
        throw new Error("Some trajectory data could not be saved");
      }
      if (this.stats?.totalBytes) {
        try { await lstat(join(this.root, "stats.json")); }
        catch (error) {
          if (!missing(error)) throw error;
          this.stats = undefined;
        }
      }
      return read({ ...await this.load() });
    });
    this.tail = task.then(() => {}, () => {});
    return task;
  }

  status() {
    return this.readStats(stats => stats);
  }

  snapshot() {
    return this.readStats(stats => {
      const offsets = new Map<string, number>();
      this.exports.add(offsets);
      return {
        stats,
        size: (path: string, size: number) => offsets.get(path) ?? size,
        close: () => this.exports.delete(offsets),
      };
    });
  }

  frame(bytes: Buffer, ext: string) {
    const sha = createHash("sha256").update(bytes).digest("hex");
    const accepted = this.queue(bytes.length, async () => {
      const stats = await this.load();
      await directory(this.root);
      const base = await directory(join(this.root, "frames"));
      const dir = await directory(join(base, sha.slice(0, 2)));
      const path = join(dir, sha + "." + ext);
      try {
        const existing = await lstat(path);
        if (!existing.isFile() || existing.nlink !== 1 || existing.size !== bytes.length) throw new Error("Invalid frame");
        return;
      } catch (error) { if (!missing(error)) throw error; }
      const tmp = join(dir, randomUUID() + ".tmp");
      try {
        await writeFile(tmp, bytes, { ...mode, flag: "wx" });
        await this.changing(path, 0);
        await rename(tmp, path);
      } catch (error) { await rm(tmp, { force: true }); throw error; }
      stats.frameCount++;
      stats.frameBytes += bytes.length;
      stats.totalBytes += bytes.length;
      await this.save(stats);
    });
    return accepted ? sha : null;
  }

  stage(id: string, chunk: string) {
    return this.queue(Buffer.byteLength(chunk), async () => {
      await directory(this.root);
      const file = await open(join(this.root, id + ".part"), constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | noFollow, mode.mode);
      try { await file.writeFile(chunk); } finally { await file.close(); }
    });
  }

  discard(id: string) {
    this.queue(0, () => rm(join(this.root, id + ".part"), { force: true }));
  }

  append(day: string, thread: string, start: string, staged: { id: string; bytes: number } | undefined, end: string, count: number) {
    const accepted = this.queue(Buffer.byteLength(start) + Buffer.byteLength(end), async () => {
      let stats = await this.load();
      await directory(this.root);
      const dir = await directory(join(this.root, day));
      const path = join(dir, threadFile(thread));
      const file = await open(path, constants.O_CREAT | constants.O_APPEND | constants.O_RDWR | noFollow, mode.mode);
      let size = 0;
      let rollback: number | undefined;
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.nlink !== 1) throw new Error("Invalid trajectory file");
        if (process.platform !== "win32" && stat.mode & 0o077) await file.chmod(0o600);
        let offset = stat.size;
        await this.changing(path, offset);
        if (await recoverTail(this.root, path, file, stat)) {
          offset = (await file.stat()).size;
          stats = await rebuild(this.root);
          this.stats = stats;
        }
        rollback = offset;
        if (!staged) await file.writeFile(start + end);
        else {
          const part = await open(join(this.root, staged.id + ".part"), constants.O_RDONLY | noFollow);
          try {
            const stat = await part.stat();
            if (!stat.isFile() || stat.nlink !== 1 || stat.size !== staged.bytes) throw new Error("Invalid trajectory stage");
            await file.writeFile(start);
            let copied = 0;
            for await (const chunk of part.createReadStream({ autoClose: false })) {
              await file.writeFile(chunk);
              copied += chunk.length;
            }
            if (copied !== staged.bytes) throw new Error("Incomplete trajectory stage");
          } finally { await part.close(); }
          await file.writeFile(end);
        }
        size = (await file.stat()).size - offset;
      } catch (error) {
        if (rollback !== undefined) {
          const current = await file.stat();
          if (current.size > rollback) await withRepairFile(path, current, handle => handle.truncate(rollback));
        }
        throw error;
      } finally {
        await file.close();
      }
      stats.turns++;
      stats.steps += count;
      stats.jsonlBytes += size;
      stats.totalBytes += size;
      await this.save(stats);
    });
    if (staged) this.discard(staged.id);
    return accepted;
  }
}
