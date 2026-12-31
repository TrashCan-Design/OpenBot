import { createServer } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { createServer as createTcpServer } from "node:net";
import { mkdtemp, chmod, realpath, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { saveEncryptedVault, SHARED_BROWSER_UA } from "./auth-vault.ts";
import { nativeAuthSessionDirectory, prepareNativeAuthProfile, prepareEmptyNativeProfile, claimNativeProfileLock } from "./native-state.ts";
import { openGate } from "./egress/gate.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { privateFixtureDirectory, privateFixtureFile } from "../testing/private-fixture.ts";
import { BrowserClient, BrowserRuntime, TransportError } from "../browser-runtime.ts";
import { OBSERVE_PAGE_SCRIPT } from "../browser-tool-shape.ts";
import { createObscuraSession, NativeBrowserEscalationError, OBSCURA_TOOLS, obscuraBinaryCandidates, obscuraProcessEnv, nativeRequiresEscalation, obscuraRuntimeClient, obscuraToolRequest, purgeObscuraAuthProfiles, resolveObscuraBinary, type ObscuraMcpClient } from "./obscura.ts";

const clients: ObscuraMcpClient[] = [];
let next = 0;
function fixtureOptions(current = () => {}) {
  return { scope: { namespace: "obscura", dataDir: "/tmp", botId: "fixture", session: "fixture", threadId: "thread", guestId: "host", connectionId: `test-${++next}`, assertCurrent: current }, key32: Buffer.alloc(32), aclTools: { setfacl: "/usr/bin/setfacl", getfacl: "/usr/bin/getfacl" }, binary: "/tmp/unused-obscura", env: {}, proxyUrl: "http://127.0.0.1:54321" } as const;
}
function fixture(current = () => {}) {
  const client = createObscuraSession(fixtureOptions(current)); clients.push(client); return client;
}
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(clients.splice(0).map((client) => client.close())); });

