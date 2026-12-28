// @vitest-environment happy-dom
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot } from "@/state/store";

const fixture = vi.hoisted(() => ({ dispatch: vi.fn(), api: vi.fn(async (path: string) => path === "/api/team-map" ? { collaborations: [], queued: [], running: [] } : { environmentId: "fixture" }), showThreads: true, bots: [] as Bot[] }));
vi.mock("@/lib/thread-preferences", () => ({ useShowThreads: () => fixture.showThreads }));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, api: fixture.api, useStore: () => ({ state: { ...original.initialState, bots: fixture.bots }, dispatch: fixture.dispatch }) };
});
const { EdgeRow, TeamMapPage } = await import("./TeamMapPage");

const bot = (id: string, extra: Partial<Bot> = {}): Bot => ({
  id, threadId: `${id}-chat`, name: id, title: "", description: "", notifications: true, color: "green", unread: false,
  messages: [], modelSelection: { instanceId: "fake", model: "test" }, tasks: [{ threadId: `${id}-chat`, title: "Chat", createdAt: 1 }], ...extra,
});

function click(edge: Parameters<typeof EdgeRow>[0]["edge"]) {
  let tree: ReactNode;
  function Capture() { tree = EdgeRow({ edge, bots: fixture.bots }); return tree; }
  renderToStaticMarkup(createElement(Capture));
  (tree as ReactElement<{ onClick: () => void }>).props.onClick();
  return fixture.dispatch.mock.calls.map(([action]) => action);
}

beforeEach(() => {
  fixture.dispatch.mockClear();
  fixture.showThreads = true;
  fixture.bots = [bot("clive"), bot("ada", { threadId: "ada-old", mainThreadId: "ada-chat",
    tasks: [{ threadId: "ada-chat", title: "Chat", createdAt: 1 }, { threadId: "ada-old", title: "Report", createdAt: 2, unread: true }] })];
});

describe("a team map hand-off", () => {
  it("opens the bot it went to as its row would", () => {
    const edge = { sourceBotId: "clive", targetBotId: "ada", state: "connected" as const };
    expect(click(edge)).toEqual([{ type: "select", id: "ada" }]);
    fixture.dispatch.mockClear();
    fixture.showThreads = false;
    expect(click(edge)).toEqual([{ type: "switchTask", botId: "ada", threadId: "ada-chat" }]);
  });

  it("opens the thread doing the work, or the room it ran in", () => {
    fixture.showThreads = false;
    expect(click({ sourceBotId: "clive", targetBotId: "ada", state: "running", threadId: "ada-old" })).toEqual([
      { type: "select", id: "ada" },
      { type: "switchTask", botId: "ada", threadId: "ada-old" },
      { type: "revealThread", threadId: "ada-old" },
    ]);
    fixture.dispatch.mockClear();
    expect(click({ sourceBotId: "clive", targetBotId: "ada", state: "connected", groupId: "room" })).toEqual([{ type: "select", id: "room" }]);
  });
});


it("lists only visible department chiefs and the departments on the current map", () => {
  fixture.bots = [
    bot("Ada", { section: "Support", chiefOfStaff: true, managedSections: [" Legal ", "Legal", "Hidden"] }),
    bot("Jun", { section: "Legal" }),
    bot("Kai", { chiefOfStaff: true, reportsTo: "owner@example.test" }),
    bot("Noah", { chiefOfStaff: true, yourAccess: "none" }),
    bot("Sam", { chiefOfStaff: true, section: "Hidden", hidden: true }),
  ];
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(createElement(TeamMapPage));
  const list = container.querySelector("[data-department-chiefs]")!;
  expect(list.querySelector("summary")?.textContent).toBe("Department chiefs · 1");
  expect(list.querySelector("dt")?.textContent).toBe("Ada");
  expect(list.querySelector("dd")?.textContent).toBe("Support · Legal");
  expect(list.textContent).not.toMatch(/Sam|Kai|Hidden|owner|Noah/);
  fixture.bots = fixture.bots.filter((item) => item.id !== "Jun");
  container.innerHTML = renderToStaticMarkup(createElement(TeamMapPage));
  expect(container.querySelector("[data-department-chiefs] dd")?.textContent).toBe("Support");
});

it("keeps the bot canvas and VM settings without managed-cloud controls or inventory polling", async () => {
  fixture.api.mockClear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { headers: { "content-type": "application/json" } })));
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  try {
    flushSync(() => root.render(createElement(TeamMapPage)));
    await vi.waitFor(() => expect(fixture.api).toHaveBeenCalledWith("/api/team-map", undefined));
    expect(container.querySelector('[data-bot-id="clive"]')).not.toBeNull();
    expect(container.querySelector('[data-bot-id="ada"]')).not.toBeNull();
    expect(container.textContent).toContain("Private desktop");
    expect(container.textContent).not.toMatch(/Boat|Show computers|New cloud computer/);
    expect(fixture.api.mock.calls.map(([path]) => path).filter(path => /^\/api\/(team-computers|computers\/(boxes|frames|usage))/.test(path))).toEqual([]);
  } finally { root.unmount(); container.remove(); vi.unstubAllGlobals(); }
});
