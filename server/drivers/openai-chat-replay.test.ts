import { expect, it } from "vitest";
import { fingerprint, replayDelivered } from "./openai-chat-replay.ts";
import { WorkingObservations } from "./openai-chat-turn.ts";

it("keeps the replay prefix stable until context pressure warrants dropping old notes", () => {
  const transcript = ["first request", "keep this restriction", "resume"].map(text => ({ role: "user" as const, text }));
  const records = transcript.map(({ text }, i) => {
    const volatile = String(i).repeat(10_000);
    return { text, sent: volatile + "\n\n" + text, volatile, after: i ? fingerprint(transcript[i - 1]!.text) : "" };
  });
  const normal = replayDelivered(transcript, records, false);
  expect([...normal.content.values()]).toEqual([records[0]!.sent, records[1]!.sent]);
  expect(normal.volatile).toBe(records[1]!.volatile);
  const replay = replayDelivered(transcript, normal.matched, true);
  expect(replay.volatile).toBe(records[2]!.volatile);
  expect([...replay.content.values()]).toEqual([records[0]!.text, records[1]!.text, records[2]!.sent]);
  expect(records[0]!.sent.length).toBeGreaterThan(10_000);
  expect(replayDelivered(transcript, replay.matched, false)).toEqual(replay);
});

it("only references older exact observations near capacity and forgets them on a resized request", () => {
  const work = new WorkingObservations();
  const page = "a".repeat(3_000);
  const read = (id: string, args = "{}", text = page) => work.toolText("browser_snapshot", id, text, true, args);
  expect(read("a")).toBe(page);
  work.toolText("click", "b", page, true);
  expect(read("c")).toBe(page);
  work.pressure();
  expect(read("d", "other")).toBe(page);
  expect(read("e")).toContain('tool call "c"');
  for (const note of [" outcome unknown", " do not repeat", " uncertain outcome", " not performed"]) {
    expect(read("f", "{}", page + note)).toContain(note);
    expect(read("g", "{}", page + note)).toContain(note);
  }
  expect(work.toolText("click", "g", page, true)).toBe(page);
  expect(work.toolText("browser_snapshot", "h", page, false)).toBe(page);
  work.reset();
  expect(read("i")).toBe(page);
});
