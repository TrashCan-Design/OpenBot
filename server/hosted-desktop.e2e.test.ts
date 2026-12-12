import { createServer } from "node:http";
import { readFileSync, rmSync } from "node:fs";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";

it("keeps a legacy cloud selection on the bot's own engine without calling the retired provider", async () => {
  const requests: string[] = [];
  const upstream = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "disabled provider was called" }));
  });
  await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`;
  const fixture = await launchVerificationServer({}, undefined, undefined, undefined, undefined, undefined, [], origin);
  const control = (args: string[]) => runControlOmb([...args, "--url", fixture.info.url]) as Promise<any>;
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(fixture.info.url + path, {
      method, headers: { "content-type": "application/json", origin: fixture.info.url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await response.json() as any;
    expect(response.status, JSON.stringify(value)).toBe(200);
    return value;
  };
  try {
    const { bot } = await control(["new-bot", "--name", "Legacy cloud selection"]);
    const selected = (await api("GET", "/api/bots")).bots.find((entry: any) => entry.id === bot.id).modelSelection;
    for (const computer of ["cloud", null]) {
      await api("PATCH", `/api/bots/${bot.id}`, { computer });
      rmSync(fixture.fixtureDumpPath, { force: true });
      await control(["send", "--bot", bot.id, "--task", bot.activeTaskId, "--text", "Reply in this conversation."]);
      const outcome = await control(["wait", "--bot", bot.id, "--task", bot.activeTaskId, "--timeout", "30"]);
      if (computer === "cloud") {
        expect(outcome.status).toBe("failed");
        const rows = (await api("GET", `/api/threads/${bot.activeTaskId}/messages?limit=30`)).messages;
        expect(rows.at(-1)).toMatchObject({
          turnSucceeded: false,
          tool: { ok: false, place: { state: "cc-unavailable", source: "works-on" } },
        });
        expect(JSON.stringify(rows)).not.toContain("cc-needs-key");
      } else {
        expect(outcome.status).toBe("settled");
        const sent = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8"));
        expect(sent.argv[sent.argv.indexOf("--model") + 1]).toBe(selected.model);
        expect(sent.mcpConfig?.mcpServers?.computer?.args?.[1]).not.toBe("computer");
        expect(sent.systemPrompt).not.toContain("You control the assigned cloud computer");
        expect(JSON.stringify(sent)).not.toContain("box_verification_fixture");
      }
      expect((await api("GET", "/api/bots")).bots.find((entry: any) => entry.id === bot.id).modelSelection).toEqual(selected);
      expect(requests).toEqual([]);
    }
  } finally {
    await fixture.close();
    upstream.closeAllConnections();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
}, 90_000);
