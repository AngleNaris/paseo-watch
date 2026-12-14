import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
import type { WatchDecisionRecord } from "../shared/contracts";
import { IconTooltipButton } from "./IconTooltipButton";
import { resolveProjectDisplayName } from "./watchCollabBus";
import {
  animateWebCollapseHeight,
  animateWebHeightDelta,
  animateWebRevealHeight,
  measureWebHeight,
  prefersReducedMotion,
  stopWebHeightAnimation,
} from "./watchMotion";
import { extractErrorMessage, formatRelativeTime } from "./watchTypes";
import { ensureWatchCardStyles } from "./web";

const NO_OUTLINE_WEB =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0, boxShadow: "none" } as unknown as ViewStyle)
    : undefined;

const WEB_CURSOR_POINTER =
  Platform.OS === "web" ? ({ cursor: "pointer" } as unknown as ViewStyle) : undefined;

const WEB_CURSOR_DEFAULT =
  Platform.OS === "web" ? ({ cursor: "default" } as unknown as ViewStyle) : undefined;

export interface WatchDecisionAnswerPayload {
  optionId?: string;
  replyText?: string;
}

export interface WatchDecisionCardProps {
  decision: WatchDecisionRecord;
  hostId: string;
  hostLabel?: string | null;
  theme: PluginTheme;
  compact: boolean;
  exiting?: boolean;
  onAnswer: (
    decision: WatchDecisionRecord,
    payload: WatchDecisionAnswerPayload,
  ) => Promise<void>;
  onDismiss: (decision: WatchDecisionRecord) => Promise<void>;
  onLocateSource?: (decision: WatchDecisionRecord) => void;
}

