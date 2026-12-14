import { QuoteRefSchema, QuoteRoleSchema } from "./quote";
import {
  defineRpc,
  defineSettings,
  defineSubscription,
  PluginAttachmentSearchPayloadSchema,
} from "@getpaseo/plugin";
import { z } from "zod";
import { DEFAULT_COMPACTIONS, MAX_COMPACTIONS } from "./bot-history";
import { QuestionAnswersSchema, WatchQuestionSchema } from "./questions";

export const WATCH_PLUGIN_ID = "paseo-watch";

export const AttentionCategorySchema = z.enum([
  "completed",
  "question",
  "permission",
  "failed",
]);
export type AttentionCategory = z.infer<typeof AttentionCategorySchema>;

export const BotPermissionProposalSchema = z.object({
  decision: z.enum(["allow", "deny"]),
  reason: z.string().max(400).optional(),
  proposedAt: z.string(),
});
export type BotPermissionProposal = z.infer<typeof BotPermissionProposalSchema>;

export const WatchPermissionSchema = z.object({
  requestId: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  toolName: z.string().optional(),
  kind: z.string().optional(),
  resolved: z.boolean().default(false),
  decision: z.enum(["allow", "deny"]).optional(),
  botProposal: BotPermissionProposalSchema.optional(),
  questions: z.array(WatchQuestionSchema).optional(),
});
export type WatchPermission = z.infer<typeof WatchPermissionSchema>;

export const WatchEventItemSchema = z.object({
  id: z.string(),
  seq: z.number().int().nonnegative(),
  createdAt: z.string(),
  category: AttentionCategorySchema,
  serverId: z.string().nullable().optional(),
  hostLabel: z.string().nullable().optional(),
  agentId: z.string(),
  agentTitle: z.string(),
  workspaceId: z.string().nullable(),
  workspaceName: z.string().nullable(),
  provider: z.string(),
  turnId: z.string().nullable().optional(),
  summary: z.string(),
  detail: z.string().optional(),
  permission: WatchPermissionSchema.optional(),
  handled: z.boolean(),
  handledAt: z.string().nullable().optional(),
  handledNote: z.string().nullable().optional(),
  forwardDelivered: z.boolean().optional(),
});
export type WatchEventItem = z.infer<typeof WatchEventItemSchema>;

export const BotDispatchedActionSchema = z.object({
  action: z.enum(["reply_agent", "resolve_permission", "create_agent", "inspect"]),
  agentId: z.string().nullable().optional(),
  agentTitle: z.string().nullable().optional(),
  status: z.enum(["ok", "error"]),
  note: z.string(),
});
export type BotDispatchedAction = z.infer<typeof BotDispatchedActionSchema>;

export const BotMessageItemSchema = z.object({
  id: z.string(),
  seq: z.number().int().nonnegative(),
  createdAt: z.string(),
  role: z.enum(["user", "bot", "system"]),
  text: z.string(),
  targetAgentId: z.string().nullable().optional(),
  targetAgentTitle: z.string().nullable().optional(),
  provider: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  dispatchedActions: z.array(BotDispatchedActionSchema).optional(),
});
export type BotMessageItem = z.infer<typeof BotMessageItemSchema>;

export const ActiveAgentSummarySchema = z.object({
  id: z.string(),
  serverId: z.string().nullable().optional(),
  hostLabel: z.string().nullable().optional(),
  title: z.string(),
  workspaceId: z.string().nullable(),
  workspaceName: z.string().nullable(),
  provider: z.string(),
  status: z.string(),
  pendingPermissionsCount: z.number().int().nonnegative(),
});
export type ActiveAgentSummary = z.infer<typeof ActiveAgentSummarySchema>;

export const ProviderModelOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  thinkingOptions: z.array(z.string()).optional(),
});

export const ProviderOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  available: z.boolean(),
  models: z.array(ProviderModelOptionSchema),
  modes: z.array(z.object({ id: z.string(), label: z.string() })),
});
export type ProviderOption = z.infer<typeof ProviderOptionSchema>;

