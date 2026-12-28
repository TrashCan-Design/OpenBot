import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";

it.skipIf(process.platform === "win32")("recovers only a selected and still unchanged private skill, disabled, with a live owner", async () => {
  const fixture = await launchVerificationServer(process.env);
  const { url, dataDir } = fixture.info;
  async function post(path: string, body: unknown, status: number, token?: string) {
    const response = await fetch(url + path, { method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } });
    const result = await response.json();
    expect(response.status, JSON.stringify(result)).toBe(status);
    return result;
  }
  async function pair(scopes: string[]) {
    const { code } = z.object({ code: z.string() }).parse(await post("/api/auth/pairing", { scopes }, 200));
    return z.object({ token: z.string() }).parse(await post("/api/auth/pair", { code }, 200)).token;
  }
  try {
    const owner = await pair(["admin", "client"]);
    const phone = await pair(["client"]);
    const { bot } = await runControlOmb(["new-bot", "--name", "Maple", "--url", url]) as { bot: { id: string } };
    const endpoint = `/api/bots/${bot.id}/skill-recovery`;
    const call = (body: unknown, status = 200) => post(endpoint, body, status, owner);
    const listing = url + `/api/bots/${bot.id}/skills`;
    expect(await (await fetch(listing, { headers: { authorization: "Bearer " + owner } })).json()).toMatchObject({ canRecover: true });
    expect(await (await fetch(listing)).json()).not.toHaveProperty("canRecover");
    const skills = join(dataDir, "workspaces", bot.id, "skills");
    const state = join(dataDir, "skill-state", bot.id);
    const manifest = join(state, "skills.json");
    const path = join(skills, "weekly-report", "SKILL.md");
    const scan = { action: "scan" };
    const preview = { action: "preview", name: "weekly-report" };
    const readPreview = async () => z.object({ text: z.string(), revision: z.string() }).parse(await call(preview));
    const original = "---\nname: weekly-report\ndescription: Write the weekly report.\n---\nPrepare the report.";
    await post(endpoint, scan, 403, phone);
    await post(endpoint, scan, 404);
    if (existsSync(skills)) renameSync(skills, skills + "-away");
    await call(scan, 409);
    expect(existsSync(skills)).toBe(false);
    mkdirSync(join(skills, "weekly-report"), { recursive: true });
    writeFileSync(path, original);
    symlinkSync(join(skills, "weekly-report"), join(skills, "alias"));
    mkdirSync(join(skills, "linked"));
    linkSync(path, join(skills, "linked", "SKILL.md"));
    expect(await call(scan)).toEqual({ names: [] });
    await call(preview, 409);
    renameSync(path, path + ".old");
    renameSync(path + ".old", join(dataDir, "old"));
    writeFileSync(path, original);
    expect(await call(scan)).toEqual({ names: ["weekly-report"] });
    await call({ ...preview, name: "alias" }, 409);
    await call({ ...preview, name: "../weekly-report" }, 400);
    const first = await readPreview();
    expect(first.text).toBe(original);
    expect(existsSync(manifest)).toBe(false);
    const confirm = (revision: string, status: number) => call({ action: "recover", name: preview.name, revision }, status);
    writeFileSync(path, original + " Another instruction.");
    await confirm(first.revision, 409);
    writeFileSync(path, original);
    await confirm(first.revision, 409);
    mkdirSync(state, { recursive: true });
    const second = await readPreview();
    writeFileSync(manifest, "{");
    await confirm(second.revision, 409);
    expect(readFileSync(manifest, "utf8")).toBe("{");
    writeFileSync(manifest, "{}");
    const { revision } = await readPreview();
    expect(await confirm(revision, 200)).toEqual({ recovered: preview.name });
    await confirm(revision, 409);
    expect(await call(scan)).toEqual({ names: [] });
    const saved = JSON.parse(readFileSync(manifest, "utf8"));
    expect(saved[preview.name]).toMatchObject({ enabled: false, source: "local-recovery" });
    expect(readFileSync(path, "utf8")).toBe(original);
    const skillUrl = listing + "/" + preview.name;
    const headers = { authorization: "Bearer " + owner, "content-type": "application/json" };
    const enable = async (recoveryToken?: string) => (await fetch(skillUrl, {
      method: "PATCH", headers, body: JSON.stringify({ enabled: true, recoveryToken }),
    })).status;
    expect(await enable()).toBe(409);
    expect(await enable("invalid")).toBe(409);
    const review = await fetch(skillUrl + "?reviewRecovered=1", { headers });
    expect(review.status).toBe(200);
    const checked = z.object({ text: z.string(), recoveryToken: z.string() }).parse(await review.json());
    expect(checked.text).toBe(original);
    expect(await enable(checked.recoveryToken)).toBe(200);
    expect(JSON.parse(readFileSync(manifest, "utf8"))[preview.name].enabled).toBe(true);
    expect(readFileSync(fixture.info.logPath, "utf8")).not.toContain(original);
    await post("/api/auth/logout", {}, 200, owner);
    await call(scan, 401);
  } finally {
    await fixture.close();
  }
}, 60_000);
