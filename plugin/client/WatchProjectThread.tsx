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
  resolveProjectDisplayName,
  setActiveProjectFilter,
  setActiveQuoteDraft,
  setCachedProjects,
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

  const initialKey = propProjectKey ?? (params?.projectKey?.trim() || null);
  const [selectedProjectKey, setSelectedProjectKey] = useState<string | null>(initialKey);
  const [projects, setProjects] = useState<WatchProjectSummary[]>([]);
  const [decisions, setDecisions] = useState<WatchDecisionRecord[]>([]);
  const [items, setItems] = useState<ThreadItem[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState<number | undefined>(undefined);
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

  const mountedRef = useRef(true);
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
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (propProjectKey !== undefined) {
      setSelectedProjectKey(propProjectKey);
    }
  }, [propProjectKey]);

  const loadPage = useCallback(
    async (offset: number, appendOlder: boolean) => {
      if (appendOlder) setLoadingMore(true);
      else setLoading(true);
      setLoadError(null);
      try {
        const res = await getProjectThread({
          ...(selectedProjectKey ? { projectKey: selectedProjectKey } : {}),
          limit: 100,
          offset,
        });
        if (!mountedRef.current) return;
        if (!res.ok) {
          setLoadError(res.error ?? "读取项目对话失败");
          return;
        }
        setProjects(res.projects);
        setCachedProjects(host.id, res.projects);
        setDecisions(res.decisions);
        setTotalCount(res.totalCount);
        setHasMore(res.hasMore);
        setNextOffset(res.nextOffset);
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
        if (mountedRef.current) {
          setLoadError(extractErrorMessage(err, "读取项目对话失败"));
        }
      } finally {
        if (mountedRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [getProjectThread, host.id, selectedProjectKey],
  );

  useEffect(() => {
    void loadPage(0, false);
  }, [loadPage]);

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
    setSending(true);
    setSendError(null);
    try {
      const quoteRef = effectiveQuote?.quoteRef;
      const res = await sendBotReply({
        replyText: text,
        ...(selectedProjectKey ? { projectKey: selectedProjectKey } : {}),
        ...(quoteRef && quoteRef.kind === "reply" ? { quoteRef } : {}),
      });
      if (!mountedRef.current) return;
      if (!res.ok) {
        setSendError(res.error ?? "发送失败，请重试");
        return;
      }
      setDraft("");
      if (quoteRef) clearActiveQuoteDraft(host.id);
      toast.show("已发送给观星 Bot", { variant: "success" });
      void loadPage(0, false);
    } catch (err) {
      if (mountedRef.current) {
        setSendError(extractErrorMessage(err, "发送失败，请重试"));
      }
    } finally {
      if (mountedRef.current) setSending(false);
    }
  }, [draft, effectiveQuote?.quoteRef, host.id, loadPage, selectedProjectKey, sendBotReply, sending, toast]);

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
            accessibilityRole="button"
            accessibilityLabel="切换筛选项目"
            onPress={() => setPickerOpen((prev) => !prev)}
            style={({ pressed }) => [
              styles.projectTrigger,
              NO_OUTLINE_WEB,
              {
                backgroundColor: pickerOpen ? theme.colors.surface2 : theme.colors.surface0,
                borderColor: pickerOpen ? theme.colors.accent : theme.colors.border,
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
            size={26}
            iconSize={13}
            disabled={loading}
            loading={loading}
            onPress={() => {
              void loadPage(0, false);
            }}
          />
          {selectedProjectKey ? (
            <Pressable
              testID="pw-project-back-all-btn"
              accessibilityRole="button"
              accessibilityLabel="返回全部项目对话"
              onPress={handleBack}
              style={({ pressed }) => [
                styles.backAllBtn,
                NO_OUTLINE_WEB,
                {
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
            >
              <Icon name="ArrowLeft" size={12} color={theme.colors.foregroundMuted} />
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
            onPress={() => {
              setPickerOpen(false);
              handleBack();
            }}
            style={[
              styles.pickerItem,
              {
                backgroundColor: !selectedProjectKey ? theme.colors.surface2 : "transparent",
              },
            ]}
          >
            <Text style={[styles.pickerLabel, { color: theme.colors.foreground }]}>全部项目</Text>
          </Pressable>
          {projects.map((p) => {
            const active = p.projectKey === selectedProjectKey;
            const name = resolveProjectDisplayName(p.projectKey, host.id, p.workspaceName);
            return (
              <Pressable
                key={p.projectKey}
                accessibilityRole="button"
                onPress={() => {
                  setPickerOpen(false);
                  setSelectedProjectKey(p.projectKey);
                  setActiveProjectFilter(host.id, p.projectKey);
                }}
                style={[
                  styles.pickerItem,
                  {
                    borderTopWidth: 1,
                    borderTopColor: theme.colors.border,
                    backgroundColor: active ? theme.colors.surface2 : "transparent",
                  },
                ]}
              >
                <Text
                  style={[
                    styles.pickerLabel,
                    {
                      color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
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
                onPress={() => {
                  void loadPage(0, false);
                }}
                style={[
                  styles.stateBtn,
                  NO_OUTLINE_WEB,
                  { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
                ]}
              >
                <Text style={[styles.stateBtnText, { color: theme.colors.foreground }]}>重试</Text>
              </Pressable>
              {selectedProjectKey ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={handleBack}
                  style={[
                    styles.stateBtn,
                    NO_OUTLINE_WEB,
                    { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
                  ]}
                >
                  <Text style={[styles.stateBtnText, { color: theme.colors.foregroundMuted }]}>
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
                onPress={handleBack}
                style={[
                  styles.stateBtn,
                  NO_OUTLINE_WEB,
                  { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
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
            {hasMore && nextOffset !== undefined ? (
              <Pressable
                testID="pw-project-load-more"
                accessibilityRole="button"
                disabled={loadingMore}
                onPress={() => {
                  void loadPage(nextOffset, true);
                }}
                style={({ pressed }) => [
                  styles.loadMoreBtn,
                  NO_OUTLINE_WEB,
                  {
                    backgroundColor: theme.colors.surface1,
                    borderColor: theme.colors.border,
                    opacity: loadingMore ? 0.6 : pressed ? 0.8 : 1,
                  },
                ]}
              >
                {loadingMore ? (
                  <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
                ) : null}
                <Text style={[styles.loadMoreText, { color: theme.colors.foregroundMuted }]}>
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
                return (
                  <View
                    key={item.messageId}
                    style={[
                      styles.cardItem,
                      {
                        backgroundColor: theme.colors.surface1,
                        borderColor: flashed ? theme.colors.accent : theme.colors.border,
                      },
                    ]}
                  >
                    <View style={styles.cardHeader}>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() =>
                          setExpandedCards((prev) => ({
                            ...prev,
                            [item.messageId]: !prev[item.messageId],
                          }))
                        }
                        style={[styles.cardHeaderMain, NO_OUTLINE_WEB]}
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
              return (
                <View
                  key={item.messageId}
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
                    <View style={styles.msgMetaRight}>
                      <Text style={[styles.msgTime, { color: theme.colors.foregroundMuted }]}>
                        {formatRelativeTime(item.createdAt)}
                      </Text>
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

                  {item.quoteRef ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => triggerFlash(item.quoteRef!.refId)}
                      style={[
                        styles.inlineQuoteBox,
                        NO_OUTLINE_WEB,
                        {
                          backgroundColor: theme.colors.surface0,
                          borderColor: theme.colors.border,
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
            onPress={() => {
              void handleSend();
            }}
            style={({ pressed }) => [
              styles.sendBtn,
              NO_OUTLINE_WEB,
              {
                backgroundColor:
                  draft.trim() && !sending ? theme.colors.accent : theme.colors.surface2,
                borderColor:
                  draft.trim() && !sending ? theme.colors.accent : theme.colors.border,
                opacity: !draft.trim() || sending ? 0.55 : pressed ? 0.8 : 1,
              },
            ]}
          >
            {sending ? (
              <ActivityIndicator size="small" color={theme.colors.accentForeground} />
            ) : (
              <Icon
                name="Send"
                size={13}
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
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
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
