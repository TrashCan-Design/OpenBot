import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UnverifiedStopError, type SendTurnInput, type TextGenerationOptions } from "../contracts.ts";
import { WORKER_IMAGE_BYTES, type WorkerImage } from "../../shared/execution-worker.ts";
import { killCliTree, spawnCli } from "../procs.ts";
import { chatImage } from "./chat-images.ts";

type BackgroundFlag = "--tools" | "--no-session-persistence" | "--strict-mcp-config" | "--setting-sources";

export function isolatedCallAvailable(isolated: boolean, supports: (flag: BackgroundFlag) => boolean): boolean {
  return isolated && supports("--tools") && supports("--no-session-persistence") &&
    supports("--strict-mcp-config") && supports("--setting-sources");
}

export const BACKGROUND_CALL_TIMEOUT_MS = 60_000;

/** No extended thinking and none of the person's hooks. Claude CLI 2.1.303: only this setting keeps Haiku 5.5 from thinking;
 * MAX_THINKING_TOKENS=0 still left it thinking on about half the calls, and any --effort turns thinking back on. */
export const BACKGROUND_SETTINGS = JSON.stringify({ alwaysThinkingEnabled: false, disableAllHooks: true });

/** Isolated like a turn (no MCP servers, user or local settings) and with no built-in tools, each flag only where the CLI accepts it. */
export function backgroundCallArgs(input: {
  model: string;
  outputFormat: "json" | "text" | "stream-json";
  supports: (flag: BackgroundFlag) => boolean;
  /** False while OMB_CLAUDE_INHERIT_USER_CONFIG asks for the person's own setup. */
  isolated: boolean;
}): string[] {
  const args = ["-p", "--model", input.model, "--output-format", input.outputFormat, "--settings", BACKGROUND_SETTINGS];
  if (input.supports("--tools")) args.push("--tools", "");
  if (input.supports("--no-session-persistence")) args.push("--no-session-persistence");
  if (input.isolated) {
    if (input.supports("--strict-mcp-config")) args.push("--strict-mcp-config");
    if (input.supports("--setting-sources")) args.push("--setting-sources", "project");
  }
  return args;
}

