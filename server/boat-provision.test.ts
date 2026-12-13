import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "./config.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("disabled managed computer provisioning", () => {
  it.each([
    ["no saved account", {}],
    ["an empty account", { box: { token: "" } }],
    ["a legacy provider key", { box: { token: "box_legacy" } }],
    ["an included account", { box: { token: "box_omb_legacy" } }],
    ["a legacy workspace key", { box: { token: "box_legacy" }, anthropic: { key: "synthetic-workspace-key" } }],
    ["a whitespace key", { box: { token: "   " } }],
  ])("refuses %s without making, renaming or deleting a provider computer", async (_name, config) => {
    vi.stubEnv("OMB_BOAT_API", "http://127.0.0.1:9/api/v1");
    vi.stubEnv("OMB_CLOUD_BOAT_URL", "http://127.0.0.1:9/relay/api/box/v1");
    vi.stubEnv("OMB_CLOUD_BOAT_TOKEN", "box_omb_fixture");
    vi.resetModules();
    const network = vi.spyOn(globalThis, "fetch");
    const before = structuredClone(config);
    const { provisionBoat } = await import("./boat.ts");
    const { boatConfigured } = await import("./boat-account.ts");
    expect(boatConfigured(config as AppConfig)).toBe(false);
    await expect(provisionBoat(config as AppConfig, "disabled-bot", "Disabled computer")).rejects.toMatchObject({ status: 410, message: "Boat is unavailable in OpenBot" });
    expect(network).not.toHaveBeenCalled();
    expect(config).toEqual(before);
  });
});
