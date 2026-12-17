import type { PaseoAgent, PaseoApi } from "./paseo-types";
import { BOT_ROLE, BOT_TAG, runningConversationIds } from "./activity";
import type { Store } from "./store";
import { guardedRead } from "./network";
import { deadline } from "../shared/network";

export interface DiscoveredWorkspace {
  id: string;
  serverId: string | null;
  hostLabel: string;
  name: string;
  directory: string;
  status: string;
  lastPromptAt: string | null;
}

// Only failures of reads may enter channel recovery. Writes and notification callbacks must not be replayed.
export class HostReadError extends Error {
  readonly kind: "timeout" | "closed" | "other";
  constructor(cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    super(message, { cause });
    const code = String((cause as { code?: unknown } | null)?.code ?? "").toLowerCase();
    if (["daemon_request_timeout", "etimedout", "timeout"].includes(code)) {
      this.kind = "timeout";
    } else if (["daemon_connection_lost", "host_offline", "host_unreachable", "transport_closed", "host_channel_closed",
      "econnreset", "econnrefused", "ehostunreach", "enetunreach", "enotconn", "abort_err"].includes(code) ||
      (cause instanceof Error && cause.name === "AbortError")) {
      this.kind = "closed";
    } else if (/timed?\s*out|timeout|超时/i.test(message) || (cause instanceof Error && cause.name === "TimeoutError")) {
      this.kind = "timeout";
    } else if (/\b(?:transport|connection|channel|socket) (?:is |was )?(?:closed|lost|disconnected|not connected|unavailable)\b|\b(?:offline|unreachable)$|^Paseo API is disposed$/i.test(message)) {
      this.kind = "closed";
    } else {
      this.kind = "other";
    }
  }
}

