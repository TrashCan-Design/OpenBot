import { expect, it, vi } from "vitest";
import type { WireMessage } from "../shared/wire.ts";
import { hostTimeout } from "./testing/host-timeout.ts";
import { launchRestartableServer } from "./testing/restartable-server.ts";

it("continues the same request, stops on repeated results and recovers the remaining objectives only on request after restart", async () => {
  const short = "1. Alpha\n2. Beta";
  const complete = "3. Gamma";
  vi.stubEnv("FAKE_CLAUDE_TOOL_CALLS", "[]");
  vi.stubEnv("FAKE_CLAUDE_REPLIES", JSON.stringify([short, short]));
  const server = await launchRestartableServer();
  try {
    const post = async (path: string, body: object) => {
      const response = await fetch(server.url + path, { method: "POST", headers: { "content-type": "application/json", origin: server.url }, body: JSON.stringify(body) });
      expect(response.ok).toBe(true);
      return response.json();
    };
    const { bot } = await post("/api/bots", { name: "Objective probe" }) as { bot: { id: string; threadId: string } };
    const send = (text: string) => post("/api/bots/" + bot.id + "/messages", { text, threadId: bot.threadId });
    const messages = async () => {
      const response = await fetch(server.url + "/api/threads/" + bot.threadId + "/messages?limit=40");
      const { messages } = await response.json() as { messages: WireMessage[] };
      return messages.filter(row => row.kind === "text");
    };
    const options = { timeout: hostTimeout(20_000), interval: 100 };
    await send("Find three products for my desk.");
    await expect.poll(async () => (await messages()).at(-1)?.taskProgress?.outcome, options).toBe("no-progress");
    const rows = await messages();
    const users = rows.filter(row => row.role === "user");
    expect(users).toHaveLength(1);
    const checkpoints = rows.filter(row => row.taskProgress);
    expect(checkpoints.map(row => row.taskProgress?.round)).toEqual([0, 1]);
    for (const row of checkpoints) expect(row).toMatchObject({ requestMessageId: users[0]!.id, turnSucceeded: false });
    await server.stop();
    vi.stubEnv("FAKE_CLAUDE_REPLIES", JSON.stringify([complete]));
    await server.start();
    expect(await messages()).toHaveLength(rows.length);
    await send("Continue");
    await expect.poll(async () => (await messages()).at(-1)?.taskProgress?.outcome, options).toBe("accounted");
    const after = await messages();
    expect(after.at(-1)).toMatchObject({ text: complete, turnSucceeded: true, taskProgress: { sourceId: users[0]!.id, round: 0 } });
    expect(after.filter(row => row.role === "user").map(row => row.text)).toEqual(["Find three products for my desk.", "Continue"]);
  } finally {
    vi.unstubAllEnvs();
    await server.close();
  }
}, hostTimeout(75_000));
