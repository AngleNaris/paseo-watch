import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { replaceEqualDeep, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  answerDecisionRpc,
  clearHandledRpc,
  deleteMemoryRpc,
  dismissDecisionRpc,
  dismissEventRpc,
  ensureNativeBotRpc,
  getProjectThreadRpc,
  getWatchStateRpc,
  replyAgentRpc,
  resolvePermissionRpc,
  saveBotPersonaRpc,
  sendBotReplyRpc,
  updateBotConfigRpc,
  upsertMemoryRpc,
  watchEventsSubscription,
  type WatchDecisionRecord,
  type WatchEventItem,
  type WatchState,
  type WatchStreamEvent,
} from "../shared/contracts";
import {
  getCachedProjects,
  setCachedProjects,
  setWatchBotAgentId,
  sortActiveDecisions,
  type WatchProjectSummary,
} from "./watchCollabBus";
import { applyWatchStreamEvent, upsertEventInList, WatchCacheGate } from "./watchTypes";
import { backoff, deadline, STREAM_CONNECT_MS, STREAM_STABLE_MS } from "../shared/network";
const PENDING_SNAPSHOT_GRACE_MS = 60_000;
const pendingSnapshots = new Map<string, { promise: Promise<WatchState>; expiredAt?: number }>();
export function loadWatchSnapshot(hostId: string, full: boolean, read: () => Promise<WatchState>, signal?: AbortSignal) {
  const key = JSON.stringify([hostId, full]);
  const now = Date.now();
  let slot = pendingSnapshots.get(key);
  if (slot?.expiredAt !== undefined && now - slot.expiredAt >= PENDING_SNAPSHOT_GRACE_MS) {
    pendingSnapshots.delete(key);
    slot = undefined;
  }
  if (!slot) {
    if (pendingSnapshots.size >= 128) {
      for (const [k, s] of pendingSnapshots.entries()) {
        if (s.expiredAt !== undefined && now - s.expiredAt >= PENDING_SNAPSHOT_GRACE_MS) pendingSnapshots.delete(k);
      }
    }
    if (pendingSnapshots.size >= 128) return Promise.reject(new Error("刷新太频繁，请稍后重试。"));
    const current: { promise: Promise<WatchState>; expiredAt?: number } = { promise: Promise.resolve().then(read) };
    pendingSnapshots.set(key, current);
    void current.promise.finally(() => { if (pendingSnapshots.get(key) === current) pendingSnapshots.delete(key); }).catch(() => {});
    slot = current;
  }
  const activeSlot = slot;
  return deadline(activeSlot.promise, 15_000, signal, () => {
    if (activeSlot.expiredAt === undefined) activeSlot.expiredAt = Date.now();
  });
}

const EMPTY_DECISIONS: WatchDecisionRecord[] = [];
const EMPTY_PROJECTS: WatchProjectSummary[] = [];

class WatchDecisionGate {
  private observers = 0;
  private disconnect?: () => void;
  private snapshotSeq = -1;
  private resumeSeq = -1;
  private paused = false;
  private updates = new Map<string, { seq: number; decision: WatchDecisionRecord }>();
  private refreshTimer?: ReturnType<typeof setTimeout>;

  // A long conversation can mount dozens of rows for the same host.
  observe(connect: () => () => void) {
    if (this.observers++ === 0) this.disconnect = connect();
    return () => {
      if (--this.observers === 0) {
        this.disconnect?.();
        this.disconnect = undefined;
      }
    };
  }

  pause() { this.paused = true; }

  needsCatchUp(seq: number) { return seq < this.resumeSeq && this.snapshotSeq < this.resumeSeq; }

