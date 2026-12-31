import { describe, expect, it, vi } from "vitest";
import { createShutdownExit } from "./shutdown-exit.ts";

describe("shutdown persistence and lease ordering", () => {
  it("keeps the lease until the bounded event-log flush and session persistence complete", async () => {
    let finish!: (value: boolean) => void;
    const flush = new Promise<boolean>(resolve => { finish = resolve; });
    const order: string[] = [], exit = vi.fn((code: number) => { order.push(`exit:${code}`); });
    const stop = createShutdownExit({ flushWithin: vi.fn(() => flush), closeSessions: () => { order.push("sessions"); },
      closeMessages: () => { order.push("messages"); }, disposeOAuth: () => { order.push("oauth"); },
      releaseLease: () => { order.push("lease"); }, restart: () => false, restartCode: 42, exit });
    stop(0);
    expect(order).toEqual([]);
    finish(true); await vi.waitFor(() => expect(exit).toHaveBeenCalled());
    expect(order).toEqual(["sessions", "messages", "oauth", "lease", "exit:0"]);
  });

  it("preserves the failure exit code if session persistence fails during a requested restart", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {}), exit = vi.fn(), releaseLease = vi.fn();
    try {
      createShutdownExit({ flushWithin: async () => true, closeSessions: () => { throw new Error("disk full"); },
        closeMessages: () => {}, disposeOAuth: () => {}, releaseLease, restart: () => true, restartCode: 42, exit })(0);
      await vi.waitFor(() => expect(exit).toHaveBeenCalledExactlyOnceWith(1));
      expect(releaseLease).toHaveBeenCalledTimes(1);
    } finally { error.mockRestore(); }
  });

  it("continues bounded shutdown when the event log reports an incomplete flush", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {}), exit = vi.fn();
    try {
      createShutdownExit({ flushWithin: async () => false, closeSessions: () => {}, closeMessages: () => {},
        disposeOAuth: () => {}, releaseLease: () => {}, restart: () => true, restartCode: 42, exit })(0);
      await vi.waitFor(() => expect(exit).toHaveBeenCalledExactlyOnceWith(42));
      expect(error).toHaveBeenCalledTimes(1);
    } finally { error.mockRestore(); }
  });
});
