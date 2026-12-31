import { it, expect } from "vitest";
import { WorkingObservations } from "./openai-chat-turn.ts";

it("keeps a real user attachment even if its caption resembles the tool header", () => {
  const working = new WorkingObservations();
  const user = { content: [{ type: "text", text: "Screenshot result from tool call 1:" }, { type: "image_url" }] };
  const first = structuredClone(user);
  const second = structuredClone(user);
  working.replaceScreenshot(first);
  working.replaceScreenshot(second);
  expect(first.content).toHaveLength(1);
  expect(working.imageCount()).toBe(1);
  expect(second.content).toEqual(user.content);
  expect(user.content).toHaveLength(2);
});

it("only collapses uninterrupted, identical, successful read-only observations", () => {
  const working = new WorkingObservations();
  const text = "snapshot ".repeat(700);
  const read = () => working.toolText("mcp__playwright__browser_snapshot", "first", text, true);
  expect(read()).toBe(text);
  expect(read()).toContain("unchanged");
  expect(working.toolText("mcp__playwright__browser_snapshot", "second", text, true, '{"tab":2}')).toBe(text);
  expect(read()).toBe(text);
  expect(working.toolText("mcp__playwright__browser_snapshot", "visual", text, true, "", true)).toBe(text);
  expect(read()).toBe(text);
  expect(working.toolText("mcp__playwright__browser_snapshot", "third", text, false)).toBe(text);
  expect(read()).toBe(text);
  expect(working.toolText("browser_click", "next", text, true)).toBe(text);
  expect(read()).toBe(text);
  working.reset();
  expect(read()).toBe(text);
});
