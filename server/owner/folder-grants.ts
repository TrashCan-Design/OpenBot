import { randomUUID } from "node:crypto";
import type { OwnerDeviceRequest, OwnerDeviceStatus } from "../../shared/owner-devices.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { SharedComputers, SharedComputerStatus } from "../shared-computers.ts";
import type { createDeviceLinks } from "./device-links.ts";

type Choice = Extract<OwnerDeviceRequest, { action: "folder" }>;
type Grant = { permission: "search" | "edit" };
type Grants = { revision: string; bySession: Map<string, Map<string, Grant>> };
type Target = { computerId: string; folderId: string };
type Access = { principal: string; active: () => boolean };

export function createOwnerFolderGrants(computers: SharedComputers, links: ReturnType<typeof createDeviceLinks>, enabled: () => boolean) {
  // A new desktop registration must never inherit authority from one with the same IDs.
  const grants = new WeakMap<object, Grants>();

  function choices(session: string, status: OwnerDeviceStatus) {
    const entry = status.linked && enabled() && computers.registeredBy(session);
    if (!entry) return status;
    const { registration } = entry;
    const folders = registration.folders.filter(folder => folder.fileText);
    if (!folders.length) return status;
    let state = grants.get(registration);
    if (!state) {
      state = { revision: randomUUID(), bySession: new Map() };
      grants.set(registration, state);
    }
    for (const device of status.devices) {
      const recipient = links.linkedSession(device.id);
      if (device.current || !recipient) continue;
      const assigned = state.bySession.get(recipient);
      device.folderChoices = {
        revision: state.revision, computer: registration.name,
        folders: folders.map(({ id, name, write }) => ({
          id, name, editable: write && !!registration.atomicFileReplace, permission: assigned?.get(id)?.permission ?? "none",
        })),
      };
    }
    return status;
  }

  function change(session: string, recipient: string, input: Choice) {
    const entry = enabled() && computers.registeredBy(session);
    if (!entry || (!entry.online && input.permission !== "none")) return false;
    const state = grants.get(entry.registration);
    const folder = entry.registration.folders.find(item => item.id === input.folderId);
    if (!state || state.revision !== input.folderRevision || !folder?.fileText ||
        input.permission === "edit" && (!folder.write || !entry.registration.atomicFileReplace)) return false;
    const assigned = state.bySession.get(recipient) ?? new Map<string, Grant>();
    if (input.permission === "none") assigned.delete(folder.id);
    else assigned.set(folder.id, { permission: input.permission });
    if (assigned.size) state.bySession.set(recipient, assigned);
    else state.bySession.delete(recipient);
    state.revision = randomUUID();
    return true;
  }

  function sources(auth: RequestAuth) {
    if (auth.kind !== "session" || !enabled()) return [];
    const owner = links.key(auth);
    if (!owner) return [];
    const recipient = auth.session.id;
    const own = computers.registeredBy(recipient);
    const candidates = links.status(recipient).devices.flatMap(device => {
      const session = links.linkedSession(device.id);
      if (!session || device.current || links.sessionKey(session) !== owner) return [];
      const entry = computers.registeredBy(session);
      if (!entry?.online || entry.registration.id === own?.registration.id) return [];
      const assigned = grants.get(entry.registration)?.bySession.get(recipient);
      return assigned?.size ? [{ entry, assigned }] : [];
    });
    return candidates.filter(({ entry }) => candidates.every(other =>
      other.entry === entry || other.entry.registration.id !== entry.registration.id));
  }

  function visible(auth: RequestAuth): SharedComputerStatus[] {
    return sources(auth).map(({ entry: { registration, seen, busy }, assigned }) => ({
      id: registration.id, name: registration.name, online: true, busy, lastSeenAt: seen,
      atomicFileReplace: !!registration.atomicFileReplace,
      scopes: {
        terminal: false, screen: false, chrome: false, internet: false,
        folders: registration.folders.filter(folder => folder.fileText && assigned.has(folder.id))
          .map(({ id, name }) => ({ id, name, fileText: true, write: assigned.get(id)?.permission === "edit" })),
      },
    }));
  }

  function resolve(auth: RequestAuth, target: Target, edit: boolean): Access | undefined {
    const source = () => sources(auth).find(item => item.entry.registration.id === target.computerId);
    const selected = source();
    const grant = selected?.assigned.get(target.folderId);
    if (!selected || !grant || edit && grant.permission !== "edit") return;
    return { principal: selected.entry.person, active: () => source()?.assigned.get(target.folderId) === grant };
  }
  return { choices, change, visible, resolve };
}

export interface OwnerFileAccess {
  computers: SharedComputers;
  principal(auth: RequestAuth): string | null;
  current(auth: RequestAuth): boolean;
  folders?: Pick<ReturnType<typeof createOwnerFolderGrants>, "resolve">;
}

export function selectOwnerFolder(deps: OwnerFileAccess, auth: RequestAuth, target: Target, edit: boolean): Access | undefined {
  if (!deps.current(auth)) return;
  const principal = deps.principal(auth);
  if (!principal) return;
  const computer = deps.computers.list(principal).find(item => item.id === target.computerId);
  if (computer) {
    const folder = computer.folders.find(item => item.id === target.folderId);
    if (!folder?.fileText || edit && (!folder.write || !computer.atomicFileReplace)) return;
    return { principal, active: () => deps.current(auth) && deps.principal(auth) === principal };
  }
  const grant = deps.folders?.resolve(auth, target, edit);
  if (grant) return { principal: grant.principal, active: () => deps.current(auth) && grant.active() };
}