const dispatchIdSchema = z.string().trim().min(1);
const dispatchRuleSchema = z.strictObject({
  provider: dispatchIdSchema.regex(/^[^/]+$/),
  model: dispatchIdSchema.optional(),
  thinkingOptionId: dispatchIdSchema.optional(),
}).refine(rule => !rule.thinkingOptionId || !!rule.model, "思考等级必须指定对应模型");
// [] is automatic. Omitted descendants cover all choices under their parent.
export const DispatchPoolSchema = z.union([z.literal("all"), z.array(dispatchRuleSchema)]);
export type DispatchPool = z.infer<typeof DispatchPoolSchema>;

export const getBotSettingsRpc = defineRpc({
  name: "watch.get-bot-settings",
  input: z.object({ includeProviders: z.boolean().optional(), serverId: z.string().nullable().optional() }),
  output: z.object({ pool: DispatchPoolSchema, persona: z.string(), providers: z.array(ProviderOptionSchema) }),
});

export const saveDispatchPoolRpc = defineRpc({
  name: "watch.save-dispatch-pool",
  input: z.strictObject({ pool: DispatchPoolSchema }),
  output: z.object({ pool: DispatchPoolSchema }),
});

export const BotStatusSchema = z.object({
  conversationId: z.string().optional(),
  historyReady: z.boolean().optional(),
  running: z.boolean(),
  botAgentId: z.string().nullable(),
  botWorkspaceId: z.string().nullable().optional(),
  provider: z.string(),
  model: z.string().nullable(),
  modeId: z.string().nullable(),
  thinkingOptionId: z.string().nullable(),
  persona: z.string().optional(),
  error: z.string().nullable(),
});
export type BotStatus = z.infer<typeof BotStatusSchema>;

export const DispatchPermissionModeSchema = z.enum([
  "default",
  "accept-edits",
  "plan",
  "full-access",
]);
export type DispatchPermissionMode = z.infer<typeof DispatchPermissionModeSchema>;

export const WatchSettingsSchema = z.object({
  botAutoTrim: z.boolean().default(true),
  botKeepCompactions: z.number().int().min(1).max(MAX_COMPACTIONS).default(DEFAULT_COMPACTIONS),
  botProvider: z.string().default("codex"),
  botModel: z.string().default(""),
  botModeId: z.string().default("full-access"),
  /** Default permission mode applied when Duty Bot dispatches new agents/subagents via watch_dispatch_new_agent. */
  dispatchModeId: z.string().default("default"),
  botThinkingOptionId: z.string().default(""),
  botPersona: z.string().default(""),
  completedAutoArchiveMinutes: z.number().int().min(0).max(1440).default(30),
  notifyOnCompleted: z.boolean().default(true),
  notifyOnQuestion: z.boolean().default(true),
  notifyOnPermission: z.boolean().default(true),
  notifyOnFailed: z.boolean().default(true),
  includeSubagents: z.boolean().default(false),
  /** Automatically forward all attention-requiring events (local and remote) to Duty Bot when enabled. */
  autoForwardToBot: z.boolean().default(false),
  /** Opt-in toggle allowing Duty Bot to directly resolve tool permissions; default false requires human card confirmation. */
  botCanResolvePermissions: z.boolean().default(false),
  maxEvents: z.number().int().min(20).max(500).default(120),
  /** Opt-in host toggle to bypass workspace/directory containment for media previews (mirrors FanFrame, default: false). */
  mediaAllowAllPaths: z.boolean().default(false),
  /** Additional absolute directories explicitly allowed for media previews on this host. */
  mediaExtraAllowedDirs: z.array(z.string().min(1)).default([]),
});
export type WatchSettings = z.infer<typeof WatchSettingsSchema>;

export const watchSettings = defineSettings({
  id: "paseo-watch-settings",
  scope: "host",
  version: 1,
  schema: WatchSettingsSchema,
});

