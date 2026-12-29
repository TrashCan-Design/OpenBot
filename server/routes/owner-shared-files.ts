import { z } from "zod";
import { visibleTextPath } from "../../electron/shared-text-rules.mjs";
import type { RequestAuth } from "../request-auth.ts";
import { sharedComputerOperation, type SharedComputers } from "../shared-computers.ts";
import { PASS, type RouteHandler } from "./table.ts";

const search = z.object({
  computerId: z.string().uuid(),
  folderId: z.string().uuid(),
  pattern: z.string().min(1).max(256),
  path: z.string().max(2048).optional(),
  maxMatches: z.number().int().min(1).max(50).optional(),
}).strict();

const match = z.object({ path: z.string().max(2048).refine(visibleTextPath),
  line: z.number().int().positive(), excerpt: z.string().max(500) }).strict();
const answer = z.object({ matches: z.array(match).max(50), truncated: z.boolean() }).strict();

export function createOwnerSharedFileRoutes(deps: {
  computers: SharedComputers;
  principal(auth: RequestAuth): string | null;
  current(auth: RequestAuth): boolean;
}): RouteHandler {
  return async ({ path, method, auth, req, res, json, readBody }) => {
    if (path !== "/api/owner/shared-files/search") return PASS;
    res.setHeader("Cache-Control", "private, no-store");
    if (method !== "POST") return json(res, 405, { error: "Method not allowed" });
    if (!deps.current(auth)) return json(res, 403, { error: "A paired owner is required" });
    const parsed = search.safeParse(await readBody(req, 4096));
    if (!parsed.success) return json(res, 400, { error: "Invalid shared-file search" });
    const { computerId, folderId, pattern, maxMatches, path: requestedPath } = parsed.data;
    const principal = deps.principal(auth);
    const computer = principal ? deps.computers.list(principal).find(entry => entry.id === computerId) : undefined;
    if (!computer?.folders.some(folder => folder.id === folderId && folder.fileText)) {
      return json(res, 409, { error: "Shared text folder unavailable" });
    }
    const operation = sharedComputerOperation.safeParse({ computer_id: computerId, folder_id: folderId,
      action: "search_text", pattern, max_matches: maxMatches ?? 50,
      ...(requestedPath === undefined ? {} : { path: requestedPath }) });
    if (!operation.success) return json(res, 400, { error: "Invalid shared-file search" });
    try {
      const result = await deps.computers.requestOnline(operation.data, principal, () => deps.current(auth));
      if (!deps.current(auth) || !result || typeof result !== "object" || !("content" in result) ||
          !Array.isArray(result.content) || result.content[0]?.type !== "text" ||
          typeof result.content[0].text !== "string" || "isError" in result && result.isError === true) {
        throw new Error("Shared-file search unavailable");
      }
      const data = answer.parse(JSON.parse(result.content[0].text));
      return json(res, 200, data);
    } catch {
      return json(res, 409, { error: "Shared-file search unavailable" });
    }
  };
}