describe("native process environment", () => {
  it("excludes credentials, ambient proxies and browser flags from a real spawned child while retaining trusted CA settings", async () => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), "openbot-native-env-"))); privateFixtureDirectory(directory);
    const ca = join(directory, "roots.pem"); await writeFile(ca, "fixture-public-ca", { mode: 0o600 }); privateFixtureFile(ca);
    const env = obscuraProcessEnv({ ...process.env, OPENBOT_AUTH_VAULT_KEY: "fixture-secret", OPENMAUSBOT_COMPANY_API_KEY: "fixture-company-key", OPENAI_API_KEY: "fixture-provider-key", NO_PROXY: "*", HTTP_PROXY: "http://untrusted", OBSCURA_PROXY: "http://untrusted", AGENT_BROWSER_ARGS: "--ignore-certificate-errors", SSL_CERT_FILE: ca, SSL_CERT_DIR: directory });
    const script = `const readline=require('node:readline');readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(!m.id)return;const result=m.method==='initialize'?{protocolVersion:'2024-11-05'}:{keys:Object.keys(process.env),caFile:process.env.SSL_CERT_FILE,caDir:process.env.SSL_CERT_DIR};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n')});`;
    const client = new BrowserClient({ command: process.execPath, args: ["-e", script], env }, 2000, 10000, 4, () => {}, () => {});
    try {
      await client.ready;
      const seen = await client.rpc("tools/call", {}) as { keys: string[]; caFile: string; caDir: string };
      expect(seen.caFile).toBe(ca); expect(seen.caDir).toBe(directory);
      expect(seen.keys).not.toEqual(expect.arrayContaining(["OPENBOT_AUTH_VAULT_KEY", "OPENMAUSBOT_COMPANY_API_KEY", "OPENAI_API_KEY", "NO_PROXY", "HTTP_PROXY", "OBSCURA_PROXY", "AGENT_BROWSER_ARGS"]));
      for (const key of ["OPENBOT_AUTH_VAULT_KEY", "OPENMAUSBOT_COMPANY_API_KEY", "OPENAI_API_KEY", "NO_PROXY", "HTTP_PROXY", "OBSCURA_PROXY", "AGENT_BROWSER_ARGS"]) expect(seen.keys).not.toContain(key);
    } finally { await client.stop(); await rm(directory, { recursive: true, force: true }); }
  });
  it("rejects relative or writable custom TLS trust paths", async () => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), "openbot-native-env-")));
    try {
      const ca = join(directory, "roots.pem"); await writeFile(ca, "fixture-public-ca", { mode: 0o600 }); await chmod(ca, 0o666);
      expect(() => obscuraProcessEnv({ SSL_CERT_FILE: "relative.pem" })).toThrow(/absolute/);
      expect(() => obscuraProcessEnv({ SSL_CERT_FILE: ca }, { platform: "linux" })).toThrow(/trusted host/);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  it("honors the Windows privacy verifier and fails closed without a provable Unix owner", async () => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), "openbot-native-env-win32-"))); await chmod(directory, 0o700);
    try {
      const ca = join(directory, "roots.pem"); await writeFile(ca, "fixture-public-ca", { mode: 0o600 }); privateFixtureFile(ca);
      expect(() => obscuraProcessEnv({ SSL_CERT_FILE: ca }, { platform: "win32", isWin32Private: () => false })).toThrow(/trusted host/);
      expect(obscuraProcessEnv({ SSL_CERT_FILE: ca, SSL_CERT_DIR: directory }, { platform: "win32", isWin32Private: () => true })).toMatchObject({ SSL_CERT_FILE: ca, SSL_CERT_DIR: directory });
      const descriptor = Object.getOwnPropertyDescriptor(process, "getuid");
      Object.defineProperty(process, "getuid", { value: undefined, configurable: true });
      try {
        expect(() => obscuraProcessEnv({ SSL_CERT_FILE: ca }, { platform: "linux" })).toThrow(/trusted host/);
      } finally {
        if (descriptor) Object.defineProperty(process, "getuid", descriptor);
        else Reflect.deleteProperty(process, "getuid");
      }
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it.runIf(process.platform === "win32").each(["file", "directory"] as const)("checks real Windows %s ACLs without PowerShell modules", async (kind) => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), "openbot-native-env-acl-")));
    vi.stubEnv("PSModulePath", join(directory, "unavailable-modules"));
    try {
      privateFixtureDirectory(directory);
      const ca = join(directory, "roots.pem"); await writeFile(ca, "fixture-public-ca", { mode: 0o600 }); privateFixtureFile(ca);
      const name = kind === "file" ? "SSL_CERT_FILE" : "SSL_CERT_DIR", path = kind === "file" ? ca : directory;
      expect(obscuraProcessEnv({ [name]: path })[name]).toBe(path);
      const searchPath = process.env.PATH;
      vi.stubEnv("PATH", directory);
      expect(() => obscuraProcessEnv({ [name]: path })).toThrow(/trusted host/);
      vi.stubEnv("PATH", searchPath);
      const powershell = join(process.env.SystemRoot || process.env.WINDIR || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const type = kind === "file" ? "File" : "Directory";
      const command = [
        "$ErrorActionPreference = 'Stop'",
        "$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User",
        "$path = $env:OPENBOT_TEST_TLS_PATH",
        `$acl = [System.IO.${type}]::GetAccessControl($path)`,
        "$rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))",
        "if ($acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $me.Value -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $me.Value -or $rules[0].AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow -or $rules[0].FileSystemRights -ne [System.Security.AccessControl.FileSystemRights]::FullControl) { throw 'Fixture ACL must allow only its owner full control.' }",
        "$everyone = [System.Security.Principal.SecurityIdentifier]::new([System.Security.Principal.WellKnownSidType]::WorldSid, $null)",
        "$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($everyone, [System.Security.AccessControl.FileSystemRights]::Read, [System.Security.AccessControl.AccessControlType]::Allow))",
        `[System.IO.${type}]::SetAccessControl($path, $acl)`,
      ].join("; ");
      execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", command], {
        env: { ...process.env, OPENBOT_TEST_TLS_PATH: path }, windowsHide: true, timeout: 5_000, stdio: "pipe",
      });
      expect(() => obscuraProcessEnv({ [name]: path })).toThrow(/trusted host/);
    } finally { vi.unstubAllEnvs(); await rm(directory, { recursive: true, force: true }); }
  }, 15_000);
});