/** Runs in an empty temp folder so no project settings or files leak in; the caller removes it once settled. */
export function spawnBackgroundCall(cli: string, args: string[], env: NodeJS.ProcessEnv, settingsFile = false) {
  const cwd = mkdtempSync(join(tmpdir(), "omb-claude-background-"));
  const removeCwd = () => { try { rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {} };
  try {
    if (settingsFile) {
      const file = join(cwd, "settings.json");
      writeFileSync(file, BACKGROUND_SETTINGS, { flag: "wx", mode: 0o600 });
      args = args.with(args.indexOf("--settings") + 1, file);
    }
    return { child: spawnCli(cli, args, { cwd, stdio: ["pipe", "pipe", "pipe"], env, botWork: true }), removeCwd };
  } catch (error) {
    removeCwd();
    throw error;
  }
}


export function runBackgroundCall(cli: string, env: NodeJS.ProcessEnv, prompt: string,
  { model, signal, onUsage, timeoutMs }: TextGenerationOptions & { model: string },
  isolated: boolean, supports: (flag: BackgroundFlag) => boolean, images?: WorkerImage[], effort?: SendTurnInput["effort"]): Promise<string> {
  const imageInput = images?.length ? (() => {
    if (images.length > 4 || images.reduce((total, item) => total + item.data.length * 3 / 4, 0) > WORKER_IMAGE_BYTES + 8) {
      throw new Error("Laptop image budget exceeded");
    }
    for (const item of images) chatImage(item);
    return JSON.stringify({ type: "user", message: { role: "user", content: [
      ...images.map(item => ({ type: "image", source: { type: "base64", media_type: item.mimeType, data: item.data } })),
      { type: "text", text: prompt },
    ] } }) + "\n";
  })() : undefined;
  const args = backgroundCallArgs({ model, outputFormat: imageInput ? "stream-json" : onUsage ? "json" : "text", supports, isolated });
  if (effort) args.push("--effort", effort);
  if (imageInput) args.push("--input-format", "stream-json", "--verbose");
  return new Promise((resolve, reject) => {
    const { child, removeCwd } = spawnBackgroundCall(cli, args, env, !!imageInput);
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      removeCwd();
      if (error) reject(error);
      else resolve(stdout.trim());
    };
    let stopping = false;
    const stop = (error: Error) => {
      if (settled || stopping) return;
      stopping = true;
      void killCliTree(child).then(stopped => finish(stopped ? error : new UnverifiedStopError()),
        () => finish(new UnverifiedStopError()));
    };
    const onAbort = () => stop(new Error("Claude review aborted"));
    const timer = setTimeout(() => stop(new Error("Claude review timed out")), timeoutMs ?? BACKGROUND_CALL_TIMEOUT_MS);
    timer.unref?.();
    child.stdin.on("error", stop);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stopping || settled) return;
      stdout += chunk;
      if (stdout.length > 1_000_000) stop(new Error("Claude review output exceeded 1 MB"));
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-8_192);
    });
    child.on("error", error => child.pid ? stop(error) : finish(error));
    child.on("close", (code) => {
      if (settled || stopping) return;
      if (imageInput) {
        try {
          if (!stdout.trim()) throw new Error(`Claude image response was empty (exit ${code})`);
          const frames = stdout.trim().split("\n").map(line => {
            try { return JSON.parse(line); }
            catch { throw new Error(`Claude returned a malformed image response frame (${line.length} characters)`); }
          });
          let answer = "";
          let result: { is_error?: boolean; usage?: { input_tokens?: number; output_tokens?: number;
            cache_read_input_tokens?: number }; modelUsage?: Record<string, unknown>; total_cost_usd?: number } | undefined;
          for (const frame of frames) {
            if (frame.type === "stream_event" && frame.event?.type === "content_block_start" && frame.event.content_block?.type === "tool_use") {
              throw new UnverifiedStopError();
            }
            if (frame.type === "assistant") {
              const blocks = frame.message?.content;
              if (!Array.isArray(blocks)) throw new Error("Claude returned invalid image response");
              if (blocks.some(block => block.type === "tool_use")) throw new UnverifiedStopError();
              answer += blocks.filter(block => block.type === "text" && typeof block.text === "string")
                .map(block => block.text).join("");
            }
            if (frame.type === "result" && !frame.origin) result = frame;
          }
          if (!result || result.is_error || !answer.trim()) throw new Error("Claude image response did not complete");
          const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
          const cachedInput = count(result.usage?.cache_read_input_tokens);
          const models = result.modelUsage && typeof result.modelUsage === "object" && !Array.isArray(result.modelUsage)
            ? Object.keys(result.modelUsage) : [];
          onUsage?.({ model: models.length === 1 ? models[0]! : model,
            input: count(result.usage?.input_tokens), output: count(result.usage?.output_tokens), cachedInput,
            costUsd: count(result.total_cost_usd) });
          stdout = answer;
        } catch (error) {
          finish(error instanceof Error ? error : new Error("Claude returned invalid image response"));
          return;
        }
      } else if (onUsage) {
        try {
          const result = JSON.parse(stdout);
          if (!result || result.type !== "result") throw new Error("Claude text generation returned no result");
          const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
          const cachedInput = count(result.usage?.cache_read_input_tokens);
          const inputs = [count(result.usage?.input_tokens), cachedInput, count(result.usage?.cache_creation_input_tokens)]
            .filter((value): value is number => value !== undefined);
          const models = result.modelUsage && typeof result.modelUsage === "object" && !Array.isArray(result.modelUsage)
            ? Object.keys(result.modelUsage) : [];
          onUsage({
            model: models.length === 1 ? models[0]! : models.find(candidate => candidate === model || candidate.startsWith(`${model}-`)) ?? model,
            input: inputs.length ? inputs.reduce((sum, value) => sum + value, 0) : undefined,
            output: count(result.usage?.output_tokens),
            cachedInput,
            costUsd: count(result.total_cost_usd),
          });
          if (result.is_error === true) throw new Error(typeof result.result === "string" && result.result.trim() ? result.result : stderr.trim() || "Claude text generation failed");
          if (typeof result.result !== "string") throw new Error("Claude text generation returned no text");
          stdout = result.result;
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
          return;
        }
      }
      if (code === 0) finish();
      else finish(new Error(stderr.trim() || stdout.trim().slice(0, 500) || `Claude review exited ${code}`));
    });
    if (signal?.aborted) onAbort();
    else {
      signal?.addEventListener("abort", onAbort, { once: true });
      child.stdin.end(imageInput ?? prompt);
    }
  });
}
