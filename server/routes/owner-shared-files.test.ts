import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { RequestAuth } from "../request-auth.ts";
import type { SharedComputers } from "../shared-computers.ts";
import type { RouteContext } from "./table.ts";
import { createOwnerSharedFileRoutes } from "./owner-shared-files.ts";

const computerId = randomUUID();
const folderId = randomUUID();
const owner = { kind: "session", scopes: ["admin"] } as unknown as RequestAuth;
const input = { computerId, folderId, pattern: "needle" };
const reply = (matches: object[]) => ({ content: [{ type: "text", text: JSON.stringify({ matches, truncated: false }) }] });

function fixture() {
  let live = true;
  const requestOnline = vi.fn().mockResolvedValue(reply([{ path: "notes/a.md", line: 2, excerpt: "needle" }]));
  const computers = { list: () => [{ id: computerId, folders: [{ id: folderId, fileText: true }] }],
    requestOnline } as unknown as SharedComputers;
  const route = createOwnerSharedFileRoutes({ computers, principal: () => "owner", current: () => live });
  async function call(body: unknown, auth: RequestAuth = owner, method = "POST") {
    const json = vi.fn();
    await route({ path: "/api/owner/shared-files/search", method, auth, req: {}, res: { setHeader: vi.fn() }, json,
      readBody: async () => body } as unknown as RouteContext);
    return { status: json.mock.calls[0]?.[1], body: json.mock.calls[0]?.[2] };
  }
  return { call, requestOnline, revoke: () => { live = false; } };
}

describe("paired owner shared-file search", () => {
  it("searches only a selected online text folder and returns bounded matches", async () => {
    const f = fixture();
    expect(await f.call(input)).toEqual({ status: 200, body: {
      matches: [{ path: "notes/a.md", line: 2, excerpt: "needle" }], truncated: false,
    } });
    expect(f.requestOnline).toHaveBeenCalledWith({ computer_id: computerId, folder_id: folderId,
      action: "search_text", pattern: "needle", max_matches: 50 }, "owner", expect.any(Function));
  });

  it("refuses revoked owners, invalid paths and folders without a text grant", async () => {
    const f = fixture();
    expect((await f.call({ ...input, path: "../private" })).status).toBe(400);
    expect((await f.call({ ...input, folderId: randomUUID() })).status).toBe(409);
    f.revoke();
    expect((await f.call(input)).status).toBe(403);
    expect(f.requestOnline).not.toHaveBeenCalled();
  });

  it("withholds a returned search when the owner leaves or the result is malformed", async () => {
    const f = fixture();
    f.requestOnline.mockImplementationOnce(async () => {
      f.revoke();
      return reply([{ path: "notes/a.md", line: 2, excerpt: "needle" }]);
    });
    expect((await f.call(input)).status).toBe(409);
    const malformed = fixture();
    malformed.requestOnline.mockResolvedValueOnce(reply([{ path: ".git/config", line: 1, excerpt: "needle" }]));
    expect((await malformed.call(input)).status).toBe(409);
  });
});
