import { describe, expect, it } from "vitest";

import type { ApprovalMode } from "../../shared/approval-mode.ts";
import type { BotRecord } from "../store.ts";
import { createDelegatedLevel, type DelegatedLevelDeps, type Hop } from "./delegated-level.ts";

// Clive (a Chief) handed work to Ada, and Ada's turn hands work on: the chain is the hand-off nodes' parents.
function world(levels: Record<string, ApprovalMode>, nodes: Record<string, Hop>, guest = new Set<string>(), _outside = new Set<string>(),
  saved: Record<string, ApprovalMode> = {}, projected: Partial<BotRecord> = {}) {
  const bots: Record<string, Partial<BotRecord>> = {
    clive: { id: "clive", name: "Clive", chiefOfStaff: true }, ada: { id: "ada", name: "Ada" }, bea: { id: "bea", name: "Bea" }, ola: { id: "ola", name: "Ola" },
  };
  const patched: Array<{ botId: string; threadId: string; approvalMode?: ApprovalMode }> = [];
  const lines: string[] = [];
  const store = {
    bot: (id: string) => bots[id],
    projectBotForTask: (botId: string) => Object.keys(projected).length ? { ...bots[botId], ...projected } : undefined,
    taskByThread: (_botId: string, threadId: string) => saved[threadId] ? { approvalMode: saved[threadId] } : undefined,
    patchTask: (botId: string, threadId: string, patch: { approvalMode?: ApprovalMode }) => { patched.push({ botId, threadId, ...patch }); },
    appendMessage: (_threadId: string, message: { tool?: { name: string } }) => { lines.push(message.tool!.name); },
  } as unknown as DelegatedLevelDeps["store"];
  const level = (botId: string, threadId: string) => levels[`${botId}:${threadId}`] ?? levels[botId] ?? "ask";
  const delegated = createDelegatedLevel({
    store, node: id => nodes[id], sourceLevel: level, turnLevel: (bot, _peer, threadId) => bot.approvalMode ?? level(bot.id, threadId),
    driverKind: bot => bot.modelSelection?.instanceId ?? "claudeAgent", guestDriven: threadId => guest.has(threadId),
  });
  return { ...delegated, patched, lines, bot: (id: string) => bots[id] as BotRecord };
}

const chain: Record<string, Hop> = {
  root: { botId: "clive", threadId: "clive-chat" },
  "to-ada": { botId: "ada", threadId: "ada-work", parentId: "root" },
  "room-root": { botId: "clive", threadId: "room" },
  "room-ada": { botId: "ada", threadId: "room", parentId: "room-root" },
  loop: { botId: "ola", threadId: "ola-chat", parentId: "loop" },
};

describe("a Chief's level, every hop down", () => {
  it("switches the thread of a teammate's teammate to the Chief conversation's level, and an ordinary bot passes nothing", () => {
    const w = world({ "clive:clive-chat": "auto", ola: "full" }, chain);
    w.apply(w.bot("clive"), "clive-chat", "root", w.bot("ada"), "ada-work");
    w.apply(w.bot("ada"), "ada-work", "to-ada", w.bot("bea"), "bea-work");
    w.apply(w.bot("ola"), "ola-chat", "loop", w.bot("bea"), "bea-other");
    expect(w.patched).toEqual([
      { botId: "ada", threadId: "ada-work", approvalMode: "auto", autoApprove: false, alwaysAllow: [] },
      { botId: "bea", threadId: "bea-work", approvalMode: "auto", autoApprove: false, alwaysAllow: [] },
    ]);
    expect(w.lines).toEqual([
      "Approve for me — delegated by Clive, a Chief of Staff on Approve for me",
      "Approve for me — delegated by Ada, from Clive, a Chief of Staff on Approve for me",
    ]);
  });

  it("caps the Chief's delegated level at the engine of the receiving conversation", () => {
    const w = world({ "clive:clive-chat": "edits" }, chain, new Set(), new Set(), {}, {
      modelSelection: { instanceId: "codex", model: "gpt-5.5" },
    });
    w.apply(w.bot("clive"), "clive-chat", "root", w.bot("ada"), "ada-codex");
    w.apply(w.bot("clive"), "clive-chat", "root", w.bot("ada"), "ada-codex-new", true);
    expect(w.patched).toEqual([]);
    expect(w.lines).toEqual([]);
    const auto = world({ "clive:clive-chat": "auto" }, chain, new Set(), new Set(), {}, {
      modelSelection: { instanceId: "codex", model: "gpt-5.5" },
    });
    auto.apply(auto.bot("clive"), "clive-chat", "root", auto.bot("ada"), "ada-codex");
    expect(auto.patched).toMatchObject([{ approvalMode: "auto" }]);
  });

  it("measures a newly opened conversation against the recipient bot's approval settings", () => {
    const w = world({ "clive:clive-chat": "auto" }, chain, new Set(), new Set(), { "ada-new": "auto" }, {
      approvalMode: "full", modelSelection: { instanceId: "codex", model: "gpt-5.5" },
    });
    w.apply(w.bot("clive"), "clive-chat", "root", w.bot("ada"), "ada-new", true);
    expect(w.patched).toMatchObject([{ approvalMode: "auto" }]);
  });

  it("runs a room turn at the level its hand-off's chain brings down, and a guest's room at Ask", () => {
    const w = world({ "clive:room": "full" }, chain);
    expect(w.roomTurn(w.bot("bea"), "room", chain["room-ada"])).toBe("full");
    expect(w.roomTurn(w.bot("bea"), "room", undefined)).toBe("ask");
    expect(world({ "clive:room": "full" }, chain, new Set(["room"])).roomTurn(w.bot("bea"), "room", chain["room-ada"])).toBe("ask");
  });

  it("gives the runtime the Chief conversation's level only when the target runs at what the chain brought down", () => {
    const lifted = world({ "clive:room": "auto" }, chain);
    expect(lifted.levelOf({ botId: "bea", threadId: "room", groupId: "g" }, chain["room-ada"])).toEqual({ level: "auto", chief: "auto", driverKind: "claudeAgent" });
    // Already higher than the chain, or confined to Ask: the record says what runs, and no Chief level.
    expect(world({ "clive:room": "auto", bea: "full" }, chain).levelOf({ botId: "bea", threadId: "room", groupId: "g" }, chain["room-ada"]))
      .toEqual({ level: "full", driverKind: "claudeAgent" });
    expect(world({ "clive:room": "auto" }, chain, new Set(["room"])).levelOf({ botId: "bea", threadId: "room", groupId: "g" }, chain["room-ada"]))
      .toEqual({ level: "ask", driverKind: "claudeAgent" });
  });

  it("raises a thread a hand-off just opened from its bot's own level, announces it, and never lowers what it opened at", () => {
    const opened = (at: ApprovalMode) => {
      const w = world({ "clive:clive-chat": "auto" }, chain, new Set(), new Set(), { "ada-new": at });
      w.apply(w.bot("clive"), "clive-chat", "root", w.bot("ada"), "ada-new", true);
      return { patched: w.patched.map((patch) => patch.approvalMode), lines: w.lines };
    };
    const said = ["Approve for me — delegated by Clive, a Chief of Staff on Approve for me"];
    expect(opened("auto")).toEqual({ patched: ["auto"], lines: said });
    expect(opened("edits")).toEqual({ patched: ["auto"], lines: said });
    expect(opened("full")).toEqual({ patched: [], lines: [] });
  });
});
