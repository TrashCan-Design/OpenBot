import { z } from "zod";
import type { ExecutionAdmission } from "../execution/admission.ts";
import { parseExecutionPolicy } from "../execution/policy.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./table.ts";

const update = z.object({ revision: z.number().int().positive(), policy: z.unknown() }).strict();
const reconcile = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/), confirmedStopped: z.literal(true) }).strict();

export function createExecutionRoutes(admission: ExecutionAdmission, owner: (auth: RequestAuth) => boolean): RouteHandler {
  return async ({ path, method, auth, req, res, readBody, json }) => {
    const settings = path === "/api/execution";
    const recovery = path === "/api/execution/reconcile";
    if (!settings && !recovery) return PASS;
    res.setHeader("Cache-Control", "private, no-store");
    if (auth.kind !== "session" || auth.via === "ticket" || auth.session.token || !owner(auth)) {
      return json(res, 403, { error: "A paired owner device is required" });
    }
    if (settings && method === "GET") return json(res, 200, admission.ownerStatus());
    if (settings && method === "PUT") {
      const body = update.safeParse(await readBody(req, 4096));
      const policy = body.success && parseExecutionPolicy(body.data.policy);
      if (!body.success || !policy) return json(res, 400, { error: "Invalid execution settings" });
      if (!owner(auth) || !admission.update(body.data.revision, policy)) return json(res, 409, { error: "Settings changed" });
      return json(res, 200, admission.ownerStatus());
    }
    if (recovery && method === "POST") {
      const body = reconcile.safeParse(await readBody(req, 1024));
      if (!body.success) return json(res, 400, { error: "Confirm the original work has stopped" });
      if (!owner(auth) || !admission.reconcile(body.data.id)) return json(res, 409, { error: "No such pending recovery" });
      return json(res, 200, admission.ownerStatus());
    }
    return json(res, 405, { error: "Method not allowed" });
  };
}
