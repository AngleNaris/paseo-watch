import { z } from "zod";
import { type BotMessageIndexEntry, type WatchProjectSummarySchema, type WatchProjectThreadItemSchema } from "../shared/contracts";
import { decodeWatchQuote, isWatchBotQuoteSource, quoteSnippet, WATCH_REPLY_ID } from "../shared/quote";
import {
  parseWatchForwardMessage, parseWatchReceiptMessage, parseWatchHandoffMessage, parseWatchQuotedReplyMessage,
  WATCH_FORWARD_KIND, WATCH_RECEIPT_KIND, WATCH_HANDOFF_KIND, WATCH_QUOTED_REPLY_KIND, WATCH_QUOTED_REPLY_VERSION, WATCH_DISPATCH_STATUS_KIND,
} from "../shared/timelineCards";
import { guardedRead } from "./network";
import type { PaseoAgentHandle, PaseoApi } from "./paseo-types";
import type { Store } from "./store";

type TimelineRows = Awaited<ReturnType<PaseoAgentHandle["timeline"]["refetch"]>>["entries"];
type ThreadItem = z.infer<typeof WatchProjectThreadItemSchema>;
type Project = z.infer<typeof WatchProjectSummarySchema>;
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const optionalString = (value: unknown, max = 256) =>
  typeof value === "string" && value.trim() && value.length <= max ? value : undefined;

export function encodeProjectReply(projectKey: string, text: string) {
  return `[星台项目 ${JSON.stringify(projectKey).replace(/\]/g, "\\u005d")}]\n${text}`;
}

function decodeProjectReply(text: string) {
  const match = /^\[星台项目 ("[^\r\n]+")\]\r?\n([\s\S]+)$/.exec(text);
  if (!match) return;
  try {
    const key = optionalString(JSON.parse(match[1]!), 512);
    if (key) return { projectKey: key, text: match[2]! };
  } catch { /* Plain user text. */ }
}

export async function readProjectTimeline(paseo: PaseoApi, botId: string, recentLimit?: number,
  stopAt?: (rows: TimelineRows) => boolean) {
  const ref = paseo.agents.ref(botId);
  const options = { projection: "projected", limit: recentLimit ?? 200, wholeTurns: true } as const;
  const pages: TimelineRows[] = [];
  const cursors = new Set<number>();
  const until = Date.now() + (recentLimit ? 1500 : 8000);
  type Page = Awaited<ReturnType<typeof ref.timeline.refetch>>;
  let cursor: Page["startCursor"] = null;
  let epoch: Page["epoch"] | undefined;
  try {
    for (let pageCount = 0; pageCount < 100; pageCount++) {
      const remaining = until - Date.now();
      if (remaining <= 0) throw new Error("历史读取超时");
      const anchor = cursor;
      const page: Page = await guardedRead(paseo, `project-thread:${botId}:${options.limit}:${anchor?.epoch ?? ""}:${anchor?.seq ?? "tail"}`,
        () => ref.timeline.refetch(anchor ? { ...options, direction: "before", cursor: anchor } : { ...options, direction: "tail" }), remaining);
      epoch ??= page.epoch;
      if (page.error || page.agentId !== botId || page.epoch !== epoch || page.staleCursor || page.gap) {
        throw new Error("历史游标已失效或存在缺口");
      }
      pages.push(page.entries);
      if (recentLimit || !page.hasOlder) return { rows: pages.reverse().flat(), partialReason: undefined };
      if (stopAt?.(page.entries)) return { rows: pages.reverse().flat(), partialReason: "已定位目标历史" };
      cursor = page.startCursor;
      if (!cursor || cursors.has(cursor.seq)) throw new Error("历史时间线无法继续分页");
      cursors.add(cursor.seq);
    }
    throw new Error("超过历史分页上限");
  } catch {
    return { rows: pages.reverse().flat(), partialReason: "观星 Bot 历史暂不完整，请刷新后重试" };
  }
}

