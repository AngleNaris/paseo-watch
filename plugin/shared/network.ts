export const STREAM_CONNECT_MS = 30_000;
export const STREAM_STABLE_MS = 15_000;

/** Deadlines stop the caller; owners must also cancel the transport or retain its in-flight slot. */
export function timeoutError(message = "网络读取超时") {
  return Object.assign(new Error(message), { code: "DAEMON_REQUEST_TIMEOUT" });
}

export function deadline<T>(read: Promise<T>, ms: number, signal?: AbortSignal, expire?: () => void, message?: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (fn: () => void) => { clearTimeout(timer); signal?.removeEventListener("abort", abort); fn(); };
    const abort = () => finish(() => { expire?.(); reject(signal?.reason ?? new Error("操作已取消")); });
    // Install rejection handling even when already aborted.
    read.then(value => finish(() => resolve(value)), error => finish(() => reject(error)));
    if (signal?.aborted) { abort(); return; }
    signal?.addEventListener("abort", abort, { once: true });
    timer = setTimeout(() => finish(() => { expire?.(); reject(timeoutError(message)); }), ms);
  });
}

export function backoff(failures: number, base = 500, cap = 30_000, random = Math.random) {
  return Math.min(cap, base * 2 ** Math.min(Math.max(0, failures - 1), 12)) * (0.8 + random() * 0.2);
}

export function pause(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); resolve(); };
    const abort = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); reject(signal?.reason ?? new Error("操作已取消")); };
    const timer = setTimeout(done, ms);
    if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
  });
}

export async function retryRead<T>(read: () => Promise<T>, signal: AbortSignal, options = { attempts: 3, timeoutMs: 10_000, baseMs: 250 }) {
  let pending: Promise<T> | undefined;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      if (!pending) {
        const raw = Promise.resolve().then(read);
        pending = raw;
        // A late success during backoff still satisfies this read. Only rejection allows a new RPC.
        void raw.catch(() => { if (pending === raw) pending = undefined; });
      }
      return await deadline(pending, options.timeoutMs, signal);
    }
    catch (error) {
      signal.throwIfAborted();
      const message = error instanceof Error ? error.message : String(error);
      const code = String((error as { code?: string })?.code ?? "");
      const transient = /timeout|timed out|超时|connection|network|socket|transport|econn|offline|temporar/i.test(message + code);
      if (attempt + 1 >= options.attempts || !transient) throw error;
      await pause(backoff(attempt + 1, options.baseMs, 2000), signal);
    }
  }
}
