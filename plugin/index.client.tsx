import type {
  PluginClientContext,
  PluginSidebarItemProps,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { useEffect } from "react";
import { BotHandoffDraft, clearBotHandoffDraft } from "./client/BotHandoffDraft";
import { STARGAZE_SVG_ICON } from "./client/stargazeIcon";
import { publishWatchStreamEvent } from "./client/useWatchStore";
import { registerWatchMediaFence } from "./client/WatchMediaBlock";
import { WatchQueuePanel } from "./client/WatchQueuePanel";
import { WatchSettingsScreen } from "./client/WatchSettingsScreen";
import { WatchSidebarItem } from "./client/WatchSidebarItem";
import { contributeWatchTimelineCards } from "./client/WatchTimelineCards";
import { WatchtowerScreen } from "./client/WatchtowerScreen";
import {
  clearAndroidWatchCounts,
  disposeWatchImageLightbox,
  mountWebTopTabs,
  notifyAndroidWatchCounts,
  notifyAndroidWatchRoute,
  updateWebTopTabsTheme,
  reportWatchNavigationError,
  type WebTopTabsController,
  type WebTopTabsKnownHost,
} from "./client/web";
import {
  getWatchStateRpc,
  watchEventsSubscription,
} from "./shared/contracts";
import type { WatchStreamEvent } from "./shared/contracts";
import { backoff, deadline } from "./shared/network";
import { newerCountsRevision } from "./client/watchTypes";

export default function contribute(client: PluginClientContext) {
  let activeWorkspaceId: string | null = null;
  let selfServerId: string | null = null;
  let selfHostLabel: string | null = null;
  let knownHosts: WebTopTabsKnownHost[] = [];
  let lastCounts: Parameters<typeof notifyAndroidWatchCounts>[0] = null;
  let registeredAndroidCountsKey: string | null = null;
  let unreadCount = 0;
  let disposed = false;
  const lifetime = new AbortController();
  const pendingStreamEvents: WatchStreamEvent[] = [];
  let latestAppliedSeq = 0;
  let latestObservedSeq = 0;
  let countsRevision = 0;
  let summaryGeneration = 0;
  const summaryHealth = { lastSuccessfulSummaryAt: 0, stale: true };
  const publishEvent = (event: WatchStreamEvent) => {
    if (selfServerId) publishWatchStreamEvent(selfServerId, event);
    else { pendingStreamEvents.push(event); if (pendingStreamEvents.length > 512) pendingStreamEvents.shift(); }
  };
  const flushEarlyEvents = () => { if (selfServerId) for (const event of pendingStreamEvents.splice(0)) publishWatchStreamEvent(selfServerId, event); };

  const pushAndroidCounts = (counts: Parameters<typeof notifyAndroidWatchCounts>[0]) => {
    const nextKey = notifyAndroidWatchCounts(counts, {
      serverId: selfServerId,
      hostLabel: selfHostLabel,
    });
    if (nextKey && registeredAndroidCountsKey && registeredAndroidCountsKey !== nextKey) {
      clearAndroidWatchCounts(registeredAndroidCountsKey);
    }
    if (nextKey) registeredAndroidCountsKey = nextKey;
  };

  const hostsFromCounts = (counts: Parameters<typeof notifyAndroidWatchCounts>[0]): WebTopTabsKnownHost[] => {
    if (!counts?.hosts) return knownHosts;
    const now = Date.now();
    return counts.hosts.map((h) => ({
      serverId: h.serverId,
      hostLabel: h.hostLabel || h.serverId,
      running: h.running,
      pending: h.question + h.permission + h.failed + h.completed,
      authoritative: h.authoritative,
      updatedAt: now,
    }));
  };
  let webTopTabs: WebTopTabsController = { update() {}, destroy() {} };
  let openNonce = 0;
  const openQueueScreen = () => {
    try { client.openScreen({ screenId: "watch-queue" }); }
    catch (err) { reportWatchNavigationError("无法打开待关注队列", err); }
  };

  const openWatchWorkspace = (openScreen = (input: Parameters<typeof client.openScreen>[0]) => client.openScreen(input)) => {
    try { return openScreen({ screenId: "watchtower", params: { openNative: "1", nonce: String(++openNonce) } }); }
    catch (err) { reportWatchNavigationError("无法打开观星台", err); }
  };

  const openWatchSettings = async (report = reportWatchNavigationError) => {
    try {
      await client.openSettings("watch-settings");
    } catch (err) {
      report("无法打开观星台设置", err);
    }
  };

  const syncWorkspaceSwitchers = (workspaceId: string | null | undefined) => {
    if (disposed || workspaceId === undefined) return;
    activeWorkspaceId = workspaceId;
    webTopTabs.update({
      serverId: selfServerId,
      hostLabel: selfHostLabel,
      botWorkspaceId: workspaceId,
      unreadCount,
      knownHosts,
    });
  };

  let summaryInFlight: Promise<void> | null = null;
  let summaryPending = false;
  let summaryTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSummaryAt = 0;
  let summaryFailures = 0;
  type PendingSummarySlot = {
    promise: ReturnType<typeof client.rpc<typeof getWatchStateRpc.input, typeof getWatchStateRpc.output>>;
    expiredAt?: number;
  };
  let pendingSummaryRpc: PendingSummarySlot | null = null;

  const refreshStateSummary = () => {
    if (disposed) return;
    if (summaryInFlight) {
      summaryPending = true;
      return;
    }
    const elapsed = Date.now() - lastSummaryAt;
    if (lastSummaryAt > 0 && elapsed < 800) {
      if (!summaryTimer) {
        summaryTimer = setTimeout(() => {
          summaryTimer = null;
          refreshStateSummary();
        }, 800 - elapsed);
      }
      return;
    }
    if (summaryTimer) {
      clearTimeout(summaryTimer);
      summaryTimer = null;
    }
    const generation = summaryGeneration;
    const run = (async () => {
      try {
        if (pendingSummaryRpc?.expiredAt !== undefined && Date.now() - pendingSummaryRpc.expiredAt >= 60_000) {
          pendingSummaryRpc = null;
        }
        if (!pendingSummaryRpc) {
          const slot: PendingSummarySlot = {
            promise: client.rpc(getWatchStateRpc, { includeProviders: false }),
          };
          pendingSummaryRpc = slot;
          void slot.promise.finally(() => { if (pendingSummaryRpc === slot) pendingSummaryRpc = null; }).catch(() => {});
        }
        const activeSlot = pendingSummaryRpc;
        const state = await deadline(activeSlot.promise, 12_000, lifetime.signal, () => {
          if (activeSlot.expiredAt === undefined) activeSlot.expiredAt = Date.now();
        });
        if (disposed) return;
        if (generation !== summaryGeneration && state.latestSeq < latestObservedSeq) { summaryPending = true; return; }
        lastSummaryAt = Date.now();
        summaryFailures = 0;
        if (subscriptionFailures >= 6 && !subscriptionTimer) {
          subscriptionFailures = 0;
          subscribe();
        }
        summaryHealth.lastSuccessfulSummaryAt = lastSummaryAt;
        summaryHealth.stale = state.stale ?? false;
        latestAppliedSeq = Math.max(latestAppliedSeq, state.latestSeq);
        unreadCount = state.unreadCount;
        if (state.localHostLabel && !selfHostLabel) {
          selfHostLabel = state.localHostLabel;
        }
        const revision = state.countsRevision ?? state.counts.countsRevision ?? 0;
        if (newerCountsRevision(countsRevision, revision)) {
          countsRevision = revision;
          lastCounts = state.counts;
          knownHosts = hostsFromCounts(state.counts);
          pushAndroidCounts(state.counts);
        }
        notifyAndroidWatchRoute(selfServerId, state.botStatus.botWorkspaceId ?? activeWorkspaceId, unreadCount);
        syncWorkspaceSwitchers(state.botStatus.botWorkspaceId);
      } catch {
        summaryHealth.stale = true;
        lastSummaryAt = Date.now();
        summaryFailures++;
        if (summaryFailures <= 6) summaryPending = true;
      }
    })().finally(() => {
      if (summaryInFlight === run) summaryInFlight = null;
      if (summaryPending && !disposed) {
        summaryPending = false;
        if (!summaryTimer) {
          summaryTimer = setTimeout(() => {
            summaryTimer = null;
            refreshStateSummary();
          }, summaryFailures ? backoff(summaryFailures, 800, 30_000) : 500);
        }
      }
    });
    summaryInFlight = run;
  };

  let subscriptionFailures = 0;
  let subscriptionTimer: ReturnType<typeof setTimeout> | null = null;
  let subHandle: ReturnType<typeof client.subscribe> | undefined;
  const onEvent = (ev: WatchStreamEvent) => {
    latestObservedSeq = Math.max(latestObservedSeq, ev.seq);
    publishEvent(ev);
    if (ev.type === "bot_status") {
      summaryGeneration++;
      latestAppliedSeq = Math.max(latestAppliedSeq, ev.seq);
      syncWorkspaceSwitchers(ev.botStatus.botWorkspaceId);
      return;
    }
    if (ev.type === "counts") {
      // Every server-side subscription resume emits counts, including SDK-transparent recovery.
      if (ev.seq > latestAppliedSeq) refreshStateSummary();
      const revision = ev.countsRevision ?? ev.counts.countsRevision ?? 0;
      if (!newerCountsRevision(countsRevision, revision)) return;
      summaryGeneration++;
      countsRevision = revision;
      lastCounts = ev.counts;
      if (ev.activeEvents) unreadCount = ev.activeEvents.length;
      knownHosts = hostsFromCounts(ev.counts);
      webTopTabs.update({ knownHosts, unreadCount });
      pushAndroidCounts(ev.counts);
      return;
    }
    latestAppliedSeq = Math.max(latestAppliedSeq, ev.seq);
    summaryGeneration++;
    refreshStateSummary();
  };
  const subscribe = () => {
    if (disposed) return;
    const closed = () => {
      if (disposed || subscriptionTimer || subscriptionFailures >= 6) return;
      summaryHealth.stale = true;
      subscriptionTimer = setTimeout(() => { subscriptionTimer = null; subscribe(); refreshStateSummary(); }, backoff(++subscriptionFailures, 500, 15_000));
    };
    try {
      subHandle?.();
      subHandle = undefined;
      subHandle = client.subscribe(watchEventsSubscription, { sinceSeq: latestAppliedSeq }, onEvent, { onClosed: closed });
      void subHandle.ready?.then(() => { subscriptionFailures = 0; refreshStateSummary(); }, closed);
    } catch (err) {
      console.warn("[paseo-watch] background subscription unavailable:", err);
      closed();
    }
  };

  function BoundWatchSidebarItem(props: PluginSidebarItemProps) {
    useEffect(() => {
      updateWebTopTabsTheme(props.theme.colors);
    }, [props.theme.colors]);

    useEffect(() => {
      if (!selfServerId && props.host.id) {
        selfServerId = props.host.id;
        flushEarlyEvents();
        selfHostLabel = props.host.label || selfHostLabel;
        webTopTabs.update({ serverId: selfServerId, hostLabel: selfHostLabel });
      }
    }, [props.host.id, props.host.label]);

    return (
      <WatchSidebarItem
        {...props}
        onOpenWatch={() => openWatchWorkspace(input => props.openScreen(input))}
      />
    );
  }

  function BoundWatchQueuePanel(
    props: Parameters<typeof WatchQueuePanel>[0],
  ) {
    return (
      <WatchQueuePanel
        {...props}
        onOpenWatch={() => openWatchWorkspace()}
        onOpenSettings={openWatchSettings}
      />
    );
  }

  function BoundWatchQueueDockPanel(props: PluginWorkspacePanelProps) {
    return (
      <WatchQueuePanel
        theme={props.theme}
        host={props.host}
        layout={props.layout}
        navigation={props.navigation}
        params={{ workspaceId: props.workspaceId }}
        dockMode
        onOpenSettings={openWatchSettings}
      />
    );
  }

  function BoundWatchtowerScreen(
    props: Parameters<typeof WatchtowerScreen>[0],
  ) {
    useEffect(() => {
      updateWebTopTabsTheme(props.theme.colors);
    }, [props.theme.colors]);
    return <WatchtowerScreen {...props} onOpenQueuePanel={undefined} />;
  }

  const cleanups = [
    client.addComposerItem({ id: "watch-bot-handoff-draft", Component: BotHandoffDraft }),
    clearBotHandoffDraft,
    registerWatchMediaFence(client, () => selfServerId),
    contributeWatchTimelineCards(client, () => selfServerId),
    client.addScreen({
      id: "watch-queue",
      title: "待关注",
      Component: BoundWatchQueuePanel,
    }),
    client.addWorkspacePanel({
      id: "watch-queue-dock",
      title: "待关注",
      icon: STARGAZE_SVG_ICON,
      locations: ["explorer"],
      Component: BoundWatchQueueDockPanel,
    }),
    client.addScreen({
      id: "watchtower",
      title: "观星台",
      Component: BoundWatchtowerScreen,
    }),
    client.addSidebarHeaderItem({
      id: "watchtower-nav",
      title: "观星台",
      Component: BoundWatchSidebarItem,
    }),
    client.addCommandCenterItem({
      id: "open-watchtower",
      title: "打开观星台 (Stargaze)",
      icon: STARGAZE_SVG_ICON,
      keywords: ["观星台", "观星", "星台", "巡检", "stargaze", "watch", "watchtower", "bot", "值班", "值班台", "审批"],
      context: "global",
      onSelect() {
        void openWatchWorkspace();
      },
    }),
    client.addCommandCenterItem({
      id: "open-watch-queue",
      title: "打开待关注队列 (观星台)",
      icon: STARGAZE_SVG_ICON,
      keywords: ["观星台", "stargaze", "watch", "queue", "待关注", "审批"],
      context: "global",
      onSelect() {
        openQueueScreen();
      },
    }),
    client.addSettingsScreen({
      id: "watch-settings",
      title: "观星台",
      icon: STARGAZE_SVG_ICON,
      Component: WatchSettingsScreen,
    }),
  ];

  try {
    webTopTabs = mountWebTopTabs({
      supportsSplit: true,
      onSelectBot: () => openWatchWorkspace(),
      onSelectQueue: openQueueScreen,
      onOpenSettings: openWatchSettings,
      onSplitModeChange: (ctx) => {
        if (ctx.splitActive && ctx.mode === "bot" && ctx.botWorkspaceId) {
          try {
            client.openPanel("watch-queue-dock", {
              workspaceId: ctx.botWorkspaceId,
              location: "explorer",
            });
          } catch {
            // Host explorer panel may still be mounting; retry on next layout sync.
          }
        }
      },
    });
  } catch (err) {
    console.warn("[paseo-watch] Web enhancement unavailable:", err);
  }

  void Promise.resolve().then(() => client.paseo.hosts.list())
    .then((dir) => {
      if (disposed) return;
      selfServerId = dir.self.serverId ?? null;
      flushEarlyEvents();
      const selfMeta = dir.self as { label?: string | null; hostname?: string | null };
      selfHostLabel = selfMeta.label?.trim() || selfMeta.hostname?.trim() || selfServerId;
      if (knownHosts.length === 0) {
        const list: WebTopTabsKnownHost[] = [];
        if (selfServerId) {
          list.push({ serverId: selfServerId, hostLabel: selfHostLabel || selfServerId });
        }
        for (const h of dir.hosts) {
          if (h.enabled && h.status === "online" && h.serverId && h.serverId !== selfServerId) {
            list.push({ serverId: h.serverId, hostLabel: h.label?.trim() || h.serverId });
          }
        }
        knownHosts = list;
      }
      webTopTabs.update({
        serverId: selfServerId,
        hostLabel: selfHostLabel,
        botWorkspaceId: activeWorkspaceId,
        unreadCount,
        knownHosts,
      });
      if (lastCounts) {
        pushAndroidCounts(lastCounts);
      }
    })
    .catch(err => console.warn("[paseo-watch] hosts.list failed:", err));

  subscribe();
  const summaryPoll = setInterval(refreshStateSummary, 15_000);
  refreshStateSummary();

  return () => {
    disposed = true;
    lifetime.abort();
    clearInterval(summaryPoll);
    if (subscriptionTimer) clearTimeout(subscriptionTimer);
    if (summaryTimer) {
      clearTimeout(summaryTimer);
      summaryTimer = null;
    }
    for (const cleanup of [
      () => clearAndroidWatchCounts(registeredAndroidCountsKey ?? selfServerId),
      () => webTopTabs.destroy(), disposeWatchImageLightbox, () => subHandle?.(),
    ]) {
      try { cleanup(); } catch (err) { console.warn("[paseo-watch] optional cleanup failed:", err); }
    }
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
}