export const HostWatchCountsSchema = z.object({
  status: z.string().optional(),
  enabled: z.boolean().optional(),
  lastSuccessAt: z.string().nullable().optional(),
  stale: z.boolean().optional(),
  businessHealth: z.enum(["healthy", "degraded", "unreachable"]).optional(),
  serverId: z.string().min(1),
  hostLabel: z.string(),
  running: z.number().int().nonnegative(),
  question: z.number().int().nonnegative(),
  permission: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  totalActive: z.number().int().nonnegative(),
  authoritative: z.boolean(),
});
export type HostWatchCounts = z.infer<typeof HostWatchCountsSchema>;

export const WatchCountsSchema = z.object({
  openDecisions: z.number().int().nonnegative().optional(),
  countsRevision: z.number().int().nonnegative().optional(),
  running: z.number().int().nonnegative(),
  question: z.number().int().nonnegative(),
  permission: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  totalActive: z.number().int().nonnegative(),
  hosts: z.array(HostWatchCountsSchema).optional(),
});
export type WatchCounts = z.infer<typeof WatchCountsSchema>;

export const WatchMemoryCategorySchema = z.enum([
  "preference",
  "project",
  "goal",
  "host",
  "rule",
  "note",
]);
export type WatchMemoryCategory = z.infer<typeof WatchMemoryCategorySchema>;

export const WatchMemoryStatusSchema = z.enum(["active", "resolved"]);
export const WatchMemoryExpirySchema = z.string().datetime({ offset: true });
export const WatchMemorySummarySchema = z.string().trim().min(1).max(80);

export function memorySingleLine(text: string) {
  return text.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
}

const memoryLocator = /https?:\/\/[^\s，。！？；、）)】\]]+|(?:[a-z]:[\\/]|\/(?:home|Users|mnt)\/)[^\s，。！？；、）)】\]]+|(?:wks|srv)_[\w-]+/giu;
const memoryDate = /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?/gu;
const metadataBlock = /[（(]([^（）()]*)(?:[）)]|$)/gu;
const metadataWords = /(?:[a-z]:[\\/]|\/(?:home|Users|mnt)\/|(?:wks|srv)_|https?:\/\/|本机|对侧|远端|主机|工作区|^\d{4}-\d{2}-\d{2})/iu;

export function cleanMemoryText(text: string) {
  return memorySingleLine(memorySingleLine(text)
    .replace(metadataBlock, (whole, inner: string) => metadataWords.test(inner) ? " " : whole)
    .replace(/^(?:(?:本机|对侧|远端)?主机|hostname|host)\s*[:：]?\s*[a-z0-9][a-z0-9.-]*(?:\s*[:：,，|—-]\s*|\s+|$)/iu, "")
    .replace(/^[A-Z][A-Z0-9-]{3,}\s*[:：]\s*/u, "")
    .replace(memoryLocator, " ").replace(memoryDate, " ")
    .replace(/(?:(?:本机|对侧|远端)\s*(?:主机)?|工作区(?:\s*id)?)\s*[:：]?\s*(?=[，,|）):：…]|$)/giu, "")
    .replace(/^[\s:：,，|/\\\-—…]+/u, "")
    .replace(/[\s:：,，|/\\\-—]+$/u, ""));
}

export function clipMemoryText(text: string, max: number) {
  return text.length <= max ? text : text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/u, "").trimEnd() + "…";
}

function memorySummary(content: string, supplied?: string) {
  const rawSummary = memorySingleLine(supplied ?? "");
  const body = cleanMemoryText(content);
  const summary = cleanMemoryText(rawSummary);
  // Older automatic summaries often ended mid-metadata. Prefer the source sentence in that case.
  if (summary && (summary === rawSummary || !rawSummary.endsWith("…"))) return summary;
  const first = body.match(/^.+?[。！？!?](?=.|$)|^.+?\.(?= |$)/u)?.[0];
  if (!body) return "请按 key 查看正文";
  if (body !== memorySingleLine(content) || (first && first !== body)) return clipMemoryText(first ?? body, 60);
  // A legacy memory without summary should not accidentally inject its entire body.
  return body.length > 12 ? clipMemoryText(body, Math.min(60, Math.ceil(body.length * 0.65) + 1)) : "短记忆，按 key 查看正文";
}

