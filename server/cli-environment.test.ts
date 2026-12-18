import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cliDataDir, cliServerEnvironment } from "./cli-environment.ts";

describe("CLI server settings", () => {
  it("emits primary lifecycle settings while accepting legacy inputs and preserving external credentials", () => {
    const inherited = { OPENBOT_PORT: "9000", OMB_PORT: "8000", OMB_DATA_DIR: "/existing", OMB_LOOPBACK_TRUST: "service", OMB_INSTALLATION_CREDENTIAL: "external", OPENMAUSBOT_COMPANY_API_KEY: "instance-only", PATH: "/bin" };
    expect(cliServerEnvironment(inherited)).toEqual({ OPENBOT_PORT: "9000", OPENBOT_DATA_DIR: "/existing", OPENBOT_LOOPBACK_TRUST: "service", OMB_INSTALLATION_CREDENTIAL: "external", OPENMAUSBOT_COMPANY_API_KEY: "instance-only", PATH: "/bin" });
    expect(inherited.OMB_PORT).toBe("8000");
  });

  it("keeps an explicitly empty primary trust setting instead of a legacy owner setting", () => {
    expect(cliServerEnvironment({ OPENBOT_LOOPBACK_TRUST: "", OMB_LOOPBACK_TRUST: "owner" })).toEqual({ OPENBOT_LOOPBACK_TRUST: "" });
  });

  it("keeps existing data and prefers explicit and primary directories", () => {
    const home = "/fixture";
    const old = join(home, ".openmausbot"), current = join(home, ".openbot");
    expect(cliDataDir({}, home, () => false)).toBe(current);
    expect(cliDataDir({}, home, (path) => path === old)).toBe(old);
    expect(cliDataDir({}, home, () => true)).toBe(current);
    expect(cliDataDir({ OPENBOT_DATA_DIR: "/primary", OMB_DATA_DIR: "/legacy" }, home)).toBe("/primary");
    expect(cliDataDir({ OMB_DATA_DIR: "/legacy" }, home)).toBe("/legacy");
  });
});
