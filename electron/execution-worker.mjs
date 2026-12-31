import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { serverRequests } from "./own-home-main.mjs";

const channel = "openbot:primary-worker";
export const sameModel = (a, b) => a.instanceId === b.instanceId && a.driverKind === b.driverKind && a.model === b.model;
const targetId = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const uuid = value => typeof value === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(value);

export function workerIdentity(dir, storage) {
  if (!storage.isEncryptionAvailable()) throw new Error("Secure key storage is unavailable");
  const file = join(dir, "execution-worker.key");
  if (!existsSync(file)) {
    const secret = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" });
    writeFileSync(file, storage.encryptString(String(secret)), { mode: 0o600, flag: "wx" });
  }
  const privateKey = createPrivateKey(storage.decryptString(readFileSync(file)));
  const publicKey = createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64url");
  writeFileSync(join(dir, "execution-worker.pub"), publicKey + "\n", { mode: 0o600 });
  return privateKey;
}

export function workerSettings(dir, storage) {
  const file = join(dir, "execution-worker.json");
  const read = () => readFileSync(file, "utf8");
  return {
    read,
    load(raw = read()) {
      if (!storage.isEncryptionAvailable()) throw new Error("Secure storage is unavailable");
      const config = JSON.parse(storage.decryptString(Buffer.from(raw, "base64")));
      const origin = new URL(config.origin);
      if (origin.origin !== config.origin || origin.protocol !== "https:" || !uuid(config.environmentId) ||
          typeof config.deviceId !== "string" || !config.deviceId || !Array.isArray(config.models) ||
          (config.imageModels !== undefined && (!Array.isArray(config.imageModels) || config.imageModels.length > 32 ||
            config.imageModels.some(item => !config.models.some(model => sameModel(model, item))))) ||
          (config.previews !== undefined && (!Array.isArray(config.previews) || config.previews.length > 32 ||
            config.previews.some(id => typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) ||
            new Set(config.previews).size !== config.previews.length)) ||
          (config.dataGrants !== undefined && (!Array.isArray(config.dataGrants) || config.dataGrants.length > 32 ||
            config.dataGrants.some(item => !targetId(item?.file) || !targetId(item.target) ||
              !config.models.some(model => sameModel(model, item))) ||
            new Set(config.dataGrants.map(item => item.target)).size !== config.dataGrants.length)) ||
          (config.desktops !== undefined && (!Array.isArray(config.desktops) || config.desktops.length > 32 ||
            config.desktops.some(id => typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)))) ||
          config.models.length > 32 || !Number.isInteger(config.concurrency) || config.concurrency < 1 ||
          config.concurrency > 8 || typeof config.enabled !== "boolean" ||
          (config.enabled && !config.models.length && !config.previews?.length)) {
        throw new Error("Invalid laptop settings");
      }
      return config;
    },
    save(config) {
      if (!storage.isEncryptionAvailable()) throw new Error("Secure storage is unavailable");
      const tmp = file + "." + randomUUID();
      writeFileSync(tmp, storage.encryptString(JSON.stringify(config)).toString("base64"), { flag: "wx", mode: 0o600 });
      renameSync(tmp, file);
    },
  };
}

export function localRequest(proc, message, signal, onStep) {
  return new Promise(resolve => {
    function done(result) {
      signal.removeEventListener("abort", abort);
      proc.removeListener("message", receive);
      proc.removeListener("exit", exit);
      resolve(result);
    }
    function exit() { done({ status: "uncertain" }); }
    function abort() {
      try { proc.postMessage({ type: channel, action: "stop", id: message.id }); } catch {}
      exit();
    }
    function receive(reply) {
      if (reply?.type !== channel || reply.id !== message.id) return;
      if (reply.step && uuid(reply.request)) {
        if (onStep) void onStep(reply.step).then(decision => {
          if (!signal.aborted) proc.postMessage({ type: channel, action: "decision", id: message.id, request: reply.request, decision });
        }).catch(abort);
        return;
      }
      done(reply.result);
    }
    if (signal.aborted) return exit();
    proc.on("message", receive);
    proc.once("exit", exit);
    signal.addEventListener("abort", abort, { once: true });
    try { proc.postMessage({ type: channel, ...message }); } catch { exit(); }
  });
}

