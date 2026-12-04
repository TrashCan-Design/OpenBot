import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import { isIP } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { domainToASCII } from "node:url";
import { getDomain } from "tldts";
import { z } from "zod";

export interface QutebrowserCdpClient {
  send(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<Record<string, unknown>>;
}

/** Host-only authority for one verified named Qutebrowser profile and recipient. */
export interface QutebrowserExportScope {
  readonly botId: string;
  readonly dataDir: string;
  readonly targetId: string;
  readonly browserContextId: string;
  readonly assertCurrent: () => void;
}

export interface VaultCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: "Strict" | "Lax" | "None";
  hostOnly?: boolean;
}

export interface BotAuthVault {
  version: 1;
  updatedAt: number;
  cookies: VaultCookie[];
  localStorageByOrigin: Record<string, Record<string, string>>;
}

export const SHARED_BROWSER_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36";
const STORAGE_WORLD = "openbot_auth_vault";
const MAX_VAULT_BYTES = 16 * 1024 * 1024;
const MAX_TABS = 64;
const queues = new Map<string, Promise<void>>();
const admissions = new Map<string, Promise<void>>();
const hydratedClients = new WeakSet<QutebrowserCdpClient>();
const safeCookieText = (value: string) => [...value].every((character) => character.charCodeAt(0) > 32 && character.charCodeAt(0) !== 127 && character !== ";");
const cookieSchema = z.object({
  name: z.string().min(1).max(4096).regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),
  value: z.string().max(65536).refine(safeCookieText),
  domain: z.string().min(1).max(254),
  path: z.string().min(1).max(2048).startsWith("/").refine(safeCookieText),
  expires: z.number().finite(),
  httpOnly: z.boolean(),
  secure: z.boolean(),
  sameSite: z.enum(["Strict", "Lax", "None"]).optional(),
  hostOnly: z.boolean().optional(),
}).strict();
const storageSchema = z.record(z.string().max(65536), z.string().max(1024 * 1024))
  .refine((entries) => Object.keys(entries).length <= 10000);
const vaultSchema = z.object({
  version: z.literal(1), updatedAt: z.number().finite().nonnegative(),
  cookies: z.array(cookieSchema).max(10000),
  localStorageByOrigin: z.record(z.string().max(2048), storageSchema)
    .refine((origins) => Object.keys(origins).length <= 200),
}).strict();

function webUrl(value: string): URL {
  const url = new URL(value);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error("Auth Vault requires a web origin.");
  return url;
}

function cookieHost(cookie: VaultCookie): string {
  const host = domainToASCII(cookie.domain.replace(/^\./, "")).toLowerCase();
  if (!host || (!isIP(host) && !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(host)) || host.split(".").some((label) => label.length > 63)) throw new Error("Invalid Auth Vault cookie domain.");
  return host;
}

function hostOnly(cookie: VaultCookie): boolean {
  return cookie.hostOnly === true || cookie.name.startsWith("__Host-") || !cookie.domain.startsWith(".");
}

function validCookie(value: unknown): VaultCookie {
  const cookie = cookieSchema.parse(value);
  const host = cookieHost(cookie);
  if (!hostOnly(cookie) && (isIP(host) || getDomain(host, { allowPrivateDomains: true }) === null)) throw new Error("Auth Vault refuses public-suffix cookies.");
  if ((cookie.name.startsWith("__Secure-") || cookie.name.startsWith("__Host-") || cookie.sameSite === "None") && !cookie.secure) throw new Error("Invalid secure Auth Vault cookie.");
  if (cookie.name.startsWith("__Host-") && (cookie.domain.startsWith(".") || cookie.path !== "/")) throw new Error("Invalid host-only Auth Vault cookie.");
  return { ...cookie, domain: `${hostOnly(cookie) ? "" : "."}${host}`, hostOnly: hostOnly(cookie) };
}

/** Validates and copies untrusted cookie/storage records without granting browser authority. */
export function validateBrowserAuthVault(value: unknown): BotAuthVault {
  const vault = vaultSchema.parse(value);
  for (const origin of Object.keys(vault.localStorageByOrigin)) if (webUrl(origin).origin !== origin) throw new Error("Invalid Auth Vault storage origin.");
  return { ...vault, cookies: vault.cookies.map(validCookie) };
}

