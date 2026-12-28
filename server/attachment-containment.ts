import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type BigIntStats,
} from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { dirname } from "node:path";

const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

function regularFile(info: BigIntStats, limit: number | bigint): boolean {
  return info.isFile() && info.nlink === 1n && info.size <= limit;
}

function sameFile(expected: BigIntStats, current: BigIntStats): boolean {
  return regularFile(current, expected.size) && current.dev === expected.dev && current.ino === expected.ino
    && current.size === expected.size && current.mtimeNs === expected.mtimeNs && current.ctimeNs === expected.ctimeNs;
}

export function storedAttachment(dir: string, path: string, limit: number): BigIntStats | null {
  try {
    const info = lstatSync(path, { bigint: true });
    if (!regularFile(info, limit) || dirname(realpathSync(path)) !== realpathSync(dir)) return null;
    return info;
  } catch {
    return null;
  }
}

export function readStoredAttachment(dir: string, path: string, limit: number): Buffer | null {
  const info = storedAttachment(dir, path, limit);
  if (!info) return null;
  let fd: number | undefined;
  try {
    fd = openSync(path, READ_FLAGS);
    if (!sameFile(info, fstatSync(fd, { bigint: true }))) return null;
    // Never buffer beyond the checked size, even if the open file is still growing.
    const bytes = Buffer.allocUnsafe(Number(info.size));
    for (let offset = 0; offset < bytes.length;) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) return null;
      offset += count;
    }
    return sameFile(info, lstatSync(path, { bigint: true })) ? bytes : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export async function withStoredAttachment<T>(
  dir: string, path: string, limit: number, read: (handle: FileHandle, size: number) => Promise<T>,
): Promise<T | null> {
  let handle: FileHandle | undefined;
  try {
    const info = await lstat(path, { bigint: true });
    if (!regularFile(info, limit) || dirname(await realpath(path)) !== await realpath(dir)) return null;
    handle = await open(path, READ_FLAGS);
    if (!sameFile(info, await handle.stat({ bigint: true }))) return null;
    const result = await read(handle, Number(info.size));
    return sameFile(info, await lstat(path, { bigint: true })) ? result : null;
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}
