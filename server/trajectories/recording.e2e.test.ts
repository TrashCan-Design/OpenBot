import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../../scripts/control-omb.ts";

it("opts in through config, records a real fixture conversation, then stops without removing it", async () => {
  const server = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, { scripted: true });
  const { url, dataDir } = server.info;
  const root = join(dataDir, "trajectories");
  const cli = (...args: string[]) => runControlOmb([...args, "--url", url]) as Promise<any>;
  const api = async (path: string, features?: Record<string, boolean>) => {
    const response = await fetch(url + path, { method: features ? "PATCH" : "GET",
      headers: { origin: url, "content-type": "application/json" }, body: features && JSON.stringify({ features }) });
    const body = await response.json() as any;
    expect(response.status, JSON.stringify(body).slice(0, 140)).toBe(200);
    return body;
  };
  const status = () => api("/api/trajectories/status");
  try {
    expect((await api("/api/config")).features.trajectoryLogging).toBe(false);
    expect(await status()).toMatchObject({ enabled: false, turns: 0, totalBytes: 0 });
    const { bot } = await cli("new-bot", "--name", "Recorder");
    writeFileSync(join(dataDir, "room-plan.json"), JSON.stringify({ [bot.id]: { turns: [
      { reply: "First answer." }, { reply: "Second answer." }, { reply: "Last answer." },
    ] } }));
    const send = async (text: string) => {
      await cli("send", "--bot", bot.id, "--task", bot.activeTaskId, "--text", text);
      await cli("wait", "--bot", bot.id, "--task", bot.activeTaskId, "--timeout", "30");
    };
    await send("Before.");
    expect(existsSync(root)).toBe(false);
    expect((await api("/api/config", { trajectoryLogging: true })).features.trajectoryLogging).toBe(true);
    await send("During.");
    await expect.poll(async () => (await status()).turns, { timeout: 5000 }).toBe(1);
    const day = readdirSync(root).find(name => /^\d{4}-/.test(name))!;
    const record = JSON.parse(readFileSync(join(root, day, bot.activeTaskId + ".jsonl"), "utf8"));
    expect(record).toMatchObject({ schema: "openbot.trajectory.v1", goal: "During.", final_reply: "Second answer.", bot_id: bot.id, ok: true });
    await api("/api/config", { trajectoryLogging: false });
    await send("After.");
    expect(await status()).toMatchObject({ enabled: false, turns: 1 });
    const archive = await fetch(url + "/api/trajectories/export", { headers: { origin: url } });
    expect(archive.status).toBe(200);
    expect((await archive.arrayBuffer()).byteLength).toBeGreaterThan(100);
  } finally { await server.close(); }
}, 120000);
