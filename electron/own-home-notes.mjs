const path = "/api/cloud-send/desktop-notes";
const validId = value => typeof value === "string" && /^[\w-]{1,200}$/u.test(value);
const stopped = () => new Error("Check the frozen desktop workspace and linked owner device before copying private notes. Previously copied notes are kept.");

export async function copyDesktopNotes({ current, open, local, approve }) {
  const place = current();
  if (!place) throw new Error("First finish moving this computer to your always-on server.");
  const { environmentId, origin } = place;
  async function linked() {
    const selected = current();
    if (selected?.environmentId !== environmentId || selected?.origin !== origin) throw stopped();
    const session = await open(place);
    try {
      if (!session.freshAuth) throw stopped();
      const { ok, body } = await session.call("POST", "/api/owner-devices", { action: "status" });
      if (!ok || body?.linked !== true || body.environmentId !== environmentId || !validId(body.revision)) {
        throw new Error("Link this computer as an owner device on the selected server before copying private notes.");
      }
      return body.revision;
    } finally { await session.close(); }
  }
  const ownerRevision = await linked();
  const index = await local("POST", path, { action: "list", origin });
  const notes = index.body?.notes;
  if (!index.ok || index.body?.v !== 1 || !Array.isArray(notes) ||
      !notes.every(item => validId(item?.bot) && validId(item.thread) && validId(item.revision))) throw stopped();
  if (!notes.length) return { verified: 0, skipped: 0 };
  if (!await approve({ count: notes.length, origin })) return null;
  if (await linked() !== ownerRevision) throw stopped();
  let verified = 0, skipped = 0;
  for (const { bot, thread, revision } of notes) {
    const session = await open(place);
    try {
      if (!session.freshAuth || await linked() !== ownerRevision) throw stopped();
      const read = await local("POST", path, { action: "read", origin, bot, thread, revision, confirmed: true });
      const note = read.body?.note;
      if (!read.ok || read.body?.thread !== thread || note?.revision !== revision || typeof note.text !== "string" ||
          note.text.length > 16000 || !note.text) throw stopped();
      const result = await session.call("POST", path, {
        action: "import", environmentId, ownerRevision, bot, thread, confirmed: true, note: { text: note.text, revision },
      });
      if (result.status === 409) { skipped++; continue; }
      if (!result.ok || result.body?.thread !== thread || result.body.sourceRevision !== revision || !validId(result.body.revision)) throw stopped();
      verified++;
    } finally { await session.close(); }
  }
  return { verified, skipped };
}

export async function showNoteTransfer(dialog, home) {
  const result = await home.copyNotes(async ({ count, origin }) => {
    const { response } = await dialog.showMessageBox({
      type: "question", message: "Copy private notes to " + origin + "?",
      detail: count + " desktop notes will be available to linked owner devices. Existing notes are kept. Missing conversations and conflicts are skipped. The originals stay on this computer.",
      buttons: ["Cancel", "Copy private notes"], defaultId: 0, cancelId: 0, noLink: true,
    });
    return response === 1;
  });
  if (result) await dialog.showMessageBox({
    type: "info", message: "Private notes checked",
    detail: result.verified + " verified on the server. " + result.skipped + " skipped because the conversation is missing or the notes differ.",
  });
}
