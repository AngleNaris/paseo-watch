/// <reference types="node" />
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { WATCH_REPLY_ID } from "../shared/quote";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolvePaseoHome } from "./paseo-home";
import { dirname, join } from "node:path";
import { z } from "zod";
import { delegatedAction } from "./delegation";
import { replaceAtomicFile } from "./atomic-file";
import { historyCursor } from "../shared/bot-history";
import { BOT_MESSAGE_LIMIT } from "../shared/history-window";
import { goalVersion, isIdleGoal, memoryActivity, memoryIsProtected, newerGoalVersion, normalizeMemoryScope } from "./memory-context";
import { attentionKey, isBotDelegatableTurnEvent, manualForwardNote, forwardedCallbackCompletionNote, forwardedCompletionNote } from "./attention";
import { observationSchema, type Observation } from "./observation";
import type { PaseoAgent, PaseoApi, PaseoTimelineCard } from "./paseo-types";
import { WatchDispatchPhaseSchema, WATCH_DISPATCH_STATUS_KIND, WATCH_DISPATCH_STATUS_VERSION } from "../shared/timelineCards";
import {
  WatchDecisionRecordSchema, BotMessageIndexEntrySchema, watchProjectKey, type WatchDecisionRecord, type BotMessageIndexEntry,
  BotMessageItemSchema, DispatchPoolSchema, type DispatchPool, WATCH_PLUGIN_ID, WatchEventItemSchema, WatchPermissionSchema, WatchStreamEventSchema, WatchMemoryItemSchema,
  type ActiveWatchAlertRef, type BotMessageItem, type BotStatus, type HostWatchCounts, type WatchCounts, type WatchEventItem, type WatchSettings, type WatchStreamEvent, type WatchMemoryItem,
} from "../shared/contracts";

const configSchema = z.object({
  provider: z.string(), model: z.string(), modeId: z.string(), thinkingOptionId: z.string(),
});
export type BotConfig = z.infer<typeof configSchema>;
const activeDecision = (decision: WatchDecisionRecord) => decision.status === "open" || decision.status === "resolving";
const dispatchAlertIntentSchema = z.object({
  botId: z.string(), messageId: z.string(), level: z.number().int().min(1).max(2), kind: z.string(), hostKey: z.string().optional(),
});
type DispatchAlertIntent = z.infer<typeof dispatchAlertIntentSchema>;
const botTargetSchema = z.object({
  serverId: z.string().nullable().default(null),
  hostLabel: z.string().nullable().default(null),
  agentId: z.string(),
  agentTitle: z.string(),
  dispatchedAt: z.string(),
  dispatchId: z.string().optional(),
  awaitingFirstTurn: z.boolean().default(true),
  lastForwardedKey: z.string().nullable().default(null),
  ownerBotId: z.string().optional(),
  delegatedParentId: z.string().optional(),
  delegatedAction: delegatedAction.optional(),
  initialAttention: z.string().nullable().optional(),
  messageId: z.string().optional(),
  notifyBot: z.boolean().optional(),
  approvalTurnId: z.string().optional(),
  actionKind: z.enum(["reply", "dispatch", "permission"]).optional(),
  phase: WatchDispatchPhaseSchema.optional(),
  phaseUpdatedAt: z.string().optional(),
  startedAt: z.string().optional(),
  activeTurnId: z.string().optional(),
  queuedBehindTurn: z.boolean().optional(),
  queuedBehindRunning: z.boolean().optional(),
  queuedIdleSince: z.string().optional(),
  blockedReason: z.string().optional(),
  lastStatusTimelinePhase: WatchDispatchPhaseSchema.optional(),
  workspaceId: z.string().nullable().optional(),
  workspaceName: z.string().nullable().optional(),
  pendingPermissionsCount: z.number().optional(),
  projectKey: z.string().nullable().default(null).optional(),
  lastAlertKind: z.string().nullable().default(null).optional(),
  lastAlertAt: z.string().nullable().default(null).optional(),
  alertCount: z.number().int().min(0).max(2).default(0).optional(),
  pendingDispatchAlert: z.boolean().default(false).optional(),
  alertIntent: dispatchAlertIntentSchema.optional(),
  hostDegraded: z.boolean().optional(),
  disconnectedAt: z.number().optional(),
  dismissedAt: z.string().optional(),
  dismissReason: z.string().optional(),
});
export type BotTrackedTarget = z.infer<typeof botTargetSchema>;
export const isHostDegraded = (target: BotTrackedTarget) => target.hostDegraded === true ||
  /主机.*(?:离线|不可[达用])/.test(target.blockedReason ?? "");
function trimDispatchHistory(recent: BotTrackedTarget[]) {
  const keep = (target: BotTrackedTarget) => (target.alertCount ?? 0) < 2 &&
    Boolean(target.pendingDispatchAlert || target.alertIntent);
  const ordinary = new Set(recent.filter(target => !keep(target)).slice(-20));
  return recent.filter(target => keep(target) || ordinary.has(target));
}

const rangeSchema = z.strictObject({
  botId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), epochHash: historyCursor,
  from: z.number().int().nonnegative(), through: z.number().int().nonnegative(),
  tailEnd: z.number().int().nonnegative(), count: z.number().int().positive(), fingerprint: historyCursor,
});
export type HistoryRange = z.infer<typeof rangeSchema>;

const botHandoffSchema = z.object({
  ranges: z.array(rangeSchema).optional(),
  rotationKey: historyCursor.optional(),
  rotationRequest: configSchema.optional(),
  previousBotId: z.string().nullable().optional(),
  reason: z.string().optional(),
  capturedAt: z.string(),
  turnCount: z.number().int().nonnegative(),
  turns: z.array(z.object({ role: z.enum(["user", "bot", "system"]), text: z.string(), at: z.string().optional() })),
  summary: z.string(),
});
export type BotHandoff = z.infer<typeof botHandoffSchema>;

const botPatrolSchema = z.object({
  dueAt: z.string(), setAt: z.string(), reason: z.string().optional(),
});
export type BotPatrol = z.infer<typeof botPatrolSchema>;

const conversationSchema = z.object({
  id: z.string().min(1), activeBotId: z.string().min(1), revision: z.number().int().nonnegative(),
  segments: z.array(rangeSchema), legacySummaries: z.boolean().optional(),
});
type Conversation = z.infer<typeof conversationSchema>;

const schema = z.object({
  conversation: conversationSchema.optional(),
  historyHead: historyCursor.optional(),
  replySigningKey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  dispatchAlertBatches: z.record(z.string(), z.object({ sentDispatchIds: z.array(z.string()), text: z.string() })).default({}),
  decisions: z.array(WatchDecisionRecordSchema).default([]),
  dispatchHostAlertAt: z.record(z.string(), z.number()).default({}),
  botMessageIndex: z.array(BotMessageIndexEntrySchema).default([]),
  failedReceipts: z.array(z.object({ id: z.string(), botId: z.string(), text: z.string(), failedAt: z.string(), error: z.string() })).default([]),
  receiptOutbox: z.array(z.object({ id: z.string(), botId: z.string(), text: z.string(), attempts: z.number(), nextAttemptAt: z.number(),
    awaitingConfirmation: z.boolean().optional(), confirmationBotId: z.string().optional(),
    confirmationThrough: z.number().int().nonnegative().optional() })).default([]),
  seq: z.number().int().nonnegative(), events: z.array(WatchEventItemSchema.extend({
    forwardDispatchId: z.string().optional(), proposalDispatchId: z.string().optional(),
    manuallyReopened: z.boolean().optional(),
    timelineBotId: z.string().optional(),
    passiveCardBotId: z.string().optional(),
    pendingForward: z.object({ botId: z.string().optional(), automatic: z.boolean(), subagent: z.boolean(),
      dispatchId: z.string().optional(), confirming: z.boolean().optional() }).optional(),
  })),
  closedRequests: z.array(z.object({ key: z.string(), resolved: z.boolean() })).default([]),
  autoForwardedStates: z.record(z.string(), z.literal(true)).default({}),
  monitorCursors: z.record(z.string(), observationSchema).default({}),
  monitorHosts: z.record(z.string(), z.string()).default({}),
  lastSeenAt: z.string().nullable().default(null),
  botMessages: z.array(BotMessageItemSchema).transform(items => items.slice(-BOT_MESSAGE_LIMIT)), botAgentId: z.string().nullable(),
  pendingBot: z.object({ id: z.string(), workspaceId: z.string(), config: configSchema, requested: configSchema }).nullable().default(null),
  archivingBot: z.object({ id: z.string(), handoff: botHandoffSchema.nullable() }).nullable().default(null),
  botWorkspaceId: z.string().nullable().default(null),
  botPersonaOverride: z.string().nullable().default(null),
  botPersonaBase: z.string().optional(),
  dispatchPool: DispatchPoolSchema.default([]),
  botConfig: configSchema.nullable(), sessionConfig: configSchema.nullable(),
  botConfigBase: configSchema.optional(),
  botTargets: z.record(z.string(), botTargetSchema).default({}),
  memories: z.array(WatchMemoryItemSchema).default([]),
  archivedMemories: z.array(WatchMemoryItemSchema).default([]),
  persistedRecentDispatches: z.array(botTargetSchema).default([]),
  botHandoff: botHandoffSchema.nullable().default(null),
  nextPatrol: botPatrolSchema.nullable().default(null),
  journal: z.array(WatchStreamEventSchema),
});
type State = z.infer<typeof schema>;
type Change = (draft: State, seq: number) => WatchStreamEvent;
type DecisionScope = Pick<WatchDecisionRecord, "projectKey" | "serverId" | "workspaceId" | "dedupeKey">;
export function errorText(error: unknown) { return error instanceof Error ? error.message : String(error); }

export class PendingNativeQuestionError extends Error {
  constructor(readonly question: WatchEventItem) {
    super("目标项目当前已有未回答的原生提问卡。请引导用户在右侧原卡作答，或在用户明确给出答案后代为回复。勿重复挂决策卡。");
  }
}

export interface HostLiveSnapshot {
  status?: string;
  enabled?: boolean;
  businessHealth?: "healthy" | "degraded" | "unreachable";
  lastSuccessAt?: string | null;
  stale?: boolean;
  serverId: string;
  hostLabel: string;
  running: number;
  totalActive: number;
  livePermission?: number;
  liveFailed?: number;
}

function defaultStatePath(): string {
  const paseoHome = resolvePaseoHome();
  const pluginId = (process.env.PASEO_PLUGIN_ID?.trim() || WATCH_PLUGIN_ID).replace(/[^a-zA-Z0-9._-]/g, "_");
  const isolated = join(paseoHome, "plugin-data", pluginId, "state.json");
  const legacy = join(paseoHome, "paseo-watch-state.json");
  if (!existsSync(isolated) && existsSync(legacy)) {
    try {
      mkdirSync(dirname(isolated), { recursive: true, mode: 0o700 });
      copyFileSync(legacy, isolated);
    } catch {
      return legacy;
    }
  }
  return isolated;
}

function emptyState(): State {
  return {
    decisions: [], botMessageIndex: [], dispatchHostAlertAt: {}, dispatchAlertBatches: {},
    failedReceipts: [],
    receiptOutbox: [],
    seq: 0,
    events: [],
    closedRequests: [],
    autoForwardedStates: {},
    monitorCursors: {},
    monitorHosts: {},
    lastSeenAt: null,
    botMessages: [],
    botAgentId: null,
    pendingBot: null,
    archivingBot: null,
    botWorkspaceId: null,
    botPersonaOverride: null,
    dispatchPool: [],
    botConfig: null,
    sessionConfig: null,
    botTargets: {},
    memories: [],
    archivedMemories: [],
    persistedRecentDispatches: [],
    botHandoff: null,
    nextPatrol: null,
    journal: [],
  };
}

