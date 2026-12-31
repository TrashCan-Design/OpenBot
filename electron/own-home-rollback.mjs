import { collectReturnCopy } from "./own-home-return.mjs";
import { randomUUID } from "node:crypto";

const refused = () => new Error("Check the original desktop and Main. Pause server execution, disable AGY and resolve unfinished work before restoring the desktop.");
const freeze = "/api/move/freeze";

export async function restoreDesktop({ chosen, journal, choice, session, local, available, approve }) {
  const place = chosen();
  const state = journal.read();
  if (!place?.freshAuth || !state?.holdFrozen || !["final", "check", "switch", "done"].includes(state.phase) ||
      state.cloud?.origin !== place.origin || state.cloud.account !== "own:" + place.environmentId || !available()) throw refused();
  const check = expected => {
    const current = chosen();
    if (!available() || current?.environmentId !== place.environmentId || current.origin !== place.origin ||
        JSON.stringify(journal.read()) !== JSON.stringify(expected)) throw refused();
  };
  const before = await local.json(freeze);
  if (!state.thawStarted && (!before.frozen || before.cloud !== place.origin)) throw refused();
  const remote = await session(place);
  try {
    const { ok, body } = await remote.call("GET", "/api/execution");
    if (!remote.freshAuth || !ok || body?.policy?.paused !== true || body.policy.agyEnabled !== false ||
        body.active !== false || body.queued !== 0 || body.uncertain?.length !== 0 || !Number.isSafeInteger(body.revision)) throw refused();
    const choiceOfCopy = await approve(place.origin, state.copyRequested);
    if (!choiceOfCopy || (state.copyRequested && typeof choiceOfCopy !== "string")) return false;
    check(state);
    const id = state.rollbackId ?? randomUUID();
    const pending = { ...state, rollbackId: id, ...(typeof choiceOfCopy === "string" ? { copyRequested: true } : {}) };
    journal.write(pending);
    check(pending);
    const retirement = await remote.call("POST", "/api/move/retire", {
      id, environmentId: place.environmentId, revision: body.revision, confirmed: true,
    });
    if (!retirement.ok || retirement.body?.id !== id || retirement.body.environmentId !== place.environmentId ||
        retirement.body.frozen !== true) throw refused();
    check(pending);
    const here = await local.json(freeze);
    check(pending);
    let thaw = { ...pending, thawStarted: true };
    if (here.frozen === true && here.cloud === place.origin) {
      if (pending.copyRequested && !pending.returnCopy) {
        const returnCopy = await collectReturnCopy(choiceOfCopy, remote, local, () => check(pending));
        check(pending);
        if ((await local.json(freeze)).cloud !== place.origin) throw refused();
        check(pending);
        thaw = { ...thaw, returnCopy };
      }
      journal.write(thaw);
      check(thaw);
      const result = await local.call("DELETE", freeze, { automations: "off", expectedOrigin: place.origin });
      if (!result.ok || result.body?.frozen !== false) throw refused();
    } else if (!pending.thawStarted || here.frozen !== false) throw refused();
    if ((await local.json(freeze)).frozen !== false) throw refused();
    check(thaw);
    journal.write({ v: 1, phase: "back", cloud: state.cloud, told: true, rollbackId: id, ...(thaw.returnCopy ? { returnCopy: thaw.returnCopy } : {}) });
    choice.write(null);
    return true;
  } finally { await remote.close(); }
}

export async function showDesktopRecovery(dialog, home) {
  const restored = await home.restoreDesktop(async (origin, required) => {
    const { response } = await dialog.showMessageBox({
      type: "warning", message: "Freeze Main and reopen this desktop’s original workspace?",
      detail: origin + "\nMain stays frozen. Bring back work adds missing direct messages and new documents or images to matching bots. It keeps existing files and saves a private copy of chats, attachments and changed files in a folder you select. Room chats and unmatched work stay in the copy. Secrets may appear in chat or files. Local automations stay off.",
      buttons: ["Cancel", "Bring back work…", ...required ? [] : ["Restore original only"]], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (response !== 1) return response === 2 && !required;
    const folder = await dialog.showOpenDialog({ title: "Choose a private folder for recovered work", properties: ["openDirectory", "createDirectory"] });
    return !folder.canceled && folder.filePaths[0];
  });
  if (!restored) return;
  const copy = home.journal()?.returnCopy;
  await dialog.showMessageBox({ type: "info", ...(copy ? { detail: `${copy.added} messages added. ${copy.archived} conversations saved separately. ${copy.files} files saved separately. ${copy.restored} new files restored.\n${copy.directory}` } : {}), message: "The desktop workspace is available again. Restart OpenBot and review its schedules before enabling them." });
}