export const WatchMemoryTopicSchema = z.string().trim().min(1).max(80);
export const WatchMemoryItemSchema = z.object({
  id: z.string(),
  key: z.string().min(1).max(80),
  category: WatchMemoryCategorySchema.default("note"),
  content: z.string().min(1).max(1000),
  scope: z.string().max(120).optional(),
  source: z.enum(["bot", "user"]).default("bot"),
  createdAt: z.string(),
  updatedAt: z.string(),
  summary: WatchMemorySummarySchema.optional(),
  status: WatchMemoryStatusSchema.default("active"),
  expiresAt: WatchMemoryExpirySchema.optional(),
  lastAccessedAt: WatchMemoryExpirySchema.optional(),
  pinned: z.boolean().optional(),
  topic: WatchMemoryTopicSchema.optional(),
  tier: z.enum(["active", "archive"]).optional(),
}).transform(memory => ({
  ...memory,
  summary: memorySummary(memory.content, memory.summary === memory.key.trim() ? undefined : memory.summary),
}));
export type WatchMemoryItem = z.infer<typeof WatchMemoryItemSchema>;

export const WatchStateSchema = z.object({
  countsRevision: z.number().int().nonnegative().optional(),
  stale: z.boolean().optional(),
  lastSuccessAt: z.string().nullable().optional(),
  latestSeq: z.number().int().nonnegative(),
  unreadCount: z.number().int().nonnegative(),
  localHostLabel: z.string().optional(),
  storageError: z.string().nullable().optional(),
  counts: WatchCountsSchema,
  events: z.array(WatchEventItemSchema),
  botMessages: z.array(BotMessageItemSchema),
  botStatus: BotStatusSchema,
  activeAgents: z.array(ActiveAgentSummarySchema),
  providers: z.array(ProviderOptionSchema),
  memories: z.array(WatchMemoryItemSchema).default([]),
});
export type WatchState = z.infer<typeof WatchStateSchema>;

export const getWatchStateRpc = defineRpc({
  name: "watch.get-state",
  input: z.object({
    includeProviders: z.boolean().optional(),
  }),
  output: WatchStateSchema,
});

export const ReplyImageAttachmentSchema = z.object({
  data: z.string().min(1).max(15 * 1024 * 1024),
  mimeType: z.string().min(1).max(128),
  name: z.string().max(256).optional(),
});
export type ReplyImageAttachment = z.infer<typeof ReplyImageAttachmentSchema>;

export const ReplyFileAttachmentSchema = z.object({
  fileName: z.string().min(1).max(256),
  mimeType: z.string().max(128).default("application/octet-stream"),
  size: z.number().int().nonnegative().max(15 * 1024 * 1024),
  dataBase64: z.string().max(21 * 1024 * 1024).optional(),
  textContent: z.string().max(600 * 1024).optional(),
});
export type ReplyFileAttachment = z.infer<typeof ReplyFileAttachmentSchema>;

export const replyAgentRpc = defineRpc({
  name: "watch.reply-agent",
  input: z.object({
    agentId: z.string().min(1),
    serverId: z.string().nullable().optional(),
    message: z.string(),
    eventId: z.string().optional(),
    questionRequestId: z.string().min(1).optional(),
    answers: QuestionAnswersSchema.optional(),
    activeTurnBehavior: z.enum(["queue", "steer", "interrupt"]).optional(),
    images: z.array(ReplyImageAttachmentSchema).max(8).optional(),
    files: z.array(ReplyFileAttachmentSchema).max(8).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    error: z.string().optional(),
    event: WatchEventItemSchema.optional(),
  }),
});

