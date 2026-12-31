import type { PrimaryState } from "../../shared/execution-policy.ts";

export type PrimaryObservation = "online" | "offline" | "unknown";

export function readPrimaryObservation(raw: string, deviceId: string): PrimaryObservation {
  try {
    const data = JSON.parse(raw);
    if (!deviceId || data?.BackendState !== "Running" || data.Self?.Online !== true ||
        data.Self.ID === deviceId || !data.Peer || (data.Health?.length ?? 0) > 0) return "unknown";
    const matches = Object.values(data.Peer).filter((peer: any) => peer?.ID === deviceId);
    if (matches.length !== 1) return "unknown";
    const peer = matches[0] as { Online?: boolean; Expired?: boolean };
    if (peer.Expired || typeof peer.Online !== "boolean") return "unknown";
    return peer.Online ? "online" : "offline";
  } catch {
    return "unknown";
  }
}

export class PrimaryPresence {
  private observed = -Infinity;
  private offlineSince?: number;
  private latest: PrimaryObservation = "unknown";
  private lastHeartbeat = -Infinity;
  private readonly freshMs: number;
  constructor(freshMs = 30_000) { this.freshMs = freshMs; }

  observe(state: PrimaryObservation, now: number) {
    if (state !== "offline" || now - this.observed > this.freshMs || now < this.observed) this.offlineSince = undefined;
    if (state === "offline") this.offlineSince ??= now;
    this.latest = state;
    this.observed = now;
  }

  reachable(now: number) {
    return this.latest === "online" && now >= this.observed && now - this.observed <= this.freshMs;
  }

  heartbeat(now: number) {
    this.lastHeartbeat = now;
    this.offlineSince = undefined;
  }

  state(now: number, disconnectMinutes: number): PrimaryState {
    if (now - this.lastHeartbeat <= this.freshMs) return "online";
    if (now < this.observed || now - this.observed > this.freshMs) return "unknown";
    if (this.latest === "online") return "online";
    return this.latest === "offline" && this.offlineSince !== undefined &&
      now - this.offlineSince >= disconnectMinutes * 60_000 ? "offline" : "unknown";
  }
}
