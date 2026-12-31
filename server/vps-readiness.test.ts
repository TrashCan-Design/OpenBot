import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { sharedDesktopProbe } from "./vps-readiness.ts";

describe.skipIf(process.platform === "win32")("the in-container shared desktop probe", () => {
  it("checks every stage and sends only readiness back over SSH", () => {
    const dir = mkdtempSync(join(tmpdir(), "openbot-probe-"));
    try {
      const driver = join(dir, "driver");
      writeFileSync(driver, `#!/bin/sh
case "$1" in
  --version) echo "$VERSION" ;;
  status) test "$FAIL" != "status" ;;
  call) case "$2" in
    health_report) echo "$REPORT" ;;
    get_desktop_state) echo 'private desktop payload'; test "$FAIL" != "desktop" ;;
    *) exit 1 ;;
  esac ;;
  *) exit 1 ;;
esac`, { mode: 0o700 });
      const args = sharedDesktopProbe("fixture");
      expect(args.slice(0, 3)).toEqual(["exec", "-u", "cua"]);
      const version = args.at(-1)!;
      const run = (override = {}) => execFileSync("python3", [
        ...args.slice(args.indexOf("-I"), -3), driver, "socket", version,
      ], {
        env: { PATH: process.env.PATH, VERSION: version, REPORT: '{"schema_version":"1","overall":"degraded","checks":[]}', ...override },
        stdio: "pipe", encoding: "utf8",
      });
      expect(args).toContain("fixture");
      expect(() => run({ FAIL: "status" })).toThrow(/status failed/);
      expect(() => run({ FAIL: "desktop" })).toThrow(/get_desktop_state failed/);
      expect(() => run({ REPORT: "invalid" })).toThrow(/invalid Cua health report/);
      expect(run()).toBe("desktop-ready\n");
      for (const override of [{ VERSION: "other" }, { FAIL: "status" }, { REPORT: "{}" }, { REPORT: "invalid" }, { FAIL: "desktop" }]) {
        expect(() => run(override)).toThrow();
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