  refreshSoon(refresh: () => void) {
    if (this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      refresh();
    }, 350);
  }

  resume(seq: number) {
    if (seq <= Math.max(this.snapshotSeq, this.resumeSeq)) return false;
    this.resumeSeq = seq;
    return true;
  }

  record(seq: number, decision: WatchDecisionRecord) {
    if (seq <= Math.max(this.snapshotSeq, this.resumeSeq, this.updates.get(decision.id)?.seq ?? -1)) return false;
    this.updates.set(decision.id, { seq, decision });
    return !this.paused && this.snapshotSeq >= 0 && this.snapshotSeq >= this.resumeSeq;
  }

  merge(previous: WatchProjectMetaSnapshot | undefined, incoming: WatchProjectMetaSnapshot) {
    if (incoming.snapshotSeq < Math.max(this.snapshotSeq, this.resumeSeq)) {
      return previous ?? { ...incoming, snapshotSeq: -1, decisions: EMPTY_DECISIONS, decisionRecords: EMPTY_DECISIONS };
    }
    this.snapshotSeq = incoming.snapshotSeq;
    this.paused = false;
    const records = new Map((incoming.decisionRecords ?? incoming.decisions).map(d => [d.id, d]));
    for (const [id, update] of this.updates) {
      // Once covered, the snapshot watermark also protects IDs absent from its active list.
      if (update.seq <= this.snapshotSeq) this.updates.delete(id);
      else records.set(id, update.decision);
    }
    const decisionRecords = [...records.values()];
    return replaceEqualDeep(previous, { ...incoming, decisionRecords, decisions: sortActiveDecisions(decisionRecords) });
  }
}

// Query identity scopes the gate to both the host and the cache and lets it expire with the query.
const decisionGates = new WeakMap<object, WatchDecisionGate>();
function decisionGate(client: ReturnType<typeof useQueryClient>, hostId: string) {
  const query = client.getQueryCache().find({ queryKey: watchProjectMetaQueryKey(hostId), exact: true });
  if (!query) return;
  let gate = decisionGates.get(query);
  if (!gate) { gate = new WatchDecisionGate(); decisionGates.set(query, gate); }
  return gate;
}

function syncDecisionEvent(client: ReturnType<typeof useQueryClient>, hostId: string, event: WatchStreamEvent) {
  const key = watchProjectMetaQueryKey(hostId);
  if (event.type === "counts" && event.subscriptionStart) {
    if (decisionGate(client, hostId)?.resume(event.seq)) {
      void client.invalidateQueries({ queryKey: key }, { cancelRefetch: false });
    }
  } else if (event.type === "decision_updated") {
    const gate = decisionGate(client, hostId);
    if (!gate?.record(event.seq, event.decision)) return;
    // The same final structuralSharing step commits both RPC results and accepted stream updates.
    client.setQueryData<WatchProjectMetaSnapshot>(key, prev => prev);
    gate.refreshSoon(() => void client.invalidateQueries({ queryKey: key }, { cancelRefetch: false }));
  }
}

const cacheGates = new Map<string, WatchCacheGate>();
export function watchCacheGate(hostId: string) {
  let gate = cacheGates.get(hostId);
  if (!gate) { gate = new WatchCacheGate(); cacheGates.set(hostId, gate); }
  while (cacheGates.size > 64) cacheGates.delete(cacheGates.keys().next().value!);
  return gate;
}
export function watchSnapshotSharing(hostId: string) {
  return (old: unknown, incoming: unknown) => watchCacheGate(hostId).snapshot(old as WatchState | undefined, incoming as WatchState);
}

export function watchStateQueryKey(hostId: string, includeProviders: boolean) {
  return ["paseo-watch", "state", hostId, includeProviders ? "full" : "lite"] as const;
}
export function watchProjectMetaQueryKey(hostId: string) {
  return ["paseo-watch", "project-meta", hostId] as const;
}
export function watchProjectThreadQueryKey(hostId: string, projectKey: string | null) {
  return ["paseo-watch", "project-thread", hostId, projectKey ?? "__all__"] as const;
}
export interface WatchProjectMetaSnapshot {
  snapshotSeq: number;
  projects: WatchProjectSummary[];
  decisions: WatchDecisionRecord[];
  decisionRecords?: WatchDecisionRecord[];
  watchBotId?: string;
}
export function captureWatchMutation(hostId: string) {
  return {
    hostId,
    queryKey: watchStateQueryKey(hostId, true),
    liteQueryKey: watchStateQueryKey(hostId, false),
    projectMetaKey: watchProjectMetaQueryKey(hostId),
  };
}

