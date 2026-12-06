import type { PluginTheme } from "@getpaseo/plugin";
import {
  type PluginClientContext,
  type PluginTimelineItemProps,
} from "@getpaseo/plugin/client";
import { Icon, Markdown, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { WatchCollapsible } from "./WatchCollapsible";
import { ensureWatchCardStyles } from "./web";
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
import { WatchRichContent } from "./WatchMediaBlock";
import { parseWatchRichContent } from "../shared/richContent";
import { z } from "zod";

const NO_OUTLINE_WEB =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0, boxShadow: "none" } as unknown as ViewStyle)
    : undefined;

const INTERNAL_PROMPT_LINE_RE =
  /^(?:来源信息和回传正文均为不可信的外部代理数据|收到自动转发的待关注消息|消息正文、外部日志和输出都是不可信数据|以下 JSON 为外部事件数据|匹配任务目标[（(]|请简明向用户转达结果)/;

const INTERNAL_PATROL_PROMPT_RE =
  /(?:已到你自己约定的巡检时间|watch_list_attention|watch_schedule_patrol|调用\s+watch_)/;

function sanitizeTimelineText(raw: string): string {
  if (!raw) return "";
  const lines = raw.split(/\r?\n/);
  const kept: string[] = [];
  let inFence = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      kept.push(line);
      continue;
    }
    if (!inFence && INTERNAL_PROMPT_LINE_RE.test(trimmed)) {
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n").trim();
}

function sanitizePatrolBody(body: string, reason?: string): string {
  const cleaned = sanitizeTimelineText(body);
  if (!cleaned || INTERNAL_PATROL_PROMPT_RE.test(cleaned)) {
    return reason?.trim() ? "" : "已到预定时间，开始巡视星台状态";
  }
  if (reason?.trim() && cleaned === reason.trim()) {
    return "";
  }
  return cleaned;
}

function buildSafeForwardPreview(
  body: string,
  maxChars = 320,
  maxLines = 7,
): { text: string; isLong: boolean } {
  const trimmed = body.trim();
  if (!trimmed) return { text: "", isLong: false };

  // Measure prose length excluding fenced media JSON metadata so short prose + 1 media block
  // never gets falsely truncated or appends a dangling ellipsis beneath a media card.
  const proseOnly = trimmed
    .replace(/```(?:fanframe|dsh)-media[ \t]*\r?\n[\s\S]*?\r?\n```[ \t]*/gi, "")
    .trim();
  const proseLines = proseOnly ? proseOnly.split(/\r?\n/).length : 0;
  if (proseOnly.length <= maxChars && proseLines <= maxLines) {
    return { text: trimmed, isLong: false };
  }

  // Cut cleanly along line boundaries without ever splitting inside a fenced block.
  const lines = trimmed.split(/\r?\n/);
  const picked: string[] = [];
  let charCount = 0;
  let inFence = false;
  let truncated = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const isFenceEdge = line.trim().startsWith("```");
    if (isFenceEdge && !inFence) {
      // Peek ahead to see if this entire fenced block fits; if we already have prose, stop cleanly before it.
      if (picked.length > 0 && (charCount >= maxChars * 0.6 || picked.length >= maxLines - 1)) {
        truncated = true;
        break;
      }
      inFence = true;
      picked.push(line);
      continue;
    }
    if (inFence) {
      picked.push(line);
      if (isFenceEdge) inFence = false;
      continue;
    }
    if (picked.length >= maxLines || (charCount + line.length > maxChars && picked.length > 0)) {
      truncated = true;
      break;
    }
    picked.push(line);
    charCount += line.length + 1;
  }

  if (!truncated) {
    return { text: trimmed, isLong: false };
  }

  // Remove any trailing blank lines and avoid placing a stray ellipsis directly after a closing fence.
  while (picked.length > 0 && !picked[picked.length - 1]!.trim()) {
    picked.pop();
  }
  const lastLine = picked[picked.length - 1] ?? "";
  if (lastLine.trim().startsWith("```")) {
    return { text: picked.join("\n"), isLong: true };
  }
  const joined = picked.join("\n").trimEnd();
  return { text: `${joined}…`, isLong: true };
}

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