export function sendFailureKind(error: unknown): "not-sent" | "uncertain" | "other" {
  const message = error instanceof Error ? error.message : String(error);
  const code = String((error as { code?: unknown } | null)?.code ?? "").toLowerCase();
  if (["host_offline", "transport_closed", "enotconn"].includes(code) ||
      /before (?:the )?message could be sent|transport (?:is )?not connected|^(?:Paseo API|Daemon client) is disposed$|^值班 Bot 暂不可用$/i.test(message) ||
      (!code && /^(?:transport (?:is )?closed|(?:daemon |host )?(?:is )?(?:offline|unavailable))(?:$|[ (.:])/i.test(message))) return "not-sent";
  // The SDK also labels a disconnected in-flight request DAEMON_CONNECTION_LOST.
  return new HostReadError(error).kind === "other" ? "other" : "uncertain";
}

// Keep discovery separate from attention processing: no timeline reads or per-session RPCs.
export class HostDiscovery {
  workspaces: DiscoveredWorkspace[] = [];
  private recent: PaseoAgent[] = [];
  private active: PaseoAgent[] = [];
  private internalIds = new Set<string>();
  private workspaceAt = 0;
  private recentAt = 0;
  get freshness() { return { workspacesAt: this.workspaceAt, recentAt: this.recentAt }; }
  private inFlight?: Promise<void>;
  constructor(private store: Store) {}

  get cold() { return !this.workspaceAt || !this.recentAt; }

  updateActive(active: PaseoAgent[]) { this.active = active; }

  async refresh(api: PaseoApi, serverId: string | null, hostLabel: string, active: PaseoAgent[], force = false, timeoutMs = 1500, signal?: AbortSignal) {
    if (signal?.aborted) return;
    this.updateActive(active);
    if (this.inFlight) return this.inFlight;
    const ttlMs = serverId === null ? 20_000 : 45_000;
    const run = Promise.allSettled([
      (async () => {
        if (!force && Date.now() - this.workspaceAt < ttlMs) return;
        const page = await guardedRead(api, "discovery:workspaces", () => api.workspaces.list({ sort: [{ key: "activity_at", direction: "desc" }], page: { limit: 100 } }), timeoutMs, signal);
        const workspaces = page.entries.map(ws => ({
          id: ws.id, serverId, hostLabel, name: ws.name ?? "", directory: ws.workspaceDirectory ?? "",
          status: ws.status, lastPromptAt: ws.lastUserMessageAt ?? null,
        }));
        return () => {
          this.internalIds = new Set(workspaces.filter(ws => this.internalWorkspace(ws, serverId)).map(ws => ws.id));
          this.workspaces = workspaces.filter(ws => !this.internalIds.has(ws.id));
          this.workspaceAt = Date.now();
        };
      })(),
      (async () => {
        if (!force && Date.now() - this.recentAt < ttlMs) return;
        const page = await guardedRead(api, "discovery:recent", () => api.agents.list({ sort: [{ key: "updated_at", direction: "desc" }], page: { limit: 50 } }), timeoutMs, signal);
        return () => {
          this.recent = page.entries.map(e => e.agent);
          this.recentAt = Date.now();
        };
      })(),
    ]).then(pages => {
      if (signal?.aborted) return;
      for (const page of pages) if (page.status === "fulfilled") page.value?.();
      if (serverId !== null) {
        const failures = pages.flatMap(p => p.status === "rejected" ? [new HostReadError(p.reason)] : []);
        if (failures.length) throw failures.find(e => e.kind === "closed") ?? failures[0];
      }
    }).finally(() => { if (this.inFlight === run) this.inFlight = undefined; });
    this.inFlight = run;
    return run;
  }

  private internalWorkspace(ws: DiscoveredWorkspace, serverId: string | null) {
    return (!this.store.hostId(serverId) && ws.id === this.store.state.botWorkspaceId) ||
      /(?:^|[\\/])paseo-watch-bot(?:[\\/]|$)/i.test(ws.directory) || ws.name === "paseo-watch-bot";
  }

  agents(serverId: string | null, hostLabel: string, includeRecent: boolean, includeSubagents: boolean) {
    const records = new Map((includeRecent ? this.recent : []).map(a => [a.id, a]));
    for (const a of this.active) records.set(a.id, a); // Active snapshots win over an older recent page.
    const running = runningConversationIds([...records.values()], serverId, this.store.state.botAgentId);
    return [...records.values()].filter(a => !a.archivedAt && !a.background && a.metadata?.[BOT_ROLE] !== BOT_TAG &&
      (this.store.hostId(serverId) || a.id !== this.store.state.botAgentId) &&
      (includeSubagents || !a.labels?.["paseo.parent-agent-id"]) &&
      !this.internalIds.has(a.workspaceId ?? "") &&
      (this.store.hostId(serverId) || a.workspaceId !== this.store.state.botWorkspaceId))
      .map(a => {
        const ws = this.workspaces.find(ws => ws.id === a.workspaceId);
        return {
          id: a.id, serverId, hostLabel, title: a.title || ws?.name || "未命名对话",
          workspaceId: a.workspaceId ?? null, workspaceName: ws?.name ?? null, provider: a.provider,
          status: a.status, isRunning: running.has(a.id), hasActiveTurn: Boolean(a.activeTurn),
          pendingPermissionsCount: this.store.withoutResolvedRequests(serverId, a).pendingPermissions?.length ?? 0, updatedAt: a.updatedAt,
          lastUserMessageAt: a.lastUserMessageAt ?? null, requiresAttention: a.requiresAttention,
          attentionReason: a.attentionReason ?? null, dispatchPhase: this.store.getBotTarget(serverId, a.id)?.phase ?? null,
        };
      });
  }
}

// Only use on reads: an expired acknowledgement must never cause a write to be repeated.
export async function readWithTimeout<T>(read: Promise<T>, timeoutMs = 1500, signal?: AbortSignal): Promise<T> {
  return deadline(read, timeoutMs, signal);
}

export async function boundedSync(sync: Promise<unknown>, timeoutMs = 2000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([sync.catch(() => {}), new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); })]);
  } finally { clearTimeout(timer); }
}