function matchesUrl(cookie: VaultCookie, url: URL): boolean {
  const host = cookieHost(cookie), target = url.hostname.toLowerCase();
  const domainMatches = hostOnly(cookie) ? host === target : target === host || target.endsWith(`.${host}`);
  const pathMatches = url.pathname === cookie.path || (url.pathname.startsWith(cookie.path) && (cookie.path.endsWith("/") || url.pathname[cookie.path.length] === "/"));
  return domainMatches && pathMatches && (!cookie.secure || url.protocol === "https:") && (cookie.expires <= 0 || cookie.expires > Date.now() / 1000);
}

function keyBytes(key: Buffer): Buffer {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error("Auth Vault needs a 32-byte encryption key.");
  return Buffer.from(key);
}

async function canonicalDirectory(directory: string): Promise<string> {
  const path = resolve(directory);
  try { return await fs.realpath(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(path) === path) throw error;
    return join(await canonicalDirectory(dirname(path)), basename(path));
  }
}

function vaultName(botId: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(botId)) throw new Error("Invalid Auth Vault bot identity.");
  return `${createHash("sha256").update(botId).digest("hex")}.state.json.enc`;
}

async function vaultFile(dataDir: string, botId: string): Promise<string> {
  const name = vaultName(botId);
  return join(await canonicalDirectory(dataDir), "auth-vault", name);
}

async function serialized<T>(file: string, work: () => Promise<T>, pending = queues): Promise<T> {
  const previous = pending.get(file) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((done) => { release = done; });
  const tail = previous.then(() => next);
  pending.set(file, tail);
  await previous;
  try { return await work(); }
  finally { release(); if (pending.get(file) === tail) pending.delete(file); }
}

function recipientAdmission<T>(dataDir: string, botId: string, work: (directory: string) => Promise<T>): Promise<T> {
  const name = vaultName(botId), directory = resolve(dataDir);
  return serialized(JSON.stringify([directory, name]), () => work(directory), admissions);
}

async function readVault(file: string, key: Buffer): Promise<BotAuthVault | null> {
  let handle;
  try { handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 29 || stat.size > MAX_VAULT_BYTES) throw new Error("Invalid Auth Vault file.");
    const raw = await handle.readFile();
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return validateBrowserAuthVault(JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8")));
  } finally { await handle.close(); }
}

async function writeVault(file: string, key: Buffer, value: BotAuthVault, assertCurrent?: () => void, beforeCommit?: () => Promise<void>): Promise<void> {
  const plaintext = Buffer.from(JSON.stringify(validateBrowserAuthVault(value)));
  if (plaintext.length + 28 > MAX_VAULT_BYTES) throw new Error("Auth Vault is too large.");
  const directory = dirname(file);
  assertCurrent?.();
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  assertCurrent?.();
  const directoryStat = await fs.lstat(directory);
  assertCurrent?.();
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) throw new Error("Auth Vault directory must be private and real.");
  await fs.chmod(directory, 0o700);
  assertCurrent?.();
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const handle = await fs.open(temporary, "wx", 0o600);
    try {
      assertCurrent?.();
      await handle.writeFile(Buffer.concat([iv, cipher.getAuthTag(), encrypted]));
      assertCurrent?.();
      await handle.sync();
      assertCurrent?.();
    }
    finally { await handle.close(); }
    if (beforeCommit) await beforeCommit();
    assertCurrent?.();
    await fs.rename(temporary, file);
    assertCurrent?.();
  } finally { await fs.rm(temporary, { force: true }); }
}

export async function saveEncryptedVault(dataDir: string, botId: string, key32: Buffer, vault: BotAuthVault): Promise<void> {
  const key = keyBytes(key32);
  return recipientAdmission(dataDir, botId, async (directory) => {
    const file = await vaultFile(directory, botId);
    return serialized(file, async () => { await readVault(file, key); await writeVault(file, key, vault); });
  });
}

export async function loadEncryptedVault(dataDir: string, botId: string, key32: Buffer): Promise<BotAuthVault | null> {
  const key = keyBytes(key32);
  return recipientAdmission(dataDir, botId, async (directory) => {
    const file = await vaultFile(directory, botId);
    return serialized(file, () => readVault(file, key));
  });
}

