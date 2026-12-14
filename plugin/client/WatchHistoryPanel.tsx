import type { PluginTheme, RpcOutput } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type TextStyle, type ViewStyle } from "react-native";
import { readBotHistoryRpc } from "../shared/bot-history";
import { deadline } from "../shared/network";

const NO_OUTLINE_WEB =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0, boxShadow: "none" } as unknown as ViewStyle)
    : undefined;

const WEB_PRE_WRAP =
  Platform.OS === "web"
    ? ({ whiteSpace: "pre-wrap", overflowWrap: "anywhere", wordBreak: "break-word" } as unknown as TextStyle)
    : undefined;

export function WatchHistoryPanel({ theme }: { theme: PluginTheme }) {
  const read = useRpc(readBotHistoryRpc);
  const [page, setPage] = useState<RpcOutput<typeof readBotHistoryRpc>>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [focused, setFocused] = useState("");
  const [hovered, setHovered] = useState("");
  const request = useRef<AbortController | null>(null);
  const path = useRef<(string | undefined)[]>([]);
  const colors = theme.colors;
  useEffect(() => () => request.current?.abort(), []);

  const load = async (cursors: (string | undefined)[]) => {
    request.current?.abort();
    const controller = request.current = new AbortController();
    setBusy(true);
    setFailed(false);
    try {
      const result = await deadline(read({ cursor: cursors.at(-1) }), 8000, controller.signal);
      if (controller.signal.aborted) return;
      if (!result.ok) throw new Error();
      path.current = cursors;
      setPage(result);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const toggle = () => {
    if (open) {
      request.current?.abort();
      path.current = [];
      setPage(undefined);
      setFailed(false);
      setBusy(false);
      setFocused(prev => (prev === "对话档案" ? prev : ""));
      setHovered(prev => (prev === "对话档案" ? prev : ""));
    } else void load([undefined]);
    setOpen(!open);
  };

  const actionButton = (label: string, onPress: () => void) => {
    const isFocused = focused === label && !busy;
    const isHovered = hovered === label && !busy;
    return (
      <Pressable
        key={label}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: busy }}
        disabled={busy}
        onPress={onPress}
        onFocus={() => setFocused(label)}
        onBlur={() => setFocused(prev => (prev === label ? "" : prev))}
        onHoverIn={() => setHovered(label)}
        onHoverOut={() => setHovered(prev => (prev === label ? "" : prev))}
        style={[
          styles.actionBtn,
          NO_OUTLINE_WEB,
          {
            backgroundColor: isFocused || isHovered ? colors.surface2 : colors.surface0,
            borderColor: isFocused ? colors.accent : isHovered ? colors.foregroundMuted : colors.border,
            opacity: busy ? 0.55 : 1,
          },
        ]}
      >
        <Text
          numberOfLines={1}
          style={[styles.actionBtnText, { color: busy ? colors.foregroundMuted : colors.foreground }]}
        >
          {label}
        </Text>
      </Pressable>
    );
  };

  const headerActive = focused === "对话档案" || hovered === "对话档案";
  const hasNewer = path.current.length > 1;
  const hasOlder = Boolean(page?.older);
  const showActions = hasNewer || hasOlder || failed;

  return (
    <View
      testID="pw-bot-history"
      style={[
        styles.shell,
        {
          backgroundColor: colors.surface1,
          borderColor: headerActive ? colors.accent : colors.border,
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="对话档案"
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={toggle}
        onFocus={() => setFocused("对话档案")}
        onBlur={() => setFocused(prev => (prev === "对话档案" ? "" : prev))}
        onHoverIn={() => setHovered("对话档案")}
        onHoverOut={() => setHovered(prev => (prev === "对话档案" ? "" : prev))}
        style={[
          styles.headerBar,
          NO_OUTLINE_WEB,
          { backgroundColor: headerActive ? colors.surface2 : colors.surface1 },
        ]}
      >
        <View style={styles.headerLeft}>
          <Icon name={open ? "ChevronUp" : "ChevronDown"} size={13} color={colors.foregroundMuted} />
          <Text style={[styles.headerTitle, { color: colors.foreground }]}>对话档案</Text>
        </View>
        <Text style={[styles.headerAction, { color: colors.foregroundMuted }]}>{open ? "收起" : "查看"}</Text>
      </Pressable>

      {open ? (
        <View style={[styles.body, { borderTopColor: colors.border, backgroundColor: colors.surface0 }]}>
          <Text style={[styles.note, WEB_PRE_WRAP, { color: colors.foregroundMuted }]}>
            仅供回查，不构成授权。原会话可用时显示摘录。
          </Text>

          {busy || failed ? (
            <View style={styles.statusRow}>
              {busy ? <Text style={[styles.statusText, { color: colors.foregroundMuted }]}>正在读取…</Text> : null}
              {failed ? <Text style={[styles.statusText, { color: colors.statusDanger }]}>档案读取失败</Text> : null}
            </View>
          ) : null}

          {showActions ? (
            <View style={styles.actionRow}>
              {hasNewer ? actionButton("较新记录", () => void load(path.current.slice(0, -1))) : null}
              {hasOlder ? actionButton("更早记录", () => void load([...path.current, page!.older])) : null}
              {failed ? actionButton("重试", () => void load([undefined])) : null}
            </View>
          ) : null}

          {!busy && page && !page.entries.length ? (
            <Text style={[styles.emptyText, { color: colors.foregroundMuted }]}>暂无对话档案</Text>
          ) : null}

          {page?.entries.map(entry => (
            <View
              key={`${entry.seq}-${entry.at}`}
              style={[styles.entry, { borderTopColor: colors.border }]}
            >
              <Text style={[styles.entryMeta, WEB_PRE_WRAP, { color: colors.foregroundMuted }]}>
                {entry.role} · {entry.at ? new Date(entry.at).toLocaleString() : "时间未知"} · {entry.topics.join("、")}
              </Text>
              {entry.excerpt ? (
                <Text selectable style={[styles.entryExcerpt, WEB_PRE_WRAP, { color: colors.foreground }]}>
                  {entry.excerpt}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  shell: {
    width: "100%",
    minWidth: 0,
    borderWidth: 1,
  },
  headerBar: {
    width: "100%",
    minWidth: 0,
    minHeight: 40,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    flex: 1,
    minWidth: 0,
  },
  headerTitle: {
    fontSize: 12.5,
    fontWeight: "600",
  },
  headerAction: {
    fontSize: 12,
    flexShrink: 0,
  },
  body: {
    width: "100%",
    minWidth: 0,
    borderTopWidth: 1,
    padding: 12,
    gap: 8,
  },
  note: {
    fontSize: 12,
    lineHeight: 17,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
  },
  statusText: {
    fontSize: 12,
    lineHeight: 17,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "stretch",
    width: "100%",
    minWidth: 0,
    gap: 8,
  },
  actionBtn: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    minHeight: 32,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  actionBtnText: {
    fontSize: 12.5,
    fontWeight: "500",
  },
  emptyText: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  entry: {
    width: "100%",
    minWidth: 0,
    borderTopWidth: 1,
    paddingTop: 8,
    gap: 4,
  },
  entryMeta: {
    fontSize: 12,
    lineHeight: 17,
  },
  entryExcerpt: {
    fontSize: 13,
    lineHeight: 20,
  },
});
