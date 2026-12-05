import type { PluginTheme } from "@getpaseo/plugin";
import {
  type PluginClientContext,
  type PluginTimelineItemProps,
} from "@getpaseo/plugin/client";
import { Icon, Markdown, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  WATCH_CONTEXT_RESTORED_KIND,
  WATCH_CONTEXT_RESTORED_VERSION,
  WATCH_DISPATCH_STATUS_KIND,
  WATCH_DISPATCH_STATUS_VERSION,
  WATCH_FORWARD_KIND,
  WATCH_FORWARD_VERSION,
  WATCH_HANDOFF_KIND,
  WATCH_HANDOFF_VERSION,
  WATCH_MEMORY_NOTICE_KIND,
  WATCH_MEMORY_NOTICE_VERSION,
  WATCH_PATROL_KIND,
  WATCH_PATROL_VERSION,
  WATCH_RECEIPT_KIND,
  WATCH_RECEIPT_VERSION,
  WatchContextRestoredTimelineDataSchema,
  WatchDispatchStatusTimelineDataSchema,
  WatchForwardTimelineDataSchema,
  WatchHandoffTimelineDataSchema,
  WatchMemoryNoticeTimelineDataSchema,
  WatchPatrolTimelineDataSchema,
  WatchReceiptTimelineDataSchema,
  parseWatchForwardMessage,
  parseWatchHandoffMessage,
  parseWatchPatrolMessage,
  parseWatchReceiptMessage,
  type WatchContextRestoredTimelineData,
  type WatchDispatchPhase,
  type WatchDispatchStatusTimelineData,
  type WatchForwardTimelineData,
  type WatchHandoffTimelineData,
  type WatchMemoryNoticeTimelineData,
  type WatchPatrolTimelineData,
  type WatchReceiptStatus,
  type WatchReceiptTimelineData,
  type WatchToolName,
} from "../shared/timelineCards";
import { getCategoryPresentation, getMemoryCategoryLabel } from "./watchTypes";