export const resolvePermissionRpc = defineRpc({
  name: "watch.resolve-permission",
  input: z.object({
    agentId: z.string().min(1),
    serverId: z.string().nullable().optional(),
    requestId: z.string().min(1),
    decision: z.enum(["allow", "deny"]),
    eventId: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    error: z.string().optional(),
    event: WatchEventItemSchema.optional(),
  }),
});

export const dismissEventRpc = defineRpc({
  name: "watch.dismiss-event",
  input: z.object({
    eventId: z.string().min(1),
    handled: z.boolean().default(true),
  }),
  output: z.object({
    ok: z.boolean(),
    event: WatchEventItemSchema.optional(),
  }),
});

export const clearHandledRpc = defineRpc({
  name: "watch.clear-handled",
  input: z.object({
    serverId: z.string().nullable().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    removedCount: z.number().int().nonnegative(),
  }),
});

export const sendBotMessageRpc = defineRpc({
  name: "watch.send-bot-message",
  input: z.object({
    prompt: z.string().min(1),
    provider: z.string().optional(),
    model: z.string().optional(),
    modeId: z.string().optional(),
    thinkingOptionId: z.string().optional(),
    focusEventId: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    userMessage: BotMessageItemSchema,
    botMessage: BotMessageItemSchema.optional(),
    error: z.string().optional(),
  }),
});

export const updateBotConfigRpc = defineRpc({
  name: "watch.update-bot-config",
  input: z.object({
    provider: z.string().min(1),
    model: z.string().default(""),
    modeId: z.string().default(""),
    thinkingOptionId: z.string().default(""),
  }),
  output: z.object({
    ok: z.boolean(),
    botStatus: BotStatusSchema,
    error: z.string().optional(),
  }),
});

export const resetBotSessionRpc = defineRpc({
  name: "watch.reset-bot-session",
  input: z.object({}),
  output: z.object({
    ok: z.boolean(),
    botStatus: BotStatusSchema,
  }),
});

export const ensureNativeBotRpc = defineRpc({
  name: "watch.ensure-native-bot",
  input: z.object({
    recreate: z.boolean().optional(),
    openWatchtower: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    workspaceId: z.string().nullable(),
    botAgentId: z.string().nullable(),
    botStatus: BotStatusSchema,
    error: z.string().optional(),
  }),
});

export const saveBotPersonaRpc = defineRpc({
  name: "watch.save-bot-persona",
  input: z.object({
    persona: z.string(),
    recreateBot: z.boolean().optional(),
    provider: z.string().min(1).optional(),
    model: z.string().optional(),
    modeId: z.string().optional(),
    thinkingOptionId: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    workspaceId: z.string().nullable(),
    botAgentId: z.string().nullable(),
    botStatus: BotStatusSchema,
    error: z.string().optional(),
  }),
});

export const readMediaRpc = defineRpc({
  name: "watch.read-media",
  input: z.object({
    path: z.string().min(1),
    serverId: z.string().nullable().optional(),
    agentId: z.string().min(1).max(128).optional(),
    eventId: z.string().min(1).max(128).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    blocked: z.boolean().optional(),
    kind: z.enum(["image", "video", "audio", "pdf", "text", "file"]).optional(),
    mime: z.string().optional(),
    name: z.string().optional(),
    dataBase64: z.string().optional(),
    error: z.string().optional(),
  }),
});

export const upsertMemoryRpc = defineRpc({
  name: "watch.upsert-memory",
  input: z.object({
    key: z.string().min(1).max(80),
    content: z.string().min(1).max(1000),
    category: WatchMemoryCategorySchema.default("note"),
    scope: z.string().max(120).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    created: z.boolean().optional(),
    memory: WatchMemoryItemSchema.optional(),
    error: z.string().optional(),
  }),
});

export const deleteMemoryRpc = defineRpc({
  name: "watch.delete-memory",
  input: z.object({
    id: z.string().min(1).optional(),
    key: z.string().min(1).max(80).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    deleted: z.boolean().optional(),
    error: z.string().optional(),
  }),
});

