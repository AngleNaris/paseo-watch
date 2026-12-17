import { useRpc } from "@getpaseo/plugin/client";
import { HISTORY_PAGE_SIZE, recentConversationRpc } from "../shared/bot-history";
import { deadline } from "../shared/network";
import { nativeTurnGuard } from "./nativeTurnGuard";
import { hasRichMarkerOwner } from "./rich-fence";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  type PluginClientContext,
  type PluginTimelineItemProps,
} from "@getpaseo/plugin/client";
import { Icon, Markdown, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type TextStyle, type ViewStyle } from "react-native";
import { WatchCollapsible } from "./WatchCollapsible";
import { WatchDecisionCard } from "./WatchDecisionCard";
import { EventCard } from "./EventCard";
import { useWatchDecisionActions, useWatchDecisions, useWatchEventActions, useWatchTimelineEvent } from "./useWatchStore";
import { IconTooltipButton } from "./IconTooltipButton";
import {
  animateWebCollapseHeight,
  animateWebRevealHeight,
  prefersReducedMotion,
  stopWebHeightAnimation,
} from "./watchMotion";
import {
  getCachedProjects,
  getWatchBotAgentId,
  requestLocateBotMessage,
  resolveProjectDisplayName,
  setActiveProjectFilter,
  setActiveQuoteDraft,
  subscribeCachedProjects,
  subscribeWatchBotAgentId,
} from "./watchCollabBus";
import {
  ensureWatchCardStyles,
  findClosestWatchMessageId,
  getWebTimelineConversation,
  scrollToWatchMessageInDom,
  stabilizeCardToggleScroll,
} from "./web";
import { isWatchBotQuoteSource, quoteSnippet, WATCH_REPLY_ID, type QuoteRef } from "../shared/quote";
import { verifyTimelineRepliesRpc } from "../shared/timeline-reply-origin";
import {
  WATCH_CONTEXT_RESTORED_KIND,
  WATCH_CONTEXT_RESTORED_VERSION,
  WATCH_DECISION_KIND,
  WATCH_DECISION_VERSION,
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
  WATCH_QUOTED_REPLY_KIND,
  WATCH_QUOTED_REPLY_VERSION,
  WATCH_RECEIPT_KIND,
  WATCH_RECEIPT_VERSION,
  WatchContextRestoredTimelineDataSchema,
  WatchDecisionTimelineDataSchema,
  WatchDispatchStatusTimelineDataSchema,
  WatchForwardTimelineDataSchema,
  WatchHandoffTimelineDataSchema,
  WatchMemoryNoticeTimelineDataSchema,
  WatchPatrolTimelineDataSchema,
  WatchQuotedReplyTimelineDataSchema,
  WatchReceiptTimelineDataSchema,
  isAgentMessageTool,
  parseWatchForwardMessage,
  parseWatchHandoffMessage,
  parseWatchPatrolMessage,
  parseWatchQuotedReplyMessage,
  parseWatchReceiptMessage,
  type WatchContextRestoredTimelineData,
  type WatchDispatchPhase,
  type WatchDispatchStatusTimelineData,
  type WatchForwardTimelineData,
  type WatchHandoffTimelineData,
  type WatchMemoryNoticeTimelineData,
  type WatchPatrolTimelineData,
  type WatchQuotedReplyTimelineData,
  type WatchReceiptStatus,
  type WatchReceiptTimelineData,
  type WatchToolName,
} from "../shared/timelineCards";
import { getCategoryPresentation, getMemoryCategoryLabel } from "./watchTypes";
import { WatchRichContent } from "./WatchMediaBlock";
import { transformWatchMedia } from "../shared/timeline-media";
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

