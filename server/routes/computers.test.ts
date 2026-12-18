// The mocked removal stands in for docker-over-SSH: these tests pin which aliases may reach it.
import type { IncomingMessage, ServerResponse } from "node:http";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { AppConfig } from "../config.ts";
import type { RequestAuth } from "../request-auth.ts";
import { sharedVpsOwnerId } from "../shared-vps.ts";
import type { BotRecord } from "../store.ts";
import * as vps from "../vps-computer.ts";
import { createComputerRoutes, type ComputerRouteDeps } from "./computers.ts";
import { PASS, type RouteContext } from "./table.ts";
import { containerComputerScreenshot, containerComputerStatus, perBotLocalVmTarget, SHARED_LOCAL_VM_TARGET } from "../container-computer.ts";

vi.mock("../container-computer.ts", async importOriginal => ({ ...await importOriginal<typeof import("../container-computer.ts")>(), containerComputerStatus: vi.fn(), containerComputerScreenshot: vi.fn() }));

vi.mock("../vps-computer.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../vps-computer.ts")>();
  return { ...actual, removeManagedVpsComputer: vi.fn(), replaceSharedVpsComputer: vi.fn() };
});

const remove = vi.mocked(vps.removeManagedVpsComputer);
const CONTAINER = "openmausbot-vps-test-abc123";

beforeEach(() => {
  remove.mockReset();
  remove.mockResolvedValue({ removed: true, name: CONTAINER });
});

function fixture(bots: BotRecord[], cfg: AppConfig) {
  // Only what the VPS remove endpoint touches; any other dependency is absent, and a route that reached for one would throw.
  const deps = {
    store: { bot: () => null, bots, sections: [] },
    cfg,
    computerProviderConfigTransitions: new Set(),
    managedComputerOwners: () => [],
    claimManagedVpsMutation: () => () => {},
    teamComputers: { list: () => [] },
    routines: () => null,
  } as unknown as ComputerRouteDeps;
  const handler = createComputerRoutes(deps);
  const postRemove = async (body: Record<string, unknown>) => {
    const sent: Array<{ status: number; body: any }> = [];
    const out = await handler({
      req: { headers: { "content-type": "application/json" } } as unknown as IncomingMessage,
      res: {} as ServerResponse,
      url: new URL(`http://localhost/api/computers/vps/${CONTAINER}/remove`),
      path: `/api/computers/vps/${CONTAINER}/remove`,
      method: "POST",
      auth: { kind: "loopback", scopes: ["admin"] } as RequestAuth,
      json: ((_res: ServerResponse, status: number, response: unknown) => {
        sent.push({ status, body: response });
      }) as RouteContext["json"],
      readBody: (async () => body) as RouteContext["readBody"],
    });
    expect(out).not.toBe(PASS);
    expect(sent).toHaveLength(1);
    return sent[0]!;
  };
  return { postRemove };
}

const cfgWith = (sshAlias: string): AppConfig => ({ vps: { sshAlias } }) as AppConfig;
const botWith = (vpsAlias?: string): BotRecord => ({ id: "bot-1", vpsAlias }) as BotRecord;

describe("POST /api/computers/vps/:name/remove", () => {
  it("refuses an alias no bot or default uses without touching SSH", async () => {
    const { postRemove } = fixture([botWith("alpha-vps")], cfgWith("production-vps"));

    const refused = await postRemove({ confirmName: CONTAINER, alias: "foreign-vps" });

    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/default server or a bot's own SSH alias/);
    expect(remove).not.toHaveBeenCalled();
  });

  it("lets a bot's own alias and the default through to removal", async () => {
    const { postRemove } = fixture([botWith("alpha-vps")], cfgWith("production-vps"));

    const perBot = await postRemove({ confirmName: CONTAINER, alias: "alpha-vps" });

    expect(perBot.status).toBe(200);
    expect(remove).toHaveBeenCalledWith({ vps: { sshAlias: "alpha-vps" } }, [], CONTAINER, CONTAINER);

    remove.mockClear();
    const fallback = await postRemove({ confirmName: CONTAINER, alias: "production-vps" });

    expect(fallback.status).toBe(200);
    expect(remove).toHaveBeenCalledWith({ vps: { sshAlias: "production-vps" } }, [], CONTAINER, CONTAINER);
  });

  it("keeps using the default server when no alias is given", async () => {
    const cfg = cfgWith("production-vps");
    const { postRemove } = fixture([botWith("alpha-vps")], cfg);

    const removed = await postRemove({ confirmName: CONTAINER });

    expect(removed.status).toBe(200);
    expect(remove).toHaveBeenCalledWith(cfg, [], CONTAINER, CONTAINER);
  });
});