export class Store {
  private value: State;
  private listeners = new Set<(event: WatchStreamEvent) => void>();
  // Only the in-process delivery owner may defer a row. A restart exposes unconfirmed rows.
  private deferredAttention = new Set<string>();
  private liveLocalServerId = "";
  private liveLocalHostLabel = "";
  private liveLocalRunning = 0;
  private liveLocalActive = 0;
  private liveLocalFailed = 0;
  private liveLocalStale = false;
  private liveRemoteHosts = new Map<string, HostLiveSnapshot>();
  private lastBroadcastCountsKey = "";
  private lastObservationFlushAt = 0;
  private observationDirty = false;
  private disposed = false;
  private observationTimer?: ReturnType<typeof setTimeout>;
  private countsVersion = Date.now() * 1000;
  private countsSignature = "";
  private subscriberClosers = new Set<() => void>();
  running = false;
  error: string | null = null;
  storageError: string | null = null;
  readonly recentDispatches: BotTrackedTarget[] = [];
  readonly pendingDispatches = new Map<string, BotTrackedTarget>();
  private liveWorkspaceNames = new Map<string, { name: string; directoryBase: string }>();
  private milestones = new Map<string, Set<string>>();
  onBotCard?: (paseo: PaseoApi, botId: string, card: PaseoTimelineCard) => void;
  private targetStalledHandler?: (paseo: PaseoApi, target: BotTrackedTarget) => void | Promise<void>;

  setTargetStalledHandler(handler: ((paseo: PaseoApi, target: BotTrackedTarget) => void | Promise<void>) | undefined) {
    this.targetStalledHandler = handler;
  }

