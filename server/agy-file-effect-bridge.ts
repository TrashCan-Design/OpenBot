import { createHash } from "node:crypto";
import { visibleTextPath } from "../electron/shared-text-rules.mjs";
import type { RequestAuth } from "./request-auth.ts";
import { selectOwnerFolder, type OwnerFileAccess } from "./owner/folder-grants.ts";

export type AgyFileTarget = { computerId: string; folderId: string; path: string };

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const hashPattern = /^[a-f0-9]{64}$/;
const hashOnlyLine = Number.MAX_SAFE_INTEGER;

function resultData(result: unknown): Record<string, unknown> {
  if (!result || typeof result !== "object" || !("content" in result) ||
      !Array.isArray(result.content) || result.content[0]?.type !== "text" ||
      typeof result.content[0].text !== "string" || "isError" in result && result.isError === true) {
    throw new Error("The shared computer did not confirm the file action");
  }
  const data: unknown = JSON.parse(result.content[0].text);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid shared computer result");
  return data as Record<string, unknown>;
}

export function createAgyFileEffectBridge(deps: OwnerFileAccess) {
  const selected = (auth: RequestAuth, target: AgyFileTarget) => {
    if (!deps.current(auth)) throw new Error("A current paired owner is required");
    if (!visibleTextPath(target.path) || !/\.(?:txt|md|csv|json)$/i.test(target.path)) {
      throw new Error("A shared text file is required");
    }
    const access = selectOwnerFolder(deps, auth, target, true);
    if (!access) throw new Error("The writable shared folder is offline or unavailable");
    return access;
  };
  const read = async (auth: RequestAuth, target: AgyFileTarget) => {
    const access = selected(auth, target);
    const data = resultData(await deps.computers.requestOnline({
      computer_id: target.computerId, folder_id: target.folderId, action: "read_file", path: target.path,
      start_line: hashOnlyLine, end_line: hashOnlyLine,
    }, access.principal, access.active));
    if (!access.active() || typeof data.sha256 !== "string" || !hashPattern.test(data.sha256)) throw new Error("Shared file hash unavailable");
    return { sha256: data.sha256, desktopKey: deps.computers.fileDesktopKey(target.computerId, access.principal) };
  };
  return {
    inspect: read,
    read,
    write: async (auth: RequestAuth, target: AgyFileTarget, content: string, expectedSha256: string, active: () => boolean) => {
      const access = selected(auth, target);
      if (!hashPattern.test(expectedSha256) || Buffer.from(content, "utf8").toString("utf8") !== content || content.includes("\0") ||
          Buffer.byteLength(content) > 256 * 1024) throw new Error("Invalid reviewed file content");
      const data = resultData(await deps.computers.requestOnline({
        computer_id: target.computerId, folder_id: target.folderId, action: "write_file", path: target.path,
        content, expected_sha256: expectedSha256, atomic_required: true,
      }, access.principal, () => active() && access.active()));
      if (data.written !== true || data.sha256 !== sha256(content)) throw new Error("Shared file write is unconfirmed");
    },
  };
}
