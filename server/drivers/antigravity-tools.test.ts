import { chmodSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ensureDirs } from "../config.ts";
import type { ProviderInstance } from "../contracts.ts";
import * as procs from "../procs.ts";
import { removeTempDir } from "../testing/cleanup.ts";
import { recordEvents, type EventRecorder } from "../testing/events.ts";
import { hostTimeout } from "../testing/host-timeout.ts";
import * as acp from "./antigravity-acp.ts";
import * as nativeTools from "./antigravity-tools.ts";
import { AntigravityDriver } from "./antigravity.ts";

const deadline = nativeTools.antigravityToolDeadline;
const scratch: string[] = [];
let instance: ProviderInstance | undefined, recorder: EventRecorder | undefined;
let children: ReturnType<typeof procs.spawnCli>[] = [];

afterEach(async () => {
  recorder?.stop();
  await instance?.dispose();
  await Promise.all(children.map(child => procs.killCliTree(child, 0)));
  children = [];
  vi.restoreAllMocks();
  for (const directory of scratch.splice(0)) await removeTempDir(directory);
});

async function fixture(mode: "cancel" | "ignore" | "complete" | "other" | "parallel" | "late" | "report") {
  ensureDirs();
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "omb-agy-tool-deadline-")));
  scratch.push(directory);
  const executable = join(directory, "fake-antigravity.cjs"), log = join(directory, "methods.jsonl");
  const harness = join(directory, process.platform === "win32" ? "localharness_external.exe" : "localharness_external");
  writeFileSync(harness, "synthetic harness", { mode: 0o700 });
  // The 1.4.3 ACP server sends native names as titles, flat path arguments and title-less terminal updates.
  writeFileSync(executable, `#!/usr/bin/env node
const fs = require('node:fs');
const input = require('node:readline').createInterface({ input: process.stdin });
const mode = ${JSON.stringify(mode)}, log = ${JSON.stringify(log)};
let promptId, timer;
const send = message => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...message})+'\\n');
const result = (id, value) => send({id, result:value});
const update = value => send({method:'session/update', params:{sessionId:'fixture',update:value}});
const finish = reason => {
 clearInterval(timer);
 result(promptId, {stopReason:reason, usage:{inputTokens:411881, outputTokens:4562, totalTokens:416443,
   cachedReadTokens:349497, thoughtTokens:3978, cachedWriteTokens:0}});
};
input.on('line', line => {
 const request = JSON.parse(line);
 fs.appendFileSync(log, JSON.stringify({method:request.method})+'\\n');
 if(request.method==='initialize') result(request.id,{protocolVersion:1,agentCapabilities:{loadSession:true},authMethods:[{id:'oauth-personal'}]});
 else if(request.method==='session/new') result(request.id,{sessionId:'fixture',models:{currentModelId:'fixture',availableModels:[{modelId:'fixture',name:'Fixture'}]},configOptions:[{id:'model',type:'select',currentValue:'fixture',options:[{value:'fixture',name:'Fixture'}]}]});
 else if(request.method==='session/prompt') {
  promptId=request.id;
  update({sessionUpdate:'tool_call',toolCallId:'native-1',title:mode==='other'?'Running run_command':'Running view_file',kind:mode==='other'?'execute':'read',status:'in_progress',rawInput:{absolute_path:${JSON.stringify(join(directory, "screenshot.png"))}}});
  if(mode==='report') {
   update({sessionUpdate:'tool_call',toolCallId:'native-2',title:'Running view_file',kind:'read',status:'in_progress'});
   update({sessionUpdate:'tool_call',toolCallId:'clock',title:'Running run_command',kind:'execute',status:'in_progress'});
   update({sessionUpdate:'tool_call_update',toolCallId:'clock',status:'completed'});
   setTimeout(()=>{
    update({sessionUpdate:'tool_call_update',toolCallId:'native-1',status:'failed'});
    update({sessionUpdate:'tool_call_update',toolCallId:'native-2',status:'completed'});
    update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'report'}});
    finish('end_turn');
   },850);
   return;
  }
  timer=setInterval(()=>update({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'waiting'}}),20);
  if(mode==='late') {
   update({sessionUpdate:'tool_call_update',toolCallId:'native-1',status:'failed'});
   update({sessionUpdate:'tool_call_update',toolCallId:'native-1',status:'in_progress',title:'Running view_file',kind:'read'});
  }
  if(mode==='parallel') {
   update({sessionUpdate:'tool_call',toolCallId:'web',title:'Running read_url_content',kind:'fetch',status:'in_progress'});
   setTimeout(()=>update({sessionUpdate:'tool_call_update',toolCallId:'web',status:'completed'}),300);
  }
  if(mode==='parallel'||mode==='late') setTimeout(()=>{
   if(mode==='parallel') update({sessionUpdate:'tool_call_update',toolCallId:'native-1',status:'failed'});
   update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'report'}});
   finish('end_turn');
  },620);
  if(mode==='complete'||mode==='other') setTimeout(()=>{
   update({sessionUpdate:'tool_call_update',toolCallId:'native-1',status:'completed'});
   update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done'}});
   finish('end_turn');
  },mode==='other'?900:40);
 } else if(request.method==='session/cancel') { if(mode!=='ignore') finish('cancelled'); }
 else if(request.id!==undefined) result(request.id,{});
});
input.on('close',()=>{ if(mode!=='ignore') { clearInterval(timer); process.exit(0); } });
`, { mode: 0o700 });
  if (process.platform !== "win32") { chmodSync(executable, 0o700); chmodSync(harness, 0o700); }
  const instanceId = `agy-tool-deadline-${mode}`;
  vi.spyOn(acp, "antigravityProfileAuthenticated").mockResolvedValue(true);
  vi.spyOn(nativeTools, "antigravityToolDeadline").mockImplementation(update => {
    const value = deadline(update);
    return value ? { ...value, timeoutMs: 500 } : null;
  });
  const spawn = procs.spawnCli;
  vi.spyOn(procs, "spawnCli").mockImplementation((...args) => {
    const child = spawn(...args);
    children.push(child);
    return child;
  });
  instance = await AntigravityDriver.create({
    instanceId, displayName: "Fixture", enabled: true, environment: {},
    config: { cli: executable, fullAuto: false },
  });
  recorder = recordEvents(instance.adapter);
  return { directory, methods: () => readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line).method) };
}

