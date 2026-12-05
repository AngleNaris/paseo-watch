import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  clearHandledRpc,
  deleteMemoryRpc,
  dismissEventRpc,
  ensureNativeBotRpc,
  getWatchStateRpc,
  replyAgentRpc,
  resolvePermissionRpc,
  saveBotPersonaRpc,
  updateBotConfigRpc,
  upsertMemoryRpc,
  watchEventsSubscription,
  type WatchEventItem,
  type WatchState,
  type WatchStreamEvent,
} from "../shared/contracts";
import { applyWatchStreamEvent, upsertEventInList } from "./watchTypes";

export function watchStateQueryKey(hostId: string, includeProviders: boolean) {
  return ["paseo-watch", "state", hostId, includeProviders ? "full" : "lite"] as const;
}

type StreamBusListener = (event: WatchStreamEvent) => void;
const streamBusListeners = new Map<string, Set<StreamBusListener>>();

export function publishWatchStreamEvent(hostId: string | null | undefined, event: WatchStreamEvent): void {
  if (!hostId) return;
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

/**
 * Lightweight passive cache sync for sidebar items: consumes events pushed by the
 * plugin's single persistent host subscription in index.client.tsx without opening a
 * duplicate watch.events subscription.
 */
export function useWatchStreamBusSync(hostId: string): void {
  const queryClient = useQueryClient();
  const fullKey = useMemo(() => watchStateQueryKey(hostId, true), [hostId]);
  const liteKey = useMemo(() => watchStateQueryKey(hostId, false), [hostId]);

  useEffect(() => {
    let set = streamBusListeners.get(hostId);
    if (!set) {
      set = new Set();
      streamBusListeners.set(hostId, set);
    }
    const listener: StreamBusListener = (streamEvent) => {
      if (streamEvent.type === "snapshot_stale") {
        void queryClient.invalidateQueries({ queryKey: fullKey });
        void queryClient.invalidateQueries({ queryKey: liteKey });
        return;
      }
      queryClient.setQueryData<WatchState>(fullKey, (prev) =>
        applyWatchStreamEvent(prev, streamEvent),
      );
      queryClient.setQueryData<WatchState>(liteKey, (prev) =>
        applyWatchStreamEvent(prev, streamEvent),
      );
    };
    set.add(listener);
    return () => {
      const current = streamBusListeners.get(hostId);
      if (current) {
        current.delete(listener);
        if (current.size === 0) streamBusListeners.delete(hostId);
      }
    };
  }, [fullKey, hostId, liteKey, queryClient]);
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
  const subscriptionInput = useMemo(
    () => (typeof cachedSeq === "number" ? { sinceSeq: cachedSeq } : {}),
    // Intentionally only seed on hostId mount so normal event flow does not restart the stream.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hostId],
  );

  const handleStreamEvent = useCallback(
    (streamEvent: WatchStreamEvent) => {
      if (streamEvent.type === "snapshot_stale") {
        void queryClient.invalidateQueries({ queryKey: fullKey });
        void queryClient.invalidateQueries({ queryKey: liteKey });
        return;
      }
      queryClient.setQueryData<WatchState>(fullKey, (prev) =>
        applyWatchStreamEvent(prev, streamEvent),
      );
      queryClient.setQueryData<WatchState>(liteKey, (prev) =>
        applyWatchStreamEvent(prev, streamEvent),
      );
    },
    [fullKey, liteKey, queryClient],
  );

  const subscription = useSubscription(
    watchEventsSubscription,
    subscriptionInput,
    handleStreamEvent,
  );

  const prevStatusRef = useRef<string>(subscription.status);
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = subscription.status;
    if (
      subscription.status === "live" &&
      (prev === "closed" || prev === "error")
    ) {
      // Catch up any events missed while disconnected.
      void queryClient.invalidateQueries({ queryKey: fullKey });
      void queryClient.invalidateQueries({ queryKey: liteKey });
    }
  }, [fullKey, liteKey, queryClient, subscription.status]);

  return subscription;
}

