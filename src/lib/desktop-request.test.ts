import { afterEach, describe, expect, it, vi } from "vitest";
import { desktopRequest } from "./desktop-request";

afterEach(() => vi.useRealTimers());

describe("bounded desktop requests", () => {
  it("settles and aborts a stalled transport even when it ignores cancellation", async () => {
    vi.useFakeTimers();
    let signal!: AbortSignal;
    const result = desktopRequest(current => { signal = current; return new Promise(() => {}); }, new AbortController().signal, 1000);
    const rejected = expect(result).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(1000);
    await rejected;
    expect(signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels immediately and clears its deadline", async () => {
    vi.useFakeTimers();
    const parent = new AbortController();
    const result = desktopRequest(() => new Promise(() => {}), parent.signal, 1000);
    parent.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores a late response after its deadline", async () => {
    vi.useFakeTimers();
    let finish!: (value: string) => void;
    const receive = vi.fn();
    const result = desktopRequest(() => new Promise<string>(resolve => { finish = resolve; }), new AbortController().signal, 1000).then(receive, () => {});
    await vi.advanceTimersByTimeAsync(1000);
    finish("stale pixels"); await result;
    expect(receive).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