export const archiveGoalsRpc = defineRpc({
  name: "watch.archive-goals",
  input: z.object({ targets: z.array(z.object({
    id: z.string().min(1),
    key: z.string().min(1).max(80),
    updatedAt: z.string().min(1),
    lastAccessedAt: WatchMemoryExpirySchema.optional(),
  }).strict()).min(1).max(80) }).strict(),
  output: z.object({ ok: z.boolean(), archived: z.array(z.string()).optional(), error: z.string().optional() }),
});

export const ActiveWatchAlertRefSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  category: AttentionCategorySchema,
  requestId: z.string().optional(),
});
export type ActiveWatchAlertRef = z.infer<typeof ActiveWatchAlertRefSchema>;

export function watchProjectKey(serverId: string | null | undefined, workspaceId: string): string {
  return JSON.stringify([serverId || null, workspaceId]);
}

export const WatchDecisionOptionSchema = z.object({
  id: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(160),
  recommended: z.boolean().optional(),
});
const options = z.array(WatchDecisionOptionSchema).max(4)
  .refine(list => new Set(list.map(option => option.id)).size === list.length, "选项 ID 必须唯一")
  .refine(list => list.filter(option => option.recommended).length <= 1, "最多一项推荐");
const projectKey = z.string().trim().min(1).max(512);
const identifier = z.string().trim().min(1).max(256);
const decisionFields = {
  title: z.string().trim().min(1).max(80),
  prompt: z.string().trim().min(1).max(1200),
  serverId: identifier.optional(),
  workspaceId: identifier.optional(),
  workspaceName: identifier.optional(),
  projectKey: projectKey.optional(),
  sourceMessageId: identifier.optional(),
  dedupeKey: identifier.optional(),
};
export const WatchDecisionRecordSchema = z.object({
  ...decisionFields, id: identifier, options: options.default([]),
  status: z.enum(["open", "resolving", "resolved", "superseded", "dismissed"]).default("open"),
  sourceBotId: identifier.optional(), sourceTurnId: identifier.optional(), timelineBotId: identifier.optional(),
  answerIntent: z.object({ botId: identifier, messageId: identifier, optionId: identifier.optional(),
    replyText: z.string().optional(), text: z.string(), quoteRef: QuoteRefSchema, startedAt: z.number().optional() }).optional(),
  createdAt: z.string(), updatedAt: z.string().optional(), resolvedAt: z.string().optional(), resolutionNote: z.string().max(1200).optional(),
});
export type WatchDecisionRecord = z.infer<typeof WatchDecisionRecordSchema>;

