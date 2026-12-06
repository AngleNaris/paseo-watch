import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Loading } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ensureNativeBotRpc, type WatchState } from "../shared/contracts";
import { watchStateQueryKey } from "./useWatchStore";
import { extractErrorMessage } from "./watchTypes";

export interface WatchtowerScreenProps extends PluginScreenProps {
  onOpenQueuePanel?: (workspaceId: string, compact: boolean) => void;
}

/**
 * Pure redirector screen into Paseo's native Duty Bot workspace for `host.id`.
 * Uses lightweight ensureNativeBotRpc directly instead of opening a full useWatchStore
 * subscription/polling cycle on a transient redirect screen.
 */
export function WatchtowerScreen({
  theme,
  host,
  navigation,
  params,
}: WatchtowerScreenProps) {
  const ensureNativeBot = useRpc(ensureNativeBotRpc);
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const lastHandledKeyRef = useRef<string>("");

  const openNativeBot = useCallback(async () => {
    if (!navigation?.openAgent) {
      setError("当前客户端不支持直接跳转到原生对话，请前往待关注队列。");
      return;
    }
    setError(null);
    const presetAgentId = params.agentId;
    if (presetAgentId) {
      navigation.openAgent({ agentId: presetAgentId });
      return;
    }
    try {
      const res = await ensureNativeBot({});
      if (res.ok && res.botAgentId) {
        if (res.botStatus) {
          for (const full of [true, false]) {
            queryClient.setQueryData<WatchState>(watchStateQueryKey(host.id, full), (prev) =>
              prev ? { ...prev, botStatus: res.botStatus } : prev,
            );
          }
        }
        navigation.openAgent({ agentId: res.botAgentId });
        return;
      }
      setError(res.error ?? "打开观星台原生对话失败");
    } catch (err) {
      setError(extractErrorMessage(err, "打开观星台原生对话失败"));
    }
  }, [ensureNativeBot, host.id, navigation, params.agentId, queryClient]);

  useEffect(() => {
    const triggerKey = `${host.id}|${params.workspaceId ?? ""}|${params.agentId ?? ""}|${params.nonce ?? "init"}`;
    if (lastHandledKeyRef.current === triggerKey) return;
    lastHandledKeyRef.current = triggerKey;
    void openNativeBot();
  }, [host.id, openNativeBot, params.agentId, params.nonce, params.workspaceId]);

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.surface0 }]}>
      {error ? (
        <View style={styles.errorBox}>
          <Icon name="AlertCircle" size={20} color={theme.colors.statusDanger} />
          <Text style={[styles.errorText, { color: theme.colors.foreground }]}>{error}</Text>
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void openNativeBot();
              }}
              style={[
                styles.btn,
                { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent },
              ]}
            >
              <Text style={[styles.btnText, { color: theme.colors.accentForeground }]}>重试打开对话</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <View style={styles.loadingBox}>
          <Loading />
          <Text style={[styles.loadingText, { color: theme.colors.foregroundMuted }]}>
            正在进入 {host.label} 观星台对话…
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  },
  loadingBox: {
    alignItems: "center",
    gap: 10,
  },
  loadingText: {
    fontSize: 12.5,
  },
  errorBox: {
    alignItems: "center",
    gap: 12,
    maxWidth: 360,
  },
  errorText: {
    fontSize: 13,
    textAlign: "center",
    lineHeight: 19,
  },
  actions: {
    flexDirection: "row",
    gap: 8,
  },
  btn: {
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  btnText: {
    fontSize: 12.5,
    fontWeight: "600",
  },
});
