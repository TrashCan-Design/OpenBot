import { describe, expect, it } from "vitest";
import { requiredScope } from "../request-auth.ts";
import { createComputerUsageRoutes } from "./computer-usage.ts";
import { PASS, type RouteContext } from "./table.ts";

describe("retired Boat usage", () => {
  it("keeps the admin boundary and returns Gone", async () => {
    expect(requiredScope("GET", "/api/computers/usage")).toBe("admin");
    const sent: unknown[] = [], headers: Record<string, string> = {};
    await createComputerUsageRoutes()({ res: { setHeader: (key: string, value: string) => { headers[key] = value; } }, path: "/api/computers/usage", method: "GET",
      json: (_res: unknown, status: number, body: unknown) => { sent.push({ status, body }); } } as unknown as RouteContext);
    expect(sent).toEqual([{ status: 410, body: { error: "Boat is unavailable in OpenBot" } }]);
    expect(headers).toEqual({ "cache-control": "private, no-store" });
  });
  it("passes unrelated methods and paths to the next route", async () => {
    for (const [method, path] of [["POST", "/api/computers/usage"], ["GET", "/api/computers/vps"]]) {
      expect(await createComputerUsageRoutes()({ method, path } as RouteContext)).toBe(PASS);
    }
  });
});
