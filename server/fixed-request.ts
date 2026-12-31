import { z } from "zod";

export const secureUrl = z.string().max(2048).refine(text => {
  const url = URL.parse(text);
  return url?.protocol === "https:" && !url.username && !url.password && !url.hash;
});

export async function fixedRequest(url: string, token: string, signal: AbortSignal, options: {
  method?: "POST" | "PUT" | "PATCH"; body?: unknown; key?: string; header?: "X-API-Key"; discard?: boolean; limit?: number;
} = {}): Promise<unknown> {
  secureUrl.parse(url);
  if (!/^[!-~]{1,8192}$/.test(token)) throw new Error("Missing service credential");
  const res = await fetch(url, {
    method: options.method ?? "GET", signal, redirect: "error", credentials: "omit", cache: "no-store",
    headers: {
      ...(options.header ? { [options.header]: token } : { Authorization: "Bearer " + token }),
      Accept: "application/json", "Content-Type": "application/json",
      ...(options.key ? { "Idempotency-Key": options.key } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  if (res.redirected || !res.ok || options.discard || !res.body) {
    await res.body?.cancel();
    if (res.ok && !res.redirected && options.discard) return;
    throw new Error("Service did not confirm the request");
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if ((size += value.length) > (options.limit ?? 1_048_576)) throw new Error("Service response too large");
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
}
