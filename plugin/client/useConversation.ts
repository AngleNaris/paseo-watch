import type { RpcOutput } from "@getpaseo/plugin";
import { useRpc, type PluginClientContext } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState } from "react";
import { ensureNativeBotRpc } from "../shared/contracts";
import { readConversationRpc } from "../shared/conversation";
import { WATCH_RECEIPT_KIND } from "../shared/timelineCards";
import { deadline } from "../shared/network";
import { confirmNativeBot } from "./confirmNativeBot";

type Page = RpcOutput<typeof readConversationRpc>;
export interface ConversationSource {
  paseo: PluginClientContext["paseo"];
  watch: (listener: (agentId?: string | null) => void) => () => void;
}

// Only the Bot-issued delivery id identifies an idempotent receipt. Two
// equal texts, timestamps or native seq numbers can be distinct turns.
function uniqueReceipts(entries: Page["entries"]) {
  const newest = new Map<string, string>();
  for (const row of entries) {
    if (row.card?.kind === WATCH_RECEIPT_KIND && row.sourceMessageId?.startsWith("watch-receipt:"))
      newest.set(row.sourceMessageId, row.id);
  }
  return newest.size ? entries.filter(row => row.card?.kind !== WATCH_RECEIPT_KIND ||
    !row.sourceMessageId || !newest.has(row.sourceMessageId) || newest.get(row.sourceMessageId) === row.id) : entries;
}

// Replace the overlapping tail, including any in-progress projected row.
// The oldest position belongs to the logical conversation, not the live agent.
function join(previous: Page, next: Page): Page | undefined {
  if (previous.conversationId !== next.conversationId ||
      (previous.botAgentId === next.botAgentId && previous.epoch !== next.epoch)) return next;
  if (!previous.entries.length || (!next.older && !next.partial)) return next;
  const ids = new Set(next.entries.map(row => row.id));
  const index = previous.entries.findIndex(row => ids.has(row.id));
  if (index < 0) return;
  return { ...next, entries: [...previous.entries.slice(0, index), ...next.entries],
    older: index ? previous.older : next.older, partial: next.partial || (index > 0 && previous.partial) };
}

export function useConversation({ paseo, watch }: ConversationSource, keepSession: boolean, beforeUpdate: () => void) {
  const ensure = useRpc(ensureNativeBotRpc);
  const read = useRpc(readConversationRpc);
  const api = useRef({ ensure, read, beforeUpdate });
  api.current = { ensure, read, beforeUpdate };
  const [page, setPage] = useState<Page>();
  const [failure, setFailure] = useState("");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [reset, setReset] = useState(false);
  const actions = useRef({ refresh() {}, older() {}, retry() {} });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let current: Page | undefined;
    let generation = 0, waitingForNew = false;
    let ready = false, busy = false, scheduled = false, pendingOlder = false;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let release: (() => void) | undefined;
    let observed: string | undefined;
    const fetchPage = (before?: string) =>
      deadline(api.current.read(before ? { before } : {}), 15_000, signal);

    // A stream notification invalidates the projected tail. Never append raw
    // deltas: replacement, replay and tool updates can reuse the same row.
    function refresh() {
      if (signal.aborted || waitingForNew || refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        scheduled = true;
        void drain();
      }, 90);
    }
    function observe(id: string) {
      if (observed === id || signal.aborted) return;
      clearTimeout(reconnect);
      release?.();
      observed = id;
      const lost = () => {
        if (signal.aborted || observed !== id) return;
        observed = undefined;
        reconnect = setTimeout(() => observe(id), 2000);
      };
      try {
        const off = paseo.agents.ref(id).timeline.subscribe(frame => {
          if (frame.agentId !== observed || signal.aborted) return;
          if (frame.event.type === "error") lost();
          refresh();
        });
        release = off;
        void off.ready.then(refresh, lost);
      } catch { lost(); }
    }

    async function drain() {
      if (busy || waitingForNew || signal.aborted) return;
      const version = generation;
      const stale = () => signal.aborted || version !== generation;
      busy = true;
      const before = pendingOlder ? current?.older : undefined;
      pendingOlder = false;
      if (!before) scheduled = false;
      try {
        if (!ready) {
          await confirmNativeBot(() => api.current.ensure(keepSession ? {} : { openWatchtower: true }), signal);
          if (stale()) return;
          ready = true;
        }
        let next = await fetchPage(before);
        if (stale()) return;
        if (current && before) {
          if (current.conversationId !== next.conversationId || current.revision !== next.revision ||
              current.epoch !== next.epoch) {
            scheduled = true;
            return;
          }
          const ids = new Set(current.entries.map(row => row.id));
          next = { ...next, entries: [...next.entries.filter(row => !ids.has(row.id)), ...current.entries],
            older: next.partial ? before : next.older };
        } else if (current) {
          // Catch up after a disconnect or a high-volume turn without leaving
          // an invisible hole between the mounted rows and the live tail.
          let merged = join(current, next);
          for (let pass = 0; !merged && next.older && pass < 8; pass++) {
            const older = await fetchPage(next.older);
            if (stale()) return;
            if (older.revision !== next.revision || older.epoch !== next.epoch ||
                older.conversationId !== next.conversationId) {
              scheduled = true;
              return;
            }
            next = { ...next, entries: [...older.entries, ...next.entries], older: older.older, partial: older.partial };
            merged = join(current, next);
          }
          if (!merged && next.partial) throw new Error("历史暂不可用");
          next = merged ?? next;
        }
        next.entries = uniqueReceipts(next.entries);
        api.current.beforeUpdate();
        current = next;
        setPage(next);
        observe(next.botAgentId);
        setFailure("");
      } catch {
        if (!stale()) {
          if (before) {
            // Cursors are scoped to this server process. After a restart a
            // fresh tail must replace the expired cursor as well as its rows.
            if (current) current = { ...current, entries: [], older: undefined };
            scheduled = true;
          } else setFailure(current ? "对话同步中断" : "暂时无法打开观星台");
        }
      } finally {
        busy = false;
        if (!signal.aborted) {
          if (!pendingOlder) setLoadingOlder(false);
          if (scheduled || pendingOlder) void drain();
        }
      }
    }
    actions.current = {
      refresh,
      older() {
        if (!current?.older || pendingOlder || signal.aborted) return;
        pendingOlder = true;
        setLoadingOlder(true);
        void drain();
      },
      retry() {
        waitingForNew = false;
        setReset(false);
        ready = false;
        scheduled = true;
        void drain();
      },
    };
    const unwatch = watch(id => {
      // Explicit reset ends the logical conversation. Do not recreate a Bot
      // (or deliver the old draft) until the user opts in or a new Bot exists.
      if (id === null && current) {
        generation++;
        current = undefined;
        observed = undefined;
        waitingForNew = true;
        ready = scheduled = pendingOlder = false;
        clearTimeout(reconnect);
        clearTimeout(refreshTimer);
        refreshTimer = undefined;
        release?.();
        release = undefined;
        setPage(undefined);
        setFailure("");
        setReset(true);
        setLoadingOlder(false);
        return;
      }
      if (id && waitingForNew) {
        waitingForNew = false;
        setReset(false);
        ready = true;
      }
      refresh();
    });
    void Promise.resolve().then(drain);
    const fallback = setInterval(() => { if (ready) refresh(); }, 15_000);
    return () => {
      controller.abort();
      clearInterval(fallback);
      clearTimeout(refreshTimer);
      clearTimeout(reconnect);
      unwatch();
      release?.();
    };
  }, [paseo, watch, keepSession]);
  return { page, failure, reset, loadingOlder, actions };
}
