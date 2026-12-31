import { AUTOMATION_KINDS } from "./cloud-send-parts.mjs";

const deviceItems = new Set(["login", "1password", "app-event"]);
const credentialFolders = new Set([
  ".ssh", ".aws", ".azure", ".kube", ".docker", ".gnupg", ".config", ".git", ".codex", ".claude", ".gemini",
  ".antigravity", ".openmausbot", ".openmausbot-secrets", ".browser-profiles", "engine-homes", "chrome-profile",
  ".password-store", ".op", ".gcloud", "browser-profiles", "user data",
]);
const credentialNames = new Set([
  "auth.json", ".credentials.json", "credentials.json", ".npmrc", ".netrc", "_netrc", ".git-credentials",
  "logins.json.enc", "logins-key", "webhook-key", "workspace-credentials.json", "mcp-oauth.json", "sessions.json",
  "server-setup.bin", "execution-worker.key", "execution-worker.json", "cookies", "login data",
  "cookies.sqlite", "cookies.txt", "logins.json", "key4.db", "secrets.json", "token.json", "tokens.json", "agy.token",
  "application_default_credentials.json", "service-account.json", ".pypirc", ".gitconfig", ".claude.json",
]);

export const portableItem = item => !deviceItems.has(item.kind);

export function portablePath(path) {
  if (typeof path !== "string" || !path) return false;
  const parts = path.toLowerCase().split(/[\\/]/);
  const file = parts.pop();
  return !parts.some(part => credentialFolders.has(part)) && !credentialNames.has(file) &&
    !/^(?:\.env(?:\..*)?|id_(?:rsa|dsa|ed25519|ecdsa)(?:_sk)?)$|\.(?:pem|key|p12|pfx|ppk|kdbx|token|jks|env)$/u.test(file);
}

export function assertPaused(items, destination, requirePresent = false) {
  const switches = destination.body?.automations;
  if (!destination.ok || !Array.isArray(switches)) throw new Error("The server did not report the state of its automations.");
  const byKey = new Map(switches.map(entry => [entry.key, entry.on]));
  for (const item of items) {
    if (!AUTOMATION_KINDS.includes(item.kind) || !portableItem(item)) continue;
    if ((requirePresent || byKey.has(item.key)) && byKey.get(item.key) !== false) {
      throw new Error("Check that each transferred automation is present and paused on the server before resuming.");
    }
  }
}

export function portableManifest(source) {
  const { items, files, automations, attachments, connections } = source;
  const carried = files.filter(file => portablePath(file.path));
  const media = attachments.filter(portablePath);
  const portable = items.filter(portableItem);
  const keys = new Set(portable.map(item => item.key));
  const held = automations.filter(item => keys.has(item.key));
  return {
    ...source, items: portable, connections: [], files: carried, attachments: media,
    automations: held.map(item => ({ ...item, on: false })),
    omitted: {
      logins: items.filter(item => item.kind === "login").length,
      onePassword: items.some(item => item.kind === "1password"),
      appEvents: items.filter(item => item.kind === "app-event").length,
      connections: connections.length,
      credentialFiles: files.length - carried.length + attachments.length - media.length,
      paused: held.filter(item => item.on).length,
    },
  };
}
