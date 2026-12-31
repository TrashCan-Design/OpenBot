import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os, { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_EXECUTION_POLICY, type PrimaryState } from "../../shared/execution-policy.ts";
import { ExecutionAdmission } from "../execution/admission.ts";
import { ExecutionStore } from "../execution/job-store.ts";
import { AgyClient, type AgyDelivery, type AgyHooks, type AgyRef, type AgyTask } from "./client.ts";
import { messageMaterial, messageTask, textInput } from "./inputs.ts";
import { AgyJobNotFound, AgyTransport } from "./transport.ts";
import { digest, prepare, receipt } from "./wire.ts";

const task: AgyTask = { id: "fixture-42", generation: 7, instructions: "Perform the approved task." };
const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0xff, 0, 25, 72, 13]);
const sha256 = createHash("sha256").update(bytes).digest("hex");
const files: AgyTask = {
  ...task,
  inputs: [{
    id: "source", path: "project/image.bin", size: bytes.length, sha256,
    mediaType: "application/octet-stream", sourceRevision: "a", access: "read",
    async *open() { yield bytes; },
  }],
  outputs: [{ id: "target", path: "result.bin" }],
};
let store: ExecutionStore;
let admission: ExecutionAdmission;
let primary: PrimaryState;
let ref: AgyRef;
let hooks: AgyHooks;
const answer = { text: "finished", outputs: [] };
const confirmed = async (_result: AgyDelivery) => "confirmed" as const;

