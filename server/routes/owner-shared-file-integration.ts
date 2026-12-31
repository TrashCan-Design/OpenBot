import type { RequestAuth } from "../request-auth.ts";
import type { SharedComputers } from "../shared-computers.ts";
import type { OwnerFileAccess } from "../owner/folder-grants.ts";
import { createAgyFileEffectBridge } from "../agy-file-effect-bridge.ts";
import { createOwnerSharedFileRoutes } from "./owner-shared-files.ts";
import { createOwnerFileReviewRoutes } from "./owner-file-reviews.ts";
import { createOwnerSharedTextEditRoutes } from "./owner-shared-text-edits.ts";

type Session = Extract<RequestAuth, { kind: "session" }>;

export function createOwnerSharedFileIntegration(dataDir: string, computers: SharedComputers,
  principal: (auth: RequestAuth) => string | null, owner: (auth: Session) => boolean, available: () => boolean,
  folders?: OwnerFileAccess["folders"]) {
  const current = (auth: RequestAuth): auth is Session => auth.kind === "session" && auth.via !== "ticket" &&
    !auth.session.token && auth.scopes.includes("admin") && owner(auth) && available();
  const access = { computers, principal, current, folders };
  return {
    routes: [createOwnerSharedFileRoutes(access), createOwnerSharedTextEditRoutes({ ...access, dataDir }), createOwnerFileReviewRoutes({ ...access, dataDir })],
    fileEffect: createAgyFileEffectBridge(access),
  };
}