describe("native MCP adapter contract", () => {
  it.each([
    ["agent_browser_open", { url: "https://example.com/" }, "browser_navigate", { url: "https://example.com/" }],
    ["agent_browser_snapshot", { compact: true }, "browser_snapshot", { max_chars: 16000 }],
    ["agent_browser_get_url", {}, "browser_evaluate", { expression: "location.href", timeoutMs: 5000 }],
    ["agent_browser_get_title", {}, "browser_evaluate", { expression: "document.title", timeoutMs: 5000 }],
    ["agent_browser_read", {}, "browser_markdown", {}],
    ["agent_browser_screenshot", {}, "browser_screenshot", {}],
    ["agent_browser_eval", { script: OBSERVE_PAGE_SCRIPT }, "browser_evaluate", { expression: OBSERVE_PAGE_SCRIPT, timeoutMs: 5000 }],
  ])("maps %s onto a genuine native tool", (name, args, native, expected) => {
    expect(obscuraToolRequest({ name, arguments: args }, "https://example.com/", 10000)).toEqual({ name: native, arguments: expected });
  });
  it("bounds automatic evaluations by the remaining call budget", () => {
    expect(obscuraToolRequest({ name: "agent_browser_get_url" }, "https://example.com/", 123).arguments.timeoutMs).toBe(123);
  });
  it("escapes selectors inside generated read expressions", () => {
    const selector = 'x");fetch("https://evil.example/")';
    expect(obscuraToolRequest({ name: "agent_browser_get_text", arguments: { selector } }, "https://example.com/", 1000).arguments.expression).toContain(JSON.stringify(selector));
  });
  it("refuses navigation without fresh hydration and unsupported screenshot flags", () => {
    expect(() => obscuraToolRequest({ name: "agent_browser_open", arguments: { url: "https://other.example/" } }, "https://example.com/", 1000)).toThrow(/fresh target hydration/);
    expect(() => obscuraToolRequest({ name: "agent_browser_screenshot", arguments: { fullPage: true } }, "https://example.com/", 1000)).toThrow(/Unsupported/);
  });
  it.each(["agent_browser_click", "agent_browser_fill", "agent_browser_upload", "agent_browser_hover", "agent_browser_tab", "browser_set_storage_state"])("escalates %s before any native action", (name) => {
    expect(nativeRequiresEscalation({ name })).toBe(true);
    expect(() => obscuraToolRequest({ name }, "https://example.com/", 1000)).toThrow(NativeBrowserEscalationError);
  });
  it("allows only the exact internal observation script, never arbitrary evaluation", () => {
    expect(nativeRequiresEscalation({ name: "agent_browser_eval", arguments: { script: OBSERVE_PAGE_SCRIPT } })).toBe(false);
    expect(nativeRequiresEscalation({ name: "agent_browser_eval", arguments: { script: "document.querySelector('button').click()" } })).toBe(true);
  });
  it("never advertises native auth import/export or unsupported interactions", async () => {
    const client = fixture();
    await expect(client.rpc("tools/list", {})).rejects.toThrow(/not completed preparation/);
    const listed = { tools: OBSCURA_TOOLS };
    expect(listed.tools.map((tool) => tool.name)).toContain("agent_browser_screenshot");
    expect(listed.tools.every((tool) => !/cookie|storage|click|fill|upload|hover|eval/.test(tool.name))).toBe(true);
  });
  it("fails closed for unregistered native specs and mismatched session identities", async () => {
    const client = fixture();
    expect(obscuraRuntimeClient(client.spec)).toBe(client);
    expect(() => obscuraRuntimeClient({ command: "agent-browser", args: [], env: { AGENT_BROWSER_NAMESPACE: "obscura" } })).toThrow(/not registered/);
    expect(() => obscuraRuntimeClient({ ...client.spec, env: { ...client.spec.env, AGENT_BROWSER_SESSION: "foreign" } })).toThrow(/not registered/);
    await client.close(); expect(() => obscuraRuntimeClient(client.spec)).toThrow(/not registered/);
  });
  it("requires fresh caller authority before invalidating refs for escalation", () => {
    const client = fixture();
    expect(() => client.assertSupported({ name: "agent_browser_click" })).toThrow(/fresh operation authority/);
    expect(() => client.assertSupported({ name: "agent_browser_get_url" }, () => {})).not.toThrow();
    expect(() => client.assertSupported({ name: "agent_browser_click" }, () => {})).toThrow(NativeBrowserEscalationError);
    expect(() => client.assertSupported({ name: "agent_browser_get_url" }, () => {})).toThrow(/generation is closed/);
  });
  it("rechecks physical authority even for tool inventory", async () => {
    let active = true; const client = fixture(() => { if (!active) throw new Error("stale"); }); active = false;
    await expect(client.rpc("tools/list", {})).rejects.toThrow(/stale/);
  });
  it("requires an exact unauthenticated loopback egress endpoint", () => {
    const client = fixture();
    for (const proxyUrl of ["http://user:secret@127.0.0.1:1", "http://example.com:80", "https://127.0.0.1:1", "http://127.0.0.1:1/path"]) {
      expect(() => createObscuraSession({ ...fixtureOptions(), proxyUrl })).toThrow();
    }
    expect(client.spec.env).toEqual({ AGENT_BROWSER_NAMESPACE: "obscura", AGENT_BROWSER_SESSION: "fixture" });
  });
  it.each(["socks5", "socks5h"])("accepts the repository gate's %s protocol", async (scheme) => {
    const client = createObscuraSession({ ...fixtureOptions(), proxyUrl: `${scheme}://127.0.0.1:54321` });
    clients.push(client); expect(client.spec.env.AGENT_BROWSER_NAMESPACE).toBe("obscura");
  });
  it.each([0, 255])("checks a real fragmented SOCKS handshake before native startup (method %i)", async method => {
    let greeting = Buffer.alloc(0);
    const server = createTcpServer(socket => socket.once("data", bytes => {
      greeting = typeof bytes === "string" ? Buffer.from(bytes, "utf8") : Buffer.from(bytes); socket.write(Buffer.from([5]));
      setTimeout(() => socket.end(Buffer.from([method])), 10);
    }));
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); if (!address || typeof address === "string") throw new Error("Missing SOCKS fixture address.");
    const client = createObscuraSession({ ...fixtureOptions(), proxyUrl: `socks5://127.0.0.1:${address.port}` }); clients.push(client);
    try {
      await expect(client.prepare(() => {})).rejects.toThrow(method === 0 ? /binaries do not match/ : /refused SOCKS admission/);
      expect([...greeting]).toEqual([5, 1, 0]);
      await expect(client.ready).rejects.toThrow(/not completed preparation/);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it("uses explicit and packaged resource locations without ambient PATH discovery", () => {
    expect(obscuraBinaryCandidates({ OPENBOT_OBSCURA_BIN: " /qualified/obscura ", OPENBOT_RESOURCES_PATH: "/qualified/resources", OMB_RESOURCES_PATH: "/legacy" })).toEqual(["/qualified/obscura", join(resolve("/qualified/resources"), "browser-engine", "obscura"), "/opt/openbot-browser/obscura-0.2.8/obscura"]);
    expect(obscuraBinaryCandidates({ OMB_RESOURCES_PATH: "/legacy" })).toContain(join(resolve("/legacy"), "browser-engine", "obscura"));
    expect(obscuraBinaryCandidates({ PATH: "/untrusted" })).toEqual(["/opt/openbot-browser/obscura-0.2.8/obscura"]);
  });
  it("does not accept unverified or relative binaries", () => {
    expect(resolveObscuraBinary(["obscura", "/bin/true", "/tmp/missing-native"])).toBeNull();
  });
});

describe("native BrowserRuntime integration", () => {
  it("keeps the inventory honest after runtime augmentation", async () => {
    const client = fixture(), runtime = new BrowserRuntime();
    await expect(runtime.agentRpc("fixture", client.spec, "tools/list", {}, () => {})).rejects.toThrow(/not completed preparation/);
    await runtime.closeAll();
  });
  it("escalates before automatic observations or relay actions", async () => {
    const client = fixture(), runtime = new BrowserRuntime(), rpc = vi.spyOn(client, "rpc");
    await expect(runtime.agentRpc("fixture", client.spec, "tools/call", { name: "agent_browser_hover", arguments: { selector: "button" } }, () => {})).rejects.toThrow(NativeBrowserEscalationError);
    expect(rpc).not.toHaveBeenCalled(); await runtime.closeAll();
  });
  it("never launches an unregistered Qutebrowser namespace through legacy agent-browser", async () => {
    const runtime = new BrowserRuntime();
    await expect(runtime.agentRpc("fixture", { command: process.execPath, args: ["-e", "process.exit(0)"], env: { AGENT_BROWSER_NAMESPACE: "qutebrowser", AGENT_BROWSER_SESSION: "fixture" } }, "tools/list", {}, () => {})).rejects.toThrow(/not registered/);
    await runtime.closeAll();
  });
  it("retains the uncertain latch after native loss and refuses replay during recovery", async () => {
    const client = fixture(), runtime = new BrowserRuntime();
    vi.spyOn(client, "ready", "get").mockReturnValue(Promise.resolve());
    const rpc = vi.spyOn(client, "rpc").mockRejectedValueOnce(new TransportError("fixture lost response"));
    const params = { name: "agent_browser_get_title", arguments: {} };
    await expect(runtime.agentRpc("fixture", client.spec, "tools/call", params, () => {})).resolves.toMatchObject({ isError: true });
    expect(runtime.interrupted("fixture")).toBe(true);
    await expect(runtime.agentRpc("fixture", client.spec, "tools/call", params, () => {})).resolves.toMatchObject({ isError: true });
    expect(runtime.interrupted("fixture")).toBe(true);
    expect(rpc.mock.calls.filter((call) => (call[1] as { name?: string }).name === "agent_browser_get_title")).toHaveLength(1);
    await runtime.closeAll();
  });
  it("does not invalidate a person's browser when a paused agent asks for an unsupported action", async () => {
    const client = fixture(), runtime = new BrowserRuntime();
    await runtime.take("fixture", "person");
    await expect(runtime.agentRpc("fixture", client.spec, "tools/call", { name: "agent_browser_click" }, () => {})).rejects.toThrow(/paused/);
    await expect(client.rpc("tools/list", {})).rejects.toThrow(/not completed preparation/);
    await runtime.closeAll();
  });
  it("passes fresh guards to navigation and its automatic snapshot", async () => {
    const client = fixture(), runtime = new BrowserRuntime(), guard = vi.fn();
    vi.spyOn(client, "ready", "get").mockReturnValue(Promise.resolve());
    const rpc = vi.spyOn(client, "rpc").mockImplementation(async (_method, params, _timeout, current) => {
      expect(current).toBe(guard); current?.();
      const name = (params as { name: string }).name;
      return { content: [{ type: "text", text: name === "agent_browser_snapshot" ? "URL: https://example.com/\nTitle: fixture" : "Navigated" }] };
    });
    await runtime.agentRpc("fixture", client.spec, "tools/call", { name: "agent_browser_open", arguments: { url: "https://example.com/" } }, guard);
    expect(rpc.mock.calls.map((call) => (call[1] as { name: string }).name)).toEqual(["agent_browser_open", "agent_browser_snapshot"]);
    expect(guard.mock.calls.length).toBeGreaterThan(4); await runtime.closeAll();
  });
});

it.runIf(process.platform === "linux")("never signals a different live executable named by a native ownership record", async () => {
  const fs = await import("node:fs/promises"), directory = await mkdtemp(join(tmpdir(), "openbot-native-foreign-owner-")); await chmod(directory, 0o700);
  const current = () => {}, options = fixtureOptions(), scope = { ...options.scope, dataDir: directory };
  const profile = await prepareEmptyNativeProfile(scope, options.aclTools, current), args = ["-e", "setInterval(()=>{},1000)"];
  const child = spawn(process.execPath, args, { stdio: ["ignore", "ignore", "ignore", profile.lockFd] });
  await new Promise<void>((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
  try {
    const stat = await fs.readFile(`/proc/${child.pid}/stat`, "utf8"), started = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/)[19];
    await profile.bindProcess({ pid: child.pid!, started, executable: process.execPath, args }, current);
    await profile.close();
    await expect(purgeObscuraAuthProfiles(directory, scope.botId, current, scope.session)).rejects.toThrow(/qualified executable pair/);
    expect(child.exitCode).toBeNull(); expect(child.signalCode).toBeNull(); expect((await fs.stat(profile.directory)).isDirectory()).toBe(true);
  } finally {
    const exited = new Promise<void>(resolve => { if (child.exitCode !== null || child.signalCode !== null) resolve(); else child.once("exit", () => resolve()); });
    child.kill("SIGKILL"); await exited; await profile.close();
    await purgeObscuraAuthProfiles(directory, scope.botId, current, scope.session); await rm(directory, { recursive: true });
  }
});

const nativeSmokeBinary = process.env.OPENBOT_OBSCURA_SMOKE_BIN?.trim();
const nativeSmokeSkip = process.platform !== "linux" || process.arch !== "x64" ? "requires qualified Linux x64" : !nativeSmokeBinary ? "set OPENBOT_OBSCURA_SMOKE_BIN to the pinned release executable" : !existsSync("/usr/bin/setfacl") || !existsSync("/usr/bin/getfacl") ? "requires /usr/bin/setfacl and /usr/bin/getfacl" : undefined;
it.skipIf(Boolean(nativeSmokeSkip))(`verified Obscura 0.2.8 imports native state and obeys the repository SOCKS gate${nativeSmokeSkip ? ` (${nativeSmokeSkip})` : ""}`, async () => {
  const binary = resolveObscuraBinary([nativeSmokeBinary!]);
  expect(binary, "Both actual executables must match the approved release bytes").toBe(nativeSmokeBinary);
  const dataDir = await mkdtemp(join(tmpdir(), "openbot-obscura-smoke-")); await chmod(dataDir, 0o700);
  let requests = 0, cookieSeen = false, secureWithheld = true, domainSeen = false, denied = false;
  const fixture = createServer((req, res) => {
    requests++; cookieSeen ||= req.headers.cookie?.includes("session=fixture-cookie") ?? false;
    secureWithheld &&= !req.headers.cookie?.includes("__Host-secure");
    res.setHeader("content-type", "text/html");
    res.end('<html><head><title>Native fixture</title></head><body><a href="/next">Next</a><script>document.body.append(" storage="+localStorage.getItem("token"))</script></body></html>');
  });
  await new Promise<void>((resolve) => fixture.listen(0, "127.0.0.1", resolve));
  const address = fixture.address(); if (!address || typeof address === "string") throw new Error("fixture endpoint missing");
  const target = `http://example.com:${address.port}/`, origin = new URL(target).origin;
  const gate = await openGate({ refuseName(destination) { domainSeen ||= destination.host === "example.com"; return destination.host === "example.org" ? "fixture-refused" : null; }, onRefusal() { denied = true; }, resolve: async () => [{ address: "127.0.0.1", family: 4 }], decide: async (destination) => destination.host === "example.com" && destination.port === address.port ? null : "fixture-refused" });
  let client: ObscuraMcpClient | undefined;
  try {
    const key32 = randomBytes(32), current = () => {};
    await saveEncryptedVault(dataDir, "fixture", key32, { version: 1, updatedAt: 1, cookies: [
      { name: "session", value: "fixture-cookie", domain: "example.com", path: "/", expires: 0, httpOnly: true, secure: false, hostOnly: true },
      { name: "__Host-secure", value: "fixture-secure", domain: "example.com", path: "/", expires: 0, httpOnly: true, secure: true, sameSite: "Lax", hostOnly: true },
    ], localStorageByOrigin: { [origin]: { token: "fixture-storage" } } }, "native-smoke");
    client = createObscuraSession({ scope: { namespace: "obscura", dataDir, botId: "fixture", session: "native-smoke", threadId: "fixture-thread", guestId: "fixture-host", connectionId: `native-smoke-${process.pid}`, assertCurrent: current }, key32, aclTools: { setfacl: "/usr/bin/setfacl", getfacl: "/usr/bin/getfacl" }, binary: binary!, env: {}, proxyUrl: `socks5://127.0.0.1:${gate.port}` });
    await expect(client.ready).rejects.toThrow(/not completed preparation/);
    await client.prepare(current); await client.ready;
    expect(requests).toBe(0);
    const bootstrap = (await import("node:fs/promises")).readdir(nativeAuthSessionDirectory(dataDir, "fixture", "native-smoke"));
    expect((await bootstrap).some(name => /^empty-[a-f0-9-]{36}$/.test(name))).toBe(true);
    await expect(client.hydrate("https://example.com/", current)).resolves.toEqual({ hydratedCookies: 2 });
    await expect(client.hydrate(target, current)).resolves.toEqual({ hydratedCookies: 1 });
    const navigated = await client.rpc("tools/call", { name: "agent_browser_open", arguments: { url: target } }, 15000, current);
    expect((navigated as { isError?: boolean }).isError).not.toBe(true);
    const snapshot = JSON.stringify(await client.rpc("tools/call", { name: "agent_browser_snapshot", arguments: {} }, 5000, current));
    expect(snapshot).toContain("Native fixture"); expect(snapshot).toContain("fixture-storage"); expect(snapshot).toMatch(/@n[0-9a-f]+_e\d+/);
    const oldRef = snapshot.match(/@n[0-9a-f]+_e\d+/)![0];
    expect(() => client!.invalidateReferences(() => { throw new Error("revoked actor"); })).toThrow("revoked actor");
    client.invalidateReferences(current);
    const rebound = JSON.stringify(await client.rpc("tools/call", { name: "agent_browser_snapshot", arguments: {} }, 5000, current));
    expect(rebound).toContain("Native fixture"); expect(rebound).toContain("fixture-storage"); expect(rebound).not.toContain(oldRef);
    await expect(client.rpc("tools/call", { name: "agent_browser_get_text", arguments: { selector: oldRef } }, 5000, current)).rejects.toThrow(/references expired/);
    expect(requests).toBeGreaterThan(0); expect(cookieSeen).toBe(true); expect(secureWithheld).toBe(true); expect(domainSeen).toBe(true);
    const beforeRefusal = requests, refusedTarget = `http://example.org:${address.port}/`;
    await client.hydrate(refusedTarget, current);
    await expect(client.rpc("tools/call", { name: "agent_browser_open", arguments: { url: refusedTarget } }, 15000, current)).resolves.toMatchObject({ isError: true });
    expect(denied).toBe(true); expect(requests).toBe(beforeRefusal);
    await client.close(); client = undefined;
    const scope = { namespace: "obscura" as const, dataDir, botId: "fixture", session: "native-smoke", threadId: "fixture-thread", guestId: "fixture-host", connectionId: "crashed-server-fixture", assertCurrent: current };
    const profile = await prepareNativeAuthProfile(scope, key32, target, { setfacl: "/usr/bin/setfacl", getfacl: "/usr/bin/getfacl" }, current);
    const args = ["--storage-dir", profile.directory, "mcp", "--proxy", `socks5h://127.0.0.1:${gate.port}`, "--user-agent", SHARED_BROWSER_UA];
    const transport = new BrowserClient({ command: binary!, args, env: {} }, 5000, 60000, 4, () => {}, () => {}, profile.lockFd);
    const fs = await import("node:fs/promises");
    try {
      await transport.ready;
      const pid = transport.child.pid!;
      const stat = await fs.readFile(`/proc/${pid}/stat`, "utf8"), started = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/)[19];
      const inherited = await fs.stat(`/proc/${pid}/fd/3`), lifetime = await fs.stat(`${profile.directory}.lock`);
      expect([inherited.dev, inherited.ino]).toEqual([lifetime.dev, lifetime.ino]);
      await profile.bindProcess({ pid, started, executable: binary!, args }, current);
      await profile.close();
      const lock = await fs.open(`${profile.directory}.lock`, "r+");
      try { expect(await claimNativeProfileLock(lock.fd, current)).toBe(false); } finally { await lock.close(); }
      await purgeObscuraAuthProfiles(dataDir, "fixture", current, "native-smoke");
      await expect(fs.stat(profile.directory)).rejects.toMatchObject({ code: "ENOENT" });
      let live = false;
      try { const now = await fs.readFile(`/proc/${pid}/stat`, "utf8"), fields = now.slice(now.lastIndexOf(")") + 2).trim().split(/\s+/); live = fields[19] === started && !["Z", "X"].includes(fields[0]); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      expect(live).toBe(false);
    } finally { await transport.stop(); await profile.close(); await purgeObscuraAuthProfiles(dataDir, "fixture", current, "native-smoke"); }
  } finally {
    await client?.close(); await gate.close();
    await new Promise<void>((resolve) => fixture.close(() => resolve())); await rm(dataDir, { recursive: true, force: true });
  }
}, 45000);
