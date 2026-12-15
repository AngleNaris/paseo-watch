import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import type { WatchEventItem } from "../shared/contracts";
import { mapQuestionAnswers, questionSubmissionError } from "../shared/questions";
import { WatchActionMenu } from "./WatchActionMenu";
import { IconTooltipButton } from "./IconTooltipButton";
import { animateWebHeightDelta, measureWebHeight, stopWebHeightAnimation } from "./watchMotion";
import { WatchRichContent, buildTailPreview, parseWatchRichContent } from "./WatchMediaBlock";
import { formatRelativeTime, getCategoryPresentation } from "./watchTypes";
import { ensureWatchCardStyles, stabilizeCardToggleScroll } from "./web";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NO_OUTLINE_WEB =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0, boxShadow: "none" } as unknown as ViewStyle)
    : undefined;

function CardActionButton({
  icon,
  label,
  accessibilityLabel,
  variant = "neutral",
  muted = false,
  disabled = false,
  loading = false,
  onPress,
  theme,
}: {
  icon: string;
  label: string;
  accessibilityLabel: string;
  variant?: "accent" | "danger" | "neutral";
  muted?: boolean;
  disabled?: boolean;
  loading?: boolean;
  onPress: () => void;
  theme: PluginTheme;
}) {
  const [active, setActive] = useState(false);

  const bg =
    variant === "accent"
      ? theme.colors.accent
      : active
        ? theme.colors.surface2
        : theme.colors.surface0;
  const borderColor =
    variant === "accent"
      ? theme.colors.accent
      : variant === "danger"
        ? active
          ? theme.colors.statusDanger
          : theme.colors.border
        : active
          ? theme.colors.foregroundMuted
          : theme.colors.border;
  const ink =
    variant === "accent"
      ? theme.colors.accentForeground
      : variant === "danger"
        ? theme.colors.statusDanger
        : muted && !active
          ? theme.colors.foregroundMuted
          : theme.colors.foreground;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onHoverIn={() => setActive(true)}
      onHoverOut={() => setActive(false)}
      onFocus={() => setActive(true)}
      onBlur={() => setActive(false)}
      onPress={onPress}
      style={({ pressed }) => [
        styles.actionButton,
        NO_OUTLINE_WEB,
        {
          backgroundColor: bg,
          borderColor,
          opacity: disabled ? 0.52 : pressed ? 0.78 : 1,
        },
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={ink} />
      ) : (
        <Icon name={icon} size={13} color={ink} />
      )}
      <Text style={[styles.actionButtonText, { color: ink }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

export interface EventCardProps {
  event: WatchEventItem;
  defaultHostLabel?: string | null;
  theme: PluginTheme;
  compact: boolean;
  isReplySelected: boolean;
  isBotFocused: boolean;
  canOpenAgent: boolean;
  resolvingDecision: "allow" | "deny" | null;
  dismissing: boolean;
  exiting?: boolean;
  actionError?: string | null;
  onResolvePermission: (event: WatchEventItem, decision: "allow" | "deny") => void;
  onAnswerQuestion?: (event: WatchEventItem, answers: Record<string, string>) => Promise<void>;
  onReplyTarget?: (event: WatchEventItem) => void;
  onFocusBot?: (event: WatchEventItem) => void;
  onToggleHandled: (event: WatchEventItem) => void;
  onOpenAgent?: (agentId: string, serverId?: string | null) => void;
}

export const EventCard = memo(function EventCard({
  event,
  defaultHostLabel,
  theme,
  compact,
  isReplySelected,
  isBotFocused,
  canOpenAgent,
  resolvingDecision,
  dismissing,
  exiting = false,
  actionError,
  onResolvePermission,
  onAnswerQuestion,
  onReplyTarget,
  onFocusBot,
  onToggleHandled,
  onOpenAgent,
}: EventCardProps) {
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles(theme.colors);
  }, [theme.colors]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [answering, setAnswering] = useState(false);
  const answerLock = useRef(false);
  const [answerError, setAnswerError] = useState<string | null>(null);
  const [focusedQuestion, setFocusedQuestion] = useState<string | null>(null);
  const cardRef = useRef<unknown>(null);
  const bodyPairRef = useRef<unknown>(null);
  const prevBodyHeightRef = useRef<number>(0);

  useEffect(() => {
    return () => {
      stopWebHeightAnimation(bodyPairRef.current);
    };
  }, []);

  const handleToggleExpand = useCallback(() => {
    stabilizeCardToggleScroll(cardRef.current, expanded);
    prevBodyHeightRef.current = measureWebHeight(bodyPairRef.current);
    setExpanded((prev) => !prev);
  }, [expanded]);

  useLayoutEffect(() => {
    if (Platform.OS !== "web") return;
    const prevH = prevBodyHeightRef.current;
    if (prevH > 0) {
      prevBodyHeightRef.current = 0;
      animateWebHeightDelta(bodyPairRef.current, prevH, { duration: 195 });
    }
  }, [expanded]);

  const presentation = useMemo(
    () => getCategoryPresentation(event.category, theme),
    [event.category, theme],
  );

  const fullContent = useMemo(() => {
    const parts: string[] = [];
    const primaryBody = (
      event.detail && event.detail.trim().length >= event.summary.trim().length
        ? event.detail
        : event.summary
    ).trim();
    if (event.permission?.title && event.permission.title.trim() !== primaryBody) {
      parts.push(event.permission.title.trim());
    }
    if (
      event.permission?.description &&
      event.permission.description.trim() !== primaryBody &&
      event.permission.description.trim() !== event.permission?.title?.trim()
    ) {
      parts.push(event.permission.description.trim());
    }
    if (primaryBody) {
      parts.push(primaryBody);
    }
    return parts.join("\n\n").trim();
  }, [event.detail, event.permission, event.summary]);

  const richInfo = useMemo(
    () => parseWatchRichContent(fullContent || event.summary),
    [event.summary, fullContent],
  );

  const tailInfo = useMemo(
    () => buildTailPreview(fullContent || event.summary, 190),
    [event.summary, fullContent],
  );

  const canExpand = useMemo(() => {
    if (!fullContent) return false;
    const lineCount = fullContent.split(/\r?\n/).filter((l) => l.trim()).length;
    return (
      richInfo.hasMedia ||
      tailInfo.truncated ||
      fullContent.length > 140 ||
      lineCount > 3 ||
      fullContent !== event.summary.trim()
    );
  }, [event.summary, fullContent, richInfo.hasMedia, tailInfo.truncated]);

  const displayConversationTitle = useMemo(() => {
    const raw = event.agentTitle.trim();
    const wsFallback = event.workspaceName?.trim() || "";
    if (!raw || UUID_RE.test(raw)) return wsFallback || "未命名对话";
    if (event.provider && raw.endsWith(` · ${event.provider}`)) {
      const stripped = raw.slice(0, -` · ${event.provider}`.length).trim();
      if (stripped) return stripped;
    }
    return raw;
  }, [event.agentTitle, event.provider, event.workspaceName]);

  const hostText = event.hostLabel?.trim() || defaultHostLabel?.trim() || "";
  const wsText = event.workspaceName?.trim() || "";
  const showWs = Boolean(wsText && wsText !== displayConversationTitle);

  const isSelected = isReplySelected || isBotFocused;
  const questions = event.permission?.questions;
  const pendingQuestion = event.category === "question" && event.permission && !event.permission.resolved && !event.handled;
  const submitAnswer = async () => {
    if (answerLock.current || !onAnswerQuestion) return;
    let validated: Record<string, string>;
    try {
      validated = mapQuestionAnswers(questions ?? [], answers);
    } catch (error) {
      setAnswerError(error instanceof Error ? error.message : "请检查回答后再提交。");
      return;
    }
    answerLock.current = true;
    setAnswerError(null);
    setAnswering(true);
    try {
      await onAnswerQuestion(event, validated);
    } catch (error) {
      setAnswerError(questionSubmissionError(error));
    } finally {
      answerLock.current = false;
      setAnswering(false);
    }
  };
  const pendingPermission =
    event.category === "permission" && event.permission && !event.permission.resolved && !event.handled;
  const resolvedDecision =
    event.category === "permission" && event.permission?.resolved
      ? event.permission.decision
      : undefined;
  const botProposal = pendingPermission ? event.permission?.botProposal : undefined;

  const relativeTime = formatRelativeTime(event.createdAt);

  return (
    <View
      ref={cardRef as never}
      testID="pw-event-card"
      pointerEvents={exiting ? "none" : undefined}
      style={[
        styles.card,
        {
          backgroundColor: isSelected ? theme.colors.surface1 : theme.colors.surface0,
          borderBottomColor: theme.colors.border,
          paddingHorizontal: compact ? 12 : 14,
          paddingVertical: compact ? 11 : 13,
          opacity: event.handled && !isSelected ? 0.68 : 1,
        },
      ]}
    >
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          <View
            style={[
              styles.categoryTag,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Icon name={presentation.icon} size={12} color={presentation.color} />
            <Text style={[styles.categoryLabel, { color: presentation.color }]} numberOfLines={1}>
              {event.category === "question" && event.permission?.resolved ? "提问" : presentation.label}
            </Text>
          </View>

          {event.forwardDelivered ? (
            <View style={styles.forwardedInline}>
              <Icon name="Bot" size={11} color={theme.colors.foregroundMuted} />
              <Text
                style={[styles.forwardedText, { color: theme.colors.foregroundMuted }]}
                numberOfLines={1}
              >
                已转交
              </Text>
            </View>
          ) : null}
        </View>

        <View testID="pw-event-meta" style={[styles.headerRight, compact && styles.headerRightCompact]}>
          <View testID="pw-event-time" style={[styles.headerRight, compact && styles.headerRightCompact]}>
          {event.handled ? (
            <Text style={[styles.handledText, { color: theme.colors.foregroundMuted }]} numberOfLines={1}>
              已处理
            </Text>
          ) : null}
          {relativeTime ? (
            <Text style={[styles.timeText, { color: theme.colors.foregroundMuted }]} numberOfLines={1}>
              {relativeTime}
            </Text>
          ) : null}
          </View>
          <View testID="pw-event-tools" style={[styles.utilityActions, compact && styles.utilityActionsCompact]}>
            {canExpand && !questions?.length ? (
              <IconTooltipButton
                theme={theme}
                icon={expanded ? "ChevronUp" : "ChevronDown"}
                tooltip={expanded ? "收起完整回复" : "展开完整回复"}
                testID="pw-event-expand-btn"
                expanded={expanded}
                size={26}
                onPress={handleToggleExpand}
              />
            ) : null}
            {canOpenAgent && onOpenAgent ? (
              <IconTooltipButton
                theme={theme}
                icon="ExternalLink"
                tooltip="打开原对话"
                testID="pw-event-open-agent-btn"
                size={26}
                onPress={() => onOpenAgent(event.agentId, event.serverId)}
              />
            ) : null}
            {!event.permission?.resolved ? <IconTooltipButton
              theme={theme}
              icon={event.handled ? "RotateCcw" : "CheckCircle"}
              iconColor={event.handled ? theme.colors.foregroundMuted : theme.colors.statusSuccess}
              tooltip={event.handled ? "恢复为待处理" : "标为已处理"}
              testID="pw-event-handled-btn"
              size={26}
              disabled={dismissing || answering || !!resolvingDecision}
              loading={dismissing}
              onPress={() => onToggleHandled(event)}
            /> : null}
            {pendingPermission && onReplyTarget && onFocusBot ? (
              <WatchActionMenu theme={theme} size={26} label="事件更多操作">
                {(close) => {
                  const row = (title: string, icon: string, run: () => void, disabled = false) => (
                    <Pressable
                      accessibilityRole="button"
                      disabled={disabled}
                      onPress={() => { close(); run(); }}
                      style={({ pressed, hovered, focused }: { pressed: boolean; hovered?: boolean; focused?: boolean }) => [
                        styles.menuRow,
                        NO_OUTLINE_WEB,
                        {
                          backgroundColor: !disabled && (hovered || focused) ? theme.colors.surface2 : theme.colors.surface1,
                          borderColor: !disabled && focused
                            ? theme.colors.accent
                            : !disabled && hovered
                              ? theme.colors.foregroundMuted
                              : theme.colors.border,
                          opacity: disabled ? 0.45 : pressed ? 0.78 : 1,
                        },
                      ]}
                    >
                      <Icon name={icon} size={13} color={theme.colors.foregroundMuted} />
                      <Text style={[styles.actionButtonText, { color: theme.colors.foreground }]}>{title}</Text>
                    </Pressable>
                  );
                  return <>
                    {row("回复", "CornerDownLeft", () => onReplyTarget(event))}
                    {row("交给 Bot", "Bot", () => onFocusBot(event))}
                  </>;
                }}
              </WatchActionMenu>
            ) : null}
          </View>
        </View>
      </View>

      <View style={styles.titleBlock}>
        <View style={styles.titleRow}>
          <Text
            style={[styles.agentTitle, { color: theme.colors.foreground }]}
            numberOfLines={2}
          >
            {displayConversationTitle}
          </Text>
        </View>

        {hostText || showWs ? (
          <View style={styles.locationRow}>
            {hostText ? (
              <View style={styles.locationPair}>
                <Icon name="Server" size={11} color={theme.colors.foregroundMuted} />
                <Text
                  style={[styles.locationText, { color: theme.colors.foregroundMuted }]}
                  numberOfLines={1}
                >
                  {hostText}
                </Text>
              </View>
            ) : null}
            {hostText && showWs ? (
              <Text style={[styles.locationSep, { color: theme.colors.foregroundMuted }]}>/</Text>
            ) : null}
            {showWs ? (
              <View style={styles.locationPair}>
                <Icon name="Folder" size={11} color={theme.colors.foregroundMuted} />
                <Text
                  style={[styles.locationText, { color: theme.colors.foregroundMuted }]}
                  numberOfLines={1}
                >
                  {wsText}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>

      {event.category === "question" && questions?.length ? (
        <View style={styles.questionList}>
          {questions.map(q => (
            <View key={q.id} style={styles.questionBlock}>
              <Text style={[styles.questionHeader, { color: theme.colors.foregroundMuted }]}>{q.header}</Text>
              <Text style={[styles.summaryText, { color: theme.colors.foreground }]}>{q.question}</Text>
              {pendingQuestion ? (
                <>
                  {q.options.map((option, index) => {
                    const selected = q.multiSelect ? (answers[q.id] ?? "").split(", ").includes(option.label) : answers[q.id] === option.label;
                    return (
                      <Pressable key={`${index}:${option.label}`} accessibilityRole={q.multiSelect ? "checkbox" : "radio"}
                        accessibilityState={{ checked: selected, disabled: answering }} accessibilityLabel={option.label}
                        disabled={answering} onPress={() => { setAnswerError(null); setAnswers(prev => {
                          const values = (prev[q.id] ?? "").split(", ").filter(Boolean);
                          return { ...prev, [q.id]: q.multiSelect
                            ? (selected ? values.filter(v => v !== option.label) : [...values, option.label]).join(", ") : option.label };
                        }); }}
                        style={({ pressed, hovered, focused }: { pressed: boolean; hovered?: boolean; focused?: boolean }) => [styles.questionOption, NO_OUTLINE_WEB,
                          Platform.OS === "web" && !answering ? ({ cursor: "pointer" } as unknown as ViewStyle) : undefined,
                          { borderColor: selected || focused || hovered ? theme.colors.accent : theme.colors.border,
                            backgroundColor: selected || hovered ? theme.colors.surface2 : theme.colors.surface0, opacity: pressed ? 0.78 : 1 }]}>
                        <View testID={selected ? "pw-check-pop" : undefined}>
                          <Icon name={q.multiSelect ? (selected ? "SquareCheck" : "Square") : (selected ? "CircleCheck" : "Circle")} size={14} color={selected ? theme.colors.accent : theme.colors.foregroundMuted} />
                        </View>
                        <View style={styles.optionCopy}>
                          <Text style={[styles.summaryText, { color: theme.colors.foreground }]}>{option.label}</Text>
                          {option.description ? <Text style={[styles.questionHeader, { color: theme.colors.foregroundMuted }]}>{option.description}</Text> : null}
                        </View>
                      </Pressable>
                    );
                  })}
                  <Text style={[styles.questionHeader, { color: theme.colors.foregroundMuted }]}>回答</Text>
                  <TextInput accessibilityLabel={`回答 ${q.header || q.question}`} multiline editable={!answering}
                    value={answers[q.id] ?? ""} onChangeText={text => { setAnswerError(null); setAnswers(prev => ({ ...prev, [q.id]: text })); }}
                    onFocus={() => setFocusedQuestion(q.id)} onBlur={() => setFocusedQuestion(null)}
                    placeholder="选择选项或输入答案" placeholderTextColor={theme.colors.foregroundMuted}
                    style={[styles.answerInput, NO_OUTLINE_WEB, { color: theme.colors.foreground, backgroundColor: theme.colors.surface1,
                      borderColor: focusedQuestion === q.id ? theme.colors.accent : theme.colors.border }]} />
                </>
              ) : q.options.map((option, index) => <Text key={index} style={[styles.summaryText, { color: theme.colors.foregroundMuted }]}>{option.label}</Text>)}
            </View>
          ))}
        </View>
      ) : (
        <View ref={bodyPairRef as never} style={styles.collapsiblePair}>
          {!expanded ? (
            <View testID="pw-event-summary-body" style={styles.detailBlock}>
              <Text
                style={[styles.summaryText, { color: theme.colors.foreground }]}
                numberOfLines={3}
              >
                {tailInfo.preview || event.summary}
              </Text>
            </View>
          ) : (
            <View testID="pw-collapse-open" style={styles.detailBlock}>
              <View
                style={[
                  styles.detailContainer,
                  {
                    backgroundColor: theme.colors.surface0,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <View
                  style={[
                    styles.detailTopBar,
                    {
                      backgroundColor: theme.colors.surface2,
                      borderBottomColor: theme.colors.border,
                    },
                  ]}
                >
                  <Text style={[styles.detailTopLabel, { color: theme.colors.foregroundMuted }]}>
                    完整回复
                  </Text>
                </View>
                <View style={styles.detailBody}>
                  <WatchRichContent
                    requireConsent
                    content={fullContent || event.summary}
                    serverId={event.serverId}
                    agentId={event.agentId}
                    eventId={event.id}
                    theme={theme}
                  />
                </View>
              </View>
            </View>
          )}
        </View>
      )}

      {event.handledNote ? (
        <Text style={[styles.handledNote, { color: theme.colors.foregroundMuted }]}>
          处理记录：{event.handledNote}
        </Text>
      ) : null}

      {botProposal ? (
        <View
          style={[
            styles.proposalBox,
            {
              backgroundColor: isSelected ? theme.colors.surface0 : theme.colors.surface1,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <View style={styles.proposalHeader}>
            <Icon
              name="Bot"
              size={12}
              color={
                botProposal.decision === "allow"
                  ? theme.colors.statusSuccess
                  : theme.colors.statusDanger
              }
            />
            <Text
              style={[
                styles.proposalTitle,
                {
                  color:
                    botProposal.decision === "allow"
                      ? theme.colors.statusSuccess
                      : theme.colors.statusDanger,
                },
              ]}
              numberOfLines={1}
            >
              {botProposal.decision === "allow"
                ? "Bot 建议批准 · 待确认"
                : "Bot 建议拒绝 · 待确认"}
            </Text>
          </View>
          {botProposal.reason ? (
            <Text style={[styles.proposalReason, { color: theme.colors.foregroundMuted }]}>
              {botProposal.reason}
            </Text>
          ) : null}
        </View>
      ) : null}

      {actionError || answerError ? (
        <Text style={[styles.errorText, { color: theme.colors.statusDanger }]}>
          {answerError || actionError}
        </Text>
      ) : null}

      <View style={[styles.actionBar, { borderTopColor: theme.colors.border }]}>
        {pendingPermission ? (
          <View testID="pw-event-permission-row" style={styles.fullWidthBtnRow}>
            <CardActionButton
              icon="Check"
              label={botProposal?.decision === "allow" ? "确认批准" : "批准"}
              accessibilityLabel="批准该权限请求"
              variant="accent"
              disabled={resolvingDecision !== null || dismissing}
              loading={resolvingDecision === "allow"}
              onPress={() => onResolvePermission(event, "allow")}
              theme={theme}
            />

            <CardActionButton
              icon="X"
              label={botProposal?.decision === "deny" ? "确认拒绝" : "拒绝"}
              accessibilityLabel="拒绝该权限请求"
              variant="danger"
              disabled={resolvingDecision !== null || dismissing}
              loading={resolvingDecision === "deny"}
              onPress={() => onResolvePermission(event, "deny")}
              theme={theme}
            />
          </View>
        ) : null}

        {!pendingPermission || isReplySelected ? <View testID="pw-event-secondary-row" style={styles.actionMainRow}>
          {resolvedDecision ? (
            <View
              style={[
                styles.resolvedPill,
                {
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                },
              ]}
            >
              <Icon
                name={resolvedDecision === "allow" ? "Check" : "X"}
                size={12}
                color={
                  resolvedDecision === "allow"
                    ? theme.colors.statusSuccess
                    : theme.colors.statusDanger
                }
              />
              <Text
                style={[
                  styles.resolvedText,
                  {
                    color:
                      resolvedDecision === "allow"
                        ? theme.colors.statusSuccess
                        : theme.colors.statusDanger,
                  },
                ]}
              >
                {resolvedDecision === "allow" ? "已批准" : "已拒绝"}
              </Text>
            </View>
          ) : null}

          <View testID="pw-event-primary-actions" style={styles.primaryActions}>
            {pendingQuestion && questions?.length ? (
              <CardActionButton icon="Send" label="提交回答" accessibilityLabel="提交问题回答" variant="accent"
                loading={answering} disabled={answering || dismissing || !onAnswerQuestion} onPress={() => { void submitAnswer(); }} theme={theme} />
            ) : null}

            {!pendingQuestion && onReplyTarget ? <CardActionButton
              icon="CornerDownLeft"
              label="回复"
              accessibilityLabel={`直接回复 ${event.agentTitle}`}
              variant={isReplySelected ? "accent" : "neutral"}
              onPress={() => onReplyTarget(event)}
              theme={theme}
            /> : null}

            {!pendingPermission && onFocusBot ? <CardActionButton
              icon="Bot"
              label={event.forwardDelivered && !isBotFocused ? "再次转交" : "交给 Bot"}
              accessibilityLabel={`交给观星 Bot 处理 ${event.agentTitle}`}
              variant={isBotFocused ? "accent" : "neutral"}
              muted={Boolean(event.forwardDelivered && !isBotFocused)}
              onPress={() => onFocusBot(event)}
              theme={theme}
            /> : null}
          </View>
        </View> : null}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  questionList: { gap: 16, minWidth: 0 },
  questionBlock: { gap: 6, minWidth: 0 },
  questionHeader: { fontSize: 12, lineHeight: 18 },
  questionOption: { flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 8, minWidth: 0 },
  optionCopy: { flex: 1, minWidth: 0, gap: 2 },
  answerInput: { borderWidth: 1, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13, lineHeight: 20, minHeight: 64, minWidth: 0, textAlignVertical: "top" },
  card: {
    borderBottomWidth: 1,
    gap: 8,
    minWidth: 0,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minWidth: 0,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
  },
  headerRightCompact: {
    gap: 6,
  },
  categoryTag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderWidth: 1,
    flexShrink: 0,
  },
  categoryLabel: {
    fontSize: 11.5,
    fontWeight: "600",
    lineHeight: 16,
  },
  forwardedInline: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 1,
    minWidth: 0,
  },
  forwardedText: {
    fontSize: 11.5,
    lineHeight: 16,
  },
  handledText: {
    fontSize: 11.5,
    lineHeight: 16,
  },
  timeText: {
    fontSize: 11,
    lineHeight: 16,
    fontVariant: ["tabular-nums"],
  },
  titleBlock: {
    gap: 4,
    minWidth: 0,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    minWidth: 0,
  },
  agentTitle: {
    fontSize: 13.5,
    fontWeight: "600",
    lineHeight: 19,
    flex: 1,
    minWidth: 0,
  },
  permToolTag: {
    fontSize: 11,
    lineHeight: 15,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderWidth: 1,
    flexShrink: 0,
    maxWidth: 130,
  },
  locationRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minWidth: 0,
  },
  locationPair: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 1,
    minWidth: 0,
  },
  locationText: {
    fontSize: 11.5,
    lineHeight: 16,
    flexShrink: 1,
    minWidth: 0,
  },
  locationSep: {
    fontSize: 11,
    lineHeight: 16,
    opacity: 0.45,
    flexShrink: 0,
  },
  collapsiblePair: {
    minWidth: 0,
    maxWidth: "100%",
  },
  summaryText: {
    fontSize: 13,
    lineHeight: 20,
    minWidth: 0,
    flexShrink: 1,
  },
  detailBlock: {
    gap: 6,
    minWidth: 0,
  },
  detailContainer: {
    borderWidth: 1,
    overflow: "hidden",
    minWidth: 0,
  },
  detailTopBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  detailTopLabel: {
    fontSize: 11.5,
    fontWeight: "600",
    lineHeight: 16,
  },
  detailCollapseBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingVertical: 2,
    paddingHorizontal: 4,
  },
  detailCollapseText: {
    fontSize: 11.5,
    fontWeight: "500",
    lineHeight: 16,
  },
  detailBody: {
    padding: 10,
    minWidth: 0,
  },
  handledNote: {
    fontSize: 12,
    lineHeight: 17,
  },
  proposalBox: {
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 4,
  },
  proposalHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  proposalTitle: {
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 17,
    flexShrink: 1,
  },
  proposalReason: {
    fontSize: 12,
    lineHeight: 18,
  },
  errorText: {
    fontSize: 12,
    lineHeight: 17,
  },
  actionBar: {
    flexDirection: "column",
    gap: 6,
    width: "100%",
    paddingTop: 10,
    borderTopWidth: 1,
  },
  fullWidthBtnRow: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    minWidth: 0,
    gap: 6,
  },
  actionMainRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    width: "100%",
    minWidth: 0,
  },
  primaryActions: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  menuRow: { flexDirection: "row", minHeight: 30, alignItems: "center", gap: 6, paddingHorizontal: 7, borderWidth: 1 },
  utilityActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  utilityActionsCompact: {
    gap: 4,
  },
  actionButton: {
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
  actionButtonText: {
    fontSize: 12,
    fontWeight: "500",
    lineHeight: 16,
  },
  resolvedPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 30,
    paddingHorizontal: 8,
    borderWidth: 1,
  },
  resolvedText: {
    fontSize: 12,
    fontWeight: "500",
    lineHeight: 16,
  },
});