export function useWatchStore(hostId: string) {
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => watchStateQueryKey(hostId, true), [hostId]);
  const liteQueryKey = useMemo(() => watchStateQueryKey(hostId, false), [hostId]);

  const getWatchState = useRpc(getWatchStateRpc);
  const replyAgent = useRpc(replyAgentRpc);
  const resolvePermission = useRpc(resolvePermissionRpc);
  const dismissEvent = useRpc(dismissEventRpc);
  const clearHandled = useRpc(clearHandledRpc);
  const updateBotConfig = useRpc(updateBotConfigRpc);
  const ensureNativeBot = useRpc(ensureNativeBotRpc);
  const saveBotPersona = useRpc(saveBotPersonaRpc);
  const upsertMemory = useRpc(upsertMemoryRpc);
  const deleteMemory = useRpc(deleteMemoryRpc);

  const stateQuery = useQuery({
    queryKey,
    queryFn: () => getWatchState({ includeProviders: true }),
    staleTime: 10_000,
  });

  const patchEventInCache = useCallback(
    (updated: WatchEventItem | undefined) => {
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
      queryClient.setQueryData<WatchState>(queryKey, updateState);
      queryClient.setQueryData<WatchState>(liteQueryKey, updateState);
    },
    [liteQueryKey, queryClient, queryKey],
  );

  const subscription = useWatchStreamSync(hostId);

  const replyMutation = useMutation({
    mutationFn: replyAgent,
    onSuccess: (result) => {
      if (result.ok && result.event) {
        patchEventInCache(result.event);
      }
    },
  });

  const resolvePermissionMutation = useMutation({
    mutationFn: resolvePermission,
    onSuccess: (result) => {
      if (result.ok && result.event) {
        patchEventInCache(result.event);
      }
    },
  });

  const dismissEventMutation = useMutation({
    mutationFn: dismissEvent,
    onSuccess: (result) => {
      if (result.ok && result.event) {
        patchEventInCache(result.event);
      }
    },
  });

  const clearHandledMutation = useMutation({
    mutationFn: (input?: { serverId?: string | null }) =>
      clearHandled({ serverId: input?.serverId ?? undefined }),
    onSuccess: (result, vars) => {
      if (!result.ok) return;
      const targetSid = vars?.serverId?.trim() || null;
      const stripHandled = (prev: WatchState | undefined): WatchState | undefined => {
        if (!prev) return prev;
        const localSid = prev.counts.hosts?.find((h) => h.authoritative)?.serverId ?? hostId;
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
      queryClient.setQueryData<WatchState>(queryKey, stripHandled);
      queryClient.setQueryData<WatchState>(liteQueryKey, stripHandled);
    },
  });

  const updateBotConfigMutation = useMutation({
    mutationFn: updateBotConfig,
    onSuccess: (result) => {
      if (!result.ok) return;
      queryClient.setQueryData<WatchState>(queryKey, (prev) =>
        prev ? { ...prev, botStatus: result.botStatus } : prev,
      );
    },
  });

  const ensureNativeBotMutation = useMutation({
    mutationFn: ensureNativeBot,
    onSuccess: (result) => {
      if (!result.ok) return;
      queryClient.setQueryData<WatchState>(queryKey, (prev) =>
        prev ? { ...prev, botStatus: result.botStatus } : prev,
      );
    },
  });

  const saveBotPersonaMutation = useMutation({
    mutationFn: saveBotPersona,
    onSuccess: (result) => {
      if (!result.ok) return;
      queryClient.setQueryData<WatchState>(queryKey, (prev) =>
        prev ? { ...prev, botStatus: result.botStatus } : prev,
      );
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  const upsertMemoryMutation = useMutation({
    mutationFn: upsertMemory,
    onSuccess: (result) => {
      if (!result.ok) return;
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: liteQueryKey });
    },
  });

  const deleteMemoryMutation = useMutation({
    mutationFn: deleteMemory,
    onSuccess: (result) => {
      if (!result.ok) return;
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: liteQueryKey });
    },
  });

  const refetch = useCallback(() => {
    return stateQuery.refetch();
  }, [stateQuery]);

  return {
    state: stateQuery.data,
    isLoading: stateQuery.isLoading,
    isFetching: stateQuery.isFetching,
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
  };
}
