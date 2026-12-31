import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { jsonFile } from "./desktop-prefs.mjs";
import { localRequest, probeWorker, sameModel, startExecutionWorker, workerIdentity, workerSettings } from "./execution-worker.mjs";

const sameTarget = (a, b) => a.origin === b.origin && a.deviceId === b.deviceId && a.environmentId === b.environmentId;

export function createLaptopControls({ app, storage, dialog, install, available, server, home, idle, fetch, start = startExecutionWorker }) {
  const dir = app.getPath("userData");
  const settings = workerSettings(dir, storage);
  const journal = jsonFile(join(dir, "execution-accepted.json"));
  let worker, managing = false, closed = false;
  function restart() {
    worker?.close();
    worker = closed ? undefined : start({ dir, storage, journal, server, home, idle, fetch });
  }
  function load() {
    try { return settings.load(); }
    catch (e) { if (e?.code !== "ENOENT") throw e; }
  }
  const message = (message, detail) => dialog.showMessageBox({ type: "info", message, detail });
  const prompt = {
    async showMessageBox(...args) {
      if (closed || !await available()) throw new Error("Computer in use");
      return dialog.showMessageBox(...args);
    },
  };
  async function choose(target) {
    const proc = server();
    const catalog = proc && await localRequest(proc, { action: "catalog", id: randomUUID() }, AbortSignal.timeout(5000));
    const readyModels = Array.isArray(catalog?.models) ? catalog.models : [];
    const readyPreviews = Array.isArray(catalog?.previews) ? catalog.previews : [];
    if (!readyModels.length && !readyPreviews.length) return message("No compatible access is ready", "Sign in to a supported model or add local Data on this laptop, then try again from File → Run tasks on this laptop.");
    const models = [];
    for (let index = 0; index < readyModels.length; index += 6) {
      const page = readyModels.slice(index, index + 6);
      const { response } = await prompt.showMessageBox({
        type: "question", message: "Allow these models on this laptop?",
        detail: [target.origin, "", ...page.map(m => m.instanceId + " (" + m.driverKind + ") — " + m.model), "",
          "After you move your workspace, this server can send text and conversation history to these models using your local accounts. Usage may incur charges. This choice grants text access only."].join("\n"),
        buttons: ["Allow listed models", "Skip these models", "Cancel"], cancelId: 2, defaultId: 2,
      });
      if (response === 2 || closed) return;
      if (response === 0) models.push(...page);
    }
    let concurrency;
    if (models.length) {
      const { response } = await prompt.showMessageBox({
        type: "question", message: "How many requests can run at once?",
        detail: target.origin + "\n" + models.map(m => m.instanceId + " — " + m.model).join("\n"),
        buttons: ["One", "Two", "Four", "Eight", "Cancel"], defaultId: 1, cancelId: 4,
      });
      concurrency = [1, 2, 4, 8][response];
      if (closed || !concurrency) return;
    }
    const imageModels = [];
    for (const model of models.filter(m => catalog.imageModels?.some(candidate => sameModel(m, candidate)))) {
      const answer = await prompt.showMessageBox({
        type: "question", message: "Allow image attachments for this model?",
        detail: [target.origin, model.instanceId + " — " + model.model, "",
          "This server can send images from conversations to this model using your laptop account. No local files are shared."].join("\n"),
        buttons: ["Allow images", "Keep text only", "Cancel"], defaultId: 1, cancelId: 2,
      });
      if (answer.response === 2 || closed) return;
      if (answer.response === 0) imageModels.push(model);
    }
    const previews = [];
    for (const preview of readyPreviews) {
      const answer = await prompt.showMessageBox({
        type: "question", message: "Allow a local Data preview for this bot?",
        detail: [target.origin, preview.label, "",
          "This server can request bounded, read-only results from this bot's local Data on your laptop."].join("\n"),
        buttons: ["Allow preview", "Skip preview", "Cancel"], defaultId: 1, cancelId: 2,
      });
      if (answer.response === 2 || closed) return;
      if (answer.response === 0) previews.push(preview.target);
    }
    if (!models.length && !previews.length) {
      if (!target.enabled) return;
      const { response } = await prompt.showMessageBox({
        type: "question", message: "Turn off laptop execution?",
        detail: target.origin + "\nYou skipped every model and preview. Turning off removes all existing laptop permissions for this server.",
        buttons: ["Turn off", "Keep previous permissions"], defaultId: 1, cancelId: 1,
      });
      if (!closed && response === 0) turnOff(target);
      return;
    }
    if (!concurrency) {
      const { response } = await prompt.showMessageBox({
        type: "question", message: "How many Data previews can run at once?",
        detail: target.origin,
        buttons: ["One", "Two", "Four", "Eight", "Cancel"], defaultId: 0, cancelId: 4,
      });
      concurrency = [1, 2, 4, 8][response];
      if (closed || !concurrency) return;
    }
    const dataGrants = [];
    for (const entry of catalog.dataGrants ?? []) {
      const model = models.find(item => sameModel(item, entry));
      if (!model) continue;
      const answer = await prompt.showMessageBox({
        type: "question", message: "Let this model read this bot’s laptop Data?",
        detail: [target.origin, entry.label, model.instanceId + " — " + model.model, "",
          "The model can see the table catalog and the first 20 rows of a named table. Results go to the model account on this laptop. Your bot’s approval settings apply to each request. This permission is separate from Data previews."].join("\n"),
        buttons: ["Allow Data tool", "Skip this tool", "Cancel"], defaultId: 1, cancelId: 2,
      });
      if (answer.response === 2 || closed) return;
      if (answer.response === 0) dataGrants.push({ ...model, target: entry.target, file: entry.file });
    }
    const desktops = [];
    const desktopModels = models.filter(model => catalog.desktopModels?.some(candidate => sameModel(model, candidate)));
    for (const desktop of desktopModels.length ? catalog.desktops ?? [] : []) {
      const answer = await prompt.showMessageBox({
        type: "question", message: "Allow this bot to use the shared VPS from this laptop?",
        detail: [target.origin, desktop.label, ...desktopModels.map(model => model.instanceId + " — " + model.model), "",
          "Approved models can see the shared desktop and act on it using this laptop’s saved SSH connection. Your bot’s tool limits and approval settings still apply. This does not share this laptop’s screen or terminal."].join("\n"),
        buttons: ["Allow this bot", "Skip this desktop", "Cancel"], defaultId: 1, cancelId: 2,
      });
      if (answer.response === 2 || closed) return;
      if (answer.response === 0) desktops.push(desktop.target);
    }
    if (proc !== server() || !sameTarget(target, load()) || worker?.busy()) throw new Error("Laptop changed");
    settings.save({ ...target, models, enabled: true, concurrency, imageModels: imageModels.length ? imageModels : undefined,
      dataGrants: dataGrants.length ? dataGrants : undefined,
      previews: previews.length ? previews : undefined, desktops: desktops.length ? desktops : undefined });
    restart();
    if (!worker) throw new Error("Worker unavailable");
    await message("Laptop permissions saved", "Tasks can start when this server is your home, you are signed in and the laptop is idle. You can turn this off from the File menu.");
  }
  function turnOff(saved) {
    settings.save({ ...saved, enabled: false, models: [], imageModels: undefined, previews: undefined, dataGrants: undefined, desktops: undefined });
    restart();
  }
  async function manage() {
    const saved = load();
    if (!saved) return message("Set up your servers first", "Choose File → Set up servers to verify your server and this laptop.");
    if (saved.enabled) {
      const { response } = await dialog.showMessageBox({
        type: "question", message: "Run tasks on this laptop",
        detail: [saved.origin, ...saved.models.map(m => m.instanceId + " — " + m.model), "Image permissions: " + (saved.imageModels?.length ?? 0), "Local Data previews: " + (saved.previews?.length ?? 0), "Data tools: " + (saved.dataGrants?.length ?? 0), "Shared VPS permissions: " + (saved.desktops?.length ?? 0), "", "Turning this off stops the laptop worker. New tasks wait while the laptop is online."].join("\n"),
        buttons: ["Change permissions", "Turn off", "Cancel"], cancelId: 2, defaultId: 2,
      });
      if (closed || response === 2) return;
      if (response === 1) return turnOff(saved);
    }
    if (worker?.busy()) return message("Tasks are running", "Wait for them to finish before changing the model list.");
    await choose(saved);
  }
  async function setup() {
    const saved = load();
    if (worker?.busy()) return message("Tasks are running", "Wait for them to finish before setting up servers.");
    const result = await install(prompt);
    if (closed || result?.status !== "service-verified") return;
    const { origin, environmentId, deviceId } = result;
    if (saved && sameTarget(saved, result) && saved.enabled) return;
    if (saved?.enabled) return message("Another server is approved", "Turn off laptop execution for the previous server before switching. Its permissions have not been transferred.");
    settings.save({ origin, environmentId, deviceId, models: [], enabled: false, concurrency: 2 });
    await choose(settings.load());
  }
  const once = action => async () => {
    if (closed || managing) return;
    managing = true;
    try {
      if (!await available()) return await message("This laptop is in use", "Pause screen sharing and let local tasks finish before opening server settings.");
      await action();
    }
    catch {
      if (!closed) await message("Could not finish laptop setup", "Check that secure storage and the local OpenBot server are available, then try again.");
    } finally { managing = false; }
  };
  restart();
  return {
    menu: { install: once(setup), manage: once(manage) },
    async ready(place) {
      try {
        if (closed || managing || !worker) return false;
        const saved = settings.read();
        const config = settings.load(saved);
        if (!config.enabled || place.origin !== config.origin || place.environmentId !== config.environmentId) return false;
        const proc = server();
        const ok = await probeWorker({ config, key: workerIdentity(dir, storage), fetch, proc });
        return ok && !closed && proc === server() && saved === settings.read();
      } catch { return false; }
    },
    close() { closed = true; worker?.close(); },
    busy: () => managing || !!worker?.busy(),
  };
}
