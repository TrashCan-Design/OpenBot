import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { configureDesktopProfile, openBotDataDir, openBotUserDataPath, withoutHostedPlaces } from "./openbot-data-path.mjs";

test("existing desktop data survives the display-name change", () => {
  const current = join("/data", "OpenBot"), legacy = join("/data", "OpenMausBot");
  const exists = (path) => path === legacy;
  assert.equal(openBotUserDataPath(current, exists), legacy);
  assert.equal(openBotUserDataPath(current, () => false), current);
  assert.equal(openBotUserDataPath(current, () => true), current);
});

test("existing chats and an explicit data directory take priority", () => {
  const home = join("/home", "me"), legacy = join(home, ".openmausbot"), configured = join("/custom", "data");
  const exists = (path) => path === legacy;
  assert.equal(openBotDataDir(home, undefined, exists), legacy);
  assert.equal(openBotDataDir(home, configured, exists), configured);
  assert.equal(openBotDataDir(home, undefined, () => false), join(home, ".openbot"));
});

test("hosted places cannot reconnect, while paired self-hosted servers remain", () => {
  const state = { activeId: "hosted", environments: [
    { id: "hosted", home: true, origin: "https://old.example" },
    { id: "team", team: { id: "t" }, origin: "https://team.example" },
    { id: "paired", origin: "https://own.example", kind: "remote" },
  ] };
  assert.deepEqual(withoutHostedPlaces(state), {
    ...state, activeId: "local", environments: [state.environments[2]],
  });
});

test("only the packaged Windows pilot selects an isolated profile", t => {
  const dir = mkdtempSync(join(tmpdir(), "openbot-profile-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const paths = { appData: dir, userData: join(dir, "OpenBot") };
  const app = {
    isPackaged: true, getAppPath: () => dir,
    getPath: key => paths[key], setPath: (key, value) => { paths[key] = value; },
  };
  writeFileSync(join(dir, "package.json"), "{}");
  assert.equal(configureDesktopProfile(app, "win32"), false);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ openbotPilot: "fixture" }));
  assert.equal(configureDesktopProfile(app, "linux"), false);
  assert.equal(configureDesktopProfile({ ...app, isPackaged: false }, "win32"), false);
  assert.equal(paths.userData, join(dir, "OpenBot"));
  assert.equal(configureDesktopProfile(app, "win32"), true);
  assert.equal(paths.userData, join(dir, "OpenBot Pilot"));
});
