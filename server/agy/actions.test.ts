import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { approvedActions } from "./actions.ts";
import { delegatedMaterial, reviewRequest } from "./grants.ts";

it.skipIf(process.platform !== "linux")("binds a reviewed action to its bot, both programs and the verified job", async () => {
  const dir = mkdtempSync(join(tmpdir(), "action-"));
  try {
    const actions = approvedActions(dir, process.getuid!());
    const save = (extension: string, text: string) => {
      writeFileSync(join(dir, "example." + extension), text, { mode: 0o700 });
      return createHash("sha256").update(text).digest("hex");
    };
    const botId = randomUUID();
    const plan = {
      botId, kind: "message", targetId: "test recipient", accountId: "test sender", precondition: "reviewed draft",
      run: save("run", '#!/bin/sh\nprintf "%s" "$1" > sent\n'),
      verify: save("verify", '#!/bin/sh\nprintf \'{"jobId":"%s","revision":"%s","state":"confirmed","receiptId":"sent-1"}\' "$(cat sent)" "$2"\n'),
    };
    const revision = save("json", JSON.stringify(plan));
    const prompt = "@AGY+act(message,example," + revision + ") Check the draft then send it.";
    expect(reviewRequest("owner", prompt)).toBeDefined();
    const { action } = delegatedMaterial(prompt);
    expect(() => actions.resolve(action!, randomUUID())).toThrow();
    expect(() => actions.resolve({ ...action!, kind: "deploy" }, botId)).toThrow();
    expect(() => actions.resolve({ ...action!, profile: "../example" }, botId)).toThrow();
    expect(delegatedMaterial("@AGY " + prompt).action).toBeUndefined();
    expect(reviewRequest("owner", prompt.replace("+act", "+out(f.txt)+act"))).toBeUndefined();
    const id = "1".repeat(64);
    const invoke = (authorized: boolean, prepare: () => void, signal?: AbortSignal) =>
      actions.invoke("run", action!, botId, id, signal, undefined, () => authorized, prepare);
    let prepared = 0;
    const record = () => { prepared++; };
    await expect(invoke(false, record)).rejects.toThrow();
    await expect(invoke(true, record, AbortSignal.abort())).rejects.toThrow();
    expect(prepared).toBe(0);
    await expect(invoke(true, () => { throw new Error("Receipt unavailable"); })).rejects.toThrow("Receipt unavailable");
    expect(existsSync(join(dir, "sent"))).toBe(false);
    await invoke(true, record);
    expect(prepared).toBe(1);
    expect(readFileSync(join(dir, "sent"), "utf8")).toBe(id);
    await expect(actions.invoke("verify", action!, botId, id, undefined, undefined, () => false)).rejects.toThrow();
    await expect(actions.invoke("verify", action!, botId, id, undefined, undefined, () => true,
      () => { throw new Error("Missing dispatch record"); })).rejects.toThrow("Missing dispatch record");
    expect(await actions.invoke("verify", action!, botId, id)).toEqual({ state: "confirmed", receiptId: "sent-1" });
    await expect(actions.invoke("verify", action!, botId, "2".repeat(64))).rejects.toThrow();
    chmodSync(join(dir, "example.verify"), 0o722);
    expect(() => actions.resolve(action!, botId)).toThrow();
    chmodSync(join(dir, "example.verify"), 0o700);
    save("run", "changed");
    expect(() => actions.resolve(action!, botId)).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
