import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

describe("cloud computer owner console", () => {
  let api: Server;
  let execOnBoat: typeof import("./boat.ts").execOnBoat;
  const requests: string[] = [];
  const botId = "browser-session-test";

  beforeAll(async () => {
    api = createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`);
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Unexpected provider request" }));
    });
    await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
    const port = (api.address() as any).port;
    vi.stubEnv("OMB_BOAT_API", `http://127.0.0.1:${port}/api/v1`);
    vi.resetModules();
    ({ execOnBoat } = await import("./boat.ts"));
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await new Promise<void>((resolve) => api.close(() => resolve()));
  });

  it("rejects an oversized owner-console command before contacting the provider", async () => {
    requests.length = 0;
    await expect(
      execOnBoat({ box: { token: "box_test" } } as any, botId, "x".repeat(4001)),
    ).rejects.toThrow("maximum 4000 characters");
    expect(requests).toHaveLength(0);
  });
});
