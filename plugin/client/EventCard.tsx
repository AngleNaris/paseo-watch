import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import type { WatchEventItem } from "../shared/contracts";
import { IconTooltipButton } from "./IconTooltipButton";
import { WatchRichContent, buildTailPreview, parseWatchRichContent } from "./WatchMediaBlock";
import { formatRelativeTime, getCategoryPresentation } from "./watchTypes";
import { blurActiveWebElement, stabilizeCardToggleScroll } from "./web";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  actionError?: string | null;
  onResolvePermission: (event: WatchEventItem, decision: "allow" | "deny") => void;
  onReplyTarget: (event: WatchEventItem) => void;
  onFocusBot: (event: WatchEventItem) => void;
  onToggleHandled: (event: WatchEventItem) => void;
  onOpenAgent?: (agentId: string, serverId?: string | null) => void;
}

export function EventCard({
  event,
  defaultHostLabel,
  theme,
  compact,
  isReplySelected,
  isBotFocused,
  canOpenAgent,
  resolvingDecision,
  dismissing,
  actionError,
  onResolvePermission,
  onReplyTarget,
  onFocusBot,
  onToggleHandled,
  onOpenAgent,
}: EventCardProps) {
  const [expanded, setExpanded] = useState(false);
  const cardRef = useRef<unknown>(null);

  const handleToggleExpand = useCallback(() => {
    blurActiveWebElement();
    stabilizeCardToggleScroll(cardRef.current, expanded);
    setExpanded((prev) => !prev);
  }, [expanded]);

  const presentation = useMemo(
    () => getCategoryPresentation(event.category, theme),
    [event.category, theme],
  );

  const fullContent = useMemo(() => {
    const parts: string[] = [];
    const primaryBody = (event.detail && event.detail.trim().length >= event.summary.trim().length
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
    // Strip legacy "<workspace> · <provider>" fallback if stored in older events.
    if (event.provider && raw.endsWith(` · ${event.provider}`)) {
      const stripped = raw.slice(0, -(` · ${event.provider}`).length).trim();
      if (stripped) return stripped;
    }
    return raw;
  }, [event.agentTitle, event.provider, event.workspaceName]);

  const locationLabel = useMemo(() => {
    const hostText = event.hostLabel?.trim() || defaultHostLabel?.trim() || "";
    const wsText = event.workspaceName?.trim() || "";
    // Avoid duplicating identical text on both lines if workspaceName is already the main title.
    const showWs = Boolean(wsText && wsText !== displayConversationTitle);
    if (hostText && showWs) return `${hostText} / ${wsText}`;
    if (hostText) return hostText;
    if (showWs) return wsText;
    return "";
  }, [defaultHostLabel, displayConversationTitle, event.hostLabel, event.workspaceName]);

  const isSelected = isReplySelected || isBotFocused;
  const pendingPermission =
    event.category === "permission" && event.permission && !event.permission.resolved;
  const resolvedDecision =
    event.category === "permission" && event.permission?.resolved
      ? event.permission.decision
      : undefined;
  const botProposal = pendingPermission ? event.permission?.botProposal : undefined;

  const permissionTag = event.permission?.toolName || event.permission?.kind || null;

  const relativeTime = formatRelativeTime(event.createdAt);

  return (
    <View
      ref={cardRef as never}
      style={[
        styles.card,
        {
          backgroundColor: isSelected ? theme.colors.surface1 : theme.colors.surface0,
          borderBottomColor: theme.colors.border,
          paddingHorizontal: compact ? 12 : 16,
          paddingVertical: compact ? 12 : 14,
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
            <Icon name={presentation.icon} size={13} color={presentation.color} />
            <Text style={[styles.categoryLabel, { color: presentation.color }]}>
              {presentation.label}
            </Text>
          </View>

          {locationLabel ? (
            <View style={styles.locationRow}>
              <Icon name="Server" size={12} color={theme.colors.foregroundMuted} />
              <Text
                style={[styles.locationText, { color: theme.colors.foregroundMuted }]}
                numberOfLines={1}
              >
                {locationLabel}
              </Text>
            </View>
          ) : null}
        </View>

        <View style={styles.headerRight}>
          {event.handled ? (
            <Text style={[styles.handledText, { color: theme.colors.foregroundMuted }]}>
              已处理
            </Text>
          ) : null}
          {relativeTime ? (
            <Text style={[styles.timeText, { color: theme.colors.foregroundMuted }]}>
              {relativeTime}
            </Text>
          ) : null}
        </View>
      </View>

      <View style={styles.titleRow}>
        <Text
          style={[styles.agentTitle, { color: theme.colors.foreground }]}
          numberOfLines={1}
        >
          {displayConversationTitle}
        </Text>
        {permissionTag ? (
          <Text
            style={[
              styles.permToolTag,
              {
                color: theme.colors.foregroundMuted,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
              },
            ]}
            numberOfLines={1}
          >
            {permissionTag}
          </Text>
        ) : null}
      </View>

      {expanded ? (
        <View style={styles.detailBlock}>
          <View
            style={[
              styles.detailContainer,
              {
                backgroundColor: theme.colors.surface1,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <View style={[styles.detailTopBar, { borderBottomColor: theme.colors.border }]}>
              <Text style={[styles.detailTopLabel, { color: theme.colors.foregroundMuted }]}>
                完整回复
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="收起完整回复"
                onPress={handleToggleExpand}
                style={({ pressed }) => [
                  styles.detailCollapseBtn,
                  { opacity: pressed ? 0.72 : 1 },
                ]}
              >
                <Icon name="ChevronUp" size={13} color={theme.colors.foregroundMuted} />
                <Text style={[styles.detailCollapseText, { color: theme.colors.foregroundMuted }]}>
                  收起
                </Text>
              </Pressable>
            </View>
            <WatchRichContent
              content={fullContent || event.summary}
              serverId={event.serverId}
              agentId={event.agentId}
              eventId={event.id}
              theme={theme}
            />
          </View>
        </View>
      ) : (
        <View style={styles.detailBlock}>
          <Text
            style={[styles.summaryText, { color: theme.colors.foreground }]}
            numberOfLines={3}
          >
            {tailInfo.preview || event.summary}
          </Text>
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
              backgroundColor: theme.colors.surface0,
              borderColor:
                botProposal.decision === "allow"
                  ? theme.colors.statusSuccess
                  : theme.colors.statusDanger,
            },
          ]}
        >
          <View style={styles.proposalHeader}>
            <Icon
              name="Bot"
              size={13}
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
            >
              {botProposal.decision === "allow"
                ? "Bot 审批提案：建议批准（待你点击确认）"
                : "Bot 审批提案：建议拒绝（待你点击确认）"}
            </Text>
          </View>
          {botProposal.reason ? (
            <Text style={[styles.proposalReason, { color: theme.colors.foregroundMuted }]}>
              {botProposal.reason}
            </Text>
          ) : null}
        </View>
      ) : null}

      {actionError ? (
        <Text style={[styles.errorText, { color: theme.colors.statusDanger }]}>
          {actionError}
        </Text>
      ) : null}

      <View style={[styles.actionBar, { borderTopColor: theme.colors.border }]}>
        <View style={styles.primaryActions}>
          {pendingPermission ? (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="批准该权限请求"
                disabled={resolvingDecision !== null}
                onPress={() => onResolvePermission(event, "allow")}
                style={({ pressed }) => [
                  styles.actionButton,
                  {
                    backgroundColor: theme.colors.accent,
                    borderColor: theme.colors.accent,
                    opacity: resolvingDecision !== null ? 0.55 : pressed ? 0.85 : 1,
                  },
                ]}
              >
                {resolvingDecision === "allow" ? (
                  <ActivityIndicator size="small" color={theme.colors.accentForeground} />
                ) : (
                  <Icon name="Check" size={14} color={theme.colors.accentForeground} />
                )}
                <Text
                  style={[styles.actionButtonText, { color: theme.colors.accentForeground }]}
                >
                  {botProposal?.decision === "allow" ? "确认批准" : "批准"}
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="拒绝该权限请求"
                disabled={resolvingDecision !== null}
                onPress={() => onResolvePermission(event, "deny")}
                style={({ pressed }) => [
                  styles.actionButton,
                  {
                    backgroundColor: theme.colors.surface0,
                    borderColor: theme.colors.statusDanger,
                    opacity: resolvingDecision !== null ? 0.55 : pressed ? 0.8 : 1,
                  },
                ]}
              >
                {resolvingDecision === "deny" ? (
                  <ActivityIndicator size="small" color={theme.colors.statusDanger} />
                ) : (
                  <Icon name="X" size={14} color={theme.colors.statusDanger} />
                )}
                <Text
                  style={[styles.actionButtonText, { color: theme.colors.statusDanger }]}
                >
                  {botProposal?.decision === "deny" ? "确认拒绝" : "拒绝"}
                </Text>
              </Pressable>
            </>
          ) : resolvedDecision ? (
            <View
              style={[
                styles.resolvedPill,
                {
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface0,
                },
              ]}
            >
              <Icon
                name={resolvedDecision === "allow" ? "Check" : "X"}
                size={13}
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

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`直接回复 ${event.agentTitle}`}
            onPress={() => onReplyTarget(event)}
            style={({ pressed }) => [
              styles.actionButton,
              {
                backgroundColor: isReplySelected
                  ? theme.colors.accent
                  : theme.colors.surface0,
                borderColor: isReplySelected ? theme.colors.accent : theme.colors.border,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <Icon
              name="CornerDownLeft"
              size={14}
              color={
                isReplySelected ? theme.colors.accentForeground : theme.colors.foreground
              }
            />
            <Text
              style={[
                styles.actionButtonText,
                {
                  color: isReplySelected
                    ? theme.colors.accentForeground
                    : theme.colors.foreground,
                },
              ]}
            >
              回复
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`交给观星 Bot 处理 ${event.agentTitle}`}
            onPress={() => onFocusBot(event)}
            style={({ pressed }) => [
              styles.actionButton,
              {
                backgroundColor: isBotFocused
                  ? theme.colors.accent
                  : theme.colors.surface0,
                borderColor: isBotFocused ? theme.colors.accent : theme.colors.border,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <Icon
              name="Bot"
              size={14}
              color={
                isBotFocused ? theme.colors.accentForeground : theme.colors.foreground
              }
            />
            <Text
              style={[
                styles.actionButtonText,
                {
                  color: isBotFocused
                    ? theme.colors.accentForeground
                    : theme.colors.foreground,
                },
              ]}
            >
              交给 Bot
            </Text>
          </Pressable>

          {canExpand ? (
            <IconTooltipButton
              theme={theme}
              icon={expanded ? "ChevronUp" : "ChevronDown"}
              iconColor={expanded ? theme.colors.foreground : theme.colors.accent}
              tooltip={expanded ? "收起完整回复" : "展开完整回复"}
              size={30}
              backgroundColor={expanded ? theme.colors.surface2 : theme.colors.surface0}
              placement="top"
              align="left"
              onPress={handleToggleExpand}
            />
          ) : null}
        </View>

        <View style={styles.utilityActions}>
          {canOpenAgent && onOpenAgent ? (
            <IconTooltipButton
              theme={theme}
              icon="ExternalLink"
              tooltip="打开原对话"
              size={30}
              backgroundColor={theme.colors.surface0}
              placement="top"
              align="right"
              onPress={() => onOpenAgent(event.agentId, event.serverId)}
            />
          ) : null}

          <IconTooltipButton
            theme={theme}
            icon={event.handled ? "RotateCcw" : "CheckCircle"}
            iconColor={
              event.handled
                ? theme.colors.foregroundMuted
                : theme.colors.statusSuccess
            }
            tooltip={event.handled ? "恢复为待处理" : "标为已处理"}
            size={30}
            backgroundColor={theme.colors.surface0}
            placement="top"
            align="right"
            disabled={dismissing}
            loading={dismissing}
            onPress={() => onToggleHandled(event)}
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderBottomWidth: 1,
    gap: 8,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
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
  categoryTag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderWidth: 1,
    flexShrink: 0,
  },
  categoryLabel: {
    fontSize: 12,
    fontWeight: "600",
  },
  locationRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flex: 1,
    minWidth: 0,
  },
  locationText: {
    fontSize: 12,
    fontWeight: "500",
    flex: 1,
    minWidth: 0,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  agentTitle: {
    fontSize: 14,
    fontWeight: "600",
    flex: 1,
    minWidth: 0,
  },
  permToolTag: {
    fontSize: 11,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderWidth: 1,
    flexShrink: 0,
  },
  handledText: {
    fontSize: 12,
  },
  timeText: {
    fontSize: 12,
  },
  metaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  metaText: {
    fontSize: 12,
  },
  summaryText: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  detailBlock: {
    gap: 6,
  },
  detailContainer: {
    borderWidth: 1,
    padding: 10,
    gap: 8,
  },
  detailTopBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 6,
    borderBottomWidth: 1,
  },
  detailTopLabel: {
    fontSize: 11.5,
    fontWeight: "500",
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
  },
  detailText: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  expandTrigger: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 4,
    paddingVertical: 2,
  },
  expandLabel: {
    fontSize: 12,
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
  },
  proposalReason: {
    fontSize: 12,
    lineHeight: 17,
  },
  errorText: {
    fontSize: 12,
    lineHeight: 17,
  },
  actionBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
    width: "100%",
    paddingTop: 10,
    borderTopWidth: 1,
  },
  primaryActions: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  utilityActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  actionButton: {
    flex: 1,
    minWidth: 78,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    minHeight: 32,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
  },
  actionButtonText: {
    fontSize: 12.5,
    fontWeight: "500",
  },
  resolvedPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderWidth: 1,
  },
  resolvedText: {
    fontSize: 12,
    fontWeight: "500",
  },
  iconButton: {
    width: 30,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
});