export const WatchDecisionCard = memo(function WatchDecisionCard({
  decision,
  hostId,
  hostLabel,
  theme,
  compact,
  exiting = false,
  onAnswer,
  onDismiss,
  onLocateSource,
}: WatchDecisionCardProps) {
  const hasOptions = decision.options.length > 0;
  const isResolving = decision.status === "resolving";
  const lockedOptionId = isResolving ? (decision.answerIntent?.optionId ?? null) : null;
  const lockedReplyText = isResolving ? (decision.answerIntent?.replyText?.trim() || null) : null;

  const [replyExpanded, setReplyExpanded] = useState(!hasOptions);
  const [closingReplyPanel, setClosingReplyPanel] = useState(false);
  const [selectedOptionId, setSelectedOptionId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const [inputFocused, setInputFocused] = useState(false);
  const [promptExpanded, setPromptExpanded] = useState(false);
  const [hoveredControl, setHoveredControl] = useState<string | null>(null);
  const [focusedControl, setFocusedControl] = useState<string | null>(null);
  const [submittingOptionId, setSubmittingOptionId] = useState<string | null>(null);
  const [submittingReply, setSubmittingReply] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const cardRef = useRef<unknown>(null);
  const pendingCardPrevHeightRef = useRef<number>(0);
  const replyPanelRef = useRef<unknown>(null);
  const replyInputRef = useRef<unknown>(null);
  const expandReplyRef = useRef<{ focus?(): void } | null>(null);
  const restoreReplyFocus = useRef(false);
  const prevReplyExpandedRef = useRef(replyExpanded);
  const shouldRevealPanelRef = useRef(false);
  const didCollapsePanelRef = useRef(false);
  const replyCollapseTokenRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    if (Platform.OS === "web") ensureWatchCardStyles(theme.colors);
    return () => {
      mountedRef.current = false;
      replyCollapseTokenRef.current += 1;
      stopWebHeightAnimation(replyPanelRef.current);
      stopWebHeightAnimation(cardRef.current);
    };
  }, []);

  useEffect(() => {
    if (!hasOptions) {
      didCollapsePanelRef.current = false;
      setClosingReplyPanel(false);
      setReplyExpanded(true);
    }
  }, [hasOptions]);

  // Smooth exact-height reveal when the reply composer opens, smooth collapse when closing,
  // and smooth in-place card height transition whenever option check / prompt toggle alters height.
  useLayoutEffect(() => {
    if (Platform.OS !== "web") return;
    if (shouldRevealPanelRef.current && replyExpanded && !isResolving) {
      shouldRevealPanelRef.current = false;
      didCollapsePanelRef.current = false;
      replyCollapseTokenRef.current += 1;
      animateWebRevealHeight(replyPanelRef.current, {
        duration: 220,
        translateY: -6,
        fromHeight: hasOptions ? 30 : 0,
      });
    } else if (closingReplyPanel && !replyExpanded && !isResolving && !didCollapsePanelRef.current) {
      didCollapsePanelRef.current = true;
      const token = ++replyCollapseTokenRef.current;
      const exit = animateWebCollapseHeight(replyPanelRef.current, {
        duration: 185,
        translateY: -4,
        targetHeight: hasOptions ? 30 : 0,
      });
      if (!exit) {
        stopWebHeightAnimation(replyPanelRef.current);
        didCollapsePanelRef.current = false;
        setClosingReplyPanel(false);
      } else {
        void exit.then((finished) => {
          if (finished && mountedRef.current && replyCollapseTokenRef.current === token) {
            didCollapsePanelRef.current = false;
            setClosingReplyPanel(false);
          }
        });
      }
    } else if (!replyExpanded && !closingReplyPanel) {
      stopWebHeightAnimation(replyPanelRef.current);
    }
  }, [closingReplyPanel, hasOptions, isResolving, replyExpanded]);

  useLayoutEffect(() => {
    if (Platform.OS !== "web") return;
    const prevH = pendingCardPrevHeightRef.current;
    if (prevH > 0) {
      pendingCardPrevHeightRef.current = 0;
      animateWebHeightDelta(cardRef.current, prevH, { duration: 210 });
    }
  }, [closingReplyPanel, promptExpanded, replyExpanded, selectedOptionId]);

  // Auto-scroll and focus the reply textarea whenever the user explicitly expands the reply composer.
  useEffect(() => {
    const wasExpanded = prevReplyExpandedRef.current;
    prevReplyExpandedRef.current = replyExpanded;
    if (isResolving || !replyExpanded || wasExpanded) return;

    let cancelled = false;
    const focusInput = () => {
      if (cancelled || !mountedRef.current) return;
      const panelEl = replyPanelRef.current as {
        scrollIntoView?: (opts: { block?: string; behavior?: string }) => void;
        querySelector?: (sel: string) => {
          focus?: (opts?: { preventScroll?: boolean }) => void;
          value?: string;
          setSelectionRange?: (start: number, end: number) => void;
        } | null;
      } | null;
      const inputEl = replyInputRef.current as {
        focus?: (opts?: { preventScroll?: boolean }) => void;
        value?: string;
        setSelectionRange?: (start: number, end: number) => void;
      } | null;

      if (Platform.OS === "web") {
        try {
          panelEl?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
        } catch {
          // Ignore scroll fallback errors on older webviews.
        }
      }

      const target =
        typeof inputEl?.focus === "function"
          ? inputEl
          : panelEl?.querySelector?.("textarea,input") ?? null;
      if (target && typeof target.focus === "function") {
        try {
          target.focus({ preventScroll: true });
        } catch {
          target.focus();
        }
        if (typeof target.setSelectionRange === "function" && typeof target.value === "string") {
          const len = target.value.length;
          target.setSelectionRange(len, len);
        }
      }
    };

    const timer = setTimeout(focusInput, 24);
    const raf =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(() => focusInput())
        : 0;
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (raf && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(raf);
      }
    };
  }, [isResolving, replyExpanded]);

  const projectName = resolveProjectDisplayName(
    decision.projectKey,
    hostId,
    decision.workspaceName,
  );
  const isLongPrompt =
    decision.prompt.length > 130 || decision.prompt.split(/\r?\n/).length > 3;
  const relativeTime = formatRelativeTime(decision.createdAt);
  const busy = exiting || isResolving || submittingReply || Boolean(submittingOptionId) || dismissing;

  const submitAnswer = useCallback(
    async (payload: WatchDecisionAnswerPayload, optionIdForSpinner?: string) => {
      if (inFlightRef.current || isResolving) return;
      inFlightRef.current = true;
      setErrorText(null);
      if (optionIdForSpinner) {
        setSubmittingOptionId(optionIdForSpinner);
      } else {
        setSubmittingReply(true);
      }
      try {
        await onAnswer(decision, payload);
      } catch (err) {
        if (mountedRef.current) {
          setErrorText(extractErrorMessage(err, "提交决策回复失败，请重试"));
        }
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current) {
          setSubmittingOptionId(null);
          setSubmittingReply(false);
        }
      }
    },
    [decision, isResolving, onAnswer],
  );

  const handleOptionPress = useCallback(
    (optionId: string) => {
      if (busy || isResolving) return;
      setErrorText(null);
      if (replyExpanded) {
        pendingCardPrevHeightRef.current = measureWebHeight(cardRef.current);
        setSelectedOptionId((prev) => (prev === optionId ? null : optionId));
        return;
      }
      void submitAnswer({ optionId }, optionId);
    },
    [busy, isResolving, replyExpanded, submitAnswer],
  );

  const handleExpandReply = useCallback(() => {
    replyCollapseTokenRef.current += 1;
    didCollapsePanelRef.current = false;
    setClosingReplyPanel(false);
    shouldRevealPanelRef.current = true;
    setReplyExpanded(true);
  }, []);

  const handleCollapseReply = useCallback(() => {
    restoreReplyFocus.current = true;
    setSelectedOptionId(null);
    setErrorText(null);
    if (Platform.OS === "web" && !prefersReducedMotion()) {
      didCollapsePanelRef.current = false;
      setClosingReplyPanel(true);
      setReplyExpanded(false);
      return;
    }
    setReplyExpanded(false);
  }, []);

  useLayoutEffect(() => {
    if (!replyExpanded && !closingReplyPanel && restoreReplyFocus.current) {
      restoreReplyFocus.current = false;
      expandReplyRef.current?.focus?.();
    }
  }, [closingReplyPanel, replyExpanded]);

  useEffect(() => {
    if (!hasOptions || !replyExpanded || isResolving || Platform.OS !== "web") return;
    const g = globalThis as unknown as { addEventListener(type: string, fn: (ev: {key?: string; target?: unknown; preventDefault?(): void}) => void): void; removeEventListener: (type: string, fn: (ev: {key?: string; target?: unknown; preventDefault?(): void}) => void) => void };
    const escape = (ev: { key?: string; target?: unknown; preventDefault?(): void }) => {
      const panel = replyPanelRef.current as { contains?(target: unknown): boolean } | null;
      if (ev.key !== "Escape" || !panel?.contains?.(ev.target)) return;
      ev.preventDefault?.();
      handleCollapseReply();
    };
    g.addEventListener("keydown", escape);
    return () => g.removeEventListener("keydown", escape);
  }, [handleCollapseReply, hasOptions, isResolving, replyExpanded]);

  const handleSendReply = useCallback(() => {
    if (busy || isResolving) return;
    const trimmed = replyDraft.trim();
    if (!selectedOptionId && !trimmed) return;
    void submitAnswer({
      ...(selectedOptionId ? { optionId: selectedOptionId } : {}),
      ...(trimmed ? { replyText: trimmed } : {}),
    });
  }, [busy, isResolving, replyDraft, selectedOptionId, submitAnswer]);

  const handleDismiss = useCallback(async () => {
    if (inFlightRef.current || isResolving) return;
    inFlightRef.current = true;
    setDismissing(true);
    setErrorText(null);
    try {
      await onDismiss(decision);
    } catch (err) {
      if (mountedRef.current) {
        setErrorText(extractErrorMessage(err, "关闭决策失败，请重试"));
      }
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setDismissing(false);
      }
    }
  }, [decision, isResolving, onDismiss]);

  const canSendExpanded = Boolean(selectedOptionId || replyDraft.trim()) && !busy;
  const hasTopLeftMeta = Boolean(isResolving || hostLabel || projectName);
  const promptToggleHovered = hoveredControl === "prompt-toggle";
  const promptToggleFocused = focusedControl === "prompt-toggle";
  const expandReplyHovered = hoveredControl === "expand-reply";
  const expandReplyFocused = focusedControl === "expand-reply";
  const collapseReplyHovered = hoveredControl === "collapse-reply";
  const collapseReplyFocused = focusedControl === "collapse-reply";
  const sendReplyHovered = hoveredControl === "send-reply";
  const sendReplyFocused = focusedControl === "send-reply";

  return (
    <View
      ref={cardRef as never}
      testID="pw-decision-card"
      pointerEvents={exiting ? "none" : undefined}
      style={[
        styles.card,
        {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
          paddingHorizontal: compact ? 10 : 12,
          paddingVertical: compact ? 9 : 10,
        },
      ]}
    >
      <View style={styles.topRow}>
        <View style={styles.metaLeft}>
          {isResolving ? (
            <View testID="pw-decision-resolving-badge" style={styles.resolvingBadge}>
              <ActivityIndicator size="small" color={theme.colors.accent} />
              <Text style={[styles.badgeText, { color: theme.colors.accent }]} numberOfLines={1}>
                确认中
              </Text>
            </View>
          ) : null}

          {hostLabel ? (
            <View style={styles.originPair}>
              <Icon name="Server" size={11} color={theme.colors.foregroundMuted} />
              <Text
                style={[styles.projectTagText, { color: theme.colors.foregroundMuted }]}
                numberOfLines={1}
              >
                {hostLabel}
              </Text>
            </View>
          ) : null}

          {hostLabel && projectName ? (
            <Text style={[styles.originSep, { color: theme.colors.foregroundMuted }]}>/</Text>
          ) : null}

          {projectName ? (
            <View style={styles.originPair}>
              <Icon name="Folder" size={11} color={theme.colors.foregroundMuted} />
              <Text
                style={[styles.projectTagText, { color: theme.colors.foregroundMuted }]}
                numberOfLines={1}
              >
                {projectName}
              </Text>
            </View>
          ) : null}

          {!hasTopLeftMeta ? (
            <Text style={[styles.projectTagText, { color: theme.colors.foregroundMuted }]}>
              观星 Bot
            </Text>
          ) : null}
        </View>

        <View testID="pw-decision-meta-right" style={styles.metaRight}>
          {relativeTime ? (
            <Text
              testID="pw-decision-time"
              style={[styles.timeText, { color: theme.colors.foregroundMuted }]}
            >
              {relativeTime}
            </Text>
          ) : null}
          <View testID="pw-decision-actions" style={styles.hoverActions}>
            {decision.sourceMessageId && onLocateSource ? (
              <IconTooltipButton
                theme={theme}
                icon="CornerUpLeft"
                tooltip="定位原消息"
                testID="pw-decision-locate-btn"
                size={24}
                iconSize={13}
                backgroundColor={theme.colors.surface0}
                disabled={dismissing}
                onPress={() => onLocateSource(decision)}
              />
            ) : null}
            <IconTooltipButton
              theme={theme}
              icon="X"
              tooltip={isResolving ? "确认中，暂不可忽略" : "关闭决策"}
              testID="pw-decision-dismiss-btn"
              size={24}
              iconSize={13}
              backgroundColor={theme.colors.surface0}
              disabled={busy}
              loading={dismissing}
              onPress={() => {
                void handleDismiss();
              }}
            />
          </View>
        </View>
      </View>

      <Text style={[styles.title, { color: theme.colors.foreground }]}>
        {decision.title}
      </Text>

      {isLongPrompt && !promptExpanded ? (
        <View style={styles.promptWrap}>
          <Text
            style={[styles.prompt, { color: theme.colors.foregroundMuted }]}
            numberOfLines={3}
          >
            {decision.prompt}
          </Text>
          <Pressable
            testID="pw-decision-prompt-toggle"
            accessibilityRole="button"
            accessibilityLabel="展开完整决策说明"
            onHoverIn={() => setHoveredControl("prompt-toggle")}
            onHoverOut={() => setHoveredControl((prev) => (prev === "prompt-toggle" ? null : prev))}
            onFocus={() => setFocusedControl("prompt-toggle")}
            onBlur={() => setFocusedControl((prev) => (prev === "prompt-toggle" ? null : prev))}
            onPress={() => {
              pendingCardPrevHeightRef.current = measureWebHeight(cardRef.current);
              setPromptExpanded(true);
            }}
            style={[
              styles.expandLink,
              NO_OUTLINE_WEB,
              WEB_CURSOR_POINTER,
              {
                backgroundColor:
                  promptToggleHovered || promptToggleFocused
                    ? theme.colors.surface2
                    : "transparent",
                borderColor: promptToggleFocused ? theme.colors.accent : "transparent",
              },
            ]}
          >
            <Text
              style={[
                styles.expandLinkText,
                {
                  color:
                    promptToggleHovered || promptToggleFocused
                      ? theme.colors.foreground
                      : theme.colors.accent,
                },
              ]}
            >
              展开全文
            </Text>
          </Pressable>
        </View>
      ) : (
        <View
          testID={isLongPrompt ? "pw-collapse-open" : undefined}
          style={styles.promptWrap}
        >
          <Text style={[styles.prompt, { color: theme.colors.foregroundMuted }]}>
            {decision.prompt}
          </Text>
          {isLongPrompt ? (
            <Pressable
              testID="pw-decision-prompt-toggle"
              accessibilityRole="button"
              accessibilityLabel="收起决策说明"
              onHoverIn={() => setHoveredControl("prompt-toggle")}
              onHoverOut={() => setHoveredControl((prev) => (prev === "prompt-toggle" ? null : prev))}
              onFocus={() => setFocusedControl("prompt-toggle")}
              onBlur={() => setFocusedControl((prev) => (prev === "prompt-toggle" ? null : prev))}
              onPress={() => {
                pendingCardPrevHeightRef.current = measureWebHeight(cardRef.current);
                setPromptExpanded(false);
              }}
              style={[
                styles.expandLink,
                NO_OUTLINE_WEB,
                WEB_CURSOR_POINTER,
                {
                  backgroundColor:
                    promptToggleHovered || promptToggleFocused
                      ? theme.colors.surface2
                      : "transparent",
                  borderColor: promptToggleFocused ? theme.colors.accent : "transparent",
                },
              ]}
            >
              <Text
                style={[
                  styles.expandLinkText,
                  {
                    color:
                      promptToggleHovered || promptToggleFocused
                        ? theme.colors.foreground
                        : theme.colors.foregroundMuted,
                  },
                ]}
              >
                收起
              </Text>
            </Pressable>
          ) : null}
        </View>
      )}

      {hasOptions ? (
        <View style={styles.optionsList}>
          {decision.options.map((opt) => {
            const optKey = `opt:${opt.id}`;
            const isLockedOption = isResolving && lockedOptionId === opt.id;
            const isSelected = isLockedOption || (replyExpanded && selectedOptionId === opt.id);
            const isSubmitting = submittingOptionId === opt.id;
            const isOptHovered = !busy && hoveredControl === optKey;
            const isOptFocused = !busy && focusedControl === optKey;
            const showActHint = !replyExpanded && !busy && (isOptHovered || isOptFocused);
            const optBorderColor = isOptFocused
              ? isSelected || opt.recommended
                ? theme.colors.foreground
                : theme.colors.accent
              : isSelected || opt.recommended || isOptHovered
                ? theme.colors.accent
                : theme.colors.border;
            const optBgColor =
              isSelected || isOptHovered || isOptFocused
                ? theme.colors.surface2
                : theme.colors.surface0;
            const rightCueText = isLockedOption
              ? "确认中"
              : replyExpanded && isSelected
                ? "已选"
                : showActHint
                  ? opt.recommended
                    ? "推荐 · 拍板"
                    : "拍板"
                  : opt.recommended
                    ? "推荐"
                    : null;
            return (
              <Pressable
                key={opt.id}
                testID={`pw-decision-option-${opt.id}`}
                accessibilityRole="button"
                accessibilityLabel={
                  isResolving
                    ? isLockedOption
                      ? `已选定确认中：${opt.label}`
                      : `确认中已锁定：${opt.label}`
                    : replyExpanded
                      ? `${isSelected ? "取消选择" : "选择"}：${opt.label}`
                      : `确认选项：${opt.label}`
                }
                disabled={busy}
                onHoverIn={() => setHoveredControl(optKey)}
                onHoverOut={() => setHoveredControl((prev) => (prev === optKey ? null : prev))}
                onFocus={() => setFocusedControl(optKey)}
                onBlur={() => setFocusedControl((prev) => (prev === optKey ? null : prev))}
                onPress={() => handleOptionPress(opt.id)}
                style={({ pressed }) => [
                  styles.optionBtn,
                  NO_OUTLINE_WEB,
                  busy ? WEB_CURSOR_DEFAULT : WEB_CURSOR_POINTER,
                  {
                    backgroundColor: optBgColor,
                    borderColor: optBorderColor,
                    opacity:
                      busy && !isSubmitting && !isLockedOption
                        ? 0.45
                        : pressed && !busy
                          ? 0.78
                          : 1,
                  },
                ]}
              >
                <View style={styles.optionLeft}>
                  {isSubmitting ? (
                    <View style={styles.checkPopSlot}>
                      <ActivityIndicator size="small" color={theme.colors.accent} />
                    </View>
                  ) : Platform.OS === "web" ? (
                    <View
                      testID={isSelected || isLockedOption ? "pw-check-slot-on" : "pw-check-slot-off"}
                      aria-hidden={!(isSelected || isLockedOption)}
                      style={styles.checkSlideSlot}
                    >
                      <Icon name="Check" size={13} color={theme.colors.accent} />
                    </View>
                  ) : isSelected || isLockedOption ? (
                    <View testID="pw-check-pop" style={styles.checkPopSlot}>
                      <Icon name="Check" size={13} color={theme.colors.accent} />
                    </View>
                  ) : null}
                  <Text
                    style={[
                      styles.optionLabel,
                      {
                        color: theme.colors.foreground,
                        fontWeight: isSelected || opt.recommended ? "600" : "500",
                      },
                    ]}
                    numberOfLines={2}
                  >
                    {opt.label}
                  </Text>
                </View>
                {rightCueText ? (
                  <View testID={replyExpanded && isSelected ? "pw-decision-cue-badge" : undefined}>
                    <Text
                      style={[
                        styles.recommendedText,
                        {
                          color:
                            isLockedOption || isSelected || opt.recommended
                              ? theme.colors.accent
                              : theme.colors.foregroundMuted,
                        },
                      ]}
                    >
                      {rightCueText}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {isResolving && lockedReplyText ? (
        <View
          testID="pw-decision-locked-reply"
          style={[
            styles.lockedReplyBox,
            {
              backgroundColor: theme.colors.surface0,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Text style={[styles.lockedReplyLabel, { color: theme.colors.foregroundMuted }]}>
            已提交补充回复（确认中）：
          </Text>
          <Text style={[styles.lockedReplyText, { color: theme.colors.foreground }]}>
            {lockedReplyText}
          </Text>
        </View>
      ) : null}

      {!isResolving && hasOptions && !replyExpanded && !closingReplyPanel ? (
        <View testID="pw-decision-footer-row" style={styles.footerRow}>
          <Pressable
            testID="pw-decision-expand-reply"
              ref={expandReplyRef as never}
              aria-expanded={false}
            accessibilityRole="button"
            accessibilityLabel="展开输入决策回复"
            disabled={busy}
            onHoverIn={() => setHoveredControl("expand-reply")}
            onHoverOut={() => setHoveredControl((prev) => (prev === "expand-reply" ? null : prev))}
            onFocus={() => setFocusedControl("expand-reply")}
            onBlur={() => setFocusedControl((prev) => (prev === "expand-reply" ? null : prev))}
            onPress={handleExpandReply}
            style={({ pressed }) => [
              styles.replyToggleBtn,
              NO_OUTLINE_WEB,
              busy ? WEB_CURSOR_DEFAULT : WEB_CURSOR_POINTER,
              {
                backgroundColor:
                  !busy && (expandReplyHovered || expandReplyFocused)
                    ? theme.colors.surface2
                    : theme.colors.surface0,
                borderColor:
                  !busy && expandReplyFocused
                    ? theme.colors.accent
                    : !busy && expandReplyHovered
                      ? theme.colors.foregroundMuted
                      : theme.colors.border,
                opacity: busy ? 0.55 : pressed ? 0.78 : 1,
              },
            ]}
          >
            <Icon
              name="CornerDownLeft"
              size={12}
              color={
                !busy && (expandReplyHovered || expandReplyFocused)
                  ? theme.colors.foreground
                  : theme.colors.foregroundMuted
              }
            />
            <Text
              style={[
                styles.replyToggleText,
                {
                  color:
                    !busy && (expandReplyHovered || expandReplyFocused)
                      ? theme.colors.foreground
                      : theme.colors.foregroundMuted,
                },
              ]}
              numberOfLines={1}
            >
              输入回复
            </Text>
          </Pressable>
        </View>
      ) : null}

      {!isResolving ? (
        <View
          ref={replyPanelRef as never}
          testID={
            replyExpanded
              ? "pw-decision-reply-panel"
              : closingReplyPanel
                ? "pw-decision-reply-panel-closing"
                : "pw-decision-reply-panel-closed"
          }
          aria-hidden={!replyExpanded || undefined}
          pointerEvents={replyExpanded ? undefined : "none"}
          style={replyExpanded || closingReplyPanel ? styles.replyPanelOuter : styles.replyPanelClosed}
        >
          {replyExpanded || closingReplyPanel ? (
          <View testID="pw-decision-reply-panel-inner" style={styles.replyPanelInner}>
            <View style={styles.replyComposer}>
              <TextInput
                ref={replyInputRef as never}
                testID="pw-decision-reply-input"
                value={replyDraft}
                onChangeText={setReplyDraft}
                onFocus={() => setInputFocused(true)}
                onBlur={() => setInputFocused(false)}
                multiline
                placeholder={
                  selectedOptionId
                    ? "补充说明（将与已选选项一并发送给观星 Bot）…"
                    : "直接输入决策答复（发送后引用原提问并关闭决策）…"
                }
                placeholderTextColor={theme.colors.foregroundMuted}
                textAlignVertical="top"
                editable={!busy}
                style={[
                  styles.replyInput,
                  NO_OUTLINE_WEB,
                  {
                    color: theme.colors.foreground,
                    backgroundColor: theme.colors.surface0,
                    borderColor: inputFocused ? theme.colors.accent : theme.colors.border,
                  },
                ]}
              />
              <View testID="pw-decision-reply-actions" style={styles.replyActions}>
                {hasOptions ? (
                  <Pressable
                    testID="pw-decision-collapse-reply"
                aria-expanded={true}
                    accessibilityRole="button"
                    accessibilityLabel="收起回复输入框"
                    disabled={busy}
                    onHoverIn={() => setHoveredControl("collapse-reply")}
                    onHoverOut={() =>
                      setHoveredControl((prev) => (prev === "collapse-reply" ? null : prev))
                    }
                    onFocus={() => setFocusedControl("collapse-reply")}
                    onBlur={() =>
                      setFocusedControl((prev) => (prev === "collapse-reply" ? null : prev))
                    }
                    onPress={handleCollapseReply}
                    style={({ pressed }) => [
                      styles.replyActionBtn,
                      NO_OUTLINE_WEB,
                      busy ? WEB_CURSOR_DEFAULT : WEB_CURSOR_POINTER,
                      {
                        backgroundColor:
                          !busy && (collapseReplyHovered || collapseReplyFocused)
                            ? theme.colors.surface2
                            : theme.colors.surface0,
                        borderColor:
                          !busy && collapseReplyFocused
                            ? theme.colors.accent
                            : !busy && collapseReplyHovered
                              ? theme.colors.foregroundMuted
                              : theme.colors.border,
                        opacity: busy ? 0.5 : pressed ? 0.78 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.replyActionText,
                        {
                          color:
                            !busy && (collapseReplyHovered || collapseReplyFocused)
                              ? theme.colors.foreground
                              : theme.colors.foregroundMuted,
                        },
                      ]}
                      numberOfLines={1}
                    >
                      收起
                    </Text>
                  </Pressable>
                ) : null}
                <Pressable
                  testID="pw-decision-send-btn"
                  accessibilityRole="button"
                  accessibilityLabel="发送决策回复"
                  disabled={!canSendExpanded}
                  onHoverIn={() => setHoveredControl("send-reply")}
                  onHoverOut={() =>
                    setHoveredControl((prev) => (prev === "send-reply" ? null : prev))
                  }
                  onFocus={() => setFocusedControl("send-reply")}
                  onBlur={() =>
                    setFocusedControl((prev) => (prev === "send-reply" ? null : prev))
                  }
                  onPress={handleSendReply}
                  style={({ pressed }) => [
                    styles.replyActionBtn,
                    NO_OUTLINE_WEB,
                    !canSendExpanded ? WEB_CURSOR_DEFAULT : WEB_CURSOR_POINTER,
                    {
                      backgroundColor: canSendExpanded
                        ? theme.colors.accent
                        : theme.colors.surface2,
                      borderColor: canSendExpanded
                        ? sendReplyFocused
                          ? theme.colors.foreground
                          : theme.colors.accent
                        : sendReplyFocused
                          ? theme.colors.accent
                          : theme.colors.border,
                      opacity: !canSendExpanded
                        ? 0.55
                        : pressed
                          ? 0.8
                          : sendReplyHovered
                            ? 0.92
                            : 1,
                    },
                  ]}
                >
                  {submittingReply ? (
                    <ActivityIndicator size="small" color={theme.colors.accentForeground} />
                  ) : (
                    <Icon
                      name="Send"
                      size={12}
                      color={
                        canSendExpanded
                          ? theme.colors.accentForeground
                          : theme.colors.foregroundMuted
                      }
                    />
                  )}
                  <Text
                    style={[
                      styles.replyActionText,
                      {
                        color: canSendExpanded
                          ? theme.colors.accentForeground
                          : theme.colors.foregroundMuted,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {selectedOptionId && replyDraft.trim() ? "发送选项和回复" : "发送决策"}
                  </Text>
                </Pressable>
              </View>
            </View>
          </View>
          ) : null}
        </View>
      ) : null}

      {errorText ? (
        <Text
          testID="pw-decision-error"
          style={[styles.errorText, { color: theme.colors.statusDanger }]}
        >
          {errorText}
        </Text>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    gap: 7,
    minWidth: 0,
    maxWidth: "100%",
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    minWidth: 0,
    minHeight: 22,
  },
  metaLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flex: 1,
    minWidth: 0,
    flexWrap: "wrap",
  },
  resolvingBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
    marginRight: 2,
  },
  badgeText: {
    fontSize: 11.5,
    fontWeight: "600",
    lineHeight: 16,
  },
  originPair: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 1,
    minWidth: 0,
  },
  originSep: {
    fontSize: 11,
    lineHeight: 16,
    opacity: 0.45,
    flexShrink: 0,
  },
  projectTagText: {
    fontSize: 11.5,
    lineHeight: 16,
    flexShrink: 1,
    minWidth: 0,
  },
  metaRight: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    minHeight: 24,
    gap: 6,
    flexShrink: 0,
  },
  timeText: {
    fontSize: 11,
    lineHeight: 16,
    fontVariant: ["tabular-nums"],
  },
  hoverActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  title: {
    fontSize: 13.5,
    fontWeight: "600",
    lineHeight: 19,
  },
  promptWrap: {
    gap: 4,
  },
  prompt: {
    fontSize: 12.5,
    lineHeight: 18.5,
  },
  expandLink: {
    alignSelf: "flex-start",
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderWidth: 1,
    marginLeft: -5,
  },
  expandLinkText: {
    fontSize: 11.5,
    fontWeight: "500",
  },
  optionsList: {
    gap: 6,
  },
  optionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minHeight: 32,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
  },
  optionLeft: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
    minWidth: 0,
  },
  checkPopSlot: {
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    marginRight: 6,
  },
  checkSlideSlot: {
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    overflow: "hidden",
  },
  optionLabel: {
    fontSize: 12.5,
    lineHeight: 17,
    flexShrink: 1,
  },
  recommendedText: {
    fontSize: 11,
    fontWeight: "600",
    flexShrink: 0,
  },
  lockedReplyBox: {
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 6,
    gap: 2,
  },
  lockedReplyLabel: {
    fontSize: 11,
    fontWeight: "500",
    lineHeight: 15,
  },
  lockedReplyText: {
    fontSize: 12,
    lineHeight: 17,
  },
  footerRow: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    minWidth: 0,
  },
  replyToggleBtn: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    height: 30,
    paddingHorizontal: 10,
    borderWidth: 1,
  },
  replyToggleText: {
    fontSize: 12,
    fontWeight: "600",
  },
  replyPanelOuter: {
    width: "100%",
    minWidth: 0,
  },
  replyPanelClosed: {
    display: "none",
    width: "100%",
    minWidth: 0,
  },
  replyPanelInner: {
    overflow: "hidden",
    minHeight: 0,
    minWidth: 0,
    width: "100%",
  },
  replyComposer: {
    gap: 7,
    paddingTop: 2,
    width: "100%",
    minWidth: 0,
  },
  replyInput: {
    minHeight: 54,
    maxHeight: 120,
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 7,
    fontSize: 12.5,
    lineHeight: 18,
    width: "100%",
  },
  replyActions: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    minWidth: 0,
    gap: 6,
  },
  replyActionBtn: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    height: 30,
    paddingHorizontal: 10,
    borderWidth: 1,
  },
  replyActionText: {
    fontSize: 12,
    fontWeight: "600",
  },
  errorText: {
    fontSize: 12,
    lineHeight: 17,
  },
});
