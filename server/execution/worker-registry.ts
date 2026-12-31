import { createPublicKey, randomUUID, verify, type KeyObject } from "node:crypto";
import { z } from "zod";
import { dataPreviewChoice, type DataPreviewChoice } from "../../shared/data-preview.ts";
import { workerData } from "./worker-data.ts";
import type { LaptopDesktop } from "./laptop-desktop.ts";
import { desktopStep, desktopTarget, workerModel, workerResult, type WorkerModel, type WorkerResult } from "../../shared/execution-worker.ts";
import type { ExecutionAdmission } from "./admission.ts";
import type { PrimaryPresence } from "./placement.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import type { RequestAuth } from "../request-auth.ts";

const uuid = z.string().uuid();
const identity = { version: z.literal(1), environmentId: uuid, deviceId: z.string().min(1).max(256), nonce: uuid, at: z.number().int() };
const ref = { id: uuid, attempt: uuid };
const command = z.discriminatedUnion("op", [
  z.object({ ...identity, op: z.literal("probe"), challenge: uuid }).strict(),
  z.object({ ...identity, op: z.literal("poll"), models: z.array(workerModel).max(32),
    previews: z.array(dataPreviewChoice).max(32).optional(),
    imageModels: z.array(workerModel).max(32).optional(),
    dataTargets: z.array(desktopTarget).max(32).optional(),
    desktops: z.array(desktopTarget).max(32).optional(),
    state: z.enum(["locked", "busy", "unavailable", "ready"]).optional(),
    running: z.array(z.object(ref).strict()).max(8) }).strict(),
  z.object({ ...identity, op: z.literal("start"), ...ref }).strict(),
  z.object({ ...identity, op: z.literal("step"), ...ref, step: desktopStep }).strict(),
  z.object({ ...identity, op: z.literal("accept"), ...ref }).strict(),
  z.object({ ...identity, op: z.literal("finish"), ...ref, result: workerResult }).strict(),
]);
const signed = z.object({ signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/), message: z.unknown() }).strict();
const MAX_GAP = 25_000;

interface Claim {
  session: string;
  attempt: string;
  deadline: number;
  lastSeen: number;
  stopping: boolean;
  launched?: boolean;
  desktop?: LaptopDesktop;
  resolve: (result: WorkerResult) => void;
}

export class WorkerRegistry {
  private readonly key: KeyObject;
  private readonly deviceId: string;
  private readonly admission: ExecutionAdmission;
  private readonly presence: PrimaryPresence;
  private readonly seen = new Map<string, number>();
  private readonly active = new Map<string, Claim>();
  private offer?: { session: string; id: string; attempt: string; expires: number; revision: number; models: WorkerModel[]; imageModels?: WorkerModel[]; desktops?: string[]; dataTargets?: string[]; previews: DataPreviewChoice[] };
  private previewCatalog?: { at: number; choices: DataPreviewChoice[] };
  private closed = false;
  constructor(key: string, deviceId: string, admission: ExecutionAdmission, presence: PrimaryPresence) {
    this.key = createPublicKey({ key: Buffer.from(key, "base64url"), format: "der", type: "spki" });
    if (this.key.asymmetricKeyType !== "ed25519") throw new Error("Expected an Ed25519 laptop key");
    this.deviceId = deviceId;
    this.admission = admission;
    this.presence = presence;
    this.admission.laptopStatus("disconnected");
  }

  preview(owner: (auth: RequestAuth) => boolean) {
    return workerData(this.admission, owner, () => {
      const now = Date.now();
      const catalog = this.previewCatalog;
      return !this.closed && catalog && catalog.at <= now && now - catalog.at < 15_000 &&
        this.presence.reachable(now) ? catalog.choices : [];
    });
  }

  tick(now = Date.now()) {
    for (const [nonce, expires] of this.seen) if (expires < now) this.seen.delete(nonce);
    if (!this.presence.reachable(now) || (this.offer && now > this.offer.expires)) this.offer = undefined;
    for (const [id, claim] of this.active) {
      if ((!claim.launched && now >= claim.deadline) ||
          (claim.desktop && (!claim.desktop.current() || !this.presence.reachable(now)))) {
        claim.stopping = true;
        claim.desktop?.cancel();
      }
      if (now > claim.lastSeen + MAX_GAP || now < claim.lastSeen || this.closed) {
        this.active.delete(id);
        claim.resolve({ status: "uncertain" });
      }
    }
  }

  close() {
    this.closed = true;
    this.tick();
  }

