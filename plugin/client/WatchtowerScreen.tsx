import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Loading } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { ensureNativeBotRpc, type WatchState } from "../shared/contracts";
import { confirmNativeBot } from "./confirmNativeBot";
import { watchStateQueryKey } from "./useWatchStore";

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
  const [attempt, setAttempt] = useState(0);
  const [retryFocused, setRetryFocused] = useState(false);
  // The SDK may recreate its callbacks on render. A route change or explicit retry
  // starts a new attempt, not a callback identity change.
  const inputs = useRef({ ensureNativeBot, navigation, queryClient });
  inputs.current = { ensureNativeBot, navigation, queryClient };
  const { agentId: presetAgentId, workspaceId, nonce, keepSession } = params;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const current = inputs.current;
    const openNativeBot = async () => {
      setError(null);
      try {
        if (!current.navigation?.openAgent) {
          throw new Error("当前客户端不支持直接跳转到原生对话，请前往待关注队列。");
        }
        const res = await confirmNativeBot(() => current.ensureNativeBot(
          keepSession || presetAgentId ? {} : { openWatchtower: true },
        ), signal);
        if (signal.aborted) return;
        for (const full of [true, false]) {
          current.queryClient.setQueryData<WatchState>(watchStateQueryKey(host.id, full), prev =>
            prev ? { ...prev, botStatus: res.botStatus } : prev,
          );
        }
        await current.navigation.openAgent({ agentId: res.botAgentId, serverId: host.id, focusHost: true });
      } catch (err) {
        if (!signal.aborted) {
          const message = err instanceof Error ? err.message : "";
          setError(
            message === "初始化观星台超时，请重试" || message === "观星 Bot 创建仍待确认，请稍后重试"
              ? message
              : "无法打开观星台对话，请重试。",
          );
        }
      }
    };
    // Deferring also prevents the discarded StrictMode setup from issuing an RPC.
    void Promise.resolve().then(() => { if (!signal.aborted) return openNativeBot(); });
    return () => controller.abort();
  }, [attempt, host.id, nonce, presetAgentId, workspaceId, keepSession]);

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.surface0 }]}>
      {error ? (
        <View testID="pw-watchtower-error" style={styles.errorBox} accessibilityLiveRegion="polite">
          <Icon name="AlertCircle" size={20} color={theme.colors.statusDanger} />
          <Text style={[styles.errorText, { color: theme.colors.foreground }]}>{error}</Text>
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              onFocus={() => setRetryFocused(true)}
              onBlur={() => setRetryFocused(false)}
              onPress={() => { setError(null); setAttempt(value => value + 1); }}
              style={[
                styles.btn,
                Platform.OS === "web" && ({ outlineStyle: "none", outlineWidth: 0, boxShadow: "none" } as unknown as ViewStyle),
                { backgroundColor: theme.colors.accent, borderColor: retryFocused ? theme.colors.foreground : theme.colors.accent },
              ]}
            >
              <Icon name="RefreshCw" size={14} color={theme.colors.accentForeground} />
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
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  btnText: {
    fontSize: 12.5,
    fontWeight: "600",
  },
});
