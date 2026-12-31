// One preference for all of a person's bots on a Team Cloud, end to end. Bob tells Scout, in his private chat, that his
// reminders go to his task app: Scout saves that once in Bob's About me with memory_update action prefer and hands one
// piece of work to Quill, which saves another preference of Bob's from the work Bob's message handed on. Every bot reads
// both lines in Bob's work, nothing goes to each bot, and Olive's About me never changes. The engine is the synthetic
// Claude CLI playing a scripted plan through the real agents tools, so it proves where things land, not a model's judgement.
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, expect, it } from "vitest";
import { launchCloudSendFixture, type CloudSendFixture, type CloudTeamFixture } from "../scripts/testing/cloud-send-fixture.ts";
import { canReach } from "./peer-roster.ts";
import { hostTimeout } from "./testing/host-timeout.ts";
import { fixtureEngineInputs, fixtureOutputRows } from "./testing/cloud-engine-fixture.ts";

const OLIVE = { email: "olive@acme.test", role: "owner" as const };
const BOB = { email: "bob@acme.test", role: "member" as const };
const ENGINE = `process.env.FAKE_CLAUDE_ROOM_PLAN = process.env.FAKE_CLAUDE_FIXTURE_DIR + "/plan.json";`;
const REMINDERS = "Reminders go to the task app";
const STYLE = "Updates as short bullet points";
const ASK = "From now on my reminders go to my task app, for every bot. And have Quill draft Friday's update.";
const DONE = "Saved for every bot, and Quill's draft is in.";

type Bot = { id: string; name: string; threadId: string };
type Evidence = { step?: { tool?: string; expectError?: boolean }; response?: { error?: unknown; result?: { isError?: boolean; content?: Array<{ text: string }> } } };
type Turn = { botId: string; turnIndex: number; system: string; prompt: unknown; evidence: Evidence[]; error?: string };
type BotState = { id: string; busy?: boolean; waitingForTeammates?: boolean; tasks?: Array<{ busy?: boolean; waitingForTeammates?: boolean }> };

let fx: CloudSendFixture, team: CloudTeamFixture;
let olive = "", bob = "";
let scout: Bot, quill: Bot;
let collisionId = "";
let bobsChat = "";

const planPath = () => join(fixtureEngineInputs(team.home), "plan.json");
const turns = (): Turn[] => fixtureOutputRows<Turn>(team.home, "plan.json.evidence.jsonl");
const create = async (body: Record<string, unknown>) => {
  const created = await team.as(olive, "POST", "/api/bots", body);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.bot as Bot;
};
const aboutMe = async (token: string) => ((await team.as(token, "GET", "/api/me")).body.aboutMe ?? "") as string;
const preferResults = (turn: Turn) => turn.evidence.filter((entry) => entry.step?.tool === "memory_update").map((entry) => entry.response!.result!.content![0]!.text);
const actor = (id: string) => id === scout.id ? "Scout" : id === quill.id ? "Quill" : id === collisionId ? "collision" : "other";
const toolError = (entry: Evidence) => Boolean(entry.response?.error || entry.response?.result?.isError);
const terminal = (rows: Turn[]) => rows.some((turn) => turn.error || turn.evidence.some((entry) => entry.step && toolError(entry) !== Boolean(entry.step.expectError)));
const turnSummary = (rows: Turn[]) => rows.slice(-6).map((turn) => ({
  actor: actor(turn.botId), turn: turn.turnIndex, failed: Boolean(turn.error),
  steps: turn.evidence.filter((entry) => entry.step).slice(-6).map((entry) => ({
    tool: ["memory_update", "propose_team_memory"].includes(entry.step!.tool ?? "") ? entry.step!.tool : entry.step!.tool ? "other" : "coordinate_bots",
    expectedError: Boolean(entry.step!.expectError), error: toolError(entry),
    ambiguousRecipient: Boolean(entry.response?.result?.content?.some((part) => /reachable teammates are named "Quill"/.test(part?.text ?? ""))),
  })),
}));
const taskState = (state: { busy?: boolean; waitingForTeammates?: boolean }) => ({ busy: Boolean(state.busy), waitingForTeammates: Boolean(state.waitingForTeammates) });
const within = async <T>(deadline: number, work: () => Promise<T>): Promise<T> => {
  const remaining = deadline - performance.now();
  if (remaining <= 0) throw new Error("Fixture deadline exhausted");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work(), new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Fixture request deadline exhausted")), remaining);
    })]);
  } finally { clearTimeout(timer); }
};
const waitForFixture = async (phase: "DONE" | "settled", deadline: number, budget: number) => {
  const phaseDeadline = Math.min(deadline, performance.now() + hostTimeout(budget));
  let messages: Array<{ text?: string; role?: string }> = [];
  let bots: BotState[] = [];
  let rows: Turn[] = [];
  let reason = "deadline exhausted";
  try {
    while (performance.now() < phaseDeadline) {
      rows = turns();
      if (terminal(rows)) { reason = "terminal fixture error"; break; }
      const [chat, state] = await within(phaseDeadline, () => Promise.all([
        team.as(bob, "GET", `/api/threads/${bobsChat}/messages?limit=200`),
        team.as(olive, "GET", "/api/bots?messages=0"),
      ]));
      if (chat.status !== 200 || state.status !== 200) { reason = "fixture state request failed"; break; }
      const isRecord = (value: unknown) => Boolean(value && typeof value === "object");
      if (!Array.isArray(chat.body?.messages) || !Array.isArray(state.body?.bots)
        || !chat.body.messages.every(isRecord) || !state.body.bots.every(isRecord)) { reason = "invalid fixture state"; break; }
      messages = chat.body.messages;
      bots = state.body.bots;
      if (![scout.id, quill.id].every((id) => bots.some((one) => one.id === id))
        || bots.some((one) => one.tasks !== undefined && (!Array.isArray(one.tasks) || !one.tasks.every(isRecord)))) { reason = "invalid fixture state"; break; }
      rows = turns();
      if (terminal(rows)) { reason = "terminal fixture error"; break; }
      const done = phase === "DONE" ? messages.some((message) => message.text === DONE)
        : bots.every((one) => !one.busy && !one.waitingForTeammates && !(Array.isArray(one.tasks) ? one.tasks.filter(Boolean) : []).some((task) => task.busy || task.waitingForTeammates));
      if (done) return;
      await delay(Math.max(0, Math.min(250, phaseDeadline - performance.now())));
    }
  } catch { reason = "fixture state unavailable within deadline"; }
  throw new Error(`${phase}: ${reason}; ${JSON.stringify({
    turns: turnSummary(rows),
    messageCount: messages.length,
    messages: messages.slice(-8).map((message) => ({ role: ["user", "assistant", "system", "tool"].includes(message.role ?? "") ? message.role : "other", done: message.text === DONE })),
    bots: bots.slice(-8).map((one) => ({ actor: actor(one.id), ...taskState(one), tasks: (Array.isArray(one.tasks) ? one.tasks.filter(Boolean) : []).slice(-8).map(taskState) })),
  })}`);
};

