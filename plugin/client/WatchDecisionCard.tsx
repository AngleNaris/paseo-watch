import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useRef, useState } from "react";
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
import { WatchCollapsible } from "./WatchCollapsible";
import { resolveProjectDisplayName } from "./watchCollabBus";
import { extractErrorMessage, formatRelativeTime } from "./watchTypes";
import { ensureWatchCardStyles } from "./web";

const NO_OUTLINE_WEB =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0, boxShadow: "none" } as unknown as ViewStyle)
    : undefined;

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
  onAnswer,
  onDismiss,
  onLocateSource,
}: WatchDecisionCardProps) {
  const hasOptions = decision.options.length > 0;
  const [replyExpanded, setReplyExpanded] = useState(!hasOptions);
  const [selectedOptionId, setSelectedOptionId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const [inputFocused, setInputFocused] = useState(false);
  const [promptExpanded, setPromptExpanded] = useState(false);
  const [submittingOptionId, setSubmittingOptionId] = useState<string | null>(null);
  const [submittingReply, setSubmittingReply] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    if (Platform.OS === "web") ensureWatchCardStyles();
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!hasOptions) setReplyExpanded(true);
  }, [hasOptions]);

  const projectName = resolveProjectDisplayName(
    decision.projectKey,
    hostId,
    decision.workspaceName,
  );
  const isLongPrompt =
    decision.prompt.length > 130 || decision.prompt.split(/\r?\n/).length > 3;
  const relativeTime = formatRelativeTime(decision.createdAt);
  const busy = submittingReply || Boolean(submittingOptionId) || dismissing;

  const submitAnswer = useCallback(
    async (payload: WatchDecisionAnswerPayload, optionIdForSpinner?: string) => {
      if (inFlightRef.current) return;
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
    [decision, onAnswer],
  );

  const handleOptionPress = useCallback(
    (optionId: string) => {
      if (busy) return;
      setErrorText(null);
      if (replyExpanded) {
        setSelectedOptionId((prev) => (prev === optionId ? null : optionId));
        return;
      }
      void submitAnswer({ optionId }, optionId);
    },
    [busy, replyExpanded, submitAnswer],
  );

  const handleSendReply = useCallback(() => {
    if (busy) return;
    const trimmed = replyDraft.trim();
    if (!selectedOptionId && !trimmed) return;
    void submitAnswer({
      ...(selectedOptionId ? { optionId: selectedOptionId } : {}),
      ...(trimmed ? { replyText: trimmed } : {}),
    });
  }, [busy, replyDraft, selectedOptionId, submitAnswer]);

  const handleDismiss = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setDismissing(true);
    setErrorText(null);
    try {
      await onDismiss(decision);
    } catch (err) {
      if (mountedRef.current) {
        setErrorText(extractErrorMessage(err, "销项失败，请重试"));
      }
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setDismissing(false);
      }
    }
  }, [decision, onDismiss]);

  const canSendExpanded = Boolean(selectedOptionId || replyDraft.trim()) && !busy;

  return (
    <View
      testID="pw-decision-card"
      style={[
        styles.card,
        {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.accent,
          paddingHorizontal: compact ? 10 : 12,
          paddingVertical: compact ? 9 : 10,
        },
      ]}
    >
      <View style={styles.topRow}>
        <View style={styles.metaLeft}>
          <View style={styles.badge}>
            <Icon name="Bot" size={12} color={theme.colors.accent} />
            <Text style={[styles.badgeText, { color: theme.colors.accent }]} numberOfLines={1}>
              Bot 待拍板
            </Text>
          </View>

          {projectName ? (
            <View style={styles.projectTag}>
              <Icon name="Folder" size={11} color={theme.colors.foregroundMuted} />
              <Text
                style={[styles.projectTagText, { color: theme.colors.foregroundMuted }]}
                numberOfLines={1}
              >
                {hostLabel ? `${hostLabel} / ${projectName}` : projectName}
              </Text>
            </View>
          ) : hostLabel ? (
            <Text
              style={[styles.projectTagText, { color: theme.colors.foregroundMuted }]}
              numberOfLines={1}
            >
              {hostLabel}
            </Text>
          ) : null}
        </View>

        <View style={styles.metaRight}>
          {relativeTime ? (
            <Text style={[styles.timeText, { color: theme.colors.foregroundMuted }]}>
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
                disabled={busy}
                onPress={() => onLocateSource(decision)}
              />
            ) : null}
            <IconTooltipButton
              theme={theme}
              icon="X"
              tooltip="忽略销项"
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
            accessibilityRole="button"
            accessibilityLabel="展开完整决策说明"
            onPress={() => setPromptExpanded(true)}
            style={[styles.expandLink, NO_OUTLINE_WEB]}
          >
            <Text style={[styles.expandLinkText, { color: theme.colors.accent }]}>展开全文</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.promptWrap}>
          <Text style={[styles.prompt, { color: theme.colors.foregroundMuted }]}>
            {decision.prompt}
          </Text>
          {isLongPrompt ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="收起决策说明"
              onPress={() => setPromptExpanded(false)}
              style={[styles.expandLink, NO_OUTLINE_WEB]}
            >
              <Text style={[styles.expandLinkText, { color: theme.colors.foregroundMuted }]}>
                收起
              </Text>
            </Pressable>
          ) : null}
        </View>
      )}

      {hasOptions ? (
        <View style={styles.optionsList}>
          {decision.options.map((opt) => {
            const isSelected = replyExpanded && selectedOptionId === opt.id;
            const isSubmitting = submittingOptionId === opt.id;
            return (
              <Pressable
                key={opt.id}
                testID={`pw-decision-option-${opt.id}`}
                accessibilityRole="button"
                accessibilityLabel={
                  replyExpanded
                    ? `${isSelected ? "取消选择" : "选择"}：${opt.label}`
                    : `直接拍板：${opt.label}`
                }
                disabled={busy}
                onPress={() => handleOptionPress(opt.id)}
                style={({ pressed }) => [
                  styles.optionBtn,
                  NO_OUTLINE_WEB,
                  {
                    backgroundColor: isSelected
                      ? theme.colors.surface2
                      : theme.colors.surface0,
                    borderColor:
                      isSelected || opt.recommended
                        ? theme.colors.accent
                        : theme.colors.border,
                    opacity: busy && !isSubmitting ? 0.55 : pressed ? 0.78 : 1,
                  },
                ]}
              >
                <View style={styles.optionLeft}>
                  {isSubmitting ? (
                    <ActivityIndicator size="small" color={theme.colors.accent} />
                  ) : isSelected ? (
                    <Icon name="Check" size={13} color={theme.colors.accent} />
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
                {opt.recommended ? (
                  <Text style={[styles.recommendedText, { color: theme.colors.accent }]}>
                    推荐
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {hasOptions && !replyExpanded ? (
        <View style={styles.footerRow}>
          <Pressable
            testID="pw-decision-expand-reply"
            accessibilityRole="button"
            accessibilityLabel="展开输入决策回复"
            disabled={busy}
            onPress={() => setReplyExpanded(true)}
            style={({ pressed }) => [
              styles.replyToggleBtn,
              NO_OUTLINE_WEB,
              {
                backgroundColor: theme.colors.surface0,
                borderColor: theme.colors.border,
                opacity: busy ? 0.55 : pressed ? 0.78 : 1,
              },
            ]}
          >
            <Icon name="CornerDownLeft" size={12} color={theme.colors.foregroundMuted} />
            <Text style={[styles.replyToggleText, { color: theme.colors.foregroundMuted }]}>
              输入回复
            </Text>
          </Pressable>
        </View>
      ) : null}

      <WatchCollapsible open={replyExpanded}>
        <View style={styles.replyComposer}>
          <TextInput
            testID="pw-decision-reply-input"
            value={replyDraft}
            onChangeText={setReplyDraft}
            onFocus={() => setInputFocused(true)}
            onBlur={() => setInputFocused(false)}
            multiline
            placeholder={
              selectedOptionId
                ? "补充说明（将与已选选项一并发送给观星 Bot）…"
                : "直接输入决策答复（发送后自动引用原提问并销项）…"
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
          <View style={styles.replyActions}>
            {hasOptions ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="收起回复输入框"
                disabled={busy}
                onPress={() => {
                  setReplyExpanded(false);
                  setSelectedOptionId(null);
                  setErrorText(null);
                }}
                style={({ pressed }) => [
                  styles.replyActionBtn,
                  NO_OUTLINE_WEB,
                  {
                    backgroundColor: theme.colors.surface0,
                    borderColor: theme.colors.border,
                    opacity: busy ? 0.5 : pressed ? 0.78 : 1,
                  },
                ]}
              >
                <Text style={[styles.replyActionText, { color: theme.colors.foregroundMuted }]}>
                  收起
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              testID="pw-decision-send-btn"
              accessibilityRole="button"
              accessibilityLabel="发送决策回复"
              disabled={!canSendExpanded}
              onPress={handleSendReply}
              style={({ pressed }) => [
                styles.replyActionBtn,
                styles.replySendBtn,
                NO_OUTLINE_WEB,
                {
                  backgroundColor: canSendExpanded
                    ? theme.colors.accent
                    : theme.colors.surface2,
                  borderColor: canSendExpanded ? theme.colors.accent : theme.colors.border,
                  opacity: !canSendExpanded ? 0.55 : pressed ? 0.8 : 1,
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
              >
                {selectedOptionId && replyDraft.trim() ? "选项+回复发送" : "发送拍板"}
              </Text>
            </Pressable>
          </View>
        </View>
      </WatchCollapsible>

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
    gap: 8,
    minWidth: 0,
    maxWidth: "100%",
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    minWidth: 0,
  },
  metaLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
    flexWrap: "wrap",
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  badgeText: {
    fontSize: 11.5,
    fontWeight: "600",
    lineHeight: 16,
  },
  projectTag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 1,
    minWidth: 0,
  },
  projectTagText: {
    fontSize: 11.5,
    lineHeight: 16,
    flexShrink: 1,
    minWidth: 0,
  },
  metaRight: {
    flexDirection: "row",
    alignItems: "center",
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
    paddingVertical: 1,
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
    gap: 6,
    flex: 1,
    minWidth: 0,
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
  footerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
  },
  replyToggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    height: 28,
    paddingHorizontal: 9,
    borderWidth: 1,
  },
  replyToggleText: {
    fontSize: 12,
    fontWeight: "500",
  },
  replyComposer: {
    gap: 7,
    paddingTop: 2,
  },
  replyInput: {
    minHeight: 54,
    maxHeight: 120,
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 7,
    fontSize: 12.5,
    lineHeight: 18,
  },
  replyActions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
  },
  replyActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    height: 30,
    paddingHorizontal: 10,
    borderWidth: 1,
  },
  replySendBtn: {
    minWidth: 88,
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
