import type { PaseoApi, PaseoAgentSendOptions } from "./paseo-types";
import type { RpcInput } from "@getpaseo/plugin";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { resolvePaseoHome } from "./paseo-home";
import { basename, join } from "node:path";
import { WatchSettingsSchema, type WatchSettings, type replyAgentRpc, type resolvePermissionRpc } from "../shared/contracts";
import { BOT_ROLE, BOT_TAG, Monitor, readableAgentTitle } from "./monitor";
import type { RemoteHostWatcher } from "./remote-hosts";
import { Store } from "./store";
import { DISPATCH_SEND_MS, guardedRead } from "./network";
import { HostReadError, sendFailureKind } from "./discovery";
import { deadline } from "../shared/network";
import { extractQuestions, isQuestionRequest, mapQuestionAnswers } from "../shared/questions";
import { providerAnswers } from "./questions";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_FILE_BYTES = 512 * 1024;
const MAX_BINARY_UPLOAD_BYTES = 15 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENTS_BYTES = 25 * 1024 * 1024;
const UPLOAD_RETENTION_MS = 24 * 60 * 60 * 1000;

function sanitizeUploadFileName(raw: string): string {
  const base = basename(raw.trim() || "attachment");
  return base.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 120) || "attachment";
}

function estimateBase64Bytes(raw: string): number {
  const clean = raw.replace(/\s+/g, "");
  if (!clean) return 0;
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

async function pruneOldUploads(uploadDir: string) {
  try {
    const cutoff = Date.now() - UPLOAD_RETENTION_MS;
    for (const entry of await readdir(uploadDir)) {
      const full = join(uploadDir, entry);
      try {
        const st = await stat(full);
        if (st.isFile() && st.mtimeMs < cutoff) {
          await rm(full, { force: true });
        }
      } catch {
        // Ignore single file cleanup error.
      }
    }
  } catch {
    // Ignore missing upload dir.
  }
}

export function validateAttachments(
  rawImages: NonNullable<RpcInput<typeof replyAgentRpc>["images"]>,
  rawFiles: NonNullable<RpcInput<typeof replyAgentRpc>["files"]>,
  remote: boolean,
) {
  // Pre-validate all attachments and total size BEFORE decoding or writing any file to disk.
  let totalBytes = 0;
  for (const img of rawImages) {
    const est = estimateBase64Bytes(img.data);
    if (est <= 0 || est > MAX_IMAGE_BYTES) {
      throw new Error(`图片「${img.name || "image"}」大小无效或超过 10 MB 限制`);
    }
    totalBytes += est;
  }
  const preparedFiles: Array<
    | { kind: "text"; fileName: string; textContent: string }
    | { kind: "binary"; fileName: string; mimeType: string; buf: Buffer }
  > = [];
  for (const file of rawFiles) {
    if (typeof file.textContent === "string") {
      const byteLen = Buffer.byteLength(file.textContent, "utf8");
      if (byteLen > MAX_TEXT_FILE_BYTES) {
        throw new Error(`文本文件「${file.fileName}」超过 512 KB 限制`);
      }
      totalBytes += byteLen;
      if (totalBytes > MAX_TOTAL_ATTACHMENTS_BYTES) {
        throw new Error("本次附件总大小超过 25 MB 限制");
      }
      preparedFiles.push({ kind: "text", fileName: file.fileName, textContent: file.textContent });
      continue;
    }
    if (file.dataBase64) {
      if (remote) {
        throw new Error(
          `远程主机暂不支持直传二进制附件「${file.fileName}」（图片与文本/代码文件可直接发送），请点「打开原对话」上传`,
        );
      }
      const est = estimateBase64Bytes(file.dataBase64);
      if (est <= 0 || est > MAX_BINARY_UPLOAD_BYTES) {
        throw new Error(`文件「${file.fileName}」大小无效或超过 15 MB 限制`);
      }
      if (totalBytes + est > MAX_TOTAL_ATTACHMENTS_BYTES) {
        throw new Error("本次附件总大小超过 25 MB 限制");
      }
      const buf = Buffer.from(file.dataBase64, "base64");
      if (buf.length > MAX_BINARY_UPLOAD_BYTES) {
        throw new Error(`文件「${file.fileName}」超过 15 MB 限制`);
      }
      totalBytes += buf.length;
      if (totalBytes > MAX_TOTAL_ATTACHMENTS_BYTES) {
        throw new Error("本次附件总大小超过 25 MB 限制");
      }
      preparedFiles.push({
        kind: "binary",
        fileName: file.fileName,
        mimeType: file.mimeType || "application/octet-stream",
        buf,
      });
      continue;
    }
    throw new Error(`附件「${file.fileName}」缺少有效内容`);
  }
  if (totalBytes > MAX_TOTAL_ATTACHMENTS_BYTES) {
    throw new Error("本次附件总大小超过 25 MB 限制");
  }

  return { rawImages, preparedFiles };
}

export async function prepareAttachments(
  { rawImages, preparedFiles }: ReturnType<typeof validateAttachments>, createdFiles: string[],
) {
  const sendImages = rawImages.length
    ? rawImages.map(img => ({ data: img.data, mimeType: img.mimeType }))
    : undefined;

  const sendAttachments: NonNullable<PaseoAgentSendOptions["attachments"]> = [];
  if (preparedFiles.length > 0) {
    const paseoHome = resolvePaseoHome();
    const uploadDir = join(paseoHome, "paseo-watch-uploads");
    let pruned = false;
    for (const item of preparedFiles) {
      if (item.kind === "text") {
        sendAttachments.push({
          type: "text",
          mimeType: "text/plain",
          title: item.fileName,
          text: item.textContent,
        });
        continue;
      }
      if (!pruned) {
        await mkdir(uploadDir, { recursive: true, mode: 0o700 });
        await pruneOldUploads(uploadDir);
        pruned = true;
      }
      const id = randomUUID();
      const safeName = sanitizeUploadFileName(item.fileName);
      const savedPath = join(uploadDir, `${id}-${safeName}`);
      await writeFile(savedPath, item.buf, { mode: 0o600, flag: "wx" });
      createdFiles.push(savedPath);
      sendAttachments.push({
        type: "uploaded_file",
        id,
        fileName: item.fileName,
        mimeType: item.mimeType,
        size: item.buf.length,
        path: savedPath,
      });
    }
  }

  return { images: sendImages, attachments: sendAttachments };
}

async function releaseTimeline(subscription?: { release(): Promise<void> }) {
  if (!subscription) return;
  // Cleanup cannot change a confirmed decision or hold the per-host lease indefinitely.
  try { await deadline(subscription.release(), 2000); } catch { /* The isolated client is disposed next. */ }
}

export class Actions {
  private replyQueues = new Map<string, { tail: Promise<unknown>; count: number }>();
  constructor(
    private store: Store,
    private monitor: Monitor,
    private remoteHosts: RemoteHostWatcher,
    private settings: () => WatchSettings = () => WatchSettingsSchema.parse({}),
  ) {}

  private async target(api: PaseoApi, id: string) {
    const ref = api.agents.ref(id);
    const found = await guardedRead(api, `agent:${id}`, () => ref.refresh());
    if (!found || found.agent.archivedAt || found.agent.background || found.agent.metadata?.[BOT_ROLE] === BOT_TAG) {
      throw new Error("目标对话不存在、已归档或在后台运行");
    }
    return { ref, agent: found.agent };
  }

  async reply(paseo: PaseoApi, input: RpcInput<typeof replyAgentRpc>, sourceAgentId?: string, dispatchId?: string, resolveOwner?: (id: string) => string) {
    const event = input.eventId ? this.store.state.events.find(e => e.id === input.eventId) : undefined;
    const sid = await this.remoteHosts.eventHost(paseo, input.serverId, event);
    const key = this.store.targetKey(sid, input.agentId);
    let queue = this.replyQueues.get(key);
    if (queue && queue.count >= 8) throw new Error("该对话的回复队列已满");
    const previous = queue?.tail;
    if (!queue) { queue = { tail: Promise.resolve(), count: 0 }; this.replyQueues.set(key, queue); }
    const currentQueue = queue;
    currentQueue.count++;
    const run = async () => {
      const target = this.store.getBotTarget(sid, input.agentId);
      if (target?.phase === "stalled" && target.blockedReason?.includes("确认不明")) {
        throw new Error(`前次消息 ${target.messageId ?? target.dispatchId} 确认不明，请先核对原对话，勿重复派发`);
      }
      const messageId = randomUUID();
      return this.remoteHosts.retryBeforeWrite(sid, writing =>
        this.replyNow(paseo, { ...input, serverId: sid }, messageId, writing, sourceAgentId, dispatchId, resolveOwner));
    };
    const result = (previous ? previous.catch(() => {}).then(run) : run()).finally(() => {
      if (--currentQueue.count === 0 && this.replyQueues.get(key) === currentQueue) this.replyQueues.delete(key);
    });
    currentQueue.tail = result;
    return result;
  }

  private async replyNow(paseo: PaseoApi, input: RpcInput<typeof replyAgentRpc>, messageId: string, writing: () => void,
    sourceAgentId?: string, dispatchId?: string, resolveOwner?: (id: string) => string) {
    const event = input.eventId ? this.store.state.events.find(e => e.id === input.eventId) : undefined;
    if (input.eventId) {
      if (!event) throw new Error("指定事件不存在或已清理");
      if (event.agentId !== input.agentId) throw new Error("事件与目标对话不匹配");
    }
    if (input.questionRequestId || input.answers || (event?.category === "question" && event.permission)) {
      return this.answerQuestion(paseo, input, writing);
    }
    const trimmedMessage = input.message.trim();
    const rawImages = input.images ?? [];
    const rawFiles = input.files ?? [];
    if (!trimmedMessage && rawImages.length === 0 && rawFiles.length === 0) {
      throw new Error("请输入回复内容或添加图片/文件");
    }

    const effectiveServerId = await this.remoteHosts.eventHost(paseo, input.serverId, event);
    const resolved = await this.remoteHosts.apiFor(paseo, effectiveServerId);
    const { api, serverId, hostLabel } = resolved;
    const remote = Boolean(serverId);
    const createdFiles: string[] = [];

    try {
      if (!sourceAgentId && input.activeTurnBehavior === "queue") {
        throw new Error("直回支持引导或中断，排队发送需要由观星 Bot 发起");
      }
      if (remote && input.activeTurnBehavior === "queue") {
        throw new Error("远程主机暂不支持排队模式，请改用「插话」或「打断」");
      }

      const checked = validateAttachments(rawImages, rawFiles, remote);
      const { ref, agent } = await this.target(api, input.agentId);
      const { images: sendImages, attachments: sendAttachments } = await prepareAttachments(checked, createdFiles);
      const effectiveText =
        trimmedMessage ||
        (sendImages && sendAttachments.length === 0 ? "请查看图片" : "请查看附件");

      // Snapshot previous Bot target tracking so a failed send leaves tracking unchanged.
      const previousTarget = this.store.getBotTarget(serverId, input.agentId);
      if (sourceAgentId && resolveOwner && resolveOwner(sourceAgentId) !== this.store.state.botAgentId) throw new Error("星台会话已关闭");
      if (sourceAgentId) {
        const phase = agent.pendingPermissions.length > 0 ? "blocked_permission" :
          agent.activeTurn ? input.activeTurnBehavior === "queue" ? "queued" : "running" : "accepted";
        this.store.trackBotTarget({
          serverId, messageId, dispatchId, actionKind: "reply", phase,
          workspaceId: agent.workspaceId, workspaceName: event?.workspaceName ??
            this.monitor.discovery.workspaces.find(ws => !serverId && ws.id === agent.workspaceId)?.name ??
            this.remoteHosts.getWorkspaces().find(ws => ws.serverId === serverId && ws.id === agent.workspaceId)?.name,
          activeTurnId: agent.activeTurn?.turnId,
          startedAt: agent.activeTurn && input.activeTurnBehavior !== "queue" ? new Date().toISOString() : undefined,
          queuedBehindTurn: Boolean(agent.activeTurn && input.activeTurnBehavior === "queue"),
          queuedBehindRunning: Boolean(agent.activeTurn && input.activeTurnBehavior === "queue"),
          queuedIdleSince: undefined,
          pendingPermissionsCount: agent.pendingPermissions.length,
          blockedReason: phase === "blocked_permission" ? "等待权限审批" : undefined,
          initialAttention: agent.attentionTimestamp ?? null,
          hostLabel: hostLabel ?? event?.hostLabel ?? await this.monitor.getLocalHostLabel(paseo),
          agentId: input.agentId,
          agentTitle: event?.agentTitle || readableAgentTitle(agent.title, agent.id, event?.workspaceName ?? null, agent.provider),
        });
        this.store.updateTarget(serverId, input.agentId, {}, paseo);
      } else {
        this.store.untrackBotTarget(serverId, input.agentId);
      }
      const trackedAfterSend = this.store.getBotTarget(serverId, input.agentId);

      const effectiveSource = sourceAgentId ? (resolveOwner?.(sourceAgentId) ?? sourceAgentId) : undefined;
      try {
        // Cross-host send doesn't pass local sourceAgentId if target is on a remote host (daemon validates sourceAgentId locally).
        await deadline(ref.send(effectiveText, {
          messageId,
          sourceAgentId: remote ? undefined : effectiveSource,
          activeTurnBehavior: input.activeTurnBehavior,
          ...(sendImages ? { images: sendImages } : {}),
          ...(sendAttachments.length > 0 ? { attachments: sendAttachments } : {}),
        }), DISPATCH_SEND_MS);
      } catch (sendErr) {
        const failed = this.store.getBotTarget(serverId, input.agentId);
        if (serverId && sendFailureKind(sendErr) === "not-sent") {
          if (failed?.dispatchId === trackedAfterSend?.dispatchId) this.store.restoreBotTarget(serverId, input.agentId, previousTarget);
          this.remoteHosts.reportFailure(serverId, sendErr, paseo);
          throw sendErr;
        }
        writing();
        const uncertain = new HostReadError(sendErr).kind !== "other";
        if (uncertain) {
          this.remoteHosts.reportFailure(serverId, sendErr, paseo);
          if (failed?.dispatchId === trackedAfterSend?.dispatchId && failed) {
            this.store.updateTarget(serverId, input.agentId, { phase: "stalled", blockedReason: "消息确认不明，请核对原对话，勿重复派发" }, paseo);
          } else if (!sourceAgentId) this.store.trackBotTarget({ serverId, hostLabel, agentId: input.agentId,
            agentTitle: agent.title || input.agentId, messageId, dispatchId, notifyBot: false, actionKind: "reply", phase: "stalled", blockedReason: "消息确认不明，请核对原对话，勿重复派发" });
          throw Object.assign(new Error(`消息确认不明（${messageId}），请核对原对话，勿重复派发`), { code: "ACK_UNCERTAIN" });
        }
        const adopt = <T extends NonNullable<typeof previousTarget>>(target: T): T => {
          if (!resolveOwner || !target.ownerBotId) return target;
          const owner = resolveOwner(target.ownerBotId);
          if (owner === target.ownerBotId) return target;
          return {
            ...target,
            ownerBotId: owner,
            ...(target.delegatedAction ? { delegatedParentId: target.delegatedParentId ?? target.ownerBotId } : {}),
          };
        };
        if (trackedAfterSend) this.store.rememberFinished({
          ...adopt(failed && failed.dispatchId === trackedAfterSend.dispatchId ? failed : trackedAfterSend),
          pendingDispatchAlert: Boolean(sourceAgentId),
        }, "failed", String(sendErr));
        if (this.store.getBotTarget(serverId, input.agentId)?.dispatchId === trackedAfterSend?.dispatchId) {
          this.store.restoreBotTarget(serverId, input.agentId, previousTarget ? adopt(previousTarget) : undefined);
        }
        throw sendErr;
      }

      writing();
      return event && !event.permission ? this.store.mark(event.id, true, "已发送回复") : event;
    } catch (err) {
      if ((err as { code?: string })?.code !== "ACK_UNCERTAIN") {
        for (const filePath of createdFiles) await rm(filePath, { force: true });
      }
      throw err;
    } finally {
      await resolved.release();
    }
  }

  private async answerQuestion(paseo: PaseoApi, input: RpcInput<typeof replyAgentRpc>, writing: () => void) {
    const event = input.eventId ? this.store.state.events.find(e => e.id === input.eventId) : undefined;
    const requestId = input.questionRequestId ?? (event?.category === "question" ? event.permission?.requestId : undefined);
    if (!requestId) throw new Error("请指定 questionRequestId 或提问 eventId");
    if (event && (event.agentId !== input.agentId || event.permission?.requestId !== requestId)) throw new Error("事件与提问请求不匹配");
    if (input.images?.length || input.files?.length) throw new Error("提问回答暂不支持附件，请输入文字答案");
    const sid = await this.remoteHosts.eventHost(paseo, input.serverId, event);
    const card = event ?? this.monitor.permission(input.agentId, requestId, sid);
    if (card?.handled || card?.permission?.resolved || this.store.requestClosed(sid, input.agentId, requestId))
      throw new Error("提问已回答或已失效，请刷新后确认");
    const resolved = await this.remoteHosts.apiFor(paseo, sid);
    let subscription: { release(): Promise<void> } | undefined;
    try {
      const { ref, agent } = await this.target(resolved.api, input.agentId);
      const pending = (ref.pendingPermissions ?? agent.pendingPermissions).find(p => p.id === requestId);
      if (!pending || agent.status === "closed") {
        if (card) this.store.mark(card.id, true, "问题已处理", undefined, true);
        throw new Error("提问已回答或已失效，请刷新后确认");
      }
      if (!isQuestionRequest(pending)) throw new Error("目标不是提问请求，不能通过回答路径审批权限");
      const questions = extractQuestions(pending);
      const byId = mapQuestionAnswers(questions, input.answers, input.message);
      if (resolved.serverId) {
        const sub = ref.timeline.subscribe(({ event: update }) => {
          if (subscription && update.type === "permission_resolved" && update.requestId === requestId) {
            this.monitor.noteResolution(resolved.serverId, input.agentId, requestId, update.resolution.behavior);
          }
        });
        subscription = sub;
        await deadline(sub.ready, 5000);
      }
      // Refresh after asynchronous preparation; a stale card must never answer a changed live request.
      const fresh = await guardedRead(resolved.api, `question:${input.agentId}`, () => ref.refresh());
      const live = fresh?.agent.pendingPermissions.find(p => p.id === requestId);
      if (!live || fresh?.agent.status === "closed" || fresh?.agent.archivedAt || !isQuestionRequest(live) ||
          (card && this.store.state.events.find(e => e.id === card.id)?.handled !== false) ||
          JSON.stringify(extractQuestions(live)) !== JSON.stringify(questions)) {
        throw new Error("提问已变更或已处理，请刷新后重新回答");
      }
      const answers = providerAnswers(agent.provider, live, questions, byId);
      writing();
      const decision = await this.monitor.awaitResolution(input.agentId, requestId, () =>
        ref.respondToPermission({ requestId, response: { behavior: "allow", updatedInput: { answers } } }), resolved.serverId);
      const cards = this.store.state.events.filter(e => this.store.hostId(e.serverId) === this.store.hostId(resolved.serverId) &&
        e.agentId === input.agentId && e.permission?.requestId === requestId);
      for (const card of cards) this.store.mark(card.id, true, decision === "allow" ? "已回答问题" : "问题已取消", decision);
      this.store.observeTarget(paseo, resolved.serverId, { ...fresh!.agent,
        pendingPermissions: fresh!.agent.pendingPermissions.filter(p => p.id !== requestId) });
      if (decision !== "allow") throw new Error("问题已由其他客户端取消");
      return this.monitor.permission(input.agentId, requestId, resolved.serverId);
    } finally {
      const closing = subscription;
      subscription = undefined;
      await releaseTimeline(closing);
      await resolved.release();
    }
  }

  async resolve(paseo: PaseoApi, input: RpcInput<typeof resolvePermissionRpc> & { reason?: string }, fromBot = false, dispatchId?: string) {
    let event = input.eventId ? this.store.state.events.find(e => e.id === input.eventId) : undefined;
    if (input.eventId) {
      if (!event) throw new Error("指定权限事件不存在或已清理");
      if (event.agentId !== input.agentId) throw new Error("事件与目标对话不匹配");
      if (event.permission?.requestId !== input.requestId) {
        throw new Error("事件与权限请求不匹配");
      }
    } else {
      const requestedServer = await this.remoteHosts.normalizeHost(paseo, input.serverId);
      event = this.monitor.permission(input.agentId, input.requestId, requestedServer);
    }

    const effectiveServerId = await this.remoteHosts.eventHost(paseo, input.serverId, event);
    if (event?.permission?.resolved) {
      if (fromBot && !this.settings().botCanResolvePermissions) throw new Error("该权限请求已经处理，无需再提交审批提案");
      if (event.permission.decision === input.decision) return event;
      throw new Error("权限请求已处理");
    }
    if (event?.handled || this.store.requestClosed(effectiveServerId, input.agentId, input.requestId)) throw new Error("该权限请求已处理");
    if (fromBot && !this.settings().botCanResolvePermissions && event) {
      return this.store.proposePermission(event.id, input.decision, input.reason, dispatchId);
    }

    const resolved = await this.remoteHosts.apiFor(paseo, effectiveServerId);
    const { api, serverId } = resolved;
    let previousTarget: ReturnType<Store["getBotTarget"]>;
    let createdTracker: ReturnType<Store["getBotTarget"]>;
    let subscription: { release(): Promise<void> } | undefined;
    try {
      const { ref, agent } = await this.target(api, input.agentId);
      const pending = (ref.pendingPermissions ?? agent.pendingPermissions).find(p => p.id === input.requestId);
      if (!pending || agent.status === "closed") {
        if (event) this.store.mark(event.id, true, "权限已处理", undefined, true);
        throw new Error("权限请求已失效");
      }
      if (isQuestionRequest(pending)) throw new Error("这是提问请求，请填写答案后提交回答");
      const propose = () => {
        // A live request can precede its monitor hook or have notifications disabled.
        const id = event?.id ?? this.monitor.permission(input.agentId, input.requestId, serverId)?.id ??
          this.store.add({ serverId, hostLabel: resolved.hostLabel, agentId: input.agentId, agentTitle: agent.title || input.agentId,
            workspaceId: agent.workspaceId ?? null, workspaceName: null, provider: agent.provider, category: "permission",
            summary: pending.title || pending.description || pending.name, detail: pending.description,
            permission: { requestId: pending.id, title: pending.title, description: pending.description,
              toolName: pending.name, kind: pending.kind, resolved: false } }, this.settings().maxEvents);
        return this.store.proposePermission(id, input.decision, input.reason, dispatchId);
      };
      if (fromBot && !this.settings().botCanResolvePermissions) return propose();
      if (serverId) {
        // The SDK send only acknowledges a frame. Listen before sending to confirm the daemon decision.
        const sub = ref.timeline.subscribe(({ event: update }) => {
          if (subscription && update.type === "permission_resolved" && update.requestId === input.requestId) {
            this.monitor.noteResolution(serverId, input.agentId, input.requestId, update.resolution.behavior);
          }
        });
        subscription = sub;
        await deadline(sub.ready, 5000);
        const fresh = await guardedRead(api, `permission:${input.agentId}`, () => ref.refresh());
        const live = fresh?.agent.pendingPermissions.find(p => p.id === input.requestId);
        if (!live || fresh?.agent.archivedAt || fresh?.agent.status === "closed" || isQuestionRequest(live) ||
            live.name !== pending.name || JSON.stringify(live.input) !== JSON.stringify(pending.input) ||
            (event && this.store.state.events.find(e => e.id === event!.id)?.handled !== false)) {
          throw new Error("权限请求已变更或已处理，请刷新后确认");
        }
      }
      // Re-read after all asynchronous preparation, immediately before the only permission write.
      if (fromBot && !this.settings().botCanResolvePermissions) return propose();

      if (fromBot) {
        previousTarget = this.store.getBotTarget(serverId, input.agentId);
        this.store.trackBotTarget({ serverId, hostLabel: resolved.hostLabel, agentId: input.agentId, dispatchId,
          actionKind: "permission", phase: "blocked_permission", blockedReason: "等待权限审批回执",
          workspaceId: agent.workspaceId ?? event?.workspaceId ?? previousTarget?.workspaceId,
          workspaceName: event?.workspaceName ?? previousTarget?.workspaceName,
          pendingPermissionsCount: agent.pendingPermissions.length, activeTurnId: agent.activeTurn?.turnId,
          agentTitle: agent.title || input.agentId, initialAttention: agent.attentionTimestamp ?? null,
          approvalTurnId: agent.activeTurn?.turnId ?? previousTarget?.approvalTurnId, messageId: previousTarget?.messageId,
          delegatedAction: previousTarget?.ownerBotId === this.store.state.botAgentId ? previousTarget?.delegatedAction : undefined });
        createdTracker = this.store.getBotTarget(serverId, input.agentId);
      }
      const decision = await this.monitor.awaitResolution(input.agentId, input.requestId, () =>
        ref.respondToPermission({ requestId: input.requestId, response: { behavior: input.decision } }), serverId);
      const card = event ?? this.monitor.permission(input.agentId, input.requestId, serverId);
      if (card) this.store.mark(card.id, true, decision === "allow" ? "权限已批准" : "权限已拒绝", decision);
      if (serverId) this.store.observeTarget(paseo, serverId, { ...agent,
        pendingPermissions: agent.pendingPermissions.filter(p => p.id !== input.requestId) });
      if (decision !== input.decision) throw new Error("权限已由其他客户端处理，实际决定为 " + decision);
      return this.monitor.permission(input.agentId, input.requestId, serverId);
    } catch (err) {
      if (createdTracker && createdTracker === this.store.getBotTarget(serverId, input.agentId)) {
        if (new HostReadError(err).kind !== "other") this.store.updateTarget(serverId, input.agentId,
          { phase: "stalled", blockedReason: "权限处理确认不明，请核对原对话" }, paseo);
        else this.store.restoreBotTarget(serverId, input.agentId, previousTarget);
      }
      this.remoteHosts.reportFailure(serverId, err, paseo);
      throw err;
    } finally {
      const closing = subscription;
      subscription = undefined;
      await releaseTimeline(closing);
      await resolved.release();
    }
  }
}
