import { afterEach, describe, expect, it, vi } from "vitest";

import { antigravityToolDeadline } from "../antigravity-tools.ts";
import { AcpToolDeadlines } from "./tool-deadlines.ts";

const read = { sessionUpdate: "tool_call", toolCallId: "native-1", title: "Running view_file", kind: "read", status: "in_progress", rawInput: { absolute_path: "/fixture/screenshot.png" } };
afterEach(() => vi.useRealTimers());

describe("native file read deadlines", () => {
  it("does not extend a running read's deadline for progress or other tools", async () => {
    vi.useFakeTimers();
    const expired = vi.fn(), watch = new AcpToolDeadlines(antigravityToolDeadline, expired);
    watch.update(read);
    await vi.advanceTimersByTimeAsync(20_000);
    watch.update({ ...read, sessionUpdate: "tool_call_update" });
    watch.update({ ...read, toolCallId: "other", title: "Running run_command", kind: "execute" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(expired).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("30 seconds"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it("starts on execution after permission, and clears terminal calls without their title", async () => {
    vi.useFakeTimers();
    const expired = vi.fn(), watch = new AcpToolDeadlines(antigravityToolDeadline, expired);
    watch.update({ ...read, status: "pending" });
    await vi.advanceTimersByTimeAsync(40_000);
    expect(expired).not.toHaveBeenCalled();
    watch.update({ ...read, sessionUpdate: "tool_call_update" });
    await vi.advanceTimersByTimeAsync(20_000);
    watch.update({ sessionUpdate: "tool_call_update", toolCallId: read.toolCallId, status: "completed" });
    await vi.advanceTimersByTimeAsync(40_000);
    expect(expired).not.toHaveBeenCalled();
  });

  it("retains announced read identity when execution starts with a status-only update", async () => {
    vi.useFakeTimers();
    const expired = vi.fn(), watch = new AcpToolDeadlines(antigravityToolDeadline, expired);
    watch.update({ ...read, status: "pending" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(expired).not.toHaveBeenCalled();
    watch.update({ sessionUpdate: "tool_call_update", toolCallId: read.toolCallId, status: "in_progress" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it("closes every pending deadline when a turn is stopped or settled", async () => {
    vi.useFakeTimers();
    const expired = vi.fn(), watch = new AcpToolDeadlines(antigravityToolDeadline, expired);
    watch.update(read);
    watch.update({ ...read, toolCallId: "native-2", title: "Running client_view_file" });
    watch.close();
    watch.update(read);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(expired).not.toHaveBeenCalled();
  });

  it("ignores MCP names, commands and non-read operations", () => {
    for (const update of [
      { ...read, title: "view_file" }, { ...read, title: "Running view_file extra" },
      { ...read, kind: "execute" }, { ...read, _meta: { is_mcp_tool_call: true } },
      { ...read, _meta: { mcp: { toolName: "view_file" } } },
    ]) expect(antigravityToolDeadline(update)).toBeNull();
    expect(antigravityToolDeadline(read)?.timeoutMs).toBe(30_000);
    expect(antigravityToolDeadline({ ...read, title: "Running client_view_file" })?.timeoutMs).toBe(30_000);
  });
});
