export async function githubRead(path: string, signal: AbortSignal, limit = 256 * 1024): Promise<unknown> {
  const response = await fetch("https://api.github.com/repos/" + path, {
    method: "GET", redirect: "error", credentials: "omit", cache: "no-store",
    headers: { Accept: "application/vnd.github+json", "User-Agent": "OpenBot" },
    signal,
  });
  if (response.status !== 200 || response.redirected || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.length;
      if (bytes > limit) return null;
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel();
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
}
