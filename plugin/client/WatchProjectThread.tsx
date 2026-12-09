import {
  type PluginScreenProps,
  useRpc,
} from "@getpaseo/plugin/client";
import {
  Icon,
  Loading,
  Markdown,
  ScrollView,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ViewStyle,
} from "react-native";
import {
  getProjectThreadRpc,
  sendBotReplyRpc,
  type WatchDecisionRecord,
  type WatchProjectThreadItemSchema,
} from "../shared/contracts";
import { quoteSnippet, type QuoteRef } from "../shared/quote";
import type { z } from "zod";
import { IconTooltipButton } from "./IconTooltipButton";
import {
  clearActiveQuoteDraft,
  getActiveQuoteDraft,
  isActiveDecisionStatus,
  resolveProjectDisplayName,
  setActiveProjectFilter,
  setActiveQuoteDraft,
  setCachedProjects,
  setWatchBotAgentId,
  subscribeActiveQuoteDraft,
  type WatchProjectSummary,
} from "./watchCollabBus";
import { extractErrorMessage, formatRelativeTime } from "./watchTypes";
import { ensureWatchCardStyles } from "./web";

type ThreadItem = z.infer<typeof WatchProjectThreadItemSchema>;

const NO_OUTLINE_WEB =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0, boxShadow: "none" } as unknown as ViewStyle)
    : undefined;

const WEB_CURSOR_POINTER =
  Platform.OS === "web" ? ({ cursor: "pointer" } as unknown as ViewStyle) : undefined;

const WEB_CURSOR_DEFAULT =
  Platform.OS === "web" ? ({ cursor: "default" } as unknown as ViewStyle) : undefined;

export interface WatchProjectThreadProps extends PluginScreenProps {
  projectKey?: string | null;
  onBackToAll?: () => void;
}

function summarizeCardItem(item: ThreadItem): { tag: string; title: string; body: string } {
  const data =
    item.card?.data && typeof item.card.data === "object"
      ? (item.card.data as Record<string, unknown>)
      : {};
  const kind = item.card?.kind ?? "";
  if (kind === "watch-forward") {
    const label = typeof data.categoryLabel === "string" ? data.categoryLabel : "回传";
    const title = typeof data.agentTitle === "string" ? data.agentTitle : "目标对话";
    const body = typeof data.body === "string" ? data.body : item.snippetPreview;
    return { tag: `回传·${label}`, title, body };
  }
  if (kind === "watch-receipt") {
    const title = typeof data.agentTitle === "string" ? data.agentTitle : "操作回执";
    const body = typeof data.message === "string" ? data.message : item.snippetPreview;
    return { tag: "回执", title, body };
  }
  if (kind === "watch-dispatch-status") {
    const title = typeof data.agentTitle === "string" ? data.agentTitle : "派发状态";
    const body = typeof data.summary === "string" ? data.summary : item.snippetPreview;
    return { tag: "派发", title, body };
  }
  if (kind === "watch-handoff") {
    const title = typeof data.agentTitle === "string" ? data.agentTitle : "转交事件";
    const body = typeof data.userText === "string" ? data.userText : item.snippetPreview;
    return { tag: "转交", title, body };
  }
  return {
    tag: "星台",
    title: item.snippetPreview.slice(0, 48) || "星台记录",
    body: item.text || item.snippetPreview,
  };
}

