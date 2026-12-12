import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launchVerificationServer, runControlOmb, type VerificationServer } from "../scripts/control-omb.ts";

describe("disabled managed computer controls", () => {
  let fixture: VerificationServer;
  let upstream: Server;
  const requests: string[] = [];
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(fixture.info.url + path, {
      method, headers: { "content-type": "application/json", origin: fixture.info.url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() as any };
  };

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`);
      res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "disabled provider was called" }));
    });
    await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`;
    fixture = await launchVerificationServer({}, undefined, undefined, undefined, undefined, undefined, [], origin);
  }, 60_000);

  afterAll(async () => {
    await fixture?.close();
    if (upstream) await new Promise<void>(resolve => { upstream.closeAllConnections(); upstream.close(() => resolve()); });
  });

  it("refuses a legacy bot's provisioning without changing the bot or saved account", async () => {
    const { bot } = await runControlOmb(["new-bot", "--name", "Legacy cloud computer", "--url", fixture.info.url]) as any;
    expect((await api("PATCH", `/api/bots/${bot.id}`, { computer: "cloud" })).status).toBe(200);
    const before = (await api("GET", "/api/bots")).body.bots.find((entry: any) => entry.id === bot.id);
    const config = readFileSync(join(fixture.info.dataDir, "config.json"), "utf8");
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await api("POST", `/api/bots/${bot.id}/computer/provision`, {})).toEqual({ status: 410, body: { error: "Boat is unavailable in OpenBot" } });
    }
    expect((await api("GET", "/api/bots")).body.bots.find((entry: any) => entry.id === bot.id)).toEqual(before);
    expect(readFileSync(join(fixture.info.dataDir, "config.json"), "utf8")).toBe(config);
    expect(requests).toEqual([]);
  }, 60_000);

  it("refuses paid team provisioning before creating a computer or contacting the provider", async () => {
    const before = await api("GET", "/api/team-computers");
    const config = readFileSync(join(fixture.info.dataDir, "config.json"), "utf8");
    const request = { requestId: randomUUID(), name: "Legacy team desktop", acknowledgeCost: true };
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await api("POST", "/api/team-computers", request)).toEqual({ status: 410, body: { error: "Boat is unavailable in OpenBot" } });
    }
    expect(await api("GET", "/api/team-computers")).toEqual(before);
    expect(readFileSync(join(fixture.info.dataDir, "config.json"), "utf8")).toBe(config);
    expect(requests).toEqual([]);
  });
});
