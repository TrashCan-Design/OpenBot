export function desktopRequest<T>(request: (signal: AbortSignal) => Promise<T>, parent: AbortSignal, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    let settled = false;
    const finish = (error?: unknown, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      parent.removeEventListener("abort", cancelled);
      if (error !== undefined) reject(error);
      else resolve(value as T);
    };
    const cancelled = () => { controller.abort(parent.reason); finish(parent.reason); };
    const timer = setTimeout(() => {
      const error = new DOMException("Desktop request timed out", "TimeoutError");
      controller.abort(error);
      finish(error);
    }, timeoutMs);
    parent.addEventListener("abort", cancelled, { once: true });
    if (parent.aborted) { cancelled(); return; }
    void Promise.resolve().then(() => { controller.signal.throwIfAborted(); return request(controller.signal); }).then(value => finish(undefined, value), error => finish(error));
  });
}
