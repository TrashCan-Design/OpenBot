import type { IncomingMessage } from "node:http";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { ownerOrAdmin, type RequestAuth } from "../request-auth.ts";
import { surfaceFor } from "../trajectories/capture.ts";
import { trajectoryArchive } from "../trajectories/export.ts";
import type { TrajectoryRecorder } from "../trajectories/recorder.ts";
import { object } from "../trajectories/sanitize.ts";
import { PASS, type RouteHandler } from "./table.ts";

export function createTrajectoryRoutes(recorder: TrajectoryRecorder,
  authorized: (req: IncomingMessage, auth: RequestAuth) => boolean): RouteHandler {
  return async ({ req, res, method, path, auth, json }) => {
    const download = path === "/api/trajectories/export";
    if ((!download && path !== "/api/trajectories/status") || (method !== "GET" && !(download && method === "HEAD"))) return PASS;
    if (!auth) return json(res, 401, { error: "Authentication required" });
    if (!ownerOrAdmin(auth) || (auth.kind === "session" && auth.via === "ticket") || !authorized(req, auth)) {
      return json(res, 403, { error: "Owner access required" });
    }
    res.setHeader("Cache-Control", "private, no-store");
    try {
      if (!download) return json(res, 200, { enabled: recorder.enabled(), ...await recorder.storage.status() });
      const snapshot = await recorder.storage.snapshot();
      try {
        const date = new Date();
        res.setHeader("Content-Type", "application/gzip");
        res.setHeader("Content-Disposition", 'attachment; filename="openbot-trajectories-' + date.toISOString().slice(0, 10) + '.tar.gz"');
        if (method === "HEAD") { res.end(); return; }
        await pipeline(trajectoryArchive(recorder.storage, snapshot, date), createGzip(), res);
      } finally { snapshot.close(); }
    } catch {
      if (!res.headersSent && !res.destroyed) return json(res, 500, { error: "Trajectory storage unavailable" });
      res.destroy();
    }
  };
}

export const TRAJECTORY_TOOL_PATH = "/api/internal/trajectory-tool";
export function createTrajectoryToolRoute(recorder: TrajectoryRecorder, threadId: string, read: () => Promise<unknown>): RouteHandler {
  return async ({ path, method, res, json }) => {
    if (path !== TRAJECTORY_TOOL_PATH || method !== "POST") return PASS;
    if (!recorder.enabled()) return json(res, 200, { recorded: false });
    const body = await read();
    if (!object(body) || typeof body.tool !== "string" || typeof body.ok !== "boolean") return json(res, 400, { error: "Invalid tool call" });
    recorder.capture({ threadId, tool: body.tool, surface: surfaceFor(body.tool), arguments: body.arguments, output: body.output,
      ok: body.ok, error: typeof body.error === "string" ? body.error : undefined,
      durationMs: typeof body.durationMs === "number" ? body.durationMs : undefined });
    return json(res, 200, { ok: true });
  };
}
