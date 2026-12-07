import { describe, expect, it, vi } from "vitest";
import { TurnResources } from "../turn-resources.ts";
import { createNativeDesktopAdmission, personHoldsDesktopSeat } from "./native-browser-admission.ts";
import { ComputerControl } from "../computer-control.ts";

const context = { botId: "bot", session: "session", threadId: "thread", dataDir: "/fixture" };
function fixture() {
  const resources = new TurnResources(), generations = new Map([["thread", "generation"]]);
  const owner = { threadId: "thread", generation: "generation" }, resource = "computer:vm:bot-fixture";
  const state = { held: false, controls: false, busy: false, bound: undefined as string | undefined, audience: "team" as "team" | "member:other" };
  const admission = createNativeDesktopAdmission({ resources, generations, audienceOf: () => state.audience, resource: () => resource, humanHeld: () => state.held, humanControls: () => state.controls, busy: () => state.busy, boundComputer: () => state.bound, bind: async (caller, key) => { if (!resources.claim(key, caller)) throw new Error("blocked"); state.bound = key; } });
  return { admission, resources, generations, state, owner, resource };
}

describe("native desktop admission", () => {
  it("admits only a captured actual human hold for read-only export without granting automation or free-seat egress", () => {
    const value = fixture(); value.state.held = true;
    expect(() => value.admission.guestExportCurrent(context)).toThrow("held");
    value.state.controls = true; value.admission.guestExportCurrent(context);
    expect(() => value.admission.guestCurrent(context)).toThrow("held");
    expect(value.resources.holder(value.resource)).toBeUndefined();
    value.resources.claim(value.resource, { threadId: "foreign", generation: "foreign" });
    expect(() => value.admission.guestExportCurrent(context)).toThrow("Another turn");
    value.admission.closeAll();
  });

  it("refuses background egress on a free desktop and requires a live bound turn or held operation", async () => {
    const value = fixture();
    expect(() => value.admission.guestEgressCurrent(context)).toThrow("no current turn");
    value.resources.claim("browser:session", value.owner);
    expect(() => value.admission.guestEgressCurrent(context)).toThrow("no current turn");
    await value.admission.guestAdmit(context, () => {});
    value.admission.guestEgressCurrent(context);
    expect(() => value.admission.guestEgressCurrent({ ...context, threadId: "another-actor" })).toThrow("no current turn");
    value.generations.delete(context.threadId);
    expect(() => value.admission.guestEgressCurrent(context)).toThrow("no longer current");
    value.admission.closeAll();
  });

  it("retains an actual human control reservation across completed operations, then revokes egress and releases it", async () => {
    vi.useFakeTimers();
    const value = fixture();
    try {
      const release = await value.admission.guestAdmit(context, () => {});
      value.state.controls = true; release?.();
      expect(value.resources.claim(value.resource, { threadId: "other", generation: "other" })).toBe(false);
      value.admission.guestEgressCurrent(context);
      value.state.controls = false;
      expect(() => value.admission.guestEgressCurrent(context)).toThrow("no current turn");
      await vi.advanceTimersByTimeAsync(1000);
      expect(value.resources.holder(value.resource)).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    } finally { value.admission.closeAll(); vi.useRealTimers(); }
  });

  it("keeps a shared profile's human hold for a current member and releases all owned reservations on shutdown", async () => {
    const value = fixture(), profile = { profileId: "work", partitionId: "work" };
    const first = await value.admission.guestAdmit({ ...context, profile }, () => {});
    value.state.controls = true; first?.();
    const second = await value.admission.guestAdmit({ ...context, profile, botId: "surviving-member", threadId: "other" }, () => {});
    value.admission.guestEgressCurrent({ ...context, profile, botId: "surviving-member", threadId: "other" });
    value.admission.closeAll();
    expect(value.resources.holder(value.resource)).toBeUndefined();
    const replacement = { threadId: "replacement", generation: "replacement" };
    value.resources.claim(value.resource, replacement); second?.();
    expect(value.resources.owns(value.resource, replacement)).toBe(true);
    expect(() => value.admission.guestEgressCurrent(context)).toThrow("stopped");
  });

  it("preserves both shared desktop control aliases and leaves other seats independent", () => {
    const controls = new ComputerControl();
    controls.take("desktop:local/shared");
    expect(personHoldsDesktopSeat(controls, "shared", "computer:vm:shared")).toBe(true);
    expect(personHoldsDesktopSeat(controls, "shared", "computer:vm:other")).toBe(false);
    controls.release("desktop:local/shared"); controls.take("computer:vm:shared");
    expect(personHoldsDesktopSeat(controls, "shared", "computer:vm:shared")).toBe(true);
  });
  it("acquires the actual bot turn's desktop and revalidates later ownership", async () => {
    const value = fixture(); value.resources.claim("browser:session", value.owner);
    await value.admission.guestAdmit(context, () => {});
    expect(value.resources.owns(value.resource, value.owner)).toBe(true);
    value.admission.guestCurrent(context);
    value.resources.release(value.owner);
    value.resources.claim(value.resource, { threadId: "other", generation: "other" });
    expect(() => value.admission.guestCurrent(context)).toThrow(/Another turn/);
  });
  it("reserves an idle viewer's launch without minting a browser turn capability", async () => {
    const value = fixture();
    const release = await value.admission.guestAdmit(context, () => {});
    expect(value.resources.holder("browser:session")).toBeUndefined();
    expect(value.resources.claim(value.resource, { threadId: "other", generation: "other" })).toBe(false);
    value.admission.guestCurrent(context);
    release?.(); release?.();
    expect(value.resources.holder(value.resource)).toBeUndefined();
    value.state.held = true;
    expect(() => value.admission.guestCurrent(context)).toThrow(/held/);
  });
  it.each(["human", "lifecycle", "audience", "different-computer", "stale-turn"])("refuses %s before claiming a desktop", async (kind) => {
    const value = fixture(); value.resources.claim("browser:session", value.owner);
    if (kind === "human") value.state.held = true;
    if (kind === "lifecycle") value.state.busy = true;
    if (kind === "audience") value.state.audience = "member:other";
    if (kind === "different-computer") value.state.bound = "computer:host";
    if (kind === "stale-turn") value.generations.delete(value.owner.threadId);
    await expect(value.admission.guestAdmit(context, () => {})).rejects.toThrow();
    expect(value.resources.holder(value.resource)).toBeUndefined();
  });
  it("rejects cancellation while acquisition awaited and cannot reuse a replaced owner", async () => {
    const value = fixture(); value.resources.claim("browser:session", value.owner);
    let calls = 0;
    await expect(value.admission.guestAdmit(context, () => { if (++calls > 1) throw new Error("cancelled"); })).rejects.toThrow(/cancelled/);
    value.resources.release(value.owner);
    value.resources.claim("browser:session", { threadId: "thread", generation: "new" });
    expect(() => value.admission.guestCurrent(context)).toThrow(/no longer current/);
  });
  it("releases only its own idle reservation after cancellation or audience revocation", async () => {
    const value = fixture();
    let calls = 0;
    await expect(value.admission.guestAdmit(context, () => { if (++calls > 1) throw new Error("cancelled"); })).rejects.toThrow(/cancelled/);
    expect(value.resources.holder(value.resource)).toBeUndefined();
    const release = await value.admission.guestAdmit(context, () => {});
    value.state.audience = "member:other";
    expect(() => value.admission.guestCurrent(context)).toThrow(/audience/);
    release?.();
    const next = { threadId: "other", generation: "other" };
    expect(value.resources.claim(value.resource, next)).toBe(true);
    release?.();
    expect(value.resources.owns(value.resource, next)).toBe(true);
  });
  it("does not let an idle viewer jump ahead of a waiting computer turn", async () => {
    const value = fixture(), waiting = { threadId: "other", generation: "other" };
    value.resources.startWaiting(value.resource, waiting);
    await expect(value.admission.guestAdmit(context, () => {})).rejects.toThrow(/waiting/);
    expect(value.resources.holder(value.resource)).toBeUndefined();
    expect(value.resources.waiting(value.resource)).toEqual([waiting]);
  });
  it("keeps a shared idle reservation until the last protected operation settles", async () => {
    const value = fixture(), other = { threadId: "other", generation: "other" };
    const first = await value.admission.guestAdmit(context, () => {});
    const second = await value.admission.guestAdmit(context, () => {});
    first?.(); first?.();
    expect(value.resources.claim(value.resource, other)).toBe(false);
    value.admission.guestCurrent(context);
    second?.();
    expect(value.resources.claim(value.resource, other)).toBe(true);
    second?.();
    expect(value.resources.owns(value.resource, other)).toBe(true);
  });
  it("cannot join another conversation's idle reservation on a reused session", async () => {
    const value = fixture();
    const release = await value.admission.guestAdmit(context, () => {});
    await expect(value.admission.guestAdmit({ ...context, threadId: "other" }, () => {})).rejects.toThrow(/reservation changed/);
    expect(value.resources.holder(value.resource)?.threadId).toBe(context.threadId);
    release?.();
    expect(value.resources.holder(value.resource)).toBeUndefined();
  });
  it("refuses use after a reservation is revoked and cannot release its replacement", async () => {
    const value = fixture();
    const release = await value.admission.guestAdmit(context, () => {});
    value.resources.release(value.resources.holder(value.resource)!);
    const replacement = { threadId: "other", generation: "other" };
    expect(value.resources.claim(value.resource, replacement)).toBe(true);
    expect(() => value.admission.guestCurrent(context)).toThrow(/reservation is no longer held/);
    release?.();
    expect(value.resources.owns(value.resource, replacement)).toBe(true);
  });
});
