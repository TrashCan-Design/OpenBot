import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { RequestAuth } from "../request-auth.ts";
import { PAIRING_CODE_TTL_MS, SessionRegistry } from "../sessions.ts";
import { removeTempDir } from "../testing/cleanup.ts";
import { createDeviceLinks } from "./device-links.ts";

const homes: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const directory of homes.splice(0)) await removeTempDir(directory);
});

function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "owner-links-"));
  homes.push(dataDir);
  const sessions = new SessionRegistry({ file: join(dataDir, "sessions.json") });
  const env = randomUUID();
  const support = { single: true };
  const start = (environmentId: string = env) => createDeviceLinks({
    sessions, environmentId, dataDir, supported: () => support.single, owner: () => support.single,
  });
  const pair = (): Extract<RequestAuth, { kind: "session" }> => {
    const issued = sessions.issue({ label: "Phone", scopes: ["admin", "client"] });
    const session = sessions.authenticate(issued.token)!;
    return { kind: "session", session, via: "bearer", scopes: session.scopes };
  };
  const first = pair();
  const links = start();
  links.initialize(first.session.id);
  return { start, links, first, pair, support, sessions, file: join(dataDir, "owner-devices.json") };
}

it("requires proof from a still-live second device and rejects expired, repeated or superseded challenges", () => {
  vi.useFakeTimers();
  const { links, pair, first, support, sessions, file, start } = fixture();
  const next = pair(), other = pair();
  const id = next.session.id;
  const old = links.request(id)!;
  const current = links.request(id)!;
  expect(links.approve(old.code)).toBe(false);
  vi.advanceTimersByTime(PAIRING_CODE_TTL_MS);
  expect(links.approve(current.code)).toBe(false);
  const revoked = links.request(other.session.id)!;
  sessions.revoke(other.session.id);
  expect(links.approve(revoked.code)).toBe(false);
  const live = links.request(id)!;
  expect(start().approve(live.code)).toBe(false);
  expect(links.approve(live.code)).toBe(true);
  expect(links.approve(live.code)).toBe(false);
  expect(links.key(next)).toBe(links.key(first));
  expect(links.key(next)).toBeTruthy();
  expect(start().key(next)).toBe(links.key(first));
  expect(start(randomUUID()).key(first)).toBeUndefined();
  expect(readFileSync(file, "utf8")).not.toContain(live.code);
  expect(readFileSync(file, "utf8")).not.toContain(first.session.tokenHash);
  if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  support.single = false;
  expect(links.key(first)).toBeUndefined();
  expect(links.sessionKey(id)).toBeUndefined();
  support.single = true;
  sessions.revoke(id);
  expect(links.key(next)).toBeUndefined();
  expect(links.status(first.session.id).devices).toHaveLength(1);
});

it("fails closed on invalid membership, service credentials, a lost last session or damaged local identity", () => {
  const { links, first, sessions, start, file, pair } = fixture();
  for (const auth of [
    { ...first, via: "ticket" as const },
    { ...first, scopes: [] },
    { ...first, session: { ...first.session, token: true as const } },
    { ...first, session: { ...first.session, email: "test@example.org" } },
    { kind: "loopback" as const, scopes: first.scopes },
  ]) expect(links.key(auth)).toBeUndefined();
  sessions.revoke(first.session.id);
  const replacement = pair();
  expect(links.key(replacement)).toBeUndefined();
  expect(links.initialize(replacement.session.id)).toBe(false);
  writeFileSync(file, "{}");
  const broken = start();
  expect(broken.recover(() => false)).toBe(false);
  expect(broken.initialize(replacement.session.id)).toBe(false);
});
