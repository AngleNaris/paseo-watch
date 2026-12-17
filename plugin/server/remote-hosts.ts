import type { PaseoAgent, PaseoApi } from "./paseo-types";
import type { ActiveAgentSummary, WatchSettings } from "../shared/contracts";
import { permissionAttention } from "./questions";
import { isQuestionRequest } from "../shared/questions";
import { BOT_ROLE, BOT_TAG, replyAttention, readableAgentTitle, workspaceDisplayName } from "./monitor";
import { attentionKey, offerAttention, recordAttention, type BotForwardCallback } from "./attention";
import { completedObservation, completionIdentity, expectedCompletionTurn, needsCompletion, observe } from "./observation";
export type { BotForwardCallback } from "./attention";
import { runningConversationIds } from "./activity";
import { Store, errorText, isHostDegraded, type HostLiveSnapshot } from "./store";
import { HostDiscovery, HostReadError, readWithTimeout } from "./discovery";
import { guardedRead, hasExpiredRead, LOCAL_BUSINESS_READ_MS, NetworkBudget, TARGET_RECOVERY_READ_MS } from "./network";
import { backoff, pause } from "../shared/network";
import { listActiveAgents } from "./activity";

export interface WatchHost {
  isLocal: boolean;
  serverId: string | null;
  label: string;
  enabled: boolean;
  status: string;
  lastOnlineAt?: string | null;
  lastSuccessAt?: string | null;
  stale?: boolean;
  businessHealth?: "healthy" | "degraded" | "unreachable";
}

interface CachedRemoteClient {
  api: PaseoApi;
  origin: PaseoApi;
  signal?: AbortSignal;
}

// Relay reads may legitimately take 10–20s. Optional enrichment has its own deadline
// and admission lane, so it cannot reopen the host breaker or starve explicit writes.
const REMOTE_READ_MS = 30_000;
const DISCOVERY_READ_MS = 25_000;
// Bounded projected tail reads avoid wholeTurns: true blowing up single WS tunnels on huge (25k+) timelines.
const REMOTE_TIMELINE_TAIL_LIMIT = 32;
const REMOTE_TIMELINE_READ_MS = 8_000;
const MAX_REMOTE_TIMELINE_READS_PER_SYNC = 4;

export class RemoteHostWatcher {
  private lifetime = new AbortController();
  private missingCursors = new Map<string, string>();
  private directory: WatchHost[] = [];
  private discoveries = new Map<string, HostDiscovery>();
  private clients = new Map<string, CachedRemoteClient>();
  private remoteHostLabels = new Map<string, { label: string; expires: number }>();
  private workspaceNames = new Map<string, { name: string; expires: number }>();
  private samples = new Map<string, { agents: ActiveAgentSummary[]; snapshot: HostLiveSnapshot }>();
  private retries = new Map<string, { failures: number; nextRetryAtMs: number }>();
  private auxiliaryRetries = new Map<string, { failures: number; nextRetryAtMs: number }>();
  private agentTimelineBackoff = new Map<string, { failures: number; nextRetryAtMs: number }>();
  private operationGenerations = new Map<string, symbol>();
  private listBackoff = { failures: 0, nextRetryAtMs: 0 };

  private hostFlights = new Map<string, { controller: AbortController; job: Promise<void> }>();
  private directoryRequest = 0;
  private appliedDirectory = 0;
  private syncGen = 0;
  private lastSyncedAtMs = 0;
  private lastLoggedSummary = "";
  private budget = new NetworkBudget(4);
  private auxiliaryBudget = new NetworkBudget(2);
  private hostBudgets = new Map<string, NetworkBudget>();
  private hostBudget(sid: string) {
    let budget = this.hostBudgets.get(sid);
    if (!budget) { budget = new NetworkBudget(1, 8, 35_000); this.hostBudgets.set(sid, budget); }
    return budget;
  }
  private safeDispose(api?: PaseoApi) {
    return api ? readWithTimeout(Promise.resolve().then(() => api.dispose()), 2000).catch(() => {}) : Promise.resolve();
  }
  private async acquire(sid: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const budget = this.hostBudget(sid);
    let release: () => void;
    try {
      release = await budget.acquire(signal);
    } catch (error) {
      if (budget.idle && this.hostBudgets.get(sid) === budget) this.hostBudgets.delete(sid);
      throw error;
    }
    const releaseHost = () => {
      release();
      if (budget.idle && this.hostBudgets.get(sid) === budget) this.hostBudgets.delete(sid);
    };
    try {
      if (Date.now() < (this.retries.get(sid)?.nextRetryAtMs ?? 0)) throw Object.assign(
        new Error("目标主机正在退避，请稍后核对状态"), { code: "host_offline" });
      const cached = this.clients.get(sid)?.api;
      if (cached && hasExpiredRead(cached, ["active"])) {
        // Retire an unresponsive transport before granting the single half-open probe.
        this.clients.delete(sid);
        await this.safeDispose(cached);
      }
      const releaseGlobal = await this.budget.acquire(signal);
      return () => { releaseGlobal(); releaseHost(); };
    } catch (error) { releaseHost(); throw error; }
  }
  private createClient(origin: PaseoApi, sid: string, signal?: AbortSignal) {
    return guardedRead(origin, `client:${sid}`, async readSignal => {
      const api = await origin.hosts.client(sid);
      if (readSignal.aborted) { await api.dispose().catch(() => {}); readSignal.throwIfAborted(); }
      return api;
    }, REMOTE_READ_MS, signal);
  }

  constructor(
    private store: Store,
    private settings: () => WatchSettings,
    private onBotForward: BotForwardCallback,
  ) {}

