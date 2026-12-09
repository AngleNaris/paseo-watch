import { z } from "zod";
import { type BotMessageIndexEntry, type WatchProjectSummarySchema, type WatchProjectThreadItemSchema } from "../shared/contracts";
import { decodeWatchQuote, quoteSnippet } from "../shared/quote";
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

export async function readProjectTimeline(paseo: PaseoApi, botId: string): Promise<TimelineRows> {
  const ref = paseo.agents.ref(botId);
  return guardedRead(paseo, `project-thread:${botId}`, async signal => {
    const options = { projection: "projected", limit: 200, wholeTurns: true } as const;
    let page = await ref.timeline.refetch({ ...options, direction: "tail" });
    const epoch = page.epoch;
    const pages: TimelineRows[] = [];
    const cursors = new Set<number>();
    while (true) {
      signal.throwIfAborted();
      if (page.error || page.agentId !== botId || page.epoch !== epoch || page.staleCursor || page.gap) {
        throw new Error("观星 Bot 时间线暂不完整，请刷新后重试");
      }
      pages.push(page.entries);
      if (!page.hasOlder) return pages.reverse().flat();
      const cursor = page.startCursor;
      if (!cursor || cursors.has(cursor.seq)) throw new Error("观星 Bot 时间线无法继续分页");
      cursors.add(cursor.seq);
      page = await ref.timeline.refetch({ ...options, direction: "before", cursor });
    }
  }, 8000);
}

export function projectTimeline(store: Store, botId: string, rows: TimelineRows, outgoing: ReadonlyMap<string, BotMessageIndexEntry> = new Map()) {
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
  const known = new Map(store.state.botMessageIndex.map(item => [item.messageId, item]));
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
      const messageId = item.type === "plugin" ? item.id : item.type === "user_message"
        ? item.clientMessageId ?? item.messageId ?? `${botId}:${row.seqStart}`
        : item.messageId ?? `${botId}:${row.seqStart}`;
      if (!messageId || messageId.endsWith(":undefined")) continue;
      const previous = outgoing.get(messageId) ?? known.get(messageId);
      const projectReply = item.type === "user_message" ? decodeProjectReply(item.text) : undefined;
      note(projectReply);
      const text = projectReply?.text ?? (item.type === "plugin" ? "" : item.text);
      let card = item.type === "plugin" ? { kind: item.kind, version: item.version, data: item.data as unknown } : undefined;
      const quote = item.type === "user_message" ? decodeWatchQuote(text) : null;
      const role = item.type === "plugin" ? "card" : item.type === "user_message" ? "user" : "assistant";
      let preview = text;
      if (item.type === "user_message") {
        const forward = parseWatchForwardMessage(text);
        const receipt = parseWatchReceiptMessage(text);
        const handoff = parseWatchHandoffMessage(text);
        if (quote) {
          note(quote.quoteRef);
          preview = quote.replyText;
          card = { kind: WATCH_QUOTED_REPLY_KIND, version: WATCH_QUOTED_REPLY_VERSION, data: parseWatchQuotedReplyMessage(text) };
        } else if (forward || receipt || handoff) {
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
      if (item.type === "plugin") {
        const data = record(item.data);
        if ([WATCH_FORWARD_KIND, WATCH_RECEIPT_KIND, WATCH_DISPATCH_STATUS_KIND, WATCH_HANDOFF_KIND].includes(item.kind)) note(data);
        preview = optionalString(data.summary, 48_000) ?? optionalString(data.body, 48_000) ?? optionalString(data.message, 48_000) ?? "";
      }
      const decision = store.state.decisions.find(entry => entry.sourceMessageId === messageId);
      note(decision);
      for (const key of previous?.projectKeys ?? []) note({ projectKey: key });
      timeline.push({
        messageId, turnId, role: card && !quote ? "card" : role, text, card, projectKeys: [...keys],
        quoteRef: quote?.quoteRef ?? previous?.quoteRef, decisionId: quote?.quoteRef.decisionId ?? decision?.id,
        snippetPreview: quoteSnippet(preview), createdAt: at,
      });
    }
    if (turnId && keys.size) {
      const set = turns.get(turnId) ?? new Set<string>();
      keys.forEach(key => set.add(key));
      turns.set(turnId, set);
    }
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
    if (key && decision.status === "open") projects.get(key)!.openDecisions++;
  }
  const index = timeline.slice(-600).map(({ text: _text, card: _card, ...item }): BotMessageIndexEntry => item);
  return { timeline, index, projects: [...projects.values()].sort((a, b) =>
    b.lastActivityAt.localeCompare(a.lastActivityAt) || a.projectKey.localeCompare(b.projectKey)) };
}

export async function getProjectThread(store: Store, paseo: PaseoApi, input: { projectKey?: string; offset: number; limit: number }) {
  const botId = store.state.botAgentId;
  const rows = botId ? await readProjectTimeline(paseo, botId) : [];
  if (store.state.botAgentId !== botId) throw new Error("观星 Bot 已变更，请刷新");
  const { timeline, index, projects } = projectTimeline(store, botId ?? "", rows);
  store.indexBotMessages(index);
  const matches = input.projectKey ? timeline.filter(item => item.projectKeys.includes(input.projectKey!)) : timeline;
  const end = Math.max(0, matches.length - input.offset);
  const items = matches.slice(Math.max(0, end - input.limit), end);
  const nextOffset = input.offset + items.length;
  return { ok: true, items, projects, totalCount: matches.length, hasMore: nextOffset < matches.length,
    nextOffset: nextOffset < matches.length ? nextOffset : undefined,
    decisions: store.state.decisions.filter(item => item.status === "open" && (!input.projectKey || item.projectKey === input.projectKey)) };
}
