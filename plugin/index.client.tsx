import type {
  PluginClientContext,
  PluginComposer,
  PluginSidebarItemProps,
  PluginSurfaceProps,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { useEffect } from "react";
import {
  BotHandoffDraft,
  clearBotHandoffDraft,
  getMountedDutyBotComposer,
  stageBotQuoteAttachment,
} from "./client/BotHandoffDraft";
import { attachQuoteToNativeComposer } from "./client/quoteComposer";
import { STARGAZE_SVG_ICON } from "./client/stargazeIcon";
import { publishWatchStreamEvent } from "./client/useWatchStore";
import { registerWatchMediaFence } from "./client/WatchMediaBlock";
import { WatchProjectThread } from "./client/WatchProjectThread";
import { WatchQueuePanel } from "./client/WatchQueuePanel";
import { trimBotRpc } from "./shared/bot-history";
import { WatchSettingsScreen } from "./client/WatchSettingsScreen";
import { WatchSidebarItem } from "./client/WatchSidebarItem";
import { contributeWatchTimelineCards } from "./client/WatchTimelineCards";
import { WatchBotConversation } from "./client/WatchBotConversation";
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
  getWebTimelineConversation,
  isWebPlatform,
  locateWebWatchMessage,
  mountWebTopTabs,
  notifyAndroidWatchCounts,
  notifyAndroidWatchRoute,
  refreshWebActiveProjectThread,
  showWebWatchNotice,
  updateWebTopTabsTheme,
  reportWatchNavigationError,
  type WebTopTabsController,
  type WebTopTabsKnownHost,
  type WebTopTabsProject,
} from "./client/web";
import {
  getProjectThreadRpc,
  getWatchStateRpc,
  searchQuoteAttachmentsRpc,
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
import { WATCH_QUOTE_ATTACHMENT_SOURCE_ID, type QuoteRef } from "./shared/quote";
import { backoff, deadline, STREAM_CONNECT_MS, STREAM_STABLE_MS } from "./shared/network";
import { newerCountsRevision } from "./client/watchTypes";

export default function contribute(client: PluginClientContext) {
  let activeWorkspaceId: string | null = null;
  let activeBotAgentId: string | null = null;
  const trimmedFromIds = new Set<string>();
  const recordTrimmedBot = (id: string) => {
    const normalized = id.trim();
    if (!normalized) return;
    trimmedFromIds.add(normalized);
    if (trimmedFromIds.size > 64) {
      const oldest = trimmedFromIds.values().next().value;
      if (oldest !== undefined) trimmedFromIds.delete(oldest);
    }
  };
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
    // The startup directory lookup may never return. Only the authoritative row identifies this host.
    if (!selfServerId) {
      const self = counts.hosts.find(host => host.authoritative);
      if (self?.serverId) {
        selfServerId = self.serverId;
        selfHostLabel = self.hostLabel || selfHostLabel;
        flushEarlyEvents();
        if (activeBotAgentId) setWatchBotAgentId(selfServerId, activeBotAgentId);
        webTopTabs.update({ serverId: selfServerId, hostLabel: selfHostLabel });
      }
    }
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

  const continuous = typeof client.paseo?.agents?.ref === "function";
  type ConversationListener = (agentId?: string | null) => void;
  const conversationListeners = new Set<ConversationListener>();
  const watchConversation = (listener: ConversationListener) => {
    conversationListeners.add(listener);
    return () => { conversationListeners.delete(listener); };
  };
  const refreshConversation = (id?: string | null) => conversationListeners.forEach(listener => listener(id));

  const openWatchWorkspace = (openScreen = (input: Parameters<typeof client.openScreen>[0]) => client.openScreen(input), keepSession = false) => {
    try {
      if (activeBotAgentId && client.composers?.({ agentId: activeBotAgentId }).some(c => c.prompt || c.attachments?.length)) keepSession = true;
    } catch { keepSession = true; }
    try { return openScreen({ screenId: "watchtower", params: { ...(continuous ? { continuous: "1" } : { openNative: "1" }), nonce: String(++openNonce), ...(keepSession ? { keepSession: "1" } : {}) } }); }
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

  let hasQuoteAttachmentSource = false;
  let botHydrateInFlight: Promise<string | null> | null = null;

  const hydrateLiveBotAgentId = (): Promise<string | null> => {
    if (disposed) return Promise.resolve(null);
    if (botHydrateInFlight) return botHydrateInFlight;
    const run = (async (): Promise<string | null> => {
      const initialBotId = activeBotAgentId;
      let discoveredId: string | null = null;
      try {
        const state = await deadline(
          client.rpc(getWatchStateRpc, { includeProviders: false }),
          5_000,
          lifetime.signal,
        );
        if (disposed) return null;
        if (activeBotAgentId !== initialBotId || state.latestSeq < latestAppliedSeq) return activeBotAgentId;
        if (state.botStatus.botWorkspaceId) {
          activeWorkspaceId = state.botStatus.botWorkspaceId;
        }
        const stateBotId = state.botStatus.botAgentId?.trim() || null;
        if (stateBotId && !trimmedFromIds.has(stateBotId)) {
          discoveredId = stateBotId;
          activeBotAgentId = stateBotId;
          setWatchBotAgentId(selfServerId, stateBotId);
          if (typeof client.composers !== "function" || client.composers({ agentId: stateBotId }).length > 0) {
            return stateBotId;
          }
        }
      } catch {
        // Fall through to Paseo live agents directory check.
      }
      try {
        const listAgents = client.paseo?.agents?.list;
        if (typeof listAgents === "function") {
          const page = await deadline(listAgents({ page: { limit: 50 } }), 5_000, lifetime.signal);
          if (disposed) return null;
          if (activeBotAgentId !== (discoveredId ?? initialBotId)) return activeBotAgentId;
          const entries = Array.isArray(page?.entries) ? page.entries : [];
          const listed = entries
            .map((entry) => ("agent" in entry && entry.agent ? entry.agent : entry) as {
              id?: string;
              status?: string;
              archivedAt?: string | null;
              updatedAt?: string;
              metadata?: Record<string, unknown>;
            });
          const knownId = discoveredId ?? initialBotId;
          if (knownId && !listed.some(a => a.id === knownId && a.archivedAt)) return knownId;
          const candidates = listed
            .filter(
              (a) =>
                typeof a?.id === "string" &&
                a.id.trim().length > 0 &&
                !a.archivedAt &&
                !trimmedFromIds.has(a.id.trim()) &&
                a.metadata?.["paseoWatch.role"] === "duty-bot",
            )
            .sort((a, b) => {
              const aClosed = a.status === "closed" ? 1 : 0;
              const bClosed = b.status === "closed" ? 1 : 0;
              if (aClosed !== bClosed) return aClosed - bClosed;
              return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
            });
          const liveDuty = candidates[0]?.id?.trim() ?? null;
          if (liveDuty) {
            activeBotAgentId = liveDuty;
            setWatchBotAgentId(selfServerId, liveDuty);
            return liveDuty;
          }
        }
      } catch {
        // Keep previously discovered ID if any.
      }
      return activeBotAgentId ?? discoveredId ?? getWatchBotAgentId(selfServerId);
    })().finally(() => {
      if (botHydrateInFlight === run) botHydrateInFlight = null;
    });
    botHydrateInFlight = run;
    return run;
  };

  const attachQuoteIntoNativeComposer = (
    quoteRef: QuoteRef,
    projectLabel?: string,
    sourceLabel?: string,
    options?: { navigateIfMissing?: boolean },
  ) =>
    attachQuoteToNativeComposer(
      {
        getHostId: () => selfServerId,
        getBotAgentId: () => activeBotAgentId ?? getWatchBotAgentId(selfServerId),
        setBotAgentId: (id) => {
          activeBotAgentId = id;
          setWatchBotAgentId(selfServerId, id);
        },
        resolveProjectLabel: (projectKey) => resolveProjectDisplayName(projectKey, selfServerId),
        getUrlAgentId: () => (isWebPlatform() ? getWebTimelineConversation()?.agentId ?? null : null),
        composers: typeof client.composers === "function" ? (sel) => client.composers(sel) : undefined,
        getMountedComposer: getMountedDutyBotComposer,
        hydrateBotAgentId: hydrateLiveBotAgentId,
        hasAttachmentSource: hasQuoteAttachmentSource,
        stageFallbackAttachment: (agentId, sourceId, item) =>
          stageBotQuoteAttachment(selfServerId, agentId, sourceId, item, {
            toastMessage: "已附加引用到观星 Bot",
          }),
        openWatchWorkspace: () => {
          // A staged native quote attachment can only be consumed by Paseo's
          // composer. Keep this explicit action separate from normal navigation.
          if (continuous) client.openScreen({ screenId: "watchtower", params: {
            nativeQuote: "1", keepSession: "1", nonce: String(++openNonce),
          } });
          else void openWatchWorkspace(undefined, true);
        },
        notify: (message, variant) => {
          if (isWebPlatform()) {
            showWebWatchNotice(message, variant);
          } else if (variant === "error") {
            reportWatchNavigationError("引用失败", message);
          }
        },
      },
      {
        quoteRef,
        projectLabel,
        sourceLabel,
        navigateIfMissing: options?.navigateIfMissing,
      },
    );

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
        title: "将引用附加到输入框",
        icon: "CornerDownLeft",
        behavior: {
          kind: "action",
          onPress: () => {
            const ref = quote.quoteRef;
            const projLabel = quote.projectLabel;
            const srcLabel = quote.sourceLabel;
            clearActiveQuoteDraft(selfServerId);
            void attachQuoteIntoNativeComposer(ref, projLabel, srcLabel, { navigateIfMissing: true });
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
        if (res.watchBotId && !activeBotAgentId) {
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
    botId: string | null;
    promise: ReturnType<typeof client.rpc<typeof getWatchStateRpc.input, typeof getWatchStateRpc.output>>;
    generation: number;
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
    const run = (async () => {
      try {
        if (pendingSummaryRpc?.expiredAt !== undefined && Date.now() - pendingSummaryRpc.expiredAt >= 60_000) {
          pendingSummaryRpc = null;
        }
        if (!pendingSummaryRpc) {
          const slot: PendingSummarySlot = {
            botId: activeBotAgentId,
            generation: summaryGeneration,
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
        // A retry may rejoin the same slow RPC long after newer stream frames arrived.
        if (state.latestSeq < latestObservedSeq) {
          if (activeSlot.generation !== summaryGeneration) summaryPending = true;
          return;
        }
        lastSummaryAt = Date.now();
        summaryFailures = 0;
        summaryHealth.lastSuccessfulSummaryAt = lastSummaryAt;
        summaryHealth.stale = state.stale ?? false;
        const prevAppliedSeq = latestAppliedSeq;
        latestAppliedSeq = Math.max(latestAppliedSeq, state.latestSeq);
        const revision = state.countsRevision ?? state.counts.countsRevision ?? 0;
        if (revision >= countsRevision) {
          unreadCount = state.unreadCount;
          openDecisions = state.counts.openDecisions ?? openDecisions;
        }
        const incomingBotId = state.botStatus.botAgentId?.trim() || null;
        if (
          incomingBotId &&
          !trimmedFromIds.has(incomingBotId) &&
          (activeSlot.botId === activeBotAgentId || state.latestSeq > prevAppliedSeq)
        ) {
          activeBotAgentId = incomingBotId;
        }
        if (activeBotAgentId) setWatchBotAgentId(selfServerId, activeBotAgentId);
        if (state.localHostLabel && !selfHostLabel) {
          selfHostLabel = state.localHostLabel;
        }
        // A changed count should also arrive over the stream. Give delayed frames time to catch up.
        if (revision > countsRevision) expectStreamEvent();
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
  let streamTimer: ReturnType<typeof setTimeout> | undefined;
  let expectStreamEvent: () => void;
  let subHandle: ReturnType<typeof client.subscribe> | undefined;
  let autoTrimming = false;
  const isTrustedBotComposer = (composer: PluginComposer | undefined): composer is PluginComposer =>
    Boolean(
      composer &&
      (composer.context === undefined || composer.context === "agent") &&
      (!composer.agent || composer.agent.metadata?.["paseoWatch.role"] === "duty-bot"),
    );

  const visibleBot = (id: string) => {
    const route = getWebTimelineConversation();
    if (disposed || !selfServerId || route?.hostId !== selfServerId) return false;
    let composers: readonly PluginComposer[];
    try {
      if (typeof client.composers !== "function") return false;
      composers = client.composers({ agentId: id }) ?? [];
    } catch { return false; }
    if (composers.some(c => c.agent && c.agent.metadata?.["paseoWatch.role"] !== "duty-bot")) return false;
    const focused = !route.agentId && route.workspaceId === activeWorkspaceId &&
      (() => {
        try { return (client.composers({ focused: true }) ?? []).some(c => composers.includes(c)); }
        catch { return false; }
      })();
    return (route.agentId === id || focused) && !composers.some(c => c.prompt || c.attachments?.length);
  };

  // The durable status frame and RPC can arrive in either order. Settings surfaces
  // don't receive host navigation. Composer focus reveals the native agent tab.
  let openedTrimId: string | undefined;
  let pendingTrimFollow: { agentId: string; manual: boolean; promise: Promise<void> } | null = null;
  const followTrim = async (previousId: string, agentId: string, manual = false, baseSeq?: number) => {
    const prev = previousId.trim();
    const next = agentId.trim();
    if (disposed || !prev || !next || prev === next) return;
    const supersedesStale = baseSeq !== undefined && baseSeq >= latestAppliedSeq;
    if (activeBotAgentId && activeBotAgentId !== prev && activeBotAgentId !== next && !supersedesStale) return;
    recordTrimmedBot(prev);
    activeBotAgentId = next;
    setWatchBotAgentId(selfServerId, next);
    syncNonWebComposerPill();
    // The logical screen owns its composer and scroll anchor. Neither the RPC
    // result nor a second status notification should focus an agent tab.
    if (continuous) {
      refreshConversation();
      return;
    }
    if (pendingTrimFollow?.agentId === next) {
      if (manual) pendingTrimFollow.manual = true;
      return await pendingTrimFollow.promise;
    }
    if (openedTrimId === next || (!manual && !visibleBot(prev))) return;
    openedTrimId = next;
    setActiveProjectFilter(selfServerId, null);
    const slot = { agentId: next, manual, promise: Promise.resolve() };
    const run = (async () => {
      try {
        try {
          if (typeof client.composers === "function") {
            const composer = (client.composers({ agentId: next }) ?? []).find(isTrustedBotComposer);
            if (composer?.focus) {
              await deadline(Promise.resolve().then(() => composer.focus()), 5_000, lifetime.signal);
              return;
            }
          }
        } catch { /* The host may still be registering the new agent. */ }
        if (disposed || activeBotAgentId !== next || (!slot.manual && !visibleBot(prev))) {
          if (openedTrimId === next) openedTrimId = undefined;
          return;
        }
        try {
          client.openScreen({ screenId: "watchtower", params: {
            openNative: "1", agentId: next, keepSession: "1", nonce: String(++openNonce),
          } });
        } catch (err) {
          if (openedTrimId === next) openedTrimId = undefined;
          throw err;
        }
      } finally {
        if (pendingTrimFollow === slot) pendingTrimFollow = null;
      }
    })();
    slot.promise = run;
    pendingTrimFollow = slot;
    return await run;
  };

  const trimVisibleBot = async (id: string) => {
    if (autoTrimming || disposed) return;
    try {
      if (continuous ? !conversationListeners.size : !isWebPlatform() || !visibleBot(id)) return;
      autoTrimming = true;
      const result = await deadline(client.rpc(trimBotRpc, { botAgentId: id, manual: false }), 20_000, lifetime.signal);
      if (result.status === "rotated" && result.botAgentId) await followTrim(id, result.botAgentId);
    } catch { /* Opening the watchtower retries with a fresh snapshot. */ }
    finally { autoTrimming = false; }
  };
  const onEvent = (ev: WatchStreamEvent) => {
    const live = ev.seq > latestObservedSeq;
    latestObservedSeq = Math.max(latestObservedSeq, ev.seq);
    publishEvent(ev);
    if (ev.type === "bot_status") {
      if (ev.trimmedFromAgentId) recordTrimmedBot(ev.trimmedFromAgentId);
      if (ev.seq < latestAppliedSeq || (ev.seq === latestAppliedSeq && !live)) {
        if (live && ev.trimmedFromAgentId && ev.botStatus.botAgentId && ev.botStatus.botAgentId === activeBotAgentId) {
          void followTrim(ev.trimmedFromAgentId, ev.botStatus.botAgentId).catch(err =>
            reportWatchNavigationError("无法打开观星台", err));
        }
        return;
      }
      summaryGeneration++;
      latestAppliedSeq = Math.max(latestAppliedSeq, ev.seq);
      const prevRunning = lastBotRunning;
      lastBotRunning = ev.botStatus.running;
      activeBotAgentId = ev.botStatus.botAgentId ?? activeBotAgentId;
      if (activeBotAgentId) setWatchBotAgentId(selfServerId, activeBotAgentId);
      syncWorkspaceSwitchers(ev.botStatus.botWorkspaceId);
      refreshConversation(ev.botStatus.botAgentId);
      if (live && ev.trimmedFromAgentId && ev.botStatus.botAgentId) {
        void followTrim(ev.trimmedFromAgentId, ev.botStatus.botAgentId).catch(err =>
          reportWatchNavigationError("无法打开观星台", err));
      } else if (live && ev.botStatus.historyReady && ev.botStatus.botAgentId) {
        void trimVisibleBot(ev.botStatus.botAgentId);
      }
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
      if (ev.seq > latestAppliedSeq) {
        summaryGeneration++;
        refreshStateSummary();
      }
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
    let ended = false;
    let streamingSince: number | undefined;
    const releaseCurrent = () => {
      const handle = subHandle;
      subHandle = undefined;
      try { handle?.(); } catch (err) { console.warn("[paseo-watch] subscription cleanup failed:", err); }
    };
    const closed = () => {
      if (disposed || ended) return;
      ended = true;
      clearTimeout(streamTimer);
      streamTimer = undefined;
      releaseCurrent();
      if (streamingSince !== undefined && Date.now() - streamingSince >= STREAM_STABLE_MS) subscriptionFailures = 0;
      summaryHealth.stale = true;
      subscriptionTimer = setTimeout(() => { subscriptionTimer = null; subscribe(); refreshStateSummary(); },
        backoff(++subscriptionFailures, 500, STREAM_STABLE_MS));
    };
    releaseCurrent();
    // Every subscription starts with counts. SDK readiness alone cannot prove the stream is delivering.
    expectStreamEvent = () => {
      if (!ended && streamTimer === undefined) streamTimer = setTimeout(closed, STREAM_CONNECT_MS);
    };
    expectStreamEvent();
    try {
      const handle = client.subscribe(watchEventsSubscription, { sinceSeq: latestAppliedSeq }, event => {
        if (disposed || ended) return;
        streamingSince ??= Date.now();
        clearTimeout(streamTimer);
        streamTimer = undefined;
        onEvent(event);
      }, { onClosed: closed });
      if (disposed || ended) {
        try { handle?.(); } catch (err) { console.warn("[paseo-watch] subscription cleanup failed:", err); }
        return;
      }
      subHandle = handle;
      void handle.ready?.then(() => { if (!ended) refreshStateSummary(); }, closed);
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
    if (continuous && !props.params.nativeQuote) return <WatchBotConversation key={props.host.id} {...props} paseo={client.paseo}
      watch={watchConversation} onQueue={openQueueScreen} onSettings={openWatchSettings}
      onProject={() => openProjectScreen()} />;
    return <WatchtowerScreen {...props} onOpenQueuePanel={undefined} />;
  }

  function BoundWatchSettingsScreen(props: PluginSurfaceProps) {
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
      <WatchSettingsScreen
        {...props}
        onTrimmed={(from, to, opts) => {
          if (selfServerId && props.host.id && props.host.id !== selfServerId) return Promise.resolve();
          if (!selfServerId && props.host.id) selfServerId = props.host.id;
          return followTrim(from, to, opts?.manual ?? true, opts?.baseSeq);
        }}
      />
    );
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

  const cleanups: Array<() => void> = [];
  if (typeof client.addAttachmentSource === "function") {
    cleanups.push(
      client.addAttachmentSource({
        id: WATCH_QUOTE_ATTACHMENT_SOURCE_ID,
        title: "引用",
        icon: "Quote",
        pickerTitle: "引用观星台记录",
        searchPlaceholder: "搜索近期汇报或消息摘录…",
        search: searchQuoteAttachmentsRpc,
      }),
    );
    hasQuoteAttachmentSource = true;
  }
  cleanups.push(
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
      Component: BoundWatchSettingsScreen,
    }),
  );

  try {
    webTopTabs = mountWebTopTabs({
      supportsSplit: true,
      continuousBotScreen: continuous,
      onSelectBot: () => openWatchWorkspace(),
      onSelectQueue: openQueueScreen,
      onOpenSettings: openWatchSettings,
      onOpenProjectScreen: (projectKey) => openProjectScreen(projectKey),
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
          if (res.watchBotId && !activeBotAgentId) {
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
      onFillQuoteDraft: (quoteRef, _draftText, projectLabel, sourceLabel) =>
        attachQuoteIntoNativeComposer(quoteRef, projectLabel, sourceLabel, {
          navigateIfMissing: false,
        }),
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
      const draft = getActiveQuoteDraft();
      if (!draft) {
        syncNonWebComposerPill();
        return;
      }
      if (draft.target === "project-screen") return;
      if (draft.hostId && selfServerId && draft.hostId !== selfServerId) return;
      if (isWebPlatform() || hasQuoteAttachmentSource) {
        clearActiveQuoteDraft(selfServerId);
        void attachQuoteIntoNativeComposer(
          draft.quoteRef,
          draft.projectLabel,
          draft.sourceLabel,
          { navigateIfMissing: !isWebPlatform() },
        );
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
    clearTimeout(streamTimer);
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
