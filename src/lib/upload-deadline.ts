const BASE_MS = 60_000;
const BYTES_PER_MS = 32;

export async function withUploadDeadline<T>(bytes: number, send: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new DOMException("Image upload timed out", "TimeoutError");
      reject(error);
      controller.abort(error);
    }, BASE_MS + Math.ceil(bytes / BYTES_PER_MS));
  });
  try { return await Promise.race([send(controller.signal), deadline]); }
  finally { clearTimeout(timer); }
}
