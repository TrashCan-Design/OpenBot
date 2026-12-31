import { effectRequest, checkGitHubResult, trustedReceiptKinds, verifyReceipt } from "../execution/effect-check.ts";
import { holdsCredential } from "../../shared/redact.ts";
import { redactSecretsInText } from "../redact.ts";
import { z } from "zod";
import type { ExecutionAdmission } from "../execution/admission.ts";
import { branchRequest, checkBranch } from "../execution/branch-check.ts";
import { parseExecutionPolicy } from "../execution/policy.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./table.ts";

const historyRequest = z.union([branchRequest, effectRequest]);
const update = z.object({ revision: z.number().int().positive(), policy: z.unknown() }).strict();
const reconcile = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/), confirmedStopped: z.literal(true), skipInterruptedStep: z.literal(true).optional(),
  remainingWork: z.string().trim().min(1).max(2000).refine(note => !note.includes("\0") && !holdsCredential(note) && redactSecretsInText(note) === note).optional(),
}).strict().refine(value => !(value.skipInterruptedStep && value.remainingWork));

export function createExecutionRoutes(admission: ExecutionAdmission, owner: (auth: RequestAuth) => boolean, checksEnabled: () => boolean): RouteHandler {
  const checking = new Set<string>();
  return async ({ path, url, method, auth, req, res, readBody, json }) => {
    const settings = path === "/api/execution";
    const recovery = path === "/api/execution/reconcile";
    const history = path === "/api/execution/history";
    if (!settings && !recovery && !history) return PASS;
    res.setHeader("Cache-Control", "private, no-store");
    if (auth.kind !== "session" || auth.via === "ticket" || auth.session.token || !owner(auth)) {
      return json(res, 403, { error: "A paired owner device is required" });
    }
    if (history && method === "GET") {
      const cursor = url.searchParams.get("before");
      if (cursor !== null && (!/^[1-9][0-9]*$/.test(cursor) || !Number.isSafeInteger(Number(cursor)))) {
        return json(res, 400, { error: "Invalid history cursor" });
      }
      const page = admission.history(cursor === null ? undefined : Number(cursor), url.searchParams.get("links") === "1");
      const kinds = trustedReceiptKinds();
      for (const entry of page.entries) if (entry.effectChecks && kinds.length) entry.receiptKinds = kinds;
      return json(res, 200, page);
    }
    if (history && method === "POST") {
      const body = historyRequest.safeParse(await readBody(req, 16_384));
      if (!body.success) return json(res, 400, { error: "Invalid history check" });
      const { id } = body.data;
      if (!owner(auth)) return json(res, 403, { error: "A paired owner device is required" });
      if (!checksEnabled()) return json(res, 503, { error: "History checks are temporarily unavailable" });
      if (!admission.canCheckBranch(id)) return json(res, 409, { error: "Select a finished or interrupted turn" });
      if (checking.has(id) || checking.size >= 4) return json(res, 429, { error: "A history check is already in progress" });
      checking.add(id);
      try {
        const data = body.data;
        const result = data.action === "checkGitHubBranch" ? await checkBranch(data)
          : data.action === "checkGitHubResult" ? await checkGitHubResult(data.request) : verifyReceipt(id, data.signed);
        if (!result) return json(res, 400, { error: "Receipt could not be verified for this turn" });
        if (!owner(auth)) return json(res, 403, { error: "A paired owner device is required" });
        if (!checksEnabled()) return json(res, 503, { error: "History checks are temporarily unavailable" });
        if (!("branch" in result)) {
          const effectChecks = admission.recordEffectCheck(id, result);
          if (!effectChecks) return json(res, 409, { error: "History changed or receipt predates turn" });
          return json(res, 200, { effectChecks });
        }
        const branchChecks = admission.recordBranchCheck(id, result);
        if (!branchChecks) return json(res, 409, { error: "History changed" });
        return json(res, 200, { branchChecks });
      } finally {
        checking.delete(id);
      }
    }
    if (settings && method === "GET") return json(res, 200, admission.ownerStatus(url.searchParams.get("links") === "1"));
    if (settings && method === "PUT") {
      const body = update.safeParse(await readBody(req, 4096));
      const policy = body.success && parseExecutionPolicy(body.data.policy);
      if (!body.success || !policy) return json(res, 400, { error: "Invalid execution settings" });
      if (!owner(auth) || !admission.update(body.data.revision, policy)) return json(res, 409, { error: "Settings changed" });
      return json(res, 200, admission.ownerStatus());
    }
    if (recovery && method === "POST") {
      const body = reconcile.safeParse(await readBody(req, 12288));
      if (!body.success) return json(res, 400, { error: "Confirm the original work has stopped" });
      if (!owner(auth) || !admission.reconcile(body.data.id, "failed", body.data.skipInterruptedStep, body.data.remainingWork)) return json(res, 409, { error: "No such pending recovery" });
      return json(res, 200, admission.ownerStatus());
    }
    return json(res, 405, { error: "Method not allowed" });
  };
}
