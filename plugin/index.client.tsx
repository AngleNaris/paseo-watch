import type {
  PluginClientContext,
  PluginSidebarItemProps,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { useEffect } from "react";
import {
  BotHandoffDraft,
  clearBotHandoffDraft,
  deliverOrStageBotComposerDraft,
  prependBotQuoteDraft,
} from "./client/BotHandoffDraft";
import { STARGAZE_SVG_ICON } from "./client/stargazeIcon";
import { publishWatchStreamEvent } from "./client/useWatchStore";
import { registerWatchMediaFence } from "./client/WatchMediaBlock";
import { WatchProjectThread } from "./client/WatchProjectThread";
import { WatchQueuePanel } from "./client/WatchQueuePanel";
import { WatchSettingsScreen } from "./client/WatchSettingsScreen";
import { WatchSidebarItem } from "./client/WatchSidebarItem";
import { contributeWatchTimelineCards } from "./client/WatchTimelineCards";
import { WatchtowerScreen } from "./client/WatchtowerScreen";
import {
  clearActiveQuoteDraft,
  getActiveProjectFilter,
  getActiveQuoteDraft,
  getCachedProjects,
  getWatchBotAgentId,
  isActiveDecisionStatus,
  resolveProjectDisplayName,
  setActiveProjectFilter,
  setCachedProjects,
  setWatchBotAgentId,
  subscribeActiveQuoteDraft,
  subscribeCachedProjects,
  subscribeLocateBotMessage,
  subscribeProjectFilter,
} from "./client/watchCollabBus";
import {
  clearAndroidWatchCounts,
  disposeWatchImageLightbox,
  isWebPlatform,
  locateWebWatchMessage,
  mountWebTopTabs,
  notifyAndroidWatchCounts,
  notifyAndroidWatchRoute,
  refreshWebActiveProjectThread,
  updateWebTopTabsTheme,
  reportWatchNavigationError,
  type WebTopTabsController,
  type WebTopTabsKnownHost,
  type WebTopTabsProject,
} from "./client/web";
import {
  getProjectThreadRpc,
  getWatchStateRpc,
  sendBotReplyRpc,
  watchEventsSubscription,
} from "./shared/contracts";
import {
  cancelMediaRpc,
  fetchMediaRpc,
  inspectMediaRpc,
  readMediaChunkRpc,
} from "./shared/media";
import type { WatchStreamEvent } from "./shared/contracts";
import { formatMarkdownQuoteDraft, type QuoteRef } from "./shared/quote";
import { backoff, deadline } from "./shared/network";
import { newerCountsRevision } from "./client/watchTypes";

export default function contribute(client: PluginClientContext) {
  let activeWorkspaceId: string | null = null;
  let activeBotAgentId: string | null = null;
  let selfServerId: string | null = null;
  let selfHostLabel: string | null = null;
  let knownHosts: WebTopTabsKnownHost[] = [];
  let cachedProjects: WebTopTabsProject[] = [];
  let lastCounts: Parameters<typeof notifyAndroidWatchCounts>[0] = null;
  let registeredAndroidCountsKey: string | null = null;
  let unreadCount = 0;
  let openDecisions = 0;
  let lastBotRunning: boolean | null = null;
  let disposed = false;
  let projectCatalogInFlight = false;
  let lastProjectCatalogAt = 0;
  let nonWebPill: ReturnType<PluginClientContext["addComposerPill"]> | null = null;
  let nonWebPillKey = "";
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

  const openProjectScreen = (projectKey?: string | null) => {
    try {
      client.openScreen({
        screenId: "watch-project",
        ...(projectKey ? { params: { projectKey } } : {}),
      });
    } catch (err) {
      reportWatchNavigationError("无法打开项目视图", err);
    }
  };

  const fillQuoteIntoNativeComposer = (
    quoteRef: QuoteRef,
    draftText?: string,
    projectLabel?: string,
    options?: { navigateIfMissing?: boolean },
  ) => {
    const resolvedProject =
      projectLabel?.trim() ||
      resolveProjectDisplayName(quoteRef.projectKey, selfServerId);
    const markdownQuote = formatMarkdownQuoteDraft(quoteRef.snippet, {
      projectLabel: resolvedProject,
    });
    if (!markdownQuote) return;
    const extra = draftText?.trim();
    const payload = extra ? `${markdownQuote}${extra}` : markdownQuote;
    const targetBotId = activeBotAgentId ?? getWatchBotAgentId(selfServerId);
    const { delivered, cancel } = deliverOrStageBotComposerDraft(
      selfServerId,
      targetBotId,
      payload,
      { placement: "prepend", toastMessage: "已引用到输入框" },
    );
    if (delivered) return;
    if (typeof client.composers === "function") {
      const targetComposer =
        (targetBotId ? client.composers({ agentId: targetBotId })[0] : undefined) ??
        client.composers({ focused: true }).find(
          (c) =>
            c.context === "agent" &&
            c.agent?.metadata?.["paseoWatch.role"] === "duty-bot",
        );
      if (targetComposer) {
        cancel();
        void prependBotQuoteDraft(targetComposer, payload);
        return;
      }
    }
    if (options?.navigateIfMissing) {
      void openWatchWorkspace();
    }
  };

  const syncNonWebComposerPill = () => {
    if (disposed || isWebPlatform() || typeof client.addComposerPill !== "function") return;
    if (!activeWorkspaceId || !activeBotAgentId) {
      nonWebPill?.remove();
      nonWebPill = null;
      nonWebPillKey = "";
      return;
    }
    const quote = getActiveQuoteDraft();
    const activeProject = getActiveProjectFilter(selfServerId);
    const pillKey = `${activeWorkspaceId}:${activeBotAgentId}`;
    const label = quote
      ? `已引用`
      : activeProject
        ? resolveProjectDisplayName(activeProject, selfServerId) ?? "项目视图"
        : "项目视图";
    const items: Array<{
      kind: "item";
      id: string;
      title: string;
      icon?: string;
      behavior: { kind: "action"; onPress: () => void };
    }> = [];
    if (quote) {
      items.push({
        kind: "item",
        id: "fill-quote",
        title: "将引用填入输入框",
        icon: "CornerDownLeft",
        behavior: {
          kind: "action",
          onPress: () => {
            const ref = quote.quoteRef;
            const projLabel = quote.projectLabel;
            clearActiveQuoteDraft(selfServerId);
            fillQuoteIntoNativeComposer(ref, undefined, projLabel, { navigateIfMissing: true });
          },
        },
      });
      items.push({
        kind: "item",
        id: "clear-quote",
        title: "取消当前引用",
        icon: "X",
        behavior: { kind: "action", onPress: () => clearActiveQuoteDraft(selfServerId) },
      });
    }
    items.push({
      kind: "item",
      id: "open-project-thread",
      title: activeProject ? "打开项目聚焦视图" : "按项目筛选对话",
      icon: "Folder",
      behavior: { kind: "action", onPress: () => openProjectScreen(activeProject) },
    });
    const button = {
      title: "观星协作",
      label,
      icon: quote ? "Quote" : "Folder",
      visible: Boolean(quote || cachedProjects.length > 0 || activeProject),
      behavior: { kind: "menu" as const, items },
    };
    if (nonWebPill && nonWebPillKey === pillKey) {
      nonWebPill.update(button);
      return;
    }
    nonWebPill?.remove();
    nonWebPillKey = pillKey;
    nonWebPill = client.addComposerPill({
      id: "watch-quote-project-pill",
      workspaceId: activeWorkspaceId,
      agentId: activeBotAgentId,
      button,
    });
  };

  const refreshProjectCatalog = (force = false) => {
    if (disposed || projectCatalogInFlight) return;
    if (!force && Date.now() - lastProjectCatalogAt < 5000) return;
    projectCatalogInFlight = true;
    lastProjectCatalogAt = Date.now();
    void client
      .rpc(getProjectThreadRpc, { limit: 1, offset: 0, includeSystemCards: false })
      .then((res) => {
        if (disposed || !res.ok) return;
        cachedProjects = res.projects;
        openDecisions = res.decisions.filter((d) => isActiveDecisionStatus(d.status)).length;
        if (res.watchBotId) {
          activeBotAgentId = res.watchBotId;
          setWatchBotAgentId(selfServerId, activeBotAgentId);
        }
        if (selfServerId) setCachedProjects(selfServerId, res.projects);
        webTopTabs.update({
          projects: cachedProjects,
          openDecisions,
          activeProjectKey: getActiveProjectFilter(selfServerId),
        });
        syncNonWebComposerPill();
      })
      .catch(() => {})
      .finally(() => {
        projectCatalogInFlight = false;
      });
  };

  const syncWorkspaceSwitchers = (workspaceId: string | null | undefined) => {
    if (disposed || workspaceId === undefined) return;
    activeWorkspaceId = workspaceId;
    webTopTabs.update({
      serverId: selfServerId,
      hostLabel: selfHostLabel,
      botWorkspaceId: workspaceId,
      unreadCount,
      openDecisions,
      knownHosts,
      projects: cachedProjects,
      activeProjectKey: getActiveProjectFilter(selfServerId),
    });
    syncNonWebComposerPill();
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
        openDecisions = state.counts.openDecisions ?? openDecisions;
        activeBotAgentId = state.botStatus.botAgentId ?? activeBotAgentId;
        if (activeBotAgentId) setWatchBotAgentId(selfServerId, activeBotAgentId);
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
        notifyAndroidWatchRoute(selfServerId, state.botStatus.botWorkspaceId ?? activeWorkspaceId, unreadCount + openDecisions);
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
      const prevRunning = lastBotRunning;
      lastBotRunning = ev.botStatus.running;
      activeBotAgentId = ev.botStatus.botAgentId ?? activeBotAgentId;
      if (activeBotAgentId) setWatchBotAgentId(selfServerId, activeBotAgentId);
      syncWorkspaceSwitchers(ev.botStatus.botWorkspaceId);
      if (prevRunning !== null && prevRunning !== ev.botStatus.running) {
        refreshWebActiveProjectThread();
      }
      return;
    }
    if (ev.type === "decision_updated") {
      latestAppliedSeq = Math.max(latestAppliedSeq, ev.seq);
      summaryGeneration++;
      refreshProjectCatalog(true);
      refreshWebActiveProjectThread();
      refreshStateSummary();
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
      if (typeof ev.counts.openDecisions === "number") openDecisions = ev.counts.openDecisions;
      knownHosts = hostsFromCounts(ev.counts);
      webTopTabs.update({ knownHosts, unreadCount, openDecisions });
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
        if (activeBotAgentId) setWatchBotAgentId(selfServerId, activeBotAgentId);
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

  function BoundWatchProjectThread(
    props: Parameters<typeof WatchProjectThread>[0],
  ) {
    return (
      <WatchProjectThread
        {...props}
        onBackToAll={() => openWatchWorkspace()}
      />
    );
  }

  const cleanups = [
    client.addComposerItem({ id: "watch-bot-handoff-draft", Component: BotHandoffDraft }),
    clearBotHandoffDraft,
    registerWatchMediaFence(client, () => selfServerId),
    contributeWatchTimelineCards(client, () => selfServerId, () => activeBotAgentId, () => activeWorkspaceId),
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
    client.addScreen({
      id: "watch-project",
      title: "项目视图",
      Component: BoundWatchProjectThread,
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
      onSelectProject: (projectKey) => {
        setActiveProjectFilter(selfServerId, projectKey);
      },
      onRefreshProjects: () => refreshProjectCatalog(true),
      onLoadProjectThread: async (input) => {
        const res = await deadline(
          client.rpc(getProjectThreadRpc, {
            ...(input.projectKey ? { projectKey: input.projectKey } : {}),
            ...(input.beforeMessageId ? { beforeMessageId: input.beforeMessageId } : { offset: input.offset ?? 0 }),
            limit: input.limit ?? 100,
            includeSystemCards: Boolean(input.includeSystemCards),
          }),
          15_000,
          lifetime.signal,
        );
        if (res.ok) {
          if (res.watchBotId) {
            activeBotAgentId = res.watchBotId;
            setWatchBotAgentId(selfServerId, activeBotAgentId);
          }
          if (res.projects.length > 0) {
            cachedProjects = res.projects;
            if (selfServerId) setCachedProjects(selfServerId, res.projects);
          }
        }
        return res;
      },
      mediaRpc: {
        inspectMedia: (input) => client.rpc(inspectMediaRpc, input),
        fetchMedia: (input) => client.rpc(fetchMediaRpc, input),
        readChunk: (input) => client.rpc(readMediaChunkRpc, input),
        cancelMedia: (input) => client.rpc(cancelMediaRpc, input),
      },
      onSendBotReply: (input) => client.rpc(sendBotReplyRpc, input),
      onFillQuoteDraft: (quoteRef, draftText, projectLabel) =>
        fillQuoteIntoNativeComposer(quoteRef, draftText, projectLabel, { navigateIfMissing: false }),
      onSplitModeChange: (ctx) => {
        if (ctx.mode === "bot" && activeBotAgentId) {
          refreshProjectCatalog(false);
        }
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

  cleanups.push(
    subscribeActiveQuoteDraft(() => {
      if (disposed) return;
      if (isWebPlatform()) {
        const draft = getActiveQuoteDraft();
        if (draft && (!draft.hostId || !selfServerId || draft.hostId === selfServerId)) {
          clearActiveQuoteDraft(selfServerId);
          fillQuoteIntoNativeComposer(draft.quoteRef, undefined, draft.projectLabel, {
            navigateIfMissing: false,
          });
        }
        return;
      }
      syncNonWebComposerPill();
    }),
    subscribeProjectFilter(() => {
      if (disposed) return;
      webTopTabs.update({ activeProjectKey: getActiveProjectFilter(selfServerId) });
      syncNonWebComposerPill();
    }),
    subscribeCachedProjects(() => {
      if (disposed || !selfServerId) return;
      const list = getCachedProjects(selfServerId);
      if (list.length > 0) {
        cachedProjects = [...list];
        webTopTabs.update({ projects: cachedProjects });
        syncNonWebComposerPill();
      }
    }),
    subscribeLocateBotMessage((req) => {
      if (disposed) return;
      if (req.hostId && selfServerId && req.hostId !== selfServerId) return;
      locateWebWatchMessage(req.messageId, req.projectKey ?? null);
    }),
  );

  void Promise.resolve().then(() => client.paseo.hosts.list())
    .then((dir) => {
      if (disposed) return;
      selfServerId = dir.self.serverId ?? null;
      flushEarlyEvents();
      if (activeBotAgentId) setWatchBotAgentId(selfServerId, activeBotAgentId);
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
      () => nonWebPill?.remove(),
      () => webTopTabs.destroy(), disposeWatchImageLightbox, () => subHandle?.(),
    ]) {
      try { cleanup(); } catch (err) { console.warn("[paseo-watch] optional cleanup failed:", err); }
    }
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
}
