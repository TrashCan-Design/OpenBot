import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { OwnerDeviceStatus } from "../../shared/owner-devices.ts";
import { writeFileAtomic } from "../atomic.ts";
import type { RequestAuth } from "../request-auth.ts";
import {
  formatPairingCode, generatePairingCode, normalizePairingCode, PAIRING_CODE_TTL_MS, type SessionRegistry,
} from "../sessions.ts";

const LIMIT = 32;
const uuid = z.string().uuid();
const link = z.object({ id: uuid, session: uuid }).strict();
const registry = z.object({
  version: z.literal(1), environmentId: z.string().min(1), ownerId: uuid, revision: uuid,
  devices: z.array(link).min(1).max(LIMIT),
  retiring: z.object({ session: uuid, transaction: uuid }).strict().optional(),
}).strict();
type Registry = z.infer<typeof registry>;
type SessionAuth = Extract<RequestAuth, { kind: "session" }>;

export interface DeviceDependencies {
  dataDir: string;
  environmentId: string;
  sessions: Pick<SessionRegistry, "list" | "isLive" | "revoke">;
  owner(auth: RequestAuth): boolean;
  supported(): boolean;
}

export interface DeviceLinks {
  key(auth: RequestAuth): string | undefined;
  sessionKey(session: string): string | undefined;
}

export function createDeviceLinks(deps: DeviceDependencies) {
  const { environmentId, sessions } = deps;
  const file = join(deps.dataDir, "owner-devices.json");
  const challenges = new Map<string, { code: string; expiresAt: number }>();
  let state: Registry | undefined;
  let unavailable = false;
  try {
    const disk = registry.parse(JSON.parse(readFileSync(file, "utf8")));
    const { devices, retiring } = disk;
    if (disk.environmentId !== environmentId ||
        new Set(devices.map(d => d.id)).size !== devices.length ||
        new Set(devices.map(d => d.session)).size !== devices.length ||
        (retiring && (devices.length < 2 || !devices.some(d => d.session === retiring.session)))) {
      unavailable = true;
    } else {
      state = disk;
    }
  } catch (error) {
    unavailable = (error as NodeJS.ErrnoException).code !== "ENOENT";
  }

  function save(next: Registry) {
    writeFileAtomic(file, JSON.stringify(next), { mode: 0o600 });
    state = next;
    challenges.clear();
  }

  function eligible(auth: RequestAuth): auth is SessionAuth {
    return auth.kind === "session" && auth.via !== "ticket" && !auth.session.token &&
      !auth.session.email && !auth.session.userId && !auth.session.moveIn && !auth.session.membershipAuthority &&
      auth.scopes.includes("admin") && deps.supported() && deps.owner(auth) && sessions.isLive(auth.session.id);
  }

  function current(session: string) {
    return sessions.list().find(s => s.id === session && !s.token && !s.email && !s.teamRole && s.scopes.includes("admin"));
  }

  function active() {
    return state?.devices.filter(d => current(d.session)) ?? [];
  }

  function sessionKey(session: string) {
    if (!state || unavailable || state.retiring?.session === session || !deps.supported() ||
        !state.devices.some(d => d.session === session) || !current(session)) return;
    return "owner:" + state.ownerId;
  }

  function key(auth: RequestAuth) {
    return state && eligible(auth) ? sessionKey(auth.session.id) : undefined;
  }

  function status(session: string): OwnerDeviceStatus {
    const linked = !!sessionKey(session);
    return {
      environmentId, revision: state?.revision ?? null, canInitialize: !state, linked,
      devices: linked && state ? state.devices.flatMap(d => {
        const live = current(d.session);
        return live ? [{ id: d.id, label: live.label, expiresAt: live.expiresAt, current: d.session === session }] : [];
      }) : [],
    };
  }

  function initialize(session: string) {
    if (unavailable || state) return false;
    save({ version: 1, environmentId, ownerId: randomUUID(), revision: randomUUID(), devices: [{ id: randomUUID(), session }] });
    return true;
  }

  function request(session: string) {
    if (!state || sessionKey(session)) return;
    const now = Date.now();
    for (const [id, challenge] of challenges) {
      if (id === session || challenge.expiresAt <= now) challenges.delete(id);
    }
    if (challenges.size >= LIMIT || active().length >= LIMIT) return;
    const code = generatePairingCode(), expiresAt = now + PAIRING_CODE_TTL_MS;
    challenges.set(session, { code, expiresAt });
    return { code: formatPairingCode(code), expiresAt };
  }

  function approve(code: string) {
    if (!state) return false;
    const value = normalizePairingCode(code);
    const match = [...challenges].find(([, candidate]) => candidate.code === value);
    if (!match) return false;
    const [session, challenge] = match;
    challenges.delete(session);
    const devices = active();
    if (challenge.expiresAt <= Date.now() || !current(session) || devices.length >= LIMIT || sessionKey(session)) return false;
    save({ ...state, revision: randomUUID(), devices: [...devices, { id: randomUUID(), session }] });
    return true;
  }

  function beginRetirement(session: string) {
    if (!state || state.retiring || !sessionKey(session)) return;
    const transaction = randomUUID();
    save({ ...state, retiring: { session, transaction } });
    return transaction;
  }

  // A crash may separate the two file writes. Only a committed schedule journal permits revoking the old session.
  function recover(committed: (transaction: string) => boolean | undefined) {
    if (unavailable) return false;
    if (!state?.retiring) return true;
    const { session, transaction } = state.retiring;
    const applied = committed(transaction);
    if (applied === undefined) return false;
    if (applied && sessions.isLive(session)) sessions.revoke(session);
    const devices = applied ? state.devices.filter(d => d.session !== session) : state.devices;
    save({ ...state, revision: randomUUID(), devices, retiring: undefined });
    return true;
  }

  return {
    eligible, sessionKey, key, status, initialize, request, approve, beginRetirement, recover,
    linkedSession: (id: string) => state?.devices.find(d => d.id === id)?.session,
  };
}