type StreamBusListener = (event: WatchStreamEvent) => void;
const streamBusListeners = new Map<string, Set<StreamBusListener>>();

function subscribeWatchStream(hostId: string, listener: StreamBusListener) {
  const listeners = streamBusListeners.get(hostId) ?? new Set<StreamBusListener>();
  streamBusListeners.set(hostId, listeners);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) streamBusListeners.delete(hostId);
  };
}

export function publishWatchStreamEvent(hostId: string | null | undefined, event: WatchStreamEvent): void {
  if (!hostId) return;
  if (!watchCacheGate(hostId).accept(event) && !(event.type === "counts" && event.subscriptionStart)) return;
  if (event.type === "decision_updated") notifyDecision(hostId, event);
  const set = streamBusListeners.get(hostId);
  if (!set || set.size === 0) return;
  for (const listener of set) {
    try {
      listener(event);
    } catch {
      // Ignore individual listener errors.
    }
  }
}

// A successful card RPC can precede its stream frame. Share that decision
// without advancing the cursor of unrelated events on the same host.
type DecisionUpdate = Extract<WatchStreamEvent, { type: "decision_updated" }>;
const decisionListeners = new Map<string, Set<(event: DecisionUpdate) => void>>();
export function subscribeWatchDecisions(hostId: string, listener: (event: DecisionUpdate) => void) {
  const listeners = decisionListeners.get(hostId) ?? new Set();
  decisionListeners.set(hostId, listeners);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) decisionListeners.delete(hostId);
  };
}
function notifyDecision(hostId: string, event: DecisionUpdate) {
  decisionListeners.get(hostId)?.forEach(listener => listener(event));
}

const passiveCaches = new WeakMap<ReturnType<typeof useQueryClient>, Map<string, { users: number; stop: () => void }>>();

/**
 * Lightweight passive cache sync for sidebar items and timeline cards: consumes events pushed by the
 * plugin's single persistent host subscription in index.client.tsx without opening a
 * duplicate watch.events subscription.
 */
export function useWatchStreamBusSync(hostId: string): void {
  const queryClient = useQueryClient();
  const fullKey = useMemo(() => watchStateQueryKey(hostId, true), [hostId]);
  const liteKey = useMemo(() => watchStateQueryKey(hostId, false), [hostId]);

  useEffect(() => {
    const caches = passiveCaches.get(queryClient) ?? new Map();
    passiveCaches.set(queryClient, caches);
    const release = () => {
      const entry = caches.get(hostId);
      if (entry && --entry.users === 0) {
        caches.delete(hostId);
        entry.stop();
      }
    };
    const existing = caches.get(hostId);
    if (existing) {
      existing.users++;
      return release;
    }
    let staleTimer: ReturnType<typeof setTimeout> | null = null;
    const listener: StreamBusListener = (streamEvent) => {
      syncDecisionEvent(queryClient, hostId, streamEvent);
      const resumeGap = streamEvent.type === "counts" && streamEvent.subscriptionStart &&
        streamEvent.seq > (queryClient.getQueryData<WatchState>(liteKey)?.latestSeq ?? 0);
      if (streamEvent.type === "snapshot_stale" || resumeGap) {
        if (!staleTimer) {
          staleTimer = setTimeout(() => {
            staleTimer = null;
            void queryClient.invalidateQueries({ queryKey: liteKey }, { cancelRefetch: false });
            void queryClient.invalidateQueries({ queryKey: fullKey }, { cancelRefetch: false });
            void queryClient.invalidateQueries({ queryKey: watchProjectMetaQueryKey(hostId) }, { cancelRefetch: false });
          }, 350);
        }
        if (streamEvent.type === "snapshot_stale") return;
      }
      queryClient.setQueryData<WatchState>(fullKey, (prev) =>
        applyWatchStreamEvent(prev, streamEvent),
      );
      queryClient.setQueryData<WatchState>(liteKey, (prev) =>
        applyWatchStreamEvent(prev, streamEvent),
      );
    };
    const unsubscribe = subscribeWatchStream(hostId, listener);
    caches.set(hostId, { users: 1, stop: () => {
      if (staleTimer) clearTimeout(staleTimer);
      unsubscribe();
    } });
    return release;
  }, [fullKey, hostId, liteKey, queryClient]);
}

