import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { RequestAuth } from "./request-auth.ts";
import type { SharedComputers } from "./shared-computers.ts";
import { createAgyFileEffectBridge } from "./agy-file-effect-bridge.ts";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const reply = (value: object) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const auth = { kind: "session", scopes: ["admin"] } as unknown as RequestAuth;
const target = { computerId: randomUUID(), folderId: randomUUID(), path: "notes/review.md" };

describe("AGY reviewed file bridge", () => {
  it("reads a fresh file hash and writes exact bytes through a live text folder", async () => {
    const requestOnline = vi.fn().mockResolvedValueOnce(reply({ sha256: hash("before") }))
      .mockResolvedValueOnce(reply({ written: true, sha256: hash("after") }));
    const computers = {
      fileDesktopKey: () => hash("desktop"),
      list: () => [{ id: target.computerId, atomicFileReplace: true, folders: [{ id: target.folderId, write: true, fileText: true }] }],
      requestOnline,
    } as unknown as SharedComputers;
    const bridge = createAgyFileEffectBridge({ computers, principal: () => "owner", current: () => true });
    await expect(bridge.inspect(auth, target)).resolves.toEqual({ sha256: hash("before"), desktopKey: hash("desktop") });
    await bridge.write(auth, target, "after", hash("before"), () => true);
    expect(requestOnline.mock.calls[0]![0]).toEqual({ computer_id: target.computerId, folder_id: target.folderId,
      action: "read_file", path: target.path,
      start_line: Number.MAX_SAFE_INTEGER, end_line: Number.MAX_SAFE_INTEGER });
    expect(requestOnline.mock.calls[1]![0]).toEqual({ computer_id: target.computerId, folder_id: target.folderId,
      action: "write_file", path: target.path, content: "after", expected_sha256: hash("before"), atomic_required: true });
  });

  it("refuses an offline or non-text grant before dispatch", async () => {
    const requestOnline = vi.fn();
    const computers = { list: () => [{ id: target.computerId, atomicFileReplace: true, folders: [{ id: target.folderId, write: true, fileText: false }] }],
      requestOnline } as unknown as SharedComputers;
    const bridge = createAgyFileEffectBridge({ computers, principal: () => "owner", current: () => true });
    await expect(bridge.inspect(auth, target)).rejects.toThrow(/unavailable/);
    expect(requestOnline).not.toHaveBeenCalled();
  });

  it("refuses desktops without atomic replacement support", async () => {
    const requestOnline = vi.fn();
    const computers = { list: () => [{ id: target.computerId,
      folders: [{ id: target.folderId, write: true, fileText: true }] }], requestOnline } as unknown as SharedComputers;
    const bridge = createAgyFileEffectBridge({ computers, principal: () => "owner", current: () => true });
    await expect(bridge.inspect(auth, target)).rejects.toThrow(/unavailable/);
    expect(requestOnline).not.toHaveBeenCalled();
  });

  it("does not accept an unconfirmed desktop write", async () => {
    const computers = {
      list: () => [{ id: target.computerId, atomicFileReplace: true, folders: [{ id: target.folderId, write: true, fileText: true }] }],
      requestOnline: vi.fn().mockResolvedValue(reply({ written: true, sha256: hash("different") })),
    } as unknown as SharedComputers;
    const bridge = createAgyFileEffectBridge({ computers, principal: () => "owner", current: () => true });
    await expect(bridge.write(auth, target, "after", hash("before"), () => true)).rejects.toThrow(/unconfirmed/);
  });
});