beforeAll(async () => {
  fx = await launchCloudSendFixture({ onePasswordToken: `ops_fake-team-${randomBytes(8).toString("hex")}`, team: { id: "team-acme-2", name: "Acme", engine: ENGINE } });
  team = fx.team!;
  olive = (await team.pair(OLIVE)).token!;
  bob = (await team.pair(BOB)).token!;
  expect((await team.as(bob, "PUT", "/api/me", { name: "Bob" })).status).toBe(200);
  const existing = (await team.as(olive, "GET", "/api/bots?messages=0")).body.bots as Bot[];
  scout = await create({ name: "Scout", title: "Assistant", section: "Support", reportsTo: BOB.email });
  const reachable = existing.find((one) => canReach(scout, one));
  expect(reachable, "an existing teammate Scout can reach").toBeDefined();
  collisionId = reachable!.id;
  expect((await team.as(olive, "PATCH", `/api/bots/${collisionId}`, { name: "Quill" })).status).toBe(200);
  quill = await create({ name: "Quill", title: "Writer", section: "Support", reportsTo: BOB.email });
  writeFileSync(planPath(), JSON.stringify({
    [scout.id]: { turns: [
      { steps: [
        { tool: "memory_update", arguments: { action: "prefer", text: REMINDERS } },
        { arguments: { bot_ids: [quill.id], message: "Draft Friday's update for Bob.", reason: "Bob asked for Friday's update" } },
      ], reply: "Saved. Quill is drafting the update." },
      { reply: DONE },
    ] },
    [quill.id]: { turns: [
      { steps: [
        { tool: "memory_update", arguments: { action: "prefer", text: STYLE } },
        { tool: "propose_team_memory", expectError: true, arguments: { kind: "decision", name: "Update style", detail: STYLE } },
      ], reply: "Friday's update: shipped the inbox." },
    ] },
  }));
  const opened = await team.as(bob, "POST", `/api/bots/${scout.id}/tasks`, { title: "Preferences" });
  expect(opened.status, JSON.stringify(opened.body)).toBe(201);
  bobsChat = opened.body.task.threadId;
}, hostTimeout(120_000));

afterAll(async () => {
  await fx?.close();
});

it("saves a preference once in Bob's About me, from his own chat and from work his message handed on, for every bot to read", async () => {
  const deadline = performance.now() + hostTimeout(110_000);
  const before = await within(deadline, () => aboutMe(olive));
  const sent = await within(deadline, () => team.as(bob, "POST", `/api/bots/${scout.id}/messages`, { text: ASK, threadId: bobsChat }));
  expect(sent.status, JSON.stringify(sent.body)).toBe(202);
  await waitForFixture("DONE", deadline, 90_000);
  await waitForFixture("settled", deadline, 30_000);

  const asked = turns().find((turn) => turn.botId === scout.id && turn.turnIndex === 0)!;
  expect(preferResults(asked)).toEqual(["Saved in Bob's About me, which every bot reads in their work. Don't pass it on to other bots or save it in your own notes too."]);
  const handed = turns().find((turn) => turn.botId === quill.id)!;
  expect(preferResults(handed)).toEqual(["Saved in Bob's About me, which every bot reads in their work. Don't pass it on to other bots or save it in your own notes too."]);
  // Team memory stays closed to Bob's private work, and says where his own preference goes instead.
  const shared = handed.evidence.find((entry) => entry.step?.tool === "propose_team_memory")!.response!.result!;
  expect(shared.isError).toBe(true);
  expect(shared.content![0]!.text).toContain("A preference of the person's own goes in their About me with memory_update action=prefer.");

  const bobs = await within(deadline, () => aboutMe(bob));
  expect(bobs).toMatch(new RegExp(`· learned by Scout · ${REMINDERS}`));
  expect(bobs).toMatch(new RegExp(`· learned by Quill · ${STYLE}`));
  expect(await within(deadline, () => aboutMe(olive)), "Olive's About me is hers alone").toBe(before);

  // The next turn in Bob's work reads both lines, with no bot told them one by one.
  const next = turns().find((turn) => turn.botId === scout.id && turn.turnIndex === 1)!;
  expect(next.system).toContain(REMINDERS);
  expect(next.system).toContain(STYLE);
  expect(turns().filter((turn) => turn.botId === quill.id)).toHaveLength(1);
}, hostTimeout(120_000));
