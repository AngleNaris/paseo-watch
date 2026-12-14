import type { PluginTheme } from "@getpaseo/plugin";
import { BOT_MESSAGE_LIMIT } from "../shared/history-window";
import type {
  AttentionCategory,
  BotDispatchedAction,
  WatchEventItem,
  WatchMemoryCategory,
  WatchState,
  WatchStreamEvent,
} from "../shared/contracts";

export const MEMORY_CATEGORY_OPTIONS: readonly {
  key: WatchMemoryCategory;
  label: string;
}[] = [
  { key: "preference", label: "偏好" },
  { key: "project", label: "项目" },
  { key: "goal", label: "任务目标" },
  { key: "host", label: "主机" },
  { key: "rule", label: "规则" },
  { key: "note", label: "备忘" },
];

export function getMemoryCategoryLabel(category: string | undefined): string {
  return MEMORY_CATEGORY_OPTIONS.find((item) => item.key === category)?.label ?? "备忘";
}

export type EventFilterKey = "pending" | "all" | AttentionCategory;
export type ActiveTurnBehavior = "steer" | "interrupt";

export const EVENT_FILTER_TABS: readonly { key: EventFilterKey; label: string }[] = [
  { key: "pending", label: "待处理" },
  { key: "all", label: "全部" },
  { key: "permission", label: "权限" },
  { key: "question", label: "提问" },
  { key: "failed", label: "出错" },
  { key: "completed", label: "完成" },
];

export interface CategoryPresentation {
  label: string;
  shortLabel: string;
  icon: string;
  color: string;
}

export function getCategoryPresentation(
  category: AttentionCategory,
  theme: PluginTheme,
): CategoryPresentation {
  switch (category) {
    case "permission":
      return {
        label: "待权限审批",
        shortLabel: "权限",
        icon: "Shield",
        color: theme.colors.statusWarning,
      };
    case "question":
      return {
        label: "等待回答",
        shortLabel: "提问",
        icon: "HelpCircle",
        color: theme.colors.accent,
      };
    case "failed":
      return {
        label: "执行出错",
        shortLabel: "出错",
        icon: "AlertCircle",
        color: theme.colors.statusDanger,
      };
    case "completed":
      return {
        label: "回合完成",
        shortLabel: "完成",
        icon: "CheckCircle",
        color: theme.colors.statusSuccess,
      };
  }
}

export function getActionLabel(action: BotDispatchedAction["action"]): string {
  switch (action) {
    case "reply_agent":
      return "回复对话";
    case "resolve_permission":
      return "审批权限";
    case "create_agent":
      return "新建 Agent";
    case "inspect":
      return "查看状态";
  }
}

export function formatRelativeTime(isoString: string, nowMs: number = Date.now()): string {
  const parsed = Date.parse(isoString);
  if (Number.isNaN(parsed)) {
    return "";
  }
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 15) return "刚刚";
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay} 天前`;
  const date = new Date(parsed);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${month}-${day} ${hours}:${minutes}`;
}

export function countWatchEventsForFilter(
  events: readonly WatchEventItem[],
  filter: EventFilterKey,
): { total: number; pending: number } {
  if (filter === "pending") {
    const pending = events.reduce((acc, item) => acc + (item.handled ? 0 : 1), 0);
    return { total: pending, pending };
  }
  if (filter === "all") {
    const pending = events.reduce((acc, item) => acc + (item.handled ? 0 : 1), 0);
    return { total: events.length, pending };
  }
  let total = 0;
  let pending = 0;
  for (const item of events) {
    if (item.category !== filter) continue;
    total++;
    if (!item.handled) pending++;
  }
  return { total, pending };
}

export function filterWatchEvents(
  events: readonly WatchEventItem[],
  filter: EventFilterKey,
): WatchEventItem[] {
  if (filter === "pending") {
    return events.filter((item) => !item.handled);
  }
  const matched = filter === "all" ? [...events] : events.filter((item) => item.category === filter);
  return matched.sort((a, b) => {
    if (a.handled !== b.handled) return a.handled ? 1 : -1;
    if (b.seq !== a.seq) return b.seq - a.seq;
    return Date.parse(b.createdAt) - Date.parse(a.createdAt);
  });
}

export function formatWatchSubscriptionNotice(
  status: string,
  error?: { message?: string } | Error | null,
): string | null {
  if (status === "closed") {
    return "实时连接已断开，正在自动重连…";
  }
  if (status !== "error") {
    return null;
  }
  const raw = (error?.message ?? "").trim();
  if (/not available|not found|unregistered|paseo-watch\.|unknown method|no handler/i.test(raw)) {
    return "观星台插件重载中，正在自动重连…";
  }
  if (/timeout|timed out|abort/i.test(raw)) {
    return "实时连接超时，正在自动重连…";
  }
  if (/offline|disconnect|network|closed|socket|eof|reset/i.test(raw)) {
    return "网络连接波动，正在自动重连…";
  }
  return "实时连接暂不可用，正在自动重连…";
}

