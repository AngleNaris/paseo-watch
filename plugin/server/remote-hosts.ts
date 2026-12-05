import type { PaseoApi } from "@getpaseo/client";
import type { ActiveAgentSummary, AttentionCategory, WatchSettings } from "../shared/contracts";
import { BOT_ROLE, BOT_TAG, extractTimelineReply, readableAgentTitle, workspaceDisplayName } from "./monitor";
import { runningConversationIds } from "./activity";
import { Store, errorText, type HostLiveSnapshot } from "./store";
import { HostDiscovery, HostReadError, readWithTimeout } from "./discovery";

export interface WatchHost {
  isLocal: boolean;
  serverId: string | null;
  label: string;
  enabled: boolean;
  status: string;
  lastOnlineAt?: string | null;
}

interface TrackedRemoteAgent {
  status: string;
  activeTurnId: string | null;
  attentionTimestamp: string | null;
  requiresAttention: boolean;
  permissionIds: Set<string>;
}

export type BotForwardCallback = (
  localPaseo: PaseoApi,
  payload: {
    serverId: string | null;
    hostLabel: string | null;
    agentId: string;
    agentTitle: string;
    category: AttentionCategory;
    summary: string;
    detail?: string;
    forwardKey: string;
  },
) => Promise<void>;

const QUESTION_RE =
  /[?？][\s*_"”’）)]*$|请(?:你|您)?(?:选择|确认|决定)|等(?:你|您)确认|(?:please (?:choose|confirm|decide)|let me know (?:if|which))/i;

interface CachedRemoteClient {
  api: PaseoApi;
  origin: PaseoApi;
  signal?: AbortSignal;
}

export class RemoteHostWatcher {
  private directory: WatchHost[] = [];
  private discoveries = new Map<string, HostDiscovery>();
  private clients = new Map<string, CachedRemoteClient>();
  private remoteHostLabels = new Map<string, { label: string; expires: number }>();
  private workspaceNames = new Map<string, { name: string; expires: number }>();
  private agentStates = new Map<string, TrackedRemoteAgent>();
  private samples = new Map<string, { agents: ActiveAgentSummary[]; snapshot: HostLiveSnapshot }>();
  private retries = new Map<string, { failures: number; nextRetryAtMs: number }>();
  private seededHosts = new Set<string>();

  private inFlightSync: Promise<void> | null = null;
  private resyncRequested = false;
  private syncGen = 0;
  private lastSyncedAtMs = 0;
  private lastLoggedSummary = "";

  constructor(
    private store: Store,
    private settings: () => WatchSettings,
    private onBotForward: BotForwardCallback,
  ) {}

  getHosts() {
    const counts = this.store.counts().hosts ?? [];
    return this.directory.map(host => ({ ...host,
      ...(host.enabled && (host.status === "online" || host.status === "connecting") ? counts.find(c => c.serverId === host.serverId) : undefined) ??
        { running: 0, totalActive: 0, permission: 0, failed: 0 },
    }));
  }
  get discoveryCold() { return !this.directory.length || [...this.discoveries.values()].some(d => d.cold); }
  getWorkspaces() { return [...this.discoveries.values()].flatMap(d => d.workspaces); }
  getAgents(includeRecent = true) {
    return [...this.discoveries.entries()].flatMap(([sid, d]) =>
      d.agents(sid, this.directory.find(h => h.serverId === sid)?.label ?? sid, includeRecent, this.settings().includeSubagents));
  }

  async normalizeHost(paseo: PaseoApi, id?: string | null) {
    if (id?.trim() && !this.store.localServerId) {
      const dir = await paseo.hosts.list();
      this.store.rememberSelf(dir.self.serverId);
    }
    return this.store.hostId(id);
  }

  async eventHost(paseo: PaseoApi, id: string | null | undefined, event?: { serverId?: string | null }) {
    if (!event) return this.normalizeHost(paseo, id);
    const target = await this.normalizeHost(paseo, event.serverId);
    if (id !== undefined && await this.normalizeHost(paseo, id) !== target) {
      throw new Error("事件与目标主机不匹配");
    }
    return target;
  }

  isSnapshotFresh(maxAgeMs = 15_000): boolean {
    return !this.discoveryCold && this.lastSyncedAtMs > 0 && Date.now() - this.lastSyncedAtMs <= maxAgeMs;
  }

  markSnapshotStale(): void {
    this.lastSyncedAtMs = 0;
  }

  invalidateOrigin(origin: PaseoApi): void {
    this.syncGen++;
    for (const [sid, entry] of this.clients.entries()) {
      if (entry.origin === origin || entry.signal?.aborted) {
        this.dropClient(sid);
        this.retries.delete(sid);
      }
    }
  }

  private purgeHostCaches(serverId: string): void {
    this.samples.delete(serverId);
    this.retries.delete(serverId);
    this.discoveries.delete(serverId);
    this.remoteHostLabels.delete(serverId);
    this.seededHosts.delete(serverId);
    const prefix = `${serverId}:`;
    for (const key of Array.from(this.agentStates.keys())) {
      if (key.startsWith(prefix)) this.agentStates.delete(key);
    }
    for (const key of Array.from(this.workspaceNames.keys())) {
      if (key.startsWith(prefix)) this.workspaceNames.delete(key);
    }
  }

  /**
   * Always derives an isolated remote client owned by the caller's PaseoApi so user/bot write
   * operations can never be cancelled by an unrelated background subscription disconnecting.
   */
  async apiFor(
    localPaseo: PaseoApi,
    serverId?: string | null,
  ): Promise<{ api: PaseoApi; serverId: string | null; hostLabel: string | null; release: () => Promise<void> }> {
    serverId = this.store.hostId(serverId);
    const dir = serverId ? await localPaseo.hosts.list() : null;
    this.store.rememberSelf(dir?.self.serverId);
    serverId = this.store.hostId(serverId);
    if (!serverId || !dir) {
      return { api: localPaseo, serverId: null, hostLabel: null, release: async () => {} };
    }
    const match = dir.hosts.find((h) => h.serverId === serverId && h.enabled && h.status === "online");
    if (!match) {
      throw new Error(`远程主机 ${serverId} 当前离线或不可用`);
    }
    const api = await localPaseo.hosts.client(serverId);
    const label = match.label?.trim() || this.remoteHostLabels.get(serverId)?.label || serverId;
    return {
      api,
      serverId,
      hostLabel: label,
      release: async () => {
        await api.dispose().catch(() => {});
      },
    };
  }

  private async workspaceName(api: PaseoApi, serverId: string, workspaceId: string | null): Promise<string | null> {
    if (!workspaceId) return null;
    const key = `${serverId}:${workspaceId}`;
    const hit = this.workspaceNames.get(key);
    if (hit && hit.expires > Date.now()) return hit.name;
    const ws = await api.workspaces.ref(workspaceId).refresh().catch(() => null);
    const label = workspaceDisplayName(ws);
    if (label) {
      this.workspaceNames.set(key, { name: label, expires: Date.now() + 60_000 });
      return label;
    }
    return null;
  }

  getCachedRemoteActiveAgents(): ActiveAgentSummary[] {
    return [...this.samples.values()].flatMap(sample => sample.agents);
  }

  private async resolveHostLabel(serverId: string, directoryLabel: string | null | undefined, remoteApi: PaseoApi): Promise<string> {
    const trimmedDir = directoryLabel?.trim();
    if (trimmedDir) return trimmedDir;
    const cached = this.remoteHostLabels.get(serverId);
    if (cached && cached.expires > Date.now()) return cached.label;
    try {
      const remoteDir = await readWithTimeout(remoteApi.hosts.list());
      const selfMeta = remoteDir.self as { label?: string | null; hostname?: string | null };
      const resolved = selfMeta.label?.trim() || selfMeta.hostname?.trim() || "";
      if (resolved) {
        this.remoteHostLabels.set(serverId, { label: resolved, expires: Date.now() + 300_000 });
        return resolved;
      }
    } catch (cause) {
      const error = new HostReadError(cause);
      if (error.kind !== "other") throw error;
      // Ignore remote host metadata lookup error; fall back to serverId.
    }
    this.remoteHostLabels.set(serverId, { label: serverId, expires: Date.now() + 60_000 });
    return serverId;
  }

  syncAll(
    localPaseo: PaseoApi,
    signal?: AbortSignal,
    options?: { cacheClients?: boolean; queueIfBusy?: boolean; refreshDiscovery?: boolean },
  ): Promise<void> {
    if (signal?.aborted) return Promise.resolve();
    if (this.inFlightSync) {
      if (options?.queueIfBusy) this.resyncRequested = true;
      return this.inFlightSync;
    }
    const cacheClients = options?.cacheClients !== false;
    const run = this.runSyncPass(localPaseo, signal, cacheClients, options?.refreshDiscovery).finally(() => {
      if (this.inFlightSync === run) {
        this.inFlightSync = null;
      }
      if (this.resyncRequested && !signal?.aborted) {
        this.resyncRequested = false;
        void this.syncAll(localPaseo, signal, { cacheClients });
      }
    });
    this.inFlightSync = run;
    return run;
  }

  private async runSyncPass(
    localPaseo: PaseoApi,
    signal: AbortSignal | undefined,
    cacheClients: boolean,
    refreshDiscovery = false,
  ): Promise<void> {
    const myGen = ++this.syncGen;
    const isStale = () => Boolean(signal?.aborted || myGen !== this.syncGen);

    let dir;
    try {
      dir = await readWithTimeout(localPaseo.hosts.list());
      this.store.rememberSelf(dir.self.serverId);
    } catch (err) {
      if (!isStale()) {
        console.warn("[paseo-watch] hosts.list failed:", errorText(err));
      }
      return;
    }
    if (isStale()) return;

    this.directory = [{ isLocal: true, serverId: dir.self.serverId, label: dir.self.label, enabled: true, status: "online" },
      ...dir.hosts.filter(h => !h.serverId || this.store.hostId(h.serverId)).map(h => ({ isLocal: false,
        serverId: h.serverId, label: h.label || h.serverId || h.registrationId, enabled: h.enabled,
        status: h.status, lastOnlineAt: h.lastOnlineAt }))];
    const retained = new Set(dir.hosts.filter(h => h.enabled && (h.status === "online" || h.status === "connecting"))
      .map(h => h.serverId));
    for (const sid of new Set([...this.clients.keys(), ...this.samples.keys(), ...this.discoveries.keys(), ...this.retries.keys()])) {
      if (!retained.has(sid)) {
        this.dropClient(sid);
        this.purgeHostCaches(sid);
      }
    }
    for (const target of Object.values(this.store.state.botTargets)) {
      const sid = this.store.hostId(target.serverId);
      if (sid && !retained.has(sid)) this.store.stallTarget(sid, target.agentId, localPaseo, true);
    }

    for (const host of dir.hosts) {
      if (isStale()) return;
      const sid = host.serverId;
      if (!sid || !this.store.hostId(sid) || !host.enabled || host.status !== "online") continue;
      if (this.clients.get(sid)?.signal?.aborted) {
        this.dropClient(sid);
        this.retries.delete(sid);
      }
      if (!refreshDiscovery && Date.now() < (this.retries.get(sid)?.nextRetryAtMs ?? 0)) continue;
      const sample = await this.readOnlineHost(localPaseo, sid, host.label,
        signal, cacheClients, refreshDiscovery, isStale);
      if (isStale()) return;
      if (sample) {
        this.samples.set(sid, sample);
        this.retries.delete(sid);
      }
    }
    if (isStale()) return;

    const hostSnapshots = [...this.samples.values()].map(s => s.snapshot);
    this.store.setRemoteHostSnapshots(hostSnapshots);
    this.lastSyncedAtMs = this.retries.size || dir.hosts.some(h => h.enabled && h.status === "connecting") ? 0 : Date.now();
    const summary = hostSnapshots.map(h => `${h.hostLabel}(${h.totalActive} active, ${h.running} running)`).join(", ");
    if (summary !== this.lastLoggedSummary) {
      this.lastLoggedSummary = summary;
      console.log(`[paseo-watch] remote hosts synced: ${summary || "none"}`);
    }
  }

  private dropClient(sid: string) {
    const entry = this.clients.get(sid);
    if (!entry) return;
    this.clients.delete(sid);
    void entry.api.dispose().catch(() => {});
  }

  private deferHost(sid: string, error: unknown) {
    const failures = (this.retries.get(sid)?.failures ?? 0) + 1;
    const delay = 15_000 * 2 ** Math.min(failures - 1, 2);
    this.retries.set(sid, { failures, nextRetryAtMs: Date.now() + delay });
    console.warn("[paseo-watch] remote sync deferred:", sid, errorText(error));
  }

  private async readOnlineHost(localPaseo: PaseoApi, sid: string, directoryLabel: string | null | undefined,
    signal: AbortSignal | undefined, cacheClients: boolean, refreshDiscovery: boolean, isStale: () => boolean) {
    let api = this.clients.get(sid)?.api;
    let canReopen = Boolean(api);
    while (!isStale()) {
      let ephemeral: PaseoApi | undefined;
      if (!api) {
        try { api = await localPaseo.hosts.client(sid); }
        catch (error) {
          if (!isStale()) this.deferHost(sid, error);
          return null;
        }
        if (isStale()) {
          await api.dispose().catch(() => {});
          return null;
        }
        if (cacheClients) this.clients.set(sid, { api, origin: localPaseo, signal });
        else ephemeral = api;
      }
      try {
        const label = await this.resolveHostLabel(sid, directoryLabel, api);
        return await this.syncHost(localPaseo, sid, label, api, isStale, refreshDiscovery);
      } catch (error) {
        if (!(error instanceof HostReadError)) throw error;
        if (isStale()) return null;
        if (error.kind === "closed") {
          if (this.clients.get(sid)?.api === api) this.dropClient(sid);
          if (canReopen) {
            canReopen = false;
            api = undefined;
            continue;
          }
        }
        this.deferHost(sid, error);
        return null;
      } finally {
        await ephemeral?.dispose().catch(() => {});
      }
    }
    return null;
  }

  private async syncHost(
    localPaseo: PaseoApi,
    serverId: string,
    hostLabel: string,
    remoteApi: PaseoApi,
    isStale: () => boolean,
    refreshDiscovery = false,
  ): Promise<{ agents: ActiveAgentSummary[]; snapshot: HostLiveSnapshot } | null> {
    const settings = this.settings();
    const entries: Awaited<ReturnType<PaseoApi["agents"]["list"]>>["entries"][number]["agent"][] = [];
    try {
      let cursor: string | undefined;
      do {
        if (isStale()) return null;
        const page = await readWithTimeout(remoteApi.agents.list({ scope: "active", page: { limit: 200, cursor } }), 10000);
        for (const item of page.entries) {
          entries.push(item.agent);
        }
        cursor = page.pageInfo.hasMore ? page.pageInfo.nextCursor ?? undefined : undefined;
      } while (cursor);
    } catch (err) {
      throw new HostReadError(err);
    }
    if (isStale()) return null;

    const discovery = this.discoveries.get(serverId) ?? new HostDiscovery(this.store);
    this.discoveries.set(serverId, discovery);
    await discovery.refresh(remoteApi, serverId, hostLabel, entries, refreshDiscovery, 8000);
    if (isStale()) return null;
    for (const ws of discovery.workspaces) this.workspaceNames.set(`${serverId}:${ws.id}`, { name: ws.name, expires: Date.now() + 60_000 });
    for (const target of Object.values(this.store.state.botTargets)) {
      if (this.store.hostId(target.serverId) !== serverId) continue;
      const agent = entries.find(a => a.id === target.agentId);
      if (agent) this.store.observeTarget(localPaseo, serverId, agent);
      else this.store.stallTarget(serverId, target.agentId, localPaseo);
    }

    const firstSeed = !this.seededHosts.has(serverId);
    const runningIds = runningConversationIds(entries, serverId);
    const liveIds = new Set<string>();
    const activeSummaries: ActiveAgentSummary[] = [];
    let liveActiveCount = 0;
    let runningCount = 0;
    let livePermission = 0;
    let liveFailed = 0;

    for (const agent of entries) {
      if (isStale()) return null;
      const target = this.store.getBotTarget(serverId, agent.id);
      if (
        agent.archivedAt ||
        agent.background ||
        agent.metadata?.[BOT_ROLE] === BOT_TAG ||
        (!target && !settings.includeSubagents && agent.labels?.["paseo.parent-agent-id"])
      ) {
        continue;
      }
      liveIds.add(agent.id);
      const key = `${serverId}:${agent.id}`;
      const prev = this.agentStates.get(key);
      const activeTurnId = agent.activeTurn?.turnId ?? null;
      // Bot dispatch and turn notifications follow this agent's own foreground turn.
      const running = Boolean(agent.activeTurn) || agent.status === "running";
      const conversationRunning = runningIds.has(agent.id);
      const currentPermIds = new Set(agent.pendingPermissions.map((p) => p.id));
      const attnTs = (agent as { attentionTimestamp?: string | null }).attentionTimestamp ?? null;
      const reqAttn = (agent as { requiresAttention?: boolean }).requiresAttention === true;
      const attnReason = (agent as { attentionReason?: string | null }).attentionReason ?? null;
      if (agent.status !== "closed") liveActiveCount++;
      if (conversationRunning) runningCount++;
      livePermission += agent.pendingPermissions.length;
      if (!running && (agent.status === "error" || attnReason === "error" || Boolean(agent.lastError))) {
        liveFailed++;
      }

      // 1. New pending permissions (always capture even on first seed!)
      if (settings.notifyOnPermission || target) {
        for (const perm of agent.pendingPermissions) {
          if (isStale()) return null;
          const exists = this.store.state.events.some(
            (e) =>
              this.store.hostId(e.serverId) === serverId &&
              e.agentId === agent.id &&
              e.permission?.requestId === perm.id,
          );
          if (!exists) {
            const wsName = await this.workspaceName(remoteApi, serverId, agent.workspaceId ?? null);
            if (isStale()) return null;
            const title = readableAgentTitle(agent.title, agent.id, wsName, agent.provider);
            const summary = perm.title || perm.description || perm.name;
            this.store.add(
              {
                serverId,
                hostLabel,
                agentId: agent.id,
                agentTitle: title,
                workspaceId: agent.workspaceId ?? null,
                workspaceName: wsName,
                provider: agent.provider,
                category: "permission",
                summary,
                detail: perm.description,
                permission: {
                  requestId: perm.id,
                  title: perm.title,
                  description: perm.description,
                  toolName: perm.name,
                  kind: perm.kind,
                  resolved: false,
                },
              },
              settings.maxEvents,
            );
            await this.onBotForward(localPaseo, {
              serverId,
              hostLabel,
              agentId: agent.id,
              agentTitle: title,
              category: "permission",
              summary,
              detail: perm.description,
              forwardKey: `perm:${perm.id}`,
            });
          }
        }
      }

      // 2. If running now -> auto-clear older waiting/completed cards & update Bot target turn state
      if (running) {
        this.store.resolveAgentEvents(agent.id, ["completed", "question", "failed"], "远程对话正在运行", serverId);
        if (!prev || prev.activeTurnId !== activeTurnId) {
          // observeTarget above owns dispatch turn identity and queue handling.
        }
      }

      // 3. Detect newly finished / failed / attention-requiring turns (and seed active error/recent attention on firstSeed)
      const isFailed = agent.status === "error" || attnReason === "error" || Boolean(agent.lastError);
      const transitionedFromRunning = Boolean(prev && (prev.status === "running" || prev.activeTurnId) && !running);
      const newAttention = Boolean(
        !firstSeed &&
        !running &&
        reqAttn &&
        attnTs &&
        attnTs !== prev?.attentionTimestamp,
      );
      const alreadyTrackedTurn = Boolean(
        attnTs &&
        this.store.state.events.some(
          (e) =>
            this.store.hostId(e.serverId) === serverId &&
            e.agentId === agent.id &&
            e.turnId === attnTs,
        ),
      );
      const recentWindowMs = Math.max(settings.completedAutoArchiveMinutes || 60, 60) * 60_000;
      const attnAgeMs = attnTs ? Date.now() - Date.parse(attnTs) : Number.POSITIVE_INFINITY;
      const seedInitialAttention = Boolean(
        firstSeed &&
        !running &&
        !alreadyTrackedTurn &&
        (isFailed || (reqAttn && Number.isFinite(attnAgeMs) && attnAgeMs >= 0 && attnAgeMs <= recentWindowMs)),
      );

      const trackedCompletion = Boolean(target && !running && target.initialAttention !== undefined &&
        attnTs && attnTs !== target.initialAttention && (attnReason === "finished" || (!attnReason && reqAttn) || isFailed));
      const readTurn = async () => {
        const timeline = await remoteApi.agents.ref(agent.id).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true })
          .catch(() => null);
        const rows = timeline?.entries ?? [];
        const lastTurnId = rows.at(-1)?.turnId ?? null;
        return { lastTurnId, rows: lastTurnId ? rows.filter(row => row.turnId === lastTurnId) : rows };
      };
      // A short turn may start, finish and be marked read between two snapshots.
      // Match its actual message/turn identity before forwarding an already-read answer.
      const tail = target && (target.messageId || target.approvalTurnId) && !running && !currentPermIds.size &&
        !transitionedFromRunning && !trackedCompletion ? await readTurn() : null;
      if (isStale()) return null;
      const matchedTurn = Boolean(tail && target && tail.rows.some(row => row.item.type === "assistant_message" || row.item.type === "error") &&
        ((target.approvalTurnId && target.approvalTurnId === tail.lastTurnId) ||
          (target.messageId && tail.rows.some(({ item }) => item.type === "user_message" &&
            (item.clientMessageId === target.messageId || item.messageId === target.messageId)))));
      const forwardTurn = !target?.queuedBehindTurn && (transitionedFromRunning || trackedCompletion ||
        matchedTurn || (newAttention && target?.initialAttention === undefined));
      if (target && forwardTurn) this.store.updateTarget(serverId, agent.id, { phase: isFailed ? "failed" : "completed", blockedReason: undefined });
      if (transitionedFromRunning || newAttention || seedInitialAttention || trackedCompletion || matchedTurn) {
        const wsName = await this.workspaceName(remoteApi, serverId, agent.workspaceId ?? null);
        if (isStale()) return null;
        const title = readableAgentTitle(agent.title, agent.id, wsName, agent.provider);
        this.store.resolveAgentEvents(agent.id, ["completed", "question", "failed"], "已被新回合替代", serverId);

        if (isFailed) {
          const errMsg = typeof agent.lastError === "string" && agent.lastError.trim() ? agent.lastError : "远程对话执行出错";
          if (settings.notifyOnFailed) {
            this.store.add(
              {
                serverId,
                hostLabel,
                agentId: agent.id,
                agentTitle: title,
                workspaceId: agent.workspaceId ?? null,
                workspaceName: wsName,
                provider: agent.provider,
                turnId: prev?.activeTurnId ?? attnTs,
                category: "failed",
                summary: errMsg,
                detail: errMsg,
              },
              settings.maxEvents,
            );
          }
          if (forwardTurn && !isStale()) {
            await this.onBotForward(localPaseo, {
              serverId,
              hostLabel,
              agentId: agent.id,
              agentTitle: title,
              category: "failed",
              summary: errMsg,
              detail: errMsg,
              forwardKey: `turn:${prev?.activeTurnId ?? attnTs ?? Date.now()}`,
            });
          }
        } else {
          const { rows: turnRows, lastTurnId } = tail ?? await readTurn();
          if (isStale()) return null;
          const { text: fullText, askedUser: ask } = extractTimelineReply(turnRows);
          const lastLine = fullText.split(/\n/).filter(Boolean).pop() ?? "";
          const isQuestion = ask || QUESTION_RE.test(lastLine);
          const category: AttentionCategory = isQuestion ? "question" : "completed";
          const summary = fullText.slice(0, 600) || (isQuestion ? "等待你的答复" : "回合已完成");
          const detail = fullText.slice(0, 48000) || undefined;

          if (isQuestion ? settings.notifyOnQuestion : settings.notifyOnCompleted) {
            this.store.add(
              {
                serverId,
                hostLabel,
                agentId: agent.id,
                agentTitle: title,
                workspaceId: agent.workspaceId ?? null,
                workspaceName: wsName,
                provider: agent.provider,
                turnId: attnTs ?? lastTurnId,
                category,
                summary,
                detail,
              },
              settings.maxEvents,
            );
          }
          if (forwardTurn && !isStale()) {
            await this.onBotForward(localPaseo, {
              serverId,
              hostLabel,
              agentId: agent.id,
              agentTitle: title,
              category,
              summary,
              detail,
              forwardKey: `turn:${lastTurnId ?? attnTs ?? Date.now()}`,
            });
          }
        }
      }

      // 4. Auto-reconcile stale remote permissions or already-read completed cards
      const openForAgent = this.store.state.events.filter(
        (e) => !e.handled && this.store.hostId(e.serverId) === serverId && e.agentId === agent.id,
      );
      const now = Date.now();
      for (const ev of openForAgent) {
        if (ev.category === "permission" && ev.permission && !currentPermIds.has(ev.permission.requestId)) {
          this.store.mark(ev.id, true, "权限已处理");
        } else if (ev.category === "completed" && !reqAttn && currentPermIds.size === 0) {
          const ageMs = now - Date.parse(ev.createdAt);
          if (Number.isFinite(ageMs) && ageMs > 90_000) {
            this.store.mark(ev.id, true, "已在远程对话查看");
          }
        }
      }

      this.agentStates.set(key, {
        status: agent.status,
        activeTurnId,
        attentionTimestamp: attnTs,
        requiresAttention: reqAttn,
        permissionIds: currentPermIds,
      });

      const cachedWsName = agent.workspaceId
        ? this.workspaceNames.get(`${serverId}:${agent.workspaceId}`)?.name ?? null
        : null;
      activeSummaries.push({
        id: agent.id,
        serverId,
        hostLabel,
        title: readableAgentTitle(agent.title, agent.id, cachedWsName, agent.provider),
        workspaceId: agent.workspaceId ?? null,
        workspaceName: cachedWsName,
        provider: agent.provider,
        status: conversationRunning ? "running" : agent.status,
        pendingPermissionsCount: agent.pendingPermissions.length,
      });
    }

    if (isStale()) return null;

    // Prune stale per-agent state entries for agents no longer active on this host.
    const hostPrefix = `${serverId}:`;
    for (const stateKey of Array.from(this.agentStates.keys())) {
      if (stateKey.startsWith(hostPrefix) && !liveIds.has(stateKey.slice(hostPrefix.length))) {
        this.agentStates.delete(stateKey);
      }
    }

    // Auto-clear events for archived/gone remote agents
    for (const ev of this.store.state.events) {
      if (!ev.handled && this.store.hostId(ev.serverId) === serverId && !liveIds.has(ev.agentId)) {
        this.store.mark(ev.id, true, "远程对话已归档");
      }
    }

    this.seededHosts.add(serverId);
    return {
      agents: activeSummaries,
      snapshot: {
        serverId,
        hostLabel,
        running: runningCount,
        totalActive: liveActiveCount,
        livePermission,
        liveFailed,
      },
    };
  }

  dispose() {
    this.samples.clear();
    this.retries.clear();
    this.discoveries.clear();
    this.syncGen++;
    for (const entry of this.clients.values()) {
      void entry.api.dispose().catch(() => {});
    }
    this.clients.clear();
    this.remoteHostLabels.clear();
    this.workspaceNames.clear();
    this.agentStates.clear();
    this.seededHosts.clear();
  }
}
