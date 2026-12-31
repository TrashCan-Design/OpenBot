import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { expect, it, vi } from "vitest";
import { createStatusRoutes, type StatusRouteDeps } from "./status.ts";

it("reports OpenBot health with exact child identity and retained capabilities", async () => {
  const handler = createStatusRoutes({ staticDir: "/fixture/ui", sharedWorkspaceFullAccessEnabled: () => true } as StatusRouteDeps);
  const req = new IncomingMessage(new Socket()), res = new ServerResponse(req);
  const json = vi.fn();
  await handler({ req, res, url: new URL("http://localhost/api/health"), path: "/api/health", method: "GET", auth: { kind: "loopback", scopes: ["admin"] }, json, readBody: async () => ({}) });
  expect(json).toHaveBeenCalledExactlyOnceWith(res, 200, {
    app: "openbot", pid: process.pid, static: true,
    capabilities: { guardedMessages: 1, guardedRequests: 1, guardedFullAccess: 1, guardedOnBehalfOf: 1, sharedWorkspaceFullAccess: 1 },
  });
});
