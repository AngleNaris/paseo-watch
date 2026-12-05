import type {
  PluginClientContext,
  PluginSidebarItemProps,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { useEffect } from "react";
import { STARGAZE_SVG_ICON } from "./client/stargazeIcon";
import { publishWatchStreamEvent } from "./client/useWatchStore";
import { WatchQueuePanel } from "./client/WatchQueuePanel";
import { WatchSettingsScreen } from "./client/WatchSettingsScreen";
import { WatchSidebarItem } from "./client/WatchSidebarItem";
import { contributeWatchTimelineCards } from "./client/WatchTimelineCards";
import { WatchtowerScreen } from "./client/WatchtowerScreen";
import {
  clearAndroidWatchCounts,
  mountWebTopTabs,
  notifyAndroidWatchCounts,
  notifyAndroidWatchRoute,
  updateWebTopTabsTheme,
  type WebTopTabsKnownHost,
} from "./client/web";
import {
  ensureNativeBotRpc,
  getWatchStateRpc,
  watchEventsSubscription,
} from "./shared/contracts";

export default function contribute(client: PluginClientContext) {
  let activeWorkspaceId: string | null = null;
  let activeBotAgentId: string | null = null;
  let selfServerId: string | null = null;
  let selfHostLabel: string | null = null;
  let knownHosts: WebTopTabsKnownHost[] = [];
  let lastCounts: Parameters<typeof notifyAndroidWatchCounts>[0] = null;
  let registeredAndroidCountsKey: string | null = null;
  let unreadCount = 0;
  let disposed = false;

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
    if (!counts?.hosts || counts.hosts.length === 0) return knownHosts;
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
  let directBotOpener: ((agentId: string) => void) | null = null;

  const openQueueScreen = () => {
    client.openScreen({ screenId: "watch-queue" });
  };

  const openWatchWorkspace = async (
    fallbackOpenScreen?: (resolved?: { workspaceId: string; botAgentId: string }) => void,
  ) => {
    // Fast path: when already on WatchQueuePanel and botAgentId is cached, jump directly to native agent with zero watchtower hop/flicker!
    if (!fallbackOpenScreen && directBotOpener && activeBotAgentId) {
      directBotOpener(activeBotAgentId);
      return;
    }
    try {
      const res = await client.rpc(ensureNativeBotRpc, {});
      if (res.ok && res.workspaceId && res.botAgentId) {
        syncWorkspaceSwitchers(res.workspaceId, res.botAgentId);
        if (!fallbackOpenScreen && directBotOpener) {
          directBotOpener(res.botAgentId);
          return;
        }
        // Always navigate via this host's own screen/agent route so multi-host installations never cross wires.
        if (fallbackOpenScreen) {
          fallbackOpenScreen({ workspaceId: res.workspaceId, botAgentId: res.botAgentId });
        } else {
          client.openScreen({
            screenId: "watchtower",
            params: {
              openNative: "1",
              workspaceId: res.workspaceId,
              agentId: res.botAgentId,
              nonce: String(Date.now()),
            },
          });
        }
        return;
      }
    } catch {
      // Fall through to watchtower redirector so it can surface the error + retry action.
    }
    if (fallbackOpenScreen) {
      fallbackOpenScreen();
    } else {
      client.openScreen({
        screenId: "watchtower",
        params: { openNative: "1", nonce: String(Date.now()) },
      });
    }
  };

  const openWatchSettings = () => {
    try {
      client.openSettings("watch-settings");
    } catch {
      // Ignore if host settings screen is temporarily unavailable.
    }
  };

  const webTopTabs = mountWebTopTabs({
    supportsSplit: true,
    onSelectBot: () => {
      void openWatchWorkspace();
    },
    onSelectQueue: () => {
      openQueueScreen();
    },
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

  void client.paseo.hosts
    .list()
    .then((dir) => {
      if (disposed) return;
      selfServerId = dir.self.serverId ?? null;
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
    .catch(() => {});

  const syncWorkspaceSwitchers = (workspaceId: string | null, botAgentId: string | null) => {
    if (disposed) return;
    activeWorkspaceId = workspaceId;
    activeBotAgentId = botAgentId;
    webTopTabs.update({
      serverId: selfServerId,
      hostLabel: selfHostLabel,
      botWorkspaceId: workspaceId,
      unreadCount,
      knownHosts,
    });
  };

  const refreshStateSummary = async () => {
    try {
      const state = await client.rpc(getWatchStateRpc, { includeProviders: false });
      if (disposed) return;
      unreadCount = state.unreadCount;
      if (state.localHostLabel && !selfHostLabel) {
        selfHostLabel = state.localHostLabel;
      }
      lastCounts = state.counts;
      knownHosts = hostsFromCounts(state.counts);
      notifyAndroidWatchRoute(selfServerId, state.botStatus.botWorkspaceId ?? activeWorkspaceId, unreadCount);
      pushAndroidCounts(state.counts);
      syncWorkspaceSwitchers(
        state.botStatus.botWorkspaceId ?? activeWorkspaceId,
        state.botStatus.botAgentId ?? activeBotAgentId,
      );
    } catch {
      // Ignore transient startup failure.
    }
  };

  const subHandle = client.subscribe(watchEventsSubscription, {}, (ev) => {
    publishWatchStreamEvent(selfServerId, ev);
    if (ev.type === "bot_status") {
      syncWorkspaceSwitchers(
        ev.botStatus.botWorkspaceId ?? activeWorkspaceId,
        ev.botStatus.botAgentId ?? activeBotAgentId,
      );
      return;
    }
    if (ev.type === "counts") {
      lastCounts = ev.counts;
      knownHosts = hostsFromCounts(ev.counts);
      webTopTabs.update({ knownHosts });
      pushAndroidCounts(ev.counts);
      return;
    }
    void refreshStateSummary();
  });
  void refreshStateSummary();

  function BoundWatchSidebarItem(props: PluginSidebarItemProps) {
    useEffect(() => {
      updateWebTopTabsTheme(props.theme.colors);
    }, [props.theme.colors]);

    useEffect(() => {
      if (!selfServerId && props.host.id) {
        selfServerId = props.host.id;
        selfHostLabel = props.host.label || selfHostLabel;
        webTopTabs.update({ serverId: selfServerId, hostLabel: selfHostLabel });
      }
    }, [props.host.id, props.host.label]);

    return (
      <WatchSidebarItem
        {...props}
        onOpenWatch={() => {
          void openWatchWorkspace((resolved) => {
            props.openScreen({
              screenId: "watchtower",
              params: {
                openNative: "1",
                ...(resolved ? { workspaceId: resolved.workspaceId, agentId: resolved.botAgentId } : {}),
                nonce: String(Date.now()),
              },
            });
          });
        }}
      />
    );
  }

  const registerDirectBotOpener = (fn: ((agentId: string) => void) | null) => {
    directBotOpener = fn;
  };

  function BoundWatchQueuePanel(
    props: Parameters<typeof WatchQueuePanel>[0],
  ) {
    return (
      <WatchQueuePanel
        {...props}
        onOpenSettings={openWatchSettings}
        onRegisterDirectBotOpener={registerDirectBotOpener}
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
    contributeWatchTimelineCards(client),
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

  return () => {
    disposed = true;
    clearAndroidWatchCounts(registeredAndroidCountsKey ?? selfServerId);
    registeredAndroidCountsKey = null;
    webTopTabs.destroy();
    subHandle();
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
}