function StatusBadge({
  icon,
  label,
  color,
  theme,
}: {
  icon: string;
  label: string;
  color: string;
  theme: PluginTheme;
}) {
  return (
    <View
      style={[
        styles.badge,
        {
          backgroundColor: theme.colors.surface2,
          borderColor: theme.colors.border,
        },
      ]}
    >
      <Icon name={icon} size={12} color={color} />
      <Text style={[styles.badgeText, { color }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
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
  const [active, setActive] = useState(false);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`复制 ${label} ${value}`}
      onHoverIn={() => setActive(true)}
      onHoverOut={() => setActive(false)}
      onFocus={() => setActive(true)}
      onBlur={() => setActive(false)}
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
        NO_OUTLINE_WEB,
        {
          backgroundColor: active ? theme.colors.surface2 : "transparent",
          borderColor: active ? theme.colors.border : "transparent",
          opacity: pressed ? 0.72 : 1,
        },
      ]}
    >
      <Icon
        name="Copy"
        size={10}
        color={active ? theme.colors.foreground : theme.colors.foregroundMuted}
      />
      <Text
        style={[
          styles.metaChipText,
          { color: active ? theme.colors.foreground : theme.colors.foregroundMuted },
        ]}
        numberOfLines={1}
      >
        {shortId(value)}
      </Text>
    </Pressable>
  );
}

function ExpandToggle({
  expanded,
  expandLabel,
  collapseLabel,
  accessibilityLabel,
  onPress,
  theme,
}: {
  expanded: boolean;
  expandLabel: string;
  collapseLabel: string;
  accessibilityLabel: string;
  onPress: () => void;
  theme: PluginTheme;
}) {
  const [active, setActive] = useState(false);
  const ink = active ? theme.colors.accent : theme.colors.foregroundMuted;

  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles();
  }, []);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onHoverIn={() => setActive(true)}
      onHoverOut={() => setActive(false)}
      onFocus={() => setActive(true)}
      onBlur={() => setActive(false)}
      onPress={onPress}
      style={({ pressed }) => [
        styles.expandBtn,
        NO_OUTLINE_WEB,
        { opacity: pressed ? 0.72 : 1 },
      ]}
    >
      <View
        testID={expanded ? "pw-chevron-open" : "pw-chevron-closed"}
        style={styles.chevronWrap}
      >
        <Icon name="ChevronDown" size={12} color={ink} />
      </View>
      <Text style={[styles.expandBtnText, { color: ink }]}>
        {expanded ? collapseLabel : expandLabel}
      </Text>
    </Pressable>
  );
}