async function sendSigned(config, key, fetch, data, at, timeout = 6000) {
  const message = { ...data, version: 1, environmentId: config.environmentId, deviceId: config.deviceId, at, nonce: randomUUID() };
  const signature = sign(null, Buffer.from(JSON.stringify(message)), key).toString("base64url");
  const response = await serverRequests(config, fetch).request("POST", "/api/execution/worker", {
    headers: { "content-type": "application/json" }, body: JSON.stringify({ message, signature }), signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new Error("Laptop session expired");
  return response.json();
}

export async function probeWorker({ config, key, fetch, proc }) {
  if (!config.enabled || !proc) return false;
  const catalog = await localRequest(proc, { action: "catalog", id: randomUUID() }, AbortSignal.timeout(5000));
  const readyModels = catalog?.models?.some(candidate => config.models.some(model => sameModel(model, candidate)));
  const readyPreviews = catalog?.previews?.some(item => config.previews?.includes(item.target));
  if (!readyModels && !readyPreviews) return false;
  const nonce = randomUUID();
  const result = await sendSigned(config, key, fetch, { op: "probe", challenge: nonce }, Date.now());
  return result.ready === true && result.challenge === nonce;
}

export function createExecutionWorker({ config, key, home, server, idle, fetch, journal, now = Date.now }) {
  const active = new Map();
  let closed = false, polling = false;
  const match = () => {
    const place = home();
    return !closed && place && place.origin === config.origin && place.environmentId === config.environmentId;
  };
  const available = () => match() && idle() === "idle";
  const stop = () => { for (const call of active.values()) call.stop(); };
  const post = async (data, timeout) => {
    if (!match()) throw new Error("Laptop workspace changed");
    const result = await sendSigned(config, key, fetch, data, now(), timeout);
    if (!match()) throw new Error("Laptop workspace changed");
    return result;
  };
  async function launch(proc, offer, desktops, imageModels, previews, dataGrants) {
    const { id, attempt } = offer;
    const ref = { id, attempt };
    if (!available() || !uuid(id) || !uuid(attempt)) return;
    if (!["chat", "question", "preview", "desktop", "data"].includes(offer.kind)) return;
    const withTools = offer.kind === "desktop" || offer.kind === "data";
    const grant = dataGrants.find(entry => entry.target === offer.target && sameModel(entry, offer));
    if (offer.kind === "data" && !grant) return;
    if (offer.kind === "preview") {
      if (!previews.some(item => item.target === offer.target && item.botId === offer.botId)) return;
    } else if (!config.models.some(model => sameModel(model, offer))) return;
    if (offer.images && (offer.kind !== "chat" || !imageModels.some(model => sameModel(model, offer)))) return;
    if (offer.kind === "desktop" && !desktops.includes(offer.target)) return;
    const who = await serverRequests(config, (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(4000) })).who();
    if (!who.own || who.environmentId !== config.environmentId || !available() || proc !== server()) return;
    let history;
    try { history = journal.read(); }
    catch (error) { if (error?.code !== "ENOENT") throw error; history = []; }
    if (!Array.isArray(history) || history.some(entry => entry.id === id)) return;
    let task = await post({ op: "accept", ...ref });
    if (withTools) {
      for (let i = 0; task.waiting && i < 20 && available() && proc === server(); i++) {
        if (i) await delay(150);
        task = await post({ op: "start", ...ref });
      }
    }
    const inputMatches = offer.kind === "preview"
      ? task?.input?.kind === "preview" && task.input.preview?.target === offer.target && task.input.preview?.botId === offer.botId
      : task?.input?.kind === offer.kind && sameModel(task.input, offer) &&
        !!task.input.images === !!offer.images && (!withTools || task.input.target === offer.target);
    const validTimes = Number.isSafeInteger(task?.startBy) && Number.isSafeInteger(task?.deadline) &&
      task.startBy > now() && task.deadline > now();
    if (!available() || proc !== server() || task?.id !== id || task.attempt !== attempt ||
        !validTimes || !inputMatches) {
      await post({ op: "finish", ...ref, result: { status: "cancelled" } });
      return;
    }
    try {
      journal.write([...history.slice(-255), { id, attempt, at: now() }]);
    } catch {
      await post({ op: "finish", ...ref, result: { status: "cancelled" } });
      return;
    }
    const controller = new AbortController();
    let cleanup;
    const call = {
      ref, lastSeen: now(),
      keep() {
        if (call.stopping) return;
        if (withTools) {
          if (!available() || proc !== server() || now() - call.lastSeen >= 15_000 || now() < call.lastSeen) return call.stop();
          try { proc.postMessage({ type: channel, action: "keep", id: attempt }); } catch { return call.stop(); }
        }
        call.lastSeen = now();
      },
      stop() {
        if (call.stopping) return;
        call.stopping = true;
        cleanup = setTimeout(() => controller.abort(), 5000);
        cleanup.unref();
        try { proc.postMessage({ type: channel, action: "stop", id: attempt }); } catch { controller.abort(); }
      },
    };
    active.set(attempt, call);
    const signal = withTools ? controller.signal :
      AbortSignal.any([controller.signal, AbortSignal.timeout(Math.max(1, Math.min(241 * 60_000, task.deadline - now() + 5000)))]);
    const authorize = async step => {
      const current = () => available() && !call.stopping && proc === server() && now() >= call.lastSeen && now() - call.lastSeen < 15_000;
      if (!withTools || ((offer.kind === "data" || step.action !== "complete") && !current())) return "stopped";
      const message = { ...ref, op: "step", step };
      const reply = step.action === "complete"
        ? await post(message, 3000).catch(() => post(message, 3000))
        : await post(message);
      if (reply.decision === "allow" && !current()) {
        await post({ ...ref, op: "step", step: { action: "complete", operation: step.operation, ok: false } });
        return "stopped";
      }
      return offer.kind === "data" && !current() ? "stopped" : reply.decision;
    };
    void localRequest(proc, { action: "run", id: attempt, assignment: task, ...(offer.kind === "data" ? { dataFile: grant.file } : {}) }, signal, authorize)
      .then(result => post({ op: "finish", ...ref, result }))
      .catch(() => {})
      .finally(() => { clearTimeout(cleanup); active.delete(attempt); });
  }
  async function tick() {
    for (const call of active.values()) if (!match() || now() - call.lastSeen > 15_000) call.stop();
    if (closed || polling || !match()) return;
    polling = true;
    try {
      const proc = server();
      const hasCapacity = active.size < config.concurrency;
      const check = proc && available() && (hasCapacity || config.previews?.length)
        ? await localRequest(proc, { action: "check", id: randomUUID(), models: hasCapacity ? config.models : [] }, AbortSignal.timeout(3000)) : null;
      const models = available() && Array.isArray(check?.models)
        ? check.models.filter(candidate => config.models.some(model => sameModel(model, candidate))) : [];
      const previews = available() && Array.isArray(check?.previews)
        ? check.previews.filter(item => config.previews?.includes(item.target)) : [];
      const running = [...active.values()].map(call => call.ref);
      const activity = idle();
      const state = activity === "locked" ? "locked" : activity === "active" || active.size >= config.concurrency
        ? "busy" : models.length || previews.length ? "ready" : "unavailable";
      const imageModels = models.filter(model => config.imageModels?.some(m => sameModel(m, model)) &&
        check?.imageModels?.some(m => sameModel(m, model)));
      const dataGrants = config.dataGrants?.filter(entry => models.some(model => sameModel(entry, model)) &&
        check?.dataGrants?.some(candidate => candidate.target === entry.target && candidate.file === entry.file && sameModel(candidate, entry))) ?? [];
      const desktops = config.desktops?.filter(id => check?.desktops?.some(candidate => candidate.target === id)) ?? [];
      const response = await post({ op: "poll", models, running, state, ...(previews.length ? { previews } : {}),
        ...(dataGrants.length ? { dataTargets: dataGrants.map(entry => entry.target) } : {}),
        ...(imageModels.length ? { imageModels } : {}), ...(desktops.length ? { desktops } : {}) });
      if (!match() || !Array.isArray(response.keep)) return stop();
      for (const [attempt, call] of active) {
        if (response.keep.includes(attempt)) call.keep();
        else call.stop();
      }
      if (proc && state === "ready" && response.offer && (response.offer.kind === "preview"
        ? previews.some(item => item.target === response.offer.target && item.botId === response.offer.botId)
        : models.some(model => sameModel(model, response.offer)))) await launch(proc, response.offer, desktops, imageModels, previews, dataGrants);
    } catch {
      if (!match()) stop();
    } finally { polling = false; }
  }
  return { tick, close() { closed = true; stop(); }, busy: () => active.size > 0 };
}

export function startExecutionWorker({ dir, storage, ...deps }) {
  if (process.platform !== "win32") return;
  try {
    const { read, load } = workerSettings(dir, storage);
    const saved = read();
    const config = load(saved);
    if (!config.enabled) return;
    const worker = createExecutionWorker({ ...deps, config, key: workerIdentity(dir, storage) });
    const timer = setInterval(() => {
      try { if (read() === saved) return void worker.tick(); } catch {}
      close();
    }, 3000);
    function close() { clearInterval(timer); worker.close(); }
    timer.unref();
    return { close, busy: worker.busy };
  } catch { return; }
}