function compactOneLine(raw: string | undefined, maxChars = 64): string {
  if (!raw) return "";
  const withoutMedia = raw
    .replace(/```(?:watch|fanframe|dsh)-media[ \t]*\r?\n[\s\S]*?\r?\n```[ \t]*/gi, " [媒体] ")
    .replace(/```[\s\S]*?```/g, " [代码] ");
  const collapsed = withoutMedia
    .replace(/[#>*`_~\[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!collapsed) return "";
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, maxChars - 1).trimEnd()}…`;
}

// Fast single-line preview for collapsed strips: avoids splitting & regex-scanning
// multi-kilobyte forwarded bodies while scrolling virtualized history.
function compactSanitizedPreview(raw: string | undefined, maxChars = 64): string {
  if (!raw) return "";
  if (raw.length <= 512) return compactOneLine(sanitizeTimelineText(raw), maxChars);
  let out = "";
  let pos = 0;
  let inFence = false;
  let fenceIsMedia = false;
  let fenceClosed = false;
  const len = raw.length;
  while (pos < len && out.length <= maxChars + 8) {
    let nl = raw.indexOf("\n", pos);
    if (nl === -1) nl = len;
    const rawLine = nl > pos && raw.charCodeAt(nl - 1) === 13 ? raw.slice(pos, nl - 1) : raw.slice(pos, nl);
    pos = nl + 1;
    const trimmed = rawLine.trim();
    if (trimmed.startsWith("```")) {
      if (!inFence) {
        inFence = true;
        fenceClosed = false;
        fenceIsMedia = /^```(?:watch|fanframe|dsh)-media[ \t]*$/i.test(trimmed);
      } else {
        inFence = false;
        fenceClosed = true;
        out += fenceIsMedia ? " [媒体] " : " [代码] ";
      }
      continue;
    }
    if (inFence) continue;
    if (!trimmed || INTERNAL_PROMPT_LINE_RE.test(trimmed)) continue;
    out += `${rawLine} `;
  }
  if (inFence && !fenceClosed) return compactOneLine(sanitizeTimelineText(raw), maxChars);
  return compactOneLine(out, maxChars);
}

function formatClock(timestamp: Date | string | undefined): string {
  if (!timestamp) return "";
  const d = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (Number.isNaN(d.getTime())) return "";
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

function getToolPresentation(tool: WatchToolName): {
  label: string;
  shortLabel: string;
  icon: string;
} {
  switch (tool) {
    case "watch_reply_agent":
      return { label: "转达回复", shortLabel: "转达", icon: "CornerDownLeft" };
    case "watch_dispatch_new_agent":
      return { label: "派发子代理", shortLabel: "派发", icon: "Bot" };
    case "watch_resolve_permission":
      return { label: "权限审批", shortLabel: "审批", icon: "Shield" };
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
      return { label: "无法继续", icon: "AlertTriangle", color: theme.colors.statusWarning };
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
      return { label: "排队中", icon: "Clock", color: theme.colors.accent };
    case "running":
      return { label: "运行中", icon: "Play", color: theme.colors.statusSuccess };
    case "blocked_permission":
      return { label: "待审批", icon: "Shield", color: theme.colors.statusWarning };
    case "stalled":
      return { label: "暂未启动", icon: "AlertTriangle", color: theme.colors.statusDanger };
    case "completed":
      return { label: "已完成", icon: "CheckCircle", color: theme.colors.statusSuccess };
    case "failed":
      return { label: "失败", icon: "AlertCircle", color: theme.colors.statusDanger };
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
      return "待审批";
    case "stalled":
      return "暂未启动";
    case "completed":
      return "已完成";
    case "failed":
      return "失败";
    default:
      return undefined;
  }
}

function getActionKindLabel(kind: WatchDispatchStatusTimelineData["actionKind"]): string {
  switch (kind) {
    case "reply":
      return "转达";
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
      return "前方回合运行中，已进入队列等待结束";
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
  const [active, setActive] = useState(false);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`复制${label}编号`}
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
        {`复制${label}编号`}
      </Text>
    </Pressable>
  );
}

function OriginMetaRow({
  hostLabel,
  workspaceName,
  agentId,
  dispatchId,
  previousBotId,
  theme,
}: {
  hostLabel?: string;
  workspaceName?: string;
  agentId?: string;
  dispatchId?: string;
  previousBotId?: string;
  theme: PluginTheme;
}) {
  const hasOrigin = Boolean(hostLabel || workspaceName);
  const hasIds = Boolean(agentId || dispatchId || previousBotId);
  if (!hasOrigin && !hasIds) return null;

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

      <View style={styles.metaIdChips}>
        {dispatchId ? <CopyIdChip label="派发" value={dispatchId} theme={theme} /> : null}
        {agentId ? <CopyIdChip label="对话" value={agentId} theme={theme} /> : null}
        {previousBotId ? <CopyIdChip label="原 Bot" value={previousBotId} theme={theme} /> : null}
      </View>
    </View>
  );
}

/**
 * Shared ultra-compact default-collapsed strip contract (KFL REU-3, MIN-7, MOT-1).
 * Every Stargaze timeline card starts collapsed to a single ~32px bar so Bot replies
 * stand out clearly even when several notifications arrive in sequence.
 */
const WATCH_PROJECT_REPLY_KIND = "watch-project-reply";
const WATCH_PROJECT_REPLY_VERSION = 1;
const WatchProjectReplyTimelineDataSchema = z.object({
  projectKey: z.string().min(1),
  text: z.string().min(1),
  rawText: z.string().optional(),
});
type WatchProjectReplyTimelineData = z.infer<typeof WatchProjectReplyTimelineDataSchema>;

function parseWatchProjectReplyMessage(raw: string): WatchProjectReplyTimelineData | null {
  const match = /^\[星台项目 ("[^\r\n]+")\]\r?\n([\s\S]+)$/.exec(raw);
  if (!match) return null;
  try {
    const projectKey = JSON.parse(match[1]!);
    const text = match[2]!.trim();
    if (typeof projectKey === "string" && projectKey.trim() && text) {
      return { projectKey: projectKey.trim(), text, rawText: raw };
    }
  } catch {
    // Plain user text.
  }
  return null;
}

function parseWatchDispatchAlertNotice(raw: string): { label: string; title: string; body: string } | null {
  if (!raw.startsWith("[星台派发异常]")) return null;
  const lastLine = raw.slice(raw.lastIndexOf("\n") + 1).trim();
  try {
    const groups = JSON.parse(lastLine) as Array<{
      host?: string;
      reason?: string;
      count?: number;
      targets?: Array<{ agentTitle?: string; agentId?: string; kind?: string; escalation?: boolean }>;
    }>;
    if (Array.isArray(groups) && groups.length > 0) {
      const titles: string[] = [];
      const lines: string[] = [];
      for (const group of groups) {
        const host = group.host || "本机";
        const reason = group.reason || "派发异常";
        const targets = Array.isArray(group.targets) ? group.targets : [];
        const names = targets
          .map((t) => t.agentTitle || "目标对话")
          .filter(Boolean);
        if (names.length > 0) titles.push(...names);
        lines.push(`${host}（${targets.length || group.count || 1} 项）：${reason}${names.length ? ` · ${names.join("、")}` : ""}`);
      }
      return {
        label: "派发异常",
        title: titles.slice(0, 2).join("、") || "派发状态异常",
        body: lines.join("\n"),
      };
    }
  } catch {
    // Fall back to sanitized text.
  }
  return {
    label: "派发异常",
    title: "派发状态异常",
    body: sanitizeTimelineText(raw.replace(/^\[星台派发异常\]\s*/, "")),
  };
}

interface CardQuoteMeta {
  hostId: string | null;
  role: QuoteRef["role"];
  snippet: string | (() => string);
  projectKey?: string;
  projectLabel?: string;
  sourceLabel?: string;
}

const IS_WEB = Platform.OS === "web";

function CollapsibleTimelineStrip({
  testID,
  icon,
  iconColor,
  tag,
  title,
  snippet,
  trailingMeta,
  clock,
  accessibilityLabel,
  theme,
  compact,
  quoteMeta,
  renderBody,
  children,
}: {
  testID: string;
  icon: string;
  iconColor: string;
  tag: string;
  title: string;
  snippet?: string;
  trailingMeta?: string;
  clock?: string;
  accessibilityLabel: string;
  theme: PluginTheme;
  compact: boolean;
  quoteMeta?: CardQuoteMeta;
  renderBody?: () => ReactNode;
  children?: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [everOpened, setEverOpened] = useState(false);
  const [active, setActive] = useState(false);
  const cardRef = useRef<unknown>(null);

  useEffect(() => {
    if (IS_WEB) ensureWatchCardStyles(theme.colors);
  }, [theme.colors]);

  const handleToggle = useCallback(() => {
    stabilizeCardToggleScroll(cardRef.current, expanded);
    setEverOpened(true);
    setExpanded((prev) => !prev);
  }, [expanded]);

  const handleQuoteCard = useCallback(() => {
    if (!quoteMeta) return;
    const refId = findClosestWatchMessageId(cardRef.current);
    if (!refId) return;
    const rawSnippet = typeof quoteMeta.snippet === "function" ? quoteMeta.snippet() : quoteMeta.snippet;
    const clean = quoteSnippet(rawSnippet || title);
    if (!clean) return;
    setActiveQuoteDraft({
      hostId: quoteMeta.hostId,
      quoteRef: {
        refId,
        role: quoteMeta.role,
        kind: "reply",
        snippet: clean,
        ...(quoteMeta.projectKey ? { projectKey: quoteMeta.projectKey } : {}),
      },
      sourceLabel: quoteMeta.sourceLabel ?? title,
      projectLabel:
        quoteMeta.projectLabel ??
        resolveProjectDisplayName(quoteMeta.projectKey, quoteMeta.hostId),
    });
  }, [quoteMeta, title]);

  const padH = compact ? 9 : 11;

  return (
    <View
      ref={cardRef as never}
      testID={testID}
      style={[
        styles.cardShell,
        {
          backgroundColor: theme.colors.surface1,
          borderColor:
            expanded || (!IS_WEB && active) ? theme.colors.foregroundMuted : theme.colors.border,
        },
      ]}
    >
      <View
        testID="pw-strip-header-wrap"
        style={[
          styles.stripHeaderWrap,
          {
            backgroundColor: !IS_WEB && active ? theme.colors.surface2 : theme.colors.surface1,
          },
        ]}
      >
        <Pressable
          testID="pw-timeline-strip-toggle"
          accessibilityRole="button"
          accessibilityLabel={`${expanded ? "收起" : "展开"}${accessibilityLabel}`}
          aria-expanded={expanded}
          onHoverIn={IS_WEB ? undefined : () => setActive(true)}
          onHoverOut={IS_WEB ? undefined : () => setActive(false)}
          onFocus={IS_WEB ? undefined : () => setActive(true)}
          onBlur={IS_WEB ? undefined : () => setActive(false)}
          onPress={handleToggle}
          style={[
            styles.stripButton,
            NO_OUTLINE_WEB,
            {
              backgroundColor: "transparent",
              paddingLeft: padH,
              paddingRight: padH,
            },
          ]}
        >
          <View style={styles.stripLeft}>
            <Icon name={icon} size={12} color={iconColor} />
            <Text style={[styles.stripTag, { color: iconColor }]} numberOfLines={1}>
              {tag}
            </Text>
            <Text
              style={[styles.stripPrimary, { color: theme.colors.foreground }]}
              numberOfLines={1}
            >
              {title}
              {snippet && snippet !== title ? (
                <Text style={[styles.stripSnippet, { color: theme.colors.foregroundMuted }]}>
                  {` · ${snippet}`}
                </Text>
              ) : null}
            </Text>
          </View>

          <View style={styles.stripRight}>
            {trailingMeta || clock ? (
              <View testID="pw-strip-time-slot" style={styles.stripTimeSlot}>
                {trailingMeta ? (
                  <Text style={[styles.subtleTiming, { color: theme.colors.foregroundMuted }]}>
                    {trailingMeta}
                  </Text>
                ) : null}
                {clock ? (
                  <Text style={[styles.timeText, { color: theme.colors.foregroundMuted }]}>{clock}</Text>
                ) : null}
              </View>
            ) : null}
            <View
              testID={expanded ? "pw-chevron-open" : "pw-chevron-closed"}
              style={styles.chevronWrap}
            >
              <Icon
                name="ChevronDown"
                size={12}
                color={(!IS_WEB && active) || expanded ? theme.colors.foreground : theme.colors.foregroundMuted}
              />
            </View>
          </View>
        </Pressable>

        {quoteMeta && IS_WEB ? (
          <View
            testID="pw-card-quote-actions"
            style={styles.cardQuoteSlot}
          >
            <IconTooltipButton
              theme={theme}
              icon="Quote"
              tooltip="引用此卡片"
              testID="pw-card-quote-btn"
              size={26}
              iconSize={11}
              backgroundColor={theme.colors.surface0}
              onPress={handleQuoteCard}
            />
          </View>
        ) : null}
      </View>

      {everOpened || expanded ? (
        <WatchCollapsible open={expanded} animateOnMount>
          <View
            style={[
              styles.expandedBody,
              {
                backgroundColor: theme.colors.surface0,
                borderTopColor: theme.colors.border,
                paddingHorizontal: compact ? 10 : 12,
                paddingVertical: compact ? 8 : 10,
              },
            ]}
          >
            {renderBody ? renderBody() : children}
          </View>
        </WatchCollapsible>
      ) : (
        <View
          testID="pw-collapse-closed"
          aria-hidden
          pointerEvents="none"
          style={styles.closedShell}
        />
      )}
    </View>
  );
}

const WatchReceiptCard = memo(function WatchReceiptCard({
  item,
  timestamp,
  theme,
  layout,
  host,
}: PluginTimelineItemProps<WatchReceiptTimelineData>) {
  const data = item.data;
  const toolInfo = getToolPresentation(data.tool);
  const statusInfo = getReceiptStatusPresentation(data.status, theme);
  const clock = formatClock(timestamp);
  const targetDisplay = data.agentTitle || (data.agentId ? "目标对话" : "");
  const preview = compactSanitizedPreview(data.message) || compactOneLine(data.message);
  const phaseLabel = getFriendlyPhaseLabel(data.phase);
  const statusText =
    phaseLabel && phaseLabel !== statusInfo.label
      ? `${statusInfo.label} · ${phaseLabel}`
      : statusInfo.label;

  return (
    <CollapsibleTimelineStrip
      testID="paseo-watch-receipt-card"
      icon={statusInfo.icon}
      iconColor={statusInfo.color}
      tag={`${toolInfo.shortLabel}·${statusInfo.label}`}
      title={targetDisplay || preview || toolInfo.label}
      snippet={targetDisplay ? preview : undefined}
      clock={clock}
      accessibilityLabel={`${toolInfo.label}回执：${targetDisplay || statusText}`}
      theme={theme}
      compact={layout.compact}
      quoteMeta={{
        hostId: host?.id ?? null,
        role: "card",
        snippet: () => sanitizeTimelineText(data.message) || data.message,
        projectKey: data.projectKey,
        projectLabel: data.workspaceName,
        sourceLabel: targetDisplay || toolInfo.label,
      }}
      renderBody={() => {
        const cleanMessage = sanitizeTimelineText(data.message) || data.message;
        return (
          <>
            <View style={styles.detailHeaderRow}>
              <Text style={[styles.detailHeadline, { color: theme.colors.foreground }]}>
                {targetDisplay || toolInfo.label}
              </Text>
              <Text style={[styles.detailStatusText, { color: statusInfo.color }]}>{statusText}</Text>
            </View>
            <OriginMetaRow
              hostLabel={data.hostLabel}
              workspaceName={data.workspaceName}
              agentId={data.agentId}
              dispatchId={data.dispatchId}
              theme={theme}
            />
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
          </>
        );
      }}
    />
  );
});

const WatchForwardCard = memo(function WatchForwardCard(props: PluginTimelineItemProps<WatchForwardTimelineData>) {
  const { data } = props.item;
  if (props.host?.id && data.eventId && data.agentId && (data.category === "question" || data.category === "permission"))
    return <WatchTimelineRequest key={data.eventId} {...props} />;
  return <WatchForwardSummary {...props} />;
});

function WatchTimelineRequest(props: PluginTimelineItemProps<WatchForwardTimelineData>) {
  const { item, agentId, host, theme, layout } = props;
  const { data } = item;
  const query = useWatchTimelineEvent(host.id, agentId, data.eventId!);
  const { replyMutation, resolvePermissionMutation, dismissEventMutation } = useWatchEventActions(host.id);
  const [error, setError] = useState<string | null>(null);
  const event = query.data;
  const run = async (action: () => Promise<{ ok: boolean; error?: string }>) => {
    setError(null);
    try {
      const result = await action();
      if (!result.ok) throw new Error(result.error || "处理失败，请重试");
    } catch (err) {
      setError(err instanceof Error ? err.message : "处理失败，请重试");
      void query.refetch();
    }
  };
  // Forward text is historical. Only the current Bot's matching server event
  // supplies executable actions, request IDs, questions and approval details.
  if (!event?.permission || event.agentId !== data.agentId || (event.serverId ?? null) !== (data.serverId ?? null) ||
      event.category !== data.category) {
    const categoryLabel = query.isError ? "同步失败" : query.isPending ? "同步中" : event ? data.categoryLabel : "历史记录";
    return <WatchForwardSummary {...props} item={{ ...item, data: { ...data, categoryLabel } }} />;
  }
  // Keep the choices on an answered standalone question. EventCard renders
  // resolved options as plain text and exposes no submission controls.
  const answeredQuestion = data.rawText === "" && event.category === "question" &&
    event.handled && event.permission.resolved && event.permission.questions?.length;
  if ((event.handled || event.permission.resolved) && !answeredQuestion)
    return <WatchForwardSummary {...props} item={{ ...item, data: { ...data, categoryLabel: event.handledNote || "已处理" } }} />;
  const target = { agentId: event.agentId, serverId: event.serverId ?? undefined, eventId: event.id };
  const requestId = event.permission.requestId;
  return (
    <View testID="paseo-watch-native-request">
      <EventCard event={event} theme={theme} compact={layout.compact} isReplySelected={false} isBotFocused={false}
        canOpenAgent={false} actionError={error}
        dismissing={dismissEventMutation.isPending}
        resolvingDecision={resolvePermissionMutation.isPending ? resolvePermissionMutation.variables?.decision ?? null : null}
        onToggleHandled={() => void run(() => dismissEventMutation.mutateAsync({ eventId: event.id, handled: true }))}
        onResolvePermission={(_, decision) => void run(() => resolvePermissionMutation.mutateAsync({ ...target, requestId, decision }))}
        onAnswerQuestion={async (_, answers) => {
          setError(null);
          const result = await replyMutation.mutateAsync({ ...target, message: "", questionRequestId: requestId, answers });
          if (!result.ok) {
            void query.refetch();
            throw new Error(result.error || "回答提交失败，请重试");
          }
        }} />
    </View>
  );
}

const WatchForwardSummary = memo(function WatchForwardSummary({
  item,
  timestamp,
  theme,
  layout,
  host,
}: PluginTimelineItemProps<WatchForwardTimelineData>) {
  const data = item.data;
  const presentation = getCategoryPresentation(data.category, theme);
  const clock = formatClock(timestamp);
  const preview = compactSanitizedPreview(data.body) || "(无文本输出)";
  const sourceShort = data.sourceKind === "auto_forward" ? "转发" : data.rawText === "" && data.eventId ? "请求" : "回传";
  const categoryShort = data.categoryLabel || presentation.shortLabel;

  return (
    <CollapsibleTimelineStrip
      testID="paseo-watch-forward-card"
      icon={presentation.icon}
      iconColor={presentation.color}
      tag={`${sourceShort}·${categoryShort}`}
      title={data.agentTitle}
      snippet={preview}
      clock={clock}
      accessibilityLabel={`${sourceShort}${categoryShort}：${data.agentTitle}`}
      theme={theme}
      compact={layout.compact}
      quoteMeta={{
        hostId: host?.id ?? null,
        role: "card",
        snippet: () => sanitizeTimelineText(data.body) || "(无文本输出)",
        projectKey: data.projectKey,
        projectLabel: data.workspaceName,
        sourceLabel: data.agentTitle,
      }}
      renderBody={() => {
        const cleanBody = sanitizeTimelineText(data.body) || "(无文本输出)";
        return (
          <>
            <View style={styles.detailHeaderRow}>
              <Text style={[styles.detailHeadline, { color: theme.colors.foreground }]}>
                {data.agentTitle}
              </Text>
              <Text style={[styles.detailStatusText, { color: presentation.color }]}>
                {data.categoryLabel || presentation.label}
              </Text>
            </View>
            <OriginMetaRow
              hostLabel={data.hostLabel}
              workspaceName={data.workspaceName}
              agentId={data.agentId}
              dispatchId={data.dispatchId}
              theme={theme}
            />
            <WatchRichContent
              content={cleanBody}
              theme={theme}
              serverId={data.serverId}
              agentId={data.agentId}
              eventId={data.eventId}
              requireConsent
            />
          </>
        );
      }}
    />
  );
});

const WatchDispatchStatusBar = memo(function WatchDispatchStatusBar({
  item,
  timestamp,
  theme,
  layout,
  host,
}: PluginTimelineItemProps<WatchDispatchStatusTimelineData>) {
  const data = item.data;
  const phaseInfo = getDispatchPhasePresentation(data.phase, theme);
  const elapsed = formatElapsed(data.elapsedSec);
  const clock = formatClock(timestamp);
  const hasCustomSummary = Boolean(data.summary && data.summary !== data.phase);
  const preview = hasCustomSummary
    ? compactSanitizedPreview(data.summary)
    : compactOneLine(getDefaultPhaseSummary(data.phase));

  return (
    <CollapsibleTimelineStrip
      testID="paseo-watch-dispatch-status-bar"
      icon={phaseInfo.icon}
      iconColor={phaseInfo.color}
      tag={`${getActionKindLabel(data.actionKind)}·${phaseInfo.label}`}
      title={data.agentTitle}
      snippet={preview}
      trailingMeta={elapsed}
      clock={clock}
      accessibilityLabel={`${getActionKindLabel(data.actionKind)}状态：${data.agentTitle}`}
      theme={theme}
      compact={layout.compact}
      quoteMeta={{
        hostId: host?.id ?? null,
        role: "card",
        snippet: () =>
          (hasCustomSummary
            ? sanitizeTimelineText(data.summary!)
            : getDefaultPhaseSummary(data.phase)) || data.agentTitle,
        projectKey: data.projectKey,
        projectLabel: data.workspaceName,
        sourceLabel: data.agentTitle,
      }}
      renderBody={() => {
        const cleanSummary = hasCustomSummary
          ? sanitizeTimelineText(data.summary!)
          : getDefaultPhaseSummary(data.phase);
        return (
          <>
            <View style={styles.detailHeaderRow}>
              <Text style={[styles.detailHeadline, { color: theme.colors.foreground }]}>
                {data.agentTitle}
              </Text>
              <Text style={[styles.detailStatusText, { color: phaseInfo.color }]}>
                {phaseInfo.label}
                {elapsed ? ` · ${elapsed}` : ""}
              </Text>
            </View>
            <OriginMetaRow
              hostLabel={data.hostLabel}
              dispatchId={data.dispatchId}
              theme={theme}
            />
            {cleanSummary ? (
              <Text style={[styles.bodyText, { color: theme.colors.foregroundMuted }]}>
                {cleanSummary}
              </Text>
            ) : null}
          </>
        );
      }}
    />
  );
});

function WatchTimelineDecision({ item, host, layout, theme, timestamp }:
  PluginTimelineItemProps<z.infer<typeof WatchDecisionTimelineDataSchema>>) {
  const query = useWatchDecisions(host.id);
  const { answerDecisionMutation, dismissDecisionMutation } = useWatchDecisionActions(host.id);
  const decision = query.data?.decisionRecords?.find(d => d.id === item.data.decisionId);
  const colors = theme.colors;
  if (decision && (decision.status === "open" || decision.status === "resolving")) {
    return (
      <View testID="paseo-watch-decision-card">
        <WatchDecisionCard key={decision.id} decision={decision} theme={theme} compact={layout.compact}
          hostId={host.id}
          onAnswer={async (current, payload) => {
            const res = await answerDecisionMutation.mutateAsync({ decisionId: current.id, ...payload });
            if (!res.ok) throw new Error(res.error ?? "提交决策回复失败，请重试");
          }}
          onDismiss={async current => {
            const res = await dismissDecisionMutation.mutateAsync({ decisionId: current.id });
            if (!res.ok) throw new Error(res.error ?? "关闭决策失败，请重试");
          }} />
      </View>
    );
  }
  if (!decision && query.isError) {
    return (
      <Pressable accessibilityRole="button" onPress={() => void query.refetch()} style={{ padding: 12 }}>
        <Text style={{ color: colors.statusDanger }}>{item.data.title} · 无法读取决策，点击重试</Text>
      </Pressable>
    );
  }
  const tag = decision?.status === "resolved" ? "已拍板" : decision?.status === "dismissed" ? "已忽略" :
    decision?.status === "superseded" ? "已替代" : query.isLoading ? "同步中" : "已归档";
  const title = decision?.title ?? item.data.title;
  return (
    <CollapsibleTimelineStrip testID="paseo-watch-decision-result-card" icon="ListChecks"
      iconColor={decision?.status === "resolved" ? colors.statusSuccess : colors.foregroundMuted}
      tag={tag} title={title} snippet={decision?.resolutionNote ?? ""}
      clock={formatClock(timestamp)} accessibilityLabel={tag + " · " + title} theme={theme} compact={layout.compact}>
      <Text style={[styles.bodyText, { color: colors.foregroundMuted }]}>{decision?.prompt ?? title}</Text>
      {decision?.resolutionNote ? (
        <Text style={[styles.bodyText, { color: colors.foreground }]}>{decision.resolutionNote}</Text>
      ) : null}
    </CollapsibleTimelineStrip>
  );
}

const WatchHandoffCard = memo(function WatchHandoffCard({
  item,
  timestamp,
  theme,
  layout,
}: PluginTimelineItemProps<WatchHandoffTimelineData>) {
  const data = item.data;
  const clock = formatClock(timestamp);
  const preview = data.body
    ? compactOneLine(data.body)
    : compactSanitizedPreview(data.userText);

  return (
    <View>
      {data.beforeText ? <Markdown>{data.beforeText}</Markdown> : null}
      <CollapsibleTimelineStrip
        testID="paseo-watch-handoff-card"
        icon="Bot"
        iconColor={theme.colors.accent}
        tag="转交"
        title={data.agentTitle}
        snippet={preview}
        clock={clock}
        accessibilityLabel={`转交事件：${data.agentTitle}`}
        theme={theme}
        compact={layout.compact}
        renderBody={() => {
          const body = data.body ?? sanitizeTimelineText(data.userText);
          return (
            <>
              <Text style={[styles.detailHeadline, { color: theme.colors.foreground }]}>
                {data.agentTitle}
              </Text>
              <OriginMetaRow hostLabel={data.hostLabel} agentId={data.agentId} theme={theme} />
              {body ? (
                <WatchRichContent content={body} theme={theme} serverId={data.serverId}
                  agentId={data.agentId} eventId={data.eventId} requireConsent />
              ) : null}
            </>
          );
        }}
      />
      {data.body && data.userText ? <Markdown>{data.userText}</Markdown> : null}
    </View>
  );
});

const WEB_PRE_WRAP =
  Platform.OS === "web"
    ? ({ whiteSpace: "pre-wrap", overflowWrap: "anywhere", wordBreak: "break-word" } as unknown as TextStyle)
    : undefined;

function RecentConversation({ agentId, theme }: { agentId: string; theme: PluginTheme }) {
  const read = useRpc(recentConversationRpc);
  const [page, setPage] = useState<Awaited<ReturnType<typeof read>>>();
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [focused, setFocused] = useState("");
  const [hovered, setHovered] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function load(next: number) {
    if (loading) return;
    request.current?.abort();
    const controller = request.current = new AbortController();
    setLoading(true);
    setFailed(false);
    try {
      const result = await deadline(read({ botAgentId: agentId, offset: next }), 8_000, controller.signal);
      if (controller.signal.aborted) return;
      setPage(result);
      setOffset(next);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  const button = (label: string, next: number) => {
    const isFocused = focused === label && !loading;
    const isHovered = hovered === label && !loading;
    return (
      <Pressable
        key={label}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: loading }}
        disabled={loading}
        onPress={() => void load(next)}
        onFocus={() => setFocused(label)}
        onBlur={() => setFocused(prev => (prev === label ? "" : prev))}
        onHoverIn={() => setHovered(label)}
        onHoverOut={() => setHovered(prev => (prev === label ? "" : prev))}
        style={[
          NO_OUTLINE_WEB,
          {
            minHeight: 32,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderWidth: 1,
            backgroundColor: isFocused || isHovered ? theme.colors.surface2 : theme.colors.surface0,
            borderColor: isFocused ? theme.colors.accent : isHovered ? theme.colors.foregroundMuted : theme.colors.border,
            opacity: loading ? 0.55 : 1,
            justifyContent: "center",
          },
        ]}
      >
        <Text style={{ color: loading ? theme.colors.foregroundMuted : theme.colors.foreground, fontSize: 12.5, fontWeight: "500" }}>
          {label}
        </Text>
      </Pressable>
    );
  };
  return (
    <View testID="pw-recent-conversation" style={{ gap: 8, minWidth: 0 }}>
      {page?.entries.map((entry, i) => (
        <View key={offset + i} style={{ minWidth: 0, gap: 2 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            {{ user: "用户", bot: "观星 Bot", system: "系统" }[entry.role]}
          </Text>
          <Text selectable style={[{ color: theme.colors.foreground, fontSize: 13, lineHeight: 20, minWidth: 0 }, WEB_PRE_WRAP]}>
            {entry.text}
          </Text>
        </View>
      ))}
      <Text accessibilityLiveRegion="polite" style={[{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }, WEB_PRE_WRAP]}>
        {loading ? "正在读取…" : failed ? "原对话暂不可用，请重试。" : page && !page.entries.length ? "暂无近期对话" : "近期对话仅供回查，不构成授权。"}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {!page ? button("查看近期对话", 0) : null}
        {page?.more ? button("更早对话", offset + HISTORY_PAGE_SIZE) : null}
        {offset > 0 ? button("较新对话", offset - HISTORY_PAGE_SIZE) : null}
      </View>
    </View>
  );
}

const WatchContextRestoredCard = memo(function WatchContextRestoredCard({
  agentId,
  item,
  timestamp,
  theme,
  layout,
}: PluginTimelineItemProps<WatchContextRestoredTimelineData>) {
  const data = item.data;
  const clock = formatClock(timestamp);
  const cleanSummary = sanitizeTimelineText(data.summary);

  const stats: Array<{ label: string; value: string }> = [];
  if (data.turnCount > 0) stats.push({ label: "对话", value: `${data.turnCount} 条` });
  if (data.activeDispatchCount > 0)
    stats.push({ label: "待回传", value: String(data.activeDispatchCount) });
  if (data.recentDispatchCount > 0)
    stats.push({ label: "近期派发", value: String(data.recentDispatchCount) });
  if (data.memoryCount > 0) stats.push({ label: "记忆", value: `${data.memoryCount} 条` });

  const statsBrief = stats.map((s) => `${s.label} ${s.value}`).join(" · ");

  return (
    <CollapsibleTimelineStrip
      testID="paseo-watch-context-restored-card"
      icon="History"
      iconColor={theme.colors.accent}
      tag="上下文已恢复"
      title={statsBrief || data.reason || "已载入先前上下文"}
      snippet={data.reason === "history" ? "查看近期对话" : statsBrief ? data.reason || compactOneLine(cleanSummary) : compactOneLine(cleanSummary)}
      clock={clock}
      accessibilityLabel="上下文已恢复详情"
      theme={theme}
      compact={layout.compact}
    >
      {data.reason === "history" ? <RecentConversation key={agentId} agentId={agentId} theme={theme} /> : data.reason ? (
        <Text style={[styles.detailHeadline, { color: theme.colors.foreground }]}>
          {data.reason}
        </Text>
      ) : null}
      <OriginMetaRow previousBotId={data.previousBotId} theme={theme} />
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
      {cleanSummary ? (
        <Text style={[styles.summaryBodyText, { color: theme.colors.foregroundMuted }]}>
          {cleanSummary}
        </Text>
      ) : null}
    </CollapsibleTimelineStrip>
  );
});

const WatchMemoryNoticeBar = memo(function WatchMemoryNoticeBar({
  item,
  timestamp,
  theme,
  layout,
}: PluginTimelineItemProps<WatchMemoryNoticeTimelineData>) {
  const data = item.data;
  const clock = formatClock(timestamp);
  const opMeta =
    data.operation === "deleted"
      ? { label: "记忆移除", icon: "Trash2", color: theme.colors.statusWarning }
      : data.operation === "updated"
        ? { label: "记忆更新", icon: "Bookmark", color: theme.colors.accent }
        : { label: "记忆写入", icon: "Bookmark", color: theme.colors.statusSuccess };
  const categoryLabel = getMemoryCategoryLabel(data.category);
  const scopeText = data.scope ? `${categoryLabel} · ${data.scope}` : categoryLabel;

  return (
    <CollapsibleTimelineStrip
      testID="paseo-watch-memory-notice-bar"
      icon={opMeta.icon}
      iconColor={opMeta.color}
      tag={opMeta.label}
      title={data.key}
      snippet={compactSanitizedPreview(data.content) || scopeText}
      clock={clock}
      accessibilityLabel={`${opMeta.label}：${data.key}`}
      theme={theme}
      compact={layout.compact}
      renderBody={() => {
        const cleanContent = sanitizeTimelineText(data.content);
        return (
          <>
            <View style={styles.detailHeaderRow}>
              <Text style={[styles.detailHeadline, { color: theme.colors.foreground }]}>{data.key}</Text>
              <Text
                style={[
                  styles.detailStatusText,
                  {
                    color:
                      data.category === "goal" ? theme.colors.accent : theme.colors.foregroundMuted,
                  },
                ]}
              >
                {scopeText}
              </Text>
            </View>
            {cleanContent ? (
              <Text style={[styles.bodyText, { color: theme.colors.foreground }]}>{cleanContent}</Text>
            ) : null}
          </>
        );
      }}
    />
  );
});

const WatchPatrolCard = memo(function WatchPatrolCard({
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
    <CollapsibleTimelineStrip
      testID="paseo-watch-patrol-card"
      icon="Clock"
      iconColor={theme.colors.accent}
      tag="星台巡检"
      title={displayHeadline}
      snippet={compactOneLine(displayBody)}
      trailingMeta={dueClock ? `预定 ${dueClock}` : undefined}
      clock={clock}
      accessibilityLabel={`星台巡检：${displayHeadline}`}
      theme={theme}
      compact={layout.compact}
      renderBody={() => (
        <>
          <View style={styles.detailHeaderRow}>
            <Text style={[styles.detailHeadline, { color: theme.colors.foreground }]}>
              {displayHeadline}
            </Text>
            {dueClock ? (
              <Text style={[styles.detailStatusText, { color: theme.colors.foregroundMuted }]}>
                {`预定 ${dueClock}`}
              </Text>
            ) : null}
          </View>
          {displayBody ? (
            <Text style={[styles.bodyText, { color: theme.colors.foregroundMuted }]}>{displayBody}</Text>
          ) : null}
        </>
      )}
    />
  );
});

const WatchQuotedReplyCard = memo(function WatchQuotedReplyCard({
  item,
  agentId,
  theme,
  layout,
  host,
  getBotAgentId,
}: PluginTimelineItemProps<WatchQuotedReplyTimelineData> & {
  getBotAgentId?: () => string | null;
}) {
  const data = item.data;
  const quoteRef = data.quoteRef;
  const [quoteHovered, setQuoteHovered] = useState(false);
  const [quoteFocused, setQuoteFocused] = useState(false);
  const [fallbackHovered, setFallbackHovered] = useState(false);
  const [fallbackFocused, setFallbackFocused] = useState(false);
  const [expandedFallback, setExpandedFallback] = useState(false);
  const [closingFallback, setClosingFallback] = useState(false);
  const fallbackRef = useRef<unknown>(null);
  const prevFallbackOpenRef = useRef(false);
  const fallbackCollapseTokenRef = useRef(0);
  const cardRef = useRef<unknown>(null);
  const hostId = host?.id ?? null;

  const knownBotId = useSyncExternalStore(
    subscribeWatchBotAgentId,
    () => getBotAgentId?.() ?? getWatchBotAgentId(hostId),
    () => getBotAgentId?.() ?? getWatchBotAgentId(hostId),
  );
  const cachedProjects = useSyncExternalStore(
    subscribeCachedProjects,
    () => getCachedProjects(hostId),
    () => getCachedProjects(hostId),
  );
  const projectLabel =
    cachedProjects.find((p) => p.projectKey === quoteRef.projectKey)?.workspaceName?.trim() ||
    resolveProjectDisplayName(quoteRef.projectKey, hostId);
  const roleLabel =
    quoteRef.kind === "decision"
      ? "回应决策"
      : quoteRef.role === "card"
        ? "引用回传"
        : "引用原话";

  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles(theme.colors);
    return () => {
      fallbackCollapseTokenRef.current += 1;
      stopWebHeightAnimation(fallbackRef.current);
    };
  }, [theme.colors]);

  useLayoutEffect(() => {
    const wasOpen = prevFallbackOpenRef.current;
    prevFallbackOpenRef.current = expandedFallback;
    if (Platform.OS !== "web") return;
    if (expandedFallback) {
      fallbackCollapseTokenRef.current += 1;
      if (!wasOpen) {
        animateWebRevealHeight(fallbackRef.current, { duration: 210, translateY: 0 });
      }
    } else if (closingFallback && wasOpen) {
      const token = ++fallbackCollapseTokenRef.current;
      const exit = animateWebCollapseHeight(fallbackRef.current, { duration: 180, translateY: 0 });
      if (!exit) {
        stopWebHeightAnimation(fallbackRef.current);
        setClosingFallback(false);
      } else {
        void exit.then((finished) => {
          if (finished && fallbackCollapseTokenRef.current === token && !prevFallbackOpenRef.current) {
            setClosingFallback(false);
          }
        });
      }
    } else if (!expandedFallback && !closingFallback) {
      stopWebHeightAnimation(fallbackRef.current);
    }
  }, [closingFallback, expandedFallback]);

  const handleJump = useCallback(() => {
    const located = scrollToWatchMessageInDom(quoteRef.refId);
    if (!located) {
      setExpandedFallback((prev) => {
        if (prev) {
          setClosingFallback(Platform.OS === "web" && !prefersReducedMotion());
          return false;
        }
        setClosingFallback(false);
        return true;
      });
    }
  }, [quoteRef.refId]);

  const handleOpenProjectView = useCallback(() => {
    if (!quoteRef.projectKey) return;
    setActiveProjectFilter(hostId, quoteRef.projectKey);
    requestLocateBotMessage({
      hostId,
      messageId: quoteRef.refId,
      projectKey: quoteRef.projectKey,
    });
  }, [hostId, quoteRef.projectKey, quoteRef.refId]);

  const handleQuoteThisReply = useCallback(() => {
    const refId = findClosestWatchMessageId(cardRef.current);
    if (!refId) return;
    const clean = quoteSnippet(data.replyText);
    if (!clean) return;
    setActiveQuoteDraft({
      hostId,
      quoteRef: {
        refId,
        role: "user",
        kind: "reply",
        snippet: clean,
        ...(quoteRef.projectKey ? { projectKey: quoteRef.projectKey } : {}),
      },
      projectLabel,
    });
  }, [data.replyText, hostId, projectLabel, quoteRef.projectKey]);

  const isWatchBotConversation = isWatchBotQuoteSource(
    { watchBotId: knownBotId ?? undefined },
    agentId,
  );
  if (!isWatchBotConversation) {
    return (
      <View testID="paseo-watch-plain-quote-fallback" style={styles.quotedReplyBody}>
        <Markdown>{data.rawText || data.replyText}</Markdown>
      </View>
    );
  }

  const quoteActive = !IS_WEB && (quoteHovered || quoteFocused);

  return (
    <View
      ref={cardRef as never}
      testID="paseo-watch-quoted-reply-card"
      style={[
        styles.quotedCardWrap,
        {
          paddingVertical: layout.compact ? 2 : 3,
        },
      ]}
    >
      <View
        testID="pw-quote-outer-box"
        style={[
          styles.quoteOuterBox,
          {
            backgroundColor: theme.colors.surface1,
            borderColor: quoteActive ? theme.colors.accent : theme.colors.border,
          },
        ]}
      >
        <Pressable
          testID="pw-quote-jump-box"
          accessibilityRole="button"
          accessibilityLabel={
            expandedFallback
              ? "收起引用摘录"
              : `回跳定位引用原话：${compactOneLine(quoteRef.snippet, 48)}`
          }
          aria-expanded={expandedFallback}
          onHoverIn={IS_WEB ? undefined : () => setQuoteHovered(true)}
          onHoverOut={IS_WEB ? undefined : () => setQuoteHovered(false)}
          onFocus={IS_WEB ? undefined : () => setQuoteFocused(true)}
          onBlur={IS_WEB ? undefined : () => setQuoteFocused(false)}
          onPress={handleJump}
          style={({ pressed }) => [
            styles.quoteBox,
            NO_OUTLINE_WEB,
            {
              backgroundColor: quoteActive ? theme.colors.surface2 : theme.colors.surface1,
              opacity: pressed ? 0.8 : 1,
            },
          ]}
        >
          <View style={styles.quoteBoxHeader}>
            <View style={styles.quoteBoxHeaderLeft}>
              <Icon name="Quote" size={11} color={theme.colors.accent} />
              <Text style={[styles.quoteRoleLabel, { color: theme.colors.accent }]}>
                {roleLabel}
              </Text>
              {projectLabel ? (
                <View style={styles.quoteProjectBadge}>
                  <Icon name="Folder" size={10} color={theme.colors.foregroundMuted} />
                  <Text
                    style={[styles.quoteProjectText, { color: theme.colors.foregroundMuted }]}
                    numberOfLines={1}
                  >
                    {projectLabel}
                  </Text>
                </View>
              ) : null}
            </View>
            <View style={styles.quoteJumpCue}>
              <Icon
                name={expandedFallback ? "ChevronUp" : "CornerUpLeft"}
                size={11}
                color={quoteActive ? theme.colors.accent : theme.colors.foregroundMuted}
              />
              <Text
                style={[
                  styles.quoteJumpText,
                  { color: quoteActive ? theme.colors.foreground : theme.colors.foregroundMuted },
                ]}
              >
                {expandedFallback ? "收起" : "定位"}
              </Text>
            </View>
          </View>
          <Text
            style={[styles.quoteSnippetText, { color: theme.colors.foregroundMuted }]}
            numberOfLines={expandedFallback ? undefined : 2}
          >
            {quoteRef.snippet || "(无摘录)"}
          </Text>
        </Pressable>

        <View
          ref={fallbackRef as never}
          testID={
            expandedFallback
              ? "pw-quote-virtualized-fallback"
              : closingFallback
                ? "pw-quote-virtualized-fallback-closing"
                : "pw-collapse-closed"
          }
          aria-hidden={!expandedFallback || undefined}
          pointerEvents={expandedFallback ? undefined : "none"}
          style={
            expandedFallback || closingFallback
              ? [
                  styles.quoteFallbackBar,
                  {
                    backgroundColor: theme.colors.surface0,
                    borderTopColor: theme.colors.border,
                  },
                ]
              : styles.closedShell
          }
        >
          {expandedFallback || closingFallback ? (
            <>
              <Text style={[styles.quoteFallbackHint, { color: theme.colors.foregroundMuted }]}>
                未找到原消息，已显示引用摘录。
              </Text>
              {quoteRef.projectKey ? (
                <Pressable
                  testID="pw-quote-open-project-btn"
                  accessibilityRole="button"
                  accessibilityLabel="查看所属项目视图"
                  onHoverIn={() => setFallbackHovered(true)}
                  onHoverOut={() => setFallbackHovered(false)}
                  onFocus={() => setFallbackFocused(true)}
                  onBlur={() => setFallbackFocused(false)}
                  onPress={handleOpenProjectView}
                  style={({ pressed }) => [
                    styles.quoteFallbackBtn,
                    NO_OUTLINE_WEB,
                    {
                      backgroundColor:
                        fallbackHovered || fallbackFocused
                          ? theme.colors.surface2
                          : theme.colors.surface1,
                      borderColor: fallbackFocused
                        ? theme.colors.accent
                        : fallbackHovered
                          ? theme.colors.foregroundMuted
                          : theme.colors.border,
                      opacity: pressed ? 0.78 : 1,
                    },
                  ]}
                >
                  <Icon name="Folder" size={11} color={theme.colors.accent} />
                  <Text style={[styles.quoteFallbackBtnText, { color: theme.colors.foreground }]}>
                    查看所属项目视图
                  </Text>
                </Pressable>
              ) : null}
            </>
          ) : null}
        </View>
      </View>

      <View style={styles.quotedReplyBodyRow}>
        <View style={styles.quotedReplyBody}>
          <Markdown>{data.replyText}</Markdown>
        </View>
        {Platform.OS === "web" ? (
          <View testID="pw-quoted-reply-actions" style={styles.quotedReplyActions}>
            <IconTooltipButton
              theme={theme}
              icon="Quote"
              tooltip="引用整条"
              testID="pw-quoted-reply-quote-btn"
              size={26}
              iconSize={11}
              backgroundColor={theme.colors.surface0}
              onPress={handleQuoteThisReply}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
});

const WatchProjectReplyCard = memo(function WatchProjectReplyCard({
  item,
  agentId,
  theme,
  host,
  getBotAgentId,
}: PluginTimelineItemProps<WatchProjectReplyTimelineData> & {
  getBotAgentId?: () => string | null;
}) {
  const hostId = host?.id ?? null;
  const knownBotId = useSyncExternalStore(
    subscribeWatchBotAgentId,
    () => getBotAgentId?.() ?? getWatchBotAgentId(hostId),
    () => getBotAgentId?.() ?? getWatchBotAgentId(hostId),
  );
  const cachedProjects = useSyncExternalStore(
    subscribeCachedProjects,
    () => getCachedProjects(hostId),
    () => getCachedProjects(hostId),
  );
  const projectLabel =
    cachedProjects.find((p) => p.projectKey === item.data.projectKey)?.workspaceName?.trim() ||
    resolveProjectDisplayName(item.data.projectKey, hostId);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);

  const isWatchBotConversation = isWatchBotQuoteSource(
    { watchBotId: knownBotId ?? undefined },
    agentId,
  );
  if (!isWatchBotConversation) {
    return (
      <View testID="paseo-watch-plain-project-fallback" style={styles.quotedReplyBody}>
        <Markdown>{item.data.rawText || item.data.text}</Markdown>
      </View>
    );
  }

  const active = !IS_WEB && (hovered || focused);

  return (
    <View testID="paseo-watch-project-reply-card" style={styles.quotedCardWrap}>
      {projectLabel ? (
        <Pressable
          testID="pw-project-reply-tag"
          accessibilityRole="button"
          accessibilityLabel={`切换到项目视图：${projectLabel}`}
          onHoverIn={IS_WEB ? undefined : () => setHovered(true)}
          onHoverOut={IS_WEB ? undefined : () => setHovered(false)}
          onFocus={IS_WEB ? undefined : () => setFocused(true)}
          onBlur={IS_WEB ? undefined : () => setFocused(false)}
          onPress={() => setActiveProjectFilter(hostId, item.data.projectKey)}
          style={[
            styles.projectReplyTag,
            NO_OUTLINE_WEB,
            {
              backgroundColor: active ? theme.colors.surface2 : theme.colors.surface1,
              borderColor: active ? theme.colors.accent : theme.colors.border,
            },
          ]}
        >
          <Icon name="Folder" size={10} color={theme.colors.accent} />
          <Text
            style={[
              styles.quoteProjectText,
              { color: active ? theme.colors.foreground : theme.colors.foregroundMuted },
            ]}
            numberOfLines={1}
          >
            {projectLabel}
          </Text>
        </Pressable>
      ) : null}
      <View style={styles.quotedReplyBody}>
        <Markdown>{item.data.text}</Markdown>
      </View>
    </View>
  );
});

const MAX_TRANSFORM_CACHE = 512;
const MAX_REPLY_PROOFS = 8_192;
const MAX_REPLY_PROOF_CHARS = 8 * 1024 * 1024;
type CachedTransformOutput = ReturnType<
  Parameters<PluginClientContext["addTimelineTransformer"]>[0]["transform"]
>;

function cacheSet<V>(map: Map<string, V>, key: string, value: V): V {
  // Avoid retaining large replies, base64 attachments or negative media lookups by their entire body.
  if (key.length > 8192) return value;
  if (map.size >= MAX_TRANSFORM_CACHE) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
  return value;
}

const parsedCardDataCache = new WeakMap<object, Map<string, { ok: boolean; data?: unknown }>>();

function parseCardDataCached<T>(kind: string, schema: z.ZodType<T>, raw: unknown): { ok: true; data: T } | { ok: false } {
  if (raw && typeof raw === "object") {
    let byKind = parsedCardDataCache.get(raw);
    const cached = byKind?.get(kind);
    if (cached) return cached.ok ? { ok: true, data: cached.data as T } : { ok: false };
    const parsed = schema.safeParse(raw);
    const entry = parsed.success ? { ok: true, data: parsed.data } : { ok: false };
    if (!byKind) {
      byKind = new Map();
      parsedCardDataCache.set(raw, byKind);
    }
    byKind.set(kind, entry);
    return entry.ok ? { ok: true, data: entry.data as T } : { ok: false };
  }
  const parsed = schema.safeParse(raw);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false };
}

/** The same validated renderers as the native timeline. Never render a
 * restoration prompt or execute a transformer on untrusted historical text. */
export const WatchConversationCard = memo(function WatchConversationCard({ item, ...props }: PluginTimelineItemProps) {
  function render<T>(schema: z.ZodType<T>, Component: React.ComponentType<PluginTimelineItemProps<T>>) {
    const parsed = parseCardDataCached(item.kind, schema, item.data);
    if (parsed.ok) return <Component {...props} item={{ ...item, data: parsed.data }} />;
    return <Text style={{ color: props.theme.colors.foregroundMuted }}>此卡片无法显示</Text>;
  }
  switch (item.kind) {
    case WATCH_FORWARD_KIND: return render(WatchForwardTimelineDataSchema, WatchForwardCard);
    case WATCH_RECEIPT_KIND: return render(WatchReceiptTimelineDataSchema, WatchReceiptCard);
    case WATCH_DISPATCH_STATUS_KIND: return render(WatchDispatchStatusTimelineDataSchema, WatchDispatchStatusBar);
    case WATCH_HANDOFF_KIND: return render(WatchHandoffTimelineDataSchema, WatchHandoffCard);
    case WATCH_MEMORY_NOTICE_KIND: return render(WatchMemoryNoticeTimelineDataSchema, WatchMemoryNoticeBar);
    case WATCH_PATROL_KIND: return render(WatchPatrolTimelineDataSchema, WatchPatrolCard);
    default: return null;
  }
});

export function contributeWatchTimelineCards(
  client: PluginClientContext,
  getHostId: () => string | null = () => null,
  getBotAgentId?: () => string | null,
  getBotWorkspaceId?: () => string | null,
): () => void {
  const mediaCheckCache = new Map<string, CachedTransformOutput>();
  const userCardCache = new Map<string, CachedTransformOutput>();

  const removeMediaTransformer = client.addTimelineTransformer({
    id: "paseo-watch-media",
    query: { itemType: "assistant_message" },
    transform: ({ item, phase }) => {
      if (item.type !== "assistant_message" || phase === "streaming") return;
      const text = item.text ?? "";
      if (!text) return undefined;
      if (/\[\[fanframe-viz:/i.test(text)) {
        return transformWatchMedia(text, info => hasRichMarkerOwner(info, getHostId()));
      }
      if (mediaCheckCache.has(text)) return mediaCheckCache.get(text);
      return cacheSet(mediaCheckCache, text, transformWatchMedia(text));
    },
  });
  const removeMediaRenderer = client.addTimelineRenderer({
    kind: "watch-rich-message",
    version: 1,
    schema: z.object({ text: z.string() }),
    Component: ({ item, agentId, theme }) => (
      <WatchRichContent content={item.data.text} agentId={agentId} theme={theme} />
    ),
  });
  const hasTimelineTurnGuard = Boolean(client.paseo?.agents?.ref);
  let verifiedBotId: string | null = null;
  const resolveKnownBotId = (hostId: string | null) =>
    getBotAgentId?.() ?? getWatchBotAgentId(hostId) ?? (hasTimelineTurnGuard ? verifiedBotId : null);
  function transformTimelineItem(raw: string, messageId?: string, itemAgentId?: string): CachedTransformOutput {
    const text = raw.replace(/\s*<paseo-message\b[^<>]*\/\s*>\s*$/u, "").trim();
    if (!text) return undefined;
    if (text.startsWith("[星台引用 ") || text.startsWith("[星台项目 ")) {
      const hostId = getHostId();
      const botId = resolveKnownBotId(hostId);
      if (hasTimelineTurnGuard) {
        if ((itemAgentId && botId && itemAgentId !== botId) ||
            !isVerifiedReply(messageId, raw, itemAgentId, botId)) return undefined;
      } else {
        const route = getWebTimelineConversation();
        const botWorkspaceId = getBotWorkspaceId?.();
        const agentId = itemAgentId || route?.agentId;
        if ((route?.hostId && hostId && route.hostId !== hostId) ||
            (itemAgentId && route?.agentId && itemAgentId !== route.agentId) ||
            (agentId && botId && agentId !== botId) ||
            (!agentId && route?.workspaceId && botWorkspaceId && route.workspaceId !== botWorkspaceId) ||
            !isVerifiedReply(messageId, raw, agentId, botId)) return undefined;
      }
    }
    if (userCardCache.has(text)) {
      return userCardCache.get(text);
    }
    // Fast guard: all system/watch messages start with "[" or carry known watch markers.
    const trimmedStart = text.trimStart();
    if (
      !trimmedStart.startsWith("[") &&
      !trimmedStart.startsWith("【") &&
      !text.includes("\n[处理事件：") &&
      !text.includes("watch_") &&
      !text.includes("星台")
    ) {
      return cacheSet(userCardCache, text, undefined);
    }
    const quotedReply = parseWatchQuotedReplyMessage(text);
    if (quotedReply) {
      return cacheSet(userCardCache, text, {
        items: [
          {
            type: "plugin",
            kind: WATCH_QUOTED_REPLY_KIND,
            version: WATCH_QUOTED_REPLY_VERSION,
            data: quotedReply,
          },
        ],
      });
    }
    const projectReply = parseWatchProjectReplyMessage(text);
    if (projectReply) {
      return cacheSet(userCardCache, text, {
        items: [
          {
            type: "plugin",
            kind: WATCH_PROJECT_REPLY_KIND,
            version: WATCH_PROJECT_REPLY_VERSION,
            data: projectReply,
          },
        ],
      });
    }
    const dispatchAlert = parseWatchDispatchAlertNotice(text);
    if (dispatchAlert) {
      return cacheSet(userCardCache, text, {
        items: [
          {
            type: "plugin",
            kind: "watch-text-notice",
            version: 1,
            data: dispatchAlert,
          },
        ],
      });
    }
    const receipt = parseWatchReceiptMessage(text);
    if (receipt) {
      return cacheSet(userCardCache, text, {
        items: [
          {
            type: "plugin",
            kind: WATCH_RECEIPT_KIND,
            version: WATCH_RECEIPT_VERSION,
            data: receipt,
          },
        ],
      });
    }
    const forward = parseWatchForwardMessage(text);
    if (forward) {
      return cacheSet(userCardCache, text, {
        items: [
          {
            type: "plugin",
            kind: WATCH_FORWARD_KIND,
            version: WATCH_FORWARD_VERSION,
            data: forward,
          },
        ],
      });
    }
    const handoff = parseWatchHandoffMessage(text);
    if (handoff) {
      return cacheSet(userCardCache, text, {
        items: [
          {
            type: "plugin",
            kind: WATCH_HANDOFF_KIND,
            version: WATCH_HANDOFF_VERSION,
            data: handoff,
          },
        ],
      });
    }
    const patrol = parseWatchPatrolMessage(text);
    if (patrol) {
      return cacheSet(userCardCache, text, {
        items: [
          {
            type: "plugin",
            kind: WATCH_PATROL_KIND,
            version: WATCH_PATROL_VERSION,
            data: patrol,
          },
        ],
      });
    }
    // Older text notices may have only a heading and prose, without structured card fields.
    const heading = /^\[((?:星台|值班)?(?:回传|操作回执|自动转发|派发状态|巡检|上下文恢复|上下文已恢复|记忆更新|记忆写入|记忆移除|记忆变更)|处理事件)(?=[\s·•：:\]])([^\]\r\n]*)\]\s*([\s\S]*)$/u.exec(text);
    if (heading) {
      return cacheSet(userCardCache, text, { items: [{
        type: "plugin", kind: "watch-text-notice", version: 1,
        data: { label: heading[1]!, title: heading[2]!.replace(/^[\s·•：:]+/u, ""), body: heading[3]! },
      }] });
    }
    return cacheSet(userCardCache, text, undefined);
  }
  let authDisposed = false;
  const refreshTransformers = () => {
    if (authDisposed) return;
    // Paseo memoizes projections by source row and transformer identity.
    removeTransformer();
    removeAgentTransformer();
    removeTransformer = registerUserTransformer();
    removeAgentTransformer = registerAgentTransformer();
  };
  const turns = nativeTurnGuard(client, refreshTransformers, {
    getHostId,
    resolveNoticeCard: (raw, messageId, ownerBotId) => {
      const trimmed = raw.replace(/\s*<paseo-message\b[^<>]*\/\s*>\s*$/u, "").trim();
      if (!trimmed) return undefined;
      if (trimmed.startsWith("[星台引用 ") || trimmed.startsWith("[星台项目 ")) {
        if (!messageId) return undefined;
        return transformTimelineItem(raw, messageId, ownerBotId)?.items[0];
      }
      return transformTimelineItem(raw)?.items[0];
    },
  });
  const registerUserTransformer = () => client.addTimelineTransformer({
    id: "paseo-watch-system-messages",
    query: { itemType: "user_message" },
    transform: ({ item, phase }) => {
      if (item.type !== "user_message" || phase === "streaming") return;
      const id = item.clientMessageId ?? item.messageId;
      const agentId = "agentId" in item && typeof item.agentId === "string" ? item.agentId : undefined;
      const card = transformTimelineItem(item.text, id, agentId);
      if (!card) return;
      const hostId = getHostId();
      const botId = resolveKnownBotId(hostId);
      if (hasTimelineTurnGuard) {
        if (!botId || (agentId && agentId !== botId)) return;
        if (turns.canReplace(botId, "user", id, card.items[0])) return card;
        return;
      }
      const route = getWebTimelineConversation();
      const recipient = agentId ?? route?.agentId ?? botId;
      if ((route?.hostId && hostId && route.hostId !== hostId) ||
          (botId && recipient && recipient !== botId)) return;
      if (turns.canReplace(recipient ?? undefined, "user", id, card.items[0])) return card;
    },
  });
  let verifying = false;
  const replyProofs = new Map<string, string | null>();
  const pendingProofs = new Map<string, { messageId: string; text: string }>();
  let replyProofChars = 0;
  let removeTransformer = registerUserTransformer();

  function isVerifiedReply(messageId: string | undefined, raw: string, agentId?: string, botId?: string | null) {
    // The prefix only selects candidates. A cache hit binds the host ID and
    // the original bytes, before any display normalization or card caching.
    if (!messageId || !WATCH_REPLY_ID.test(messageId) || raw.length > 52_000) return false;
    const key = JSON.stringify([messageId, raw]);
    if (replyProofs.has(key)) {
      const issuer = replyProofs.get(key);
      return Boolean(issuer && (!agentId || issuer === agentId) && (!botId || issuer === botId));
    }
    // Bound admission, not retention. Evicting a proof for a still-visible row
    // makes the registration refresh immediately request it again.
    if (!authDisposed && !pendingProofs.has(key) && pendingProofs.size < 256 &&
        replyProofs.size + pendingProofs.size < MAX_REPLY_PROOFS &&
        replyProofChars + key.length <= MAX_REPLY_PROOF_CHARS) {
      replyProofChars += key.length;
      pendingProofs.set(key, { messageId, text: raw });
      if (!verifying) {
        verifying = true;
        void Promise.resolve().then(syncReplyProofs);
      }
    }
    return false;
  }

  async function syncReplyProofs() {
    if (authDisposed) return;
    let refresh = false;
    // Drain a bounded snapshot of newly visible candidates. Exact pairs stay
    // pending during the RPC so repeated render passes cannot enqueue them.
    const snapshot = [...pendingProofs];
    for (let start = 0; start < snapshot.length && !authDisposed; start += 16) {
      const batch = snapshot.slice(start, start + 16);
      try {
        const result = await client.rpc(verifyTimelineRepliesRpc, { candidates: batch.map(([, item]) => item) });
        if (authDisposed) return;
        if (result.botId?.trim()) verifiedBotId = result.botId.trim();
        const verified = new Set(result.verified);
        batch.forEach(([key], index) => {
          const issuer = verified.has(index) ? result.botId ?? null : null;
          replyProofs.set(key, issuer);
          refresh ||= issuer !== null;
        });
      } catch { /* No attestation means native rendering. Try again on a later refresh. */ }
      finally {
        for (const [key] of batch) {
          if (pendingProofs.delete(key) && !replyProofs.has(key)) replyProofChars -= key.length;
        }
      }
    }
    verifying = false;
    if (refresh && !authDisposed) {
      // Host memoizes by source row. Refresh the existing registration so
      // rows rendered before authentication are projected again.
      removeTransformer();
      removeTransformer = registerUserTransformer();
    }
    if (pendingProofs.size && !verifying && !authDisposed) {
      verifying = true;
      void Promise.resolve().then(syncReplyProofs);
    }
  }
  // Paseo projects agent-message tool calls into native bubbles AFTER running plugin transforms.
  const registerAgentTransformer = () => client.addTimelineTransformer({
    id: "paseo-watch-agent-notices",
    query: { itemType: "tool_call" },
    transform: ({ item, phase }) => {
      if (item.type !== "tool_call" || phase === "streaming" || !isAgentMessageTool(item) ||
          item.agentMessage?.event !== "message") return;
      const sender = item.agentMessage.sender;
      const hostId = getHostId();
      const botId = getBotAgentId?.() ?? getWatchBotAgentId(hostId);
      const senderId = sender?.id ?? (sender && "agentId" in sender ? sender.agentId : undefined);
      if (typeof senderId !== "string" || !senderId ||
          (sender.serverId && hostId && sender.serverId !== hostId)) return;
      if (hasTimelineTurnGuard) {
        if (!botId || senderId !== botId) return;
        const card = transformTimelineItem(item.agentMessage.text);
        if (card && turns.canReplace(botId, "agent", item.callId, card.items[0])) return card;
        return;
      }
      const route = getWebTimelineConversation();
      const recipient = route?.agentId ?? botId;
      if ((recipient && senderId !== recipient) ||
          (route?.hostId && hostId && route.hostId !== hostId)) return;
      const card = transformTimelineItem(item.agentMessage.text);
      if (card && turns.canReplace(senderId, "agent", item.callId, card.items[0])) return card;
    },
  });
  let removeAgentTransformer = registerAgentTransformer();
  let lastKnownBotId = getBotAgentId?.() ?? getWatchBotAgentId(getHostId()) ?? null;
  const unsubBotAgentId = subscribeWatchBotAgentId(() => {
    const nextBotId = getBotAgentId?.() ?? getWatchBotAgentId(getHostId()) ?? null;
    if (nextBotId && nextBotId !== lastKnownBotId) {
      lastKnownBotId = nextBotId;
      refreshTransformers();
    }
  });
  const removeTextRenderer = client.addTimelineRenderer({
    kind: "watch-text-notice", version: 1,
    schema: z.object({ label: z.string(), title: z.string(), body: z.string() }),
    Component: ({ item, theme, layout, timestamp }) => (
      <CollapsibleTimelineStrip testID="paseo-watch-text-notice" icon="Bell" iconColor={theme.colors.accent}
        tag={item.data.label} title={item.data.title || compactOneLine(item.data.body)}
        clock={formatClock(timestamp)} accessibilityLabel={item.data.label} theme={theme} compact={layout.compact}>
        <Text style={[styles.bodyText, { color: theme.colors.foreground }]}>{item.data.body}</Text>
      </CollapsibleTimelineStrip>
    ),
  });

  // Paseo host validates timeline renderer components with `typeof Component === "function"`,
  // so every registered entry must be a plain function component wrapping the memoized inner card.
  function WatchReceiptRenderer(props: PluginTimelineItemProps<WatchReceiptTimelineData>) {
    return <WatchReceiptCard {...props} />;
  }
  function WatchForwardRenderer(props: PluginTimelineItemProps<WatchForwardTimelineData>) {
    return <WatchForwardCard {...props} />;
  }
  function WatchDispatchStatusRenderer(props: PluginTimelineItemProps<WatchDispatchStatusTimelineData>) {
    return <WatchDispatchStatusBar {...props} />;
  }
  function WatchHandoffRenderer(props: PluginTimelineItemProps<WatchHandoffTimelineData>) {
    return <WatchHandoffCard {...props} />;
  }
  function WatchContextRestoredRenderer(props: PluginTimelineItemProps<WatchContextRestoredTimelineData>) {
    return <WatchContextRestoredCard {...props} />;
  }
  function WatchMemoryNoticeRenderer(props: PluginTimelineItemProps<WatchMemoryNoticeTimelineData>) {
    return <WatchMemoryNoticeBar {...props} />;
  }
  function WatchPatrolRenderer(props: PluginTimelineItemProps<WatchPatrolTimelineData>) {
    return <WatchPatrolCard {...props} />;
  }
  function WatchQuotedReplyRenderer(
    props: PluginTimelineItemProps<WatchQuotedReplyTimelineData>,
  ) {
    return <WatchQuotedReplyCard {...props} getBotAgentId={getBotAgentId} />;
  }
  function WatchProjectReplyRenderer(
    props: PluginTimelineItemProps<WatchProjectReplyTimelineData>,
  ) {
    return <WatchProjectReplyCard {...props} getBotAgentId={getBotAgentId} />;
  }

  const removeQuotedReplyRenderer = client.addTimelineRenderer({
    kind: WATCH_QUOTED_REPLY_KIND,
    version: WATCH_QUOTED_REPLY_VERSION,
    schema: WatchQuotedReplyTimelineDataSchema,
    Component: WatchQuotedReplyRenderer,
  });

  const removeProjectReplyRenderer = client.addTimelineRenderer({
    kind: WATCH_PROJECT_REPLY_KIND,
    version: WATCH_PROJECT_REPLY_VERSION,
    schema: WatchProjectReplyTimelineDataSchema,
    Component: WatchProjectReplyRenderer,
  });

  const removeReceiptRenderer = client.addTimelineRenderer({
    kind: WATCH_RECEIPT_KIND,
    version: WATCH_RECEIPT_VERSION,
    schema: WatchReceiptTimelineDataSchema,
    Component: WatchReceiptRenderer,
  });

  const removeForwardRenderer = client.addTimelineRenderer({
    kind: WATCH_FORWARD_KIND,
    version: WATCH_FORWARD_VERSION,
    schema: WatchForwardTimelineDataSchema,
    Component: WatchForwardRenderer,
  });

  const removeStatusRenderer = client.addTimelineRenderer({
    kind: WATCH_DISPATCH_STATUS_KIND,
    version: WATCH_DISPATCH_STATUS_VERSION,
    schema: WatchDispatchStatusTimelineDataSchema,
    Component: WatchDispatchStatusRenderer,
  });

  const removeHandoffRenderer = client.addTimelineRenderer({
    kind: WATCH_HANDOFF_KIND,
    version: WATCH_HANDOFF_VERSION,
    schema: WatchHandoffTimelineDataSchema,
    Component: WatchHandoffRenderer,
  });

  const removeContextRestoredRenderer = client.addTimelineRenderer({
    kind: WATCH_CONTEXT_RESTORED_KIND,
    version: WATCH_CONTEXT_RESTORED_VERSION,
    schema: WatchContextRestoredTimelineDataSchema,
    Component: WatchContextRestoredRenderer,
  });

  const removeDecisionRenderer = client.addTimelineRenderer({
    kind: WATCH_DECISION_KIND,
    version: WATCH_DECISION_VERSION,
    schema: WatchDecisionTimelineDataSchema,
    Component: props => <WatchTimelineDecision {...props} />,
  });

  const removeMemoryNoticeRenderer = client.addTimelineRenderer({
    kind: WATCH_MEMORY_NOTICE_KIND,
    version: WATCH_MEMORY_NOTICE_VERSION,
    schema: WatchMemoryNoticeTimelineDataSchema,
    Component: WatchMemoryNoticeRenderer,
  });

  const removePatrolRenderer = client.addTimelineRenderer({
    kind: WATCH_PATROL_KIND,
    version: WATCH_PATROL_VERSION,
    schema: WatchPatrolTimelineDataSchema,
    Component: WatchPatrolRenderer,
  });

  return () => {
    authDisposed = true;
    unsubBotAgentId();
    turns.dispose();
    removeMediaRenderer();
    removeMediaTransformer();
    removePatrolRenderer();
    removeProjectReplyRenderer();
    removeQuotedReplyRenderer();
    removeMemoryNoticeRenderer();
    removeDecisionRenderer();
    removeContextRestoredRenderer();
    removeHandoffRenderer();
    removeStatusRenderer();
    removeForwardRenderer();
    removeReceiptRenderer();
    removeAgentTransformer();
    removeTextRenderer();
    pendingProofs.clear();
    replyProofs.clear();
    removeTransformer();
  };
}

const styles = StyleSheet.create({
  cardShell: {
    borderWidth: 1,
    minWidth: 0,
    maxWidth: "100%",
  },
  closedShell: {
    display: "none",
    minWidth: 0,
    maxWidth: "100%",
  },
  stripHeaderWrap: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    minWidth: 0,
  },
  stripButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minHeight: 30,
    paddingVertical: 5,
    flex: 1,
    minWidth: 0,
  },
  stripTimeSlot: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  cardQuoteSlot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  quotedCardWrap: {
    gap: 6,
    minWidth: 0,
    maxWidth: "100%",
  },
  quoteOuterBox: {
    borderWidth: 1,
    minWidth: 0,
    maxWidth: "100%",
    overflow: "hidden",
  },
  quoteBox: {
    paddingHorizontal: 9,
    paddingVertical: 6,
    gap: 4,
    minWidth: 0,
    maxWidth: "100%",
  },
  quoteBoxHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minWidth: 0,
  },
  quoteBoxHeaderLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flex: 1,
    minWidth: 0,
  },
  quoteRoleLabel: {
    fontSize: 11,
    fontWeight: "600",
    lineHeight: 15,
    flexShrink: 0,
  },
  quoteProjectBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    flexShrink: 1,
    minWidth: 0,
  },
  quoteProjectText: {
    fontSize: 11,
    lineHeight: 15,
    flexShrink: 1,
    minWidth: 0,
  },
  quoteJumpCue: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    flexShrink: 0,
  },
  quoteJumpText: {
    fontSize: 11,
    fontWeight: "500",
    lineHeight: 15,
  },
  quoteSnippetText: {
    fontSize: 12,
    lineHeight: 17,
    textAlign: "left",
    alignSelf: "stretch",
  },
  quoteFallbackBar: {
    borderTopWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
  },
  quoteFallbackHint: {
    fontSize: 11.5,
    lineHeight: 16,
    flexShrink: 1,
  },
  quoteFallbackBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  quoteFallbackBtnText: {
    fontSize: 11.5,
    fontWeight: "600",
    lineHeight: 15,
  },
  projectReplyTag: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderWidth: 1,
    paddingHorizontal: 7,
    paddingVertical: 2,
    maxWidth: "100%",
  },
  quotedReplyBodyRow: {
    position: "relative",
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
    minWidth: 0,
    maxWidth: "100%",
  },
  quotedReplyBody: {
    flex: 1,
    minWidth: 0,
    maxWidth: "100%",
  },
  quotedReplyActions: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
  },
  stripLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  stripTag: {
    fontSize: 11.5,
    fontWeight: "600",
    lineHeight: 16,
    flexShrink: 0,
  },
  stripPrimary: {
    fontSize: 12,
    fontWeight: "500",
    lineHeight: 16,
    flex: 1,
    minWidth: 0,
    textAlign: "left",
  },
  stripSnippet: {
    fontSize: 11.5,
    fontWeight: "400",
  },
  stripRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  expandedBody: {
    borderTopWidth: 1,
    gap: 8,
    minWidth: 0,
    overflow: "hidden",
  },
  detailHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minWidth: 0,
  },
  detailHeadline: {
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 18,
    flex: 1,
    minWidth: 0,
  },
  detailStatusText: {
    fontSize: 11.5,
    fontWeight: "600",
    lineHeight: 16,
    flexShrink: 0,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 6,
    minWidth: 0,
  },
  metaItems: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flex: 1,
    minWidth: 0,
  },
  metaIdChips: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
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
    flexShrink: 0,
  },
  metaChip: {
    minHeight: 24,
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
  chevronWrap: {
    alignItems: "center",
    justifyContent: "center",
  },
  bodyText: {
    fontSize: 12.5,
    lineHeight: 19,
    minWidth: 0,
    flexShrink: 1,
  },
  summaryBodyText: {
    fontSize: 12.5,
    lineHeight: 19,
    minWidth: 0,
    flexShrink: 1,
  },
});
