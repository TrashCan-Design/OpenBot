import { z } from "zod";
import { OWNER_DEVICES_PATH, type OwnerDeviceRequest } from "../../shared/owner-devices.ts";
import { createDeviceLinks, type DeviceDependencies } from "../owner/device-links.ts";
import { createOwnerFolderGrants } from "../owner/folder-grants.ts";
import type { SharedComputers } from "../shared-computers.ts";
import type { createRoomSchedules } from "./room-schedules.ts";
import { PASS, type RouteHandler } from "./table.ts";

const uuid = z.string().uuid();
const environmentId = z.string().min(1).max(256);
const confirmed = z.literal(true);
const target = { environmentId, revision: uuid };
const request: z.ZodType<OwnerDeviceRequest> = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }).strict(),
  z.object({ action: z.literal("initialize"), environmentId, revision: z.null(), confirmed }).strict(),
  z.object({ action: z.literal("request"), ...target }).strict(),
  z.object({ action: z.literal("approve"), ...target, code: z.string().min(12).max(32), confirmed }).strict(),
  z.object({ action: z.literal("folder"), ...target, deviceId: uuid, folderId: uuid, folderRevision: uuid,
    permission: z.enum(["none", "search", "edit"]), confirmed }).strict(),
  z.object({ action: z.literal("preview"), ...target, deviceId: uuid }).strict(),
  z.object({
    action: z.literal("revoke"), ...target, deviceId: uuid, confirmed,
    scheduleRevision: z.string().regex(/^[a-f0-9]{64}$/),
    transfer: z.array(z.object({ id: uuid, revision: uuid }).strict()).max(128),
  }).strict(),
]);

type Schedules = Pick<ReturnType<typeof createRoomSchedules>, "previewTransfer" | "transfer" | "committed">;

export function createOwnerDevices(deps: DeviceDependencies & { sharing?: { computers: SharedComputers; enabled: () => boolean } }) {
  const links = createDeviceLinks(deps);
  const folders = deps.sharing && createOwnerFolderGrants(deps.sharing.computers, links, deps.sharing.enabled);

  function routes(schedules: Schedules): RouteHandler {
    const recover = () => {
      try { return links.recover(schedules.committed); } catch { return false; }
    };
    recover();
    return async ({ path, method, auth, req, res, readBody, json }) => {
      if (path !== OWNER_DEVICES_PATH) return PASS;
      res.setHeader("Cache-Control", "private, no-store");
      const forbidden = () => json(res, 403, { error: "A live paired owner device is required" });
      const failed = () => json(res, 503, { error: "Cannot update owner devices" });
      const conflict = () => json(res, 409, { error: "Check the device, code and scheduled sends again" });
      if (method !== "POST") return json(res, 405, { error: "Method not allowed" });
      if (!links.eligible(auth)) return forbidden();
      const body = request.safeParse(await readBody(req, 16_384));
      if (!body.success) return json(res, 400, { error: "Invalid owner device request" });
      if (!recover()) return failed();
      if (!links.eligible(auth)) return forbidden();
      const input = body.data;
      const session = auth.session.id;
      const status = () => {
        const value = links.status(session);
        return json(res, 200, folders ? folders.choices(session, value) : value);
      };
      if (input.action === "status") return status();
      if (input.environmentId !== deps.environmentId || input.revision !== links.status(session).revision) return conflict();
      try {
        if (input.action === "initialize") return links.initialize(session) ? status() : conflict();
        if (input.action === "request") {
          const challenge = links.request(session);
          return challenge ? json(res, 200, challenge) : conflict();
        }
        const owner = links.key(auth);
        if (!owner) return forbidden();
        if (input.action === "approve") return links.approve(input.code) ? status() : conflict();
        const old = links.linkedSession(input.deviceId);
        if (!old || old === session || links.sessionKey(old) !== owner) return conflict();
        if (input.action === "folder") return folders?.change(session, old, input) ? status() : conflict();
        const preview = schedules.previewTransfer(old, session);
        if (!preview) return failed();
        if (input.action === "preview") return json(res, 200, preview);
        if (input.scheduleRevision !== preview.scheduleRevision) return conflict();
        const transferred = schedules.transfer(old, session, owner, input.transfer, () => links.beginRetirement(old));
        if (!recover() || transferred === "failed") return failed();
        return transferred === "ok" ? status() : conflict();
      } catch {
        return failed();
      }
    };
  }

  return { key: links.key, sessionKey: links.sessionKey, status: links.status, routes, folders };
}