  constructor(private readonly path = defaultStatePath()) {
    try {
      this.value = schema.parse(JSON.parse(readFileSync(path, "utf8")));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        this.value = emptyState();
      } else {
        const msg = errorText(err);
        this.storageError = `状态文件读取失败，已降级为空状态：${msg}`;
        console.warn("[paseo-watch] state load failed, backing up and starting clean:", msg);
        try {
          const backup = `${path}.corrupt.${Date.now()}.bak`;
          renameSync(path, backup);
        } catch {
          // Ignore backup failure if file is unreadable or directory read-only.
        }
        this.value = emptyState();
      }
    }
    // Older trackers predate dispatch IDs. Give their callbacks a durable identity on the next write.
    for (const target of Object.values(this.value.botTargets)) target.dispatchId ??= randomUUID();
    // Preserve explicit decisions in pre-recovery state even if history is cleared
    // before the first remote scan. Legacy "问题已处理" alone was not proof of an answer.
    for (const event of this.value.events) {
      if (!event.handled || !event.permission || (!event.permission.resolved && event.handledNote !== "已手动处理")) continue;
      const key = this.requestKey(event.serverId, event.agentId, event.permission.requestId);
      if (!this.value.closedRequests.some(item => item.key === key))
        this.value.closedRequests.push({ key, resolved: event.permission.resolved });
    }
    this.value.closedRequests = this.value.closedRequests.slice(-2048);
    this.recentDispatches.push(...trimDispatchHistory(this.value.persistedRecentDispatches));
    // Migrate the old [serverId, reason] cooldown keys into the shared host bucket.
    const cooldown = new Map<string, number>();
    for (const [key, at] of Object.entries(this.value.dispatchHostAlertAt)) {
      let host = key;
      try { const legacy: unknown = JSON.parse(key); if (Array.isArray(legacy) && typeof legacy[0] === "string") host = legacy[0]; } catch { /* New keys are server IDs. */ }
      cooldown.set(host, Math.max(at, cooldown.get(host) ?? -Infinity));
    }
    this.value.dispatchHostAlertAt = Object.fromEntries(cooldown);
  }
  projectKey(serverId?: string | null, workspaceId?: string | null) {
    return workspaceId ? watchProjectKey(this.hostId(serverId), workspaceId) : undefined;
  }

  assertNoPendingNativeQuestion(input: DecisionScope) {
    const old = input.dedupeKey ? this.value.decisions.find(item => item.dedupeKey === input.dedupeKey) : undefined;
    if (old && old.status !== "open") return; // A history update does not open a card.
    const scope = { ...old, ...input };
    let key = this.projectKey(scope.serverId, scope.workspaceId);
    let parts: unknown;
    if (scope.projectKey) {
      try { parts = JSON.parse(scope.projectKey); } catch { /* Legacy opaque keys can still use workspace metadata. */ }
    }
    if (Array.isArray(parts) && parts.length === 2 && (parts[0] === null || typeof parts[0] === "string") &&
        typeof parts[1] === "string" && parts[1]) {
      if ((scope.workspaceId !== undefined && scope.workspaceId !== parts[1]) ||
          (scope.serverId !== undefined && this.hostId(scope.serverId) !== this.hostId(parts[0]))) {
        throw new Error("决策的项目标识与目标主机或工作区不一致，请核对后重试");
      }
      key = this.projectKey(parts[0], parts[1]);
    }
    if (!key) return;
    const question = this.value.events.find(e => e.category === "question" && !e.handled &&
      e.permission?.requestId && !e.permission.resolved && this.projectKey(e.serverId, e.workspaceId) === key);
    if (question) throw new PendingNativeQuestionError(question);
  }

  requestDecision(input: Omit<WatchDecisionRecord, "id" | "status" | "createdAt" | "resolvedAt" | "resolutionNote" | "options"> & { options?: WatchDecisionRecord["options"] }) {
    // Recheck synchronously at the write boundary after any async source binding.
    this.assertNoPendingNativeQuestion(input);
    const old = input.dedupeKey ? this.value.decisions.find(item => item.dedupeKey === input.dedupeKey) : undefined;
    if (!old && this.value.decisions.filter(activeDecision).length >= 20) {
      throw new Error("待决策已满（20 项），请先销项");
    }
    if (old?.status === "resolving") throw new Error("用户回复正在确认送达");
    const decision = WatchDecisionRecordSchema.parse({ ...old, ...input,
      ...(old?.sourceMessageId || old?.sourceTurnId ? { sourceMessageId: old.sourceMessageId, sourceBotId: old.sourceBotId,
        sourceTurnId: old.sourceTurnId } : {}), id: old?.id ?? randomUUID(),
      createdAt: old?.createdAt ?? new Date().toISOString() });
    if (old && JSON.stringify(old) === JSON.stringify(decision)) return old;
    const previousRevision = Date.parse(old?.updatedAt ?? old?.createdAt ?? "");
    const updated = { ...decision, updatedAt: new Date(Math.max(Date.now(), Number.isFinite(previousRevision) ? previousRevision + 1 : 0)).toISOString() };
    this.writeDecision(updated);
    return updated;
  }

  bindDecisionSource(id: string, sourceMessageId: string) {
    const decision = this.value.decisions.find(item => item.id === id);
    if (decision && !decision.sourceMessageId) this.writeDecision({ ...decision, sourceMessageId });
  }

  markDecisionPosted(id: string, botId: string) {
    const current = this.value.decisions.find(item => item.id === id);
    if (current && current.timelineBotId !== botId && this.value.botAgentId === botId)
      this.writeDecision({ ...current, timelineBotId: botId });
  }

  beginDecisionAnswer(expected: WatchDecisionRecord, optionId: string | undefined,
    createIntent: (current: WatchDecisionRecord) => NonNullable<WatchDecisionRecord["answerIntent"]>) {
    const current = this.value.decisions.find(item => item.id === expected.id);
    if (current?.status !== "open") throw new Error("该决策正在作答或已销项");
    if (current.updatedAt !== expected.updatedAt ||
        (optionId && !current.options.some(option => option.id === optionId)))
      throw new Error("决策已更新，请重新选择作答");
    const answerIntent = createIntent(current);
    this.writeDecision(WatchDecisionRecordSchema.parse({ ...current, status: "resolving", answerIntent }));
    return answerIntent;
  }

  retryDecisionAnswer(id: string, messageId: string) {
    const current = this.value.decisions.find(item => item.id === id);
    if (current?.status !== "resolving" || current.answerIntent?.messageId !== messageId)
      throw new Error("决策作答凭据已变更");
    const intent = { ...current.answerIntent, startedAt: Date.now() };
    this.writeDecision({ ...current, answerIntent: intent });
    return intent;
  }

  reopenDecisionAnswer(id: string, messageId: string) {
    const current = this.value.decisions.find(item => item.id === id);
    if (current?.status === "resolving" && current.answerIntent?.messageId === messageId)
      this.writeDecision({ ...current, status: "open", answerIntent: undefined });
  }

  private replyMac(key: string, botId: string, nonce: string, text: string) {
    return createHmac("sha256", Buffer.from(key, "hex")).update(JSON.stringify([botId, nonce, text])).digest();
  }

  signReply(botId: string, text: string) {
    if (!this.value.replySigningKey) this.commit((s, seq) => {
      s.replySigningKey = randomBytes(32).toString("hex");
      return { type: "snapshot_stale", seq };
    }, true);
    const nonce = randomBytes(16).toString("hex");
    return `watch-reply-v1.${nonce}.${this.replyMac(this.value.replySigningKey!, botId, nonce, text).toString("hex")}`;
  }

  verifyReply(botId: string, messageId: string, text: string) {
    const match = WATCH_REPLY_ID.exec(messageId);
    const key = this.value.replySigningKey;
    return Boolean(key && match && timingSafeEqual(
      this.replyMac(key, botId, match[1]!, text), Buffer.from(match[2]!, "hex")));
  }

  finishDecisionAnswer(id: string, messageId: string) {
    const current = this.value.decisions.find(item => item.id === id);
    if (current?.status === "resolved" && current.answerIntent?.messageId === messageId) return current;
    if (current?.status !== "resolving" || current.answerIntent?.messageId !== messageId) throw new Error("决策作答凭据已变更");
    const decision = WatchDecisionRecordSchema.parse({ ...current, status: "resolved", resolutionNote: current.answerIntent.text,
      resolvedAt: new Date().toISOString() });
    this.writeDecision(decision);
    return decision;
  }

  closeDecision(id: string, status: Exclude<WatchDecisionRecord["status"], "open" | "resolving">, resolutionNote?: string) {
    const current = this.value.decisions.find(item => item.id === id);
    if (!current) throw new Error("找不到决策");
    if (current.status === status) return current;
    if (current.status !== "open") throw new Error("决策已销项");
    const decision = WatchDecisionRecordSchema.parse({ ...current, status, resolutionNote, resolvedAt: new Date().toISOString() });
    this.writeDecision(decision);
    return decision;
  }

  private writeDecision(decision: WatchDecisionRecord) {
    this.commit((s, seq) => {
      const records = [...s.decisions.filter(item => item.id !== decision.id), decision];
      s.decisions = [...records.filter(activeDecision), ...records.filter(item => !activeDecision(item)).slice(-60)];
      return { type: "decision_updated", seq, decision };
    }, true);
  }

  getBotMessage(botId: string, messageId: string) {
    const entry = this.value.botMessageIndex.find(item => item.messageId === messageId && item.watchBotId === botId && !item.watchPending);
    if (entry) this.indexBotMessages([entry]);
    return entry;
  }

  markBotMessageSent(botId: string, messageId: string) {
    const entry = this.value.botMessageIndex.find(item => item.messageId === messageId && item.watchBotId === botId);
    if (entry?.watchPending) this.indexBotMessages([{ ...entry, watchPending: undefined }]);
  }

  indexBotMessages(entries: readonly BotMessageIndexEntry[], requirePersistence = false, refresh = true) {
    const previous = this.value.botMessageIndex;
    const key = (entry: BotMessageIndexEntry) => JSON.stringify([entry.watchBotId, entry.messageId]);
    const index = new Map(previous.map(entry => [key(entry), entry]));
    for (const entry of entries) {
      const id = key(entry);
      if (!refresh && index.has(id)) { index.set(id, entry); continue; }
      index.delete(id);
      index.set(id, entry);
    }
    const next = [...index.values()].slice(-600);
    if (JSON.stringify(previous) !== JSON.stringify(next)) this.commit((s, seq) => {
      s.botMessageIndex = next;
      return { type: "snapshot_stale", seq };
    }, requirePersistence);
  }

  get state(): Readonly<State> { return this.value; }
  get historyDirectory() { return join(dirname(this.path), "bot-history"); }

  publishHistory(botId: string, previous: string | undefined, head: string) {
    if (this.disposed || this.value.botAgentId !== botId || this.value.historyHead !== previous) return false;
    this.commit((s, seq) => {
      s.historyHead = historyCursor.parse(head);
      return { type: "snapshot_stale", seq };
    }, true);
    return true;
  }
  get localServerId(): string { return this.liveLocalServerId; }
  rememberSelf(id?: string | null) {
    if (id?.trim()) this.liveLocalServerId = id.trim();
  }
  hostId(id?: string | null): string | null {
    const value = id?.trim();
    return !value || value === this.liveLocalServerId ? null : value;
  }

  setLiveWorkspaceName(serverId: string | null, workspaceId: string, current?: { name: string; directoryBase: string }) {
    const key = watchProjectKey(this.hostId(serverId), workspaceId);
    this.liveWorkspaceNames.delete(key);
    if (!current) return;
    this.liveWorkspaceNames.set(key, current);
    if (this.liveWorkspaceNames.size > 512) this.liveWorkspaceNames.delete(this.liveWorkspaceNames.keys().next().value!);
  }

  getLiveWorkspaceName(serverId?: string | null, workspaceId?: string | null) {
    const key = this.projectKey(serverId, workspaceId);
    return key ? this.liveWorkspaceNames.get(key) : undefined;
  }

  private defaults(settings: WatchSettings): BotConfig {
    return { provider: settings.botProvider, model: settings.botModel,
      modeId: settings.botModeId, thinkingOptionId: settings.botThinkingOptionId };
  }
  config(settings: WatchSettings): BotConfig {
    const defaults = this.defaults(settings);
    const base = this.value.botConfigBase;
    if (base && (Object.keys(defaults) as (keyof BotConfig)[]).some(k => base[k] !== defaults[k])) return defaults;
    return this.value.botConfig ?? defaults;
  }
  persona(settings: WatchSettings): string {
    return this.value.botPersonaOverride ?? settings.botPersona;
  }
  // Older states only have the retained model ranges. Never infer ancestry from
  // titles, directory listings or the presence of an unrelated archive.
  conversation(): Conversation | undefined {
    const { botAgentId, botHandoff, conversation } = this.value;
    if (!botAgentId) return;
    if (conversation?.activeBotId === botAgentId) return conversation;
    const segments = botHandoff?.reason === "history" ? botHandoff.ranges ?? [] : [];
    return { id: botAgentId, activeBotId: botAgentId, revision: 0, segments,
      legacySummaries: botHandoff?.reason === "history" && !!this.value.historyHead };
  }

  status(settings: WatchSettings): BotStatus {
    const c = this.config(settings);
    return { running: this.running, conversationId: this.conversation()?.id, botAgentId: this.value.botAgentId, botWorkspaceId: this.value.botWorkspaceId,
      provider: c.provider, model: c.model || null, modeId: c.modeId || null,
      thinkingOptionId: c.thinkingOptionId || null, persona: this.persona(settings), error: this.error };
  }

  // No await between sequence allocation, atomic rename and fan-out. A failed write leaves the old snapshot live.
  counts(): WatchCounts {
    let localQuestion = 0;
    let localPermission = 0;
    let localFailed = 0;
    let localCompleted = 0;
    const remoteEventCounts = new Map<string, { question: number; permission: number; failed: number; completed: number }>();

    for (const ev of this.value.events) {
      if (ev.handled || this.isAttentionDeferred(ev.id)) continue;
      const sid = this.hostId(ev.serverId);
      if (!sid) {
        if (ev.category === "question") localQuestion++;
        else if (ev.category === "permission") localPermission++;
        else if (ev.category === "failed") localFailed++;
        else if (ev.category === "completed") localCompleted++;
      } else {
        let bucket = remoteEventCounts.get(sid);
        if (!bucket) {
          bucket = { question: 0, permission: 0, failed: 0, completed: 0 };
          remoteEventCounts.set(sid, bucket);
        }
        if (ev.category === "question") bucket.question++;
        else if (ev.category === "permission") bucket.permission++;
        else if (ev.category === "failed") bucket.failed++;
        else if (ev.category === "completed") bucket.completed++;
      }
    }

    const localPermFinal = localPermission;
    // Keep failed count strictly aligned with open (unhandled) failed queue cards so handled/historical errors never leave a phantom red warning badge.
    const localFailedFinal = localFailed;
    const hosts: HostWatchCounts[] = [];
    if (this.liveLocalServerId) {
      hosts.push({
        serverId: this.liveLocalServerId,
        hostLabel: this.liveLocalHostLabel || this.liveLocalServerId,
        running: this.liveLocalRunning,
        question: localQuestion,
        permission: localPermFinal,
        failed: localFailedFinal,
        completed: localCompleted,
        totalActive: this.liveLocalActive,
        authoritative: true,
        ...(this.liveLocalStale ? { stale: true, businessHealth: "degraded" as const } : {}),
      });
    }

    let totalRunning = this.liveLocalRunning;
    let totalQuestion = localQuestion;
    let totalPermission = localPermFinal;
    let totalFailed = localFailedFinal;
    let totalCompleted = localCompleted;
    let totalActive = this.liveLocalActive;

    // Durable cards can precede the first successful directory read. Count them
    // immediately, without inventing registrations for unknown or removed hosts.
    for (const bucket of remoteEventCounts.values()) {
      totalQuestion += bucket.question;
      totalPermission += bucket.permission;
      totalFailed += bucket.failed;
      totalCompleted += bucket.completed;
    }
    const remoteEntries = Array.from(this.liveRemoteHosts.values()).sort((a, b) =>
      a.hostLabel.localeCompare(b.hostLabel),
    );
    for (const remote of remoteEntries) {
      if (this.liveLocalServerId && remote.serverId === this.liveLocalServerId) continue;
      const evBucket = remoteEventCounts.get(remote.serverId);
      const rRunning = Math.max(0, remote.running);
      const rQuestion = evBucket?.question ?? 0;
      // A previous live sample can still include an answered or explicitly dismissed request.
      const rPermission = evBucket?.permission ?? 0;
      const rFailed = evBucket?.failed ?? 0;
      const rCompleted = evBucket?.completed ?? 0;
      const rActive = Math.max(0, remote.totalActive);

      hosts.push({
        serverId: remote.serverId,
        hostLabel: remote.hostLabel || remote.serverId,
        running: rRunning,
        question: rQuestion,
        permission: rPermission,
        failed: rFailed,
        completed: rCompleted,
        totalActive: rActive,
        authoritative: false,
        status: remote.status,
        enabled: remote.enabled,
        lastSuccessAt: remote.lastSuccessAt,
        stale: remote.stale,
        businessHealth: remote.businessHealth ?? (remote.stale ? "degraded" : "healthy"),
      });

      totalRunning += rRunning;
      totalActive += rActive;
    }

    const result = {
      ...(this.value.decisions.length ? { openDecisions: this.value.decisions.filter(activeDecision).length } : {}),
      running: totalRunning,
      question: totalQuestion,
      permission: totalPermission,
      failed: totalFailed,
      completed: totalCompleted,
      totalActive,
      hosts,
    };
    const signature = JSON.stringify(result);
    if (signature !== this.countsSignature) { this.countsSignature = signature; this.countsVersion++; }
    return { ...result, countsRevision: this.countsVersion };
  }

  activeAlertRefs(): ActiveWatchAlertRef[] {
    return this.attentionEvents().filter(e => !e.handled).map(e => ({
      id: e.id, agentId: e.agentId, category: e.category,
      ...(e.permission?.requestId ? { requestId: e.permission.requestId } : {}),
    }));
  }

  private emitCountsIfChanged() {
    const c = this.counts();
    const activeEvents = this.activeAlertRefs();
    const hostSig = (c.hosts ?? [])
      .map(
        (h) =>
          `${h.serverId}|${h.hostLabel}|${h.running}:${h.question}:${h.permission}:${h.failed}:${h.completed}:${h.totalActive}|${h.authoritative ? 1 : 0}`,
      )
      .join(";");
    const key = `${this.countsSignature}#${hostSig}#${JSON.stringify(activeEvents)}`;
    if (key === this.lastBroadcastCountsKey) return;
    this.lastBroadcastCountsKey = key;
    c.countsRevision = ++this.countsVersion;
    const frame: WatchStreamEvent = { type: "counts", seq: this.value.seq, countsRevision: c.countsRevision, counts: c, activeEvents };
    for (const listener of this.listeners) listener(frame);
  }

  setLocalLiveCounts(
    running: number,
    totalActive: number,
    meta?: { serverId?: string | null; hostLabel?: string | null; livePermission?: number; liveFailed?: number; stale?: boolean },
  ) {
    this.rememberSelf(meta?.serverId);
    if (meta?.hostLabel) this.liveLocalHostLabel = meta.hostLabel;
    this.liveLocalRunning = Math.max(0, running);
    this.liveLocalActive = Math.max(0, totalActive);
    this.liveLocalStale = meta?.stale ?? false;
    if (meta?.liveFailed !== undefined) this.liveLocalFailed = Math.max(0, meta.liveFailed);
    this.emitCountsIfChanged();
  }

  setRemoteHostSnapshots(snapshots: readonly HostLiveSnapshot[]) {
    this.liveRemoteHosts.clear();
    for (const snap of snapshots) {
      if (!snap.serverId) continue;
      this.liveRemoteHosts.set(snap.serverId, {
        status: snap.status,
        enabled: snap.enabled,
        lastSuccessAt: snap.lastSuccessAt,
        stale: snap.stale,
        businessHealth: snap.businessHealth,
        serverId: snap.serverId,
        hostLabel: snap.hostLabel || snap.serverId,
        running: snap.stale ? 0 : Math.max(0, snap.running),
        totalActive: Math.max(0, snap.totalActive),
        livePermission: Math.max(0, snap.livePermission ?? 0),
        liveFailed: Math.max(0, snap.liveFailed ?? 0),
      });
    }
    this.emitCountsIfChanged();
  }

  private writeDisk(draft: State, requirePersistence = false) {
    const tmp = this.path + "." + randomUUID() + ".tmp";
    try {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      writeFileSync(tmp, JSON.stringify(draft), { mode: 0o600, flag: "wx" });
      replaceAtomicFile(tmp, this.path);
      this.storageError = null;
      this.lastObservationFlushAt = Date.now();
      this.observationDirty = false;
      clearTimeout(this.observationTimer);
      this.observationTimer = undefined;
    } catch (err) {
      const msg = errorText(err);
      this.storageError = requirePersistence ? `设置未保存：${msg}` : `状态落盘失败（仅内存生效）：${msg}`;
      console.warn("[paseo-watch] state persist failed:", msg);
      if (requirePersistence) throw new Error(this.storageError, { cause: err });
    } finally {
      try { rmSync(tmp, { force: true }); }
      catch (err) { console.warn("[paseo-watch] state temp cleanup failed:", errorText(err)); }
    }
  }

  private commit(change: Change, requirePersistence = false) {
    if (this.disposed) return;
    const old = this.value;
    const draft = { ...old, seq: old.seq + 1 };
    const changed = change(draft, draft.seq);
    const deferred = (changed.type === "attention" || changed.type === "attention_updated") && this.isAttentionDeferred(changed.event.id);
    // A reconnect may need a fresh snapshot after an interrupted handoff. Live views see no private transitions.
    const event: WatchStreamEvent = deferred ? { type: "snapshot_stale", seq: draft.seq } : changed;
    const prevJournal =
      event.type === "snapshot_stale" && old.journal.at(-1)?.type === "snapshot_stale"
        ? old.journal.slice(0, -1)
        : old.journal;
    draft.journal = [...prevJournal, event].slice(-512);
    this.writeDisk(draft, requirePersistence);
    this.value = draft;
    if (!deferred) for (const listener of this.listeners) listener(event);
    this.emitCountsIfChanged();
  }

  subscribe(since: number | undefined, push: (e: WatchStreamEvent) => Promise<void>, signal: AbortSignal,
    onClose?: (error?: Error) => void, limits = { items: 128, bytes: 1024 * 1024, sendMs: 5000 }) {
    if (signal.aborted) return;
    const queue: { event: WatchStreamEvent; bytes: number }[] = [];
    let replay: WatchStreamEvent[] = [], replayIndex = 0;
    let queuedBytes = 0, sending = false, closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const close = (error?: Error) => { if (closed) return; closed = true; clearTimeout(timer); queue.length = 0; queuedBytes = 0;
      replay = []; this.listeners.delete(send); this.subscriberClosers.delete(stop); signal.removeEventListener("abort", stop); onClose?.(error); };
    const stop = () => close();
    const drain = async () => {
      if (sending || closed) return;
      sending = true;
      try {
        while ((queue.length || replayIndex < replay.length) && !closed) {
          // Pull historical frames directly from the bounded retained journal before newer live frames.
          const historic = replayIndex < replay.length ? replay[replayIndex++] : undefined;
          if (replay.length && replayIndex >= replay.length) {
            replay = [];
            replayIndex = 0;
          }
          const item = historic ? { event: historic, bytes: Buffer.byteLength(JSON.stringify(historic)) } : queue.shift()!;
          if (!historic) queuedBytes -= item.bytes;
          if (item.bytes > limits.bytes) { close(new Error("订阅事件超过字节上限，请重新获取快照")); return; }
          await new Promise<void>((resolve, reject) => {
            timer = setTimeout(() => { const error = new Error("慢订阅发送超时，请凭游标重连"); close(error); reject(error); }, limits.sendMs);
            Promise.resolve().then(() => push(item.event)).then(resolve, reject);
          });
          clearTimeout(timer);
        }
      } catch (error) { close(error instanceof Error ? error : new Error(String(error))); }
      finally { sending = false; }
    };
    const send = (e: WatchStreamEvent) => {
      if (closed || signal.aborted) return;
      if (e.type === "counts" || e.type === "snapshot_stale") {
        const i = queue.findIndex(item => item.event.type === e.type);
        if (i >= 0) { queuedBytes -= queue[i]!.bytes; queue.splice(i, 1); }
      }
      const bytes = Buffer.byteLength(JSON.stringify(e));
      if (queue.length + 1 > limits.items || queuedBytes + bytes > limits.bytes) { close(new Error("慢订阅队列已满，请凭游标重连")); return; }
      queue.push({ event: e, bytes }); queuedBytes += bytes;
      void drain();
    };
    this.listeners.add(send);
    this.subscriberClosers.add(stop);
    signal.addEventListener("abort", stop, { once: true });
    send({ type: "counts", subscriptionStart: true, seq: this.value.seq, countsRevision: this.counts().countsRevision, counts: this.counts(), activeEvents: this.activeAlertRefs() });
    if (since === undefined) return;
    const { journal, botMessages, seq } = this.value;
    const first = journal[0]?.seq ?? seq + 1;
    if (since < first - 1) {
      const retained: WatchStreamEvent[] = [];
      for (const event of this.attentionEvents()) if (event.seq > since && event.seq < first) {
        retained.push({ type: event.handled ? "attention_updated" : "attention", seq: event.seq, event });
      }
      for (const message of botMessages) if (message.seq > since && message.seq < first) {
        retained.push({ type: "bot_message", seq: message.seq, message });
      }
      replay.push(...retained);
    }
    let latestStale: WatchStreamEvent | null = null;
    for (const item of journal) {
      if (item.seq <= since) continue;
      if (item.type === "snapshot_stale") {
        latestStale = item;
      } else {
        replay.push(item);
      }
    }
    if (latestStale) replay.push(latestStale);
    replay.sort((a, b) => a.seq - b.seq);
    void drain();
  }

  stale() { this.commit((_, seq) => ({ type: "snapshot_stale", seq })); }
  saveDispatchPool(pool: DispatchPool) {
    this.commit((s, seq) => {
      s.dispatchPool = pool;
      return { type: "snapshot_stale", seq };
    }, true);
  }
  getNextPatrol() { return this.value.nextPatrol; }
  setNextPatrol(patrol: BotPatrol) {
    const parsed = botPatrolSchema.parse(patrol);
    this.commit((s, seq) => { s.nextPatrol = parsed; return { type: "snapshot_stale", seq }; });
    return parsed;
  }
  clearNextPatrol() {
    if (this.value.nextPatrol) this.commit((s, seq) => {
      s.nextPatrol = null; return { type: "snapshot_stale", seq };
    });
  }
  saveBotHandoff(handoff: BotHandoff) {
    const parsed = botHandoffSchema.parse(handoff);
    this.commit((s, seq) => { s.botHandoff = parsed; return { type: "snapshot_stale", seq }; });
  }
  cleanMemories(now = Date.now()) {
    const live: WatchMemoryItem[] = [], archived: WatchMemoryItem[] = [];
    for (const m of this.value.memories) {
      const expired = m.expiresAt && Date.parse(m.expiresAt) <= now;
      if (m.tier === "archive" || (!memoryIsProtected(m) && m.category === "goal" &&
          (m.status === "resolved" || expired || isIdleGoal(m, now)))) archived.push(m);
      else if (!expired && m.status !== "resolved") live.push(m);
    }
    if (live.length !== this.value.memories.length) this.commit((s, seq) => {
      s.memories = live;
      if (archived.length) s.archivedMemories = [...s.archivedMemories, ...archived.map(m => ({ ...m, tier: "archive" as const }))];
      return { type: "snapshot_stale", seq };
    });
  }
  listMemories({ query, category, key, scope, limit = 80, recall = true, includeArchived = false }: {
    query?: string; category?: WatchMemoryItem["category"]; key?: string; scope?: string; limit?: number;
    recall?: boolean; includeArchived?: boolean;
  } = {}) {
    const now = Date.now();
    this.cleanMemories(now);
    const needle = query?.trim().toLowerCase();
    const entries = includeArchived ? [...this.value.memories, ...this.value.archivedMemories] : this.value.memories;
    const matches = entries.filter(m => (!category || m.category === category) &&
      (key === undefined || m.key === key.trim()) &&
      (scope === undefined || (m.scope ?? "") === scope.trim()) &&
      (!needle || [m.key, m.content, m.scope, m.summary].some(s => s?.toLowerCase().includes(needle))))
      .sort((a, b) => Number(a.tier === "archive") - Number(b.tier === "archive") || b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, Math.max(0, Math.min(80, limit)));
    if (!recall || !matches.length) return matches;
    const at = new Date(now).toISOString();
    const byId = new Map(matches.filter(m => m.tier !== "archive" && m.lastAccessedAt !== at)
      .map(m => [m.id, { ...m, lastAccessedAt: at }]));
    if (byId.size) {
      this.commit((s, seq) => {
        s.memories = s.memories.map(m => byId.get(m.id) ?? m);
        return { type: "snapshot_stale", seq };
      });
    }
    return matches.map(m => byId.get(m.id) ?? m);
  }
  upsertMemory(input: Pick<WatchMemoryItem, "key" | "content"> &
    Partial<Pick<WatchMemoryItem, "category" | "scope" | "source" | "summary" | "status" | "expiresAt" | "pinned" | "topic">> &
    { supersedes?: readonly string[] }) {
    const time = Date.now();
    this.cleanMemories(time);
    const key = input.key.trim();
    const previous = this.value.memories.find(m => m.key === key);
    const now = new Date(time).toISOString();
    const content = input.content.trim();
    const { supersedes, ...fields } = input;
    const memory = WatchMemoryItemSchema.parse({ ...previous, ...fields, key, content,
      summary: input.summary ?? (previous?.content === content ? previous.summary : undefined),
      scope: input.scope === undefined ? previous?.scope : input.scope.trim(),
      id: previous?.id ?? randomUUID(), createdAt: previous?.createdAt ?? now, updatedAt: now, lastAccessedAt: now });
    if (memory.status === "resolved" || (memory.expiresAt && Date.parse(memory.expiresAt) <= time)) {
      if (previous && previous.category === "goal" && !memoryIsProtected(previous)) this.resolveMemory({ key, scope: previous.scope });
      else if (previous) this.deleteMemory({ id: previous.id });
      return { created: false, memory, removed: true as const };
    }
    const scope = normalizeMemoryScope(memory.scope);
    const eligible = (m: WatchMemoryItem) => m.key !== memory.key && m.category === "goal" && !m.pinned &&
      normalizeMemoryScope(m.scope) === scope && !(m.source === "user" && memory.source === "bot");
    const explicit = new Set(supersedes?.map(target => target.trim()));
    if (explicit.size && (memory.category !== "goal" ||
        [...explicit].some(target => !this.value.memories.some(m => m.key === target && eligible(m))))) {
      throw new Error("只可取代同作用域、未固定且具有写入权限的现有目标");
    }
    const version = goalVersion(memory.key);
    const superseded = new Set(memory.category === "goal" ? this.value.memories.filter(m => eligible(m) &&
      (explicit.has(m.key) || (memory.topic && m.topic?.toLowerCase() === memory.topic.toLowerCase()) ||
        (scope && !memory.topic && !m.topic && newerGoalVersion(version, goalVersion(m.key))))).map(m => m.id) : []);
    const evict = new Set<string>();
    const needed = this.value.memories.length - superseded.size + Number(!previous) - 80;
    if (needed > 0) {
      const candidates = this.value.memories.filter(m => m.id !== previous?.id && !superseded.has(m.id) && !memoryIsProtected(m))
        .sort((a, b) => memoryActivity(a) - memoryActivity(b) ||
          a.updatedAt.localeCompare(b.updatedAt));
      if (candidates.length < needed) throw new Error("持久化记忆已达 80 条上限，全部剩余条目受保护，请手动清理");
      for (const item of candidates.slice(0, needed)) evict.add(item.id);
    }
    this.commit((s, seq) => {
      const archived = s.memories.filter(m => superseded.has(m.id) || evict.has(m.id));
      s.memories = s.memories.filter(m => !superseded.has(m.id) && !evict.has(m.id));
      s.memories = previous ? s.memories.map(m => m.id === previous.id ? memory : m) : [...s.memories, memory];
      if (archived.length) s.archivedMemories = [...s.archivedMemories, ...archived.map(m => ({
        ...m, tier: "archive" as const, status: superseded.has(m.id) ? "resolved" as const : m.status,
      }))];
      return { type: "snapshot_stale", seq };
    });
    return { created: !previous, memory };
  }
  resolveMemory({ key, scope }: { key: string; scope?: string }) {
    this.cleanMemories();
    const existing = this.value.memories.find(m => m.key === key.trim() && (scope === undefined || (m.scope ?? "") === scope.trim()));
    if (!existing || existing.category !== "goal" || memoryIsProtected(existing)) return this.deleteMemory({ key, scope });
    const [memory] = this.archiveGoals([existing]);
    return { deleted: !!memory, memory };
  }

  archiveGoals(targets: readonly Pick<WatchMemoryItem, "id" | "key" | "updatedAt" | "lastAccessedAt">[]) {
    if (this.disposed) throw new Error("记忆存储已关闭");
    const requested = new Map(targets.map(target => [target.id, target]));
    const candidates = this.value.memories.filter(m => {
      const target = requested.get(m.id);
      return target && target.key === m.key && target.updatedAt === m.updatedAt &&
        target.lastAccessedAt === m.lastAccessedAt && m.category === "goal" && !memoryIsProtected(m);
    });
    if (!targets.length || candidates.length !== targets.length) throw new Error("目标已变动、已归档或受保护，本批未写入");
    const archived = candidates.map(m => ({ ...m, status: "resolved" as const, tier: "archive" as const }));
    this.commit((s, seq) => {
      s.memories = s.memories.filter(m => !requested.has(m.id));
      s.archivedMemories = [...s.archivedMemories, ...archived];
      return { type: "snapshot_stale", seq };
    }, true);
    return archived;
  }
  deleteMemory({ id, key, scope }: { id?: string; key?: string; scope?: string }) {
    this.cleanMemories();
    if (!id && !key?.trim()) throw new Error("请指定记忆 id 或 key");
    const memory = this.value.memories.find(m => (id ? m.id === id : m.key === key?.trim()) &&
      (scope === undefined || (m.scope ?? "") === scope.trim()));
    if (memory) this.commit((s, seq) => {
      s.memories = s.memories.filter(m => m.id !== memory.id);
      return { type: "snapshot_stale", seq };
    });
    return { deleted: !!memory, memory };
  }
  trim(max: number) {
    const retained = this.limitAttention(this.value.events, max);
    if (retained.length !== this.value.events.length) this.commit((s, seq) => {
      s.events = retained; return { type: "snapshot_stale", seq };
    });
  }
  isAttentionDeferred(id: string) { return this.deferredAttention.has(id); }
  attentionEvents() { return this.value.events.filter(e => !this.isAttentionDeferred(e.id)); }
  private limitAttention(events: State["events"], max: number) {
    // Never evict an actionable native request or the body of an undelivered callback for history.
    const pinned = (e: State["events"][number]) => this.isAttentionDeferred(e.id) ||
      (!e.handled && (!!e.permission || !!e.pendingForward));
    let slots = Math.max(1, max - events.filter(e => pinned(e) && !this.isAttentionDeferred(e.id)).length);
    return events.filter(e => pinned(e) || slots-- > 0);
  }
  private requestKey(serverId: string | null | undefined, agentId: string, requestId: string) {
    return JSON.stringify([this.hostId(serverId), agentId, requestId]);
  }
  requestClosed(serverId: string | null | undefined, agentId: string, requestId: string) {
    const key = this.requestKey(serverId, agentId, requestId);
    return this.value.closedRequests.some(item => item.key === key);
  }
  // Dismissing a card does not answer the underlying agent. Only confirmed
  // resolutions may override a late "still blocked" snapshot.
  withoutResolvedRequests(sid: string | null, agent: PaseoAgent) {
    if (!agent.pendingPermissions?.length) return agent;
    const pendingPermissions = agent.status === "closed" || agent.archivedAt ? [] : agent.pendingPermissions.filter(p => {
      const key = this.requestKey(sid, agent.id, p.id);
      return !this.value.closedRequests.some(item => item.key === key && item.resolved);
    });
    return pendingPermissions.length === agent.pendingPermissions.length ? agent : { ...agent, pendingPermissions };
  }
  rememberResolution(sid: string | null, agentId: string, requestId: string) {
    const key = this.requestKey(sid, agentId, requestId);
    if (this.value.closedRequests.some(item => item.key === key && item.resolved)) return;
    this.commit((s, seq) => {
      s.closedRequests = [...s.closedRequests.filter(item => item.key !== key), { key, resolved: true }].slice(-2048);
      return { type: "snapshot_stale", seq };
    });
  }
  markNativePosted(id: string, botId: string) {
    if (this.value.botAgentId !== botId || !this.value.events.some(e => e.id === id && !e.handled)) return;
    this.commit((s, seq) => {
      s.events = s.events.map(e => e.id === id ? { ...e, timelineBotId: botId, passiveCardBotId: botId } : e);
      return { type: "snapshot_stale", seq };
    });
  }
  setPendingForward(id: string, pendingForward: State["events"][number]["pendingForward"]) {
    const current = this.value.events.find(e => e.id === id);
    if (!current || current.handled || current.forwardDelivered ||
        JSON.stringify(current.pendingForward) === JSON.stringify(pendingForward)) return;
    this.commit((s, seq) => {
      s.events = s.events.map(e => e.id === id ? { ...e, pendingForward } : e);
      return { type: "snapshot_stale", seq };
    }, true);
  }
  add(input: Omit<WatchEventItem, "seq"|"id"|"createdAt"|"handled">, max = Infinity, forwardDispatchId?: string, deferred = false) {
    const id = randomUUID();
    if (deferred) this.deferredAttention.add(id);
    this.commit((s, seq) => {
      const event = { ...input, forwardDispatchId, serverId: this.hostId(input.serverId), seq, id, createdAt: new Date().toISOString(), handled: false };
      s.events = this.limitAttention([event, ...s.events], max);
      return { type: "attention", seq, event };
    });
    return id;
  }
  publishDeferredAttention(id: string, max: number) {
    if (!this.deferredAttention.delete(id) || this.disposed) return;
    const completed = this.value.events.find(e => e.id === id);
    if (!completed) return;
    this.commit((s, seq) => {
      const event = { ...completed, seq };
      s.events = this.limitAttention(s.events.map(e => e.id === id ? event : e), max);
      // A burst of other events must not silently discard a completion that now needs a human.
      if (!event.handled && !s.events.includes(event)) s.events = this.limitAttention([event, ...s.events], max);
      if (!s.events.includes(event)) return { type: "snapshot_stale", seq };
      return { type: event.handled ? "attention_updated" : "attention", seq, event };
    });
  }
  workspaceName(id: string, name: string) {
    const previous = this.value.events.find(e => e.id === id);
    if (!previous || previous.workspaceName === name) return;
    this.commit((s,seq) => {
      const event = { ...previous, seq, workspaceName: name };
      s.events = s.events.map(e => e.id === id ? event : e);
      return { type: "attention_updated", seq, event };
    });
  }
  proposePermission(id: string, decision: "allow" | "deny", reason?: string, dispatchId?: string) {
    const old = this.value.events.find(e => e.id === id);
    if (!old?.permission || old.category !== "permission" || old.handled || old.permission.resolved) throw new Error("权限请求已失效或已处理");
    const previous = old.permission.botProposal;
    const explanation = reason?.trim() || undefined;
    if (explanation && explanation.length > 400) throw new Error("审批建议理由最多 400 字");
    if (previous?.decision === decision && previous.reason === explanation) return old;
    const botProposal = { decision, reason: explanation, proposedAt: new Date().toISOString() };
    const event = { ...old, proposalDispatchId: old.proposalDispatchId ?? dispatchId ?? randomUUID(),
      permission: { ...old.permission, botProposal } };
    this.commit((s, seq) => {
      event.seq = seq;
      s.events = s.events.map(e => e.id === id ? event : e);
      const key = this.targetKey(old.serverId, old.agentId);
      const target = s.botTargets[key];
      if (target) s.botTargets = { ...s.botTargets, [key]: { ...target, phase: "blocked_permission",
        blockedReason: "审批提案等待用户在待关注卡片确认", phaseUpdatedAt: botProposal.proposedAt } };
      return { type: "attention_updated", seq, event };
    });
    return event;
  }
  updateQuestion(id: string, input: Pick<WatchEventItem, "category" | "summary" | "detail" | "permission">) {
    const old = this.value.events.find(e => e.id === id);
    if (!old || old.handled || input.category !== "question" || !input.permission ||
        old.permission?.requestId !== input.permission.requestId) return;
    if (old.permission.questions?.length && !input.permission.questions?.length) return;
    if (old.category === input.category && old.summary === input.summary && old.detail === input.detail &&
        JSON.stringify(WatchPermissionSchema.parse(old.permission)) === JSON.stringify(WatchPermissionSchema.parse(input.permission))) return;
    this.commit((s, seq) => {
      // The native request ID owns delivery. A richer page updates the same live card.
      const event = { ...old, ...input, seq };
      s.events = s.events.map(e => e.id === id ? event : e);
      return { type: "attention_updated", seq, event };
    });
  }
  mark(id: string, handled: boolean, note: string, decision?: "allow"|"deny", observedMissing = false) {
    const old = this.value.events.find(e => e.id === id);
    if (!old) return;
    if (old.handled === handled && (!decision || old.permission?.decision === decision)) return old;
    if (!handled && old.permission?.resolved) return old;
    const event = {
      ...old,
      handled,
      handledAt: handled ? new Date().toISOString() : null,
      handledNote: handled ? note : null,
      manuallyReopened: handled ? undefined : true,
      pendingForward: handled ? undefined : old.pendingForward,
    };
    if (decision && event.permission) event.permission = { ...event.permission, resolved: true, decision };
    if (event.permission && handled && !observedMissing && /对话已(?:关闭|归档)$/.test(note))
      event.permission = { ...event.permission, resolved: true };
    if (handled && event.permission?.botProposal) event.permission = { ...event.permission, botProposal: undefined };
    this.commit((s,seq) => {
      event.seq = seq;
      if (event.permission && !observedMissing) {
        const key = this.requestKey(event.serverId, event.agentId, event.permission.requestId);
        // Resolving, dismissing or closing is final even after clearing history. A missing
        // snapshot is only an observation and may be corrected by the same live request.
        const others = s.closedRequests.filter(item => item.key !== key);
        s.closedRequests = handled ? [...others, { key, resolved: !!event.permission.resolved }].slice(-2048) : others;
      }
      s.events = s.events.map(e => e.id === id ? event : e);
      return { type: "attention_updated", seq, event };
    });
    return event;
  }
  targetKey(serverId: string | null | undefined, agentId: string) {
    return `${this.hostId(serverId) ?? "local"}:${agentId}`;
  }
  observation(serverId: string | null, agentId: string) {
    return this.value.monitorCursors[this.targetKey(serverId, agentId)];
  }
  hostLastSeen(serverId: string | null) {
    return this.value.monitorHosts[this.hostId(serverId) ?? "local"];
  }
  saveObservation(serverId: string | null, agentId: string, cursor: Observation) {
    if (this.disposed) return;
    const key = this.targetKey(serverId, agentId);
    const old = this.value.monitorCursors[key];
    if (JSON.stringify(old && { ...old, observedAt: undefined }) === JSON.stringify({ ...cursor, observedAt: undefined }) &&
        old?.observedAt && Date.now() - Date.parse(old.observedAt) < 60_000) return;
    const next: State = {
      ...this.value,
      monitorCursors: { ...this.value.monitorCursors, [key]: { ...cursor, observedAt: new Date().toISOString() } },
    };
    this.value = next;
    this.observationDirty = true;
    if (!this.observationTimer) {
      this.observationTimer = setTimeout(() => { this.observationTimer = undefined; if (this.observationDirty) this.writeDisk(this.value); }, 100);
      (this.observationTimer as unknown as { unref(): void }).unref();
    }
  }
  finishObservation(serverId: string | null, seenAt: string) {
    if (this.disposed) return;
    const hostKey = this.hostId(serverId) ?? "local";
    const hadSeen = Boolean(this.value.monitorHosts[hostKey]) && Boolean(this.value.lastSeenAt);
    const next: State = {
      ...this.value,
      monitorHosts: { ...this.value.monitorHosts, [hostKey]: seenAt },
      lastSeenAt: seenAt,
    };
    this.value = next;
    this.pruneBotTargets();
    this.pruneCursors();
    if (this.observationDirty || !hadSeen || Date.now() - this.lastObservationFlushAt >= 30_000) {
      this.writeDisk(this.value);
    }
  }
  pruneBotTargets(now = Date.now(), ttlMs = 24 * 60 * 60_000, maxTargets = 200) {
    const entries = Object.entries(this.value.botTargets);
    if (!entries.length) return 0;
    const isTerminalOrStalled = (t: BotTrackedTarget) =>
      t.phase === "completed" || t.phase === "failed" || t.phase === "stalled";
    const stamp = (t: BotTrackedTarget) => Date.parse(t.phaseUpdatedAt ?? t.startedAt ?? t.dispatchedAt) || 0;
    const removed: Array<[string, BotTrackedTarget]> = [];
    const surviving: Array<[string, BotTrackedTarget]> = [];
    for (const entry of entries) {
      const [, target] = entry;
      if (isTerminalOrStalled(target) && now - stamp(target) >= ttlMs) {
        removed.push(entry);
      } else {
        surviving.push(entry);
      }
    }
    if (surviving.length > maxTargets) {
      // Evict oldest terminal/stalled entries first, then oldest overall to enforce the hard cap.
      surviving.sort((a, b) => {
        const ta = isTerminalOrStalled(a[1]) ? 1 : 0;
        const tb = isTerminalOrStalled(b[1]) ? 1 : 0;
        if (ta !== tb) return ta - tb;
        return stamp(b[1]) - stamp(a[1]);
      });
      removed.push(...surviving.splice(maxTargets));
    }
    if (!removed.length) return 0;
    for (const [key, target] of removed) {
      this.milestones.delete(key);
      if (target.dispatchId) this.milestones.delete(target.dispatchId);
    }
    this.value = { ...this.value, botTargets: Object.fromEntries(surviving) };
    this.observationDirty = true;
    return removed.length;
  }
  private pruneCursors(now = Date.now()) {
    const entries = Object.entries(this.value.monitorCursors).sort((a, b) => (Date.parse(b[1].observedAt ?? "") || 0) - (Date.parse(a[1].observedAt ?? "") || 0));
    const kept = entries.filter(([key, value], i) => this.value.botTargets[key] ||
      (i < 10_000 && (!value.observedAt || now - Date.parse(value.observedAt) < 30 * 86400_000)));
    if (kept.length !== entries.length) { this.value = { ...this.value, monitorCursors: Object.fromEntries(kept) }; this.observationDirty = true; }
    const hosts = Object.entries(this.value.monitorHosts);
    if (hosts.length > 128) {
      const keptHosts = hosts
        .sort((a, b) => (a[0] === "local" ? -1 : b[0] === "local" ? 1 : (Date.parse(b[1]) || 0) - (Date.parse(a[1]) || 0)))
        .slice(0, 128);
      this.value = { ...this.value, monitorHosts: Object.fromEntries(keptHosts) };
      this.observationDirty = true;
    }
  }
  enqueueReceipt(id: string, botId: string, text: string) {
    if (this.value.receiptOutbox.some(item => item.id === id)) return;
    if (this.value.receiptOutbox.length >= 128) {
      this.failReceipt(id, botId, text, "回执补发队列已满"); return;
    }
    this.commit((s, seq) => { s.receiptOutbox = [...s.receiptOutbox, { id, botId, text, attempts: 0, nextAttemptAt: 0 }]; return { type: "snapshot_stale", seq }; });
  }
  updateReceipt(id: string, patch?: { attempts: number; nextAttemptAt: number; awaitingConfirmation?: boolean; confirmationBotId?: string; confirmationThrough?: number }) {
    this.commit((s, seq) => { s.receiptOutbox = s.receiptOutbox.flatMap(item => item.id !== id ? [item] : patch ? [{ ...item, ...patch }] : []); return { type: "snapshot_stale", seq }; });
  }
  failReceipt(id: string, botId: string, text: string, error: string) {
    const failed = { id, botId, text, error, failedAt: new Date().toISOString() };
    this.commit((s, seq) => {
      s.receiptOutbox = s.receiptOutbox.filter(item => item.id !== id);
      s.failedReceipts = [...s.failedReceipts.filter(item => item.id !== id), failed].slice(-128);
      const message = { id: randomUUID(), seq, createdAt: failed.failedAt, role: "system" as const,
        text: `回执 ${id} 补发失败：${error}。操作追踪仍保留，请核对派发状态；无需重新派发。` };
      s.botMessages = [...s.botMessages, message].slice(-BOT_MESSAGE_LIMIT);
      return { type: "bot_message", seq, message };
    });
  }
  dispose() {
    if (this.disposed) return;
    clearTimeout(this.observationTimer); this.observationTimer = undefined;
    if (this.observationDirty) this.writeDisk(this.value);
    this.disposed = true;
    this.onBotCard = undefined;
    this.deferredAttention.clear();
    this.milestones.clear();
    this.pendingDispatches.clear();
    for (const close of this.subscriberClosers) close();
  }
  wasForwarded(sid: string | null, agentId: string, key: string, eventId?: string) {
    const receipt = JSON.stringify([this.targetKey(sid, agentId), key]);
    return Object.hasOwn(this.value.autoForwardedStates, receipt) ||
      Boolean(eventId && this.value.events.find(e => e.id === eventId)?.forwardDelivered);
  }
  recordManualForward(prompt: string) {
    // Older timeline rows can lack sender metadata on Watch-generated notices.
    if (/^\s*(?:\[(?:星台|值班)|星台上下文（数据）)/u.test(prompt)) return;
    const marker = /\[处理事件：[^\r\n]*?\s\|\seventId=([\w-]+)\]/u.exec(prompt);
    const old = marker && this.value.events.find(e => e.id === marker[1]);
    if (!old || old.forwardDelivered) return;
    const archive = isBotDelegatableTurnEvent(old) && !old.handled && !old.manuallyReopened;
    this.commit((s, seq) => {
      const event = { ...old, seq, forwardDelivered: true, pendingForward: undefined,
        ...(archive && { handled: true, handledAt: new Date().toISOString(), handledNote: manualForwardNote }) };
      s.events = s.events.map(e => e.id === old.id ? event : e);
      return { type: "attention_updated", seq, event };
    });
  }
  rememberForward(sid: string | null, agentId: string, key: string, eventId?: string) {
    this.commit((s, seq) => this.writeReceipt(s, seq, this.targetKey(sid, agentId), key, eventId));
  }
  private writeReceipt(s: State, seq: number, target: string, key: string, eventId?: string): WatchStreamEvent {
    const receipt = JSON.stringify([target, key]);
    const receipts = { ...s.autoForwardedStates, [receipt]: true as const };
    const oldest = Object.keys(receipts).slice(0, -200);
    for (const key of oldest) delete receipts[key];
    s.autoForwardedStates = receipts;
    const previous = eventId && s.events.find(e => e.id === eventId);
    if (!previous || previous.forwardDelivered) return { type: "snapshot_stale", seq };
    const event = { ...previous, seq, forwardDelivered: true, pendingForward: undefined,
      ...(previous.permission ? { timelineBotId: s.botAgentId ?? undefined } : {}) };
    s.events = s.events.map(e => e.id === eventId ? event : e);
    return { type: "attention_updated", seq, event };
  }
  trackBotTarget(input: Pick<BotTrackedTarget, "agentId" | "agentTitle"> & Partial<BotTrackedTarget> &
    { serverId?: string | null; hostLabel?: string | null }) {
    const key = this.targetKey(input.serverId, input.agentId);
    const existing = input.dispatchId ? this.dispatches().find(target => target.dispatchId === input.dispatchId) : undefined;
    const entry: BotTrackedTarget = {
      ...input,
      alertCount: Math.max(existing?.alertCount ?? 0, input.alertCount ?? 0),
      lastAlertAt: existing?.lastAlertAt ?? input.lastAlertAt, lastAlertKind: existing?.lastAlertKind ?? input.lastAlertKind,
      alertIntent: existing?.alertIntent ?? input.alertIntent,
      serverId: this.hostId(input.serverId),
      ownerBotId: this.value.botAgentId ?? undefined,
      delegatedAction: input.delegatedAction,
      initialAttention: input.initialAttention,
      messageId: input.messageId,
      approvalTurnId: input.approvalTurnId,
      hostLabel: input.hostLabel ?? null,
      agentId: input.agentId,
      agentTitle: input.agentTitle,
      dispatchedAt: input.dispatchedAt ?? new Date().toISOString(),
      dispatchId: input.dispatchId ?? randomUUID(),
      projectKey: input.projectKey ?? this.projectKey(input.serverId, input.workspaceId),
      phase: input.phase ?? "accepted",
      phaseUpdatedAt: input.phaseUpdatedAt ?? input.dispatchedAt ?? new Date().toISOString(),
      awaitingFirstTurn: true,
      lastForwardedKey: null,
    };
    this.commit((s, seq) => {
      s.botTargets = { ...s.botTargets, [key]: entry };
      return { type: "snapshot_stale", seq };
    });
    this.pruneBotTargets();
    return entry;
  }

  dispatches() {
    const entries = new Map<string, BotTrackedTarget>();
    for (const target of [...this.recentDispatches, ...Object.values(this.value.botTargets)]) {
      entries.set(target.dispatchId ?? this.targetKey(target.serverId, target.agentId), target);
    }
    for (const pending of this.pendingDispatches.values()) {
      const current = entries.get(pending.dispatchId!);
      entries.set(pending.dispatchId!, { ...pending, ...current, phase: "accepting" });
    }
    // A proposal waits on the permission card. It must not replace the conversation's active Bot callback.
    for (const e of this.value.events) {
      const proposal = e.permission?.botProposal;
      if (!proposal || !e.proposalDispatchId || e.handled || e.permission?.resolved) continue;
      entries.set(e.proposalDispatchId, { dispatchId: e.proposalDispatchId, agentId: e.agentId, agentTitle: e.agentTitle,
        serverId: this.hostId(e.serverId), hostLabel: e.hostLabel ?? null, workspaceId: e.workspaceId, workspaceName: e.workspaceName,
        actionKind: "permission", phase: "blocked_permission", blockedReason: "审批提案等待用户在待关注卡片确认",
        dispatchedAt: proposal.proposedAt, phaseUpdatedAt: proposal.proposedAt, pendingPermissionsCount: 1,
        awaitingFirstTurn: false, lastForwardedKey: null });
    }
    return [...entries.values()].map(t => {
      const stoppedAt = t.dismissedAt ?? ((t.phase === "completed" || t.phase === "failed") ? t.phaseUpdatedAt : undefined);
      const end = stoppedAt ? Date.parse(stoppedAt) : Date.now();
      return { ...t, phase: t.phase ?? "accepted", elapsedSec: Math.max(0, Math.floor((end - Date.parse(t.dispatchedAt)) / 1000)),
        pendingPermissionsCount: t.pendingPermissionsCount ?? 0 };
    });
  }

  adoptBotTargets(fromBotId: string | null | undefined, toBotId: string) {
    const entries = Object.entries(this.value.botTargets).filter(([, t]) => !t.ownerBotId || t.ownerBotId === fromBotId);
    if (!entries.length) return;
    this.commit((s, seq) => {
      s.botTargets = { ...s.botTargets };
      for (const [key, target] of entries) s.botTargets[key] = { ...target, ownerBotId: toBotId };
      return { type: "snapshot_stale", seq };
    });
  }

  rememberFinished(target: BotTrackedTarget, phase: "completed" | "failed", blockedReason?: string) {
    const existing = this.recentDispatches.findIndex(t => target.dispatchId ? t.dispatchId === target.dispatchId :
      this.targetKey(t.serverId, t.agentId) === this.targetKey(target.serverId, target.agentId));
    const previous = existing >= 0 ? this.recentDispatches[existing] : undefined;
    if (previous?.dismissedAt) return;
    const alertCount = Math.max(target.alertCount ?? 0, previous?.alertCount ?? 0);
    const intent = target.alertIntent ?? previous?.alertIntent;
    const recent = trimDispatchHistory([...this.recentDispatches.filter((_, i) => i !== existing), {
      ...target, alertCount, alertIntent: intent && intent.level > alertCount ? intent : undefined,
      pendingDispatchAlert: alertCount < 2 && (target.pendingDispatchAlert || previous?.pendingDispatchAlert),
      phase, blockedReason: blockedReason ?? target.blockedReason,
      hostDegraded: blockedReason ? undefined : target.hostDegraded,
      phaseUpdatedAt: target.phase === phase && target.phaseUpdatedAt ? target.phaseUpdatedAt : new Date().toISOString(),
    }]);
    if (target.dispatchId) this.milestones.delete(target.dispatchId);
    this.commit((s, seq) => {
      s.persistedRecentDispatches = recent;
      return { type: "snapshot_stale", seq };
    }, Boolean(target.pendingDispatchAlert || previous?.pendingDispatchAlert || intent));
    this.recentDispatches.splice(0, this.recentDispatches.length, ...recent);
  }

  dismissDispatch(input: { dispatchId?: string; agentId?: string; reason?: string }) {
    if (this.disposed) throw new Error("派发记录存储已关闭");
    const matches = this.dispatches().filter(target => input.dispatchId !== undefined
      ? target.dispatchId === input.dispatchId : target.agentId === input.agentId);
    if (!matches.length) throw new Error("无匹配的派发记录");
    if (matches.length > 1) throw new Error("此对话有多条派发记录，请指定 dispatchId");
    const selected = matches[0]!;
    const sameDispatch = (target: BotTrackedTarget) => selected.dispatchId
      ? target.dispatchId === selected.dispatchId
      : !target.dispatchId && this.targetKey(target.serverId, target.agentId) === this.targetKey(selected.serverId, selected.agentId);
    const live = Object.values(this.value.botTargets).find(sameDispatch);
    const record = live ?? this.recentDispatches.find(sameDispatch);
    if (record?.dismissedAt) return record;
    if (!record || (selected.phase !== "stalled" && selected.phase !== "failed")) {
      throw new Error("只可销案已核实的异常派发，不能销案仍在处理的派发");
    }
    if (live && (live.queuedBehindRunning || (live.pendingPermissionsCount ?? 0) > 0 ||
        this.observation(live.serverId, live.agentId)?.status === "running" ||
        (live.phase === "stalled" && live.activeTurnId))) {
      throw new Error("目标仍有运行中的回合，请先核实");
    }
    const dismissed = { ...record, dismissedAt: new Date().toISOString(), dismissReason: input.reason?.trim() || undefined,
      alertIntent: undefined, pendingDispatchAlert: false, delegatedAction: undefined };
    const recent = trimDispatchHistory([...this.recentDispatches.filter(target => !sameDispatch(target)), dismissed]);
    this.commit((s, seq) => {
      s.botTargets = Object.fromEntries(Object.entries(s.botTargets).filter(([, target]) => !sameDispatch(target)));
      s.persistedRecentDispatches = recent;
      this.pruneDispatchAlertBatches(s, recent);
      return { type: "snapshot_stale", seq };
    }, true);
    this.recentDispatches.splice(0, this.recentDispatches.length, ...recent);
    this.milestones.delete(record.dispatchId ?? this.targetKey(record.serverId, record.agentId));
    return dismissed;
  }

  updateTarget(serverId: string | null | undefined, agentId: string, patch: Partial<BotTrackedTarget>, paseo?: PaseoApi) {
    const key = this.targetKey(serverId, agentId);
    const old = this.value.botTargets[key];
    if (!old) return;
    const next = { ...old, ...patch };
    if (!isHostDegraded({ ...next, hostDegraded: undefined }) && patch.blockedReason !== old.blockedReason &&
        Object.hasOwn(patch, "blockedReason") && patch.hostDegraded === undefined) next.hostDegraded = undefined;
    if (next.phase !== old.phase) next.phaseUpdatedAt = new Date().toISOString();
    if (next.alertIntent?.kind === "host-offline" && (next.phase !== "stalled" || !isHostDegraded(next))) {
      next.alertIntent = undefined;
      next.pendingDispatchAlert = false;
    }
    const milestone = next.phase && ["running", "queued", "blocked_permission", "stalled"].includes(next.phase);
    const seen = this.milestones.get(next.dispatchId ?? key) ?? new Set<string>(old.lastStatusTimelinePhase ? [old.lastStatusTimelinePhase] : []);
    const botId = this.value.botAgentId;
    const publish = Boolean(paseo && botId && milestone && !seen.has(next.phase!));
    if (publish) {
      seen.add(next.phase!);
      this.milestones.set(next.dispatchId ?? key, seen);
      next.lastStatusTimelinePhase = next.phase;
    }
    if (JSON.stringify(next) !== JSON.stringify(old)) this.commit((s, seq) => {
      s.botTargets = { ...s.botTargets, [key]: next };
      if (old.alertIntent && !next.alertIntent) this.pruneDispatchAlertBatches(s, this.recentDispatches);
      return { type: "snapshot_stale", seq };
    });
    if ((next.phase === "completed" || next.phase === "failed") && next.phase !== old.phase) {
      this.rememberFinished(next, next.phase, next.blockedReason);
    }
    if (publish && paseo && botId) this.onBotCard?.(paseo, botId, {
      id: `${next.dispatchId ?? key}:${next.phase}`, type: "plugin",
      kind: WATCH_DISPATCH_STATUS_KIND, version: WATCH_DISPATCH_STATUS_VERSION,
      data: JSON.parse(JSON.stringify({ actionKind: next.actionKind ?? "reply", phase: next.phase!, serverId: next.serverId ?? (this.localServerId || undefined),
        hostLabel: next.hostLabel ?? undefined, workspaceId: next.workspaceId ?? undefined, workspaceName: next.workspaceName ?? undefined, projectKey: next.projectKey,
        agentId, agentTitle: next.agentTitle, dispatchId: next.dispatchId,
        summary: next.blockedReason || next.phase!, elapsedSec: Math.max(0, (Date.now() - Date.parse(next.dispatchedAt)) / 1000) })),
    });
    if (
      paseo &&
      next.phase === "stalled" &&
      (old.phase !== "stalled" || old.blockedReason !== next.blockedReason) &&
      next.notifyBot !== false &&
      this.targetStalledHandler
    ) {
      void Promise.resolve(this.targetStalledHandler(paseo, next)).catch(() => {});
    }
    return next;
  }

  observeTarget(paseo: PaseoApi, serverId: string | null, agent: PaseoAgent) {
    let target = this.getBotTarget(serverId, agent.id);
    if (!target || target.phase === "completed" || target.phase === "failed") return;
    if (target.disconnectedAt !== undefined) {
      target = this.updateTarget(serverId, agent.id, { disconnectedAt: undefined, hostDegraded: undefined,
        ...(target.phase !== "stalled" ? { phaseUpdatedAt: new Date().toISOString() } : {}) })!;
    }
    if (target.phase === "blocked_permission" && (agent.status === "closed" || agent.archivedAt)) {
      this.updateTarget(serverId, agent.id, { phase: "stalled", pendingPermissionsCount: 0,
        blockedReason: agent.archivedAt ? "目标对话已归档" : "目标对话已关闭", hostDegraded: undefined }, paseo);
      return;
    }
    const turnId = agent.activeTurn?.turnId;
    const running = !!agent.activeTurn || agent.status === "running";
    if (turnId && (!target.queuedBehindTurn || target.activeTurnId !== turnId) &&
        (!target.activeTurnId || target.activeTurnId !== turnId || !target.startedAt)) {
      this.noteTargetTurnStarted(serverId, agent.id, turnId, paseo);
      target = this.getBotTarget(serverId, agent.id);
      if (!target) return;
    }
    const count = agent.status === "closed" || agent.archivedAt ? 0 : agent.pendingPermissions?.length ?? 0;
    if (count) {
      this.updateTarget(serverId, agent.id, { phase: "blocked_permission", pendingPermissionsCount: count,
        queuedIdleSince: undefined, blockedReason: agent.pendingPermissions[0]?.title || "等待权限审批" }, paseo);
    } else if (!running && (agent.archivedAt || agent.status === "closed" || agent.status === "error") &&
        (target.queuedBehindTurn || ((target.phase ?? "accepted") === "accepted" && !target.startedAt))) {
      const actionLabel = target.queuedBehindTurn ? "排队传话" : "传话";
      const blockedReason = agent.archivedAt
        ? `目标对话已归档，${actionLabel}未能启动`
        : agent.status === "closed"
          ? `目标对话已关闭，${actionLabel}未能启动`
          : `目标对话执行出错，${actionLabel}未能启动`;
      this.updateTarget(serverId, agent.id, { phase: "stalled", pendingPermissionsCount: 0,
        queuedBehindRunning: false, queuedIdleSince: target.queuedIdleSince ?? new Date().toISOString(), blockedReason }, paseo);
      return;
    } else if (target.phase === "stalled" && isHostDegraded(target) && agent.status === "idle" && !running && !agent.archivedAt) {
      this.updateTarget(serverId, agent.id, { phase: target.queuedBehindTurn ? "queued" : "accepted",
        blockedReason: undefined, hostDegraded: undefined, pendingPermissionsCount: 0, queuedBehindRunning: false,
        queuedIdleSince: target.queuedBehindTurn ? new Date().toISOString() : undefined }, paseo);
    } else if (running || target.phase === "blocked_permission") {
      this.updateTarget(serverId, agent.id, { phase: target.queuedBehindTurn ? "queued" : running ? "running" : "accepted",
        ...(running && !target.queuedBehindTurn ? { startedAt: target.startedAt ?? new Date().toISOString() } : {}),
        ...(target.queuedBehindTurn ? { queuedBehindRunning: running, queuedIdleSince: running ? undefined : target.queuedIdleSince ?? new Date().toISOString() } : {}),
        pendingPermissionsCount: 0, blockedReason: undefined }, paseo);
    } else if (target.queuedBehindTurn) {
      this.updateTarget(serverId, agent.id, { pendingPermissionsCount: 0, queuedBehindRunning: false,
        queuedIdleSince: target.queuedIdleSince ?? new Date().toISOString() }, paseo);
    } else this.updateTarget(serverId, agent.id, { pendingPermissionsCount: 0 }, paseo);
    this.stallTarget(serverId, agent.id, paseo);
  }

  stallTarget(serverId: string | null, agentId: string, paseo: PaseoApi, offline = false, missing = false) {
    const target = this.getBotTarget(serverId, agentId);
    if (!target || target.phase === "completed" || target.phase === "failed") return;
    const age = Date.now() - Date.parse(target.phaseUpdatedAt ?? target.dispatchedAt);
    if (target.disconnectedAt !== undefined && !offline && target.phase !== "stalled") return;
    if (target.phase === "stalled") {
      if (target.notifyBot !== false && this.targetStalledHandler) {
        void Promise.resolve(this.targetStalledHandler(paseo, target)).catch(() => {});
      }
      if (!offline) return;
    }
    if (offline) {
      if (target.blockedReason?.includes("确认不明")) return;
      this.updateTarget(serverId, agentId, { phase: "stalled", blockedReason: "目标主机离线或不可用", hostDegraded: true }, paseo);
      return;
    }
    // The handshake has its own deadline. Queue aging applies only after acknowledgement.
    if (target.dispatchId && this.pendingDispatches.has(target.dispatchId)) return;
    if ((target.phase ?? "accepted") === "accepted" && !target.startedAt && age >= 45_000) {
      this.updateTarget(serverId, agentId, { phase: "stalled", blockedReason: "受理超过 45 秒，尚未开始回合" }, paseo);
      return;
    }
    if (target.phase === "queued") {
      if (missing) {
        if (age > 30_000) {
          this.updateTarget(serverId, agentId, { phase: "stalled", queuedBehindRunning: false,
            blockedReason: "目标对话未在活跃列表中，排队传话未启动" }, paseo);
        }
        return;
      }
      if (target.queuedBehindRunning === true) return;
      if (target.queuedIdleSince) {
        const idleAge = Date.now() - Date.parse(target.queuedIdleSince);
        if (Number.isFinite(idleAge) && idleAge > 30_000) {
          this.updateTarget(serverId, agentId, { phase: "stalled",
            blockedReason: "前方回合已结束且目标已空闲超过 30 秒，排队传话仍未启动" }, paseo);
        }
        return;
      }
      if (age > 120_000) {
        this.updateTarget(serverId, agentId, { phase: "stalled",
          blockedReason: "排队超过 120 秒且未观测到运行中回合" }, paseo);
      }
    }
  }
  noteRemoteOutage(serverId: string, reason: string, paseo?: PaseoApi) {
    for (const t of Object.values(this.value.botTargets)) {
      if (this.hostId(t.serverId) !== serverId || t.phase === "completed" || t.phase === "failed" ||
          (t.phase === "stalled" && !isHostDegraded(t)) || t.blockedReason?.includes("确认不明")) continue;
      // A route failure says nothing about whether the agent stopped. Require another
      // failed observation after a full reconnect window before declaring it stalled.
      const since = t.disconnectedAt ?? Date.now();
      if (Date.now() - since < 60_000) {
        if (t.disconnectedAt === undefined) this.updateTarget(serverId, t.agentId, { disconnectedAt: since, hostDegraded: true });
      } else {
        this.updateTarget(serverId, t.agentId, { phase: "stalled", blockedReason: reason, hostDegraded: true }, paseo);
      }
    }
  }
  degradeTargets(serverId: string | null, reason: string, paseo?: PaseoApi) {
    for (const target of Object.values(this.value.botTargets)) {
      if (this.hostId(target.serverId) !== this.hostId(serverId) || target.phase === "completed" || target.phase === "failed" || target.blockedReason?.includes("确认不明")) continue;
      this.updateTarget(serverId, target.agentId, { phase: "stalled", blockedReason: reason, hostDegraded: true }, paseo);
    }
  }
  reserveDispatchAlerts(alerts: { dispatchId: string; intent: DispatchAlertIntent }[]) {
    const byId = new Map(alerts.map(({ dispatchId, intent }) => [dispatchId, intent]));
    this.patchDispatchAlerts(target => {
      const intent = byId.get(target.dispatchId ?? "");
      return intent && !target.alertIntent && (target.alertCount ?? 0) + 1 === intent.level
        ? { ...target, alertIntent: intent } : target;
    });
  }

  prepareDispatchAlert(messageId: string, sentDispatchIds: string[], text: string, reservedId = messageId) {
    const sent = new Set(sentDispatchIds);
    this.patchDispatchAlerts(target => target.alertIntent?.messageId === reservedId
      ? { ...target, alertIntent: sent.has(target.dispatchId ?? "") ? { ...target.alertIntent, messageId } : undefined } : target,
    s => { s.dispatchAlertBatches = { ...s.dispatchAlertBatches, [messageId]: { sentDispatchIds, text } }; });
  }

  releaseUnsentDispatchAlert(messageId: string) {
    this.patchDispatchAlerts(target => target.alertIntent?.messageId === messageId
      ? { ...target, alertIntent: undefined, pendingDispatchAlert: target.phase === "failed" || target.pendingDispatchAlert } : target, s => {
      const { [messageId]: _packet, ...remaining } = s.dispatchAlertBatches;
      s.dispatchAlertBatches = remaining;
    });
  }

  recordDispatchAlerts(alerts: { dispatchId: string; intent: DispatchAlertIntent }[], now: number) {
    const byId = new Map(alerts.map(alert => [alert.dispatchId, alert]));
    const patch = (target: BotTrackedTarget) => {
      const alert = byId.get(target.dispatchId ?? "")?.intent;
      if (!alert || target.alertIntent?.messageId !== alert.messageId || (target.alertCount ?? 0) >= alert.level) return target;
      return { ...target, alertCount: alert.level, lastAlertAt: new Date(now).toISOString(), lastAlertKind: alert.kind,
        pendingDispatchAlert: false, alertIntent: undefined };
    };
    this.patchDispatchAlerts(patch, (s) => {
      const cooldown = new Map(Object.entries(s.dispatchHostAlertAt).filter(([, at]) => now - at < 120_000));
      for (const { intent: { hostKey } } of alerts) if (hostKey) cooldown.set(hostKey, now);
      s.dispatchHostAlertAt = Object.fromEntries(cooldown);
    });
  }

  private patchDispatchAlerts(patch: (target: BotTrackedTarget) => BotTrackedTarget, extra?: (s: State) => void) {
    const recent = trimDispatchHistory(this.recentDispatches.map(patch));
    this.commit((s, seq) => {
      s.botTargets = Object.fromEntries(Object.entries(s.botTargets).map(([key, target]) => [key, patch(target)]));
      s.persistedRecentDispatches = recent;
      extra?.(s);
      this.pruneDispatchAlertBatches(s, recent);
      return { type: "snapshot_stale", seq };
    }, true);
    this.recentDispatches.splice(0, this.recentDispatches.length, ...recent);
  }

  private pruneDispatchAlertBatches(s: State, recent: readonly BotTrackedTarget[]) {
    const liveIds = new Set([...Object.values(s.botTargets), ...recent].map(target => target.alertIntent?.messageId));
    s.dispatchAlertBatches = Object.fromEntries(Object.entries(s.dispatchAlertBatches).filter(([id]) => liveIds.has(id)));
  }

  archiveTarget(serverId: string | null, agentId: string, paseo: PaseoApi) {
    const target = this.getBotTarget(serverId, agentId);
    if (target && target.phase !== "completed" && target.phase !== "failed") {
      const failed = { ...target, phase: "failed" as const, hostDegraded: undefined, pendingDispatchAlert: !!this.value.botAgentId && target.notifyBot !== false && (target.alertCount ?? 0) < 2,
        phaseUpdatedAt: new Date().toISOString(), blockedReason: "目标对话已归档，派发未完成" };
      this.rememberFinished(failed, "failed");
      this.untrackBotTarget(serverId, agentId);
      if (failed.pendingDispatchAlert && this.targetStalledHandler) {
        void Promise.resolve(this.targetStalledHandler(paseo, failed)).catch(() => {});
      }
      return;
    }
    this.untrackBotTarget(serverId, agentId);
  }

  untrackBotTarget(serverId: string | null | undefined, agentId: string) {
    const key = this.targetKey(serverId, agentId);
    const existing = this.value.botTargets[key];
    this.milestones.delete(key);
    if (existing?.dispatchId) this.milestones.delete(existing.dispatchId);
    if (!existing) return;
    this.commit((s, seq) => {
      const next = { ...s.botTargets };
      delete next[key];
      s.botTargets = next;
      return { type: "snapshot_stale", seq };
    });
  }
  getBotTarget(serverId: string | null | undefined, agentId: string): BotTrackedTarget | undefined {
    return this.value.botTargets[this.targetKey(serverId, agentId)];
  }
  restoreBotTarget(serverId: string | null | undefined, agentId: string, previous: BotTrackedTarget | undefined) {
    const previousId = previous?.dispatchId;
    if (previousId && this.recentDispatches.some(t => t.dispatchId === previousId &&
        (t.dismissedAt || t.phase === "failed" || t.phase === "completed"))) previous = undefined;
    const key = this.targetKey(serverId, agentId);
    if (previous) {
      this.commit((s, seq) => {
        s.botTargets = { ...s.botTargets, [key]: previous };
        return { type: "snapshot_stale", seq };
      });
    } else if (this.value.botTargets[key]) {
      this.untrackBotTarget(serverId, agentId);
    }
  }
  shouldForwardBotTarget(serverId: string | null | undefined, agentId: string, forwardKey: string): boolean {
    const existing = this.value.botTargets[this.targetKey(serverId, agentId)];
    return Boolean(existing && existing.notifyBot !== false && (!existing.ownerBotId || existing.ownerBotId === this.value.botAgentId) && existing.lastForwardedKey !== forwardKey);
  }
  /**
   * Called on agent.turn.before. The very first turn right after a Bot dispatch belongs to the Bot;
   * any subsequent direct turn started by the human clears the Bot callback tracker.
   */
  noteTargetTurnStarted(serverId: string | null | undefined, agentId: string, turnId?: string, paseo?: PaseoApi) {
    const key = this.targetKey(serverId, agentId);
    const existing = this.value.botTargets[key];
    if (!existing) return;
    if (existing.queuedBehindTurn && turnId && existing.activeTurnId === turnId) return;
    if (existing.awaitingFirstTurn || turnId && existing.activeTurnId === turnId) {
      this.updateTarget(serverId, agentId, { phase: "running", awaitingFirstTurn: false,
        startedAt: existing.startedAt ?? new Date().toISOString(), activeTurnId: turnId,
        queuedBehindTurn: false, queuedBehindRunning: false, queuedIdleSince: undefined, blockedReason: undefined }, paseo);
      return;
    }
    this.untrackBotTarget(serverId, agentId);
  }
  markBotTargetForwarded(serverId: string | null | undefined, agentId: string, forwardKey: string, consume: boolean, eventId?: string) {
    const key = this.targetKey(serverId, agentId);
    const existing = this.value.botTargets[key];
    if (!existing) return false;
    if (existing.lastForwardedKey === forwardKey) return false;
    if (consume) this.rememberFinished({ ...existing, lastForwardedKey: forwardKey }, existing.phase === "failed" ? "failed" : "completed");
    this.commit((s, seq) => {
      const next = { ...s.botTargets };
      if (consume) {
        delete next[key];
      } else {
        next[key] = { ...existing, lastForwardedKey: forwardKey };
      }
      s.botTargets = next;
      return this.writeReceipt(s, seq, key, forwardKey, eventId);
    });
    return true;
  }
  resolveAgentEvents(agentId: string, categories: readonly WatchEventItem["category"][], note: string, serverId?: string | null) {
    const allowed = new Set(categories);
    const targets = this.value.events.filter(e =>
      !e.handled &&
      !e.pendingForward &&
      e.agentId === agentId &&
      allowed.has(e.category) &&
      !(e.category === "question" && e.permission && !e.permission.resolved) &&
      (serverId === undefined || this.hostId(e.serverId) === this.hostId(serverId)),
    );
    for (const item of targets) {
      this.mark(item.id, true, note);
    }
    return targets.length;
  }
  archiveForwardedCompletions() {
    const delivered = this.value.events.filter(e =>
      !e.handled &&
      !e.manuallyReopened &&
      isBotDelegatableTurnEvent(e) &&
      (e.forwardDelivered || this.wasForwarded(this.hostId(e.serverId), e.agentId, attentionKey(e))),
    );
    if (!delivered.length) return;
    const ids = new Set(delivered.map(e => e.id));
    const handledAt = new Date().toISOString();
    // Migrate an entire existing queue in one disk write and one subscriber refresh.
    this.commit((s, seq) => {
      s.events = s.events.map(e => ids.has(e.id) ? {
        ...e,
        handled: true,
        handledAt,
        handledNote: e.forwardDispatchId ? forwardedCallbackCompletionNote : forwardedCompletionNote,
        forwardDelivered: true,
        manuallyReopened: undefined,
      } : e);
      return { type: "snapshot_stale", seq };
    });
  }
  expireCompleted(maxAgeMinutes: number) {
    if (maxAgeMinutes <= 0) return 0;
    const cutoff = Date.now() - maxAgeMinutes * 60_000;
    const staleItems = this.value.events.filter(e => {
      if (e.handled || e.manuallyReopened || e.pendingForward || e.category !== "completed" || this.isAttentionDeferred(e.id)) return false;
      const ts = Date.parse(e.createdAt);
      return Number.isFinite(ts) && ts < cutoff;
    });
    for (const item of staleItems) {
      this.mark(item.id, true, "超时自动归档");
    }
    return staleItems.length;
  }
  clearHandled(serverId?: string | null) {
    const targetSid = this.hostId(serverId);
    const keep = this.value.events.filter(e => {
      if (!e.handled) return true;
      return serverId !== undefined && this.hostId(e.serverId) !== targetSid;
    });
    const count = this.value.events.length - keep.length;
    if (count) this.commit((s,seq) => { s.events = keep; return { type: "snapshot_stale", seq }; });
    return count;
  }
  message(input: Omit<BotMessageItem, "id"|"seq"|"createdAt">) {
    const message = { ...input, seq: this.value.seq + 1, id: randomUUID(), createdAt: new Date().toISOString() };
    this.commit((s,seq) => {
      s.botMessages = [...s.botMessages, message].slice(-BOT_MESSAGE_LIMIT);
      return { type: "bot_message", seq, message };
    });
    return message;
  }
  signalHistoryReady(settings: WatchSettings) {
    this.commit((_, seq) => ({ type: "bot_status", seq, botStatus: { ...this.status(settings), historyReady: true } }));
  }

  botStatus(settings: WatchSettings, patch: Partial<Pick<State,"botAgentId"|"botWorkspaceId"|"botPersonaOverride"|"botConfig"|"sessionConfig"|"pendingBot"|"archivingBot"|"botHandoff">> = {}, display?: HistoryRange[]) {
    const status = this.status(settings);
    if (patch.botAgentId !== undefined) status.botAgentId = patch.botAgentId;
    if (patch.botWorkspaceId !== undefined) status.botWorkspaceId = patch.botWorkspaceId;
    if (patch.botPersonaOverride !== undefined) status.persona = patch.botPersonaOverride ?? settings.botPersona;
    if (patch.botConfig) {
      const c = patch.botConfig;
      Object.assign(status, { provider: c.provider, model: c.model || null, modeId: c.modeId || null, thinkingOptionId: c.thinkingOptionId || null });
    }
    const from = patch.botHandoff?.reason === "history" && patch.botHandoff.ranges && patch.botHandoff.previousBotId;
    const to = patch.botAgentId;
    if (from && (!to || to === from || from !== this.value.botAgentId)) throw new Error("观星 Bot 已变更");
    const chain = this.conversation();
    const next = from && to && chain && display ? {
      id: chain.id, activeBotId: to, revision: chain.revision + 1,
      segments: [...chain.segments, ...display], legacySummaries: chain.legacySummaries,
    } : undefined;
    if (to !== undefined) status.conversationId = next?.id ?? to ?? undefined;
    this.commit((s,seq) => {
      if (to !== undefined && to !== s.botAgentId) s.conversation = next;
      // Commit the pointer and every callback destination in a single durable snapshot.
      // Keep the original parent for a bound local grant and the original ACK source.
      if (from && to) {
        const fromTailEnd = patch.botHandoff?.ranges?.find(r => r.botId === from)?.tailEnd;
        const adopt = (target: BotTrackedTarget) => target.ownerBotId && target.ownerBotId !== from ? target : {
          ...target, ownerBotId: to,
          ...(target.delegatedAction ? { delegatedParentId: target.delegatedParentId ?? from } : {}),
        };
        s.botTargets = Object.fromEntries(Object.entries(s.botTargets).map(([key, target]) => [key, adopt(target)]));
        s.persistedRecentDispatches = this.recentDispatches.map(adopt);
        s.receiptOutbox = s.receiptOutbox.map(r => r.botId !== from ? r : {
          ...r, botId: to, attempts: 0, nextAttemptAt: 0,
          ...(r.awaitingConfirmation ? {
            confirmationBotId: r.confirmationBotId ?? from,
            confirmationThrough: r.confirmationThrough ?? fromTailEnd,
          } : {}),
        });
      }
      Object.assign(s,patch);
      if (patch.botPersonaOverride !== undefined) s.botPersonaBase = settings.botPersona;
      if (patch.botConfig) s.botConfigBase = this.defaults(settings);
      return { type: "bot_status", seq, botStatus: status, ...(from ? { trimmedFromAgentId: from } : {}) };
    }, Boolean(from) || patch.botPersonaOverride != null || patch.pendingBot !== undefined || patch.archivingBot !== undefined);
    if (from) this.recentDispatches.splice(0, this.recentDispatches.length, ...this.value.persistedRecentDispatches);
    return status;
  }
}
