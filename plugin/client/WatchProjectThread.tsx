import {
  type PluginScreenProps,
  useRpc,
} from "@getpaseo/plugin/client";
import {
  Icon,
  Loading,
  ScrollView,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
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
import { THREAD_PAGE, threadWindow } from "../shared/history-window";
import type { z } from "zod";
import { WatchActionMenu } from "./WatchActionMenu";
import { subscribeWatchDecisions } from "./useWatchStore";
import { IconTooltipButton } from "./IconTooltipButton";
import {
  clearActiveQuoteDraft,
  getActiveQuoteDraft,
  getWatchBotAgentId,
  isActiveDecisionStatus,
  resolveProjectDisplayName,
  setActiveProjectFilter,
  setActiveQuoteDraft,
  setCachedProjects,
  setPrimaryLoadingActive,
  setWatchBotAgentId,
  subscribeActiveQuoteDraft,
  type WatchProjectSummary,
} from "./watchCollabBus";
import {
  animateWebCollapseHeight,
  animateWebRevealHeight,
  prefersReducedMotion,
  stopWebHeightAnimation,
} from "./watchMotion";
import { formatRelativeTime } from "./watchTypes";
import { WatchRichContent } from "./WatchMediaBlock";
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
    const body = [data.beforeText, data.body, data.userText].filter(part => typeof part === "string" && part).join("\n\n") || item.snippetPreview;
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
  const scopeKey = `${host.id}|${selectedProjectKey ?? ""}`;
  const [systemCardsEnabledScope, setSystemCardsEnabledScope] = useState<string | null>(null);
  const includeSystemCards = systemCardsEnabledScope === scopeKey;
  const [projects, setProjects] = useState<WatchProjectSummary[]>([]);
  const [decisions, setDecisions] = useState<WatchDecisionRecord[]>([]);
  const decisionSnapshot = useRef(-1);
  const liveDecisions = useRef(new Map<string, { seq: number; decision: WatchDecisionRecord }>());
  const [items, setItems] = useState<ThreadItem[]>([]);
  const [watchBotId, setWatchBotId] = useState<string | undefined>(undefined);
  const currentBot = useRef<string | undefined>(undefined);
  const [totalCount, setTotalCount] = useState(0);
  const [windowed, setWindowed] = useState(false);
  const [lookingBack, setLookingBack] = useState(false);
  const scroll = useRef<import("react-native").ScrollView>(null);
  const returnToTail = useRef(false);
  const [hiddenSystemCardCount, setHiddenSystemCardCount] = useState(0);
  const [knownSystemCardsScope, setKnownSystemCardsScope] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [nextBeforeMessageId, setNextBeforeMessageId] = useState<string | undefined>(undefined);
  const [partialReason, setPartialReason] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [inputFocused, setInputFocused] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const [expandedDecisions, setExpandedDecisions] = useState<Record<string, boolean>>({});
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerTriggerRef = useRef<{ focus?(): void; contains?(target: unknown): boolean } | null>(null);
  const pickerBodyRef = useRef<{ contains?(target: unknown): boolean } | null>(null);
  const messageRefs = useRef(new Map<string, { scrollIntoView?(options: { block: string; behavior: string }): void }>());
  const [closingPicker, setClosingPicker] = useState(false);
  const pickerCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [flashMessageId, setFlashMessageId] = useState<string | null>(null);
  const [hoveredControl, setHoveredControl] = useState<string | null>(null);
  const [focusedControl, setFocusedControl] = useState<string | null>(null);
  const [closingQuote, setClosingQuote] = useState<{ key: string; snippet: string } | null>(null);
  const quoteCollapseTokenRef = useRef(0);
  const didCollapseQuoteRef = useRef(false);
  const quoteBarRef = useRef<unknown>(null);
  const prevQuoteVisibleRef = useRef(false);

  const mountedRef = useRef(true);
  const loadGenRef = useRef(0);
  const sendGenRef = useRef(0);
  const activeScopeRef = useRef<{ hostId: string; projectKey: string | null; includeSystemCards: boolean }>({
    hostId: host.id,
    projectKey: initialKey,
    includeSystemCards: false,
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
    return () => {
      mountedRef.current = false;
      loadGenRef.current += 1;
      sendGenRef.current += 1;
      setPrimaryLoadingActive("watch-project-rn", false);
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      quoteCollapseTokenRef.current += 1;
      stopWebHeightAnimation(quoteBarRef.current);
      if (pickerCloseTimerRef.current) clearTimeout(pickerCloseTimerRef.current);
    };
  }, []);

  useEffect(() => { if (Platform.OS === "web") ensureWatchCardStyles(theme.colors); }, [theme.colors]);

  const closePickerSmooth = useCallback(() => {
    if (pickerCloseTimerRef.current) {
      clearTimeout(pickerCloseTimerRef.current);
      pickerCloseTimerRef.current = null;
    }
    setPickerOpen((prev) => {
      if (!prev) return false;
      if (Platform.OS === "web" && !prefersReducedMotion()) {
        setClosingPicker(true);
        pickerCloseTimerRef.current = setTimeout(() => {
          pickerCloseTimerRef.current = null;
          if (mountedRef.current) setClosingPicker(false);
        }, 175);
      } else {
        setClosingPicker(false);
      }
      return false;
    });
  }, []);

  const togglePicker = useCallback(() => {
    if (pickerCloseTimerRef.current) {
      clearTimeout(pickerCloseTimerRef.current);
      pickerCloseTimerRef.current = null;
    }
    setPickerOpen((prev) => {
      if (prev) {
        if (Platform.OS === "web" && !prefersReducedMotion()) {
          setClosingPicker(true);
          pickerCloseTimerRef.current = setTimeout(() => {
            pickerCloseTimerRef.current = null;
            if (mountedRef.current) setClosingPicker(false);
          }, 175);
        } else {
          setClosingPicker(false);
        }
        return false;
      }
      setClosingPicker(false);
      return true;
    });
  }, []);

  useEffect(() => {
    if (!pickerOpen || Platform.OS !== "web") return;
    const g = globalThis as unknown as {
      addEventListener(type: string, fn: (event: { key?: string; target?: unknown; preventDefault?(): void }) => void): void;
      removeEventListener(type: string, fn: (event: { key?: string; target?: unknown; preventDefault?(): void }) => void): void;
    };
    const outside: Parameters<typeof g.addEventListener>[1] = (event) => {
      if (!pickerTriggerRef.current?.contains?.(event.target) && !pickerBodyRef.current?.contains?.(event.target)) closePickerSmooth();
    };
    const escape: Parameters<typeof g.addEventListener>[1] = (event) => {
      if (event.key !== "Escape" || (!pickerTriggerRef.current?.contains?.(event.target) && !pickerBodyRef.current?.contains?.(event.target))) return;
      event.preventDefault?.();
      pickerTriggerRef.current?.focus?.();
      closePickerSmooth();
    };
    g.addEventListener("pointerdown", outside);
    g.addEventListener("keydown", escape);
    return () => {
      g.removeEventListener("pointerdown", outside);
      g.removeEventListener("keydown", escape);
    };
  }, [closePickerSmooth, pickerOpen]);

  useLayoutEffect(() => {
    const isVisible = Boolean(effectiveQuote);
    const wasVisible = prevQuoteVisibleRef.current;
    prevQuoteVisibleRef.current = isVisible;
    if (Platform.OS !== "web") return;
    if (isVisible) {
      didCollapseQuoteRef.current = false;
      quoteCollapseTokenRef.current += 1;
      if (!wasVisible) {
        animateWebRevealHeight(quoteBarRef.current, { duration: 210, translateY: 6 });
      }
    } else if (closingQuote && !didCollapseQuoteRef.current) {
      didCollapseQuoteRef.current = true;
      const token = ++quoteCollapseTokenRef.current;
      const exit = animateWebCollapseHeight(quoteBarRef.current, {
        duration: 185,
        translateY: 4,
      });
      if (!exit) {
        stopWebHeightAnimation(quoteBarRef.current);
        didCollapseQuoteRef.current = false;
        setClosingQuote(null);
      } else {
        void exit.then((finished) => {
          if (finished && mountedRef.current && quoteCollapseTokenRef.current === token) {
            didCollapseQuoteRef.current = false;
            setClosingQuote(null);
          }
        });
      }
    } else if (!isVisible && !closingQuote) {
      stopWebHeightAnimation(quoteBarRef.current);
    }
  }, [closingQuote, effectiveQuote]);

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
      const reqIncludeSystemCards = includeSystemCards;
      const isCurrent = () =>
        mountedRef.current &&
        loadGenRef.current === gen &&
        activeScopeRef.current.hostId === reqHostId &&
        activeScopeRef.current.projectKey === reqProjectKey &&
        activeScopeRef.current.includeSystemCards === reqIncludeSystemCards;

      if (appendOlder) {
        returnToTail.current = false;
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      setLoadError(null);
      const botBeforeLoad = getWatchBotAgentId(reqHostId);
      try {
        const res = await getProjectThreadRef.current({
          ...(reqProjectKey ? { projectKey: reqProjectKey } : {}),
          ...(beforeMessageId ? { beforeMessageId } : { offset: 0 }),
          limit: THREAD_PAGE,
          includeSystemCards: reqIncludeSystemCards,
        });
        if (!isCurrent()) return;
        if (!res.ok) {
          returnToTail.current = false;
          setLoadError("无法读取项目对话，请重试。");
          return;
        }
        if (appendOlder && currentBot.current && res.watchBotId !== currentBot.current) {
          returnToTail.current = false;
          setLoadError("观星 Bot 已变更，请刷新。");
          return;
        }
        currentBot.current = res.watchBotId;
        setWatchBotId(res.watchBotId);
        if (res.watchBotId && getWatchBotAgentId(reqHostId) === botBeforeLoad) {
          setWatchBotAgentId(reqHostId, res.watchBotId);
        }
        setProjects(res.projects);
        setCachedProjects(reqHostId, res.projects);
        if (res.snapshotSeq >= decisionSnapshot.current || res.snapshotSeq == null) {
          decisionSnapshot.current = res.snapshotSeq ?? -1;
          const merged = new Map(res.decisions.map(d => [d.id, d]));
          for (const [id, update] of liveDecisions.current) {
            if (update.seq <= decisionSnapshot.current) liveDecisions.current.delete(id);
            else if (!reqProjectKey || update.decision.projectKey === reqProjectKey) merged.set(id, update.decision);
            else merged.delete(id);
          }
          setDecisions([...merged.values()].filter(d => isActiveDecisionStatus(d.status) || d.status === "resolved"));
        }
        setTotalCount(res.totalCount);
        setWindowed(Boolean(res.windowed));
        setLookingBack(appendOlder);
        const nextHidden =
          typeof res.hiddenSystemCardCount === "number" ? res.hiddenSystemCardCount : 0;
        setHiddenSystemCardCount(nextHidden);
        setKnownSystemCardsScope(
          reqIncludeSystemCards || nextHidden > 0 ? `${reqHostId}|${reqProjectKey ?? ""}` : null,
        );
        setHasMore(res.hasMore);
        setNextBeforeMessageId(res.nextBeforeMessageId);
        setPartialReason(
          res.partial ? (res.partialReason || "观星 Bot 历史暂不完整，请刷新后重试") : null,
        );
        setItems(prev => threadWindow(prev, res.items, appendOlder));
      } catch (err) {
        if (isCurrent()) {
          returnToTail.current = false;
          setLoadError("无法读取项目对话，请重试。");
        }
      } finally {
        if (isCurrent()) {
          setLoading(false);
          setManualRefreshing(false);
          setLoadingMore(false);
        }
      }
    },
    [host.id, includeSystemCards, selectedProjectKey],
  );

  useLayoutEffect(() => {
    if (returnToTail.current) {
      scroll.current?.scrollToEnd?.({ animated: false });
      returnToTail.current = false;
    }
    const live = new Set(items.map(item => item.messageId));
    setExpandedCards(prev => {
      if (!Object.keys(prev).some(id => !live.has(id))) return prev;
      return Object.fromEntries(Object.entries(prev).filter(([id]) => live.has(id)));
    });
  }, [items]);

  useEffect(() => {
    activeScopeRef.current = {
      hostId: host.id,
      projectKey: selectedProjectKey,
      includeSystemCards,
    };
    loadGenRef.current += 1;
    sendGenRef.current += 1;
    setItems([]);
    setLookingBack(false);
    returnToTail.current = false;
    decisionSnapshot.current = -1;
    liveDecisions.current.clear();
    setDecisions([]);
    setTotalCount(0);
    setHiddenSystemCardCount(0);
    setHasMore(false);
    setNextBeforeMessageId(undefined);
    setPartialReason(null);
    setLoadError(null);
    setSendError(null);
    setSending(false);
    setLoadingMore(false);
    setExpandedCards({});
    setExpandedDecisions({});
    setFlashMessageId(null);
    const unsubscribe = subscribeWatchDecisions(host.id, ({ seq, decision }) => {
      if (seq <= Math.max(decisionSnapshot.current, liveDecisions.current.get(decision.id)?.seq ?? -1)) return;
      liveDecisions.current.set(decision.id, { seq, decision });
      setDecisions(prev => {
        const rest = prev.filter(d => d.id !== decision.id);
        return (!selectedProjectKey || decision.projectKey === selectedProjectKey) &&
          (isActiveDecisionStatus(decision.status) || decision.status === "resolved") ? [decision, ...rest] : rest;
      });
    });
    void loadPage(undefined, false);
    return unsubscribe;
  }, [host.id, includeSystemCards, loadPage, selectedProjectKey]);

  const showBodyLoading = loading && items.length === 0 && decisions.length === 0;
  useEffect(() => {
    setPrimaryLoadingActive("watch-project-rn", showBodyLoading);
  }, [showBodyLoading]);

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
        target: "project-screen",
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
        setSendError("发送失败，请重试。");
        return;
      }
      setDraft("");
      if (quoteRef) clearActiveQuoteDraft(reqHostId);
      toastRef.current.show("已发送给观星 Bot", { variant: "success" });
      void loadPage(undefined, false);
    } catch (err) {
      if (isCurrentSend()) {
        setSendError("发送失败，请重试。");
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
    messageRefs.current.get(messageId)?.scrollIntoView?.({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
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

  const activeDecisionCount = useMemo(
    () => decisions.filter((d) => isActiveDecisionStatus(d.status)).length,
    [decisions],
  );
  const sortedDecisions = useMemo(
    () => [
      ...decisions.filter((d) => isActiveDecisionStatus(d.status)),
      ...decisions.filter((d) => d.status === "resolved"),
    ],
    [decisions],
  );
  const showSystemToggle =
    includeSystemCards || hiddenSystemCardCount > 0 || knownSystemCardsScope === scopeKey;
  const toggleSystemCards = useCallback(() => {
    setSystemCardsEnabledScope((prev) => (prev === scopeKey ? null : scopeKey));
  }, [scopeKey]);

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
            ref={pickerTriggerRef as never}
            testID="pw-project-picker-trigger"
            aria-expanded={pickerOpen}
            aria-controls="pw-rn-project-options"
            accessibilityRole="button"
            accessibilityLabel="切换筛选项目"
            {...bindInteractive("picker-trigger")}
            onPress={togglePicker}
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
            <View
              testID={pickerOpen ? "pw-chevron-open" : "pw-chevron-closed"}
              style={styles.chevronWrap}
            >
              <Icon
                name="ChevronDown"
                size={12}
                color={theme.colors.foregroundMuted}
              />
            </View>
          </Pressable>
          <Text
            style={[styles.countText, layout.compact && { flexShrink: 0 }, { color: theme.colors.foregroundMuted }]}
            numberOfLines={1}
          >
            {windowed ? `当前 ${items.length} 条` : layout.compact
              ? `${totalCount} 条`
              : includeSystemCards
                ? `项目记录 · ${totalCount} 条`
                : `项目汇报 · ${totalCount} 条`}
          </Text>
          {activeDecisionCount > 0 ? (
            <Text style={[styles.decisionMeta, { color: theme.colors.accent }]} numberOfLines={1}>
              {`待决策 ${activeDecisionCount}`}
            </Text>
          ) : null}
        </View>

        <View style={styles.headerRight}>
          {showSystemToggle ? (
            <WatchActionMenu theme={theme} size={26} label="项目更多操作">
              {(close) => (
                <Pressable testID="pw-project-system-toggle" accessibilityRole="button"
                  aria-pressed={includeSystemCards} onPress={() => { close(); toggleSystemCards(); }}
                  style={[styles.sysToggleBtn, { borderColor: theme.colors.border }]}>
                  <Text style={[styles.sysToggleText, { color: theme.colors.foreground }]}>
                    {includeSystemCards ? "隐藏系统记录" : "显示系统记录"}
                  </Text>
                </Pressable>
              )}
            </WatchActionMenu>
          ) : null}
          <IconTooltipButton
            theme={theme}
            icon="RefreshCw"
            tooltip={lookingBack ? "回到最新记录" : "刷新项目对话"}
            testID="pw-project-refresh-btn"
            size={26}
            iconSize={13}
            disabled={loading}
            loading={manualRefreshing && !showBodyLoading && !loadingMore && !sending}
            onPress={() => {
              setManualRefreshing(true);
              returnToTail.current = lookingBack;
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
              {!layout.compact ? <Text style={[styles.backAllText, { color: theme.colors.foreground }]}>返回全部</Text> : null}
            </Pressable>
          ) : null}
        </View>
      </View>

      {pickerOpen || closingPicker ? (
        <View
          testID={pickerOpen ? "pw-rn-pt-picker-menu" : "pw-rn-pt-picker-menu-closing"}
          ref={pickerBodyRef as never}
          nativeID="pw-rn-project-options"
          aria-hidden={!pickerOpen || undefined}
          pointerEvents={pickerOpen ? undefined : "none"}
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
            aria-selected={!selectedProjectKey}
            {...bindInteractive("picker-all")}
            onPress={() => {
              closePickerSmooth();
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
                  isHovered("picker-all") || isFocused("picker-all")
                    ? theme.colors.surface2
                    : !selectedProjectKey
                      ? theme.colors.surface0
                      : "transparent",
              },
            ]}
          >
            <Text
              style={[
                styles.pickerLabel,
                {
                  color:
                    !selectedProjectKey || isHovered("picker-all") || isFocused("picker-all")
                      ? theme.colors.foreground
                      : theme.colors.foregroundMuted,
                  fontWeight: !selectedProjectKey ? "600" : isHovered("picker-all") ? "500" : "400",
                },
              ]}
            >
              全部项目
            </Text>
          </Pressable>
          {projects.map((p) => {
            const active = p.projectKey === selectedProjectKey;
            const pid = `picker:${p.projectKey}`;
            const name = resolveProjectDisplayName(p.projectKey, host.id, p.workspaceName);
            const hovered = isHovered(pid) || isFocused(pid);
            return (
              <Pressable
                key={p.projectKey}
                accessibilityRole="button"
                aria-selected={active}
                {...bindInteractive(pid)}
                onPress={() => {
                  closePickerSmooth();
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
                    backgroundColor: hovered
                      ? theme.colors.surface2
                      : active
                        ? theme.colors.surface0
                        : "transparent",
                  },
                ]}
              >
                <Text
                  style={[
                    styles.pickerLabel,
                    {
                      color:
                        active || hovered
                          ? theme.colors.foreground
                          : theme.colors.foregroundMuted,
                      fontWeight: active ? "600" : hovered ? "500" : "400",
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
                      p.openDecisions > 0 ? `待决策 ${p.openDecisions}` : "",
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

      <ScrollView ref={scroll} style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        {showBodyLoading ? (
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
        ) : !hasMore && items.length === 0 && sortedDecisions.length === 0 ? (
          <View style={styles.centerState}>
            <Icon name="Inbox" size={20} color={theme.colors.foregroundMuted} />
            <Text style={[styles.emptyTitle, { color: theme.colors.foreground }]}>
              {!includeSystemCards && hiddenSystemCardCount > 0
                ? "该项目暂无项目汇报"
                : "该项目暂无关联对话记录"}
            </Text>
            <Text style={[styles.emptyHint, { color: theme.colors.foregroundMuted }]}>
              {!includeSystemCards && hiddenSystemCardCount > 0
                ? `已隐藏 ${hiddenSystemCardCount} 条派发与回执记录；可开启「显示系统记录」查看，或在下方直接发送消息。`
                : `在下方直接向观星 Bot 发送消息，会自动归属到「${displayName}」。`}
            </Text>
            <View style={styles.stateBtnRow}>
              {!includeSystemCards && hiddenSystemCardCount > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  {...bindInteractive("empty-show-sys")}
                  onPress={toggleSystemCards}
                  style={[
                    styles.stateBtn,
                    NO_OUTLINE_WEB,
                    WEB_CURSOR_POINTER,
                    {
                      backgroundColor:
                        isHovered("empty-show-sys") || isFocused("empty-show-sys")
                          ? theme.colors.surface2
                          : theme.colors.surface1,
                      borderColor: isFocused("empty-show-sys")
                        ? theme.colors.accent
                        : isHovered("empty-show-sys")
                          ? theme.colors.foregroundMuted
                          : theme.colors.border,
                    },
                  ]}
                >
                  <Text style={[styles.stateBtnText, { color: theme.colors.foreground }]}>
                    显示系统记录
                  </Text>
                </Pressable>
              ) : null}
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
          </View>
        ) : (
          <View style={styles.messageList}>
            {partialReason || loadError ? (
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
                    {loadError || partialReason}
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
                    ref={(node) => {
                    if (node) messageRefs.current.set(item.messageId, node as never);
                    else messageRefs.current.delete(item.messageId);
                  }}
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
                        <Icon name={open ? "ChevronUp" : "ChevronDown"} size={12} color={theme.colors.foregroundMuted} />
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
                            size={26}
                            iconSize={11}
                            backgroundColor={theme.colors.surface0}
                            onPress={() => handleQuoteItem(item)}
                          />
                        </View>
                      </View>
                    </View>
                    {open ? (
                      <View
                        testID="pw-collapse-open"
                        style={[
                          styles.cardBody,
                          {
                            backgroundColor: theme.colors.surface0,
                            borderTopColor: theme.colors.border,
                          },
                        ]}
                      >
                        <WatchRichContent
                          content={summary.body}
                          theme={theme}
                          serverId={
                            item.card?.data && typeof (item.card.data as Record<string, unknown>).serverId === "string"
                              ? ((item.card.data as Record<string, unknown>).serverId as string)
                              : undefined
                          }
                          agentId={
                            item.card?.data && typeof (item.card.data as Record<string, unknown>).agentId === "string"
                              ? ((item.card.data as Record<string, unknown>).agentId as string)
                              : (item.watchBotId ?? watchBotId)
                          }
                          eventId={
                            item.card?.data && typeof (item.card.data as Record<string, unknown>).eventId === "string"
                              ? ((item.card.data as Record<string, unknown>).eventId as string)
                              : undefined
                          }
                          requireConsent={item.card?.kind === "watch-forward" || item.card?.kind === "watch-handoff"}
                          deferNonImage
                        />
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
                  ref={(node) => {
                    if (node) messageRefs.current.set(item.messageId, node as never);
                    else messageRefs.current.delete(item.messageId);
                  }}
                  testID="pw-rn-pt-row"
                  style={[
                    styles.msgItem,
                    {
                      backgroundColor: isUser ? theme.colors.surface2 : theme.colors.surface1,
                      borderColor: flashed ? theme.colors.accent : theme.colors.border,
                      position: "relative",
                    },
                  ]}
                >
                  {flashed && Platform.OS === "web" ? (
                    <View
                      testID="pw-rn-pt-row-flashing"
                      pointerEvents="none"
                      style={[StyleSheet.absoluteFill, { borderWidth: 1, borderColor: "transparent" }]}
                    />
                  ) : null}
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
                          size={26}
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

                  <WatchRichContent
                    content={item.text || item.snippetPreview}
                    agentId={item.watchBotId ?? watchBotId}
                    theme={theme}
                    deferNonImage
                  />
                </View>
              );
            })}

            {sortedDecisions.length > 0 ? (
              <View testID="pw-project-decisions" style={styles.decisionsSection}>
                {sortedDecisions.map((dec) => {
                  const isResolved = dec.status === "resolved";
                  const openDec = !isResolved || Boolean(expandedDecisions[dec.id]);
                  const decKey = `dec:${dec.id}`;
                  const tagText =
                    dec.status === "open"
                      ? "待决策"
                      : dec.status === "resolving"
                        ? "确认中"
                        : "已拍板";
                  const tagColor =
                    dec.status === "open"
                      ? theme.colors.accent
                      : dec.status === "resolving"
                        ? theme.colors.statusWarning
                        : theme.colors.statusSuccess;
                  return (
                    <View
                      key={dec.id}
                      testID="pw-project-decision-item"
                      style={[
                        styles.decisionItem,
                        {
                          backgroundColor: theme.colors.surface1,
                          borderColor: !isResolved ? theme.colors.accent : theme.colors.border,
                        },
                      ]}
                    >
                      {isResolved ? (
                        <Pressable
                          accessibilityRole="button"
                          aria-expanded={openDec}
                          {...bindInteractive(decKey)}
                          onPress={() =>
                            setExpandedDecisions((prev) => ({
                              ...prev,
                              [dec.id]: !prev[dec.id],
                            }))
                          }
                          style={[
                            styles.decisionHead,
                            NO_OUTLINE_WEB,
                            WEB_CURSOR_POINTER,
                            {
                              backgroundColor:
                                isHovered(decKey) || isFocused(decKey)
                                  ? theme.colors.surface2
                                  : "transparent",
                            },
                          ]}
                        >
                          <View style={styles.decisionHeadLeft}>
                            <Text style={[styles.cardTag, { color: tagColor }]}>{tagText}</Text>
                            <Text
                              style={[styles.decisionTitle, { color: theme.colors.foreground }]}
                              numberOfLines={1}
                            >
                              {dec.title}
                            </Text>
                          </View>
                          <View style={styles.decisionHeadRight}>
                            <Text style={[styles.msgTime, { color: theme.colors.foregroundMuted }]}>
                              {formatRelativeTime(dec.resolvedAt ?? dec.createdAt)}
                            </Text>
                            <View
                              testID={openDec ? "pw-chevron-open" : "pw-chevron-closed"}
                              style={styles.chevronWrap}
                            >
                              <Icon
                                name="ChevronDown"
                                size={12}
                                color={theme.colors.foregroundMuted}
                              />
                            </View>
                          </View>
                        </Pressable>
                      ) : (
                        <View style={styles.decisionHead}>
                          <View style={styles.decisionHeadLeft}>
                            <Text style={[styles.cardTag, { color: tagColor }]}>{tagText}</Text>
                            <Text
                              style={[styles.decisionTitle, { color: theme.colors.foreground }]}
                              numberOfLines={1}
                            >
                              {dec.title}
                            </Text>
                          </View>
                          <View style={styles.decisionHeadRight}>
                            {dec.sourceMessageId ? (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel="定位决策关联汇报"
                                {...bindInteractive(`decloc:${dec.id}`)}
                                onPress={() => triggerFlash(dec.sourceMessageId!)}
                                style={[
                                  styles.decisionLocateBtn,
                                  NO_OUTLINE_WEB,
                                  WEB_CURSOR_POINTER,
                                  {
                                    backgroundColor:
                                      isHovered(`decloc:${dec.id}`) || isFocused(`decloc:${dec.id}`)
                                        ? theme.colors.surface2
                                        : theme.colors.surface0,
                                    borderColor: isFocused(`decloc:${dec.id}`)
                                      ? theme.colors.accent
                                      : theme.colors.border,
                                  },
                                ]}
                              >
                                <Text style={[styles.decisionLocateText, { color: theme.colors.foregroundMuted }]}>
                                  定位
                                </Text>
                              </Pressable>
                            ) : null}
                            <Text style={[styles.msgTime, { color: theme.colors.foregroundMuted }]}>
                              {formatRelativeTime(dec.createdAt)}
                            </Text>
                          </View>
                        </View>
                      )}
                      {openDec ? (
                        <View
                          testID="pw-collapse-open"
                          style={[
                            styles.decisionBody,
                            {
                              backgroundColor: theme.colors.surface0,
                              borderTopColor: theme.colors.border,
                            },
                          ]}
                        >
                          <Text style={[styles.decisionPrompt, { color: theme.colors.foregroundMuted }]}>
                            {dec.prompt}
                          </Text>
                          {dec.status === "resolving" && dec.answerIntent?.text ? (
                            <Text style={[styles.decisionNote, { color: theme.colors.foreground }]}>
                              {`已提交：${dec.answerIntent.text}`}
                            </Text>
                          ) : dec.status === "open" && dec.options.length > 0 ? (
                            <View style={styles.decisionOptsRow}>
                              {dec.options.map((opt) => (
                                <View
                                  key={opt.id}
                                  style={[
                                    styles.decisionOptChip,
                                    {
                                      backgroundColor: theme.colors.surface1,
                                      borderColor: opt.recommended
                                        ? theme.colors.accent
                                        : theme.colors.border,
                                    },
                                  ]}
                                >
                                  <Text
                                    style={[
                                      styles.decisionOptText,
                                      {
                                        color: opt.recommended
                                          ? theme.colors.accent
                                          : theme.colors.foreground,
                                      },
                                    ]}
                                  >
                                    {opt.recommended ? `${opt.label}（推荐）` : opt.label}
                                  </Text>
                                </View>
                              ))}
                            </View>
                          ) : isResolved && dec.resolutionNote?.trim() ? (
                            <Text style={[styles.decisionNote, { color: theme.colors.foreground }]}>
                              {`结论：${dec.resolutionNote.trim()}`}
                            </Text>
                          ) : null}
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            ) : null}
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
        <View
          ref={quoteBarRef as never}
          testID={
            effectiveQuote
              ? "pw-quote-bar"
              : closingQuote
                ? "pw-quote-bar-closing"
                : "pw-collapse-closed"
          }
          aria-hidden={!effectiveQuote || undefined}
          pointerEvents={effectiveQuote ? undefined : "none"}
          style={
            effectiveQuote || closingQuote
              ? [
                  styles.quotePreviewRow,
                  {
                    backgroundColor: theme.colors.surface0,
                    borderColor: theme.colors.border,
                  },
                ]
              : styles.closedShell
          }
        >
          {effectiveQuote || closingQuote ? (
            <View style={styles.quotePreviewInner}>
              <View
                key={effectiveQuote?.quoteRef.refId ?? closingQuote?.key ?? "closing"}
                testID="pw-quote-bar-content"
                style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}
              >
                <Icon name="Quote" size={11} color={theme.colors.accent} />
                <Text
                  style={[styles.quotePreviewText, { color: theme.colors.foregroundMuted }]}
                  numberOfLines={1}
                >
                  {effectiveQuote ? effectiveQuote.quoteRef.snippet : closingQuote?.snippet}
                </Text>
              </View>
              <IconTooltipButton
                theme={theme}
                icon="X"
                tooltip="取消引用"
                placement="top"
                size={26}
                iconSize={11}
                backgroundColor={theme.colors.surface1}
                onPress={() => {
                  if (!effectiveQuote) return;
                  const snippet = effectiveQuote.quoteRef.snippet;
                  const key = effectiveQuote.quoteRef.refId;
                  clearActiveQuoteDraft(host.id);
                  if (Platform.OS === "web" && !prefersReducedMotion()) {
                    didCollapseQuoteRef.current = false;
                    setClosingQuote({ key, snippet });
                  } else {
                    setClosingQuote(null);
                  }
                }}
              />
            </View>
          ) : null}
        </View>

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
                ? `在「${displayName}」视图下向观星 Bot 发送消息…`
                : "向观星 Bot 发送消息…"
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
    zIndex: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    height: 38,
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
    maxWidth: 180,
    minWidth: 0,
    flexShrink: 1,
  },
  projectTriggerText: {
    fontSize: 12,
    fontWeight: "600",
    flexShrink: 1,
  },
  countText: {
    fontSize: 11.5,
    fontVariant: ["tabular-nums"],
    flexShrink: 1,
  },
  decisionMeta: {
    fontSize: 11.5,
    fontWeight: "600",
    flexShrink: 0,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  sysToggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    height: 26,
    paddingHorizontal: 8,
    borderWidth: 1,
    flexShrink: 0,
  },
  sysToggleText: {
    fontSize: 11.5,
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
  chevronWrap: {
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  pickerMenu: {
    position: "absolute",
    top: 38,
    right: 0,
    left: 0,
    maxHeight: 300,
    zIndex: 10,
    overflow: "scroll",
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
    width: "100%",
    maxWidth: 280,
    gap: 8,
    marginTop: 4,
  },
  stateBtn: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    alignItems: "center",
    justifyContent: "center",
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
  decisionsSection: {
    gap: 6,
    minWidth: 0,
  },
  decisionItem: {
    borderWidth: 1,
    minWidth: 0,
  },
  decisionHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  decisionHeadLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  decisionTitle: {
    fontSize: 12,
    fontWeight: "600",
    flexShrink: 1,
  },
  decisionHeadRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  decisionLocateBtn: {
    borderWidth: 1,
    paddingHorizontal: 6,
    height: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  decisionLocateText: {
    fontSize: 11,
    fontWeight: "500",
  },
  decisionBody: {
    borderTopWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 5,
  },
  decisionPrompt: {
    fontSize: 12,
    lineHeight: 17,
  },
  decisionNote: {
    fontSize: 11.5,
    lineHeight: 16,
  },
  decisionOptsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 5,
  },
  decisionOptChip: {
    borderWidth: 1,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  decisionOptText: {
    fontSize: 11,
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
  closedShell: {
    display: "none",
    minWidth: 0,
    maxWidth: "100%",
  },
  quotePreviewRow: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    paddingLeft: 8,
    paddingRight: 4,
    height: 30,
  },
  quotePreviewInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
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
