import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Loading } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import {
  Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
  type NativeScrollEvent, type NativeSyntheticEvent, type ViewStyle,
} from "react-native";
import { CHAT_PAGE, sendConversationRpc, type ConversationMessage } from "../shared/conversation";
import { deadline } from "../shared/network";
import { WatchRichContent } from "./WatchMediaBlock";
import { WatchConversationCard } from "./WatchTimelineCards";
import { anchor, bindSend, webScroller } from "./conversationViewport";
import { useConversation, type ConversationSource } from "./useConversation";
import { bindWebPasteFiles, ensureWatchCardStyles, isWebTopTabsMounted, pickWebReplyAttachments,
  processWebFilesToReplyAttachments, subscribeWebTopTabs, type PickedReplyAttachment } from "./web";

type Props = PluginScreenProps & ConversationSource & {
  onQueue(): void; onSettings(): void; onProject(): void;
};
type Surface = Pick<Props, "host" | "theme" | "layout">;
const web = Platform.OS === "web";
const clean = web ? { outlineStyle: "none", outlineWidth: 0, boxShadow: "none" } as unknown as ViewStyle : undefined;
const wrap = web ? { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as unknown as ViewStyle : undefined;
const webScroll = web ? { overflowY: "auto", overflowAnchor: "none" } as unknown as ViewStyle : undefined;
const limit = CHAT_PAGE * 3;

function clock(at: string) {
  const date = new Date(at);
  if (!Number.isFinite(date.valueOf())) return "";
  const two = (v: number) => String(v).padStart(2, "0");
  return two(date.getMonth() + 1) + "/" + two(date.getDate()) + "  " + two(date.getHours()) + ":" + two(date.getMinutes());
}

const Bubble = memo(function Bubble({ row, theme, host, layout }: Surface & { row: ConversationMessage }) {
  const c = theme.colors;
  const user = row.role === "user";
  const props = { theme, host, layout, agentId: row.sourceBotId };
  return (
    <View testID={"pw-chat-row-" + row.id} style={styles.row}>
      {row.card ? <WatchConversationCard {...props} timestamp={new Date(row.at)}
        item={{ type: "plugin", version: 1, ...row.card }} /> :
        row.role === "system" ? <Text style={[styles.caption, { color: c.foregroundMuted }]}>{row.text}</Text> :
        <View style={{ alignItems: user ? "flex-end" : "flex-start", gap: 6 }}>
          <View style={styles.byline}>
            {!user && <Icon name="Bot" size={14} color={c.foregroundMuted} />}
            <Text style={[styles.author, { color: c.foreground }]}>{user ? "我" : "观星 Bot"}</Text>
            <Text style={[styles.time, { color: c.foregroundMuted }]}>{clock(row.at)}</Text>
          </View>
          <View style={user ? [styles.userBubble, { backgroundColor: c.surface2 }] : styles.answer}>
            {row.quote && <Text selectable style={[styles.quote, { borderLeftColor: c.border, color: c.foregroundMuted }]}>{row.quote}</Text>}
            {user && !/(?:^|\n)\s*(?:```|~~~)/.test(row.text) ? <Text selectable style={[styles.body, wrap, { color: c.foreground }]}>{row.text}</Text> :
              <WatchRichContent content={row.text} theme={theme} requireConsent agentId={row.sourceBotId} />}
            {row.attachments?.map((name, i) => <View key={i} style={styles.byline}>
              <Icon name="FileText" size={13} color={c.foregroundMuted} />
              <Text style={[styles.caption, { color: c.foregroundMuted }]}>{name}</Text>
            </View>)}
          </View>
        </View>}
    </View>
  );
});

const Composer = memo(function Composer({ conversationId, theme, blocked, onSent }: Pick<Surface, "theme"> & {
  conversationId: string; blocked: boolean; onSent(): void;
}) {
  const c = theme.colors;
  const send = useRpc(sendConversationRpc);
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<PickedReplyAttachment[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [focus, setFocus] = useState(false);
  const input = useRef<TextInput>(null);
  const pending = useRef(false);
  const enabled = !blocked && !busy && (!!draft.trim() || files.length > 0);
  const filesRef = useRef(files);
  filesRef.current = files;
  async function pick(selection = pickWebReplyAttachments()) {
    try {
      const result = await selection;
      if (pending.current) return;
      if (filesRef.current.length + result.items.length > 8) return setError("一次最多选择 8 个附件");
      const next = filesRef.current.concat(result.items);
      filesRef.current = next;
      setFiles(next);
      setError(result.errors.join(" · "));
    } catch { setError("无法读取附件，请重新选择"); }
  }
  useEffect(() => bindWebPasteFiles(input.current, picked => {
    if (!pending.current) void pick(processWebFilesToReplyAttachments(picked));
  }), []);
  async function submit() {
    if (!enabled || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await deadline(send({ conversationId, text: draft,
        images: files.filter(a => a.kind === "image").map(a => ({ data: a.dataBase64!, mimeType: a.mimeType, name: a.name })),
        files: files.filter(a => a.kind === "file").map(a => ({ fileName: a.name, size: a.size,
          mimeType: a.mimeType, textContent: a.textContent, dataBase64: a.dataBase64 })),
      }), 20_000);
      setDraft("");
      setFiles([]);
      onSent();
    } catch {
      setError("尚未确认发送结果，草稿已保留。请核对对话后再试。");
    } finally {
      pending.current = false;
      setBusy(false);
      input.current?.focus();
    }
  }
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => bindSend(input.current, () => void submitRef.current()), []);
  return <View style={styles.footer}>
    {error && <Text accessibilityLiveRegion="polite" style={[styles.caption, { color: c.statusDanger }]}>{error}</Text>}
    <View style={[styles.composer, { borderColor: focus ? c.accent : c.border, backgroundColor: focus ? c.surface1 : c.surface0 }]}>
      {!!files.length && <View style={styles.files}>{files.map(file =>
        <Pressable key={file.id} disabled={busy} accessibilityRole="button" accessibilityLabel={"移除 " + file.name}
          style={[styles.file, clean, { backgroundColor: c.surface2 }]} onPress={() => setFiles(prev => prev.filter(a => a !== file))}>
          <Icon name="FileText" size={13} color={c.foregroundMuted} />
          <Text numberOfLines={1} style={[styles.caption, { color: c.foreground }]}>{file.name}</Text>
          <Icon name="X" size={12} color={c.foregroundMuted} />
        </Pressable>)}</View>}
      <TextInput ref={input} testID="pw-chat-input" accessibilityLabel="给观星 Bot 发消息" multiline editable={!busy}
        placeholder="给观星 Bot 发消息…" placeholderTextColor={c.foregroundMuted}
        onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
        value={draft} onChangeText={setDraft} maxLength={100000}
        style={[styles.input, clean, { color: c.foreground }]} />
      <View style={styles.controls}>
        {web && <Pressable accessibilityLabel="添加附件" accessibilityRole="button" disabled={busy}
          style={[styles.button, clean]} onPress={() => void pick()}>
          <Icon name="Paperclip" size={16} color={c.foregroundMuted} />
        </Pressable>}
        <View style={styles.flex} />
        {web && <Text style={[styles.time, { color: c.foregroundMuted }]}>Enter 发送 · Shift + Enter 换行</Text>}
        <Pressable accessibilityLabel="发送" accessibilityRole="button" disabled={!enabled}
          style={[styles.send, clean, { backgroundColor: enabled ? c.accent : c.surface2 }]} onPress={() => void submit()}>
          <Icon name="Send" size={15} color={enabled ? c.accentForeground : c.foregroundMuted} />
        </Pressable>
      </View>
    </View>
  </View>;
});

export function WatchBotConversation(props: Props) {
  const { host, theme, layout, navigation, params } = props;
  const c = theme.colors;
  const scroll = useRef<ScrollView>(null);
  const follow = useRef(true);
  const restore = useRef<(() => void) | undefined>(undefined);
  const [endKey, setEndKey] = useState<string>();
  const [away, setAway] = useState(false);
  const webTopTabsActive = useSyncExternalStore(subscribeWebTopTabs, isWebTopTabsMounted, () => false);
  const saveAnchor = () => { if (!follow.current) restore.current = anchor(scroll.current); };
  const { page, failure, reset, loadingOlder, actions } = useConversation(props, !!params.keepSession, saveAnchor);
  const rows = page?.entries ?? [];
  const last = endKey && web ? rows.findIndex(row => row.id === endKey) : -1;
  const end = last < 0 ? rows.length : last + 1;
  const start = web ? Math.max(0, end - limit) : 0;
  const conversation = page?.conversationId;
  const bottom = () => {
    const el = webScroller(scroll.current);
    if (el) el.scrollTop = el.scrollHeight;
    else scroll.current?.scrollToEnd({ animated: false });
  };
  function latest() {
    follow.current = true;
    setAway(false);
    setEndKey(undefined);
    bottom();
  }
  const latestRef = useRef(latest);
  latestRef.current = latest;
  const handleSent = useCallback(() => {
    latestRef.current();
    actions.current.refresh();
  }, [actions]);
  useEffect(() => { if (web) ensureWatchCardStyles(c); }, [c]);
  useLayoutEffect(() => { latest(); }, [conversation]);
  useLayoutEffect(() => {
    if (follow.current) bottom();
    else restore.current?.();
    restore.current = undefined;
  }, [page, endKey]);
  function older() {
    if (loadingOlder) return;
    follow.current = false;
    if (start) {
      saveAnchor();
      setEndKey(rows[end - CHAT_PAGE - 1].id);
    } else {
      // If the window is full, leave space at the top for the incoming
      // page while retaining the first visible message as the anchor.
      if (web && end >= limit) {
        saveAnchor();
        setEndKey(rows[end - CHAT_PAGE - 1].id);
      }
      actions.current.older();
    }
  }
  function onScroll(e: NativeSyntheticEvent<NativeScrollEvent>) {
    const el = webScroller(scroll.current);
    const y = el?.scrollTop ?? e.nativeEvent.contentOffset.y;
    const height = el?.clientHeight ?? e.nativeEvent.layoutMeasurement.height;
    const total = el?.scrollHeight ?? e.nativeEvent.contentSize.height;
    const distance = total - height - y;
    follow.current = distance < 56 && end === rows.length;
    setAway(!follow.current && (distance > 180 || end < rows.length));
    if (follow.current) setEndKey(undefined);
    else if (y < 140 && (start || page?.older) && !page?.partial) older();
    else if (distance < 140 && end < rows.length) {
      saveAnchor();
      setEndKey(rows[end + CHAT_PAGE - 1]?.id);
    } else if (!endKey && web && rows.length) setEndKey(rows.at(-1)?.id);
  }
  const native = () => {
    if (page) navigation?.openAgent({ agentId: page.botAgentId, serverId: host.id, focusHost: true });
  };
  const button = (name: NonNullable<ComponentProps<typeof Icon>["name"]>, label: string, press: () => void, show = false) =>
    <Pressable accessibilityLabel={label} accessibilityRole="button" onPress={press} style={[styles.button, clean]}>
      <Icon name={name} size={15} color={c.foregroundMuted} />
      {show && <Text style={[styles.caption, { color: c.foregroundMuted }]}>{label}</Text>}
    </Pressable>;
  return <View testID="pw-chat-root" style={[styles.root, { backgroundColor: c.surface0 }]}>
    <View style={[styles.header, { borderBottomColor: c.border }]}>
      <Icon name="Bot" size={18} color={c.foreground} />
      <Text style={[styles.title, { color: c.foreground }]}>观星 Bot</Text>
      <View style={styles.flex} />
      {button("Folder", "项目", props.onProject, !layout.compact)}
      {!webTopTabsActive && button("Inbox", "待关注", props.onQueue, !layout.compact)}
      {page && navigation?.openAgent && button("ExternalLink", "打开原生会话", native)}
      {button("Settings", "观星台设置", props.onSettings)}
    </View>
    {!!failure && <View style={styles.notice}>
      <Text style={[styles.caption, { color: c.statusDanger }]}>{failure}</Text>
      {button("RefreshCw", "重试", actions.current.retry, true)}
    </View>}
    {!page ? <View style={styles.notice}>{reset ? <>
      <Text style={[styles.caption, { color: c.foregroundMuted }]}>对话已重置</Text>
      {button("Bot", "开始新对话", actions.current.retry, true)}
    </> : !failure && <Loading />}</View> : <>
      <View style={styles.stage}>
        <ScrollView ref={scroll} testID="pw-chat-scroll" style={[styles.scroller, webScroll, clean]} onScroll={onScroll}
          scrollEventThrottle={32} maintainVisibleContentPosition={web ? undefined : { minIndexForVisible: 1 }}
          onContentSizeChange={() => { if (follow.current) bottom(); }}>
          <View style={styles.notice}>
            {loadingOlder ? <Loading /> : page.partial ?
              button("RefreshCw", "部分历史暂不可用，重试", page.older ? older : actions.current.refresh, true) :
              (start || page.older) ? button("ChevronUp", "加载更早消息", older, true) :
              page.legacySummaries ? button("Settings", "更早的摘要可在设置的对话档案中查看", props.onSettings, true) : null}
          </View>
          {rows.slice(start, end).map(row => <Bubble key={row.id} row={row} theme={theme} host={host} layout={layout} />)}
          {!rows.length && !page.running && !page.older && !page.partial &&
            <Text style={[styles.empty, { color: c.foregroundMuted }]}>给观星 Bot 发一条消息，开始对话。</Text>}
          {page.running && end === rows.length && <Text accessibilityLiveRegion="polite"
            style={[styles.typing, { color: c.foregroundMuted }]}>观星 Bot 正在处理…</Text>}
        </ScrollView>
        {away && <View style={[styles.jump, { backgroundColor: c.surface1, borderColor: c.border }]}>
          {button("ChevronDown", "回到最新消息", latest, true)}
        </View>}
      </View>
      {page.pendingPermissions && <View style={styles.notice}>
        {button("Shield", "有待确认的请求，前往处理", navigation?.openAgent ? native : props.onQueue, true)}
      </View>}
      <Composer key={conversation} conversationId={page.conversationId} theme={theme}
        blocked={page.pendingPermissions || !!failure} onSent={handleSent} />
    </>}
  </View>;
}

const column = { width: "100%", maxWidth: 840, alignSelf: "center", paddingHorizontal: 20, flexShrink: 0 } as const;
const line = { flexDirection: "row", alignItems: "center", gap: 7 } as const;
const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0, minWidth: 0 },
  header: { ...line, paddingHorizontal: 17, height: 48, borderBottomWidth: StyleSheet.hairlineWidth, flexShrink: 0 },
  title: { fontSize: 14, fontWeight: "600" },
  flex: { flex: 1 },
  stage: { flex: 1, minHeight: 0, position: "relative" },
  scroller: { flex: 1, minHeight: 0 },
  notice: { ...line, justifyContent: "center", minHeight: 40, flexShrink: 0 },
  button: { ...line, paddingHorizontal: 7, minHeight: 32, justifyContent: "center", borderRadius: 6 },
  row: { ...column, paddingVertical: 12 },
  byline: { ...line },
  author: { fontSize: 12, fontWeight: "600", lineHeight: 18 },
  time: { fontSize: 11, lineHeight: 16 },
  caption: { fontSize: 12, lineHeight: 18, flexShrink: 1 },
  userBubble: { maxWidth: "90%", paddingVertical: 10, paddingHorizontal: 14, borderRadius: 8, borderTopRightRadius: 3, gap: 5 },
  answer: { width: "100%", minWidth: 0, paddingVertical: 2, gap: 6 },
  body: { fontSize: 14, lineHeight: 22 },
  quote: { paddingLeft: 10, borderLeftWidth: 2, fontSize: 12, lineHeight: 18 },
  typing: { ...column, fontSize: 12, lineHeight: 20, paddingVertical: 8 },
  empty: { fontSize: 13, textAlign: "center", paddingVertical: 48 },
  jump: { position: "absolute", bottom: 10, alignSelf: "center", zIndex: 2, borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, paddingHorizontal: 5 },
  footer: { ...column, paddingTop: 10, paddingBottom: 16, gap: 4 },
  composer: { borderWidth: 1, borderRadius: 8, padding: 10, gap: 4 },
  input: { fontSize: 14, lineHeight: 21, minHeight: 48, maxHeight: 140, padding: 5, backgroundColor: "transparent", textAlignVertical: "top" },
  controls: { ...line },
  send: { width: 32, height: 32, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  files: { ...line, flexWrap: "wrap" },
  file: { ...line, maxWidth: "100%", paddingHorizontal: 9, paddingVertical: 5, borderRadius: 7 },
});
