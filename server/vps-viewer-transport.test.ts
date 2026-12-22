import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { VpsViewerTransport, viewerEnvironment } from "./vps-viewer-transport.ts";

afterEach(() => { vi.useRealTimers(); });

it("preserves ProgramData for Windows OpenSSH on standby and direct retries without copying other settings", () => {
  const host = {
    USERPROFILE: "profile", SystemRoot: "windows", ProgramData: "system-data",
    Path: "original", OPENAI_API_KEY: "private", DOCKER_HOST: "other", DOCKER_CONTEXT: "other",
  };
  const env = viewerEnvironment("trusted", "win32", host);
  const { transport, spawn } = fixture();
  transport.prepare("alias:id", [], env);
  transport.connect("alias:id", [], env, () => {});
  transport.connect("alias:id", [], env, () => {});
  expect(spawn).toHaveBeenCalledTimes(2);
  for (const [, , childEnv] of spawn.mock.calls) {
    expect(childEnv).toEqual({ USERPROFILE: "profile", SystemRoot: "windows", ProgramData: "system-data", PATH: "trusted" });
  }
  expect(viewerEnvironment("trusted", "linux", host)).toEqual({ PATH: "trusted" });
  expect(host.Path).toBe("original");
});

function fixture() {
  const spawn = vi.fn((_command: string, _args: string[], _env: NodeJS.ProcessEnv, current: () => void) => {
    current();
    return { stream: new PassThrough(), close: vi.fn(async () => {}) };
  });
  return { spawn, transport: new VpsViewerTransport(spawn) };
}

it("keeps one standby stream and only starts the viewer after checking ownership", () => {
  const { spawn, transport } = fixture();
  transport.prepare("alias:id", ["exec", "id"], {});
  transport.prepare("alias:id", ["exec", "id"], {});
  expect(spawn).toHaveBeenCalledTimes(1);
  const pending = spawn.mock.results[0]!.value;
  expect(() => transport.connect("alias:id", [], {}, () => { throw new Error("stale"); })).toThrow("stale");
  expect(pending.stream.readableLength).toBe(0);
  const guard = vi.fn();
  const live = transport.connect("alias:id", [], {}, guard);
  expect(live).toBe(pending);
  expect(live.stream.read().toString()).toBe("start\n");
  spawn.mock.calls[0]![3]();
  expect(guard).toHaveBeenCalledTimes(2);
  transport.discard();
  expect(pending.close).not.toHaveBeenCalled();
});

it("never reuses a standby for another guest and closes it on expiration or invalidation", () => {
  vi.useFakeTimers();
  const { spawn, transport } = fixture();
  transport.prepare("alias:id", ["exec", "id"], {});
  const first = spawn.mock.results[0]!.value;
  expect(transport.connect("alias:new", ["exec", "new"], {}, () => {})).not.toBe(first);
  expect(first.stream.readableLength).toBe(0);
  vi.advanceTimersByTime(45_000);
  expect(first.close).toHaveBeenCalledOnce();
  transport.prepare("another:id", [], {});
  transport.discard("alias");
  const second = spawn.mock.results.at(-1)!.value;
  expect(second.close).not.toHaveBeenCalled();
  transport.discard("another");
  expect(second.close).toHaveBeenCalledOnce();
});
