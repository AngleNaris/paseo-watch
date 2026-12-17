import { z } from "zod";
import { win32 } from "node:path";
import { randomUUID } from "node:crypto";
import { THREAD_PAGE } from "../shared/history-window";
import { type BotMessageIndexEntry, type WatchProjectSummarySchema, type WatchProjectThreadItemSchema } from "../shared/contracts";
import { decodeWatchQuote, isWatchBotQuoteSource, quoteSnippet, WATCH_REPLY_ID } from "../shared/quote";
import {
  isAgentMessageTool, parseWatchForwardMessage, parseWatchReceiptMessage, parseWatchHandoffMessage, parseWatchQuotedReplyMessage,
  WATCH_FORWARD_KIND, WATCH_RECEIPT_KIND, WATCH_HANDOFF_KIND, WATCH_QUOTED_REPLY_KIND, WATCH_QUOTED_REPLY_VERSION, WATCH_DISPATCH_STATUS_KIND, WATCH_DECISION_KIND,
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
const timestamp = (at: string) => Date.parse(at) || 0;
const systemCards = new Set([WATCH_DISPATCH_STATUS_KIND, WATCH_RECEIPT_KIND]);
const actionTools = new Map([
  ["dispatch", "watch_dispatch_new_agent"], ["reply", "watch_reply_agent"], ["permission", "watch_resolve_permission"],
]);
const projectTool = /(?:^|[.:/]|__)(watch_(?:reply_agent|dispatch_new_agent|resolve_permission|request_decision|resolve_decision|fetch_media|dispatch_status))$/;
const watchToolName = (name: string) => projectTool.exec(name)?.[1];
const rowWatchTool = (item: TimelineRows[number]["item"]) => {
  if (item.type !== "tool_call") return;
  const command = record(item.detail).command;
  // ACP's canonical and projected histories both use this display wrapper.
  return item.name === "call_mcp_tool" && typeof command === "string"
    ? watchToolName(/^MCP Tool (\S+)$/.exec(command)?.[1] ?? "") : watchToolName(item.name);
};

function logicalTurns(rows: TimelineRows) {
  let active: string | undefined;
  return rows.map(({ item, turnId }, index) => {
    // timeline.append does not belong to the model run by default.
    if (item.type === "plugin") return { key: turnId ? "turn:" + turnId : undefined, surrounding: active };
    const trigger = item.type === "user_message" ||
      (item.type === "tool_call" && (item.agentMessage !== undefined || item.name === "heartbeat"));
    if (turnId || !active || trigger) {
      active = turnId ? "turn:" + turnId : "segment:" + index;
    }
    return { key: active, surrounding: active };
  });
}

export function encodeProjectReply(projectKey: string, text: string) {
  return `[星台项目 ${JSON.stringify(projectKey).replace(/\]/g, "\\u005d")}]\n${text}`;
}

export function decodeProjectReply(text: string) {
  const match = /^\[星台项目 ("[^\r\n]+")\]\r?\n([\s\S]+)$/.exec(text);
  if (!match) return;
  try {
    const key = optionalString(JSON.parse(match[1]!), 512);
    if (key) return { projectKey: key, text: match[2]! };
  } catch { /* Plain user text. */ }
}

type Cursor = { epoch: string; seq: number };
// Only retain navigation coordinates, never host pages or RPC results. Start at
// the page containing the anchor so attribution still sees the complete turn.
type Anchor = { cursor: Cursor; continuation?: boolean };
const anchors = new WeakMap<Store, Map<string, Anchor>>();
const REMOTE_NAME_REFRESH_TTL_MS = 60_000;
const REMOTE_NAME_FAILURE_BACKOFF_MS = 30_000;
const remoteNameRefreshAt = new WeakMap<Store, Map<string, number>>();

export interface ProjectNameSource {
  getWorkspaces(): ReadonlyArray<{ id: string; serverId: string | null; name: string; directory: string }>;
  getHosts(): ReadonlyArray<{ serverId: string | null; isLocal: boolean; enabled: boolean; status: string; businessHealth?: string }>;
}
type ThreadWindow = {
  start?: Cursor;
  sufficient: (rows: TimelineRows, before: Cursor | null, count: number, hasOlder: boolean) => boolean;
  more?: Cursor;
};

export async function readProjectTimeline(paseo: PaseoApi, botId: string, recentLimit?: number,
  stopAt?: (rows: TimelineRows) => boolean, window?: ThreadWindow) {
  const ref = paseo.agents.ref(botId);
  const options = { projection: "projected", limit: recentLimit ?? 200, wholeTurns: true } as const;
  const pages: TimelineRows[] = [];
  const cursors = new Set<number>();
  const until = Date.now() + (recentLimit ? 1500 : 8000);
  type Page = Awaited<ReturnType<typeof ref.timeline.refetch>>;
  let cursor: Page["startCursor"] = window?.start ?? null;
  let epoch: Page["epoch"] | undefined = cursor?.epoch;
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
      if (window?.sufficient(page.entries, anchor, pages.length, page.hasOlder) && page.hasOlder) {
        if (!page.startCursor || page.startCursor.epoch !== epoch || (anchor && page.startCursor.seq >= anchor.seq))
          throw new Error("历史时间线无法继续分页");
        window.more = page.startCursor;
        return { rows: pages.reverse().flat(), partialReason: undefined };
      }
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
  const nameTimes = new Map<string, number>();
  const noteProject = (value: unknown, at: string) => {
    const data = record(value);
    const serverId = optionalString(data.serverId);
    const event = optionalString(data.eventId) ? store.state.events.find(item => item.id === data.eventId) : undefined;
    const dispatch = optionalString(data.dispatchId) ? dispatches.get(String(data.dispatchId)) : undefined;
    const agent = optionalString(data.agentId) ? store.getBotTarget(serverId, String(data.agentId)) ??
      [...dispatches.values()].findLast(target => target.agentId === data.agentId && store.hostId(target.serverId) === store.hostId(serverId)) : undefined;
    const resolvedServerId = serverId ?? event?.serverId ?? dispatch?.serverId ?? agent?.serverId ?? undefined;
    const workspaceId = optionalString(data.workspaceId) ?? event?.workspaceId ?? dispatch?.workspaceId ?? agent?.workspaceId ?? undefined;
    const key = optionalString(data.projectKey, 512) ?? store.projectKey(resolvedServerId, workspaceId) ?? dispatch?.projectKey;
    if (!key) return;
    const old = projects.get(key);
    let workspaceName = old?.workspaceName;
    const noteName = (name: unknown, observedAt: string) => {
      if (typeof name !== "string" || !name.trim()) return;
      const time = timestamp(observedAt);
      if (time <= (nameTimes.get(key) ?? -Infinity)) return;
      nameTimes.set(key, time);
      workspaceName = name;
    };
    noteName(data.workspaceName, optionalString(data.dispatchedAt) ?? optionalString(data.createdAt) ?? at);
    if (event) noteName(event.workspaceName, event.createdAt);
    if (dispatch) noteName(dispatch.workspaceName, dispatch.dispatchedAt);
    if (agent) noteName(agent.workspaceName, agent.dispatchedAt);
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
  const trustedCards = new Set([WATCH_FORWARD_KIND, WATCH_RECEIPT_KIND, WATCH_DISPATCH_STATUS_KIND, WATCH_HANDOFF_KIND, WATCH_DECISION_KIND]);
  const groups = logicalTurns(rows);
  const messageGroups = new Map(rows.flatMap((row, i) => {
    const id = timelineMessageId(botId, row);
    const group = groups[i]?.key;
    if (!id || !group || (row.item.type !== "assistant_message" && row.item.type !== "user_message")) return [];
    return [...new Set([id, row.item.messageId])].flatMap(id => id ? [[id, group] as const] : []);
  }));
  const turns = new Map<string, Set<string>>();
  const timeline: ThreadItem[] = [];
  const itemGroups = new Map<ThreadItem, string>();
  const lastTool = new Map<string, { group: string; at: number; keys: Set<string>; dispatchId?: string }>();
  const noteTurn = (group: string | undefined, keys: Iterable<string>) => {
    if (!group) return;
    const set = turns.get(group) ?? new Set<string>();
    for (const key of keys) set.add(key);
    if (set.size) turns.set(group, set);
  };
  const noteNotice = (text: string, note: (data: unknown) => void) => {
    const forward = parseWatchForwardMessage(text);
    const receipt = parseWatchReceiptMessage(text);
    const handoff = parseWatchHandoffMessage(text);
    note(forward ?? receipt ?? handoff);
    if (text.startsWith("[星台派发异常] ")) {
      try {
        const groups: unknown = JSON.parse(text.trimEnd().split(/\r?\n/).at(-1)!);
        if (Array.isArray(groups)) for (const group of groups) {
          const targets = record(group).targets;
          if (Array.isArray(targets)) targets.forEach(note);
        }
      } catch { /* Not a structured dispatch alert. */ }
    }
    return { forward, receipt, handoff };
  };
  for (const [i, row] of rows.entries()) {
    const { item, turnId } = row;
    const { key: group, surrounding } = groups[i]!;
    const at = row.timestamp || new Date(0).toISOString();
    const keys = new Set<string>();
    const note = (data: unknown) => { const key = noteProject(data, at); if (key) keys.add(key); };
    if (item.type === "tool_call") {
      const notice = item.agentMessage;
      // Current Paseo renders plugin self-sends as agent_message tools, not user messages.
      if (isAgentMessageTool(item) && notice?.sender?.id === botId && !store.hostId(notice.sender.serverId) && notice.event === "message") {
        noteNotice(notice.text, note);
      }
      const tool = rowWatchTool(item);
      if (tool) {
        const detail = record(item.detail);
        const input = record(detail.input);
        const output = record(detail.output);
        const dispatchId = optionalString(input.dispatchId) ?? optionalString(output.dispatchId);
        const decisionId = optionalString(input.decisionId) ?? optionalString(output.decisionId);
        note(detail.input);
        note(detail.output);
        note(dispatchId ? dispatches.get(dispatchId) : undefined);
        note(decisionId ? store.state.decisions.find(item => item.id === decisionId) : undefined);
        if (group) lastTool.set(tool, { group, at: Date.parse(at), keys, dispatchId });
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
        const { forward, receipt, handoff } = noteNotice(text, note);
        if (forward || receipt || handoff) {
          preview = forward?.body ?? receipt?.message ?? handoff?.body ?? handoff!.userText;
          card = { kind: forward ? WATCH_FORWARD_KIND : receipt ? WATCH_RECEIPT_KIND : WATCH_HANDOFF_KIND, version: 1, data: forward ?? receipt ?? handoff };
        }
      } else if (item.type === "user_message" && !signed && !envelope && text.includes("[处理事件：")) {
        // A manually submitted draft has no server-issued notice envelope.
        // Only a matching retained event can attribute its turn to a project.
        const handoff = parseWatchHandoffMessage(text);
        if (handoff?.body && handoff.eventId) {
          const event = store.state.events.find(e => e.id === handoff.eventId && e.agentId === handoff.agentId &&
            store.hostId(e.serverId) === store.hostId(handoff.serverId));
          if (event) note(event);
          preview = handoff.body;
          card = { kind: WATCH_HANDOFF_KIND, version: 1, data: handoff };
        }
      }
      if (quote && quoteRef) {
        preview = quote.replyText;
        card = { kind: WATCH_QUOTED_REPLY_KIND, version: WATCH_QUOTED_REPLY_VERSION, data: parseWatchQuotedReplyMessage(text) };
      }
      if (item.type === "plugin") {
        const data = record(item.data);
        if (item.pluginId === (process.env.PASEO_PLUGIN_ID?.trim() || "paseo-watch") && trustedCards.has(item.kind)) {
          const decision = item.kind === WATCH_DECISION_KIND
            ? store.state.decisions.find(entry => entry.id === data.decisionId) : undefined;
          note(data);
          note(decision);
          const source = optionalString(data.sourceMessageId) ?? decision?.sourceMessageId;
          const link = source ? messageGroups.get(source) : undefined;
          const tool = watchToolName(optionalString(data.tool) ?? "") ??
            actionTools.get(optionalString(data.actionKind) ?? "") ??
            (item.kind === WATCH_DECISION_KIND ? "watch_request_decision" : undefined);
          const recent = tool ? lastTool.get(tool) : undefined;
          const age = recent ? Date.parse(at) - recent.at : NaN;
          // Async cards may be interleaved with unrelated chat. Only pair a
          // nearby unbound card with a compatible operation in this run.
          const correlated = recent && recent.group === surrounding && age >= 0 && age <= 30_000 &&
            (!recent.dispatchId || data.dispatchId === recent.dispatchId) &&
            (!recent.keys.size || [...keys].every(key => recent.keys.has(key))) ? recent.group : undefined;
          noteTurn(group ?? link ?? (decision?.sourceTurnId ? "turn:" + decision.sourceTurnId : undefined) ?? correlated, keys);
          // The project view already renders decisions from the live collection.
          if (item.kind === WATCH_DECISION_KIND) continue;
        }
        preview = optionalString(data.summary, 48_000) ?? optionalString(data.body, 48_000) ?? optionalString(data.message, 48_000) ??
          (item.kind === WATCH_HANDOFF_KIND ? optionalString(data.userText, 48_000) : undefined) ?? "";
      }
      const decision = item.type === "assistant_message" ? store.state.decisions.find(entry =>
        entry.sourceBotId === botId && entry.sourceMessageId === messageId) : undefined;
      note(decision);
      note(projectReply);
      note(quoteRef);
      for (const key of previous?.projectKeys ?? []) note({ projectKey: key });
      const entry: ThreadItem = {
        messageId, watchBotId: botId, watchEnvelope: envelope, turnId, role: card && !quote ? "card" : role, text, card, projectKeys: [...keys],
        quoteRef, decisionId: quoteRef?.decisionId ?? decision?.id,
        snippetPreview: quoteSnippet(preview), createdAt: at,
      };
      timeline.push(entry);
      if (group && item.type !== "plugin") itemGroups.set(entry, group);
    }
    noteTurn(group, keys);
  }
  for (const item of known.values()) if (!item.watchPending) {
    for (const key of item.projectKeys) noteProject({ projectKey: key }, item.createdAt);
  }
  for (const decision of store.state.decisions) {
    if (!verified || decision.sourceBotId !== botId || !decision.sourceTurnId) continue;
    const key = noteProject(decision, decision.createdAt);
    if (key) noteTurn("turn:" + decision.sourceTurnId, [key]);
  }
  for (const item of timeline) {
    const group = itemGroups.get(item);
    if (group) item.projectKeys = [...new Set([...item.projectKeys, ...(turns.get(group) ?? [])])];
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

export function completedProjectRows(rows: TimelineRows, turnId?: string) {
  const groups = logicalTurns(rows);
  const group = turnId ? "turn:" + turnId : groups.findLast(entry => entry.key)?.key;
  return group ? rows.filter((_, i) => groups[i]?.key === group) : [];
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

function projectWorkspace(project: Project) {
  // Some index entries contain only the project key, not workspace metadata.
  try {
    const key: unknown = JSON.parse(project.projectKey);
    if (Array.isArray(key) && key.length === 2 && (key[0] === null || typeof key[0] === "string") &&
        typeof key[1] === "string" && key[1]) return { serverId: key[0] as string | null, workspaceId: key[1] };
  } catch { /* Legacy opaque project keys. */ }
  return { serverId: project.serverId, workspaceId: project.workspaceId };
}

async function refreshProjectNames(store: Store, paseo: PaseoApi, projects: Project[], remoteHosts?: ProjectNameSource) {
  const identities = projects.map(project => ({ project, ...projectWorkspace(project) })).filter(p => p.workspaceId);
  const needsRemote = identities.some(p => store.hostId(p.serverId));
  const cachedHostList = remoteHosts ? remoteHosts.getHosts() : undefined;
  const hasCachedDirectory = Boolean(cachedHostList && cachedHostList.length > 0);
  const directory = needsRemote && !hasCachedDirectory
    ? await guardedRead(paseo, "hosts", () => paseo.hosts.list(), 2000).catch(() => undefined) : undefined;
  store.rememberSelf(directory?.self.serverId);
  const byHost = new Map<string | null, typeof identities>();
  for (const identity of identities) {
    const sid = store.hostId(identity.serverId);
    const entries = byHost.get(sid);
    if (entries) entries.push(identity);
    else byHost.set(sid, [identity]);
  }
  const applyNames = (
    sid: string | null,
    entries: typeof identities,
    live: Map<string, { name: string; directoryBase: string }> | undefined,
    clearMissing = true,
  ) => {
    for (const { project, workspaceId } of entries) {
      const current = live?.get(workspaceId!);
      if (current || clearMissing) store.setLiveWorkspaceName(sid, workspaceId!, current);
      if (!current) continue;
      project.workspaceId = workspaceId;
      project.workspaceName = current.name;
    }
  };
  await Promise.all([...byHost].map(async ([sid, entries]) => {
    const ids = new Set(entries.map(p => p.workspaceId!));
    if (sid && remoteHosts) {
      const hostInfo = cachedHostList?.find(host => !host.isLocal && store.hostId(host.serverId) === sid);
      const offline = hostInfo
        ? (!hostInfo.enabled || hostInfo.status !== "online")
        : Boolean(directory && !directory.hosts.some(host => host.serverId === sid && host.enabled && host.status === "online"));
      if (offline) {
        applyNames(sid, entries, new Map(), true);
        return;
      }
      const cachedWorkspaces = remoteHosts.getWorkspaces().filter(ws => store.hostId(ws.serverId) === sid);
      if (cachedWorkspaces.length > 0) {
        const found = new Map<string, { name: string; directoryBase: string }>();
        for (const ws of cachedWorkspaces) {
          if (!ids.has(ws.id) || !ws.name?.trim()) continue;
          found.set(ws.id, { name: ws.name, directoryBase: win32.basename(ws.directory ?? "") });
        }
        applyNames(sid, entries, found, true);
        return;
      }
      // Avoid spawning throwaway hosts.route.open.request loops on every RPC when host is degraded or recently probed.
      const degraded = hostInfo?.businessHealth === "degraded" || hostInfo?.businessHealth === "unreachable";
      let refreshMap = remoteNameRefreshAt.get(store);
      if (!refreshMap) { refreshMap = new Map(); remoteNameRefreshAt.set(store, refreshMap); }
      const nextAllowedAt = refreshMap.get(sid) ?? 0;
      if (degraded || Date.now() < nextAllowedAt) {
        for (const { project, workspaceId } of entries) {
          const existing = store.getLiveWorkspaceName(sid, workspaceId!);
          if (!existing) continue;
          project.workspaceId = workspaceId;
          project.workspaceName = existing.name;
        }
        return;
      }
      refreshMap.set(sid, Date.now() + REMOTE_NAME_FAILURE_BACKOFF_MS);
      const live = await guardedRead(store, `project-workspaces:${sid}`, async signal => {
        const found = new Map<string, { name: string; directoryBase: string }>();
        const dir = directory ?? await guardedRead(store, "project-hosts-list", () => paseo.hosts.list(), 2000, signal).catch(() => undefined);
        if (dir && !dir.hosts.some(host => host.serverId === sid && host.enabled && host.status === "online")) return found;
        const api = await paseo.hosts.client(sid);
        try {
          let cursor: string | undefined;
          const seen = new Set<string>();
          do {
            signal.throwIfAborted();
            const page = await guardedRead(api, `project-workspace-page:${cursor ?? ""}`,
              () => api.workspaces.list({ page: { limit: 100, cursor } }), 3500, signal);
            for (const ws of page.entries) {
              if (!ids.has(ws.id) || !ws.name?.trim()) continue;
              found.set(ws.id, { name: ws.name, directoryBase: win32.basename(ws.workspaceDirectory ?? "") });
            }
            cursor = page.pageInfo?.hasMore ? page.pageInfo.nextCursor ?? undefined : undefined;
            if (!cursor || seen.has(cursor)) break;
            seen.add(cursor);
          } while (found.size < ids.size);
          refreshMap!.set(sid, Date.now() + REMOTE_NAME_REFRESH_TTL_MS);
          return found;
        } finally {
          await guardedRead(api, "project-workspace-release", () => api.dispose(), 1000).catch(() => {});
        }
      }, 5000).catch(() => undefined);
      applyNames(sid, entries, live, Boolean(live));
      return;
    }
    // Deduplicate simultaneous directory reads for the same caller/host.
    const live = await guardedRead(paseo, JSON.stringify(["project-workspaces", sid, [...ids].sort()]), async signal => {
      const found = new Map<string, { name: string; directoryBase: string }>();
      if (sid && !directory?.hosts.some(host => host.serverId === sid && host.enabled && host.status === "online")) return found;
      const api = sid ? await paseo.hosts.client(sid) : paseo;
      try {
        let cursor: string | undefined;
        const seen = new Set<string>();
        do {
          signal.throwIfAborted();
          const page = await guardedRead(api, `project-workspace-page:${cursor ?? ""}`,
            () => api.workspaces.list({ page: { limit: 100, cursor } }), 3500, signal);
          for (const ws of page.entries) {
            if (!ids.has(ws.id) || !ws.name?.trim()) continue;
            found.set(ws.id, { name: ws.name, directoryBase: win32.basename(ws.workspaceDirectory ?? "") });
          }
          cursor = page.pageInfo?.hasMore ? page.pageInfo.nextCursor ?? undefined : undefined;
          if (!cursor || seen.has(cursor)) break;
          seen.add(cursor);
        } while (found.size < ids.size);
        return found;
      } finally {
        if (sid) await guardedRead(api, "project-workspace-release", () => api.dispose(), 1000).catch(() => {});
      }
    }, 5000).catch(() => undefined);
    applyNames(sid, entries, live, true);
  }));
}

export async function getProjectThread(store: Store, paseo: PaseoApi, input: { projectKey?: string; offset?: number; limit: number; beforeMessageId?: string; includeSystemCards?: boolean; includeClosedDecisions?: boolean }, remoteHosts?: ProjectNameSource) {
  const botId = store.state.botAgentId;
  const listOnly = !input.projectKey && !input.beforeMessageId && !input.offset && input.limit <= 1;
  const key = (id: string) => JSON.stringify([botId, input.projectKey, !!input.includeSystemCards, id]);
  const cache = anchors.get(store) ?? new Map<string, Anchor>();
  anchors.set(store, cache);
  const resume = input.beforeMessageId ? cache.get(key(input.beforeMessageId)) : undefined;
  const beforeId = resume?.continuation ? undefined : input.beforeMessageId;
  const locations = new Map<string, Cursor>();
  let reached = !beforeId;
  let found = 0;
  const window: ThreadWindow = {
    start: resume?.cursor,
    sufficient(rows, before, count, hasOlder) {
      if (before) for (const row of rows) {
        const id = timelineMessageId(botId!, row);
        if (id) locations.set(id, before);
      }
      if (!hasOlder) return false;
      // Cover the 600-entry index plus one cold page for evicted, signed
      // replies. A sparse project then continues with a scoped cursor.
      if (count >= 4 && !input.offset && input.limit <= THREAD_PAGE) return true;
      if (rows.length < THREAD_PAGE && !before) return false;
      const { timeline } = projectTimeline(store, botId!, rows);
      for (let i = timeline.length - 1; i >= 0; i--) {
        const item = timeline[i];
        if (!reached) { reached = item.messageId === beforeId; continue; }
        if (input.projectKey && !item.projectKeys.includes(input.projectKey)) continue;
        if (!input.includeSystemCards && item.card && systemCards.has(item.card.kind)) continue;
        if (++found > input.limit + (input.offset ?? 0)) return true;
      }
      return false;
    },
  };
  const result = botId && !listOnly ? await readProjectTimeline(paseo, botId, undefined, undefined, window) : { rows: [], partialReason: undefined };
  if (store.state.botAgentId !== botId) throw new Error("观星 Bot 已变更，请刷新");
  if (botId) bindDecisionSources(store, botId, result.rows);
  const { timeline, index, projects } = projectTimeline(store, botId ?? "", result.rows);
  store.indexBotMessages(index, false, false);
  await refreshProjectNames(store, paseo, projects, remoteHosts);
  if (store.state.botAgentId !== botId) throw new Error("观星 Bot 已变更，请刷新");
  const scoped = input.projectKey ? timeline.filter(item => item.projectKeys.includes(input.projectKey!)) : timeline;
  const visible = scoped.filter(item => !item.card || !systemCards.has(item.card.kind));
  const hiddenSystemCardCount = input.includeSystemCards ? 0 : scoped.length - visible.length;
  const matches = input.includeSystemCards ? scoped : visible;
  const offset = input.beforeMessageId ? 0 : input.offset ?? 0;
  const anchor = beforeId ? matches.findIndex(item => item.messageId === beforeId) : undefined;
  const end = anchor === undefined ? Math.max(0, matches.length - offset) : Math.max(0, anchor);
  const items = matches.slice(Math.max(0, end - input.limit), end);
  const hasMore = anchor !== -1 && (end > items.length || !!window.more);
  let next = items[0]?.messageId;
  if (window.more && end === items.length && hasMore) {
    // No matching row left to anchor on. Issue a scoped, opaque continuation.
    next = "watch-page:" + randomUUID();
    cache.set(key(next), { cursor: window.more, continuation: true });
  } else if (hasMore && next && locations.has(next)) {
    cache.set(key(next), { cursor: locations.get(next)! });
  }
  if (cache.size > 128) cache.delete(cache.keys().next().value!);
  if (input.beforeMessageId && (result.partialReason || anchor === -1)) cache.delete(key(input.beforeMessageId));
  const partialReason = result.partialReason ?? (anchor === -1 ? "历史分页锚点不再可用，请刷新" : undefined);
  const { seq: snapshotSeq, decisions } = store.state;
  return { ok: true, snapshotSeq, items, projects, totalCount: matches.length, hiddenSystemCardCount, hasMore, watchBotId: botId ?? undefined,
    windowed: window.start || window.more ? true : undefined,
    partial: partialReason ? true : undefined, partialReason,
    nextOffset: hasMore && items.length && !input.beforeMessageId ? offset + items.length : undefined,
    nextBeforeMessageId: hasMore ? next : undefined,
    decisions: decisions.filter(item =>
      (!input.projectKey || item.projectKey === input.projectKey) &&
      (input.includeClosedDecisions || item.status === "open" || item.status === "resolving" || (Boolean(input.projectKey) && item.status === "resolved"))) };
}