beforeEach(() => {
  vi.stubEnv("OPENBOT_AGY_URL", "http://100.64.42.100:8798");
  store = new ExecutionStore(":memory:");
  primary = "offline";
  admission = new ExecutionAdmission(store, () => primary);
  admission.update(1, { ...DEFAULT_EXECUTION_POLICY, agyEnabled: true });
  hooks = {
    allowed: () => true,
    reserve: async saved => { ref = saved; },
    deliver: vi.fn(confirmed),
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  store.close();
});

function record(status: string, revision: number, extra: object = {}) {
  return {
    version: 1, job_id: ref.id, generation: ref.generation, digest: ref.digest,
    status, revision, acknowledged: false, ...extra,
  };
}
function staged() { return record("staged", 1, { challenge: "1".repeat(64) }); }
function completed() { return record("completed", 3, { result: answer, result_digest: digest(answer) }); }

it("retains only valid terminal AGY counters without changing delivery or adding cached tokens twice", () => {
  ref = prepare(task, DEFAULT_EXECUTION_POLICY).ref;
  const counts = { input_tokens: 120, output_tokens: 17, cache_read_tokens: 90, thinking_tokens: 12, total_tokens: 137 };
  expect(receipt(ref, { ...completed(), usage: { ...counts, prompt: "private" } }).usage).toEqual(counts);
  expect(receipt(ref, { ...staged(), usage: counts }).usage).toBeUndefined();
  for (const input_tokens of [-1, 1.5, 2 ** 53, "120"]) {
    const parsed = receipt(ref, { ...completed(), usage: { ...counts, input_tokens } });
    expect(parsed.usage).toBeUndefined();
    expect(parsed.result).toEqual(answer);
  }
});

it("accepts only a private literal tailnet endpoint supplied by the service", () => {
  for (const target of [
    "http://127.0.0.1:8798", "http://100.128.1.1:8798", "http://100.70.999.1:8798", "http://100.070.0.1:8798",
    "http://100.64.1.1:8798/jobs", "http://100.64.1.1:8798?token=foo", "http://a@100.64.1.1:8798", "https://example.org",
    "http://[::1]:8798", "http://[fd7a:115c:a1e1::1]:123", "http://100.64.1.1:99999",
  ]) {
    vi.stubEnv("OPENBOT_AGY_URL", target);
    expect(() => new AgyClient(admission)).toThrow();
  }
  vi.stubEnv("OPENBOT_AGY_URL", "http://[fd7a:115c:a1e0::1]:8798");
  expect(() => new AgyClient(admission)).not.toThrow();
});

it("validates the complete manifest, path containment, limits and output grant", () => {
  const input = files.inputs![0];
  for (const path of ["../test", "/file", "a/..", "./file", "C:\\data", "file\u0000", "x//test", "x".repeat(256)]) {
    expect(() => prepare({ ...files, inputs: [{ ...input, path }] }, DEFAULT_EXECUTION_POLICY)).toThrow();
  }
  for (const name of ["project", "project/image.bin", "project/image.bin/x"]) {
    expect(() => prepare({ ...files, inputs: [input, { ...input, id: "b", path: name }] }, DEFAULT_EXECUTION_POLICY)).toThrow();
  }
  expect(() => prepare({ ...files, inputs: [{ ...input, size: 105_000_000 }] }, DEFAULT_EXECUTION_POLICY)).toThrow();
  expect(() => prepare({ ...files, outputs: [{ id: input.id, path: "same" }] }, DEFAULT_EXECUTION_POLICY)).toThrow();
  ref = prepare(files, DEFAULT_EXECUTION_POLICY).ref;
  for (const item of [
    { id: "target", path: "../file" }, { id: "other", path: "result.bin" },
  ]) {
    const result = { text: "finished", outputs: [{ ...item, size: bytes.length, sha256 }] };
    expect(() => receipt(ref, record("completed", 3, { result, result_digest: digest(result) }))).toThrow();
  }
  expect(() => receipt(ref, completed())).toThrow();
  expect(() => receipt(ref, record("completed", 3, { result: answer, result_digest: "0".repeat(64) }))).toThrow();
  expect(() => receipt(ref, record("running", 2, { generation: 8 }))).toThrow();
  expect(() => receipt(ref, record("running", 2), 3)).toThrow();
});

it("does not transfer changed bytes, revoked grants or unconfigured laptop state", async () => {
  const send = vi.spyOn(AgyTransport.prototype, "json");
  const changed = { ...files.inputs![0], sha256: "0".repeat(64) };
  const client = new AgyClient(admission);
  expect((await client.run({ ...files, inputs: [changed] }, hooks)).status).toBe("failed");
  expect((await client.run({ ...task, id: "x" }, { ...hooks, allowed: () => false })).status).toBe("failed");
  primary = "unconfigured";
  expect((await client.run({ ...task, id: "y" }, hooks)).status).toBe("failed");
  expect(send).not.toHaveBeenCalled();
});

it.each([true, false])("requires a matching cancellation receipt after an interrupted upload, match=%s", async match => {
  const ctrl = new AbortController();
  const actions: string[] = [];
  const send = vi.spyOn(AgyTransport.prototype, "json").mockImplementation(async (path, body, guard) => {
    guard?.();
    actions.push(path);
    if (typeof body === "object") {
      ctrl.abort();
      throw new Error("upload disconnected");
    }
    if (body === undefined) throw new AgyJobNotFound();
    return record("cancelled", 2, match ? {} : { generation: ref.generation + 1 });
  });
  const result = await new AgyClient(admission).run(files, hooks, ctrl.signal);
  expect(actions).toEqual(["/jobs", "/jobs/fixture-42", "/jobs"]);
  expect(JSON.parse(send.mock.calls[2]![1] as string)).toEqual({
    op: "withdraw", version: 1, job_id: ref.id, digest: ref.digest, generation: ref.generation, expires_at_ms: ref.expires,
  });
  expect(result.status).toBe(match ? "cancelled" : "uncertain");
  expect(store.state(task.id)).toBe(result.status);
  expect(hooks.deliver).not.toHaveBeenCalled();
});

it("does not withdraw a missing receipt after launch intent", async () => {
  const send = vi.spyOn(AgyTransport.prototype, "json").mockRejectedValue(new AgyJobNotFound());
  ref = prepare(files, DEFAULT_EXECUTION_POLICY).ref;
  expect((await new AgyClient(admission).cancel(ref)).status).toBe("uncertain");
  expect(send).toHaveBeenCalledOnce();
});

it("withdraws the staged job if the laptop comes back before launch", async () => {
  const send = vi.spyOn(AgyTransport.prototype, "json").mockImplementation(async (path, _body, guard) => {
    if (path.endsWith("/cancel")) return record("cancelled", 2);
    guard?.();
    primary = "online";
    return staged();
  });
  expect((await new AgyClient(admission).run(task, hooks)).status).toBe("cancelled");
  expect(send.mock.calls.at(-1)?.[0]).toBe("/jobs/fixture-42/cancel");
  expect(store.state(task.id)).toBe("cancelled");
});

it("reports a failed receipt commit even if staging already returned a terminal status", async () => {
  vi.spyOn(AgyTransport.prototype, "json").mockImplementation(async (_path, _body, guard) => {
    guard?.();
    return record("expired", 2);
  });
  hooks.beforeRelease = async () => { throw new Error("storage unavailable"); };
  expect((await new AgyClient(admission).run(task, hooks)).status).toBe("uncertain");
  expect(store.state(task.id)).toBe("uncertain");
});

it("withdraws a rotated challenge after the create response was lost", async () => {
  const actions: string[] = [];
  vi.spyOn(AgyTransport.prototype, "json").mockImplementation(async (path, body, guard) => {
    guard?.();
    if (path === "/jobs") {
      actions.push(JSON.parse(body as string).op);
      throw new Error("response lost");
    }
    if (path.endsWith("/cancel")) {
      actions.push("cancel");
      return record("cancelled", 3);
    }
    actions.push("query");
    return record("staged", 2, { challenge: "2".repeat(64) });
  });
  expect((await new AgyClient(admission).run(task, hooks)).status).toBe("cancelled");
  expect(actions).toEqual(["create", "query", "query", "cancel"]);
});

it("uses one launch, recovers its lost reply and ACKs only after durable delivery", async () => {
  const actions: string[] = [];
  const send = vi.spyOn(AgyTransport.prototype, "json").mockImplementation(async (path, body, guard) => {
    guard?.();
    if (path !== "/jobs") { actions.push("query"); return completed(); }
    const payload = JSON.parse(body as string);
    actions.push(payload.op);
    if (payload.op === "create") return staged();
    if (payload.op === "launch") throw new Error("response lost");
    return record("completed", 4, { acknowledged: true, result_digest: digest(answer) });
  });
  hooks.deliver = async result => { actions.push("deliver"); return confirmed(result); };
  const done = await new AgyClient(admission).run({ ...task, routine: { timeoutMinutes: 17 } }, hooks);
  expect(done).toMatchObject({ status: "completed", acknowledged: true });
  expect(actions).toEqual(["create", "launch", "query", "deliver", "ack"]);
  expect(JSON.parse(send.mock.calls[0][1] as string)).toMatchObject({ timeout_ms: 17 * 60_000 });
  expect(JSON.parse(send.mock.calls[3][1] as string)).toMatchObject({ revision: 3, result_digest: digest(answer) });
  expect(store.state(task.id)).toBe("completed");
});

it("holds the execution reservation after an ambiguous launch and does not expose transport errors", async () => {
  vi.spyOn(AgyTransport.prototype, "json").mockImplementation(async (_path, body, guard) => {
    guard?.();
    if (body && JSON.parse(body as string).op === "create") return staged();
    throw new Error("private response");
  });
  const result = await new AgyClient(admission).run(task, hooks);
  expect(result).toEqual({ status: "uncertain", code: "reconciliation_required" });
  expect(admission.status().uncertain).toEqual([task.id]);
  expect(hooks.deliver).not.toHaveBeenCalled();
});

it("cancels an active job before releasing the reservation", async () => {
  const ctrl = new AbortController();
  vi.spyOn(AgyTransport.prototype, "json").mockImplementation(async (path, body, guard) => {
    guard?.();
    if (path.endsWith("/cancel")) return record("stopping", 3);
    if (!body) {
      expect(admission.status().active).toBe(true);
      return record("cancelled", 4);
    }
    if (JSON.parse(body as string).op === "create") return staged();
    ctrl.abort();
    return record("running", 2);
  });
  expect((await new AgyClient(admission).run(task, hooks, ctrl.signal)).status).toBe("cancelled");
  expect(admission.status().active).toBe(false);
});

it("retains verified cancellation when the immediate stop response is lost", async () => {
  const ctrl = new AbortController();
  const actions: string[] = [];
  vi.spyOn(AgyTransport.prototype, "json").mockImplementation(async (path, body, guard) => {
    guard?.();
    if (path.endsWith("/cancel")) {
      actions.push("cancel");
      throw new Error("response lost");
    }
    if (!body) {
      actions.push("query");
      return record("cancelled", 4);
    }
    const { op } = JSON.parse(body as string);
    actions.push(op);
    if (op === "create") return staged();
    ctrl.abort();
    return record("running", 2);
  });
  expect((await new AgyClient(admission).run(task, hooks, ctrl.signal)).status).toBe("cancelled");
  expect(store.state(task.id)).toBe("cancelled");
  expect(actions).toEqual(["create", "launch", "cancel", "query"]);
});

it("preserves an unverified result for recovery with the worker disabled", async () => {
  const usage = { input_tokens: 87, output_tokens: 15 };
  const send = vi.spyOn(AgyTransport.prototype, "json").mockImplementation(async (path, body, guard) => {
    guard?.();
    if (path === "/jobs" && JSON.parse(body as string).op === "create") return staged();
    if (path === "/jobs" && JSON.parse(body as string).op === "ack") return record("completed", 4, { acknowledged: true, result_digest: digest(answer) });
    return { ...completed(), usage };
  });
  const client = new AgyClient(admission);
  const result = await client.run(task, { ...hooks, deliver: async () => "uncertain" });
  expect(result.usage).toEqual(usage);
  expect(result.status).toBe("uncertain");
  expect(send).toHaveBeenCalledTimes(2);
  admission.update(2, { ...DEFAULT_EXECUTION_POLICY, agyEnabled: false });
  expect(await client.recover(ref, hooks)).toMatchObject({ acknowledged: true, usage });
  expect(hooks.deliver).toHaveBeenCalledOnce();
  expect(store.state(task.id)).toBe("uncertain");
});

it("keeps expired content unresolved until the exact reconciliation is acknowledged", async () => {
  ref = prepare(task, DEFAULT_EXECUTION_POLICY).ref;
  const client = new AgyClient(admission);
  const expired = record("completed", 4, { result_digest: digest(answer) });
  const accepted = { ...expired, revision: 5, acknowledged: true, reconciled: true };
  const send = vi.spyOn(AgyTransport.prototype, "json");
  for (const mismatch of [
    { acknowledged: false }, { reconciled: undefined }, { digest: "a".repeat(64) },
    { result_digest: "b".repeat(64) }, { status: "partial" }, { revision: 4 }, { revision: 6 },
  ]) {
    send.mockResolvedValueOnce(expired).mockResolvedValueOnce({ ...accepted, ...mismatch });
    expect((await client.recover(ref, { ...hooks, delivered: () => true }, 3)).status).toBe("uncertain");
  }
  expect(hooks.deliver).not.toHaveBeenCalled();
});

it.runIf(process.platform === "linux")("refuses an overexposed token before opening a socket", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-token-"));
  try {
    const key = join(dir, "key");
    writeFileSync(key, "synthetic-job-service-fixture-token-1");
    chmodSync(key, 0o644);
    vi.stubEnv("OPENBOT_AGY_TOKEN_FILE", key);
    const send = vi.spyOn(http, "request");
    expect((await new AgyClient(admission).run(task, hooks)).status).toBe("failed");
    expect(send).not.toHaveBeenCalled();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

if (process.env.OPENBOT_TEST_AGY_SOCKET) {
  it("Main and Second exchange verified binary attachments and a complete result", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agy-main-"));
    try {
      const key = join(dir, "key");
      writeFileSync(key, "synthetic-job-service-fixture-token-1", { mode: 0o600 });
      vi.stubEnv("OPENBOT_AGY_TOKEN_FILE", key);
      vi.spyOn(os, "networkInterfaces").mockReturnValue({
        tailscale0: [{
          address: "100.64.42.101", netmask: "255.255.255.255", family: "IPv4",
          mac: "00:00:00:00:00:00", internal: false, cidr: "100.64.42.101/32",
        }],
      });
      const send = http.request.bind(http);
      vi.spyOn(http, "request").mockImplementation(((opts: http.RequestOptions, cb: (r: http.IncomingMessage) => void) => {
        expect(opts.localAddress).toBe("100.64.42.101");
        expect(opts.host).toBe("100.64.42.100");
        return send({ ...opts, socketPath: process.env.OPENBOT_TEST_AGY_SOCKET }, cb);
      }) as typeof http.request);
      const pending = prepare({ ...task, id: "late-upload" }, DEFAULT_EXECUTION_POLICY);
      const client = new AgyClient(admission);
      expect((await client.cancel(pending.ref)).status).toBe("uncertain");
      expect((await client.cancel(pending.ref, 1, true)).status).toBe("cancelled");
      const delayed = await new AgyTransport().json("/jobs", pending.manifest);
      expect(receipt(pending.ref, delayed)).toMatchObject({ status: "cancelled", revision: 2 });
      let received: Buffer | undefined;
      hooks.deliver = async result => {
        const chunks = [];
        for await (const chunk of result.outputs[0].open()) chunks.push(chunk);
        received = Buffer.concat(chunks);
        return result.text === "finished" ? "confirmed" : "uncertain";
      };
      const result = await new AgyClient(admission).run(files, hooks);
      expect(result).toMatchObject({ status: "completed", acknowledged: true });
      expect(received).toEqual(bytes);
      const source = { role: "user", kind: "text", id: "message-id", text: "A private fixture line", at: 1 } as const;
      const question = textInput(source, "question", "Which words are repeated?");
      const reviewed = await messageTask(source, messageMaterial(source), false, () => {}, question);
      const reply = vi.fn(confirmed);
      const asked = await new AgyClient(admission).run({ id: "fixture-question", generation: 1, ...reviewed }, { ...hooks, deliver: reply });
      expect(asked).toMatchObject({ status: "completed", acknowledged: true });
      expect(reply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: "finished", outputs: [] }), expect.any(Function));
      const expired: AgyRef = JSON.parse(process.env.OPENBOT_TEST_AGY_EXPIRED_REF!);
      const recover = () => new AgyClient(admission).recover(expired, {
        ...hooks, deliver: reply, delivered: r => r.status === "completed" && r.result_digest === digest(answer) &&
          r.revision === (r.reconciled ? 5 : 4),
      }, 3);
      const reconciled = await recover();
      expect(reconciled).toMatchObject({ status: "completed", acknowledged: true, contentExpired: true, revision: 5 });
      expect(await recover()).toEqual(reconciled);
      expect(reply).toHaveBeenCalledOnce();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

it("keeps a paused job queued and discards it when AGY is disabled", async () => {
  const send = vi.spyOn(AgyTransport.prototype, "json");
  admission.update(2, { ...DEFAULT_EXECUTION_POLICY, agyEnabled: true, paused: true });
  const run = new AgyClient(admission).run(task, hooks);
  expect(admission.status().queued).toBe(1);
  admission.update(3, { ...DEFAULT_EXECUTION_POLICY });
  expect((await run).code).toBe("admission_denied");
  expect(store.state(task.id)).toBe("cancelled");
  expect(send).not.toHaveBeenCalled();
});

it("reserves one slot through durable import before a second provider can start", async () => {
  let release!: () => void;
  let signalStarted!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { signalStarted = resolve; });
  vi.spyOn(AgyTransport.prototype, "json").mockImplementation(async (_path, body, guard) => {
    guard?.();
    const { op } = JSON.parse(body as string);
    if (op === "create") return staged();
    if (op === "ack") return record("completed", 4, { acknowledged: true, result_digest: digest(answer) });
    return completed();
  });
  hooks.deliver = async () => {
    signalStarted();
    await pending;
    return "confirmed";
  };
  const run = new AgyClient(admission).run(task, hooks);
  await started;
  const next = admission.acquire({ kind: "turn", id: "provider" });
  expect(store.state("provider")).toBe("queued");
  release();
  expect((await run).status).toBe("completed");
  const nextPermit = await next;
  expect(nextPermit.current()).toBe(true);
  nextPermit.finish("completed");
});

it("recovers a lost acknowledgement without repeating delivery or launch", async () => {
  let acknowledged = false;
  vi.spyOn(AgyTransport.prototype, "json").mockImplementation(async (_path, body, guard) => {
    guard?.();
    if (acknowledged) return record("completed", 4, { acknowledged: true, result_digest: digest(answer) });
    const { op } = JSON.parse(body as string);
    if (op === "create") return staged();
    if (op === "ack") {
      acknowledged = true;
      throw new Error("lost ack");
    }
    return completed();
  });
  const client = new AgyClient(admission);
  expect((await client.run(task, hooks)).acknowledged).toBe(false);
  expect((await client.recover(ref, hooks)).acknowledged).toBe(true);
  expect(hooks.deliver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ resultDigest: digest(answer) }), expect.any(Function));
});

it.runIf(process.platform === "linux")("refuses to send the bearer when Tailscale is unavailable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-network-"));
  try {
    const key = join(dir, "key");
    writeFileSync(key, "synthetic-job-service-fixture-token-1", { mode: 0o600 });
    vi.stubEnv("OPENBOT_AGY_TOKEN_FILE", key);
    vi.spyOn(os, "networkInterfaces").mockReturnValue({});
    const send = vi.spyOn(http, "request");
    expect((await new AgyClient(admission).run(task, hooks)).status).toBe("failed");
    expect(send).not.toHaveBeenCalled();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