describe("shared VPS replacement authorization", () => {
  function replacement() {
    const bot = { id: "scout", computer: "cloud", cloudBackend: "vps", vpsDesktopMode: "shared" } as BotRecord;
    const cfg = cfgWith("production"), owner = sharedVpsOwnerId("production");
    const release = vi.fn(), claim = vi.fn(() => release);
    const state = { live: true, named: false, idle: true };
    const route = createComputerRoutes({
      cfg, store: { bot: () => bot }, sessions: { isLive: () => state.live },
      namedProfileDesktop: () => state.named, claimManagedVpsMutation: claim,
      computerLifecycleBusyBots: new Set(), computerProviderConfigTransitions: new Set(),
      assertSharedVpsIdle: () => { if (!state.idle) throw Object.assign(new Error("busy"), { status: 409 }); },
    } as unknown as ComputerRouteDeps);
    const url = new URL("http://fixture/api/bots/scout/computer/replace");
    const json = vi.fn();
    const req = { headers: { "content-type": "application/json" }, aborted: false };
    const post = (scope = "admin") => route({
      req, res: {}, url, path: url.pathname, method: "POST", json,
      auth: { kind: "session", session: { id: "paired" }, scopes: [scope] },
      readBody: async () => ({ confirmName: vps.vpsContainerName(owner), containerId: "a".repeat(64) }),
    } as unknown as RouteContext);
    return { post, state, cfg, req, bot, claim, release, json };
  }

  it("rejects clients and non-JSON requests before claiming the desktop", async () => {
    const f = replacement();
    await f.post("client");
    expect(f.json).toHaveBeenLastCalledWith({}, 403, expect.anything());
    f.req.headers["content-type"] = "text/plain";
    await f.post();
    expect(f.json).toHaveBeenLastCalledWith({}, 415, expect.anything());
    expect(f.claim).not.toHaveBeenCalled();
  });

  it.each(["session", "alias", "mode", "profile", "place", "request", "busy"])("rechecks %s before removing the confirmed desktop", async change => {
    const f = replacement();
    vi.mocked(vps.replaceSharedVpsComputer).mockImplementationOnce(async (_cfg, _id, _container, current) => {
      current();
      if (change === "session") f.state.live = false;
      if (change === "alias") f.cfg.vps!.sshAlias = "other-host";
      if (change === "mode") f.bot.vpsDesktopMode = "per-bot";
      if (change === "profile") f.state.named = true;
      if (change === "place") f.bot.computer = "browser";
      if (change === "request") f.req.aborted = true;
      if (change === "busy") f.state.idle = false;
      current();
      throw new Error("replacement proceeded after authority changed");
    });
    await expect(f.post()).rejects.toMatchObject({ status: 409 });
    expect(f.release).toHaveBeenCalledOnce();
    expect(f.json).not.toHaveBeenCalled();
  });
});

