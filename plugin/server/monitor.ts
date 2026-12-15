/// <reference types="node" />
import { hostname } from "node:os";
import { basename } from "node:path";
import type { PaseoApi } from "./paseo-types";
import type { PluginHookAgent, PluginServerContext } from "@getpaseo/plugin/server";
import type { ActiveAgentSummary, ProviderOption, WatchSettings } from "../shared/contracts";
import { attentionKey, offerAttention, recordAttention, type BotForwardCallback } from "./attention";
import { completedObservation, completionIdentity, expectedCompletionTurn, needsCompletion, observe } from "./observation";
import { Store } from "./store";
import { HostDiscovery, HostReadError } from "./discovery";
import { guardedRead, ReadStillPendingError } from "./network";
import { permissionAttention } from "./questions";
import { extractQuestions, formatQuestions, isQuestionRequest, type QuestionRequest } from "../shared/questions";
import { limitEventBody } from "../shared/timelineCards";

import { BOT_ROLE, BOT_TAG, listActiveAgents, runningConversationIds } from "./activity";
export { BOT_ROLE, BOT_TAG };

const WATCH_TOOL_EXACT_RE =
  /^(?:(?:mcp__)?(?:paseo(?:[_-]watch)?)(?:__|:|\/|\.))?(watch_list_attention|watch_list_media|watch_fetch_media|watch_schedule_patrol|watch_dispatch_status|watch_dismiss_dispatch|watch_reply_agent|watch_resolve_permission|watch_dispatch_new_agent|watch_memory_read|watch_memory_save|watch_memory_delete|watch_request_decision|watch_resolve_decision)$/i;
const NATIVE_DELEGATE = /^(?:(?:mcp__)?paseo(?:__|:|\/|\.))?(?:create_agent|send_agent_prompt|list_hosts|list_workspaces|spawn_agent|send_input|invoke_subagent)$/i;
const PASSIVE_DETAIL = new Set(["unknown", "plain_text"]);

