export async function flushBotEdits(win, timeoutMs = 5_000) {
  if (!win || win.isDestroyed()) return true;
  let timer;
  try {
    return await Promise.race([
      win.webContents.executeJavaScript(`
        (async () => {
          const saves = [];
          window.dispatchEvent(new CustomEvent("openbot:flush-bot-edits", { detail: saves }));
          await Promise.all(saves);
          return true;
        })()
      `),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); }),
    ]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
