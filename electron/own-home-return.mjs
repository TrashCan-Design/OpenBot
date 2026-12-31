import { createHash } from "node:crypto";
import { mkdtemp, open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { portablePath } from "./cloud-send-portable.mjs";

const chats = "/api/cloud-send/chats";
const files = "/api/cloud-send/files";
const canRestore = path => /^(?:workspaces|task-workspaces)\/[\w-]{1,128}\/.+\.(?:txt|csv|tsv|pdf|docx|pptx|xlsx|ods|odt|odp|png|jpe?g|webp)$/i.test(path) &&
  path.split("/").every(part => part && !/^[. ]|[. ]$|[<>:"\\|?*\p{C}]|^(?:con|nul|aux|prn|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const valid = value => {
  if (!value) throw new Error("The return copy could not be verified. Both workspaces remain protected. Retry the original restore.");
};

async function installFile(local, guard, name, { path, size, sha256 }) {
  const file = await open(name, "r");
  let offset = 0, resumed = false;
  try {
    for (;;) {
      guard();
      const bytes = Buffer.alloc(Math.min(4 * 1024 * 1024, size - offset));
      if (bytes.length) valid((await file.read(bytes, 0, bytes.length, offset)).bytesRead === bytes.length);
      const query = new URLSearchParams({ path, size, sha256, offset, mode: "new" });
      const result = await local.upload(files + "?" + query, bytes);
      if (result.status === 409) {
        if (!Number.isSafeInteger(result.body.received)) return false;
        valid(!resumed && result.body.received > offset && result.body.received <= size);
        offset = result.body.received;
        resumed = true;
        continue;
      }
      offset += bytes.length;
      if (offset === size) {
        valid(result.status === 201 && typeof result.body.stored === "boolean");
        return true;
      }
      valid(result.status === 200 && result.body.received === offset);
    }
  } finally { await file.close(); }
}

export async function collectReturnCopy(directory, remote, local, guard) {
  const root = await mkdtemp(join(directory, "OpenBot-recovery-"));
  const report = { files: [], attachments: [], conversations: [], excluded: 0 };
  const save = async (name, value) => writeFile(join(root, name), JSON.stringify(value, null, 2), { flag: "wx", mode: 0o600 });
  const read = async route => {
    guard();
    const { ok, body } = await remote.call("GET", route);
    valid(ok && body?.v === 1);
    return body;
  };
  const download = async (route, limit) => {
    guard();
    const result = await remote.fetch(route);
    const size = Number(result.headers.get("content-length"));
    valid(result.status === 200 && !result.redirected && Number.isSafeInteger(size) && size > 0 && size <= limit);
    const data = Buffer.from(await result.arrayBuffer());
    valid(data.length === size);
    return data;
  };
  const source = await read(chats);
  const destination = await local.json(chats);
  const existing = new Map(destination.conversations.map(head => [head.threadId, head]));
  const originals = new Map((await local.json(files)).files.map(entry => [entry.path, entry.sha256]));
  for (const entry of (await read(files)).files) {
    const { path, size, sha256 } = entry;
    if (!portablePath(path)) { report.excluded++; continue; }
    if (originals.get(path) === sha256) continue;
    valid(Number.isSafeInteger(size) && size >= 0 && /^[a-f0-9]{64}$/.test(sha256));
    const name = "file-" + report.files.length + ".bin";
    const handle = await open(join(root, name), "wx", 0o600);
    const hash = createHash("sha256");
    try {
      for (let offset = 0; offset < size;) {
        const length = Math.min(4 * 1024 * 1024, size - offset);
        const data = await download(files + "?" + new URLSearchParams({ path, offset, length }), length);
        valid(data.length === length);
        await handle.writeFile(data);
        hash.update(data);
        offset += data.length;
      }
      await handle.sync();
    } finally { await handle.close(); }
    valid(hash.digest("hex") === sha256);
    const restored = !originals.has(path) && canRestore(path) && await installFile(local, guard, join(root, name), entry);
    report.files.push({ path, name, sha256, size, conflict: originals.has(path), restored });
  }
  const installed = report.files.filter(file => file.restored);
  if (installed.length) {
    guard();
    const check = new Map((await local.json(files)).files.map(entry => [entry.path, entry.sha256]));
    valid(installed.every(file => check.get(file.path) === file.sha256));
  }
  const copied = new Map();
  for (const head of source.conversations) {
    const { threadId, bot, room } = head;
    valid(!head.busy && /^[\w-]{1,200}$/.test(threadId) && !!room !== !!bot);
    const previous = existing.get(threadId);
    let after = 0, id = "", added = 0, pages = 0;
    let merge = !!bot && (!previous || previous.bot === bot);
    const record = { threadId, bot, room, pages: [] };
    for (;;) {
      valid(++pages <= 10000);
      const page = await read(chats + "/rows?" + new URLSearchParams({ thread: threadId, after, id }));
      valid(page.threadId === threadId && page.bot === bot && page.room === room && !page.restarted &&
        Array.isArray(page.rows) && page.rows.length && page.last > after && page.lastId === page.rows.at(-1).id);
      const name = "chat-" + report.conversations.length + "-" + pages + ".json";
      await save(name, page);
      record.pages.push(name);
      for (const attachment of page.attachments) {
        valid(/^[A-Za-z0-9-]{1,80}\.[A-Za-z0-9]{1,10}$/.test(attachment));
        const route = chats + "/attachment/" + attachment;
        let entry = copied.get(attachment);
        if (entry && (!merge || entry.installed)) continue;
        const bytes = await download(route, 256 * 1024 * 1024);
        if (!entry) {
          const name = "attachment-" + report.attachments.length + ".bin";
          await writeFile(join(root, name), bytes, { flag: "wx", mode: 0o600 });
          entry = { attachment, name, sha256: digest(bytes), installed: false };
          report.attachments.push(entry);
          copied.set(attachment, entry);
        }
        if (merge) {
          guard();
          const stored = await local.attachment(route, bytes);
          valid(stored && digest(stored) === entry.sha256);
          entry.installed = true;
        }
      }
      if (merge) {
        guard();
        const result = await local.call("POST", chats, { v: 1, dataDir: source.dataDir, conversations: [{
          bot, threadId, task: page.task, rows: page.rows, leaf: page.leaf, sent: true,
        }] });
        valid(result.ok);
        merge = result.body?.accepted?.includes(threadId) === true;
        if (merge) added += result.body.messages;
      }
      after = page.last;
      id = page.lastId;
      if (!page.more) break;
    }
    valid(id === head.lastId && after === head.last);
    report.conversations.push({ ...record, merged: merge, added });
  }
  guard();
  await save("index.json", report);
  return { directory: root, restored: installed.length, files: report.files.length, added: report.conversations.reduce((sum, item) => sum + item.added, 0),
    archived: report.conversations.filter(item => !item.merged).length };
}
