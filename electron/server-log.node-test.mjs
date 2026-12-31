import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { createServerLog } from "./server-log.mjs";

test("a failed log open does not crash the desktop or poison subsequent writes", async t => {
  const dir = mkdtempSync(join(tmpdir(), "openbot-log-"));
  const path = join(dir, "server.log");
  mkdirSync(path);
  const log = createServerLog(dir);
  t.after(async () => {
    await log.close();
    rmSync(dir, { recursive: true, force: true });
  });
  log("before");
  await pause(50);
  rmSync(path, { recursive: true });
  for (let i = 0; i < 100; i++) {
    log("recovered");
    await pause(20);
    try { if (readFileSync(path, "utf8").includes("recovered")) return; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  assert.fail("did not reopen log");
});
