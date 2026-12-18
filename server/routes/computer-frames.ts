import type { MapComputer } from "../../shared/map-computer.ts";
import { mapComputerState, type ComputerFrames, type FrameMachine } from "../computer-frames.ts";
import { sectionKey, type BotRecord } from "../store.ts";
import { teamComputerOwner, type TeamComputerRecord } from "../team-computers.ts";
import { PASS, type RouteHandler } from "./table.ts";

/** Small enough for a wall of live screens; the bot's own turn frames stay full size. */
export const MAP_FRAME_WIDTH = 480;

type MapBot = Pick<BotRecord, "id" | "name" | "section" | "computer" | "cloudBackend" | "hidden">;

/** Auto bots of a team use its computer; a bot set to its own cloud computer, or one that already has one, gets its own. */
export function mapComputers(input: {
  bots: readonly MapBot[];
  teamComputers: readonly Pick<TeamComputerRecord, "id" | "name" | "section">[];
  machine(owner: string): FrameMachine | undefined;
  working(owner: string): boolean;
}): Omit<MapComputer, "frame">[] {
  const bots = input.bots.filter((bot) => !bot.hidden);
  const teams = input.teamComputers.filter((computer) => computer.section !== null);
  const sharedBy = (computer: (typeof teams)[number]) => bots.filter((bot) =>
    bot.computer === undefined && bot.cloudBackend !== "vps" && sectionKey(bot.section) === computer.section);
  const usesTeam = new Set(teams.flatMap((computer) => sharedBy(computer).map((bot) => bot.id)));
  const own = bots.filter((bot) => bot.cloudBackend !== "vps" && (bot.computer === "cloud" || (!usesTeam.has(bot.id) && input.machine(bot.id) !== undefined)));
  return [
    ...own.map((bot) => ({
      id: bot.id, kind: "bot" as const, name: bot.name, botIds: [bot.id],
      state: mapComputerState(input.machine(bot.id), input.working(bot.id)),
    })),
    ...teams.map((computer) => {
      const owner = teamComputerOwner(computer.id);
      return {
        id: owner, kind: "team" as const, name: computer.name, section: computer.section!, botIds: sharedBy(computer).map((bot) => bot.id),
        state: mapComputerState(input.machine(owner), input.working(owner)),
      };
    }),
  ];
}

export function parseHave(raw: string | null): Map<string, string> {
  const have = new Map<string, string>();
  for (const entry of (raw ?? "").split(",").slice(0, 500)) {
    const at = entry.lastIndexOf(":");
    if (at > 0) have.set(entry.slice(0, at), entry.slice(at + 1));
  }
  return have;
}

/** Map frames go to anyone without that version; a turn frame only to a caller with no frame yet, since the event stream carries the rest. */
export function frameForCaller(frame: NonNullable<ReturnType<ComputerFrames["frame"]>>, held: string | undefined): NonNullable<MapComputer["frame"]> {
  const send = held === undefined || (frame.source === "map" && held !== frame.version);
  return { version: frame.version, at: frame.at, mime: frame.mime, source: frame.source, ...(send ? { data: frame.data } : {}) };
}

export function createComputerFramesRoutes(): RouteHandler {
  return async ({ res, path, method, json }) => {
    if (method !== "GET" || path !== "/api/computers/frames") return PASS;
    res.setHeader("cache-control", "private, no-store");
    return json(res, 410, { error: "Boat is unavailable in OpenBot" });
  };
}