export function useWatchTimelineEvent(hostId: string, botId: string, eventId: string) {
  const getWatchState = useRpc(getWatchStateRpc);
  useWatchStreamBusSync(hostId);
  const query = useQuery({
    queryKey: watchStateQueryKey(hostId, false),
    queryFn: ({ signal }) => loadWatchSnapshot(hostId, false, () => getWatchState({ includeProviders: false }), signal),
    staleTime: 15_000,
    structuralSharing: watchSnapshotSharing(hostId),
  });
  const state = query.data;
  return { data: state?.botStatus.botAgentId === botId ? state.events.find(e => e.id === eventId) : undefined,
    isError: query.isError, isPending: query.isPending, refetch: query.refetch };
}

/**
 * Active subscription hook used by WatchQueuePanel so it gets live connection status,
 * sinceSeq seeding, and automatic catch-up invalidation on reconnect.
 */
export function useWatchStreamSync(hostId: string) {
  const queryClient = useQueryClient();
  const fullKey = useMemo(() => watchStateQueryKey(hostId, true), [hostId]);
  const liteKey = useMemo(() => watchStateQueryKey(hostId, false), [hostId]);

  const cachedSeq =
    queryClient.getQueryData<WatchState>(fullKey)?.latestSeq ??
    queryClient.getQueryData<WatchState>(liteKey)?.latestSeq;
  const [recoveryEpoch, setRecoveryEpoch] = useState(0);
  const subscriptionInput = useMemo(
    () => ({ sinceSeq: cachedSeq ?? 0, recoveryEpoch }),
    // Intentionally only seed on hostId mount so normal event flow does not restart the stream.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hostId, recoveryEpoch],
  );

  const staleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (staleTimerRef.current) {
        clearTimeout(staleTimerRef.current);
        staleTimerRef.current = null;
      }
    },
    [hostId],
  );

  const handleStreamEvent = useCallback(
    (streamEvent: WatchStreamEvent) => {
      syncDecisionEvent(queryClient, hostId, streamEvent);
      if (streamEvent.type === "decision_updated") notifyDecision(hostId, streamEvent);
      if (streamEvent.type === "counts" && streamEvent.seq > Math.max(queryClient.getQueryData<WatchState>(fullKey)?.latestSeq ?? 0,
          queryClient.getQueryData<WatchState>(liteKey)?.latestSeq ?? 0)) {
        void queryClient.invalidateQueries({ queryKey: fullKey });
        void queryClient.invalidateQueries({ queryKey: liteKey });
      }
      if (!watchCacheGate(hostId).accept(streamEvent)) return;
      if (streamEvent.type === "snapshot_stale") {
        if (!staleTimerRef.current) {
          staleTimerRef.current = setTimeout(() => {
            staleTimerRef.current = null;
            void queryClient.invalidateQueries({ queryKey: fullKey });
            void queryClient.invalidateQueries({ queryKey: liteKey });
            void queryClient.invalidateQueries({ queryKey: watchProjectMetaQueryKey(hostId) });
          }, 350);
        }
        return;
      }
      queryClient.setQueryData<WatchState>(fullKey, (prev) =>
        applyWatchStreamEvent(prev, streamEvent),
      );
      queryClient.setQueryData<WatchState>(liteKey, (prev) =>
        applyWatchStreamEvent(prev, streamEvent),
      );
    },
    [hostId, fullKey, liteKey, queryClient],
  );

  const subscription = useSubscription(
    watchEventsSubscription,
    subscriptionInput,
    handleStreamEvent,
  );

  const prevStatusRef = useRef<string>(subscription.status);
  const recoveryAttempts = useRef(0);
  useEffect(() => { recoveryAttempts.current = 0; }, [hostId]);
  useEffect(() => {
    if (subscription.status === "live") {
      const stable = setTimeout(() => { recoveryAttempts.current = 0; }, STREAM_STABLE_MS);
      return () => clearTimeout(stable);
    }
    if (subscription.status === "connecting") {
      const timeout = setTimeout(() => setRecoveryEpoch(epoch => epoch + 1), STREAM_CONNECT_MS);
      return () => clearTimeout(timeout);
    }
    if (subscription.status !== "closed" && subscription.status !== "error") return;
    decisionGate(queryClient, hostId)?.pause();
    const attempt = ++recoveryAttempts.current;
    const delay = attempt <= 6 ? backoff(attempt, 500, 15_000) : 15_000;
    const timer = setTimeout(() => setRecoveryEpoch(epoch => epoch + 1), delay);
    return () => clearTimeout(timer);
  }, [hostId, queryClient, recoveryEpoch, subscription.status]);
  const reconnect = useCallback((options?: { resetBackoff?: boolean }) => {
    if (options?.resetBackoff !== false) {
      recoveryAttempts.current = 0;
    }
    setRecoveryEpoch(epoch => epoch + 1);
  }, []);
  useEffect(() => {
    // Also compensates SDK-transparent reconnects which leave status permanently "live".
    const timer = setInterval(() => {
      void queryClient.invalidateQueries({ queryKey: watchProjectMetaQueryKey(hostId) }, { cancelRefetch: false });
      void queryClient.invalidateQueries({ queryKey: fullKey });
      void queryClient.invalidateQueries({ queryKey: liteKey });
    }, 15_000);
    return () => clearInterval(timer);
  }, [fullKey, hostId, liteKey, queryClient]);
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = subscription.status;
    if (
      subscription.status === "live" &&
      prev !== "live"
    ) {
      // Catch up any events missed while disconnected.
      void queryClient.invalidateQueries({ queryKey: watchProjectMetaQueryKey(hostId) }, { cancelRefetch: false });
      void queryClient.invalidateQueries({ queryKey: fullKey });
      void queryClient.invalidateQueries({ queryKey: liteKey });
    }
  }, [fullKey, hostId, liteKey, queryClient, subscription.status]);

  return useMemo(() => ({ ...subscription, reconnect }), [subscription, reconnect]);
}

