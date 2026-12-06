import { deadline, timeoutError } from "../shared/network";

// SDK list/refetch methods have no AbortSignal. Never release their slot on a synthetic timeout.
const reads = new WeakMap<object, Map<string, { promise: Promise<unknown>; expired: boolean }>>();
export function hasExpiredRead(owner: object, keys?: readonly string[]) {
  return [...(reads.get(owner)?.entries() ?? [])].some(([key, entry]) => entry.expired && (!keys || keys.includes(key)));
}
export function guardedRead<T>(owner: object, key: string, read: (signal: AbortSignal) => Promise<T>, ms = 4000, signal?: AbortSignal): Promise<T> {
  let slots = reads.get(owner);
  if (!slots) { slots = new Map(); reads.set(owner, slots); }
  const existing = slots.get(key);
  if (existing) return existing.expired ? Promise.reject(timeoutError("上次读取仍未结束")) : deadline(existing.promise as Promise<T>, ms, signal);
  const controller = new AbortController();
  const entry = { promise: Promise.resolve().then(() => { controller.signal.throwIfAborted(); return read(controller.signal); }), expired: false };
  slots.set(key, entry);
  void entry.promise.finally(() => { if (slots!.get(key) === entry) slots!.delete(key); }).catch(() => {});
  return deadline(entry.promise, ms, signal, () => { entry.expired = true; controller.abort(timeoutError()); });
}

export class NetworkBudget {
  private active = 0;
  private queue: { start: () => void; reject: (error: Error) => void }[] = [];
  constructor(private limit = 4, private maxQueue = 32, private queueMs = 5000) {}
  acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (this.active >= this.limit && this.queue.length >= this.maxQueue) return Promise.reject(new Error("网络请求队列已满"));
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const remove = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); const i = this.queue.indexOf(item); if (i >= 0) this.queue.splice(i, 1); };
      const abort = () => { remove(); reject(signal?.reason ?? new Error("操作已取消")); };
      const item = { reject, start: () => { remove(); this.active++; let released = false; resolve(() => { if (released) return; released = true; this.active--; this.queue.shift()?.start(); }); } };
      if (this.active < this.limit) item.start();
      else { this.queue.push(item); signal?.addEventListener("abort", abort, { once: true }); timer = setTimeout(() => { remove(); reject(timeoutError("网络排队超时")); }, this.queueMs); }
    });
  }
}