  handle(raw: unknown, session: string, environmentId: string) {
    const now = Date.now();
    this.tick(now);
    const parsed = signed.safeParse(raw);
    if (this.closed || !parsed.success || !parsed.data.message || this.seen.size >= 1024) return;
    const { message, signature } = parsed.data;
    if (!verify(null, Buffer.from(JSON.stringify(message)), this.key, Buffer.from(signature, "base64url"))) return;
    const body = command.safeParse(message);
    if (!body.success) return;
    const cmd = body.data;
    if (cmd.environmentId !== environmentId || cmd.deviceId !== this.deviceId ||
        Math.abs(now - cmd.at) > 15_000 || this.seen.has(cmd.nonce)) return;
    this.seen.set(cmd.nonce, now + 31_000);
    this.presence.heartbeat(now);
    this.admission.wake();

    if (cmd.op === "probe") {
      const status = this.admission.status();
      return { challenge: cmd.challenge, ready: this.presence.reachable(now) && status.primary === "online" &&
        !status.active && !status.uncertain.length && !status.queued };
    }
    if (cmd.op === "start" || cmd.op === "step") {
      const claim = this.active.get(cmd.id);
      if (claim?.session !== session || claim.attempt !== cmd.attempt || !claim.desktop) return;
      if (cmd.op === "step" && cmd.step.action === "complete" && claim.desktop.offer.kind === "desktop") return { decision: claim.desktop.step(cmd.step) };
      const status = this.admission.status();
      if (claim.stopping || status.policy.paused || status.primary !== "online" || status.uncertain.length || !this.presence.reachable(now)) return;
      if (cmd.op === "step") return { decision: claim.desktop.step(cmd.step) };
      const input = claim.desktop.launch();
      if (!input) return;
      if (input === "waiting") return { waiting: true };
      claim.launched = true;
      return { id: cmd.id, attempt: cmd.attempt, deadline: claim.deadline, startBy: now + 10_000, input };
    }
    if (cmd.op === "finish") {
      const claim = this.active.get(cmd.id);
      if (claim?.session !== session || claim.attempt !== cmd.attempt) return;
      this.active.delete(cmd.id);
      claim.resolve((claim.stopping || claim.desktop && !claim.desktop.canFinish()) && cmd.result.status === "completed"
        ? { status: "cancelled", usage: cmd.result.usage } : cmd.result);
      return { ok: true };
    }
    if (cmd.op === "poll") {
      const keep: string[] = [];
      for (const { id, attempt } of cmd.running) {
        const claim = this.active.get(id);
        if (claim?.session !== session || claim.attempt !== attempt || claim.stopping) continue;
        claim.lastSeen = now;
        keep.push(attempt);
      }
      this.offer = undefined;
      const state = this.active.size >= 8 ? "busy" : cmd.state ?? (cmd.models.length ? "ready" : "unavailable");
      this.previewCatalog = cmd.previews?.length ? { at: now, choices: cmd.previews } : undefined;
      this.admission.laptopStatus(state);
      if (state !== "ready" || !this.presence.reachable(now)) return { keep };
      const previews = cmd.previews ?? [];
      const offered = this.admission.offerLaptop(cmd.models, cmd.desktops, cmd.imageModels, previews, cmd.dataTargets);
      if (!offered) return { keep };
      const attempt = randomUUID();
      this.offer = { session, previews, id: offered.id, attempt, expires: now + 10_000, revision: this.admission.status().revision, models: cmd.models, imageModels: cmd.imageModels, desktops: cmd.desktops, dataTargets: cmd.dataTargets };
      return { keep, offer: { ...offered, attempt } };
    }
    const offer = this.offer;
    if (!offer || offer.session !== session || offer.id !== cmd.id || offer.attempt !== cmd.attempt ||
        !this.presence.reachable(now) || this.admission.status().revision !== offer.revision) return;
    this.offer = undefined;
    let resolve!: (result: WorkerResult) => void;
    const promise = new Promise<WorkerResult>(done => { resolve = done; });
    const claim: Claim = { session, attempt: cmd.attempt, deadline: now, lastSeen: now, stopping: false, resolve };
    const accepted = this.admission.claimLaptop(cmd.id, offer.models, {
      result: promise.then(result => {
        try { if (!claim.desktop?.close()) return result; }
        catch { claim.desktop?.cancel(); }
        return { status: "uncertain" as const, usage: result.usage };
      }),
      cancel() {
        claim.stopping = true;
        claim.desktop?.cancel();
      },
    }, offer.desktops, offer.imageModels, offer.previews, offer.dataTargets);
    if (!accepted) return;
    claim.deadline = accepted.deadline;
    this.active.set(cmd.id, claim);
    claim.desktop = accepted.desktop;
    if (claim.desktop) return { id: cmd.id, attempt: cmd.attempt, waiting: true };
    return { input: accepted.input, deadline: accepted.deadline, id: cmd.id, attempt: cmd.attempt, startBy: now + 10_000 };
  }

  route(environmentId: string, owner: (auth: RequestAuth) => boolean): RouteHandler {
    return async ({ path, method, auth, req, res, readBody, json }) => {
      if (path !== "/api/execution/worker") return PASS;
      res.setHeader("Cache-Control", "private, no-store");
      if (method !== "POST") return json(res, 405, { error: "Method not allowed" });
      const denied = () => json(res, 403, { error: "Worker request refused" });
      if (auth.kind !== "session" || auth.via === "ticket" || auth.session.token || !owner(auth)) return denied();
      const body = await readBody(req, 800_000);
      if (!owner(auth)) return denied();
      const result = this.handle(body, auth.session.id, environmentId);
      return result ? json(res, 200, result) : denied();
    };
  }
}