export function upsertEventInList(
  events: readonly WatchEventItem[],
  incoming: WatchEventItem,
): WatchEventItem[] {
  const index = events.findIndex((item) => item.id === incoming.id);
  let next: WatchEventItem[];
  if (index >= 0) {
    const existing = events[index]!;
    // Reject stale out-of-order stream updates so an older frame can never reopen a handled card.
    if (existing.seq > incoming.seq) {
      return [...events];
    }
    next = [...events];
    next[index] = incoming;
  } else {
    next = [incoming, ...events];
  }
  next.sort((a, b) => {
    if (b.seq !== a.seq) return b.seq - a.seq;
    return Date.parse(b.createdAt) - Date.parse(a.createdAt);
  });
  return next;
}

export function applyWatchStreamEvent(
  prev: WatchState | undefined,
  streamEvent: WatchStreamEvent,
): WatchState | undefined {
  if (!prev) return prev;
  const latestSeq = Math.max(prev.latestSeq, streamEvent.seq);

  switch (streamEvent.type) {
    case "attention":
    case "attention_updated": {
      if (streamEvent.seq < prev.latestSeq) {
        const existing = prev.events.find((item) => item.id === streamEvent.event.id);
        if (existing && existing.seq >= streamEvent.event.seq) {
          return prev;
        }
        // If snapshot already moved past this seq and the card isn't present (e.g. cleared/dismissed), ignore stale frame.
        if (!existing && streamEvent.type === "attention") {
          return prev;
        }
      }
      const events = upsertEventInList(prev.events, streamEvent.event);
      const unreadCount = events.reduce((count, item) => count + (item.handled ? 0 : 1), 0);
      return {
        ...prev,
        latestSeq,
        unreadCount,
        events,
      };
    }
    case "bot_message": {
      if (streamEvent.seq < prev.latestSeq) {
        const existing = prev.botMessages.find((msg) => msg.id === streamEvent.message.id);
        if (existing && existing.seq >= streamEvent.message.seq) return prev;
      }
      const existingIndex = prev.botMessages.findIndex(
        (msg) => msg.id === streamEvent.message.id,
      );
      const botMessages =
        existingIndex >= 0
          ? prev.botMessages.map((msg, idx) =>
              idx === existingIndex ? streamEvent.message : msg,
            )
          : [...prev.botMessages, streamEvent.message];
      botMessages.sort((a, b) => a.seq - b.seq);
      return {
        ...prev,
        latestSeq,
        botMessages: botMessages.slice(-BOT_MESSAGE_LIMIT),
      };
    }
    case "bot_status": {
      if (streamEvent.seq < prev.latestSeq) return prev;
      return {
        ...prev,
        latestSeq,
        botStatus: streamEvent.botStatus,
      };
    }
    case "counts": {
      const incomingRevision = streamEvent.countsRevision ?? streamEvent.counts.countsRevision ?? 0;
      const currentRevision = prev.countsRevision ?? prev.counts.countsRevision ?? 0;
      if (!newerCountsRevision(currentRevision, incomingRevision) || (!incomingRevision && streamEvent.seq < prev.latestSeq)) return prev;
      return {
        ...prev,
        latestSeq: prev.latestSeq,
        counts: streamEvent.counts,
        countsRevision: incomingRevision,
      };
    }
    case "decision_updated": {
      return {
        ...prev,
        latestSeq,
      };
    }
    case "snapshot_stale": {
      return {
        ...prev,
        latestSeq,
      };
    }
  }
}

/** The same gate is used at the final cache write for full/lite queries and stream updates. */
export function mergeWatchSnapshot(previous: WatchState | undefined, incoming: WatchState): WatchState {
  if (!previous) return incoming;
  const base = previous.latestSeq > incoming.latestSeq ? { ...previous, providers: incoming.providers.length ? incoming.providers : previous.providers } : incoming;
  const previousRevision = previous.countsRevision ?? previous.counts.countsRevision ?? 0;
  const incomingRevision = incoming.countsRevision ?? incoming.counts.countsRevision ?? 0;
  return !newerCountsRevision(previousRevision, incomingRevision) || (!incomingRevision && previous.latestSeq > incoming.latestSeq) ? { ...base, counts: previous.counts, countsRevision: previousRevision } :
    { ...base, counts: incoming.counts, countsRevision: incomingRevision };
}
export function newerCountsRevision(current: number, incoming: number) { return incoming > current || (!incoming && !current); }

export class WatchCacheGate {
  private events: WatchStreamEvent[] = [];
  private lastCountsRevision = 0;
  accept(event: WatchStreamEvent) {
    if (event.type === "counts") {
      const revision = event.countsRevision ?? event.counts.countsRevision ?? 0;
      if (revision < this.lastCountsRevision) return false;
      if (revision && revision === this.lastCountsRevision) return true; // Another cache may still need this frame; never replace the buffered original.
      this.lastCountsRevision = revision;
      this.events = this.events.filter(item => item.type !== "counts");
    }
    this.events.push(event);
    if (this.events.length > 512) this.events.splice(0, this.events.length - 512);
    return true;
  }
  snapshot(previous: WatchState | undefined, incoming: WatchState) {
    let next = mergeWatchSnapshot(previous, incoming);
    for (const event of this.events) if (event.type === "counts" || event.seq > incoming.latestSeq) next = applyWatchStreamEvent(next, event)!;
    this.lastCountsRevision = Math.max(this.lastCountsRevision, next.countsRevision ?? next.counts.countsRevision ?? 0);
    return next;
  }
}

export function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  if (typeof err === "string" && err.trim().length > 0) {
    return err;
  }
  return fallback;
}
