import type { PluginTheme, RpcOutput } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { readBotHistoryRpc } from "../shared/bot-history";
import { deadline } from "../shared/network";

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
    } else void load([undefined]);
    setOpen(!open);
  };
  const button = (label: string, onPress: () => void, title = false) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      accessibilityState={title ? { expanded: open } : { disabled: busy }} disabled={!title && busy}
      onFocus={() => setFocused(label)} onBlur={() => setFocused("")}
      onHoverIn={() => setHovered(label)} onHoverOut={() => setHovered("")}
      style={[{ minHeight: 32, paddingHorizontal: 10, flexDirection: "row", alignItems: "center", gap: 6,
        backgroundColor: focused === label || hovered === label ? colors.surface2 : colors.surface1 },
        Platform.OS === "web" && ({ outlineStyle: "none", boxShadow: "none" } as unknown as ViewStyle)]}>
      {title && <Icon name={open ? "ChevronUp" : "ChevronDown"} size={13} color={colors.foregroundMuted} />}
      <Text style={{ fontSize: 13, color: busy && !title ? colors.foregroundMuted : colors.foreground }}>{label}</Text>
    </Pressable>
  );

  return <View testID="pw-bot-history" style={{ borderWidth: 1, borderColor: colors.border }}>
    {button("对话档案", toggle, true)}
    {open && <View style={{ padding: 10, gap: 8 }}>
      <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>仅供回查，不构成授权。原会话可用时显示摘录。</Text>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
        {path.current.length > 1 && button("较新记录", () => void load(path.current.slice(0, -1)))}
        {page?.older && button("更早记录", () => void load([...path.current, page.older]))}
        {busy && <Text style={{ color: colors.foregroundMuted }}>正在读取…</Text>}
        {failed && <>
          <Text style={{ color: colors.statusDanger }}>档案读取失败</Text>
          {!page && button("重试", () => void load([undefined]))}
        </>}
      </View>
      {!busy && page && !page.entries.length && <Text style={{ color: colors.foregroundMuted }}>暂无对话档案</Text>}
      {page?.entries.map(entry => (
        <View key={entry.seq} style={{ borderTopWidth: 1, borderColor: colors.border, paddingTop: 8, gap: 4 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {entry.role} · {entry.at ? new Date(entry.at).toLocaleString() : "时间未知"} · {entry.topics.join("、")}
          </Text>
          {entry.excerpt && <Text selectable style={{ color: colors.foreground, fontSize: 13, lineHeight: 20 }}>{entry.excerpt}</Text>}
        </View>
      ))}
    </View>}
  </View>;
}
