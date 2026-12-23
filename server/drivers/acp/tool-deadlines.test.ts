import { afterEach, describe, expect, it, vi } from "vitest";

import { antigravityToolDeadline } from "../antigravity-tools.ts";
import { AcpToolDeadlines } from "./tool-deadlines.ts";

const read = { sessionUpdate: "tool_call", toolCallId: "native-1", title: "Running view_file", kind: "read", status: "in_progress", rawInput: { absolute_path: "/fixture/screenshot.png" } };
afterEach(() => vi.useRealTimers());

describe("native file read deadlines", () => {
  it("keeps parallel work alive when a Markdown read lacks a terminal update", async () => {
    vi.useFakeTimers();
    const expired = vi.fn(), watch = new AcpToolDeadlines(antigravityToolDeadline, expired);
    watch.update({ ...read, rawInput: { absolute_path: "/fixture/result.md" } });
    let previous = 0;
    for (const offset of [843, 3364, 8745, 10648, 11948, 21346]) {
      await vi.advanceTimersByTimeAsync(offset - previous);
      watch.update({ sessionUpdate: "tool_call_update", toolCallId: String(offset), status: "completed" });
      previous = offset;
    }
    await vi.advanceTimersByTimeAsync(30005 - previous);
    expect(expired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(51345 - 30005);
    expect(expired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(expired).toHaveBeenCalledExactlyOnceWith(expect.not.stringMatching(/image|screenshot/i));
  });

  it("ignores duplicate starts, failures, thoughts and whitespace when judging a stalled read", async () => {
    vi.useFakeTimers();
    const expired = vi.fn(), watch = new AcpToolDeadlines(antigravityToolDeadline, expired);
    watch.update(read);
    await vi.advanceTimersByTimeAsync(20_000);
    watch.update({ ...read, sessionUpdate: "tool_call_update" });
    watch.update({ ...read, toolCallId: "other", title: "Running run_command", kind: "execute" });
    watch.update({ sessionUpdate: "tool_call_update", toolCallId: "other", status: "failed" });
    watch.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "waiting" } });
    watch.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: " " } });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(expired).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("30 seconds"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it("allows other results and reply text to arrive, then stops after 30 seconds without progress", async () => {
    vi.useFakeTimers();
    const expired = vi.fn(), watch = new AcpToolDeadlines(antigravityToolDeadline, expired);
    watch.update(read);
    await vi.advanceTimersByTimeAsync(25_000);
    watch.update({ sessionUpdate: "tool_call_update", toolCallId: "web", status: "completed" });
    await vi.advanceTimersByTimeAsync(25_000);
    watch.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Here are the results" } });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(expired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(expired).toHaveBeenCalledOnce();
  });

  it("keeps deadlines absolute when the provider has not opted into activity tracking", async () => {
    vi.useFakeTimers();
    const expired = vi.fn(), watch = new AcpToolDeadlines(() => ({ timeoutMs: 30_000, message: "timeout" }), expired);
    watch.update(read);
    await vi.advanceTimersByTimeAsync(25_000);
    watch.update({ sessionUpdate: "tool_call_update", toolCallId: "web", status: "completed" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(expired).toHaveBeenCalledOnce();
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