// Both the attention list and native timeline read this host's single query.
// The list uses the active subset, while historical rows need the terminal state.
export function useWatchDecisions(hostId: string) {
  const queryClient = useQueryClient();
  const projectMetaKey = useMemo(() => watchProjectMetaQueryKey(hostId), [hostId]);
  const getProjectThread = useRpc(getProjectThreadRpc);

  const projectMetaQuery = useQuery({
    queryKey: projectMetaKey,
    queryFn: async (): Promise<WatchProjectMetaSnapshot> => {
      const res = await getProjectThread({ limit: 1, offset: 0, includeSystemCards: false, includeClosedDecisions: true });
      if (!res.ok) {
        throw new Error(res.error ?? "读取项目与决策列表失败");
      }
      const gate = decisionGate(queryClient, hostId);
      if (gate?.needsCatchUp(res.snapshotSeq)) {
        gate.refreshSoon(() => void queryClient.invalidateQueries({ queryKey: projectMetaKey }, { cancelRefetch: false }));
      }
      return {
        projects: res.projects,
        decisions: res.decisions,
        snapshotSeq: res.snapshotSeq,
        watchBotId: res.watchBotId,
      };
    },
    staleTime: 10_000,
    placeholderData: undefined,
    structuralSharing: (previous, incoming) => decisionGate(queryClient, hostId)!.merge(
      previous as WatchProjectMetaSnapshot | undefined, incoming as WatchProjectMetaSnapshot),
  });

  useEffect(() => {
    if (projectMetaQuery.data?.projects && getCachedProjects(hostId) !== projectMetaQuery.data.projects) {
      setCachedProjects(hostId, projectMetaQuery.data.projects);
    }
  }, [hostId, projectMetaQuery.data?.projects]);

  useEffect(() => decisionGate(queryClient, hostId)?.observe(() => {
    const unsubscribe = subscribeWatchDecisions(hostId, event => syncDecisionEvent(queryClient, hostId, event));
    const stop = subscribeWatchStream(hostId, event => {
      if (event.type === "counts" && event.subscriptionStart) syncDecisionEvent(queryClient, hostId, event);
      if (event.type === "snapshot_stale") decisionGate(queryClient, hostId)?.refreshSoon(() =>
        void queryClient.invalidateQueries({ queryKey: projectMetaKey }, { cancelRefetch: false }));
    });
    return () => { unsubscribe(); stop(); };
  }), [hostId, queryClient, projectMetaKey]);

  return projectMetaQuery;
}

