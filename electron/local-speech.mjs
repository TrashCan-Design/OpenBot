import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";

export function installDesktopSpeech({ ipcMain, localOrHome, packaged }) {
  if (process.platform !== "win32") return;
  const resourcesPath = packaged ? process.resourcesPath : join(import.meta.dirname, "..", "dist-native");
  return installLocalSpeech({ ipcMain, localOrHome, resourcesPath });
}

export function installLocalSpeech({ ipcMain, localOrHome, resourcesPath, launch = spawn }) {
  const folder = join(resourcesPath, "local-voice");
  let current;
  const channel = "local-speech:run";
  ipcMain.handle(channel, localOrHome(channel, (event, request) => {
    const { id, mode, text } = request ?? {};
    const owner = event.sender;
    if (event.senderFrame && event.senderFrame !== owner.mainFrame) return false;
    if (typeof id !== "string" || !/^[\da-f-]{36}$/.test(id) || owner.isDestroyed()) return false;
    if (mode === "cancel" || mode === "finish") {
      if (current?.owner !== owner || current.id !== id) return false;
      if (mode === "cancel") current.stop();
      else current.finish();
      return true;
    }
    if (mode !== "listen" && !(mode === "read" && typeof text === "string" && text.length <= 1200)) return false;
    if (current && current.owner !== owner) return false;
    current?.stop();
    return new Promise((resolve) => {
      const child = launch(join(folder, "python.exe"), ["-I", "-B", "-u", join(folder, "worker.py")], {
        cwd: folder, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
      });
      const lines = createInterface({ input: child.stdout });
      const stop = () => {
        if (current?.child !== child) return;
        child.kill();
        done(false);
      };
      const timer = setTimeout(stop, mode === "listen" ? 90_000 : 180_000);
      const done = ok => {
        if (current?.child !== child) return;
        current = undefined;
        clearTimeout(timer);
        lines.close();
        for (const name of ["destroyed", "did-start-navigation", "render-process-gone"]) owner.off(name, stop);
        resolve(ok);
      };
      current = { id, child, owner, stop, finish: () => { if (!child.stdin.writableEnded) child.stdin.end("\n"); } };
      for (const name of ["destroyed", "did-start-navigation", "render-process-gone"]) owner.on(name, stop);
      child.once("error", stop);
      child.stdin.on("error", stop);
      child.once("close", code => done(code === 0));
      lines.on("line", line => {
        if (current?.child !== child || owner.isDestroyed() || mode !== "listen") return;
        try {
          const result = JSON.parse(line);
          if (result.ready || typeof result.text === "string" || Number.isFinite(result.level)) owner.send("local-speech:update", { ...result, id });
        } catch { stop(); }
      });
      child.stdin.write(JSON.stringify({ mode, voice: mode === "listen" && !!request.voiceId, text: mode === "read" ? text : undefined }) + "\n");
    });
  }));
  return () => current?.stop();
}