  getHosts() {
    const counts = this.store.counts().hosts ?? [];
    return this.directory.map(host => ({ ...host,
      discoveryFreshness: host.serverId ? this.discoveries.get(host.serverId)?.freshness : undefined,
      ...(host.serverId ? { lastSuccessAt: this.samples.get(host.serverId)?.snapshot.lastSuccessAt ?? null,
        stale: this.samples.get(host.serverId)?.snapshot.stale ?? !host.isLocal,
        businessHealth: this.retries.has(host.serverId) || this.samples.get(host.serverId)?.snapshot.stale ? "degraded" as const : this.samples.has(host.serverId) || host.isLocal ? "healthy" as const : "unreachable" as const } : {}),
      ...counts.find(c => c.serverId === host.serverId) ??
        { running: 0, totalActive: 0, permission: 0, failed: 0 },
    }));
  }
  get discoveryCold() { return !this.directory.length || [...this.discoveries.values()].some(d => d.cold); }
  checkingOnlineHost(sid: string) {
    return !this.listBackoff.failures && !this.retries.has(sid) &&
      this.directory.some(h => h.serverId === sid && h.enabled && h.status === "online") &&
      (this.hostFlights.has(sid) || this.samples.get(sid)?.snapshot.stale === false);
  }
  getWorkspaces() { return [...this.discoveries.values()].flatMap(d => d.workspaces); }
  getAgents(includeRecent = true) {
    return [...this.discoveries.entries()].flatMap(([sid, d]) =>
      d.agents(sid, this.directory.find(h => h.serverId === sid)?.label ?? sid, includeRecent, this.settings().includeSubagents)
        .map(agent => this.samples.get(sid)?.snapshot.stale ? { ...agent, status: "unknown", isRunning: false, hasActiveTurn: false } : agent));
  }