export function timelineMessageId(botId: string, row: TimelineRows[number]) {
  const { item } = row;
  if (item.type === "plugin") return item.id;
  if (item.type === "user_message") return item.clientMessageId ?? item.messageId ?? `${botId}:${row.seqStart}`;
  if (item.type === "assistant_message") return item.messageId ?? `${botId}:${row.seqStart}`;
}

export function timelineHasSentMessage(rows: TimelineRows, messageId: string) {
  return rows.some(({ item }) => item.type === "user_message" &&
    (item.clientMessageId === messageId || item.messageId === messageId));
}

export function projectTimeline(store: Store, botId: string, rows: TimelineRows, outgoing: ReadonlyMap<string, BotMessageIndexEntry> = new Map()) {
  const verified = Boolean(botId && store.state.botAgentId === botId);
  if (!verified) rows = [];
  const projects = new Map<string, Project>();
  const noteProject = (value: unknown, at: string) => {
    const data = record(value);
    const serverId = optionalString(data.serverId);
    const event = optionalString(data.eventId) ? store.state.events.find(item => item.id === data.eventId) : undefined;
    const dispatch = optionalString(data.dispatchId) ? dispatches.get(String(data.dispatchId)) : undefined;
    const agent = optionalString(data.agentId) ? store.getBotTarget(serverId, String(data.agentId)) ??
      [...dispatches.values()].findLast(target => target.agentId === data.agentId && store.hostId(target.serverId) === store.hostId(serverId)) : undefined;
    const resolvedServerId = serverId ?? event?.serverId ?? dispatch?.serverId ?? agent?.serverId ?? undefined;
    const workspaceId = optionalString(data.workspaceId) ?? event?.workspaceId ?? dispatch?.workspaceId ?? agent?.workspaceId ?? undefined;
    const workspaceName = optionalString(data.workspaceName) ?? event?.workspaceName ?? dispatch?.workspaceName ?? agent?.workspaceName ?? undefined;
    const key = optionalString(data.projectKey, 512) ?? dispatch?.projectKey ?? store.projectKey(resolvedServerId, workspaceId);
    if (!key) return;
    const old = projects.get(key);
    projects.set(key, {
      projectKey: key, serverId: resolvedServerId ?? old?.serverId, workspaceId: workspaceId ?? old?.workspaceId,
      workspaceName: workspaceName ?? old?.workspaceName, lastActivityAt: !old || at > old.lastActivityAt ? at : old.lastActivityAt,
      pendingCount: old?.pendingCount ?? 0, openDecisions: old?.openDecisions ?? 0,
    });
    return key;
  };
  const dispatches = new Map(store.dispatches().map(item => [item.dispatchId, item]));
  const known = new Map(store.state.botMessageIndex.filter(item => isWatchBotQuoteSource(item, botId))
    .map(item => [item.messageId, item]));
  const trustedCards = new Set([WATCH_FORWARD_KIND, WATCH_RECEIPT_KIND, WATCH_DISPATCH_STATUS_KIND, WATCH_HANDOFF_KIND]);
  const turns = new Map<string, Set<string>>();
  const timeline: ThreadItem[] = [];
  for (const row of rows) {
    const { item, turnId } = row;
    const at = row.timestamp || new Date(0).toISOString();
    const keys = new Set<string>();
    const note = (data: unknown) => { const key = noteProject(data, at); if (key) keys.add(key); };
    if (item.type === "tool_call") {
      if (/(?:^|[.:/]|__)(?:watch_(?:reply_agent|dispatch_new_agent|resolve_permission|request_decision|resolve_decision))$/.test(item.name)) {
        const detail = record(item.detail);
        const dispatchId = optionalString(record(detail.output).dispatchId);
        const decisionId = optionalString(record(detail.input).decisionId) ?? optionalString(record(detail.output).decisionId);
        note(detail.input);
        note(detail.output);
        note(dispatchId ? dispatches.get(dispatchId) : undefined);
        note(decisionId ? store.state.decisions.find(item => item.id === decisionId) : undefined);
      }
    } else if (item.type === "user_message" || item.type === "assistant_message" || item.type === "plugin") {
      const messageId = timelineMessageId(botId, row);
      if (!messageId || messageId.endsWith(":undefined")) continue;
      const signed = item.type === "user_message" && WATCH_REPLY_ID.test(messageId);
      const authenticated = signed && store.verifyReply(botId, messageId, item.text);
      const previous = signed && !authenticated ? undefined : outgoing.get(messageId) ?? known.get(messageId);
      const envelope = authenticated && item.type === "user_message"
        ? item.text.startsWith("[星台引用 ") ? "quote" : item.text.startsWith("[星台项目 ") ? "project" : undefined
        : previous?.watchEnvelope;
      const projectReply = envelope === "project" && item.type === "user_message" ? decodeProjectReply(item.text) : undefined;
      const text = projectReply?.text ?? (item.type === "plugin" ? "" : item.text);
      let card = item.type === "plugin" ? { kind: item.kind, version: item.version, data: item.data as unknown } : undefined;
      const quote = item.type === "user_message" && envelope === "quote" ? decodeWatchQuote(text) : null;
      const quoteRef = authenticated ? quote?.quoteRef : previous?.quoteRef;
      const role = item.type === "plugin" ? "card" : item.type === "user_message" ? "user" : "assistant";
      let preview = text;
      if (item.type === "user_message" && envelope === "notice") {
        const forward = parseWatchForwardMessage(text);
        const receipt = parseWatchReceiptMessage(text);
        const handoff = parseWatchHandoffMessage(text);
        if (forward || receipt || handoff) {
          note(forward ?? receipt ?? handoff);
          preview = forward?.body ?? receipt?.message ?? handoff!.userText;
          card = { kind: forward ? WATCH_FORWARD_KIND : receipt ? WATCH_RECEIPT_KIND : WATCH_HANDOFF_KIND, version: 1, data: forward ?? receipt ?? handoff };
        } else if (text.startsWith("[星台派发异常] ")) {
          try {
            const groups = JSON.parse(text.slice(text.lastIndexOf("\n") + 1)) as unknown;
            if (Array.isArray(groups)) for (const group of groups) {
              const targets = record(group).targets;
              if (Array.isArray(targets)) targets.forEach(note);
            }
          } catch { /* Not a structured dispatch alert. */ }
        }
      }
      if (quote && quoteRef) {
        preview = quote.replyText;
        card = { kind: WATCH_QUOTED_REPLY_KIND, version: WATCH_QUOTED_REPLY_VERSION, data: parseWatchQuotedReplyMessage(text) };
      }
      if (item.type === "plugin") {
        const data = record(item.data);
        if (item.pluginId === (process.env.PASEO_PLUGIN_ID?.trim() || "paseo-watch") && trustedCards.has(item.kind)) note(data);
        preview = optionalString(data.summary, 48_000) ?? optionalString(data.body, 48_000) ?? optionalString(data.message, 48_000) ?? "";
      }
      const decision = item.type === "assistant_message" ? store.state.decisions.find(entry =>
        entry.sourceBotId === botId && entry.sourceMessageId === messageId) : undefined;
      note(decision);
      note(projectReply);
      note(quoteRef);
      for (const key of previous?.projectKeys ?? []) note({ projectKey: key });
      timeline.push({
        messageId, watchBotId: botId, watchEnvelope: envelope, turnId, role: card && !quote ? "card" : role, text, card, projectKeys: [...keys],
        quoteRef, decisionId: quoteRef?.decisionId ?? decision?.id,
        snippetPreview: quoteSnippet(preview), createdAt: at,
      });
    }
    if (turnId && keys.size) {
      const set = turns.get(turnId) ?? new Set<string>();
      keys.forEach(key => set.add(key));
      turns.set(turnId, set);
    }
  }
  for (const item of known.values()) if (!item.watchPending) {
    for (const key of item.projectKeys) noteProject({ projectKey: key }, item.createdAt);
  }
  for (const item of timeline) {
    if (item.turnId) item.projectKeys = [...new Set([...item.projectKeys, ...(turns.get(item.turnId) ?? [])])];
  }
  for (const event of store.state.events) {
    const key = noteProject(event, event.createdAt);
    if (key && !event.handled) projects.get(key)!.pendingCount++;
  }
  for (const target of dispatches.values()) noteProject(target, target.phaseUpdatedAt ?? target.dispatchedAt);
  for (const decision of store.state.decisions) {
    const key = noteProject(decision, decision.resolvedAt ?? decision.createdAt);
    if (key && (decision.status === "open" || decision.status === "resolving")) projects.get(key)!.openDecisions++;
  }
  const index = timeline.slice(-600).map(({ text: _text, card: _card, ...item }): BotMessageIndexEntry => item);
  return { timeline, index, projects: [...projects.values()].sort((a, b) =>
    b.lastActivityAt.localeCompare(a.lastActivityAt) || a.projectKey.localeCompare(b.projectKey)) };
}