describe("Antigravity native read cancellation over ACP stdio", () => {
  it.each(["cancel", "ignore"] as const)("fails a read once and sends session/cancel when the engine will %s it", async mode => {
    const f = await fixture(mode);
    const { turnId } = await instance!.adapter.sendTurn({ threadId: "read", text: "read screenshot", cwd: f.directory, model: "fixture" });
    const done = await recorder!.until(event => event.type === "turn.completed" && event.turnId === turnId, 12_000);
    expect(done).toMatchObject({ ok: false, stopReason: "tool_timeout" });
    if (mode === "cancel") {
      expect(done).toMatchObject({ usage: { input: 411881, output: 4562, cachedInput: 349497, reasoning: 3978, cacheWrite: 0 } });
    } else expect(done).not.toHaveProperty("usage");
    expect(f.methods().filter(method => method === "session/cancel")).toHaveLength(1);
    expect(f.methods().filter(method => method === "session/prompt")).toHaveLength(1);
    expect(recorder!.events.filter(event => event.type === "runtime.error")).toEqual([
      expect.objectContaining({ message: expect.stringContaining("file read exceeded"), stalled: true }),
    ]);
    expect(recorder!.events.filter(event => event.type === "turn.completed")).toHaveLength(1);
    if (mode === "ignore") expect(children[0]!.exitCode !== null || children[0]!.signalCode !== null).toBe(true);
  }, hostTimeout(15_000));

  it.each(["complete", "other", "parallel", "late", "report"] as const)("lets a %s operation finish without cancellation", async mode => {
    const f = await fixture(mode);
    const { turnId } = await instance!.adapter.sendTurn({ threadId: "read", text: "read", cwd: f.directory, model: "fixture" });
    expect(await recorder!.until(event => event.type === "turn.completed" && event.turnId === turnId)).toMatchObject({ ok: true });
    expect(f.methods()).not.toContain("session/cancel");
    expect(recorder!.events.filter(event => event.type === "runtime.error")).toEqual([]);
    if (mode === "report") {
      expect(f.methods().filter(method => method === "session/prompt")).toHaveLength(1);
      expect(recorder!.events.filter(e => e.type === "item.completed" && e.itemType === "tool" && e.itemId === "native-2")).toMatchObject([{ ok: true }]);
    }
    if (mode === "parallel" || mode === "late" || mode === "report") {
      expect(recorder!.events.filter(e => e.type === "item.completed" && e.itemType === "tool" && e.itemId === "native-1")).toMatchObject([{ ok: false }]);
      expect(recorder!.events).toContainEqual(expect.objectContaining({ itemType: "assistant_text", text: "report" }));
    }
  });
});