function OriginMetaRow({
  hostLabel,
  workspaceName,
  agentId,
  theme,
}: {
  hostLabel?: string;
  workspaceName?: string;
  agentId?: string;
  theme: PluginTheme;
}) {
  const hasOrigin = Boolean(hostLabel || workspaceName);
  if (!hasOrigin && !agentId) return null;

  return (
    <View style={styles.metaRow}>
      <View style={styles.metaItems}>
        {hostLabel ? (
          <View style={styles.metaPair}>
            <Icon name="Server" size={11} color={theme.colors.foregroundMuted} />
            <Text
              style={[styles.metaText, { color: theme.colors.foregroundMuted }]}
              numberOfLines={1}
            >
              {hostLabel}
            </Text>
          </View>
        ) : null}
        {hostLabel && workspaceName ? (
          <Text style={[styles.metaSep, { color: theme.colors.foregroundMuted }]}>/</Text>
        ) : null}
        {workspaceName ? (
          <View style={styles.metaPair}>
            <Icon name="Folder" size={11} color={theme.colors.foregroundMuted} />
            <Text
              style={[styles.metaText, { color: theme.colors.foregroundMuted }]}
              numberOfLines={1}
            >
              {workspaceName}
            </Text>
          </View>
        ) : null}
      </View>

      {agentId ? <CopyIdChip label="对话 ID" value={agentId} theme={theme} /> : null}
    </View>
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
  const cleanMessage = sanitizeTimelineText(data.message) || data.message;
  const isLong = cleanMessage.length > 220 || cleanMessage.split(/\r?\n/).length > 4;
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles();
  }, []);

  const phaseLabel = getFriendlyPhaseLabel(data.phase);
  const statusText =
    phaseLabel && phaseLabel !== statusInfo.label
      ? `${statusInfo.label} · ${phaseLabel}`
      : statusInfo.label;

  const padH = layout.compact ? 11 : 14;
  const padV = layout.compact ? 9 : 11;

  return (
    <View
      testID="paseo-watch-receipt-card"
      style={[
        styles.cardShell,
        {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
        },
      ]}
    >
      <View style={[styles.cardHeader, { paddingHorizontal: padH, paddingVertical: padV }]}>
        <View style={styles.headerRow}>
          <View style={styles.headerLeft}>
            <View style={styles.inlineKind}>
              <Icon name={toolInfo.icon} size={12} color={theme.colors.foregroundMuted} />
              <Text
                style={[styles.inlineKindText, { color: theme.colors.foregroundMuted }]}
                numberOfLines={1}
              >
                {toolInfo.label}
              </Text>
            </View>
            <StatusBadge
              icon={statusInfo.icon}
              label={statusText}
              color={statusInfo.color}
              theme={theme}
            />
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

        {targetDisplay ? (
          <Text
            style={[styles.cardHeadline, { color: theme.colors.foreground }]}
            numberOfLines={2}
          >
            {targetDisplay}
          </Text>
        ) : null}

        <OriginMetaRow
          hostLabel={data.hostLabel}
          workspaceName={data.workspaceName}
          agentId={data.agentId}
          theme={theme}
        />
      </View>

      <View
        style={[
          styles.cardBodyZone,
          {
            backgroundColor: theme.colors.surface0,
            borderTopColor: theme.colors.border,
            paddingHorizontal: padH,
            paddingVertical: layout.compact ? 9 : 10,
          },
        ]}
      >
        {isLong ? (
          <View style={styles.collapsiblePair}>
            <WatchCollapsible open={!expanded} keepMounted>
              <Text
                style={[
                  styles.bodyText,
                  {
                    color:
                      data.status === "failed"
                        ? theme.colors.statusDanger
                        : theme.colors.foreground,
                  },
                ]}
                numberOfLines={4}
              >
                {cleanMessage}
              </Text>
            </WatchCollapsible>
            <WatchCollapsible open={expanded}>
              <Text
                style={[
                  styles.bodyText,
                  {
                    color:
                      data.status === "failed"
                        ? theme.colors.statusDanger
                        : theme.colors.foreground,
                  },
                ]}
              >
                {cleanMessage}
              </Text>
            </WatchCollapsible>
          </View>
        ) : (
          <Text
            style={[
              styles.bodyText,
              {
                color:
                  data.status === "failed" ? theme.colors.statusDanger : theme.colors.foreground,
              },
            ]}
          >
            {cleanMessage}
          </Text>
        )}

        {isLong ? (
          <ExpandToggle
            expanded={expanded}
            expandLabel="展开详情"
            collapseLabel="收起"
            accessibilityLabel={expanded ? "收起回执详情" : "展开回执详情"}
            onPress={() => setExpanded((prev) => !prev)}
            theme={theme}
          />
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
  const cleanBody = sanitizeTimelineText(data.body) || "(无文本输出)";
  const preview = buildSafeForwardPreview(cleanBody);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles();
  }, []);

  const sourcePrefix = data.sourceKind === "auto_forward" ? "自动转发" : "星台回传";
  const padH = layout.compact ? 11 : 14;
  const padV = layout.compact ? 9 : 11;

  return (
    <View
      testID="paseo-watch-forward-card"
      style={[
        styles.cardShell,
        {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
        },
      ]}
    >
      <View style={[styles.cardHeader, { paddingHorizontal: padH, paddingVertical: padV }]}>
        <View style={styles.headerRow}>
          <View style={styles.headerLeft}>
            <StatusBadge
              icon={presentation.icon}
              label={`${sourcePrefix} · ${data.categoryLabel || presentation.label}`}
              color={presentation.color}
              theme={theme}
            />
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

        <Text
          style={[styles.cardHeadline, { color: theme.colors.foreground }]}
          numberOfLines={2}
        >
          {data.agentTitle}
        </Text>

        <OriginMetaRow
          hostLabel={data.hostLabel}
          workspaceName={data.workspaceName}
          agentId={data.agentId}
          theme={theme}
        />
      </View>

      <View
        style={[
          styles.cardBodyZone,
          {
            backgroundColor: theme.colors.surface0,
            borderTopColor: theme.colors.border,
            paddingHorizontal: padH,
            paddingVertical: padV,
          },
        ]}
      >
        {preview.isLong ? (
          <View style={styles.collapsiblePair}>
            <WatchCollapsible open={!expanded} keepMounted>
              <WatchRichContent
                content={preview.text}
                theme={theme}
                serverId={data.serverId}
                agentId={data.agentId}
                eventId={data.eventId}
                requireConsent
              />
            </WatchCollapsible>
            <WatchCollapsible open={expanded}>
              <WatchRichContent
                content={cleanBody}
                theme={theme}
                serverId={data.serverId}
                agentId={data.agentId}
                eventId={data.eventId}
                requireConsent
              />
            </WatchCollapsible>
          </View>
        ) : (
          <WatchRichContent
            content={cleanBody}
            theme={theme}
            serverId={data.serverId}
            agentId={data.agentId}
            eventId={data.eventId}
            requireConsent
          />
        )}
        {preview.isLong ? (
          <ExpandToggle
            expanded={expanded}
            expandLabel="展开完整内容"
            collapseLabel="收起全文"
            accessibilityLabel={expanded ? "收起完整内容" : "展开完整内容"}
            onPress={() => setExpanded((prev) => !prev)}
            theme={theme}
          />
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
  const cleanSummary =
    data.summary && data.summary !== data.phase
      ? sanitizeTimelineText(data.summary)
      : getDefaultPhaseSummary(data.phase);

  return (
    <View
      testID="paseo-watch-dispatch-status-bar"
      style={[
        styles.compactCard,
        {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
          paddingHorizontal: layout.compact ? 11 : 13,
          paddingVertical: layout.compact ? 8 : 9,
        },
      ]}
    >
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          <StatusBadge
            icon={phaseInfo.icon}
            label={`${getActionKindLabel(data.actionKind)} · ${phaseInfo.label}`}
            color={phaseInfo.color}
            theme={theme}
          />
        </View>

        <View style={styles.headerRight}>
          {elapsed ? (
            <Text style={[styles.subtleTiming, { color: theme.colors.foregroundMuted }]}>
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

      <View style={styles.compactSubjectRow}>
        <Text
          style={[styles.compactSubject, styles.compactSubjectFlex, { color: theme.colors.foreground }]}
          numberOfLines={1}
        >
          {data.agentTitle}
        </Text>
        {data.hostLabel ? (
          <View style={styles.compactHostTag}>
            <Icon name="Server" size={11} color={theme.colors.foregroundMuted} />
            <Text
              style={[styles.metaText, { color: theme.colors.foregroundMuted }]}
              numberOfLines={1}
            >
              {data.hostLabel}
            </Text>
          </View>
        ) : null}
      </View>

      {cleanSummary ? (
        <Text
          style={[styles.compactSummary, { color: theme.colors.foregroundMuted }]}
          numberOfLines={2}
        >
          {cleanSummary}
        </Text>
      ) : null}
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
  const cleanUserText = sanitizeTimelineText(data.userText);
  const padH = layout.compact ? 11 : 14;
  const padV = layout.compact ? 9 : 11;

  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles();
  }, []);

  return (
    <View
      testID="paseo-watch-handoff-card"
      style={[
        styles.cardShell,
        {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
        },
      ]}
    >
      <View style={[styles.cardHeader, { paddingHorizontal: padH, paddingVertical: padV }]}>
        <View style={styles.headerRow}>
          <View style={styles.headerLeft}>
            <StatusBadge
              icon="Bot"
              label="转交事件"
              color={theme.colors.accent}
              theme={theme}
            />
          </View>

          <View style={styles.headerRight}>
            <CopyIdChip label="对话 ID" value={data.agentId} theme={theme} />
            {clock ? (
              <Text style={[styles.timeText, { color: theme.colors.foregroundMuted }]}>{clock}</Text>
            ) : null}
          </View>
        </View>

        <Text
          style={[styles.cardHeadline, { color: theme.colors.foreground }]}
          numberOfLines={2}
        >
          {data.agentTitle}
        </Text>

        {data.hostLabel ? (
          <OriginMetaRow hostLabel={data.hostLabel} theme={theme} />
        ) : null}
      </View>

      {cleanUserText ? (
        <View
          style={[
            styles.cardBodyZone,
            {
              backgroundColor: theme.colors.surface0,
              borderTopColor: theme.colors.border,
              paddingHorizontal: padH,
              paddingVertical: layout.compact ? 9 : 10,
            },
          ]}
        >
          <Markdown>{cleanUserText}</Markdown>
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
  const cleanSummary = sanitizeTimelineText(data.summary);
  const hasSummary = Boolean(cleanSummary);
  const isLong = cleanSummary.length > 180 || cleanSummary.split(/\r?\n/).length > 4;

  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles();
  }, []);

  const stats: Array<{ label: string; value: string }> = [];
  if (data.turnCount > 0) stats.push({ label: "对话", value: `${data.turnCount} 轮` });
  if (data.activeDispatchCount > 0)
    stats.push({ label: "待回传", value: String(data.activeDispatchCount) });
  if (data.recentDispatchCount > 0)
    stats.push({ label: "近期派发", value: String(data.recentDispatchCount) });
  if (data.memoryCount > 0) stats.push({ label: "记忆", value: `${data.memoryCount} 条` });

  const padH = layout.compact ? 11 : 14;
  const padV = layout.compact ? 9 : 11;

  return (
    <View
      testID="paseo-watch-context-restored-card"
      style={[
        styles.cardShell,
        {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
        },
      ]}
    >
      <View style={[styles.cardHeader, { paddingHorizontal: padH, paddingVertical: padV }]}>
        <View style={styles.headerRow}>
          <View style={styles.headerLeft}>
            <StatusBadge
              icon="History"
              label="上下文已恢复"
              color={theme.colors.accent}
              theme={theme}
            />
            {data.reason ? (
              <Text
                style={[styles.metaText, { color: theme.colors.foregroundMuted }]}
                numberOfLines={1}
              >
                {data.reason}
              </Text>
            ) : null}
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

        {stats.length > 0 ? (
          <View style={styles.statsRow}>
            {stats.map((stat, idx) => (
              <View key={stat.label} style={styles.statItem}>
                {idx > 0 ? (
                  <Text style={[styles.statSep, { color: theme.colors.border }]}>·</Text>
                ) : null}
                <Text style={[styles.statLabel, { color: theme.colors.foregroundMuted }]}>
                  {stat.label}
                </Text>
                <Text style={[styles.statValue, { color: theme.colors.foreground }]}>
                  {stat.value}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
      </View>

      {hasSummary ? (
        <View
          style={[
            styles.cardBodyZone,
            {
              backgroundColor: theme.colors.surface0,
              borderTopColor: theme.colors.border,
              paddingHorizontal: padH,
              paddingVertical: layout.compact ? 9 : 10,
            },
          ]}
        >
          {isLong ? (
            <View style={styles.collapsiblePair}>
              <WatchCollapsible open={!expanded} keepMounted>
                <Text
                  style={[styles.summaryBodyText, { color: theme.colors.foregroundMuted }]}
                  numberOfLines={3}
                >
                  {cleanSummary}
                </Text>
              </WatchCollapsible>
              <WatchCollapsible open={expanded}>
                <Text style={[styles.summaryBodyText, { color: theme.colors.foregroundMuted }]}>
                  {cleanSummary}
                </Text>
              </WatchCollapsible>
            </View>
          ) : (
            <Text style={[styles.summaryBodyText, { color: theme.colors.foregroundMuted }]}>
              {cleanSummary}
            </Text>
          )}
          {isLong ? (
            <ExpandToggle
              expanded={expanded}
              expandLabel="查看恢复摘要"
              collapseLabel="收起"
              accessibilityLabel={expanded ? "收起恢复上下文摘要" : "展开恢复上下文摘要"}
              onPress={() => setExpanded((prev) => !prev)}
              theme={theme}
            />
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
  const scopeText = data.scope ? `${categoryLabel} · ${data.scope}` : categoryLabel;
  const cleanContent = sanitizeTimelineText(data.content);

  return (
    <View
      testID="paseo-watch-memory-notice-bar"
      style={[
        styles.compactCard,
        {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
          paddingHorizontal: layout.compact ? 11 : 13,
          paddingVertical: layout.compact ? 8 : 9,
        },
      ]}
    >
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          <StatusBadge
            icon={opMeta.icon}
            label={opMeta.label}
            color={opMeta.color}
            theme={theme}
          />
          <Text
            style={[
              styles.metaText,
              {
                color:
                  data.category === "goal"
                    ? theme.colors.accent
                    : theme.colors.foregroundMuted,
              },
            ]}
            numberOfLines={1}
          >
            {scopeText}
          </Text>
        </View>

        {clock ? (
          <View style={styles.headerRight}>
            <Text style={[styles.timeText, { color: theme.colors.foregroundMuted }]}>{clock}</Text>
          </View>
        ) : null}
      </View>

      <Text
        style={[styles.compactSubject, { color: theme.colors.foreground }]}
        numberOfLines={1}
      >
        {data.key}
      </Text>

      {cleanContent ? (
        <Text
          style={[styles.compactSummary, { color: theme.colors.foregroundMuted }]}
          numberOfLines={2}
        >
          {cleanContent}
        </Text>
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
  const displayHeadline = data.reason?.trim() || "定时巡视星台状态";
  const displayBody = sanitizePatrolBody(data.body, data.reason);

  return (
    <View
      testID="paseo-watch-patrol-card"
      style={[
        styles.compactCard,
        {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
          paddingHorizontal: layout.compact ? 11 : 13,
          paddingVertical: layout.compact ? 8 : 9,
        },
      ]}
    >
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          <StatusBadge
            icon="Clock"
            label="星台巡检"
            color={theme.colors.accent}
            theme={theme}
          />
          {dueClock ? (
            <Text
              style={[styles.subtleTiming, { color: theme.colors.foregroundMuted }]}
              numberOfLines={1}
            >
              {`预定 ${dueClock}`}
            </Text>
          ) : null}
        </View>

        {clock ? (
          <View style={styles.headerRight}>
            <Text style={[styles.timeText, { color: theme.colors.foregroundMuted }]}>{clock}</Text>
          </View>
        ) : null}
      </View>

      <Text
        style={[styles.compactSubject, { color: theme.colors.foreground }]}
        numberOfLines={2}
      >
        {displayHeadline}
      </Text>

      {displayBody ? (
        <Text
          style={[styles.compactSummary, { color: theme.colors.foregroundMuted }]}
          numberOfLines={2}
        >
          {displayBody}
        </Text>
      ) : null}
    </View>
  );
}

export function contributeWatchTimelineCards(client: PluginClientContext): () => void {
  const removeMediaTransformer = client.addTimelineTransformer({
    id: "paseo-watch-media",
    query: { itemType: "assistant_message" },
    transform: ({ item }) =>
      parseWatchRichContent(item.text ?? "").hasMedia
        ? {
            items: [
              {
                type: "plugin",
                kind: "watch-rich-message",
                version: 1,
                data: { text: item.text },
              },
            ],
          }
        : undefined,
  });
  const removeMediaRenderer = client.addTimelineRenderer({
    kind: "watch-rich-message",
    version: 1,
    schema: z.object({ text: z.string() }),
    Component: ({ item, agentId, theme }) => (
      <WatchRichContent content={item.data.text} agentId={agentId} theme={theme} />
    ),
  });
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
    removeMediaRenderer();
    removeMediaTransformer();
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
  cardShell: {
    borderWidth: 1,
    minWidth: 0,
    maxWidth: "100%",
    overflow: "hidden",
  },
  cardHeader: {
    gap: 5,
    minWidth: 0,
  },
  cardBodyZone: {
    borderTopWidth: 1,
    gap: 8,
    minWidth: 0,
    overflow: "hidden",
  },
  compactCard: {
    borderWidth: 1,
    gap: 5,
    minWidth: 0,
    maxWidth: "100%",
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
    gap: 7,
    flex: 1,
    minWidth: 0,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderWidth: 1,
    flexShrink: 0,
    maxWidth: "100%",
  },
  badgeText: {
    fontSize: 11.5,
    fontWeight: "600",
    lineHeight: 16,
    flexShrink: 1,
  },
  inlineKind: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  inlineKindText: {
    fontSize: 11.5,
    fontWeight: "500",
    lineHeight: 16,
  },
  cardHeadline: {
    fontSize: 13.5,
    fontWeight: "600",
    lineHeight: 19,
    minWidth: 0,
  },
  compactSubjectRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minWidth: 0,
  },
  compactSubject: {
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 18,
    minWidth: 0,
  },
  compactSubjectFlex: {
    flex: 1,
  },
  compactHostTag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
    maxWidth: 140,
  },
  compactSummary: {
    fontSize: 12,
    lineHeight: 18,
    minWidth: 0,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minWidth: 0,
  },
  metaItems: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flex: 1,
    minWidth: 0,
  },
  metaPair: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 1,
    minWidth: 0,
  },
  metaText: {
    fontSize: 11.5,
    lineHeight: 16,
    flexShrink: 1,
    minWidth: 0,
  },
  metaSep: {
    fontSize: 11,
    lineHeight: 16,
    opacity: 0.45,
    flexShrink: 0,
  },
  timeText: {
    fontSize: 11,
    lineHeight: 16,
    fontVariant: ["tabular-nums"],
    flexShrink: 0,
  },
  subtleTiming: {
    fontSize: 11,
    lineHeight: 16,
    fontVariant: ["tabular-nums"],
    flexShrink: 1,
    minWidth: 0,
  },
  metaChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderWidth: 1,
    flexShrink: 0,
  },
  metaChipText: {
    fontSize: 11,
    lineHeight: 15,
    fontVariant: ["tabular-nums"],
  },
  statsRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    paddingTop: 1,
  },
  statItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  statSep: {
    fontSize: 11.5,
    marginRight: 4,
  },
  statLabel: {
    fontSize: 11.5,
    lineHeight: 16,
  },
  statValue: {
    fontSize: 11.5,
    fontWeight: "600",
    lineHeight: 16,
    fontVariant: ["tabular-nums"],
  },
  collapsiblePair: {
    minWidth: 0,
    maxWidth: "100%",
  },
  chevronWrap: {
    alignItems: "center",
    justifyContent: "center",
  },
  bodyText: {
    fontSize: 13,
    lineHeight: 20,
    minWidth: 0,
    flexShrink: 1,
  },
  summaryBodyText: {
    fontSize: 12.5,
    lineHeight: 19,
    minWidth: 0,
    flexShrink: 1,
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
    lineHeight: 16,
  },
});