export function useWatchDecisionActions(hostId: string) {
  const queryClient = useQueryClient();
  const answerDecision = useRpc(answerDecisionRpc);
  const dismissDecision = useRpc(dismissDecisionRpc);
  const onDecisionSuccess = (
    result: Awaited<ReturnType<typeof answerDecision>>, _variables: unknown,
    source: ReturnType<typeof captureWatchMutation> | undefined,
  ) => {
    if (!source || !result.ok) return;
    if (result.decision && result.seq !== undefined) {
      const event = { type: "decision_updated" as const, decision: result.decision, seq: result.seq };
      syncDecisionEvent(queryClient, source.hostId, event);
      notifyDecision(source.hostId, event);
    }
    void queryClient.invalidateQueries({ queryKey: source.projectMetaKey });
    void queryClient.invalidateQueries({ queryKey: source.queryKey });
    void queryClient.invalidateQueries({ queryKey: source.liteQueryKey });
  };

  const answerDecisionMutation = useMutation({
    mutationFn: answerDecision,
    onMutate: () => captureWatchMutation(hostId),
    onSuccess: onDecisionSuccess,
  });
  const dismissDecisionMutation = useMutation({
    mutationFn: dismissDecision,
    onMutate: () => captureWatchMutation(hostId),
    onSuccess: onDecisionSuccess,
  });

  return { answerDecisionMutation, dismissDecisionMutation };
}

export function useWatchEventActions(hostId: string) {
  const queryClient = useQueryClient();
  const replyAgent = useRpc(replyAgentRpc);
  const resolvePermission = useRpc(resolvePermissionRpc);
  const dismissEvent = useRpc(dismissEventRpc);

  const patchEventInCache = useCallback(
    (updated: WatchEventItem | undefined, source: ReturnType<typeof captureWatchMutation>) => {
      if (!updated) return;
      const updateState = (prev: WatchState | undefined): WatchState | undefined => {
        if (!prev) return prev;
        const events = upsertEventInList(prev.events, updated);
        const unreadCount = events.reduce((acc, item) => acc + (item.handled ? 0 : 1), 0);
        return {
          ...prev,
          latestSeq: Math.max(prev.latestSeq, updated.seq),
          unreadCount,
          events,
        };
      };
      queryClient.setQueryData<WatchState>(source.queryKey, updateState);
      queryClient.setQueryData<WatchState>(source.liteQueryKey, updateState);
    },
    [queryClient],
  );

  const replyMutation = useMutation({
    mutationFn: replyAgent,
    onMutate: () => captureWatchMutation(hostId),
    onSuccess: (result, _vars, source) => {
      if (!source) return;
      if (result.ok && result.event) {
        patchEventInCache(result.event, source);
      }
    },
  });

  const resolvePermissionMutation = useMutation({
    mutationFn: resolvePermission,
    onMutate: () => captureWatchMutation(hostId),
    onSuccess: (result, _vars, source) => {
      if (!source) return;
      if (result.ok && result.event) {
        patchEventInCache(result.event, source);
      }
    },
  });

  const dismissEventMutation = useMutation({
    mutationFn: dismissEvent,
    onMutate: () => captureWatchMutation(hostId),
    onSuccess: (result, _vars, source) => {
      if (!source) return;
      if (result.ok && result.event) {
        patchEventInCache(result.event, source);
      }
    },
  });

  return { replyMutation, resolvePermissionMutation, dismissEventMutation };
}