function storageSource(origin: string, entries: Record<string, string>): string {
  return `if (window.location.origin === ${JSON.stringify(origin)}) { for (const [key, value] of ${JSON.stringify(Object.entries(entries))}) { window.localStorage.setItem(key, value); } }`;
}

/** One disposable Obscura target. Providers must destroy the target/process before changing auth state:
 * installed new-document scripts outlive this connection, and removing them is outside this capability. */
export class ObscuraHydrationCdp {
  readonly #client: QutebrowserCdpClient;
  readonly #target?: URL;
  readonly #scripts = new Set<string>();

  constructor(client: QutebrowserCdpClient, targetUrl?: string) {
    this.#client = client;
    this.#target = targetUrl === undefined ? undefined : webUrl(targetUrl);
  }

  forTarget(targetUrl: string): ObscuraHydrationCdp {
    const target = webUrl(targetUrl);
    if (this.#target && this.#target.href !== target.href) throw new Error("Auth Vault hydration target cannot change.");
    return new ObscuraHydrationCdp(this.#client, target.href);
  }

  assertFreshTarget(): void {
    if (hydratedClients.has(this.#client)) throw new Error("Auth Vault requires a fresh disposable hydration target.");
  }

  claimTarget(): void {
    this.assertFreshTarget();
    hydratedClients.add(this.#client);
  }

  async installStorage(entries: Record<string, string>): Promise<void> {
    if (!this.#target) throw new Error("Auth Vault hydration requires a target.");
    const source = storageSource(this.#target.origin, storageSchema.parse(entries));
    this.#scripts.add(source);
    try { await this.send("Page.addScriptToEvaluateOnNewDocument", { source, worldName: STORAGE_WORLD }); }
    finally { this.#scripts.delete(source); }
  }

  async send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const target = this.#target;
    if (!target) throw new Error("Auth Vault hydration requires a target.");
    const keys = Object.keys(params);
    let allowed = false;
    if (method === "Network.enable") allowed = keys.length === 0;
    if (method === "Network.setUserAgentOverride") allowed = keys.length === 1 && params.userAgent === SHARED_BROWSER_UA;
    if (method === "Network.getCookies") allowed = keys.length === 1 && Array.isArray(params.urls) && params.urls.length === 1 && params.urls[0] === target.href;
    if (method === "Page.addScriptToEvaluateOnNewDocument") allowed = keys.length === 2 && params.worldName === STORAGE_WORLD && typeof params.source === "string" && this.#scripts.has(params.source);
    if (method === "Network.setCookies" && keys.length === 1 && Array.isArray(params.cookies) && params.cookies.length <= 10000) {
      allowed = params.cookies.every((value) => {
        if (!value || typeof value !== "object") return false;
        const row = value as Record<string, unknown>;
        if (Object.keys(row).some((key) => !["name", "value", "domain", "url", "path", "expires", "httpOnly", "secure", "sameSite"].includes(key))) return false;
        if ((typeof row.domain === "string") === (typeof row.url === "string")) return false;
        if (typeof row.domain === "string" && !row.domain.startsWith(".")) return false;
        if (row.url !== undefined && row.url !== target.href) return false;
        try {
          const { url: _url, ...fields } = row;
          const cookie = validCookie({ ...fields, domain: row.domain ?? target.hostname, expires: row.expires ?? 0, hostOnly: row.url !== undefined });
          return matchesUrl(cookie, target);
        } catch { return false; }
      });
    }
    if (!allowed) throw new Error("Auth Vault hydration capability refused the CDP command.");
    return this.#client.send(method, params);
  }
}

const pageStorageExpression = `(() => ({ origin: location.origin, entries: Object.fromEntries(Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter(key => key !== null).map(key => [key, localStorage.getItem(key)])) }))()`;

async function crawlAllLocalStorage(client: QutebrowserCdpClient): Promise<Map<string, Record<string, string>>> {
  const { targetInfos } = await client.send("Target.getTargets");
  if (!Array.isArray(targetInfos)) throw new Error("Invalid Auth Vault target inventory.");
  const targets = targetInfos.filter((target): target is { targetId: string; type: string; url: string; browserContextId?: string } => !!target && typeof target === "object" && typeof target.targetId === "string" && target.type === "page" && typeof target.url === "string");
  if (targets.length > MAX_TABS) throw new Error("Too many Auth Vault browser tabs.");
  const result = new Map<string, Record<string, string>>();
  for (const target of targets.sort((a, b) => a.targetId.localeCompare(b.targetId))) {
    if (target.browserContextId) continue;
    let sessionId: string | undefined;
    try {
      const origin = webUrl(target.url).origin;
      const attached = await client.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
      if (typeof attached.sessionId !== "string" || !attached.sessionId) throw new Error("Invalid Auth Vault page session.");
      sessionId = attached.sessionId;
      const evaluated = await client.send("Runtime.evaluate", { expression: pageStorageExpression, returnByValue: true }, sessionId);
      if (evaluated.exceptionDetails) continue;
      const value = z.object({ result: z.object({ value: z.object({ origin: z.string(), entries: storageSchema }) }) }).parse(evaluated).result.value;
      if (value.origin !== origin) continue;
      // Empty storage wins when another tab still holds stale tokens for the same origin.
      if (Object.keys(result.get(origin) ?? { unknown: "" }).length > 0) result.set(origin, value.entries);
    } catch {
      // An unreadable tab is unknown, not evidence that the person signed out.
    } finally {
      if (sessionId) await client.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
    }
  }
  return result;
}

class ExportScopeError extends Error {}
const cdpIdentity = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 256 && !/\s/u.test(value) && [...value].every((character) => character.charCodeAt(0) > 32 && character.charCodeAt(0) !== 127);
type ExportPage = { targetId: string; type: "page"; url: string; browserContextId?: string };

class ScopedQutebrowserExport {
  readonly botId: string;
  readonly dataDir: string;
  readonly targetId: string;
  readonly browserContextId: string;
  readonly #validator: () => unknown;
  readonly #send: QutebrowserCdpClient["send"];

  constructor(client: QutebrowserCdpClient, scope: QutebrowserExportScope) {
    const { botId, dataDir, targetId, browserContextId, assertCurrent } = scope;
    if (typeof botId !== "string" || typeof dataDir !== "string" || !dataDir || !cdpIdentity(targetId) || !cdpIdentity(browserContextId) || typeof assertCurrent !== "function") throw new ExportScopeError("Invalid Qutebrowser export scope.");
    this.botId = botId; this.dataDir = dataDir; this.targetId = targetId; this.browserContextId = browserContextId;
    this.#validator = assertCurrent.bind(scope);
    this.#send = client.send.bind(client);
    this.assertCurrent();
  }

  assertCurrent = (): void => {
    try {
      const result = this.#validator();
      if (result !== undefined) {
        // An async validator must not leave a rejected promise unobserved.
        void Promise.resolve(result).catch(() => undefined);
        throw new ExportScopeError("Qutebrowser export requires synchronous authority.");
      }
    } catch (error) {
      if (error instanceof ExportScopeError) throw error;
      throw new ExportScopeError("Qutebrowser export authority expired.");
    }
  };

  async send(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<Record<string, unknown>> {
    this.assertCurrent();
    try { return await this.#send(method, params, sessionId); }
    finally { this.assertCurrent(); }
  }

  async identity(targetId = this.targetId, sessionId?: string): Promise<void> {
    let reply;
    try { reply = await this.send("Target.getTargetInfo", {}, sessionId); }
    catch { throw new ExportScopeError("Qutebrowser export identity proof failed."); }
    const info = reply.targetInfo as Record<string, unknown> | undefined;
    if (!info || info.type !== "page" || info.targetId !== targetId || info.browserContextId !== this.browserContextId) throw new ExportScopeError("Qutebrowser export context changed.");
  }

  async pages(): Promise<ExportPage[]> {
    const { targetInfos } = await this.send("Target.getTargets");
    if (!Array.isArray(targetInfos)) throw new ExportScopeError("Invalid Qutebrowser export inventory.");
    const pages: ExportPage[] = [], ids = new Set<string>();
    for (const raw of targetInfos) {
      if (!raw || typeof raw !== "object" || typeof raw.type !== "string") throw new ExportScopeError("Invalid Qutebrowser export inventory.");
      if (raw.type !== "page") continue;
      if (pages.length >= MAX_TABS) throw new ExportScopeError("Too many Auth Vault browser tabs.");
      if (!cdpIdentity(raw.targetId) || typeof raw.url !== "string" || (raw.browserContextId !== undefined && !cdpIdentity(raw.browserContextId)) || ids.has(raw.targetId)) throw new ExportScopeError("Invalid Qutebrowser export page identity.");
      ids.add(raw.targetId); pages.push(raw as ExportPage);
    }
    if (!pages.some((page) => page.targetId === this.targetId && page.browserContextId === this.browserContextId)) throw new ExportScopeError("Qutebrowser export anchor disappeared.");
    return pages.filter((page) => page.browserContextId === this.browserContextId).sort((a, b) => a.targetId.localeCompare(b.targetId));
  }

  async detach(sessionId: string): Promise<void> {
    try { await this.#send("Target.detachFromTarget", { sessionId }); }
    catch { throw new ExportScopeError("Qutebrowser export detach failed."); }
    this.assertCurrent();
  }

  async storage(): Promise<Map<string, Record<string, string>>> {
    const result = new Map<string, Record<string, string>>();
    for (const target of await this.pages()) {
      await this.identity();
      let origin: string;
      try { origin = webUrl(target.url).origin; } catch { continue; }
      let sessionId: string | undefined;
      try {
        this.assertCurrent();
        let attached;
        try { attached = await this.#send("Target.attachToTarget", { targetId: target.targetId, flatten: true }); }
        catch {
          this.assertCurrent();
          await this.identity();
          if (target.targetId === this.targetId) throw new ExportScopeError("Qutebrowser export anchor attachment failed.");
          continue;
        }
        if (cdpIdentity(attached.sessionId)) sessionId = attached.sessionId;
        this.assertCurrent();
        if (!sessionId) throw new ExportScopeError("Invalid Qutebrowser export page session.");
        await this.identity(target.targetId, sessionId);
        let evaluated;
        try { evaluated = await this.send("Runtime.evaluate", { expression: pageStorageExpression, returnByValue: true }, sessionId); }
        catch (error) { if (error instanceof ExportScopeError) throw error; }
        await this.identity(target.targetId, sessionId);
        if (!evaluated?.exceptionDetails) {
          const parsed = z.object({ result: z.object({ value: z.object({ origin: z.string(), entries: storageSchema }) }) }).safeParse(evaluated);
          if (parsed.success && parsed.data.result.value.origin === origin && Object.keys(result.get(origin) ?? { unknown: "" }).length > 0) result.set(origin, parsed.data.result.value.entries);
        }
      } catch (error) {
        if (error instanceof ExportScopeError) throw error;
        this.assertCurrent();
        throw new ExportScopeError("Qutebrowser export attachment failed.");
      } finally {
        if (sessionId) await this.detach(sessionId);
      }
      await this.identity();
    }
    return result;
  }
}

export async function exportFromQutebrowserCdp(client: QutebrowserCdpClient, dataDir: string, botId: string, key32: Buffer, scope?: QutebrowserExportScope): Promise<BotAuthVault> {
  const scoped = scope === undefined ? undefined : new ScopedQutebrowserExport(client, scope);
  const key = keyBytes(key32), name = vaultName(botId);
  if (scoped && scoped.botId !== botId) throw new ExportScopeError("Qutebrowser export recipient changed.");
  return recipientAdmission(dataDir, botId, async (inputDirectory) => {
    scoped?.assertCurrent();
    const directory = await canonicalDirectory(inputDirectory);
    scoped?.assertCurrent();
    if (scoped && await canonicalDirectory(scoped.dataDir) !== directory) throw new ExportScopeError("Qutebrowser export recipient changed.");
    scoped?.assertCurrent();
    const file = join(directory, "auth-vault", name);
    scoped?.assertCurrent();
    return serialized(file, async () => {
      scoped?.assertCurrent();
      const existing = await readVault(file, key);
      scoped?.assertCurrent();
      await scoped?.identity();
      const inventory = scoped ? await scoped.send("Network.getAllCookies") : await client.send("Network.getAllCookies");
      await scoped?.identity();
      if (!Array.isArray(inventory.cookies) || inventory.cookies.length > 10000) throw new Error("Invalid Auth Vault cookie inventory.");
      const cookies = inventory.cookies.map((value) => {
        const row = value as Record<string, unknown>;
        if (!row || typeof row !== "object" || row.partitionKey !== undefined || row.partitionKeyOpaque || row.browserContextId !== undefined) throw new Error("Unsupported Auth Vault cookie context.");
        return validCookie({ name: row.name, value: row.value, domain: row.domain, path: row.path ?? "/", expires: row.session === true ? 0 : row.expires, httpOnly: row.httpOnly, secure: row.secure, sameSite: row.sameSite, hostOnly: row.hostOnly });
      }).filter((cookie) => cookie.expires <= 0 || cookie.expires > Date.now() / 1000);
      const localStorageByOrigin = { ...existing?.localStorageByOrigin };
      for (const [origin, entries] of scoped ? await scoped.storage() : await crawlAllLocalStorage(client)) {
        if (Object.keys(entries).length === 0) delete localStorageByOrigin[origin];
        else localStorageByOrigin[origin] = entries;
      }
      if (scoped) { await scoped.pages(); await scoped.identity(); }
      const vault: BotAuthVault = { version: 1, updatedAt: Date.now(), cookies, localStorageByOrigin };
      await writeVault(file, key, vault, scoped?.assertCurrent, scoped ? async () => { await scoped.pages(); await scoped.identity(); } : undefined);
      return vault;
    });
  });
}

function cookieTuple(cookie: Pick<VaultCookie, "name" | "domain" | "path">): string {
  return JSON.stringify([cookie.name, cookie.domain.replace(/^\./, "").toLowerCase(), cookie.path]);
}

export async function hydrateObscuraForUrl(client: ObscuraHydrationCdp, targetUrl: string, dataDir: string, botId: string, key32: Buffer): Promise<{ hydratedCookies: number; requiresEscalation?: true }> {
  if (!(client instanceof ObscuraHydrationCdp)) throw new Error("Obscura hydration needs a restricted capability.");
  const url = webUrl(targetUrl), scoped = client.forTarget(url.href);
  scoped.assertFreshTarget();
  const vault = await loadEncryptedVault(dataDir, botId, key32);
  if (!vault) return { hydratedCookies: 0 };
  scoped.claimTarget();
  const cookies = vault.cookies.filter((cookie) => matchesUrl(cookie, url));
  await scoped.send("Network.enable");
  await scoped.send("Network.setUserAgentOverride", { userAgent: SHARED_BROWSER_UA });
  const storage = vault.localStorageByOrigin[url.origin];
  if (storage && Object.keys(storage).length) await scoped.installStorage(storage);
  if (!cookies.length) return { hydratedCookies: 0 };
  await scoped.send("Network.setCookies", { cookies: cookies.map((cookie) => ({
    name: cookie.name, value: cookie.value, ...(hostOnly(cookie) ? { url: url.href } : { domain: cookie.domain }),
    path: cookie.path, httpOnly: cookie.httpOnly, secure: cookie.secure,
    ...(cookie.expires > 0 ? { expires: cookie.expires } : {}), ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
  })) });
  const response = await scoped.send("Network.getCookies", { urls: [url.href] });
  if (!Array.isArray(response.cookies)) throw new Error("Invalid Auth Vault hydration verification.");
  const actual = response.cookies.map((value) => {
    const row = value as Record<string, unknown>;
    if (!row || typeof row !== "object") return null;
    try { return validCookie({ name: row.name, value: row.value, domain: row.domain, path: row.path, expires: row.session === true ? 0 : row.expires, httpOnly: row.httpOnly, secure: row.secure, sameSite: row.sameSite, hostOnly: row.hostOnly }); }
    catch { return null; }
  });
  let hydratedCookies = 0;
  for (const expected of cookies) if (actual.some((cookie) => cookie && cookieTuple(cookie) === cookieTuple(expected) && cookie.value === expected.value && cookie.secure === expected.secure && cookie.httpOnly === expected.httpOnly && hostOnly(cookie) === hostOnly(expected) && cookie.sameSite === expected.sameSite && matchesUrl(cookie, url))) hydratedCookies++;
  return { hydratedCookies, ...(hydratedCookies !== cookies.length ? { requiresEscalation: true as const } : {}) };
}

export function requiresEscalation(statusCode: number, finalUrl: string): boolean {
  if (statusCode === 401 || statusCode === 403) return true;
  try { return /\/(?:login|signin|sign-in|oauth|auth)(?:\/|$)/i.test(webUrl(finalUrl).pathname); }
  catch { return false; }
}