export function WatchProjectThread({
  theme,
  host,
  layout,
  params,
  projectKey: propProjectKey,
  onBackToAll,
}: WatchProjectThreadProps) {
  const toast = useToast();
  const getProjectThread = useRpc(getProjectThreadRpc);
  const sendBotReply = useRpc(sendBotReplyRpc);
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const getProjectThreadRef = useRef(getProjectThread);
  getProjectThreadRef.current = getProjectThread;
  const sendBotReplyRef = useRef(sendBotReply);
  sendBotReplyRef.current = sendBotReply;

  const initialKey = propProjectKey ?? (params?.projectKey?.trim() || null);
  const [selectedProjectKey, setSelectedProjectKey] = useState<string | null>(initialKey);
  const [projects, setProjects] = useState<WatchProjectSummary[]>([]);
  const [decisions, setDecisions] = useState<WatchDecisionRecord[]>([]);
  const [items, setItems] = useState<ThreadItem[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextBeforeMessageId, setNextBeforeMessageId] = useState<string | undefined>(undefined);
  const [partialReason, setPartialReason] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [inputFocused, setInputFocused] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const [pickerOpen, setPickerOpen] = useState(false);
  const [flashMessageId, setFlashMessageId] = useState<string | null>(null);
  const [hoveredControl, setHoveredControl] = useState<string | null>(null);
  const [focusedControl, setFocusedControl] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const loadGenRef = useRef(0);
  const sendGenRef = useRef(0);
  const activeScopeRef = useRef<{ hostId: string; projectKey: string | null }>({
    hostId: host.id,
    projectKey: initialKey,
  });
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeQuote = useSyncExternalStore(
    subscribeActiveQuoteDraft,
    getActiveQuoteDraft,
    getActiveQuoteDraft,
  );
  const effectiveQuote =
    activeQuote && (!activeQuote.hostId || activeQuote.hostId === host.id)
      ? activeQuote
      : null;

  useEffect(() => {
    mountedRef.current = true;
    if (Platform.OS === "web") ensureWatchCardStyles();
    return () => {
      mountedRef.current = false;
      loadGenRef.current += 1;
      sendGenRef.current += 1;
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (propProjectKey !== undefined) {
      setSelectedProjectKey(propProjectKey);
    }
  }, [propProjectKey]);

  const loadPage = useCallback(
    async (beforeMessageId: string | undefined, appendOlder: boolean) => {
      const gen = ++loadGenRef.current;
      const reqHostId = host.id;
      const reqProjectKey = selectedProjectKey;
      const isCurrent = () =>
        mountedRef.current &&
        loadGenRef.current === gen &&
        activeScopeRef.current.hostId === reqHostId &&
        activeScopeRef.current.projectKey === reqProjectKey;

      if (appendOlder) setLoadingMore(true);
      else setLoading(true);
      setLoadError(null);
      try {
        const res = await getProjectThreadRef.current({
          ...(reqProjectKey ? { projectKey: reqProjectKey } : {}),
          ...(beforeMessageId ? { beforeMessageId } : { offset: 0 }),
          limit: 100,
        });
        if (!isCurrent()) return;
        if (!res.ok) {
          setLoadError(res.error ?? "读取项目对话失败");
          return;
        }
        if (res.watchBotId) setWatchBotAgentId(reqHostId, res.watchBotId);
        setProjects(res.projects);
        setCachedProjects(reqHostId, res.projects);
        setDecisions(res.decisions.filter((d) => isActiveDecisionStatus(d.status)));
        setTotalCount(res.totalCount);
        setHasMore(res.hasMore);
        setNextBeforeMessageId(res.nextBeforeMessageId);
        setPartialReason(
          res.partial ? (res.partialReason || "观星 Bot 历史暂不完整，请刷新后重试") : null,
        );
        if (appendOlder) {
          setItems((prev) => {
            const seen = new Set(prev.map((x) => x.messageId));
            const older = res.items.filter((x) => !seen.has(x.messageId));
            return [...older, ...prev];
          });
        } else {
          setItems(res.items);
        }
      } catch (err) {
        if (isCurrent()) {
          setLoadError(extractErrorMessage(err, "读取项目对话失败"));
        }
      } finally {
        if (isCurrent()) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [host.id, selectedProjectKey],
  );

  useEffect(() => {
    activeScopeRef.current = { hostId: host.id, projectKey: selectedProjectKey };
    loadGenRef.current += 1;
    sendGenRef.current += 1;
    setItems([]);
    setDecisions([]);
    setTotalCount(0);
    setHasMore(false);
    setNextBeforeMessageId(undefined);
    setPartialReason(null);
    setLoadError(null);
    setSendError(null);
    setSending(false);
    setLoadingMore(false);
    setExpandedCards({});
    setFlashMessageId(null);
    void loadPage(undefined, false);
  }, [host.id, loadPage, selectedProjectKey]);

  const currentProject = useMemo(
    () => projects.find((p) => p.projectKey === selectedProjectKey) ?? null,
    [projects, selectedProjectKey],
  );
  const displayName = selectedProjectKey
    ? resolveProjectDisplayName(
        selectedProjectKey,
        host.id,
        currentProject?.workspaceName,
      ) ?? "选定项目"
    : "全部项目";

  const handleQuoteItem = useCallback(
    (item: ThreadItem) => {
      const snippet = quoteSnippet(item.snippetPreview || item.text);
      if (!snippet) return;
      const quoteRef: QuoteRef = {
        refId: item.messageId,
        role: item.role,
        kind: "reply",
        snippet,
        ...(selectedProjectKey
          ? { projectKey: selectedProjectKey }
          : item.projectKeys.length === 1
            ? { projectKey: item.projectKeys[0] }
            : {}),
      };
      setActiveQuoteDraft({
        hostId: host.id,
        quoteRef,
        projectLabel: resolveProjectDisplayName(quoteRef.projectKey, host.id),
      });
    },
    [host.id, selectedProjectKey],
  );

  const handleSend = useCallback(async () => {
    const text = draft.trim();
    if (!text || sending) return;
    const sendGen = ++sendGenRef.current;
    const reqHostId = host.id;
    const reqProjectKey = selectedProjectKey;
    const quoteRef = effectiveQuote?.quoteRef;
    const isCurrentSend = () =>
      mountedRef.current &&
      sendGenRef.current === sendGen &&
      activeScopeRef.current.hostId === reqHostId &&
      activeScopeRef.current.projectKey === reqProjectKey;

    setSending(true);
    setSendError(null);
    try {
      const res = await sendBotReplyRef.current({
        replyText: text,
        ...(reqProjectKey ? { projectKey: reqProjectKey } : {}),
        ...(quoteRef && quoteRef.kind === "reply" ? { quoteRef } : {}),
      });
      if (!isCurrentSend()) return;
      if (!res.ok) {
        setSendError(res.error ?? "发送失败，请重试");
        return;
      }
      setDraft("");
      if (quoteRef) clearActiveQuoteDraft(reqHostId);
      toastRef.current.show("已发送给观星 Bot", { variant: "success" });
      void loadPage(undefined, false);
    } catch (err) {
      if (isCurrentSend()) {
        setSendError(extractErrorMessage(err, "发送失败，请重试"));
      }
    } finally {
      if (isCurrentSend()) setSending(false);
    }
  }, [draft, effectiveQuote?.quoteRef, host.id, loadPage, selectedProjectKey, sending]);

  const handleBack = useCallback(() => {
    setActiveProjectFilter(host.id, null);
    if (onBackToAll) {
      onBackToAll();
    } else {
      setSelectedProjectKey(null);
    }
  }, [host.id, onBackToAll]);

  const triggerFlash = useCallback((messageId: string) => {
    setFlashMessageId(messageId);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setFlashMessageId(null);
    }, 2000);
  }, []);

  const bindInteractive = (id: string) => ({
    onHoverIn: () => setHoveredControl(id),
    onHoverOut: () => setHoveredControl((prev) => (prev === id ? null : prev)),
    onFocus: () => setFocusedControl(id),
    onBlur: () => setFocusedControl((prev) => (prev === id ? null : prev)),
  });

  const isHovered = (id: string) => hoveredControl === id;
  const isFocused = (id: string) => focusedControl === id;

  return (
    <View
      testID="pw-project-thread-root"
      style={[styles.root, { backgroundColor: theme.colors.surface0 }]}
    >
      <View
        style={[
          styles.headerBar,
          {
            backgroundColor: theme.colors.surface1,
            borderBottomColor: theme.colors.border,
            paddingHorizontal: layout.compact ? 10 : 14,
          },
        ]}
      >
        <View style={styles.headerLeft}>
          <Pressable
            testID="pw-project-picker-trigger"
            accessibilityRole="button"
            accessibilityLabel="切换筛选项目"
            {...bindInteractive("picker-trigger")}
            onPress={() => setPickerOpen((prev) => !prev)}
            style={({ pressed }) => [
              styles.projectTrigger,
              NO_OUTLINE_WEB,
              WEB_CURSOR_POINTER,
              {
                backgroundColor:
                  pickerOpen || isHovered("picker-trigger") || isFocused("picker-trigger")
                    ? theme.colors.surface2
                    : theme.colors.surface0,
                borderColor:
                  pickerOpen || isFocused("picker-trigger")
                    ? theme.colors.accent
                    : isHovered("picker-trigger")
                      ? theme.colors.foregroundMuted
                      : theme.colors.border,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <Icon name="Folder" size={12} color={theme.colors.accent} />
            <Text
              style={[styles.projectTriggerText, { color: theme.colors.foreground }]}
              numberOfLines={1}
            >
              {displayName}
            </Text>
            <Icon
              name={pickerOpen ? "ChevronUp" : "ChevronDown"}
              size={12}
              color={theme.colors.foregroundMuted}
            />
          </Pressable>
          <Text style={[styles.countText, { color: theme.colors.foregroundMuted }]}>
            {`${totalCount} 条`}
          </Text>
          {decisions.length > 0 ? (
            <Text style={[styles.decisionMeta, { color: theme.colors.accent }]}>
              {`待拍板 ${decisions.length}`}
            </Text>
          ) : null}
        </View>

        <View style={styles.headerRight}>
          <IconTooltipButton
            theme={theme}
            icon="RefreshCw"
            tooltip="刷新项目对话"
            testID="pw-project-refresh-btn"
            size={26}
            iconSize={13}
            disabled={loading}
            loading={loading}
            onPress={() => {
              void loadPage(undefined, false);
            }}
          />
          {selectedProjectKey ? (
            <Pressable
              testID="pw-project-back-all-btn"
              accessibilityRole="button"
              accessibilityLabel="返回全部项目对话"
              {...bindInteractive("back-all")}
              onPress={handleBack}
              style={({ pressed }) => [
                styles.backAllBtn,
                NO_OUTLINE_WEB,
                WEB_CURSOR_POINTER,
                {
                  backgroundColor:
                    isHovered("back-all") || isFocused("back-all")
                      ? theme.colors.surface2
                      : theme.colors.surface0,
                  borderColor: isFocused("back-all")
                    ? theme.colors.accent
                    : isHovered("back-all")
                      ? theme.colors.foregroundMuted
                      : theme.colors.border,
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
            >
              <Icon
                name="ArrowLeft"
                size={12}
                color={
                  isHovered("back-all") || isFocused("back-all")
                    ? theme.colors.foreground
                    : theme.colors.foregroundMuted
                }
              />
              <Text style={[styles.backAllText, { color: theme.colors.foreground }]}>
                返回全部
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {pickerOpen ? (
        <View
          style={[
            styles.pickerMenu,
            {
              backgroundColor: theme.colors.surface1,
              borderBottomColor: theme.colors.border,
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            {...bindInteractive("picker-all")}
            onPress={() => {
              setPickerOpen(false);
              handleBack();
            }}
            style={[
              styles.pickerItem,
              NO_OUTLINE_WEB,
              WEB_CURSOR_POINTER,
              {
                borderWidth: 1,
                borderColor: isFocused("picker-all") ? theme.colors.accent : "transparent",
                backgroundColor:
                  !selectedProjectKey || isHovered("picker-all") || isFocused("picker-all")
                    ? theme.colors.surface2
                    : "transparent",
              },
            ]}
          >
            <Text style={[styles.pickerLabel, { color: theme.colors.foreground }]}>全部项目</Text>
          </Pressable>
          {projects.map((p) => {
            const active = p.projectKey === selectedProjectKey;
            const pid = `picker:${p.projectKey}`;
            const name = resolveProjectDisplayName(p.projectKey, host.id, p.workspaceName);
            return (
              <Pressable
                key={p.projectKey}
                accessibilityRole="button"
                {...bindInteractive(pid)}
                onPress={() => {
                  setPickerOpen(false);
                  setSelectedProjectKey(p.projectKey);
                  setActiveProjectFilter(host.id, p.projectKey);
                }}
                style={[
                  styles.pickerItem,
                  NO_OUTLINE_WEB,
                  WEB_CURSOR_POINTER,
                  {
                    borderWidth: 1,
                    borderColor: isFocused(pid) ? theme.colors.accent : "transparent",
                    borderTopColor: isFocused(pid) ? theme.colors.accent : theme.colors.border,
                    backgroundColor:
                      active || isHovered(pid) || isFocused(pid)
                        ? theme.colors.surface2
                        : "transparent",
                  },
                ]}
              >
                <Text
                  style={[
                    styles.pickerLabel,
                    {
                      color:
                        active || isHovered(pid) || isFocused(pid)
                          ? theme.colors.foreground
                          : theme.colors.foregroundMuted,
                      fontWeight: active ? "600" : "400",
                    },
                  ]}
                  numberOfLines={1}
                >
                  {name}
                </Text>
                {p.openDecisions > 0 || p.pendingCount > 0 ? (
                  <Text
                    style={[
                      styles.pickerMeta,
                      { color: p.openDecisions > 0 ? theme.colors.accent : theme.colors.foregroundMuted },
                    ]}
                  >
                    {[
                      p.openDecisions > 0 ? `拍板 ${p.openDecisions}` : "",
                      p.pendingCount > 0 ? `待处理 ${p.pendingCount}` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        {loading && items.length === 0 ? (
          <View style={styles.centerState}>
            <Loading />
          </View>
        ) : loadError && items.length === 0 ? (
          <View style={styles.centerState}>
            <Icon name="AlertTriangle" size={20} color={theme.colors.statusDanger} />
            <Text style={[styles.emptyTitle, { color: theme.colors.foreground }]}>
              无法加载项目对话
            </Text>
            <Text style={[styles.emptyHint, { color: theme.colors.foregroundMuted }]}>
              {loadError}
            </Text>
            <View style={styles.stateBtnRow}>
              <Pressable
                accessibilityRole="button"
                {...bindInteractive("error-retry")}
                onPress={() => {
                  void loadPage(undefined, false);
                }}
                style={[
                  styles.stateBtn,
                  NO_OUTLINE_WEB,
                  WEB_CURSOR_POINTER,
                  {
                    backgroundColor:
                      isHovered("error-retry") || isFocused("error-retry")
                        ? theme.colors.surface2
                        : theme.colors.surface1,
                    borderColor: isFocused("error-retry")
                      ? theme.colors.accent
                      : isHovered("error-retry")
                        ? theme.colors.foregroundMuted
                        : theme.colors.border,
                  },
                ]}
              >
                <Text style={[styles.stateBtnText, { color: theme.colors.foreground }]}>重试</Text>
              </Pressable>
              {selectedProjectKey ? (
                <Pressable
                  accessibilityRole="button"
                  {...bindInteractive("error-back")}
                  onPress={handleBack}
                  style={[
                    styles.stateBtn,
                    NO_OUTLINE_WEB,
                    WEB_CURSOR_POINTER,
                    {
                      backgroundColor:
                        isHovered("error-back") || isFocused("error-back")
                          ? theme.colors.surface2
                          : theme.colors.surface1,
                      borderColor: isFocused("error-back")
                        ? theme.colors.accent
                        : isHovered("error-back")
                          ? theme.colors.foregroundMuted
                          : theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.stateBtnText,
                      {
                        color:
                          isHovered("error-back") || isFocused("error-back")
                            ? theme.colors.foreground
                            : theme.colors.foregroundMuted,
                      },
                    ]}
                  >
                    切回全部
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : items.length === 0 ? (
          <View style={styles.centerState}>
            <Icon name="Inbox" size={20} color={theme.colors.foregroundMuted} />
            <Text style={[styles.emptyTitle, { color: theme.colors.foreground }]}>
              该项目暂无关联对话记录
            </Text>
            <Text style={[styles.emptyHint, { color: theme.colors.foregroundMuted }]}>
              在下方直接向观星 Bot 发话，会自动归属到「{displayName}」。
            </Text>
            {selectedProjectKey ? (
              <Pressable
                accessibilityRole="button"
                {...bindInteractive("empty-back")}
                onPress={handleBack}
                style={[
                  styles.stateBtn,
                  NO_OUTLINE_WEB,
                  WEB_CURSOR_POINTER,
                  {
                    backgroundColor:
                      isHovered("empty-back") || isFocused("empty-back")
                        ? theme.colors.surface2
                        : theme.colors.surface1,
                    borderColor: isFocused("empty-back")
                      ? theme.colors.accent
                      : isHovered("empty-back")
                        ? theme.colors.foregroundMuted
                        : theme.colors.border,
                  },
                ]}
              >
                <Text style={[styles.stateBtnText, { color: theme.colors.foreground }]}>
                  切回全部
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : (
          <View style={styles.messageList}>
            {partialReason ? (
              <View
                testID="pw-project-partial-banner"
                style={[
                  styles.partialBanner,
                  {
                    backgroundColor: theme.colors.surface1,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <View style={styles.partialLeft}>
                  <Icon name="AlertTriangle" size={12} color={theme.colors.statusWarning} />
                  <Text style={[styles.partialText, { color: theme.colors.foregroundMuted }]}>
                    {partialReason}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  {...bindInteractive("partial-refresh")}
                  onPress={() => {
                    void loadPage(undefined, false);
                  }}
                  style={[
                    styles.partialBtn,
                    NO_OUTLINE_WEB,
                    WEB_CURSOR_POINTER,
                    {
                      backgroundColor:
                        isHovered("partial-refresh") || isFocused("partial-refresh")
                          ? theme.colors.surface2
                          : theme.colors.surface0,
                      borderColor: isFocused("partial-refresh")
                        ? theme.colors.accent
                        : isHovered("partial-refresh")
                          ? theme.colors.foregroundMuted
                          : theme.colors.border,
                    },
                  ]}
                >
                  <Text style={[styles.partialBtnText, { color: theme.colors.foreground }]}>刷新</Text>
                </Pressable>
              </View>
            ) : null}

            {hasMore && nextBeforeMessageId ? (
              <Pressable
                testID="pw-project-load-more"
                accessibilityRole="button"
                disabled={loadingMore}
                {...bindInteractive("load-more")}
                onPress={() => {
                  void loadPage(nextBeforeMessageId, true);
                }}
                style={({ pressed }) => [
                  styles.loadMoreBtn,
                  NO_OUTLINE_WEB,
                  loadingMore ? WEB_CURSOR_DEFAULT : WEB_CURSOR_POINTER,
                  {
                    backgroundColor:
                      !loadingMore && (isHovered("load-more") || isFocused("load-more"))
                        ? theme.colors.surface2
                        : theme.colors.surface1,
                    borderColor:
                      !loadingMore && isFocused("load-more")
                        ? theme.colors.accent
                        : !loadingMore && isHovered("load-more")
                          ? theme.colors.foregroundMuted
                          : theme.colors.border,
                    opacity: loadingMore ? 0.55 : pressed ? 0.8 : 1,
                  },
                ]}
              >
                {loadingMore ? (
                  <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
                ) : null}
                <Text
                  style={[
                    styles.loadMoreText,
                    {
                      color:
                        !loadingMore && (isHovered("load-more") || isFocused("load-more"))
                          ? theme.colors.foreground
                          : theme.colors.foregroundMuted,
                    },
                  ]}
                >
                  加载更早记录
                </Text>
              </Pressable>
            ) : null}

            {items.map((item) => {
              const flashed = flashMessageId === item.messageId;
              const isCard = item.role === "card" && item.card?.kind !== "watch-quoted-reply";
              if (isCard) {
                const summary = summarizeCardItem(item);
                const open = Boolean(expandedCards[item.messageId]);
                const cardKey = `card:${item.messageId}`;
                return (
                  <View
                    key={item.messageId}
                    testID="pw-rn-pt-row"
                    style={[
                      styles.cardItem,
                      {
                        backgroundColor: theme.colors.surface1,
                        borderColor:
                          flashed || isFocused(cardKey)
                            ? theme.colors.accent
                            : isHovered(cardKey)
                              ? theme.colors.foregroundMuted
                              : theme.colors.border,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.cardHeader,
                        {
                          backgroundColor:
                            isHovered(cardKey) || isFocused(cardKey)
                              ? theme.colors.surface2
                              : "transparent",
                        },
                      ]}
                    >
                      <Pressable
                        accessibilityRole="button"
                        aria-expanded={open}
                        {...bindInteractive(cardKey)}
                        onPress={() =>
                          setExpandedCards((prev) => ({
                            ...prev,
                            [item.messageId]: !prev[item.messageId],
                          }))
                        }
                        style={[styles.cardHeaderMain, NO_OUTLINE_WEB, WEB_CURSOR_POINTER]}
                      >
                        <Text style={[styles.cardTag, { color: theme.colors.accent }]}>
                          {summary.tag}
                        </Text>
                        <Text
                          style={[styles.cardTitle, { color: theme.colors.foreground }]}
                          numberOfLines={1}
                        >
                          {summary.title}
                        </Text>
                      </Pressable>
                      <View testID="pw-rn-pt-row-right" style={styles.msgMetaRight}>
                        <Text
                          testID="pw-rn-pt-row-time"
                          style={[styles.msgTime, { color: theme.colors.foregroundMuted }]}
                        >
                          {formatRelativeTime(item.createdAt)}
                        </Text>
                        <View testID="pw-rn-pt-row-actions" style={styles.rowHoverActions}>
                          <IconTooltipButton
                            theme={theme}
                            icon="Quote"
                            tooltip="引用此卡片"
                            size={22}
                            iconSize={11}
                            backgroundColor={theme.colors.surface0}
                            onPress={() => handleQuoteItem(item)}
                          />
                        </View>
                      </View>
                    </View>
                    {open ? (
                      <View
                        style={[
                          styles.cardBody,
                          {
                            backgroundColor: theme.colors.surface0,
                            borderTopColor: theme.colors.border,
                          },
                        ]}
                      >
                        <Markdown>{summary.body}</Markdown>
                      </View>
                    ) : null}
                  </View>
                );
              }

              const isUser = item.role === "user";
              const quoteBtnKey = `quote:${item.messageId}`;
              return (
                <View
                  key={item.messageId}
                  testID="pw-rn-pt-row"
                  style={[
                    styles.msgItem,
                    {
                      backgroundColor: isUser ? theme.colors.surface2 : theme.colors.surface1,
                      borderColor: flashed ? theme.colors.accent : theme.colors.border,
                    },
                  ]}
                >
                  <View style={styles.msgMeta}>
                    <Text
                      style={[
                        styles.msgRole,
                        { color: isUser ? theme.colors.foreground : theme.colors.accent },
                      ]}
                    >
                      {isUser ? "你" : "观星 Bot"}
                    </Text>
                    <View testID="pw-rn-pt-row-right" style={styles.msgMetaRight}>
                      <Text
                        testID="pw-rn-pt-row-time"
                        style={[styles.msgTime, { color: theme.colors.foregroundMuted }]}
                      >
                        {formatRelativeTime(item.createdAt)}
                      </Text>
                      <View testID="pw-rn-pt-row-actions" style={styles.rowHoverActions}>
                        <IconTooltipButton
                          theme={theme}
                          icon="Quote"
                          tooltip="引用整条"
                          size={22}
                          iconSize={11}
                          backgroundColor={theme.colors.surface0}
                          onPress={() => handleQuoteItem(item)}
                        />
                      </View>
                    </View>
                  </View>

                  {item.quoteRef ? (
                    <Pressable
                      accessibilityRole="button"
                      {...bindInteractive(quoteBtnKey)}
                      onPress={() => triggerFlash(item.quoteRef!.refId)}
                      style={[
                        styles.inlineQuoteBox,
                        NO_OUTLINE_WEB,
                        WEB_CURSOR_POINTER,
                        {
                          backgroundColor:
                            isHovered(quoteBtnKey) || isFocused(quoteBtnKey)
                              ? theme.colors.surface2
                              : theme.colors.surface0,
                          borderColor:
                            isHovered(quoteBtnKey) || isFocused(quoteBtnKey)
                              ? theme.colors.accent
                              : theme.colors.border,
                        },
                      ]}
                    >
                      <Icon name="Quote" size={11} color={theme.colors.accent} />
                      <Text
                        style={[styles.inlineQuoteText, { color: theme.colors.foregroundMuted }]}
                        numberOfLines={2}
                      >
                        {item.quoteRef.snippet}
                      </Text>
                    </Pressable>
                  ) : null}

                  <Markdown>{item.text || item.snippetPreview}</Markdown>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>

      <View
        style={[
          styles.composerWrap,
          {
            backgroundColor: theme.colors.surface1,
            borderTopColor: theme.colors.border,
          },
        ]}
      >
        {effectiveQuote ? (
          <View
            style={[
              styles.quotePreviewRow,
              {
                backgroundColor: theme.colors.surface0,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Icon name="Quote" size={11} color={theme.colors.accent} />
            <Text
              style={[styles.quotePreviewText, { color: theme.colors.foregroundMuted }]}
              numberOfLines={1}
            >
              {effectiveQuote.quoteRef.snippet}
            </Text>
            <IconTooltipButton
              theme={theme}
              icon="X"
              tooltip="取消引用"
              size={22}
              iconSize={11}
              backgroundColor={theme.colors.surface1}
              onPress={() => clearActiveQuoteDraft(host.id)}
            />
          </View>
        ) : null}

        <View style={styles.composerRow}>
          <TextInput
            testID="pw-project-composer-input"
            value={draft}
            onChangeText={setDraft}
            onFocus={() => setInputFocused(true)}
            onBlur={() => setInputFocused(false)}
            multiline
            editable={!sending}
            placeholder={
              selectedProjectKey
                ? `在「${displayName}」视图下向观星 Bot 发话…`
                : "向观星 Bot 发话…"
            }
            placeholderTextColor={theme.colors.foregroundMuted}
            style={[
              styles.composerInput,
              NO_OUTLINE_WEB,
              {
                color: theme.colors.foreground,
                backgroundColor: theme.colors.surface0,
                borderColor: inputFocused ? theme.colors.accent : theme.colors.border,
              },
            ]}
          />
          <Pressable
            testID="pw-project-composer-send"
            accessibilityRole="button"
            accessibilityLabel="发送到观星 Bot"
            disabled={!draft.trim() || sending}
            {...bindInteractive("composer-send")}
            onPress={() => {
              void handleSend();
            }}
            style={({ pressed }) => {
              const ready = Boolean(draft.trim()) && !sending;
              return [
                styles.sendBtn,
                NO_OUTLINE_WEB,
                ready ? WEB_CURSOR_POINTER : WEB_CURSOR_DEFAULT,
                {
                  backgroundColor: ready ? theme.colors.accent : theme.colors.surface2,
                  borderColor: ready
                    ? isFocused("composer-send")
                      ? theme.colors.foreground
                      : theme.colors.accent
                    : isFocused("composer-send")
                      ? theme.colors.accent
                      : theme.colors.border,
                  opacity: !ready ? 0.55 : pressed ? 0.8 : isHovered("composer-send") ? 0.92 : 1,
                },
              ];
            }}
          >
            {sending ? (
              <ActivityIndicator size="small" color={theme.colors.accentForeground} />
            ) : (
              <Icon
                name="Send"
                size={15}
                color={
                  draft.trim() ? theme.colors.accentForeground : theme.colors.foregroundMuted
                }
              />
            )}
          </Pressable>
        </View>
        {sendError ? (
          <Text style={[styles.errorText, { color: theme.colors.statusDanger }]}>{sendError}</Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minWidth: 0,
  },
  headerBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    height: 36,
    borderBottomWidth: 1,
    gap: 8,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  projectTrigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 26,
    paddingHorizontal: 8,
    borderWidth: 1,
    maxWidth: 220,
    minWidth: 0,
  },
  projectTriggerText: {
    fontSize: 12,
    fontWeight: "600",
    flexShrink: 1,
  },
  countText: {
    fontSize: 11.5,
    fontVariant: ["tabular-nums"],
  },
  decisionMeta: {
    fontSize: 11.5,
    fontWeight: "600",
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  backAllBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 26,
    paddingHorizontal: 8,
    borderWidth: 1,
  },
  backAllText: {
    fontSize: 11.5,
    fontWeight: "500",
  },
  pickerMenu: {
    borderBottomWidth: 1,
  },
  pickerItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
  },
  pickerLabel: {
    fontSize: 12.5,
    flexShrink: 1,
  },
  pickerMeta: {
    fontSize: 11,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    padding: 12,
  },
  centerState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 40,
    paddingHorizontal: 20,
    gap: 8,
  },
  emptyTitle: {
    fontSize: 14,
    fontWeight: "600",
  },
  emptyHint: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: "center",
  },
  stateBtnRow: {
    flexDirection: "row",
    gap: 8,
    marginTop: 4,
  },
  stateBtn: {
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  stateBtnText: {
    fontSize: 12,
    fontWeight: "600",
  },
  messageList: {
    gap: 10,
  },
  loadMoreBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 32,
    borderWidth: 1,
  },
  loadMoreText: {
    fontSize: 12,
    fontWeight: "500",
  },
  cardItem: {
    borderWidth: 1,
    minWidth: 0,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    paddingHorizontal: 9,
    paddingVertical: 6,
  },
  cardHeaderMain: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  cardTag: {
    fontSize: 11,
    fontWeight: "600",
    flexShrink: 0,
  },
  cardTitle: {
    fontSize: 12,
    fontWeight: "500",
    flexShrink: 1,
  },
  cardBody: {
    borderTopWidth: 1,
    padding: 10,
  },
  msgItem: {
    borderWidth: 1,
    padding: 10,
    gap: 6,
    minWidth: 0,
  },
  msgMeta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  msgRole: {
    fontSize: 11.5,
    fontWeight: "600",
  },
  msgMetaRight: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    minHeight: 22,
    gap: 6,
    flexShrink: 0,
  },
  rowHoverActions: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
  },
  partialBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  partialLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  partialText: {
    fontSize: 12,
    lineHeight: 16,
    flexShrink: 1,
  },
  partialBtn: {
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
    flexShrink: 0,
  },
  partialBtnText: {
    fontSize: 11.5,
    fontWeight: "500",
  },
  msgTime: {
    fontSize: 11,
    fontVariant: ["tabular-nums"],
  },
  inlineQuoteBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  inlineQuoteText: {
    fontSize: 12,
    lineHeight: 17,
    flex: 1,
  },
  composerWrap: {
    borderTopWidth: 1,
    padding: 10,
    gap: 6,
  },
  quotePreviewRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    paddingLeft: 8,
    paddingRight: 4,
    height: 30,
  },
  quotePreviewText: {
    fontSize: 12,
    flex: 1,
  },
  composerRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
  },
  composerInput: {
    flex: 1,
    minHeight: 36,
    maxHeight: 110,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 13,
    lineHeight: 18,
  },
  sendBtn: {
    width: 36,
    height: 36,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  errorText: {
    fontSize: 12,
  },
});