export function useWatchStore(hostId: string) {
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => watchStateQueryKey(hostId, true), [hostId]);
  const liteQueryKey = useMemo(() => watchStateQueryKey(hostId, false), [hostId]);

  const getWatchState = useRpc(getWatchStateRpc);
  const { replyMutation, resolvePermissionMutation, dismissEventMutation } = useWatchEventActions(hostId);
  const clearHandled = useRpc(clearHandledRpc);
  const updateBotConfig = useRpc(updateBotConfigRpc);
  const ensureNativeBot = useRpc(ensureNativeBotRpc);
  const saveBotPersona = useRpc(saveBotPersonaRpc);
  const upsertMemory = useRpc(upsertMemoryRpc);
  const deleteMemory = useRpc(deleteMemoryRpc);
  const sendBotReply = useRpc(sendBotReplyRpc);

  const stateQuery = useQuery({
    queryKey,
    // WatchQueuePanel never reads state.providers (the Bot modal & Settings screen fetch providers on demand).
    queryFn: ({ signal }) => loadWatchSnapshot(hostId, true, () => getWatchState({ includeProviders: false }), signal),
    staleTime: 10_000,
    structuralSharing: watchSnapshotSharing(hostId),
  });

  const projectMetaQuery = useWatchDecisions(hostId);

  useEffect(() => {
    const botId = stateQuery.data?.botStatus.botAgentId ?? projectMetaQuery.data?.watchBotId;
    if (botId) {
      setWatchBotAgentId(hostId, botId);
    }
  }, [hostId, projectMetaQuery.data?.watchBotId, stateQuery.data?.botStatus.botAgentId]);

  const subscription = useWatchStreamSync(hostId);
  const lastRecoveredAtRef = useRef(0);
  useEffect(() => {
    if (
      stateQuery.dataUpdatedAt > lastRecoveredAtRef.current &&
      (subscription.status === "error" || subscription.status === "closed")
    ) {
      lastRecoveredAtRef.current = stateQuery.dataUpdatedAt;
      // Preserve existing backoff saturation so 15s snapshot polls never trigger rapid reconnect bursts.
      subscription.reconnect({ resetBackoff: false });
    }
  }, [stateQuery.dataUpdatedAt, subscription]);

  const clearHandledMutation = useMutation({
    mutationFn: (input?: { serverId?: string | null }) =>
      clearHandled({ serverId: input?.serverId ?? undefined }),
    onMutate: () => captureWatchMutation(hostId),
    onSuccess: (result, vars, source) => {
      if (!source) return;
      if (!result.ok) return;
      const targetSid = vars?.serverId?.trim() || null;
      const stripHandled = (prev: WatchState | undefined): WatchState | undefined => {
        if (!prev) return prev;
        const localSid = prev.counts.hosts?.find((h) => h.authoritative)?.serverId ?? source.hostId;
        const events = prev.events.filter((item) => {
          if (!item.handled) return true;
          if (!targetSid) return false;
          return (item.serverId ?? localSid) !== targetSid;
        });
        return {
          ...prev,
          events,
          unreadCount: events.reduce((acc, item) => acc + (item.handled ? 0 : 1), 0),
        };
      };
      queryClient.setQueryData<WatchState>(source.queryKey, stripHandled);
      queryClient.setQueryData<WatchState>(source.liteQueryKey, stripHandled);
    },
  });

  const updateBotConfigMutation = useMutation({
    mutationFn: updateBotConfig,
    onMutate: () => captureWatchMutation(hostId),
    onSuccess: (result, _vars, source) => {
      if (!source) return;
      if (!result.ok) return;
      queryClient.setQueryData<WatchState>(source.queryKey, (prev) =>
        prev ? { ...prev, botStatus: result.botStatus } : prev,
      );
      queryClient.setQueryData<WatchState>(source.liteQueryKey, (prev) => prev ? { ...prev, botStatus: result.botStatus } : prev);
    },
  });

  const ensureNativeBotMutation = useMutation({
    mutationFn: ensureNativeBot,
    onMutate: () => captureWatchMutation(hostId),
    onSuccess: (result, _vars, source) => {
      if (!source) return;
      if (!result.ok) return;
      queryClient.setQueryData<WatchState>(source.queryKey, (prev) =>
        prev ? { ...prev, botStatus: result.botStatus } : prev,
      );
      queryClient.setQueryData<WatchState>(source.liteQueryKey, (prev) => prev ? { ...prev, botStatus: result.botStatus } : prev);
    },
  });

  const saveBotPersonaMutation = useMutation({
    mutationFn: saveBotPersona,
    onMutate: () => captureWatchMutation(hostId),
    onSuccess: (result, _vars, source) => {
      if (!source) return;
      if (!result.ok) return;
      queryClient.setQueryData<WatchState>(source.queryKey, (prev) =>
        prev ? { ...prev, botStatus: result.botStatus } : prev,
      );
      queryClient.setQueryData<WatchState>(source.liteQueryKey, (prev) => prev ? { ...prev, botStatus: result.botStatus } : prev);
      void queryClient.invalidateQueries({ queryKey: source.queryKey });
    },
  });

  const upsertMemoryMutation = useMutation({
    mutationFn: upsertMemory,
    onMutate: () => captureWatchMutation(hostId),
    onSuccess: (result, _vars, source) => {
      if (!source) return;
      if (!result.ok) return;
      void queryClient.invalidateQueries({ queryKey: source.queryKey });
      void queryClient.invalidateQueries({ queryKey: source.liteQueryKey });
    },
  });

  const deleteMemoryMutation = useMutation({
    mutationFn: deleteMemory,
    onMutate: () => captureWatchMutation(hostId),
    onSuccess: (result, _vars, source) => {
      if (!source) return;
      if (!result.ok) return;
      void queryClient.invalidateQueries({ queryKey: source.queryKey });
      void queryClient.invalidateQueries({ queryKey: source.liteQueryKey });
    },
  });

  const { answerDecisionMutation, dismissDecisionMutation } = useWatchDecisionActions(hostId);
  const sendBotReplyMutation = useMutation({
    mutationFn: sendBotReply,
    onMutate: () => captureWatchMutation(hostId),
    onSuccess: (result, _vars, source) => {
      if (!source || !result.ok) return;
      void queryClient.invalidateQueries({ queryKey: source.projectMetaKey });
    },
  });

  const refetch = useCallback(() => {
    if (subscription.status === "error" || subscription.status === "closed") {
      subscription.reconnect();
    }
    void projectMetaQuery.refetch();
    return stateQuery.refetch();
  }, [projectMetaQuery, stateQuery, subscription]);

  return {
    state: stateQuery.data,
    decisions: projectMetaQuery.data?.decisions ?? EMPTY_DECISIONS,
    projects: projectMetaQuery.data?.projects ?? EMPTY_PROJECTS,
    isLoading: stateQuery.isLoading,
    isFetching: stateQuery.isFetching || projectMetaQuery.isFetching,
    loadError: stateQuery.error,
    subscription,
    refetch,
    replyMutation,
    resolvePermissionMutation,
    dismissEventMutation,
    clearHandledMutation,
    updateBotConfigMutation,
    ensureNativeBotMutation,
    saveBotPersonaMutation,
    upsertMemoryMutation,
    deleteMemoryMutation,
    answerDecisionMutation,
    dismissDecisionMutation,
    sendBotReplyMutation,
  };
}
