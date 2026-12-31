import type { RoomSchedule } from "./room-schedule.ts";

export const OWNER_DEVICES_PATH = "/api/owner-devices";

export type OwnerFolderPermission = "none" | "search" | "edit";

/** Grants belong to the current desktop registration. A reconnect requires a fresh decision. */
export interface OwnerFolderChoices {
  revision: string;
  computer: string;
  folders: { id: string; name: string; editable: boolean; permission: OwnerFolderPermission }[];
}

/** Membership is private to an explicitly linked session. Device IDs cannot authenticate a request. */
export interface OwnerDeviceStatus {
  environmentId: string;
  revision: string | null;
  canInitialize: boolean;
  linked: boolean;
  devices: { id: string; label: string; expiresAt: number; current: boolean; folderChoices?: OwnerFolderChoices }[];
}

export interface OwnerDeviceChallenge {
  code: string;
  expiresAt: number;
}

/** Hidden sends cannot transfer. Revoking the old session ends every unselected pending send. */
export interface OwnerDevicePreview {
  scheduleRevision: string;
  hidden: number;
  schedules: Array<Pick<RoomSchedule, "id" | "revision" | "text" | "at" | "status"> & {
    groupId: string;
    threadId: string;
    groupName: string;
    threadTitle: string;
    transferable: boolean;
  }>;
}

export type SelectedSend = Pick<RoomSchedule, "id" | "revision">;

/** Send a challenge only from the device to add. Approve its single-use code from an already linked device. */
export type OwnerDeviceRequest =
  | { action: "status" }
  | { action: "initialize"; environmentId: string; revision: null; confirmed: true }
  | { environmentId: string; revision: string } & (
    | { action: "request" }
    | { action: "approve"; code: string; confirmed: true }
    | { action: "folder"; deviceId: string; folderId: string; folderRevision: string; permission: OwnerFolderPermission; confirmed: true }
    | { action: "preview"; deviceId: string }
    | { action: "revoke"; deviceId: string; scheduleRevision: string; transfer: SelectedSend[]; confirmed: true }
  );