function formatClock(timestamp: Date | string | undefined): string {
  if (!timestamp) return "";
  const d = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (Number.isNaN(d.getTime())) return "";
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

function shortId(id: string | undefined): string {
  if (!id) return "";
  const trimmed = id.trim();
  return trimmed.length > 8 ? trimmed.slice(0, 8) : trimmed;
}

function getToolPresentation(tool: WatchToolName): {
  label: string;
  icon: string;
} {
  switch (tool) {
    case "watch_reply_agent":
      return { label: "回复传话", icon: "CornerDownLeft" };
    case "watch_dispatch_new_agent":
      return { label: "派发子代理", icon: "Bot" };
    case "watch_resolve_permission":
      return { label: "权限审批", icon: "Shield" };
  }
}

function getReceiptStatusPresentation(
  status: WatchReceiptStatus,
  theme: PluginTheme,
): { label: string; icon: string; color: string } {
  switch (status) {
    case "accepted":
      return { label: "已受理", icon: "Send", color: theme.colors.accent };
    case "queued":
      return { label: "排队中", icon: "Clock", color: theme.colors.statusWarning };
    case "running":
      return { label: "运行中", icon: "Play", color: theme.colors.statusSuccess };
    case "ok":
      return { label: "成功", icon: "CheckCircle", color: theme.colors.statusSuccess };
    case "blocked":
      return { label: "已阻塞", icon: "AlertTriangle", color: theme.colors.statusWarning };
    case "failed":
      return { label: "失败", icon: "AlertCircle", color: theme.colors.statusDanger };
  }
}

function getDispatchPhasePresentation(
  phase: WatchDispatchPhase,
  theme: PluginTheme,
): { label: string; icon: string; color: string } {
  switch (phase) {
    case "accepting":
      return { label: "受理中", icon: "Clock", color: theme.colors.foregroundMuted };
    case "accepted":
      return { label: "已受理", icon: "Send", color: theme.colors.accent };
    case "queued":
      return { label: "排队等待", icon: "Clock", color: theme.colors.statusWarning };
    case "running":
      return { label: "已开始运行", icon: "Play", color: theme.colors.statusSuccess };
    case "blocked_permission":
      return { label: "等待权限审批", icon: "Shield", color: theme.colors.statusWarning };
    case "stalled":
      return { label: "暂未启动", icon: "AlertTriangle", color: theme.colors.statusDanger };
    case "completed":
      return { label: "已完成", icon: "CheckCircle", color: theme.colors.statusSuccess };
    case "failed":
      return { label: "执行失败", icon: "AlertCircle", color: theme.colors.statusDanger };
  }
}

function getFriendlyPhaseLabel(phase: string | undefined): string | undefined {
  if (!phase) return undefined;
  switch (phase) {
    case "accepting":
      return "受理中";
    case "accepted":
      return "已受理";
    case "queued":
      return "排队中";
    case "running":
      return "运行中";
    case "blocked_permission":
      return "等待权限审批";
    case "stalled":
      return "暂未启动";
    case "completed":
      return "已完成";
    case "failed":
      return "失败";
    default:
      return phase;
  }
}

function getActionKindLabel(kind: WatchDispatchStatusTimelineData["actionKind"]): string {
  switch (kind) {
    case "reply":
      return "传话";
    case "dispatch":
      return "派发";
    case "permission":
      return "审批";
  }
}

function getDefaultPhaseSummary(phase: WatchDispatchPhase): string {
  switch (phase) {
    case "accepting":
      return "正在等待主机确认受理";
    case "accepted":
      return "主机已受理，等待启动回合";
    case "queued":
      return "前方有运行中回合，已进入队列";
    case "running":
      return "目标对话已开始运行";
    case "blocked_permission":
      return "等待权限审批中";
    case "stalled":
      return "长时间未启动，请留意目标状态";
    case "completed":
      return "回合已完成";
    case "failed":
      return "执行失败";
  }
}

function formatElapsed(sec: number | undefined): string {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) return "";
  if (sec < 60) return `${Math.round(sec)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return rem > 0 ? `${min}m ${rem}s` : `${min}m`;
}

function CopyIdChip({
  label,
  value,
  theme,
}: {
  label: string;
  value: string;
  theme: PluginTheme;
}) {
  const toast = useToast();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`复制 ${label} ${value}`}
      onPress={() => {
        void copyText(value)
          .then(() => {
            toast.show(`已复制 ${label}`, { variant: "info" });
          })
          .catch(() => {
            toast.error("复制失败");
          });
      }}
      style={({ pressed }) => [
        styles.metaChip,
        {
          backgroundColor: theme.colors.surface0,
          borderColor: theme.colors.border,
          opacity: pressed ? 0.72 : 1,
        },
      ]}
    >
      <Icon name="Copy" size={10} color={theme.colors.foregroundMuted} />
      <Text style={[styles.metaChipText, { color: theme.colors.foregroundMuted }]} numberOfLines={1}>
        {shortId(value)}
      </Text>
    </Pressable>
  );
}

function WatchReceiptCard({
  item,
  timestamp,
  theme,
  layout,
}: PluginTimelineItemProps<WatchReceiptTimelineData>) {
  const data = item.data;
  const toolInfo = getToolPresentation(data.tool);
  const statusInfo = getReceiptStatusPresentation(data.status, theme);
  const clock = formatClock(timestamp);
  const targetDisplay = data.agentTitle || (data.agentId ? `对话 ${shortId(data.agentId)}` : "");
  const isLong = data.message.length > 220 || data.message.split(/\r?\n/).length > 4;
  const [expanded, setExpanded] = useState(false);

  return (
    <View
      testID="paseo-watch-receipt-card"
      style={[
        styles.card,
        {
          backgroundColor: theme.colors.surface1,
          borderColor:
            data.status === "failed" ? theme.colors.statusDanger : theme.colors.border,
          paddingHorizontal: layout.compact ? 10 : 12,
          paddingVertical: layout.compact ? 9 : 10,
        },
      ]}
    >
      <View style={styles.headerRow}>
        <View style={styles.badgeCluster}>
          <View
            style={[
              styles.pill,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Icon name={toolInfo.icon} size={12} color={theme.colors.foreground} />
            <Text style={[styles.pillText, { color: theme.colors.foreground }]}>
              {toolInfo.label}
            </Text>
          </View>

          <View
            style={[
              styles.pill,
              {
                backgroundColor: theme.colors.surface0,
                borderColor: statusInfo.color,
              },
            ]}
          >
            <Icon name={statusInfo.icon} size={12} color={statusInfo.color} />
            <Text style={[styles.pillText, { color: statusInfo.color }]}>
              {(() => {
                const phaseLabel = getFriendlyPhaseLabel(data.phase);
                return phaseLabel && phaseLabel !== statusInfo.label
                  ? `${statusInfo.label} · ${phaseLabel}`
                  : statusInfo.label;
              })()}
            </Text>
          </View>

          {data.hostLabel ? (
            <View
              style={[
                styles.pill,
                {
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Icon name="Server" size={11} color={theme.colors.foregroundMuted} />
              <Text
                style={[styles.hostText, { color: theme.colors.foregroundMuted }]}
                numberOfLines={1}
              >
                {data.hostLabel}
              </Text>
            </View>
          ) : null}
        </View>

        <View style={styles.headerRight}>
          {data.dispatchId ? (
            <CopyIdChip label="派发 ID" value={data.dispatchId} theme={theme} />
          ) : null}
          {clock ? (
            <Text style={[styles.timeText, { color: theme.colors.foregroundMuted }]}>{clock}</Text>
          ) : null}
        </View>
      </View>

      {targetDisplay || data.workspaceName || data.agentId ? (
        <View
          style={[
            styles.targetBar,
            {
              backgroundColor: theme.colors.surface0,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <View style={styles.targetLeft}>
            <Icon name="MessageSquare" size={12} color={theme.colors.foregroundMuted} />
            <Text
              style={[styles.targetTitle, { color: theme.colors.foreground }]}
              numberOfLines={1}
            >
              {targetDisplay || "目标对话"}
            </Text>
            {data.workspaceName ? (
              <View style={styles.workspaceInline}>
                <Icon name="Folder" size={11} color={theme.colors.foregroundMuted} />
                <Text
                  style={[styles.workspaceText, { color: theme.colors.foregroundMuted }]}
                  numberOfLines={1}
                >
                  {data.workspaceName}
                </Text>
              </View>
            ) : null}
          </View>

          {data.agentId ? (
            <CopyIdChip label="对话 ID" value={data.agentId} theme={theme} />
          ) : null}
        </View>
      ) : null}

      <View style={styles.bodyWrap}>
        <Text
          style={[
            styles.bodyText,
            {
              color:
                data.status === "failed" ? theme.colors.statusDanger : theme.colors.foreground,
            },
          ]}
          numberOfLines={isLong && !expanded ? 4 : undefined}
        >
          {data.message}
        </Text>

        {isLong ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={expanded ? "收起回执详情" : "展开回执详情"}
            onPress={() => setExpanded((prev) => !prev)}
            style={({ pressed }) => [styles.expandBtn, { opacity: pressed ? 0.72 : 1 }]}
          >
            <Icon
              name={expanded ? "ChevronUp" : "ChevronDown"}
              size={12}
              color={theme.colors.accent}
            />
            <Text style={[styles.expandBtnText, { color: theme.colors.accent }]}>
              {expanded ? "收起" : "展开详情"}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function WatchForwardCard({
  item,
  timestamp,
  theme,
  layout,
}: PluginTimelineItemProps<WatchForwardTimelineData>) {
  const data = item.data;
  const presentation = getCategoryPresentation(data.category, theme);
  const clock = formatClock(timestamp);
  const lines = data.body.split(/\r?\n/);
  const isLong = data.body.length > 360 || lines.length > 7;
  const [expanded, setExpanded] = useState(false);

  const previewBody = isLong && !expanded ? `${data.body.slice(0, 320).trimEnd()}…` : data.body;

  return (
    <View
      testID="paseo-watch-forward-card"
      style={[
        styles.card,
        {
          backgroundColor: theme.colors.surface1,
          borderColor:
            data.category === "failed"
              ? theme.colors.statusDanger
              : data.category === "permission"
                ? theme.colors.statusWarning
                : theme.colors.border,
          paddingHorizontal: layout.compact ? 10 : 12,
          paddingVertical: layout.compact ? 9 : 10,
        },
      ]}
    >
      <View style={styles.headerRow}>
        <View style={styles.badgeCluster}>
          <View
            style={[
              styles.pill,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: presentation.color,
              },
            ]}
          >
            <Icon name={presentation.icon} size={12} color={presentation.color} />
            <Text style={[styles.pillText, { color: presentation.color }]}>
              {`星台回传 · ${data.categoryLabel || presentation.label}`}
            </Text>
          </View>

          {data.hostLabel ? (
            <View
              style={[
                styles.pill,
                {
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Icon name="Server" size={11} color={theme.colors.foregroundMuted} />
              <Text
                style={[styles.hostText, { color: theme.colors.foregroundMuted }]}
                numberOfLines={1}
              >
                {data.hostLabel}
              </Text>
            </View>
          ) : null}
        </View>

        <View style={styles.headerRight}>
          {data.dispatchId ? (
            <CopyIdChip label="派发 ID" value={data.dispatchId} theme={theme} />
          ) : null}
          {clock ? (
            <Text style={[styles.timeText, { color: theme.colors.foregroundMuted }]}>{clock}</Text>
          ) : null}
        </View>
      </View>

      <View
        style={[
          styles.targetBar,
          {
            backgroundColor: theme.colors.surface0,
            borderColor: theme.colors.border,
          },
        ]}
      >
        <View style={styles.targetLeft}>
          <Icon name="MessageSquare" size={12} color={theme.colors.foregroundMuted} />
          <Text style={[styles.targetTitle, { color: theme.colors.foreground }]} numberOfLines={1}>
            {data.agentTitle}
          </Text>
        </View>
        {data.agentId ? (
          <CopyIdChip label="对话 ID" value={data.agentId} theme={theme} />
        ) : null}
      </View>

      <View
        style={[
          styles.forwardBodyBox,
          {
            backgroundColor: theme.colors.surface0,
            borderColor: theme.colors.border,
          },
        ]}
      >
        <Markdown>{previewBody}</Markdown>
        {isLong ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={expanded ? "收起回传正文" : "展开完整回传"}
            onPress={() => setExpanded((prev) => !prev)}
            style={({ pressed }) => [styles.expandBtn, { opacity: pressed ? 0.72 : 1 }]}
          >
            <Icon
              name={expanded ? "ChevronUp" : "ChevronDown"}
              size={12}
              color={theme.colors.accent}
            />
            <Text style={[styles.expandBtnText, { color: theme.colors.accent }]}>
              {expanded ? "收起全文" : "展开完整回传"}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function WatchDispatchStatusBar({
  item,
  timestamp,
  theme,
  layout,
}: PluginTimelineItemProps<WatchDispatchStatusTimelineData>) {
  const data = item.data;
  const phaseInfo = getDispatchPhasePresentation(data.phase, theme);
  const elapsed = formatElapsed(data.elapsedSec);
  const clock = formatClock(timestamp);
  const origin = data.hostLabel ? `${data.hostLabel} / ${data.agentTitle}` : data.agentTitle;

  return (
    <View
      testID="paseo-watch-dispatch-status-bar"
      style={[
        styles.statusStrip,
        {
          backgroundColor: theme.colors.surface1,
          borderColor:
            data.phase === "stalled" || data.phase === "failed"
              ? theme.colors.statusDanger
              : data.phase === "blocked_permission" || data.phase === "queued"
                ? theme.colors.statusWarning
                : theme.colors.border,
          paddingHorizontal: layout.compact ? 10 : 12,
          paddingVertical: 7,
        },
      ]}
    >
      <View style={styles.statusStripMain}>
        <View
          style={[
            styles.pill,
            {
              backgroundColor: theme.colors.surface0,
              borderColor: phaseInfo.color,
            },
          ]}
        >
          <Icon name={phaseInfo.icon} size={11} color={phaseInfo.color} />
          <Text style={[styles.statusStripBadge, { color: phaseInfo.color }]}>
            {`${getActionKindLabel(data.actionKind)} · ${phaseInfo.label}`}
          </Text>
        </View>

        <Text
          style={[styles.statusStripTarget, { color: theme.colors.foreground }]}
          numberOfLines={1}
        >
          {origin}
        </Text>

        {(() => {
          const cleanSummary =
            data.summary && data.summary !== data.phase
              ? data.summary
              : getDefaultPhaseSummary(data.phase);
          return cleanSummary ? (
            <Text
              style={[styles.statusStripSummary, { color: theme.colors.foregroundMuted }]}
              numberOfLines={2}
            >
              {cleanSummary}
            </Text>
          ) : null;
        })()}
      </View>

      <View style={styles.headerRight}>
        {elapsed ? (
          <Text
            style={[
              styles.elapsedTag,
              {
                color: theme.colors.foregroundMuted,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface0,
              },
            ]}
          >
            {elapsed}
          </Text>
        ) : null}
        {data.dispatchId ? (
          <CopyIdChip label="派发 ID" value={data.dispatchId} theme={theme} />
        ) : null}
        {clock ? (
          <Text style={[styles.timeText, { color: theme.colors.foregroundMuted }]}>{clock}</Text>
        ) : null}
      </View>
    </View>
  );
}

function WatchHandoffCard({
  item,
  timestamp,
  theme,
  layout,
}: PluginTimelineItemProps<WatchHandoffTimelineData>) {
  const data = item.data;
  const clock = formatClock(timestamp);
  const origin = data.hostLabel ? `${data.hostLabel} / ${data.agentTitle}` : data.agentTitle;

  return (
    <View
      testID="paseo-watch-handoff-card"
      style={[
        styles.card,
        {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
          paddingHorizontal: layout.compact ? 10 : 12,
          paddingVertical: layout.compact ? 9 : 10,
        },
      ]}
    >
      <View style={styles.headerRow}>
        <View style={styles.badgeCluster}>
          <View
            style={[
              styles.pill,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.accent,
              },
            ]}
          >
            <Icon name="Bot" size={12} color={theme.colors.accent} />
            <Text style={[styles.pillText, { color: theme.colors.accent }]}>
              转交事件
            </Text>
          </View>
          <Text style={[styles.targetTitle, { color: theme.colors.foreground }]} numberOfLines={1}>
            {origin}
          </Text>
        </View>

        <View style={styles.headerRight}>
          <CopyIdChip label="对话 ID" value={data.agentId} theme={theme} />
          {clock ? (
            <Text style={[styles.timeText, { color: theme.colors.foregroundMuted }]}>{clock}</Text>
          ) : null}
        </View>
      </View>

      {data.userText ? (
        <View style={styles.bodyWrap}>
          <Markdown>{data.userText}</Markdown>
        </View>
      ) : null}
    </View>
  );
}

function WatchContextRestoredCard({
  item,
  timestamp,
  theme,
  layout,
}: PluginTimelineItemProps<WatchContextRestoredTimelineData>) {
  const data = item.data;
  const clock = formatClock(timestamp);
  const [expanded, setExpanded] = useState(false);
  const hasSummary = Boolean(data.summary.trim());
  const isLong = data.summary.length > 180 || data.summary.split(/\r?\n/).length > 4;

  const stats: string[] = [];
  if (data.turnCount > 0) stats.push(`对话 ${data.turnCount} 轮`);
  if (data.activeDispatchCount > 0) stats.push(`待回传 ${data.activeDispatchCount}`);
  if (data.recentDispatchCount > 0) stats.push(`近期派发 ${data.recentDispatchCount}`);
  if (data.memoryCount > 0) stats.push(`记忆 ${data.memoryCount} 条`);

  return (
    <View
      testID="paseo-watch-context-restored-card"
      style={[
        styles.card,
        {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
          paddingHorizontal: layout.compact ? 10 : 12,
          paddingVertical: layout.compact ? 9 : 10,
        },
      ]}
    >
      <View style={styles.headerRow}>
        <View style={styles.badgeCluster}>
          <View
            style={[
              styles.pill,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.accent,
              },
            ]}
          >
            <Icon name="History" size={12} color={theme.colors.accent} />
            <Text style={[styles.pillText, { color: theme.colors.accent }]}>
              {data.reason ? `上下文已恢复 · ${data.reason}` : "上下文已恢复"}
            </Text>
          </View>

          {stats.map((label) => (
            <View
              key={label}
              style={[
                styles.pill,
                {
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Text style={[styles.hostText, { color: theme.colors.foregroundMuted }]}>
                {label}
              </Text>
            </View>
          ))}
        </View>

        <View style={styles.headerRight}>
          {data.previousBotId ? (
            <CopyIdChip label="原 Bot ID" value={data.previousBotId} theme={theme} />
          ) : null}
          {clock ? (
            <Text style={[styles.timeText, { color: theme.colors.foregroundMuted }]}>{clock}</Text>
          ) : null}
        </View>
      </View>

      {hasSummary ? (
        <View style={styles.bodyWrap}>
          <Text
            style={[styles.bodyText, { color: theme.colors.foregroundMuted }]}
            numberOfLines={isLong && !expanded ? 3 : undefined}
          >
            {data.summary}
          </Text>
          {isLong ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={expanded ? "收起恢复上下文摘要" : "展开恢复上下文摘要"}
              onPress={() => setExpanded((prev) => !prev)}
              style={({ pressed }) => [styles.expandBtn, { opacity: pressed ? 0.72 : 1 }]}
            >
              <Icon
                name={expanded ? "ChevronUp" : "ChevronDown"}
                size={12}
                color={theme.colors.accent}
              />
              <Text style={[styles.expandBtnText, { color: theme.colors.accent }]}>
                {expanded ? "收起" : "查看恢复摘要"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function WatchMemoryNoticeBar({
  item,
  timestamp,
  theme,
  layout,
}: PluginTimelineItemProps<WatchMemoryNoticeTimelineData>) {
  const data = item.data;
  const clock = formatClock(timestamp);
  const opMeta =
    data.operation === "deleted"
      ? { label: "记忆已移除", icon: "Trash2", color: theme.colors.statusWarning }
      : data.operation === "updated"
        ? { label: "记忆已更新", icon: "Bookmark", color: theme.colors.accent }
        : { label: "记忆已写入", icon: "Bookmark", color: theme.colors.statusSuccess };
  const categoryLabel = getMemoryCategoryLabel(data.category);

  return (
    <View
      testID="paseo-watch-memory-notice-bar"
      style={[
        styles.statusStrip,
        {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
          paddingHorizontal: layout.compact ? 10 : 12,
          paddingVertical: 7,
        },
      ]}
    >
      <View style={styles.statusStripMain}>
        <View
          style={[
            styles.pill,
            {
              backgroundColor: theme.colors.surface0,
              borderColor: opMeta.color,
            },
          ]}
        >
          <Icon name={opMeta.icon} size={11} color={opMeta.color} />
          <Text style={[styles.statusStripBadge, { color: opMeta.color }]}>
            {opMeta.label}
          </Text>
        </View>

        <View
          style={[
            styles.pill,
            {
              backgroundColor: theme.colors.surface0,
              borderColor:
                data.category === "goal" ? theme.colors.accent : theme.colors.border,
            },
          ]}
        >
          <Text
            style={[
              styles.hostText,
              {
                color:
                  data.category === "goal"
                    ? theme.colors.accent
                    : theme.colors.foregroundMuted,
              },
            ]}
          >
            {data.scope ? `${categoryLabel} · ${data.scope}` : categoryLabel}
          </Text>
        </View>

        <Text
          style={[styles.statusStripTarget, { color: theme.colors.foreground }]}
          numberOfLines={1}
        >
          {data.key}
        </Text>

        {data.content ? (
          <Text
            style={[styles.statusStripSummary, { color: theme.colors.foregroundMuted }]}
            numberOfLines={2}
          >
            {data.content}
          </Text>
        ) : null}
      </View>

      {clock ? (
        <Text style={[styles.timeText, { color: theme.colors.foregroundMuted }]}>{clock}</Text>
      ) : null}
    </View>
  );
}

function WatchPatrolCard({
  item,
  timestamp,
  theme,
  layout,
}: PluginTimelineItemProps<WatchPatrolTimelineData>) {
  const data = item.data;
  const clock = formatClock(timestamp);
  const dueClock = formatClock(data.dueAt);

  return (
    <View
      testID="paseo-watch-patrol-card"
      style={[
        styles.statusStrip,
        {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
          paddingHorizontal: layout.compact ? 10 : 12,
          paddingVertical: 7,
        },
      ]}
    >
      <View style={styles.statusStripMain}>
        <View
          style={[
            styles.pill,
            {
              backgroundColor: theme.colors.surface0,
              borderColor: theme.colors.accent,
            },
          ]}
        >
          <Icon name="Clock" size={11} color={theme.colors.accent} />
          <Text style={[styles.statusStripBadge, { color: theme.colors.accent }]}>
            星台巡检
          </Text>
        </View>

        {data.reason ? (
          <Text
            style={[styles.statusStripTarget, { color: theme.colors.foreground }]}
            numberOfLines={1}
          >
            {data.reason}
          </Text>
        ) : null}

        <Text
          style={[styles.statusStripSummary, { color: theme.colors.foregroundMuted }]}
          numberOfLines={2}
        >
          {data.body}
        </Text>
      </View>

      <View style={styles.headerRight}>
        {dueClock ? (
          <Text
            style={[
              styles.elapsedTag,
              {
                color: theme.colors.foregroundMuted,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface0,
              },
            ]}
          >
            {`预定 ${dueClock}`}
          </Text>
        ) : null}
        {clock ? (
          <Text style={[styles.timeText, { color: theme.colors.foregroundMuted }]}>{clock}</Text>
        ) : null}
      </View>
    </View>
  );
}

export function contributeWatchTimelineCards(client: PluginClientContext): () => void {
  const removeTransformer = client.addTimelineTransformer({
    id: "paseo-watch-system-messages",
    query: { itemType: "user_message" },
    transform: ({ item }) => {
      const text = item.text ?? "";
      const receipt = parseWatchReceiptMessage(text);
      if (receipt) {
        return {
          items: [
            {
              type: "plugin",
              kind: WATCH_RECEIPT_KIND,
              version: WATCH_RECEIPT_VERSION,
              data: receipt,
            },
          ],
        };
      }
      const forward = parseWatchForwardMessage(text);
      if (forward) {
        return {
          items: [
            {
              type: "plugin",
              kind: WATCH_FORWARD_KIND,
              version: WATCH_FORWARD_VERSION,
              data: forward,
            },
          ],
        };
      }
      const handoff = parseWatchHandoffMessage(text);
      if (handoff) {
        return {
          items: [
            {
              type: "plugin",
              kind: WATCH_HANDOFF_KIND,
              version: WATCH_HANDOFF_VERSION,
              data: handoff,
            },
          ],
        };
      }
      const patrol = parseWatchPatrolMessage(text);
      if (patrol) {
        return {
          items: [
            {
              type: "plugin",
              kind: WATCH_PATROL_KIND,
              version: WATCH_PATROL_VERSION,
              data: patrol,
            },
          ],
        };
      }
      return undefined;
    },
  });

  const removeReceiptRenderer = client.addTimelineRenderer({
    kind: WATCH_RECEIPT_KIND,
    version: WATCH_RECEIPT_VERSION,
    schema: WatchReceiptTimelineDataSchema,
    Component: WatchReceiptCard,
  });

  const removeForwardRenderer = client.addTimelineRenderer({
    kind: WATCH_FORWARD_KIND,
    version: WATCH_FORWARD_VERSION,
    schema: WatchForwardTimelineDataSchema,
    Component: WatchForwardCard,
  });

  const removeStatusRenderer = client.addTimelineRenderer({
    kind: WATCH_DISPATCH_STATUS_KIND,
    version: WATCH_DISPATCH_STATUS_VERSION,
    schema: WatchDispatchStatusTimelineDataSchema,
    Component: WatchDispatchStatusBar,
  });

  const removeHandoffRenderer = client.addTimelineRenderer({
    kind: WATCH_HANDOFF_KIND,
    version: WATCH_HANDOFF_VERSION,
    schema: WatchHandoffTimelineDataSchema,
    Component: WatchHandoffCard,
  });

  const removeContextRestoredRenderer = client.addTimelineRenderer({
    kind: WATCH_CONTEXT_RESTORED_KIND,
    version: WATCH_CONTEXT_RESTORED_VERSION,
    schema: WatchContextRestoredTimelineDataSchema,
    Component: WatchContextRestoredCard,
  });

  const removeMemoryNoticeRenderer = client.addTimelineRenderer({
    kind: WATCH_MEMORY_NOTICE_KIND,
    version: WATCH_MEMORY_NOTICE_VERSION,
    schema: WatchMemoryNoticeTimelineDataSchema,
    Component: WatchMemoryNoticeBar,
  });

  const removePatrolRenderer = client.addTimelineRenderer({
    kind: WATCH_PATROL_KIND,
    version: WATCH_PATROL_VERSION,
    schema: WatchPatrolTimelineDataSchema,
    Component: WatchPatrolCard,
  });

  return () => {
    removePatrolRenderer();
    removeMemoryNoticeRenderer();
    removeContextRestoredRenderer();
    removeHandoffRenderer();
    removeStatusRenderer();
    removeForwardRenderer();
    removeReceiptRenderer();
    removeTransformer();
  };
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    gap: 8,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 6,
  },
  badgeCluster: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    flexShrink: 1,
    minWidth: 0,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderWidth: 1,
  },
  pillText: {
    fontSize: 11.5,
    fontWeight: "600",
  },
  hostText: {
    fontSize: 11.5,
    fontWeight: "500",
    maxWidth: 120,
  },
  timeText: {
    fontSize: 11,
  },
  metaChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderWidth: 1,
  },
  metaChipText: {
    fontSize: 10.5,
    fontWeight: "500",
  },
  targetBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderWidth: 1,
  },
  targetLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
    flexWrap: "wrap",
  },
  targetTitle: {
    fontSize: 12.5,
    fontWeight: "600",
    flexShrink: 1,
    minWidth: 0,
  },
  workspaceInline: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    maxWidth: 180,
  },
  workspaceText: {
    fontSize: 11.5,
    flexShrink: 1,
    minWidth: 0,
  },
  bodyWrap: {
    gap: 6,
  },
  bodyText: {
    fontSize: 12.5,
    lineHeight: 19,
  },
  forwardBodyBox: {
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 6,
  },
  expandBtn: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 4,
    paddingVertical: 2,
  },
  expandBtnText: {
    fontSize: 11.5,
    fontWeight: "500",
  },
  statusStrip: {
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
  },
  statusStripMain: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  statusStripBadge: {
    fontSize: 11,
    fontWeight: "600",
  },
  statusStripTarget: {
    fontSize: 12,
    fontWeight: "600",
    flexShrink: 1,
    minWidth: 0,
  },
  statusStripSummary: {
    fontSize: 12,
    flexShrink: 1,
    minWidth: 0,
  },
  elapsedTag: {
    fontSize: 10.5,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderWidth: 1,
  },
});
