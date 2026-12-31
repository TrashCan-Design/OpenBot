import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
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

async function recoverTail(root: string, file: FileHandle, size: number) {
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
      if (record.schema === "openbot.trajectory.v1" && Array.isArray(record.steps)) {
        await file.writeFile("\n");
        return true;
      }
    } catch (err) { if (!(err instanceof SyntaxError)) throw err; }
  }
  const backup = await open(join(root, randomUUID() + ".partial"), "wx", mode.mode);
  try {
    for await (const chunk of tail()) await backup.writeFile(chunk);
    if ((await backup.stat()).size !== size - start) throw new Error("Incomplete trajectory recovery");
  } finally { await backup.close(); }
  await file.truncate(start);
  return true;
}

async function rebuild(root: string) {
  const stats = emptyStats();
  for await (const name of files(root)) {
    const path = join(root, name);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1) continue;
    if (name.endsWith(".jsonl")) {
      const lines = createInterface({ input: createReadStream(path, { flags: "r" }), crlfDelay: Infinity });
      for await (const line of lines) {
        try {
          const record = JSON.parse(line);
          if (record.schema === "openbot.trajectory.v1" && Array.isArray(record.steps)) {
            stats.turns++;
            stats.steps += record.steps.length;
          }
        } catch { /* A crash can leave an incomplete last line. */ }
      }
      stats.jsonlBytes += stat.size;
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
  private writing?: { path: string; size: number };

  constructor(dataDir: string) { this.root = join(dataDir, "trajectories"); }

  private async load() {
    if (this.stats) return this.stats;
    try {
      const file = join(this.root, "stats.json");
      const stat = await lstat(file);
      if (stat.isFile() && stat.size < 4096) {
        const values = JSON.parse(await readFile(file, "utf8"));
        const stats = emptyStats();
        for (const key of Object.keys(stats) as (keyof Stats)[]) stats[key] = values[key];
        if (Object.values(stats).every(n => Number.isSafeInteger(n) && n >= 0) &&
          stats.totalBytes === stats.frameBytes + stats.jsonlBytes) return this.stats = stats;
      }
    } catch (error) { if (!missing(error) && !(error instanceof SyntaxError)) throw error; }
    const stats = await rebuild(this.root);
    if (stats.totalBytes) await this.save(stats);
    return this.stats = stats;
  }

  private async save(stats: Stats) {
    const tmp = join(this.root, randomUUID() + ".tmp");
    try {
      await writeFile(tmp, JSON.stringify(stats), { ...mode, flag: "wx" });
      await rename(tmp, join(this.root, "stats.json"));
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

  async status(): Promise<Stats> {
    await this.flush();
    if (this.failure) {
      this.failure = false;
      throw new Error("Some trajectory data could not be saved");
    }
    const task = this.tail.then(async () => {
      if (this.stats?.totalBytes) {
        try { await lstat(join(this.root, "stats.json")); }
        catch (error) {
          if (!missing(error)) throw error;
          this.stats = undefined;
        }
      }
      return { ...await this.load() };
    });
    this.tail = task.then(() => {}, () => {});
    return task;
  }

  committedSize(path: string, size: number) {
    return this.writing?.path === path ? Math.min(size, this.writing.size) : size;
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

  append(day: string, thread: string, start: string, staged: string | undefined, end: string, count: number) {
    const accepted = this.queue(Buffer.byteLength(start) + Buffer.byteLength(end), async () => {
      let stats = await this.load();
      await directory(this.root);
      const dir = await directory(join(this.root, day));
      const path = join(dir, threadFile(thread));
      const file = await open(path, constants.O_CREAT | constants.O_APPEND | constants.O_RDWR | noFollow, mode.mode);
      let size = 0;
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.nlink !== 1) throw new Error("Invalid trajectory file");
        if (process.platform !== "win32" && stat.mode & 0o077) await file.chmod(0o600);
        let offset = stat.size;
        if (await recoverTail(this.root, file, offset)) {
          offset = (await file.stat()).size;
          stats = await rebuild(this.root);
          this.stats = stats;
        }
        this.writing = { path, size: offset };
        if (!staged) await file.writeFile(start + end);
        else {
          await file.writeFile(start);
          for await (const chunk of createReadStream(join(this.root, staged + ".part"))) await file.writeFile(chunk);
          await file.writeFile(end);
        }
        size = (await file.stat()).size - offset;
      } catch (error) {
        if (this.writing) await file.truncate(this.writing.size);
        throw error;
      } finally {
        this.writing = undefined;
        await file.close();
      }
      stats.turns++;
      stats.steps += count;
      stats.jsonlBytes += size;
      stats.totalBytes += size;
      await this.save(stats);
    });
    if (staged) this.discard(staged);
    return accepted;
  }
}