describe("lease-bound Local VM joins", () => {
  const lease = "fixture-control-lease-0123456789";
  function joinFixture(shared = false) {
    const bot = { id: "scout", threadId: "thread" } as BotRecord, target = shared ? SHARED_LOCAL_VM_TARGET : perBotLocalVmTarget(bot.id);
    let owns = true;
    const status = { ready: true, managed: true, container: "running", network: "loopback", target_key: target.key, viewer_port: shared ? 6901 : null, viewer_url: shared ? "http://127.0.0.1:6901/vnc.html#password=fixture" : "", imageMatches: true, security: "hardened", persistence: "durable" } as Awaited<ReturnType<typeof containerComputerStatus>>;
    vi.mocked(containerComputerStatus).mockResolvedValue(status);
    const deps = { cfg: { localVm: { mode: shared ? "shared" : "per-bot" } }, store: { bots: [bot], bot: () => bot }, routines: () => null, controlLeaseIdSchema: z.string().min(16).max(120).regex(/^[A-Za-z0-9_-]+$/),
      computerPreviewBot: () => bot, computerPreviewSurface: async () => "vm", localVmTargetForStatus: () => target,
      computerControl: { ownsLease: () => owns }, botComputerControlKey: () => "seat", localVmIdleFor: () => ({ touch() {} }),
    } as unknown as ComputerRouteDeps;
    const route = createComputerRoutes(deps);
    const open = async (withThread = true) => {
      const url = new URL(`http://fixture/api/bots/scout/local-computer/join?${withThread ? "threadId=thread&" : ""}controlLeaseId=${lease}`);
      let sent: { status: number; body: any } | undefined;
      await route({ req: { headers: { "content-type": "application/json", "x-openmausbot-companion": "1" } }, res: { setHeader() {} }, url, path: url.pathname, method: "POST", auth: { kind: "loopback", scopes: ["admin"] }, json: (_res: ServerResponse, status: number, body: unknown) => { sent = { status, body }; } } as unknown as RouteContext);
      return sent!;
    };
    return { open, revoke: () => { owns = false; }, status, deps, bot };
  }

  it("returns an authenticated socket route for a native guest with no published viewer port", async () => {
    const fixture = joinFixture(), result = await fixture.open();
    expect(result.status).toBe(200);
    expect(result.body.socketPath).toMatch(/^api\/desktop-viewer\/local\/bot-[a-f0-9]{64}\/websockify\?/);
    expect(result.body.socketPath).toContain(`botId=scout&threadId=thread&controlLeaseId=${lease}`);
    expect(result.body.joinUrl).toBeUndefined();
  });

  it("pins the resolved default thread in a paired join descriptor when the request omits it", async () => {
    const result = await joinFixture().open(false);
    expect(result.status).toBe(200);
    expect(new URL(result.body.socketPath, "http://fixture").searchParams.get("threadId")).toBe("thread");
  });

  it("refuses an ordinary shared desktop and refuses a dedicated lease revoked during inspection", async () => {
    const shared = joinFixture(true); vi.mocked(containerComputerStatus).mockClear();
    expect((await shared.open()).status).toBe(409); expect(containerComputerStatus).not.toHaveBeenCalled();
    const fixture = joinFixture();
    vi.mocked(containerComputerStatus).mockImplementation(async () => { fixture.revoke(); return fixture.status; });
    expect((await fixture.open()).status).toBe(409);
  });

  it("prepares a dedicated profile guest in pool mode under the captured lease before inspection", async () => {
    const fixture = joinFixture(), order: string[] = [];
    fixture.deps.cfg.localVm!.mode = "pool"; fixture.bot.browserProfile = "work";
    fixture.deps.prepareProfileDesktop = vi.fn(async (_bot, thread, current) => { expect(thread).toBe("thread"); current(); order.push("prepare"); });
    vi.mocked(containerComputerStatus).mockImplementation(async () => { order.push("inspect"); return fixture.status; });
    expect((await fixture.open()).status).toBe(200);
    expect(order).toEqual(["prepare", "inspect"]);
    fixture.deps.prepareProfileDesktop = async (_bot, _thread, current) => { fixture.revoke(); current(); };
    expect((await fixture.open()).status).toBe(409);
    expect(order).toEqual(["prepare", "inspect"]);
  });

  it("recognizes x-openbot-companion as primary and x-openmausbot-companion as fallback", async () => {
    const bot = { id: "scout", threadId: "thread" } as BotRecord, target = perBotLocalVmTarget(bot.id);
    const status = { ready: true, managed: true, container: "running", network: "loopback", target_key: target.key, viewer_port: 6901, viewer_url: "http://127.0.0.1:6901/vnc.html#password=fixture", imageMatches: true, security: "hardened", persistence: "durable" } as Awaited<ReturnType<typeof containerComputerStatus>>;
    vi.mocked(containerComputerStatus).mockResolvedValue(status);
    const deps = { cfg: { localVm: { mode: "per-bot" } }, store: { bots: [bot], bot: () => bot }, routines: () => null, controlLeaseIdSchema: z.string().min(16).max(120).regex(/^[A-Za-z0-9_-]+$/),
      computerPreviewBot: () => bot, computerPreviewSurface: async () => "vm", localVmTargetForStatus: () => target,
      computerControl: { ownsLease: () => true }, botComputerControlKey: () => "seat", localVmIdleFor: () => ({ touch() {} }),
    } as unknown as ComputerRouteDeps;
    const route = createComputerRoutes(deps);
    const call = async (extraHeaders: Record<string, string>) => {
      const url = new URL(`http://fixture/api/bots/scout/local-computer/join?threadId=thread&controlLeaseId=${lease}`);
      let sent: { status: number; body: any } | undefined;
      await route({ req: { headers: { "content-type": "application/json", ...extraHeaders } }, res: { setHeader() {} }, url, path: url.pathname, method: "POST", auth: { kind: "loopback", scopes: ["admin"] }, json: (_res: ServerResponse, status: number, body: unknown) => { sent = { status, body }; } } as unknown as RouteContext);
      return sent!;
    };
    expect((await call({ "x-openbot-companion": "1" })).body.socketPath).toMatch(/^api\/desktop-viewer\/local\//);
    expect((await call({ "x-openmausbot-companion": "1" })).body.socketPath).toMatch(/^api\/desktop-viewer\/local\//);
    expect((await call({})).body.joinUrl).toBe(status.viewer_url);
  });
});

describe("local-computer screenshot surface and audience checks", () => {
  it("resolves the active thread unconditionally when threadId is omitted and checks surface and team audience", async () => {
    vi.mocked(containerComputerScreenshot).mockReset().mockResolvedValue("data:image/png;base64,FRAME");
    const bot = { id: "scout", threadId: "private-thread" } as BotRecord;
    const target = perBotLocalVmTarget("scout");
    const touch = vi.fn();
    let surface = "vm";
    let audienceError: Error | null = null;
    const computerPreviewSurface = vi.fn(async () => surface);
    const localVmTargetForStatus = vi.fn(() => {
      if (audienceError) throw audienceError;
      return target;
    });
    const route = createComputerRoutes({
      cfg: {},
      store: { bots: [bot], bot: () => bot },
      routines: () => null,
      computerPreviewBot: () => bot,
      computerPreviewSurface,
      localVmTargetForStatus,
      localVmIdleFor: () => ({ touch }),
    } as unknown as ComputerRouteDeps);
    const postScreenshot = async (query = "") => {
      const url = new URL(`http://fixture/api/bots/scout/local-computer/screenshot${query}`);
      let sent: { status: number; body: any } | undefined;
      await route({ req: { headers: {} }, res: { setHeader() {} }, url, path: url.pathname, method: "POST", auth: { kind: "loopback", scopes: ["admin"] }, json: (_res: ServerResponse, status: number, body: unknown) => { sent = { status, body }; } } as unknown as RouteContext);
      return sent!;
    };

    surface = "cloud";
    const wrongSurface = await postScreenshot();
    expect(wrongSurface.status).toBe(409);
    expect(computerPreviewSurface).toHaveBeenCalledWith(bot, "private-thread");
    expect(localVmTargetForStatus).toHaveBeenCalledWith("scout", "private-thread");
    expect(containerComputerScreenshot).not.toHaveBeenCalled();

    surface = "vm";
    audienceError = Object.assign(new Error("Shared browser desktops are available only to team conversations."), { status: 409 });
    await expect(postScreenshot()).rejects.toMatchObject({ status: 409 });
    expect(containerComputerScreenshot).not.toHaveBeenCalled();

    audienceError = null;
    const ok = await postScreenshot();
    expect(ok).toEqual({ status: 200, body: { image: "data:image/png;base64,FRAME" } });
    expect(touch).toHaveBeenCalledOnce();
  });
});

describe("disabled Team Boat routes", () => {
  it.each([
    ["GET", "/api/team-computers"],
    ["POST", "/api/team-computers"],
    ["PATCH", "/api/team-computers/tc-1"],
    ["POST", "/api/team-computers/tc-1/join"],
    ["GET", "/api/team-computers/tc-1/control"],
  ])("returns 410 for %s %s", async (method, path) => {
    const route = createComputerRoutes({
      cfg: {}, store: { bots: [], bot: () => null, sections: [] }, routines: () => null,
    } as unknown as ComputerRouteDeps);
    const url = new URL(`http://fixture${path}`);
    let sent: { status: number; body: any } | undefined;
    await route({
      req: { headers: {} }, res: { setHeader() {} }, url, path, method,
      auth: { kind: "loopback", scopes: ["admin"] },
      json: (_res: ServerResponse, status: number, body: unknown) => { sent = { status, body }; },
    } as unknown as RouteContext);
    expect(sent).toEqual({ status: 410, body: { error: "Boat is unavailable in OpenBot" } });
  });
});


it.each(["surface", "audience", "profile", "target", "thread", "session", "aborted"])("does not publish captured pixels after %s changes", async change => {
  let bot = { id: "scout", threadId: "thread", browserProfile: "work" } as BotRecord;
  let target = perBotLocalVmTarget(bot.id), surface = "vm", authorized = true, live = true;
  let captured!: (image: string) => void, entered!: () => void;
  const capturing = new Promise<void>(resolve => { entered = resolve; });
  vi.mocked(containerComputerScreenshot).mockImplementationOnce(() => { entered(); return new Promise<string>(resolve => { captured = resolve; }); });
  const route = createComputerRoutes({ cfg: {}, store: { bots: [bot], bot: () => bot }, routines: () => null,
    computerPreviewBot: () => bot, computerPreviewSurface: async () => surface,
    localVmTargetForStatus: () => { if (!authorized) throw Object.assign(new Error("audience changed"), { status: 409 }); return target; },
    localVmIdleFor: () => ({ touch() {} }), sessions: { isLive: () => live },
  } as unknown as ComputerRouteDeps);
  const url = new URL("http://fixture/api/bots/scout/local-computer/screenshot"), req = { headers: {}, aborted: false };
  let sent: { status: number; body: any } | undefined;
  const pending = route({ req, res: { setHeader() {} }, url, path: url.pathname, method: "POST", auth: { kind: "session", session: { id: "s" }, scopes: ["admin"] },
    json: (_res: ServerResponse, status: number, body: unknown) => { sent = { status, body }; },
  } as unknown as RouteContext);
  await capturing;
  if (change === "surface") surface = "cloud";
  if (change === "audience") authorized = false;
  if (change === "profile") bot = { ...bot, browserProfile: "other" };
  if (change === "target") target = perBotLocalVmTarget("other");
  if (change === "thread") bot = { ...bot, threadId: "replacement" };
  if (change === "session") live = false;
  if (change === "aborted") req.aborted = true;
  const outcome = change === "audience" ? expect(pending).rejects.toMatchObject({ status: 409 }) : pending;
  captured("data:image/png;base64,U0VDUkVU"); await outcome;
  if (change === "audience") expect(sent).toBeUndefined(); else expect(sent).toMatchObject({ status: 409 });
  expect(JSON.stringify(sent ?? null)).not.toContain("U0VDUkVU");
});