  async normalizeHost(paseo: PaseoApi, id?: string | null) {
    if (id?.trim() && !this.store.localServerId) {
      const dir = await guardedRead(paseo, "hosts", () => paseo.hosts.list());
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
  reportFailure(serverId: string | null, error: unknown, paseo?: PaseoApi) {
    if (serverId && new HostReadError(error).kind !== "other") this.deferHost(serverId, error, paseo);
  }

  // Only the pre-write portion of a user operation can be retried. Every attempt
  // releases its lease before sleeping, leaving the monitor free to recover.
  async retryBeforeWrite<T>(sid: string | null, operation: (writing: () => void) => Promise<T>) {
    if (!sid) return operation(() => {});
    const signal = this.lifetime.signal;
    const expires = Date.now() + 120_000;
    for (let attempt = 1; ; attempt++) {
      signal.throwIfAborted();
      let written = false;
      try {
        return await operation(() => { signal.throwIfAborted(); written = true; });
      } catch (error) {
        if (written || new HostReadError(error).kind === "other") throw error;
        const delay = Math.max(backoff(attempt, 1_000, 10_000), (this.retries.get(sid)?.nextRetryAtMs ?? 0) - Date.now());
        if (Date.now() + delay > expires) throw error;
        await pause(delay, signal);
      }
    }
  }

  releaseAbortedClients(): void {
    // Subscriptions can share a PaseoApi. Retire only the ended owner's clients and keep host backoff.
    for (const [sid, entry] of this.clients.entries()) {
      if (entry.signal?.aborted) this.dropClient(sid);
    }
  }

  private purgeHostCaches(serverId: string): void {
    this.samples.delete(serverId);
    this.retries.delete(serverId);
    this.auxiliaryRetries.delete(serverId);
    this.operationGenerations.delete(serverId);
    this.missingCursors.delete(serverId);
    this.discoveries.delete(serverId);
    this.remoteHostLabels.delete(serverId);
    const prefix = `${serverId}:`;
    for (const key of Array.from(this.workspaceNames.keys())) {
      if (key.startsWith(prefix)) this.workspaceNames.delete(key);
    }
    for (const key of Array.from(this.agentTimelineBackoff.keys())) {
      if (key.startsWith(prefix)) this.agentTimelineBackoff.delete(key);
    }
  }

  private timelineBackoffKey(serverId: string, agentId: string) {
    return `${serverId}:${agentId}`;
  }

  private isAgentTimelineCooling(serverId: string, agentId: string): boolean {
    const entry = this.agentTimelineBackoff.get(this.timelineBackoffKey(serverId, agentId));
    return Boolean(entry && Date.now() < entry.nextRetryAtMs);
  }

  private noteAgentTimelineFailure(serverId: string, agentId: string): void {
    const key = this.timelineBackoffKey(serverId, agentId);
    const failures = (this.agentTimelineBackoff.get(key)?.failures ?? 0) + 1;
    const delay = backoff(failures, 15_000, 120_000);
    this.agentTimelineBackoff.set(key, { failures, nextRetryAtMs: Date.now() + delay });
    if (this.agentTimelineBackoff.size > 512) {
      const now = Date.now();
      for (const [k, v] of this.agentTimelineBackoff.entries()) {
        if (v.nextRetryAtMs <= now || this.agentTimelineBackoff.size > 512) this.agentTimelineBackoff.delete(k);
        if (this.agentTimelineBackoff.size <= 512) break;
      }
    }
  }

  private clearAgentTimelineFailure(serverId: string, agentId: string): void {
    this.agentTimelineBackoff.delete(this.timelineBackoffKey(serverId, agentId));
  }

  // Registration owns membership; a successful business read only owns freshness/counts.
  private publishSnapshots() {
    this.store.setRemoteHostSnapshots(this.directory.flatMap(host => {
      const sid = host.serverId;
      if (host.isLocal || !sid) return [];
      const sample = this.samples.get(sid)?.snapshot;
      const unavailable = !host.enabled || host.status !== "online";
      return [{ ...sample, serverId: sid,
        hostLabel: host.label && host.label !== sid ? host.label : sample?.hostLabel || host.label || sid,
        status: host.status, enabled: host.enabled,
        lastSuccessAt: sample?.lastSuccessAt ?? null,
        stale: unavailable || !sample || sample.stale,
        businessHealth: !host.enabled || host.status === "offline" ? "unreachable" as const :
          unavailable || !sample ? "degraded" as const : sample.businessHealth ?? (sample.stale ? "degraded" as const : "healthy" as const),
        running: sample?.running ?? 0, totalActive: sample?.totalActive ?? 0 }];
    }));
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
    const dir = serverId ? await guardedRead(localPaseo, "hosts", () => localPaseo.hosts.list()) : null;
    this.store.rememberSelf(dir?.self.serverId);
    serverId = this.store.hostId(serverId);
    if (!serverId || !dir) {
      return { api: localPaseo, serverId: null, hostLabel: null, release: async () => {} };
    }
    const match = dir.hosts.find((h) => h.serverId === serverId && h.enabled && h.status === "online");
    if (!match) {
      this.store.noteRemoteOutage(serverId, "目标主机离线或不可用，运行状态待核对", localPaseo);
      const registered = dir.hosts.some(h => h.serverId === serverId && h.enabled);
      throw Object.assign(new Error(`远程主机 ${serverId} 当前离线或不可用`), { code: registered ? "host_offline" : "host_disabled" });
    }
    const releaseSlot = await this.acquire(serverId);
    let api: PaseoApi | undefined;
    try {
      api = await this.createClient(localPaseo, serverId);
      if (this.retries.has(serverId)) {
        // A lease owns the one half-open probe. Never replay a write to test reachability.
        await guardedRead(api, "probe", () => api!.hosts.list(), REMOTE_READ_MS);
        this.retries.delete(serverId);
        this.markSnapshotStale();
      }
    } catch (error) {
      this.deferHost(serverId, error, localPaseo);
      try { await this.safeDispose(api); }
      finally { releaseSlot(); }
      throw error;
    }
    // Enrichment may run alongside this isolated lease. Its pre-operation snapshot
    // must not reconcile targets or attention after a user/bot action starts.
    this.operationGenerations.set(serverId, Symbol());
    this.markSnapshotStale();
    const label = match.label?.trim() || this.remoteHostLabels.get(serverId)?.label || serverId;
    let released = false;
    return {
      api,
      serverId,
      hostLabel: label,
      release: async () => {
        if (released) return;
        released = true;
        try { await this.safeDispose(api); } finally { releaseSlot(); }
      },
    };
  }

  private setWorkspaceName(key: string, name: string, ttlMs = 60_000) {
    const now = Date.now();
    this.workspaceNames.set(key, { name, expires: now + ttlMs });
    if (this.workspaceNames.size > 512) {
      for (const [k, v] of this.workspaceNames.entries()) {
        if (v.expires <= now || this.workspaceNames.size > 512) this.workspaceNames.delete(k);
        if (this.workspaceNames.size <= 512) break;
      }
    }
  }

  private async workspaceName(api: PaseoApi, serverId: string, workspaceId: string | null): Promise<string | null> {
    if (!workspaceId) return null;
    const key = `${serverId}:${workspaceId}`;
    const hit = this.workspaceNames.get(key);
    if (hit && hit.expires > Date.now()) return hit.name;
    const ws = await guardedRead(api, `workspace:${workspaceId}`, () => api.workspaces.ref(workspaceId).refresh(), 1500).catch(() => null);
    const label = workspaceDisplayName(ws);
    if (label) {
      this.setWorkspaceName(key, label);
      return label;
    }
    if (hit) this.workspaceNames.delete(key);
    return hit?.name ?? null;
  }

  getCachedRemoteActiveAgents(): ActiveAgentSummary[] {
    return [...this.samples.values()].flatMap(sample => sample.agents.map(agent => sample.snapshot.stale && agent.status === "running" ? { ...agent, status: "unknown" } : agent));
  }

  private async resolveHostLabel(serverId: string, directoryLabel: string | null | undefined, remoteApi: PaseoApi): Promise<string> {
    const trimmedDir = directoryLabel?.trim();
    if (trimmedDir) return trimmedDir;
    const cached = this.remoteHostLabels.get(serverId);
    if (cached && cached.expires > Date.now()) return cached.label;
    try {
      const remoteDir = await guardedRead(remoteApi, "hosts", () => remoteApi.hosts.list(), 1500);
      const selfMeta = remoteDir.self as { label?: string | null; hostname?: string | null };
      const resolved = selfMeta.label?.trim() || selfMeta.hostname?.trim() || "";
      if (resolved) {
        this.remoteHostLabels.set(serverId, { label: resolved, expires: Date.now() + 300_000 });
        return resolved;
      }
    } catch {
      // Ignore remote host metadata lookup error; fall back to serverId.
    }
    const fallback = cached?.label || serverId;
    this.remoteHostLabels.set(serverId, { label: fallback, expires: Date.now() + 60_000 });
    return fallback;
  }

  syncAll(
    localPaseo: PaseoApi,
    signal?: AbortSignal,
    options?: { cacheClients?: boolean; queueIfBusy?: boolean; refreshDiscovery?: boolean },
  ): Promise<void> {
    if (signal?.aborted) return Promise.resolve();
    const cacheClients = options?.cacheClients !== false;
    return this.runSyncPass(localPaseo, signal, cacheClients, options?.refreshDiscovery);
  }

  private async runSyncPass(
    localPaseo: PaseoApi,
    signal: AbortSignal | undefined,
    cacheClients: boolean,
    refreshDiscovery = false,
  ): Promise<void> {
    const myGen = this.syncGen;
    const isStale = () => Boolean(signal?.aborted || myGen !== this.syncGen);
    // Aging is independent of any RPC succeeding.
    for (const target of Object.values(this.store.state.botTargets)) this.store.stallTarget(target.serverId, target.agentId, localPaseo);
    this.store.archiveForwardedCompletions();
    if (Date.now() < this.listBackoff.nextRetryAtMs) {
      return;
    }

    const request = ++this.directoryRequest;
    let dir;
    try {
      dir = await guardedRead(localPaseo, "hosts", () => localPaseo.hosts.list(), LOCAL_BUSINESS_READ_MS, signal);
      if (isStale() || request < this.appliedDirectory) return;
      this.appliedDirectory = request;
      this.listBackoff = { failures: 0, nextRetryAtMs: 0 };
      this.store.rememberSelf(dir.self.serverId);
    } catch (err) {
      if (!isStale() && request >= this.appliedDirectory) {
        this.appliedDirectory = request;
        // Multiple polls can share one rejected SDK promise. Charge the outage only once.
        if (Date.now() < this.listBackoff.nextRetryAtMs) return;
        this.markSnapshotStale();
        const failures = this.listBackoff.failures + 1;
        const delay = 5_000 * 2 ** Math.min(failures - 1, 3);
        this.listBackoff = { failures, nextRetryAtMs: Date.now() + delay };
        for (const sample of this.samples.values()) sample.snapshot = { ...sample.snapshot, stale: true };
        const affected = new Set(Object.values(this.store.state.botTargets).map(target => this.store.hostId(target.serverId)));
        for (const sid of affected) if (sid) this.store.noteRemoteOutage(sid, "主机目录不可达，运行状态待核对", localPaseo);
        this.publishSnapshots();
        console.warn("[paseo-watch] hosts.list failed:", errorText(err));
      }
      return;
    }
    if (isStale()) return;

    this.directory = [{ isLocal: true, serverId: dir.self.serverId, label: dir.self.label, enabled: true, status: "online" },
      ...dir.hosts.filter(h => !h.serverId || this.store.hostId(h.serverId)).map(h => ({ isLocal: false,
        serverId: h.serverId, label: h.label || h.serverId || h.registrationId, enabled: h.enabled,
        status: h.status, lastOnlineAt: h.lastOnlineAt }))];
    const registered = new Set(this.directory.filter(h => !h.isLocal).map(h => h.serverId));
    const retained = new Set(dir.hosts.filter(h => h.enabled && (h.status === "online" || h.status === "connecting"))
      .map(h => h.serverId));
    // Revoke only the affected background read. An offline/online transition must not
    // rejoin a dead flight, accept its late page, or cancel an isolated write.
    const online = new Set(dir.hosts.filter(h => h.enabled && h.status === "online").map(h => h.serverId));
    for (const [sid, flight] of this.hostFlights) {
      if (online.has(sid)) continue;
      this.hostFlights.delete(sid);
      flight.controller.abort();
    }
    for (const sid of new Set([...this.clients.keys(), ...this.samples.keys(), ...this.discoveries.keys(), ...this.retries.keys(),
      ...this.auxiliaryRetries.keys(), ...this.operationGenerations.keys()])) {
      if (!registered.has(sid)) {
        this.dropClient(sid);
        this.purgeHostCaches(sid);
      } else if (!retained.has(sid)) {
        this.dropClient(sid);
        const snapshot = this.samples.get(sid)?.snapshot;
        this.purgeHostCaches(sid);
        if (snapshot) this.samples.set(sid, { agents: [], snapshot: { ...snapshot, stale: true } });
      } else if (this.directory.find(h => h.serverId === sid)?.status !== "online") {
        const sample = this.samples.get(sid);
        if (sample) sample.snapshot = { ...sample.snapshot, stale: true };
      }
    }
    this.publishSnapshots();
    for (const sid of new Set(Object.values(this.store.state.botTargets).map(t => this.store.hostId(t.serverId)))) {
      if (sid && !online.has(sid)) this.store.noteRemoteOutage(sid, "目标主机离线或不可用，运行状态待核对", localPaseo);
    }

    await Promise.all(dir.hosts.map(async host => {
      if (isStale()) return;
      const sid = host.serverId;
      if (!sid || !this.store.hostId(sid) || !host.enabled || host.status !== "online") return;
      if (this.clients.get(sid)?.signal?.aborted) this.dropClient(sid);
      if (Date.now() < (this.retries.get(sid)?.nextRetryAtMs ?? 0)) return;
      const existing = this.hostFlights.get(sid);
      if (existing) return existing.job;
      const controller = new AbortController();
      const hostSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      const hostStale = () => hostSignal.aborted || isStale();
      const job = (async () => {
        const sample = await this.readOnlineHost(localPaseo, sid, host.label,
          hostSignal, cacheClients, refreshDiscovery, hostStale);
        if (hostStale()) return;
        if (sample && !this.retries.has(sid)) {
          this.samples.set(sid, sample);
          this.publishSnapshots();
        }
      })().finally(() => { if (this.hostFlights.get(sid)?.job === job) this.hostFlights.delete(sid); });
      this.hostFlights.set(sid, { controller, job });
      return job;
    }));
    if (isStale() || request !== this.appliedDirectory) return;

    const hostSnapshots = [...this.samples.values()].map(s => s.snapshot);
    this.publishSnapshots();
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

  private deferHost(sid: string, error: unknown, paseo?: PaseoApi) {
    const failures = (this.retries.get(sid)?.failures ?? 0) + 1;
    const delay = backoff(failures, 15_000, 60_000);
    this.retries.set(sid, { failures, nextRetryAtMs: Date.now() + delay });
    const sample = this.samples.get(sid);
    if (sample) sample.snapshot = { ...sample.snapshot, stale: true, businessHealth: "degraded" };
    this.store.noteRemoteOutage(sid, "目标主机业务不可达，运行状态待核对", paseo ?? this.clients.get(sid)?.origin);
    this.publishSnapshots();
    console.warn("[paseo-watch] remote sync deferred:", sid, errorText(error));
  }

  private async readOnlineHost(localPaseo: PaseoApi, sid: string, directoryLabel: string | null | undefined,
    signal: AbortSignal | undefined, cacheClients: boolean, refreshDiscovery: boolean, isStale: () => boolean) {
    let api = this.clients.get(sid)?.api;
    let canReopen = Boolean(api);
    while (!isStale()) {
      const release = await this.acquire(sid, signal).catch(() => null);
      if (!release) return null;
      let ephemeral: PaseoApi | undefined;
      let entries;
      try {
        // acquire() may have retired the old API after a synthetic core timeout.
        if (api && !this.clients.has(sid)) api = undefined;
        if (!api) {
          api = await this.createClient(localPaseo, sid, signal);
          if (isStale()) {
            await this.safeDispose(api);
            return null;
          }
          if (cacheClients) this.clients.set(sid, { api, origin: localPaseo, signal });
          else ephemeral = api;
        }
        entries = await guardedRead(api, "active", readSignal => listActiveAgents(api!, readSignal), REMOTE_READ_MS, signal);
        if (isStale()) return null;
        this.retries.delete(sid);
      } catch (cause) {
        const error = cause instanceof HostReadError ? cause : new HostReadError(cause);
        if (isStale()) return null;
        if (error.kind === "closed") {
          if (this.clients.get(sid)?.api === api) this.dropClient(sid);
          if (canReopen) {
            canReopen = false;
            api = undefined;
            continue;
          }
        }
        this.deferHost(sid, error, localPaseo);
        return null;
      } finally {
        release();
        if ((!entries || isStale()) && ephemeral) await this.safeDispose(ephemeral);
      }
      try {
        const label = directoryLabel?.trim() || this.remoteHostLabels.get(sid)?.label || sid;
        return await this.syncHost(localPaseo, sid, label, api!, entries!, isStale, refreshDiscovery, signal);
      } finally {
        if (ephemeral) await this.safeDispose(ephemeral);
      }
    }
    return null;
  }

  private captureRequests(local: PaseoApi, sid: string, hostLabel: string, agent: PaseoAgent, verified = false) {
    const settings = this.settings();
    const target = this.store.getBotTarget(sid, agent.id);
    const closed = agent.archivedAt || agent.status === "closed";
    const pending = closed ? [] : agent.pendingPermissions;
    const workspaceName = this.store.getLiveWorkspaceName(sid, agent.workspaceId)?.name ??
      this.workspaceNames.get(`${sid}:${agent.workspaceId}`)?.name ?? target?.workspaceName ?? null;
    // recordAttention publishes synchronously before awaiting the Bot. One slow
    // callback must not hide another request, even on the very same agent.
    const deliveries = pending.map(perm => recordAttention(this.store, settings, this.onBotForward, local, {
      serverId: sid, hostLabel, agentId: agent.id, agentTitle: readableAgentTitle(agent.title, agent.id, workspaceName, agent.provider),
      workspaceId: agent.workspaceId ?? null, workspaceName, provider: agent.provider, ...permissionAttention(perm),
    }, target?.dispatchId, !!agent.labels?.["paseo.parent-agent-id"]));
    if (closed || verified) {
      for (const e of this.store.state.events) {
        if (!e.permission || e.handled || e.agentId !== agent.id || this.store.hostId(e.serverId) !== sid ||
            pending.some(p => p.id === e.permission!.requestId)) continue;
        this.store.mark(e.id, true, closed ? "远程对话已关闭" : e.category === "question" ? "问题已处理" : "权限已处理",
          undefined, !closed);
      }
    }
    return Promise.allSettled(deliveries);
  }

  // The active list may no longer include a conversation which finished while
  // the host was offline. Only accept a turn tied to this dispatch.
  private async recoverUnlistedTurn(local: PaseoApi, remote: PaseoApi, sid: string, hostLabel: string,
    agent: PaseoAgent, current: () => boolean, signal?: AbortSignal) {
    const target = this.store.getBotTarget(sid, agent.id);
    if (!target?.dispatchId || target.queuedBehindTurn || target.phase === "completed" || target.phase === "failed" ||
        agent.activeTurn || agent.status === "running" || agent.archivedAt || agent.status === "closed" ||
        agent.pendingPermissions.length || !(target.messageId || target.activeTurnId || target.approvalTurnId)) return;
    if (this.isAgentTimelineCooling(sid, agent.id)) return;
    let page;
    try {
      page = await guardedRead(remote, `timeline:${agent.id}`, () => remote.agents.ref(agent.id).timeline.refetch({
        direction: "tail", projection: "projected", limit: REMOTE_TIMELINE_TAIL_LIMIT,
      }), Math.max(TARGET_RECOVERY_READ_MS, REMOTE_TIMELINE_READ_MS), signal);
      this.clearAgentTimelineFailure(sid, agent.id);
    } catch (error) {
      this.noteAgentTimelineFailure(sid, agent.id);
      throw error;
    }
    if (!current() || this.store.getBotTarget(sid, agent.id) !== target || page.error || page.staleCursor || page.gap ||
        (page.agentId && page.agentId !== agent.id)) return;
    const turnId = page.entries.at(-1)?.turnId;
    const rows = turnId ? page.entries.filter(row => row.turnId === turnId) : page.entries;
    const matches = (turnId && (turnId === target.activeTurnId || turnId === target.approvalTurnId)) ||
      (target.messageId && rows.some(({ item }) => item.type === "user_message" &&
        (item.clientMessageId === target.messageId || item.messageId === target.messageId)));
    if (!matches || !rows.some(({ item }) => item.type === "assistant_message" || item.type === "error")) return;
    const failed = agent.status === "error" || !!agent.lastError;
    const attention = failed ? { category: "failed" as const, summary: agent.lastError || "远程对话执行出错",
      detail: agent.lastError || undefined } : replyAttention(rows);
    const observation = observe(agent, this.store.observation(sid, agent.id));
    const identity = completionIdentity(observation, turnId, attention.detail || attention.summary);
    const source = { ...attention, turnId: identity.turnId, serverId: sid, hostLabel, agentId: agent.id,
      agentTitle: agent.title || target.agentTitle, workspaceId: agent.workspaceId ?? target.workspaceId ?? null,
      workspaceName: target.workspaceName ?? null, provider: agent.provider };
    this.store.updateTarget(sid, agent.id, { phase: failed ? "failed" : "completed", blockedReason: undefined });
    await recordAttention(this.store, this.settings(), this.onBotForward, local, source, target.dispatchId,
      !!agent.labels?.["paseo.parent-agent-id"]);
    if (current()) this.store.saveObservation(sid, agent.id, completedObservation(observation, turnId, identity, attentionKey(source)));
  }

  private async syncHost(
    localPaseo: PaseoApi,
    serverId: string,
    hostLabel: string,
    remoteApi: PaseoApi,
    entries: Awaited<ReturnType<typeof listActiveAgents>>,
    isStale: () => boolean,
    refreshDiscovery = false,
    signal?: AbortSignal,
  ): Promise<{ agents: ActiveAgentSummary[]; snapshot: HostLiveSnapshot } | null> {
    const seenAt = new Date().toISOString();
    const settings = this.settings();
    if (isStale()) return null;

    // Publish active state before optional discovery/timeline work can fail or time out.
    entries = entries.map(a => this.store.withoutResolvedRequests(serverId, a));
    const visible = entries.filter(a => !a.archivedAt && !a.background && a.id !== this.store.state.botAgentId &&
      a.metadata?.[BOT_ROLE] !== BOT_TAG && (settings.includeSubagents || !a.labels?.["paseo.parent-agent-id"] || this.store.getBotTarget(serverId, a.id)));
    const liveRunning = runningConversationIds(entries, serverId);
    const activeSample = { agents: visible.map(a => ({ id: a.id, serverId, hostLabel, title: readableAgentTitle(a.title, a.id, null, a.provider),
      workspaceId: a.workspaceId ?? null, workspaceName: null, provider: a.provider, status: liveRunning.has(a.id) ? "running" : a.status,
      pendingPermissionsCount: a.pendingPermissions.length })), snapshot: { serverId, hostLabel,
      lastSuccessAt: seenAt, stale: false, running: visible.filter(a => liveRunning.has(a.id)).length,
      totalActive: visible.filter(a => a.status !== "closed").length, livePermission: visible.reduce((n, a) => n + a.pendingPermissions.filter(p => !isQuestionRequest(p)).length, 0),
      liveFailed: visible.filter(a => a.status === "error").length } };
    this.samples.set(serverId, activeSample);
    this.publishSnapshots();

    const discovery = this.discoveries.get(serverId) ?? new HostDiscovery(this.store);
    this.discoveries.set(serverId, discovery);
    discovery.updateActive(entries);
    const operationGeneration = Symbol();
    this.operationGenerations.set(serverId, operationGeneration);
    const current = () => !isStale() && operationGeneration === this.operationGenerations.get(serverId);
    const byId = new Map(entries.map(agent => [agent.id, agent]));
    const missing = new Set<string>();
    for (const target of Object.values(this.store.state.botTargets)) {
      if (this.store.hostId(target.serverId) !== serverId) continue;
      const agent = byId.get(target.agentId);
      if (agent) this.store.observeTarget(localPaseo, serverId, agent);
      else if (isHostDegraded(target) || target.phase === "blocked_permission" || target.phase === "running" ||
          (target.phase === "accepted" && target.messageId)) missing.add(target.agentId);
      else this.store.stallTarget(serverId, target.agentId, localPaseo, false, true);
    }
    const deliveries = visible.filter(a => a.pendingPermissions.length || a.status === "closed")
      .map(a => this.captureRequests(localPaseo, serverId, hostLabel, a));
    // List omissions on reconnect are not permission resolutions. Confirm against
    // the individual agent, without blocking other cards on a missing detail page.
    for (const e of this.store.state.events) {
      if (e.handled || !e.permission || this.store.hostId(e.serverId) !== serverId) continue;
      const agent = byId.get(e.agentId);
      if (agent?.archivedAt || agent?.status === "closed") this.store.mark(e.id, true, "远程对话已关闭");
      else if (!agent?.pendingPermissions.some(p => p.id === e.permission!.requestId)) missing.add(e.agentId);
    }
    const ids = [...missing].sort();
    const cursor = this.missingCursors.get(serverId);
    const next = cursor === undefined ? 0 : ids.findIndex(id => id > cursor);
    const start = Math.max(0, next);
    const probes = [...ids.slice(start), ...ids.slice(0, start)].slice(0, 4);
    if (probes.length) this.missingCursors.set(serverId, probes.at(-1)!);
    else this.missingCursors.delete(serverId);
    for (const id of probes) {
      const target = this.store.getBotTarget(serverId, id);
      void guardedRead(remoteApi, `recover-target:${id}`, () => remoteApi.agents.ref(id).refresh(), TARGET_RECOVERY_READ_MS, signal).then(async result => {
        if (!current() || this.store.getBotTarget(serverId, id) !== target) return;
        if (result === null) {
          // A successful not-found lookup is distinct from a timeout or a partial response.
          for (const e of this.store.state.events) {
            if (!e.handled && e.permission && this.store.hostId(e.serverId) === serverId && e.agentId === id)
              this.store.mark(e.id, true, "远程对话已归档", undefined, true);
          }
          return;
        }
        if (!result?.agent) return;
        const a = this.store.withoutResolvedRequests(serverId, result.agent);
        if (a.id !== id ||
            a.background || a.metadata?.[BOT_ROLE] === BOT_TAG || a.id === this.store.state.botAgentId ||
            (!target && !settings.includeSubagents && a.labels?.["paseo.parent-agent-id"])) return;
        this.store.observeTarget(localPaseo, serverId, a);
        await this.captureRequests(localPaseo, serverId, hostLabel, a, true);
        if (current() && target && !byId.has(id))
          await this.recoverUnlistedTurn(localPaseo, remoteApi, serverId, hostLabel, a, current, signal);
      }).catch(() => {});
    }
    await Promise.all(deliveries);
    if (!current()) return null;
    const release = await this.auxiliaryBudget.acquire(signal).catch(() => null);
    if (!release) return activeSample;
    try {
      return await guardedRead(remoteApi, "enrichment", readSignal => this.enrichHost(localPaseo, serverId,
        hostLabel, remoteApi, entries, discovery, seenAt, () => isStale() || readSignal.aborted,
        () => operationGeneration === this.operationGenerations.get(serverId), refreshDiscovery, readSignal), REMOTE_READ_MS, signal);
    } catch (error) {
      if (!isStale()) this.deferAuxiliary(serverId, remoteApi, error);
      return isStale() ? null : activeSample;
    } finally { release(); }
  }

  private deferAuxiliary(sid: string, api: PaseoApi, error: unknown) {
    const failures = (this.auxiliaryRetries.get(sid)?.failures ?? 0) + 1;
    this.auxiliaryRetries.set(sid, { failures, nextRetryAtMs: Date.now() + backoff(failures, 15_000, 60_000) });
    const kind = new HostReadError(error).kind;
    // Recreate the cached remote client if transport closed OR auxiliary reads timed out consecutively (e.g. wedged stream).
    if ((kind === "closed" || (kind === "timeout" && failures >= 3)) && this.clients.get(sid)?.api === api) {
      this.dropClient(sid);
    }
    console.warn("[paseo-watch] remote enrichment deferred (host remains reachable):", sid, errorText(error));
  }

  private async enrichHost(localPaseo: PaseoApi, serverId: string, hostLabel: string, remoteApi: PaseoApi,
    entries: Awaited<ReturnType<typeof listActiveAgents>>, discovery: HostDiscovery, seenAt: string,
    isStale: () => boolean, isCurrent: () => boolean, refreshDiscovery: boolean, signal: AbortSignal) {
    const settings = this.settings();
    let auxiliaryError: unknown;
    const discoveryDeferred = Date.now() < (this.auxiliaryRetries.get(serverId)?.nextRetryAtMs ?? 0);
    if (!discoveryDeferred && hostLabel === serverId) {
      try { hostLabel = await this.resolveHostLabel(serverId, undefined, remoteApi); }
      catch (error) { auxiliaryError = error; }
    }
    if (isStale()) return null;
    if (!discoveryDeferred) {
      await discovery.refresh(remoteApi, serverId, hostLabel, entries, refreshDiscovery, DISCOVERY_READ_MS, signal).catch(error => { auxiliaryError = error; });
    }
    if (isStale()) return null;
    for (const ws of discovery.workspaces) this.setWorkspaceName(`${serverId}:${ws.id}`, ws.name);
    // Discovery pages can still publish, but pre-operation agent snapshots cannot.
    if (!isCurrent()) {
      if (auxiliaryError) this.deferAuxiliary(serverId, remoteApi, auxiliaryError);
      else if (!discoveryDeferred) this.auxiliaryRetries.delete(serverId);
      return null;
    }
    const transportStale = isStale;
    isStale = () => transportStale() || !isCurrent();
    const hostLastSeen = this.store.hostLastSeen(serverId);
    const firstSeed = !hostLastSeen;
    const runningIds = runningConversationIds(entries, serverId);
    const liveIds = new Set<string>();
    const activeSummaries: ActiveAgentSummary[] = [];
    let liveActiveCount = 0;
    let runningCount = 0;
    let livePermission = 0;
    let liveFailed = 0;
    let remoteTimelineReads = 0;

    for (const agent of entries) {
      if (isStale()) return null;
      const target = this.store.getBotTarget(serverId, agent.id);
      if (
        agent.archivedAt ||
        agent.background || agent.id === this.store.state.botAgentId ||
        agent.metadata?.[BOT_ROLE] === BOT_TAG ||
        (!target && !settings.includeSubagents && agent.labels?.["paseo.parent-agent-id"])
      ) {
        continue;
      }
      liveIds.add(agent.id);
      const prev = this.store.observation(serverId, agent.id);
      let current = observe(agent, prev);
      // Bot dispatch and turn notifications follow this agent's own foreground turn.
      const running = Boolean(agent.activeTurn) || agent.status === "running";
      const conversationRunning = runningIds.has(agent.id);
      const currentPermIds = new Set(agent.pendingPermissions.map((p) => p.id));
      const attnTs = (agent as { attentionTimestamp?: string | null }).attentionTimestamp ?? null;
      const reqAttn = agent.requiresAttention === true;
      const attnReason = (agent as { attentionReason?: string | null }).attentionReason ?? null;
      if (agent.status !== "closed") liveActiveCount++;
      if (conversationRunning) runningCount++;
      livePermission += agent.pendingPermissions.filter(p => !isQuestionRequest(p)).length;
      if (!running && (agent.status === "error" || attnReason === "error" || Boolean(agent.lastError))) {
        liveFailed++;
      }

      // 2. If running now -> auto-clear older waiting/completed cards & update Bot target turn state
      if (running) {
        this.store.resolveAgentEvents(agent.id, ["completed", "question", "failed"], "远程对话正在运行", serverId);
      }

      // 3. Compare durable observations, including across disconnects and plugin reloads.
      const isFailed = agent.status === "error" || attnReason === "error" || Boolean(agent.lastError);
      const transitionedFromRunning = Boolean(prev?.status === "running" && !running);
      const newAttention = needsCompletion(agent, prev, hostLastSeen);
      const seedInitialAttention = firstSeed && !running && !currentPermIds.size && isFailed;

      const trackedCompletion = Boolean(target && !running && target.initialAttention !== undefined &&
        attnTs && attnTs !== target.initialAttention && (attnReason === "finished" || (!attnReason && reqAttn) || isFailed));
      const readTurn = async () => {
        if (this.isAgentTimelineCooling(serverId, agent.id) || remoteTimelineReads >= MAX_REMOTE_TIMELINE_READS_PER_SYNC) {
          return { available: false, lastTurnId: null, rows: [] };
        }
        remoteTimelineReads++;
        let timeline = null;
        try {
          timeline = await guardedRead(remoteApi, `timeline:${agent.id}`,
            () => remoteApi.agents.ref(agent.id).timeline.refetch({
              direction: "tail", projection: "projected", limit: REMOTE_TIMELINE_TAIL_LIMIT,
            }), REMOTE_TIMELINE_READ_MS, signal);
          this.clearAgentTimelineFailure(serverId, agent.id);
        } catch (error) {
          this.noteAgentTimelineFailure(serverId, agent.id);
          // Only propagate confirmed transport loss to host-level auxiliary backoff;
          // a single slow/huge agent timeline must not poison or drop the shared host client.
          if (new HostReadError(error).kind === "closed") auxiliaryError = error;
          timeline = null;
        }
        const rows = timeline?.entries ?? [];
        const lastTurnId = rows.at(-1)?.turnId ?? null;
        return { available: rows.length > 0, lastTurnId, rows: lastTurnId ? rows.filter(row => row.turnId === lastTurnId) : rows };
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
        matchedTurn || prev?.pendingCompletion || (newAttention && target?.initialAttention === undefined));
      const checkAttention = isFailed && (!prev || prev.status !== current.status || prev.updatedAt !== current.updatedAt);
      const baseline = !prev && !newAttention && !trackedCompletion && !matchedTurn && !isFailed && reqAttn;
      if (!running && !currentPermIds.size && attnReason !== "permission" &&
          (transitionedFromRunning || newAttention || seedInitialAttention || trackedCompletion || matchedTurn || checkAttention || baseline)) {
        const wsName = await this.workspaceName(remoteApi, serverId, agent.workspaceId ?? null);
        if (isStale()) return null;
        const source = { serverId, hostLabel, agentId: agent.id, agentTitle: readableAgentTitle(agent.title, agent.id, wsName, agent.provider),
          workspaceId: agent.workspaceId ?? null, workspaceName: wsName, provider: agent.provider };
        const dispatchId = forwardTurn ? target?.dispatchId : undefined;
        const subagent = !!agent.labels?.["paseo.parent-agent-id"];
        const turn = tail ?? await readTurn();
        if (isStale()) return null;
        const expectedTurnId = expectedCompletionTurn(prev);
        if (!turn.available) {
          current = { ...current, pendingCompletion: !baseline, pendingTurnId: expectedTurnId };
        }
        const staleTail = !isFailed && expectedTurnId && turn.lastTurnId && expectedTurnId !== turn.lastTurnId;
        if (staleTail) current = { ...current, pendingCompletion: true, pendingTurnId: expectedTurnId };
        if (!staleTail && (isFailed || turn.available)) {
          const summary = agent.lastError?.trim() || "远程对话执行出错";
          const attention = isFailed ? { category: "failed" as const, summary, detail: summary } : replyAttention(turn.rows);
          const completedTurnId = turn.lastTurnId ?? expectedTurnId;
          const identity = completionIdentity(current, completedTurnId, attention.detail || attention.summary);
          if (!baseline) {
            if (target && forwardTurn) this.store.updateTarget(serverId, agent.id, { phase: isFailed ? "failed" : "completed", blockedReason: undefined });
            await recordAttention(this.store, settings, this.onBotForward, localPaseo, { ...source,
              turnId: identity.turnId, ...attention }, dispatchId, subagent);
          }
          current = completedObservation(current, completedTurnId, identity,
            attentionKey({ ...attention, turnId: identity.turnId }));
        }
      }

      // 4. Auto-reconcile stale remote permissions or already-read completed cards
      const openForAgent = this.store.state.events.filter(
        (e) => !e.handled && this.store.hostId(e.serverId) === serverId && e.agentId === agent.id,
      );
      const now = Date.now();
      for (const ev of openForAgent) {
        if (ev.permission) continue;
        if (ev.category === "completed" && !ev.manuallyReopened && !ev.pendingForward && !reqAttn && currentPermIds.size === 0) {
          const ageMs = now - Date.parse(ev.createdAt);
          if (Number.isFinite(ageMs) && ageMs > 90_000) {
            this.store.mark(ev.id, true, "已在远程对话查看");
          }
        }
        if (ev.category !== "permission" && !running && !this.store.state.events.find(e => e.id === ev.id)?.handled)
          await offerAttention(this.store, settings, this.onBotForward, localPaseo, ev, ev.id, ev.forwardDispatchId,
            !!agent.labels?.["paseo.parent-agent-id"]);
      }

      this.store.saveObservation(serverId, agent.id, current);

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

    // Auto-clear events for archived/gone remote agents
    for (const ev of this.store.state.events) {
      if (!ev.handled && !ev.permission && !ev.pendingForward && this.store.hostId(ev.serverId) === serverId && !liveIds.has(ev.agentId)) {
        this.store.mark(ev.id, true, "远程对话已归档");
      }
    }

    this.store.finishObservation(serverId, seenAt);
    if (auxiliaryError) {
      this.deferAuxiliary(serverId, remoteApi, auxiliaryError);
    } else if (!discoveryDeferred) this.auxiliaryRetries.delete(serverId);
    return {
      agents: activeSummaries,
      snapshot: {
        serverId,
        hostLabel,
        lastSuccessAt: seenAt,
        stale: false,
        running: runningCount,
        totalActive: liveActiveCount,
        livePermission,
        liveFailed,
      },
    };
  }

  dispose() {
    this.lifetime.abort();
    for (const flight of this.hostFlights.values()) flight.controller.abort();
    this.hostFlights.clear();
    this.samples.clear();
    this.retries.clear();
    this.auxiliaryRetries.clear();
    this.agentTimelineBackoff.clear();
    this.operationGenerations.clear();
    this.missingCursors.clear();
    this.listBackoff = { failures: 0, nextRetryAtMs: 0 };
    this.discoveries.clear();
    this.syncGen++;
    for (const entry of this.clients.values()) {
      void entry.api.dispose().catch(() => {});
    }
    this.clients.clear();
    this.hostBudgets.clear();
    this.remoteHostLabels.clear();
    this.workspaceNames.clear();
  }
}
