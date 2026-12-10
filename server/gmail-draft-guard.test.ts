import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import { GmailDraftGuard } from "./gmail-draft-guard.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const request = { botId: "chief", threadId: "source", generation: "root" };
const account = { url: "https://fixture.test", token: "private-account-token" };
const create = (thread_id: string) => ({ slug: "GMAIL_CREATE_EMAIL_DRAFT", arguments: { thread_id, body: "private message", connected_account_id: "gmail-one" } });
function setup() {
  const root = mkdtempSync(join(tmpdir(), "omb-gmail-draft-")); roots.push(root);
  const file = join(root, "attempts.json");
  const deps = { file, node: (id: string) => ["root", "child"].includes(id) ? { rootId: "root", botId: id === "root" ? "chief" : "helper", threadId: id === "root" ? "source" : "child-thread" } : undefined,
    directGeneration: () => undefined };
  return { file, deps, guard: new GmailDraftGuard(deps) };
}
it("reserves a batch atomically and excludes rejected dispatches", () => {
  const { guard } = setup();
  guard.reserve(request, account, [create("one")]);
  expect(() => guard.reserve(request, account, [create("two"), create("one")])).toThrow(/already attempted/);
  expect(() => guard.reserve(request, account, [create("two")])).not.toThrow();
  expect(() => guard.reserve(request, account, [create("three"), create("three")])).toThrow(/already attempted/);
  expect(() => guard.reserve(request, account, [create("three")])).not.toThrow();
});
it("shares a request's reservation with delegated work and retains uncertain attempts after restart", () => {
  const { guard, deps, file } = setup();
  guard.reserve(request, account, [create("one")]);
  expect(() => guard.reserve({ botId: "helper", threadId: "child-thread", generation: "child", roomHandoffId: "child" }, account, [create("one")])).toThrow(/already attempted/);
  expect(() => new GmailDraftGuard(deps).reserve(request, account, [create("one")])).toThrow(/already attempted/);
  const bytes = readFileSync(file, "utf8");
  for (const value of ["private-account-token", "private message", "gmail-one", "source"]) expect(bytes).not.toContain(value);
});
it("separates new requests and connector accounts and permits edits", () => {
  const { guard } = setup();
  guard.reserve(request, account, [create("one")]);
  expect(() => guard.reserve({ ...request, generation: "new-root" }, account, [create("one")])).not.toThrow();
  expect(() => guard.reserve(request, { ...account, token: "another-account" }, [create("one")])).not.toThrow();
  expect(() => guard.reserve(request, account, [{ slug: "GMAIL_UPDATE_DRAFT", arguments: { draft_id: "draft-one" } }])).not.toThrow();
});
it("refuses create when saved receipts cannot be validated", () => {
  const { deps, file } = setup(); writeFileSync(file, "broken");
  const guard = new GmailDraftGuard(deps);
  expect(() => guard.reserve(request, account, [create("one")])).toThrow(/could not be read/);
  expect(() => guard.reserve(request, account, [{ slug: "GMAIL_FETCH_EMAILS" }])).not.toThrow();
});

it("keeps reservations when a provider refreshes its transport session", () => {
  const { guard } = setup();
  guard.reserve(request, { apiKey: "private-project-key", userId: "person", sessionId: "first" }, [create("one")]);
  expect(() => guard.reserve(request, { apiKey: "private-project-key", userId: "person", sessionId: "refreshed" }, [create("one")])).toThrow(/already attempted/);
});

it("recognizes reordered new-message drafts while preserving array order", () => {
  const { guard } = setup();
  const arguments_ = { recipient_email: "person@example.test", subject: "Update", body: "Private content", options: { attachments: ["one", "two"], style: "plain" } };
  guard.reserve(request, account, [{ slug: "GMAIL_CREATE_EMAIL_DRAFT", arguments: arguments_ }]);
  const reordered = { options: { style: "plain", attachments: ["one", "two"] }, body: arguments_.body, subject: arguments_.subject, recipient_email: arguments_.recipient_email };
  expect(() => guard.reserve(request, account, [{ slug: "GMAIL_CREATE_EMAIL_DRAFT", arguments: reordered }])).toThrow(/already attempted/);
  expect(() => guard.reserve(request, account, [{ slug: "GMAIL_CREATE_EMAIL_DRAFT", arguments: { ...reordered, options: { ...reordered.options, attachments: ["two", "one"] } } }])).not.toThrow();
});

it("refuses cyclic or excessively nested drafts before reserving a dispatch", () => {
  const { guard } = setup();
  const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
  let nested: Record<string, unknown> = {};
  for (let depth = 0; depth < 70; depth += 1) nested = { child: nested };
  for (const arguments_ of [cyclic, nested]) {
    expect(() => guard.reserve(request, account, [{ slug: "GMAIL_CREATE_EMAIL_DRAFT", arguments: arguments_ }])).toThrow(/safely fingerprint/);
  }
  expect(() => guard.reserve(request, account, [create("valid")])).not.toThrow();
});