export const RequestDecisionSchema = z.strictObject({
  ...decisionFields, options: options.refine(list => list.length >= 2).optional(),
});
export const ResolveDecisionSchema = z.strictObject({
  decisionId: identifier, status: z.enum(["resolved", "superseded", "dismissed"]),
  resolutionNote: z.string().trim().max(1200).optional(),
});
export const BotMessageIndexEntrySchema = z.object({
  watchBotId: identifier.optional(), watchEnvelope: z.enum(["project", "quote", "notice"]).optional(), watchPending: z.boolean().optional(),
  messageId: identifier, turnId: identifier.optional(), role: QuoteRoleSchema,
  projectKeys: z.array(projectKey).default([]), quoteRef: QuoteRefSchema.optional(),
  decisionId: identifier.optional(), snippetPreview: z.string().max(640).default(""), createdAt: z.string(),
});
export type BotMessageIndexEntry = z.infer<typeof BotMessageIndexEntrySchema>;
export const WatchProjectThreadItemSchema = BotMessageIndexEntrySchema.extend({
  text: z.string(), card: z.object({ kind: z.string(), version: z.number(), data: z.unknown() }).optional(),
});
export const WatchProjectSummarySchema = z.object({
  projectKey, workspaceName: z.string().optional(), workspaceId: z.string().optional(),
  serverId: z.string().optional(), lastActivityAt: z.string(),
  pendingCount: z.number().int().nonnegative(), openDecisions: z.number().int().nonnegative(),
});
export const getProjectThreadRpc = defineRpc({
  name: "watch.get-project-thread",
  input: z.object({ projectKey: projectKey.optional(), beforeMessageId: identifier.optional(), limit: z.number().int().min(1).max(600).default(100), offset: z.number().int().nonnegative().default(0), includeSystemCards: z.boolean().optional(), includeClosedDecisions: z.boolean().optional() }),
  output: z.object({ ok: z.boolean(), error: z.string().optional(), snapshotSeq: z.number().int().nonnegative(),
    projects: z.array(WatchProjectSummarySchema), decisions: z.array(WatchDecisionRecordSchema),
    items: z.array(WatchProjectThreadItemSchema), totalCount: z.number().int().nonnegative(), hiddenSystemCardCount: z.number().int().nonnegative(),
    hasMore: z.boolean(), nextOffset: z.number().int().nonnegative().optional(), nextBeforeMessageId: identifier.optional(),
    partial: z.boolean().optional(), partialReason: z.string().optional(), watchBotId: identifier.optional(), windowed: z.boolean().optional() }),
});
export const sendBotReplyRpc = defineRpc({
  name: "watch.send-bot-reply",
  input: z.strictObject({ replyText: z.string().trim().min(1).max(48000), quoteRef: QuoteRefSchema.optional(), projectKey: projectKey.optional() }),
  output: z.object({ ok: z.boolean(), error: z.string().optional(), messageId: identifier.optional() }),
});
const decisionOutput = z.object({ ok: z.boolean(), error: z.string().optional(), decision: WatchDecisionRecordSchema.optional(),
  seq: z.number().int().nonnegative().optional() });
export const answerDecisionRpc = defineRpc({
  name: "watch.answer-decision",
  input: z.strictObject({ decisionId: identifier, optionId: identifier.optional(), replyText: z.string().trim().min(1).max(1000).optional() })
    .refine(input => Boolean(input.optionId || input.replyText), "请选择选项或填写回复"),
  output: decisionOutput,
});
export const dismissDecisionRpc = defineRpc({
  name: "watch.dismiss-decision",
  input: ResolveDecisionSchema.omit({ status: true }),
  output: decisionOutput,
});

export const searchQuoteAttachmentsRpc = defineRpc({
  name: "watch.search-quote-attachments",
  input: z.object({ query: z.string().default("") }),
  output: PluginAttachmentSearchPayloadSchema,
});

export const WatchStreamEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("decision_updated"), seq: z.number(), decision: WatchDecisionRecordSchema }),
  z.object({
    type: z.literal("attention"),
    seq: z.number().int().nonnegative(),
    event: WatchEventItemSchema,
  }),
  z.object({
    type: z.literal("attention_updated"),
    seq: z.number().int().nonnegative(),
    event: WatchEventItemSchema,
  }),
  z.object({
    type: z.literal("bot_message"),
    seq: z.number().int().nonnegative(),
    message: BotMessageItemSchema,
  }),
  z.object({
    type: z.literal("bot_status"),
    seq: z.number().int().nonnegative(),
    trimmedFromAgentId: z.string().optional(),
    botStatus: BotStatusSchema,
  }),
  z.object({
    type: z.literal("counts"),
    subscriptionStart: z.literal(true).optional(),
    countsRevision: z.number().int().nonnegative().optional(),
    seq: z.number().int().nonnegative(),
    counts: WatchCountsSchema,
    activeEvents: z.array(ActiveWatchAlertRefSchema).optional(),
  }),
  z.object({
    type: z.literal("snapshot_stale"),
    seq: z.number().int().nonnegative(),
  }),
]);
export type WatchStreamEvent = z.infer<typeof WatchStreamEventSchema>;

export const watchEventsSubscription = defineSubscription({
  name: "watch.events",
  input: z.object({
    recoveryEpoch: z.number().int().nonnegative().optional(),
    sinceSeq: z.number().int().nonnegative().optional(),
  }),
  event: WatchStreamEventSchema,
});