export function isDutyBot(agent: Pick<PluginHookAgent, "id"> & Partial<Pick<PluginHookAgent, "metadata" | "background">>, store: Store) {
  return !agent.background && agent.id === store.state.botAgentId && agent.metadata?.[BOT_ROLE] === BOT_TAG;
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isVerifiedDutyBotWatchTool(request: {
  name?: string;
  title?: string;
  kind?: string;
  detail?: { type?: string };
}): boolean {
  if (request.kind !== "tool") return false;
  const rawName = typeof request.name === "string" ? request.name.trim() : "";
  if (!rawName || /\s/.test(rawName)) return false;
  if (!WATCH_TOOL_EXACT_RE.test(rawName)) return false;
  const detailType = typeof request.detail?.type === "string" ? request.detail.type.toLowerCase() : "";
  if (detailType && !PASSIVE_DETAIL.has(detailType)) return false;
  // ACP can copy a display title into name when the wire tool name is absent.
  if (request.title?.trim() === rawName) return false;
  return true;
}

export function readableAgentTitle(title: string | null | undefined, _id: string, workspaceName: string | null, _provider: string) {
  const trimmed = title?.trim();
  // Display existing Bot titles with the current name without changing persisted labels.
  if (trimmed === "值班 Bot") return "观星 Bot";
  if (trimmed && !UUID_RE.test(trimmed)) return trimmed;
  if (workspaceName?.trim()) return workspaceName.trim();
  return "未命名对话";
}

export function workspaceDisplayName(ws: { name?: string | null; directory?: string | null } | null | undefined): string | null {
  const name = ws?.name?.trim() || "";
  const dir = ws?.directory?.trim() || "";
  const dirBase = dir ? basename(dir.replace(/[\\/]+$/, "")) : "";
  if (dirBase && name && dirBase.toLowerCase() !== name.toLowerCase()) {
    return `${dirBase} · ${name}`;
  }
  return name || dirBase || null;
}

export function extractTimelineReply(
  rows: ReadonlyArray<{ item: QuestionRequest & { type: string; text?: string; data?: unknown } }>,
): { text: string; askedUser: boolean } {
  const parts: string[] = [];
  let askedUser = false;
  for (const { item } of rows) {
    if (item.type === "assistant_message" && typeof item.text === "string" && item.text.trim()) {
      parts.push(item.text.trim());
    } else if (item.type === "plugin" && item.kind === "fanframe-rich-message" && item.data && typeof item.data === "object") {
      const segments = (item.data as { segments?: unknown }).segments;
      if (Array.isArray(segments)) {
        const segParts: string[] = [];
        for (const seg of segments) {
          if (!seg || typeof seg !== "object") continue;
          const rec = seg as { kind?: unknown; text?: unknown; path?: unknown; title?: unknown };
          if (rec.kind === "markdown" && typeof rec.text === "string" && rec.text.trim()) {
            segParts.push(rec.text.trim());
          } else if (rec.kind === "media" && typeof rec.path === "string" && rec.path.trim()) {
            const payload: { path: string; title?: string } = { path: rec.path.trim() };
            if (typeof rec.title === "string" && rec.title.trim()) payload.title = rec.title.trim();
            segParts.push(`\`\`\`fanframe-media\n${JSON.stringify(payload)}\n\`\`\``);
          }
        }
        if (segParts.length > 0) parts.push(segParts.join("\n\n"));
      }
    }
    if (item.type === "tool_call" && typeof item.name === "string" && /request_user_input|ask[_-]?user|question[_-]?card/i.test(item.name)) {
      // Async questions remain completed transcript items even after answering. Only the live
      // pending request establishes their waiting state (handled by hooks and reconciliation).
      if (!/request_user_input_async$/i.test(item.name)) askedUser = true;
      const body = formatQuestions(extractQuestions(item));
      if (body) parts.push(body);
      else if (item.detail?.type === "plain_text" && typeof (item.detail as { text?: unknown }).text === "string") {
        parts.push((item.detail as { text: string }).text);
      }
    }
  }
  return { text: parts.join("\n\n"), askedUser };
}

export function replyAttention(rows: Parameters<typeof extractTimelineReply>[0]) {
  const { text, askedUser } = extractTimelineReply(rows);
  const classificationText = rows.some(({ item }) => item.type === "tool_call" && /request_user_input_async$/i.test(item.name ?? ""))
    ? extractTimelineReply(rows.filter(({ item }) => !(item.type === "tool_call" && /request_user_input_async$/i.test(item.name ?? "")))).text : text;
  const last = classificationText.trimEnd().split("\n").at(-1) ?? "";
  const question = askedUser || /[?？][\s*_"”’）)]*$|请(?:你|您)?(?:选择|确认|决定)|等(?:你|您)确认|(?:please (?:choose|confirm|decide)|let me know (?:if|which))/i.test(last);
  return { category: question ? "question" as const : "completed" as const,
    summary: text.slice(0, 600) || (question ? "等待你的答复" : "回合已完成"), detail: limitEventBody(text, 48_000) || undefined };
}

export class Monitor {
  readonly discovery: HostDiscovery;
  private discoverySync?: Promise<void>;
  cachedActive: ActiveAgentSummary[] = [];
  private names = new Map<string, { name: string; expires: number }>();
  private localHostInfoCache: { serverId: string | null; label: string; expires: number } | null = null;
  private pending = new Map<string, Promise<void>>();
  private resolutions = new Map<string, (decision: "allow" | "deny") => void>();
  private lastBotHistoryRead?: { botId: string; lastUserMessageAt: string };
  private reconciling = false;
  private localRead?: ReturnType<typeof listActiveAgents>;
  private localReadFailures = 0;
  constructor(
    private store: Store,
    private settings: () => WatchSettings,
    private onBotForward?: BotForwardCallback,
  ) { this.discovery = new HostDiscovery(store); }

  get localHostLabel() { return this.localHostInfoCache?.label ?? hostname(); }

  refreshDiscovery(paseo: PaseoApi, force = false): Promise<void> {
    if (this.discoverySync) return this.discoverySync;
    const run = this.localActivity(paseo, false, force).then(() => {}).finally(() => {
      if (this.discoverySync === run) this.discoverySync = undefined;
    });
    this.discoverySync = run;
    return run;
  }

  async getLocalHostInfo(paseo: PaseoApi): Promise<{ serverId: string | null; label: string }> {
    if (this.localHostInfoCache && this.localHostInfoCache.expires > Date.now()) {
      return { serverId: this.localHostInfoCache.serverId, label: this.localHostInfoCache.label };
    }
    try {
      const dir = await guardedRead(paseo, "hosts", () => paseo.hosts.list(), 1500);
      const selfMeta = dir.self as { serverId?: string | null; label?: string | null; hostname?: string | null };
      const serverId = selfMeta.serverId?.trim() || null;
      this.store.rememberSelf(serverId);
      const selfLabel = selfMeta.label?.trim() || selfMeta.hostname?.trim() || hostname() || "本机";
      this.localHostInfoCache = { serverId, label: selfLabel, expires: Date.now() + 300_000 };
      return { serverId, label: selfLabel };
    } catch {
      // Fallback to OS hostname.
    }
    const fallback = hostname() || "本机";
    this.localHostInfoCache = {
      serverId: this.localHostInfoCache?.serverId ?? null,
      label: fallback,
      expires: Date.now() + 60_000,
    };
    return { serverId: this.localHostInfoCache.serverId, label: fallback };
  }

  async getLocalHostLabel(paseo: PaseoApi): Promise<string> {
    return (await this.getLocalHostInfo(paseo)).label;
  }

  private setCachedName(id: string, name: string, ttlMs = 60_000) {
    const now = Date.now();
    this.names.set(id, { name, expires: now + ttlMs });
    if (this.names.size > 256) {
      for (const [k, v] of this.names.entries()) {
        if (v.expires <= now || this.names.size > 256) this.names.delete(k);
        if (this.names.size <= 256) break;
      }
    }
  }

  private async workspace(paseo: PaseoApi, id: string | null) {
    if (!id) return null;
    const hit = this.names.get(id);
    if (hit && hit.expires > Date.now()) return hit.name;
    const workspace = await guardedRead(paseo, `workspace:${id}`, () => paseo.workspaces.ref(id).refresh(), 1500).catch(() => null);
    const label = workspaceDisplayName(workspace);
    if (label) this.setCachedName(id, label);
    else if (hit) this.names.delete(id);
    return label ?? hit?.name ?? null;
  }
  private ignore(agent: PluginHookAgent) {
    return agent.background || agent.metadata?.[BOT_ROLE] === BOT_TAG || agent.id === this.store.state.botAgentId ||
      (!!agent.parentAgentId && !this.settings().includeSubagents && !this.store.getBotTarget(null, agent.id));
  }
  private async reconcileManualForwards(paseo: PaseoApi, botId: string, lastUserMessageAt?: string | null) {
    if (lastUserMessageAt && this.lastBotHistoryRead?.botId === botId &&
        this.lastBotHistoryRead.lastUserMessageAt === lastUserMessageAt) return;
    if (!this.store.state.events.some(e => !e.forwardDelivered)) return;
    const tail = await guardedRead(paseo, "manual-forwards:" + botId, () =>
      paseo.agents.ref(botId).timeline.refetch({ direction: "tail", limit: 48, wholeTurns: true }), 2500).catch(() => null);
    if (!tail || botId !== this.store.state.botAgentId) return;
    if (lastUserMessageAt && tail.entries.length) this.lastBotHistoryRead = { botId, lastUserMessageAt };
    for (const { item } of tail.entries) {
      if (item.type === "user_message" && !("sourceAgentId" in item && item.sourceAgentId)) {
        this.store.recordManualForward(item.text);
      }
    }
  }
  private async source(paseo: PaseoApi, agent: PluginHookAgent) {
    const [workspaceName, hostLabel] = await Promise.all([
      this.workspace(paseo, agent.workspaceId),
      this.getLocalHostLabel(paseo),
    ]);
    return { agentId: agent.id, agentTitle: readableAgentTitle(agent.title, agent.id, workspaceName, agent.provider), workspaceId: agent.workspaceId,
      workspaceName, hostLabel, provider: agent.provider };
  }
  // Observational hooks may overlap. Preserve daemon arrival order within each agent.
  private ordered(id: string, action: () => Promise<void>) {
    const previous = this.pending.get(id);
    const current = previous ? previous.catch(() => {}).then(action) : action();
    this.pending.set(id, current);
    return current.finally(() => { if (this.pending.get(id) === current) this.pending.delete(id); });
  }
  register(server: PluginServerContext, ready: () => Promise<void>, rememberApi?: (api: PaseoApi) => void) {
    server.addHook("agent.turn.before", async ({ agent, turnId }, { paseo }) => {
      await ready();
      rememberApi?.(paseo);
      if (isDutyBot(agent, this.store)) return this.reconcileManualForwards(paseo, agent.id);
      if (this.ignore(agent)) return;
      await this.ordered(agent.id, async () => {
        this.store.saveObservation(null, agent.id, observe({ status: "running", activeTurn: { turnId } },
          this.store.observation(null, agent.id)));
        // Track whether this turn belongs to a Bot dispatch or a direct human reply.
        this.store.noteTargetTurnStarted(null, agent.id, turnId ?? undefined, paseo);
        const resolved = this.store.resolveAgentEvents(agent.id, ["completed", "question", "failed"], "已在原对话继续", null);
        if (!resolved) this.store.stale();
      });
    });
    server.addHook("agent.turn.after", async ({ agent, outcome, turnId }, { paseo }) => {
      await ready();
      rememberApi?.(paseo);
      if (isDutyBot(agent, this.store)) return this.reconcileManualForwards(paseo, agent.id);
      if (this.ignore(agent)) return;
      await this.ordered(agent.id, async () => {
        if (outcome.kind === "canceled") {
          const canceledTarget = this.store.getBotTarget(null, agent.id);
          if (canceledTarget?.queuedBehindTurn) {
            this.store.updateTarget(null, agent.id, {
              queuedBehindRunning: false,
              queuedIdleSince: canceledTarget.queuedIdleSince ?? new Date().toISOString(),
            });
          }
          this.store.saveObservation(null, agent.id, observe({ status: "idle" }, this.store.observation(null, agent.id)));
          return;
        }
        const target = this.store.getBotTarget(null, agent.id);
        // A queued prompt belongs to the next turn, not the turn ahead of it.
        const targetTurn = !target?.queuedBehindTurn && (!target?.activeTurnId || target.activeTurnId === turnId);
        const settings = this.settings();
        const source = await this.source(paseo, agent);
        const dispatchId = targetTurn ? target?.dispatchId : undefined;
        const live = (await guardedRead(paseo, `agent:${agent.id}`, () => paseo.agents.ref(agent.id).refresh()).catch(() => null))?.agent;
        if (target?.queuedBehindTurn && !live?.activeTurn && live?.status !== "running") {
          this.store.updateTarget(null, agent.id, {
            queuedBehindRunning: false,
            queuedIdleSince: target.queuedIdleSince ?? new Date().toISOString(),
          });
        }
        if (outcome.kind === "completed" && live?.pendingPermissions.some(isQuestionRequest)) {
          for (const request of live.pendingPermissions.filter(isQuestionRequest)) {
            await recordAttention(this.store, settings, this.onBotForward, paseo, { ...source, serverId: null,
              ...permissionAttention(request) }, dispatchId, !!agent.parentAgentId);
          }
          return;
        }
        const current = observe({ ...live, status: "idle", activeTurn: null }, this.store.observation(null, agent.id));
        if (outcome.kind === "failed") {
          if (target && targetTurn) this.store.updateTarget(null, agent.id, { phase: "failed", blockedReason: undefined });
          if (!settings.notifyOnFailed) this.store.stale();
          const identity = completionIdentity(current, turnId, outcome.error.message);
          await recordAttention(this.store, settings, this.onBotForward, paseo, { ...source, serverId: null,
            turnId: identity.turnId, category: "failed", summary: outcome.error.message, detail: outcome.error.message }, dispatchId, !!agent.parentAgentId);
          this.store.saveObservation(null, agent.id, { ...completedObservation(current, turnId, identity,
            attentionKey({ turnId: identity.turnId, category: "failed", summary: outcome.error.message })), hookCompletion: true });
          return;
        }
        const timeline = await guardedRead(paseo, `timeline:${agent.id}`, () => paseo.agents.ref(agent.id).timeline.refetch({
          direction: "tail", limit: 1, wholeTurns: true,
        }), 2500).catch(() => null);
        if (!timeline?.entries.length) {
          this.store.saveObservation(null, agent.id, { ...current, pendingCompletion: true, pendingTurnId: turnId ?? undefined });
          return;
        }
        const entries = timeline?.entries ?? [];
        if (turnId && entries.at(-1)?.turnId && entries.at(-1)?.turnId !== turnId) {
          this.store.saveObservation(null, agent.id, { ...current, pendingCompletion: true, pendingTurnId: turnId });
          return;
        }
        const id = turnId ?? entries.at(-1)?.turnId;
        const rows = entries.at(-1)?.turnId ? entries.filter(row => row.turnId === id) : entries;
        const attention = replyAttention(rows);
        const identity = completionIdentity(current, id, attention.detail || attention.summary);
        if (target && targetTurn) this.store.updateTarget(null, agent.id, { phase: "completed", blockedReason: undefined });
        if (!(attention.category === "question" ? settings.notifyOnQuestion : settings.notifyOnCompleted)) this.store.stale();
        await recordAttention(this.store, settings, this.onBotForward, paseo, { ...source, serverId: null,
          turnId: identity.turnId, ...attention }, dispatchId, !!agent.parentAgentId);
        this.store.saveObservation(null, agent.id, { ...completedObservation(current, id, identity,
          attentionKey({ ...attention, turnId: identity.turnId })), hookCompletion: true });
      });
    });
    server.addHook("agent.permission.before", async ({ agent, request }, { paseo }) => {
      await ready();
      rememberApi?.(paseo);
      if (isDutyBot(agent, this.store)) {
        if (isVerifiedDutyBotWatchTool(request)) {
          await paseo.agents.ref(agent.id).respondToPermission({
            requestId: request.id,
            response: { behavior: "allow" },
          }).catch(() => {});
        } else if (request.kind === "tool") {
          const detail = request.detail?.type;
          const blocking = detail && !PASSIVE_DETAIL.has(detail) && detail !== "sub_agent";
          const paseoElicitation = request.provider === "codex" && request.name === "CodexMcpElicitation" &&
            request.metadata?.serverName === "paseo";
          // Native async delegation and ambiguous ACP watch names retain ordinary human approval.
          if (blocking || (!paseoElicitation && !NATIVE_DELEGATE.test(request.name) && !WATCH_TOOL_EXACT_RE.test(request.name))) {
            await paseo.agents.ref(agent.id).respondToPermission({
              requestId: request.id,
              response: { behavior: "deny", message: "观星 Bot 请用 watch_dispatch_new_agent 异步派发此操作" },
            });
          }
        }
        return;
      }
      const attention = permissionAttention(request);
      const enabled = attention.category === "question" ? this.settings().notifyOnQuestion : this.settings().notifyOnPermission;
      if (this.ignore(agent) || (!enabled && !this.store.getBotTarget(null, agent.id))) return;
      this.store.updateTarget(null, agent.id, { phase: "blocked_permission", blockedReason: request.title || request.name,
        pendingPermissionsCount: Math.max(1, this.store.getBotTarget(null, agent.id)?.pendingPermissionsCount ?? 0) }, paseo);
      const source = await this.source(paseo, agent);
      await recordAttention(this.store, this.settings(), this.onBotForward, paseo, {
        ...source, serverId: null, ...attention,
      }, this.store.getBotTarget(null, agent.id)?.dispatchId, !!agent.parentAgentId);
    });
    server.addHook("agent.permission.after", async ({ agent, requestId, resolution }, { paseo }) => {
      await ready();
      this.noteResolution(null, agent.id, requestId, resolution.behavior);
      const target = this.store.getBotTarget(null, agent.id);
      const live = (await guardedRead(paseo, `agent:${agent.id}`, () => paseo.agents.ref(agent.id).refresh()).catch(() => null))?.agent;
      const remaining = live?.pendingPermissions.filter(p => p.id !== requestId);
      if (target) this.store.updateTarget(null, agent.id, {
        phase: remaining?.length ? "blocked_permission" : target.queuedBehindTurn ? "queued" : live?.activeTurn || target.startedAt ? "running" : "accepted",
        pendingPermissionsCount: remaining?.length ?? 0, blockedReason: remaining?.length ? "等待权限审批" : undefined,
      }, paseo);
    });
    server.addHook("agent.close.after", async ({ agent }, { paseo }) => {
      await ready();
      await this.ordered(agent.id, async () => {
        for (const e of this.store.state.events) {
          if (e.permission && !e.handled && !this.store.hostId(e.serverId) && e.agentId === agent.id) {
            this.store.mark(e.id, true, "对话已关闭");
          }
        }
        if (this.store.getBotTarget(null, agent.id)?.phase === "blocked_permission")
          this.store.updateTarget(null, agent.id, { phase: "stalled", pendingPermissionsCount: 0, blockedReason: "目标对话已关闭" }, paseo);
      });
    });
    server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
      await ready();
      await this.ordered(agent.id, async () => {
        for (const e of this.store.state.events) {
          if (!this.store.hostId(e.serverId) && e.agentId === agent.id && !e.handled) {
            this.store.mark(e.id, true, "对话已归档");
          }
        }
        this.store.archiveTarget(null, agent.id, paseo);
        this.store.stale();
      });
    });
  }

  permission(agentId: string, requestId: string, serverId: string | null = null) {
    return this.store.state.events.find(
      e => this.store.hostId(e.serverId) === this.store.hostId(serverId) && e.agentId === agentId && e.permission?.requestId === requestId,
    );
  }
  noteResolution(serverId: string | null, agentId: string, requestId: string, decision: "allow" | "deny") {
    const event = this.permission(agentId, requestId, serverId);
    if (event && !event.permission?.resolved) this.store.mark(event.id, true, event.category === "question" ?
      (decision === "allow" ? "已回答问题" : "问题已取消") : decision === "allow" ? "权限已批准" : "权限已拒绝", decision);
    else if (!event) this.store.rememberResolution(serverId, agentId, requestId);
    this.resolutions.get(JSON.stringify([serverId, agentId, requestId]))?.(decision);
  }
  async awaitResolution(agentId: string, requestId: string, send: () => Promise<void>, serverId: string | null = null) {
    const key = JSON.stringify([serverId, agentId, requestId]);
    if (this.resolutions.has(key)) throw new Error("该权限请求正在处理");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const acknowledged = new Promise<"allow" | "deny">((resolve, reject) => {
      this.resolutions.set(key, resolve);
      timer = setTimeout(() => reject(Object.assign(new Error("尚未收到主机的权限处理回执，请刷新确认"), { code: "DAEMON_REQUEST_TIMEOUT" })), 10000);
    });
    try {
      // The matching daemon resolution is authoritative even if the transport
      // never acknowledges the frame. A successful send alone is insufficient.
      const written = send().then(() => acknowledged);
      return await Promise.race([acknowledged, written]);
    } finally {
      clearTimeout(timer);
      this.resolutions.delete(key);
    }
  }
  async reconcile(paseo: PaseoApi) {
    if (this.reconciling) return;
    this.reconciling = true;
    try {
      const settings = this.settings();
      this.store.archiveForwardedCompletions();
      this.store.expireCompleted(settings.completedAutoArchiveMinutes);
      const openEvents = this.store.state.events.filter(e => !e.handled && !this.store.hostId(e.serverId));

      const seenAt = new Date().toISOString();
      const cursorsAtStart = this.store.state.monitorCursors;
      const activity = await this.localActivity(paseo, false);
      const snapshot = { ...activity, records: activity.records.map(a => this.store.withoutResolvedRequests(null, a)) };
      const dutyBot = snapshot.records.find(a => isDutyBot(a, this.store));
      if (dutyBot) await this.reconcileManualForwards(paseo, dutyBot.id, dutyBot.lastUserMessageAt);
      const hostLastSeen = this.store.hostLastSeen(null);
      const { localHostInfo, livePermission, liveFailed } = snapshot;
      for (const target of Object.values(this.store.state.botTargets)) {
        if (this.store.hostId(target.serverId)) continue;
        if (cursorsAtStart[this.store.targetKey(null, target.agentId)] !== this.store.observation(null, target.agentId)) continue;
        const agent = snapshot.records.find(a => a.id === target.agentId);
        if (agent) this.store.observeTarget(paseo, null, agent);
        else this.store.stallTarget(null, target.agentId, paseo, false, true);
      }
      for (const agent of snapshot.records) {
        if (agent.archivedAt || agent.background || agent.metadata?.[BOT_ROLE] === BOT_TAG || agent.id === this.store.state.botAgentId) continue;
        const target = this.store.getBotTarget(null, agent.id);
        const subagent = !!agent.labels?.["paseo.parent-agent-id"];
        if (subagent && !settings.includeSubagents && !target) continue;
        const workspaceId = agent.workspaceId ?? null;
        const workspaceName = workspaceId ? this.names.get(workspaceId)?.name ?? null : null;
        const source = { agentId: agent.id, serverId: null, hostLabel: localHostInfo.label, workspaceId, workspaceName,
          provider: agent.provider, agentTitle: readableAgentTitle(agent.title, agent.id, workspaceName, agent.provider) };
        await this.ordered(agent.id, async () => {
          // A hook received during this read is newer than the captured list snapshot.
          if (cursorsAtStart[this.store.targetKey(null, agent.id)] !== this.store.observation(null, agent.id)) return;
          const previous = this.store.observation(null, agent.id);
          const current = { ...observe(agent, previous), hookCompletion: false };
          for (const perm of agent.status === "closed" ? [] : agent.pendingPermissions ?? []) {
            await recordAttention(this.store, settings, this.onBotForward, paseo, { ...source, ...permissionAttention(perm),
            }, target?.dispatchId, subagent);
          }
          const failed = agent.status === "error" || agent.attentionReason === "error" || !!agent.lastError;
          const changedFailure = failed && (!previous || previous.status !== current.status || previous.updatedAt !== current.updatedAt);
          const trackedCompletion = target && !target.queuedBehindTurn && target.initialAttention !== undefined &&
            agent.attentionTimestamp && agent.attentionTimestamp !== target.initialAttention &&
            (agent.attentionReason === "finished" || (!agent.attentionReason && agent.requiresAttention) || failed);
          const completion = needsCompletion(agent, previous, hostLastSeen) || trackedCompletion;
          const baseline = !previous && !completion && !failed && agent.requiresAttention;
          if (agent.activeTurn || agent.status === "running" || agent.pendingPermissions?.length ||
              agent.attentionReason === "permission" || (!completion && !changedFailure && !baseline) ||
              (workspaceId && workspaceId === this.store.state.botWorkspaceId)) {
            this.store.saveObservation(null, agent.id, current);
            return;
          }
          const timeline = await guardedRead(paseo, `timeline:${agent.id}`, () => paseo.agents.ref(agent.id).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true }), 2500).catch(() => null);
          const expectedTurnId = expectedCompletionTurn(previous);
          // Preserve a retryable completion; a historical baseline must stay silent.
          if (!timeline?.entries.length && !failed) {
            this.store.saveObservation(null, agent.id, { ...current, pendingCompletion: !baseline, pendingTurnId: expectedTurnId });
            return;
          }
          const entries = timeline?.entries ?? [];
          const tailTurnId = entries.at(-1)?.turnId;
          if (!failed && expectedTurnId && tailTurnId && expectedTurnId !== tailTurnId) {
            this.store.saveObservation(null, agent.id, { ...current, pendingCompletion: true, pendingTurnId: expectedTurnId });
            return;
          }
          const turnId = tailTurnId ?? expectedTurnId;
          const rows = tailTurnId ? entries.filter(row => row.turnId === tailTurnId) : entries;
          const attention = failed ? { category: "failed" as const, summary: agent.lastError || "对话执行出错", detail: agent.lastError || undefined } : replyAttention(rows);
          const identity = completionIdentity(current, turnId, attention.detail || attention.summary, previous?.hookCompletion);
          const dispatchId = !target?.queuedBehindTurn ? target?.dispatchId : undefined;
          if (!baseline) {
            if (dispatchId) this.store.updateTarget(null, agent.id, { phase: failed ? "failed" : "completed", blockedReason: undefined });
            await recordAttention(this.store, settings, this.onBotForward, paseo, { ...source, ...attention,
              turnId: identity.turnId }, dispatchId, subagent);
          }
          this.store.saveObservation(null, agent.id, completedObservation(current, turnId, identity,
            attentionKey({ ...attention, turnId: identity.turnId })));
        });
      }

      this.store.finishObservation(null, seenAt);
      this.store.setLocalLiveCounts(snapshot.running, snapshot.totalActive, {
        serverId: localHostInfo.serverId, hostLabel: localHostInfo.label, livePermission, liveFailed,
      });
      if (openEvents.length === 0) return;

      const byId = new Map(snapshot.records.map(agent => [agent.id, agent]));
      const now = Date.now();
      for (const ev of openEvents) {
        const live = byId.get(ev.agentId);
        if (!live || live.archivedAt || (ev.permission && live.status === "closed")) {
          if (ev.pendingForward && !ev.permission) continue;
          if (!live && ev.permission) {
            this.store.mark(ev.id, true, ev.category === "question" ? "问题已处理" : "权限已处理", undefined, true);
          } else this.store.mark(ev.id, true, "对话已归档");
          continue;
        }
        if (live.background || live.id === this.store.state.botAgentId || live.metadata?.[BOT_ROLE] === BOT_TAG) continue;
        if (ev.permission) {
          const reqId = ev.permission?.requestId;
          if (reqId && Array.isArray(live.pendingPermissions) && !live.pendingPermissions.some(perm => perm.id === reqId)) {
            this.store.mark(ev.id, true, ev.category === "question" ? "问题已处理" : "权限已处理", undefined, true);
          }
          continue;
        }
        if (!ev.pendingForward && (live.activeTurn || live.status === "running")) {
          this.store.mark(ev.id, true, "对话正在运行");
          continue;
        }
        if (ev.category === "completed" && !ev.manuallyReopened && !ev.pendingForward && !live.requiresAttention && !live.pendingPermissions?.length) {
          const ageMs = now - Date.parse(ev.createdAt);
          if (Number.isFinite(ageMs) && ageMs > 90_000) {
            this.store.mark(ev.id, true, "已在原对话查看");
            continue;
          }
        }
        if (!this.store.state.events.find(e => e.id === ev.id)?.handled) await offerAttention(this.store, settings, this.onBotForward,
          paseo, { ...ev, workspaceId: live.workspaceId ?? ev.workspaceId }, ev.id, ev.forwardDispatchId, !!live.labels?.["paseo.parent-agent-id"]);
      }
    } catch {
      // The core read counts host failures. Per-agent work must not degrade the entire host.
    } finally {
      this.reconciling = false;
    }
  }
  private readLocalAgents(paseo: PaseoApi) {
    if (this.localRead) return this.localRead;
    const read = guardedRead(this, "local-active", signal => listActiveAgents(paseo, signal)).then(records => {
      this.localReadFailures = 0;
      return records;
    }, error => {
      // Foreground queries and background polling share one physical attempt.
      if (!(error instanceof ReadStillPendingError) && new HostReadError(error).kind !== "other" &&
          this.localReadFailures < 2 && ++this.localReadFailures === 2) {
        this.store.setLocalLiveCounts(0, this.cachedActive.length, { stale: true });
        this.store.degradeTargets(null, "本机业务读取超时，运行状态待核对", paseo);
      }
      throw error;
    }).finally(() => { if (this.localRead === read) this.localRead = undefined; });
    this.localRead = read;
    return read;
  }

  private async localActivity(paseo: PaseoApi, resolveWorkspaceNames: boolean, forceDiscovery = false) {
    const localHostInfo = await this.getLocalHostInfo(paseo);
    const records = await this.readLocalAgents(paseo);
    await this.discovery.refresh(paseo, null, localHostInfo.label, records, forceDiscovery);
    for (const ws of this.discovery.workspaces) this.setCachedName(ws.id, ws.name);
    const botId = this.store.state.botAgentId;
    const runningIds = runningConversationIds(records, localHostInfo.serverId, botId);
    const { includeSubagents } = this.settings();
    const visible = records.filter(a => !a.archivedAt && !a.background &&
      a.metadata?.[BOT_ROLE] !== BOT_TAG && a.id !== botId &&
      (includeSubagents || !a.labels?.["paseo.parent-agent-id"]));
    const workspaces = new Map<string, Promise<string | null>>();
    const agents = await Promise.all(visible.map(async a => {
      const id = a.workspaceId ?? null;
      if (id && resolveWorkspaceNames && !workspaces.has(id)) workspaces.set(id, this.workspace(paseo, id));
      const name = id ? await workspaces.get(id) ?? this.names.get(id)?.name ?? null : null;
      return { id: a.id, serverId: null, hostLabel: localHostInfo.label, title: readableAgentTitle(a.title, a.id, name, a.provider),
        workspaceId: id, workspaceName: name, provider: a.provider,
        status: runningIds.has(a.id) ? "running" : a.status, pendingPermissionsCount: a.pendingPermissions?.length ?? 0 };
    }));
    this.cachedActive = agents;
    return { records, visible, agents, localHostInfo,
      running: visible.filter(a => runningIds.has(a.id)).length,
      totalActive: visible.filter(a => a.status !== "closed").length,
      livePermission: visible.reduce((count, a) => count + (a.pendingPermissions ?? []).filter(p => !isQuestionRequest(p)).length, 0),
      liveFailed: visible.filter(a => !a.activeTurn && a.status !== "running" && (a.status === "error" || a.lastError)).length,
    };
  }

  async activeWithCounts(paseo: PaseoApi) {
    const { agents, localHostInfo, running, totalActive, livePermission, liveFailed } = await this.localActivity(paseo, true);
    return { agents, localHostInfo, running, totalActive, livePermission, liveFailed };
  }

}

export async function providers(paseo: PaseoApi): Promise<ProviderOption[]> {
  const { entries } = await guardedRead(paseo, "providers:ready", () => paseo.providers.waitForReady({ timeoutMs: 8000 }), 8000);
  return Promise.all(entries.map(async entry => {
    const available = entry.enabled && entry.status === "ready";
    const [models, modes] = await Promise.all([
      entry.models ?? (available ? guardedRead(paseo, `models:${entry.provider}`, () => paseo.providers.listModels(entry.provider)).then(r => r.models ?? []) : []),
      entry.modes ?? (available ? guardedRead(paseo, `modes:${entry.provider}`, () => paseo.providers.listModes(entry.provider)).then(r => r.modes ?? []) : []),
    ]);
    return { id: entry.provider, label: entry.label || entry.provider, available,
      models: models.filter(m => m.isSelectable !== false).map(m => ({ id: m.id, label: m.label, thinkingOptions: m.thinkingOptions?.map(t => t.id) })),
      modes: modes.map(m => ({ id: m.id, label: m.label })) };
  }));
}