export function bindDecisionSources(store: Store, botId: string, rows: TimelineRows) {
  if (store.state.botAgentId !== botId) return;
  for (const decision of store.state.decisions) {
    if (decision.sourceMessageId || decision.sourceBotId !== botId || !decision.sourceTurnId) continue;
    const row = rows.findLast(row => row.turnId === decision.sourceTurnId && row.item.type === "assistant_message");
    if (row?.item.type !== "assistant_message") continue;
    const messageId = row.item.messageId ?? (row.seqStart != null ? `${botId}:${row.seqStart}` : undefined);
    if (messageId) store.bindDecisionSource(decision.id, messageId);
  }
}

export async function getProjectThread(store: Store, paseo: PaseoApi, input: { projectKey?: string; offset?: number; limit: number; beforeMessageId?: string }) {
  const botId = store.state.botAgentId;
  const listOnly = !input.projectKey && !input.beforeMessageId && !input.offset && input.limit <= 1;
  const result = botId && !listOnly ? await readProjectTimeline(paseo, botId) : { rows: [], partialReason: undefined };
  if (store.state.botAgentId !== botId) throw new Error("观星 Bot 已变更，请刷新");
  if (botId) bindDecisionSources(store, botId, result.rows);
  const { timeline, index, projects } = projectTimeline(store, botId ?? "", result.rows);
  store.indexBotMessages(index, false, false);
  const matches = input.projectKey ? timeline.filter(item => item.projectKeys.includes(input.projectKey!)) : timeline;
  const offset = input.beforeMessageId ? 0 : input.offset ?? 0;
  const anchor = input.beforeMessageId ? matches.findIndex(item => item.messageId === input.beforeMessageId) : undefined;
  const end = anchor === undefined ? Math.max(0, matches.length - offset) : Math.max(0, anchor);
  const items = matches.slice(Math.max(0, end - input.limit), end);
  const hasMore = end > items.length;
  const partialReason = result.partialReason ?? (anchor === -1 ? "历史分页锚点不再可用，请刷新" : undefined);
  return { ok: true, items, projects, totalCount: matches.length, hasMore, watchBotId: botId ?? undefined,
    partial: partialReason ? true : undefined, partialReason,
    nextOffset: hasMore && !input.beforeMessageId ? offset + items.length : undefined,
    nextBeforeMessageId: hasMore ? items[0]?.messageId : undefined,
    decisions: store.state.decisions.filter(item => (item.status === "open" || item.status === "resolving") && (!input.projectKey || item.projectKey === input.projectKey)) };
}
