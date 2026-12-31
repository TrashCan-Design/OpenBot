import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { restoreDesktop } from "./own-home-rollback.mjs";

function fixture(lost) {
  const origin = "https://private.example";
  const place = { origin, environmentId: "main", freshAuth: true };
  let state = { v: 1, phase: "done", holdFrozen: true, cloud: { origin, account: "own:main" } };
  const events = [];
  let frozen = true;
  let retired;
  let chosen = place;
  const options = {
    chosen: () => chosen,
    journal: { read: () => structuredClone(state), write: value => { state = structuredClone(value); } },
    choice: { write(value) { chosen = value; } },
    available: () => true,
    approve: async () => true,
    local: {
      json: async () => ({ frozen, cloud: origin }),
      async call(method, path, body) {
        assert.equal(method, "DELETE");
        assert.equal(path, "/api/move/freeze");
        assert.deepEqual(body, { automations: "off", expectedOrigin: origin });
        assert.equal(state.thawStarted, true);
        assert.equal(state.rollbackId, retired);
        events.push("thaw");
        frozen = false;
        if (lost === "thaw") throw new Error("reply lost");
        return { ok: true, body: { frozen } };
      },
    },
    session: async () => ({
      freshAuth: true, close: async () => {},
      async call(method, path, body) {
        if (method === "GET") return { ok: true, body: {
          policy: { paused: true, agyEnabled: false }, active: false, queued: 0, uncertain: [], revision: 4,
        } };
        assert.equal(path, "/api/move/retire");
        assert.equal(body.id, state.rollbackId);
        assert.equal(body.revision, 4);
        if (retired) assert.equal(body.id, retired);
        events.push("retire");
        retired = body.id;
        if (lost === "retire") { lost = null; throw new Error("reply lost"); }
        return { ok: true, body: { id: retired, environmentId: place.environmentId, frozen: true } };
      },
    }),
  };
  return { options, events, place };
}

for (const lost of ["retire", "thaw"]) {
  test("desktop restoration reuses the recorded attempt after losing the " + lost + " reply", async () => {
    const { options, events, place } = fixture(lost);
    await assert.rejects(restoreDesktop(options), /reply lost/);
    assert.equal(options.chosen(), place);
    const attempt = options.journal.read().rollbackId;
    assert.ok(attempt);
    assert.equal(await restoreDesktop(options), true);
    assert.deepEqual(events, lost === "retire" ? ["retire", "retire", "thaw"] : ["retire", "thaw", "retire"]);
    assert.equal(options.journal.read().phase, "back");
    assert.equal(options.journal.read().rollbackId, attempt);
    assert.equal(options.chosen(), null);
  });
}

test("declining restoration or changing Main during approval leaves both workspaces alone", async () => {
  const { options, events, place } = fixture();
  assert.equal(await restoreDesktop({ ...options, approve: async () => false }), false);
  await assert.rejects(restoreDesktop({ ...options, approve: async () => {
    options.choice.write({ ...place, environmentId: "other" });
    return true;
  } }));
  assert.deepEqual(events, []);
  assert.equal(options.journal.read().rollbackId, undefined);
});

test("an interrupted return copy cannot silently fall back to an original-only restore", async () => {
  const { options, events } = fixture();
  const directory = await mkdtemp(join(tmpdir(), "return-copy-"));
  const remote = await options.session();
  const localRead = options.local.json;
  let disconnect = true;
  options.local.json = async path => path === "/api/move/freeze" ? localRead() : { files: [], conversations: [] };
  options.session = async () => ({
    ...remote,
    async call(method, path, body) {
      if (!path.startsWith("/api/cloud-send/")) return remote.call(method, path, body);
      if (disconnect) throw new Error("connection lost");
      return { ok: true, body: { v: 1, files: [], conversations: [] } };
    },
  });
  const restore = () => restoreDesktop({ ...options, approve: async () => directory });
  try {
    await assert.rejects(restore(), /connection lost/);
    const state = options.journal.read();
    assert.equal(state.copyRequested, true);
    assert.equal(state.thawStarted, undefined);
    assert.equal(await restoreDesktop(options), false);
    assert.deepEqual(events, ["retire"]);
    disconnect = false;
    assert.equal(await restore(), true);
    assert.equal(options.journal.read().rollbackId, state.rollbackId);
    assert.deepEqual(events, ["retire", "retire", "thaw"]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
