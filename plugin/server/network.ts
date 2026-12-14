import { deadline, timeoutError } from "../shared/network";

export const LOCAL_BUSINESS_READ_MS = 12_000;
export const TARGET_RECOVERY_READ_MS = 5_000;
export const DISPATCH_CREATE_MS = 45_000;
export const DISPATCH_SEND_MS = 45_000;
export const DISPATCH_MODE_MS = 10_000;

export class ReadStillPendingError extends Error {
  readonly code = "DAEMON_REQUEST_TIMEOUT";
  constructor() { super("上次读取仍未结束"); }
}

// SDK list/refetch methods have no AbortSignal. Hold expired slots briefly to prevent duplicate storms,
// then evict past grace TTL so a permanently hung SDK promise can never wedge or leak slots forever.
export const EXPIRED_READ_GRACE_MS = 60_000;
type ReadSlot = { promise: Promise<unknown>; expired: boolean; expiredAt?: number };
const reads = new WeakMap<object, Map<string, ReadSlot>>();

function pruneExpiredSlots(slots: Map<string, ReadSlot>, now: number, graceMs: number) {
  for (const [k, slot] of slots.entries()) {
    if (slot.expired && slot.expiredAt !== undefined && now - slot.expiredAt >= graceMs) {
      slots.delete(k);
    }
  }
}

export function hasExpiredRead(owner: object, keys?: readonly string[], graceMs = EXPIRED_READ_GRACE_MS) {
  const slots = reads.get(owner);
  if (!slots) return false;
  pruneExpiredSlots(slots, Date.now(), graceMs);
  return [...slots.entries()].some(([key, entry]) => entry.expired && (!keys || keys.includes(key)));
}

export function guardedRead<T>(
  owner: object,
  key: string,
  read: (signal: AbortSignal) => Promise<T>,
  ms = LOCAL_BUSINESS_READ_MS,
  signal?: AbortSignal,
  graceMs = EXPIRED_READ_GRACE_MS,
): Promise<T> {
  let slots = reads.get(owner);
  if (!slots) { slots = new Map(); reads.set(owner, slots); }
  const now = Date.now();
  const existing = slots.get(key);
  if (existing) {
    if (!existing.expired) return deadline(existing.promise as Promise<T>, ms, signal);
    if (existing.expiredAt === undefined || now - existing.expiredAt < graceMs) {
      return Promise.reject(new ReadStillPendingError());
    }
    slots.delete(key);
  }
  if (slots.size >= 64) pruneExpiredSlots(slots, now, graceMs);
  const controller = new AbortController();
  const promise = Promise.resolve().then(() => { controller.signal.throwIfAborted(); return read(controller.signal); });
  const entry: ReadSlot = { promise, expired: false };
  slots.set(key, entry);
  void promise.finally(() => { if (slots!.get(key) === entry) slots!.delete(key); }).catch(() => {});
  return deadline(promise, ms, signal, () => { entry.expired = true; entry.expiredAt = Date.now(); controller.abort(timeoutError()); });
}

export class NetworkBudget {
  private active = 0;
  private queue: { start: () => void; reject: (error: Error) => void }[] = [];
  constructor(private limit = 4, private maxQueue = 32, private queueMs = 5000) {}
  get idle() { return this.active === 0; }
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
