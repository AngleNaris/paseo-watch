import {
  type PluginSidebarItemProps,
  useRpc,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { getWatchStateRpc } from "../shared/contracts";
import { STARGAZE_SIDEBAR_ICON } from "./stargazeIcon";
import { useWatchStreamBusSync, watchStateQueryKey, watchSnapshotSharing, loadWatchSnapshot } from "./useWatchStore";

export interface WatchSidebarItemProps extends PluginSidebarItemProps {
  onOpenWatch?: () => void;
}

export function WatchSidebarItem({
  theme,
  host,
  currentScreen,
  openScreen,
  onOpenWatch,
}: WatchSidebarItemProps) {
  const liteKey = useMemo(() => watchStateQueryKey(host.id, false), [host.id]);
  const getWatchState = useRpc(getWatchStateRpc);

  const stateQuery = useQuery({
    queryKey: liteKey,
    queryFn: ({ signal }) => loadWatchSnapshot(host.id, false, () => getWatchState({ includeProviders: false }), signal),
    staleTime: 15_000,
    structuralSharing: watchSnapshotSharing(host.id),
  });

  useWatchStreamBusSync(host.id);

  const unreadCount =
    (stateQuery.data?.unreadCount ?? 0) + (stateQuery.data?.counts.openDecisions ?? 0);

  return (
    <SidebarRow
      icon={STARGAZE_SIDEBAR_ICON}
      active={currentScreen?.screenId === "watchtower"}
      onPress={() => {
        if (onOpenWatch) {
          onOpenWatch();
        } else {
          openScreen({ screenId: "watchtower" });
        }
      }}
      trailing={
        unreadCount > 0 ? (
          <View
            style={[
              styles.badge,
              {
                backgroundColor: theme.colors.accent,
              },
            ]}
          >
            <Text style={[styles.badgeText, { color: theme.colors.accentForeground }]}>
              {unreadCount > 99 ? "99+" : String(unreadCount)}
            </Text>
          </View>
        ) : undefined
      }
    />
  );
}

const styles = StyleSheet.create({
  badge: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "600",
  },
});
