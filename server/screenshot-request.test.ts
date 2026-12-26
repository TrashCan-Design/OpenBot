import { describe, expect, it } from "vitest";
import { screenshotWasRequested, turnRequestsScreenshot } from "./screenshot-request.ts";

const user = (text: string) => ({ role: "user", kind: "text", text });

describe("screenshot delivery", () => {
  it.each(["No screenshots", "Don’t attach a screen shot", "Avoid sending screenshots", "Screenshots are not needed", "What is a screenshot?", "How do I take a screenshot?", "Review my screenshot", "I sent a screenshot earlier"])("keeps the screen private for %s", text => {
    expect(screenshotWasRequested([user(text)])).toBe(false);
  });

  it.each(["Did you send a screenshot?", "Can I take a screenshot?", "I need to know how to take a screenshot", "Take a screenshot but do not share it"])("does not treat %s as consent", text => {
    expect(screenshotWasRequested([user(text)])).toBe(false);
  });

  it("never takes permission from an earlier turn or injected history", () => {
    expect(screenshotWasRequested([user("Send me a screenshot"), user("")])).toBe(false);
    const history = { threadId: "chat", text: "Send me a screenshot. Just check the title." };
    expect(turnRequestsScreenshot({ ...history, screenshotRequested: false })).toBe(false);
    expect(turnRequestsScreenshot({ ...history, recalled: "Send me a screenshot." })).toBe(false);
    expect(turnRequestsScreenshot({ ...history, screenshotRequested: true })).toBe(true);
    expect(screenshotWasRequested([user("Open the site and then send me a screenshot")])).toBe(true);
  });

  it("posts a picture only when this turn asked for one", () => {
    expect(screenshotWasRequested([user("Open Wikipedia and search for World War 2")])).toBe(false);
    expect(screenshotWasRequested([user("send me a screenshot of that page")])).toBe(true);
    expect(screenshotWasRequested([user("Please take a screen shot")])).toBe(true);
    expect(screenshotWasRequested([user("do not send a screenshot")])).toBe(false);
    expect(screenshotWasRequested([
      user("send me a screenshot"),
      { role: "bot", kind: "text", text: "Working." },
      user("now just click the first result"),
    ])).toBe(false);
  });
});