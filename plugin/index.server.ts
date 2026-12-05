/// <reference types="node" />
import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  clearHandledRpc,
  dismissEventRpc,
  ensureNativeBotRpc,
  getWatchStateRpc,
  upsertMemoryRpc,
  deleteMemoryRpc,
  readMediaRpc,
  replyAgentRpc,
  resetBotSessionRpc,
  resolvePermissionRpc,
  saveBotPersonaRpc,
  sendBotMessageRpc,
  updateBotConfigRpc,
  watchEventsSubscription,
  watchSettings,
  WatchSettingsSchema,
} from "./shared/contracts";
import { WatchMedia } from "./server/media";
import { fetchMediaRpc, inspectMediaRpc, readMediaChunkRpc } from "./shared/media";
import { Store, errorText } from "./server/store";
import { Monitor, providers } from "./server/monitor";
import { Actions } from "./server/actions";
import { DutyBot } from "./server/bot";
import { RemoteHostWatcher, type BotForwardCallback } from "./server/remote-hosts";

export default function contribute(server: PluginServerContext) {
  const store = new Store();
  const settings = server.registerSettings(watchSettings);
  let values = WatchSettingsSchema.parse({});
  let revision = 0;

  interface LiveSession {
    paseo: PaseoApi;
    signal: AbortSignal;
  }
  const liveSessions = new Set<LiveSession>();
  let observedSession: LiveSession | null = null;
  let hostObserverUnsub: (() => void) | null = null;

  const getLiveSession = (): LiveSession | null => {
    for (const session of liveSessions) {
      if (session.signal.aborted) {
        liveSessions.delete(session);
        continue;
      }
      return session;
    }
    return null;
  };

  const rebindHostObserver = () => {
    if (observedSession && !observedSession.signal.aborted && liveSessions.has(observedSession)) {
      return;
    }
    hostObserverUnsub?.();
    hostObserverUnsub = null;
    observedSession = null;
    const next = getLiveSession();
    if (!next) return;
    observedSession = next;
    try {
      const sub = next.paseo.hosts.observe();
      const triggerSync = () => {
        const current = getLiveSession();
        if (current) {
          void remoteHosts
            .syncAll(current.paseo, current.signal, { queueIfBusy: true })
            .catch(err => console.warn("[paseo-watch] observer sync failed:", errorText(err)));
        }
      };
      const unsub = sub.subscribe({
        snapshot: triggerSync,
        update: triggerSync,
      });
      hostObserverUnsub = () => {
        try { unsub(); } catch { /* ignore */ }
        void sub.release().catch(() => {});
      };
    } catch (err) {
      console.warn("[paseo-watch] hosts.observe failed:", errorText(err));
    }
  };

  let syncAttention: (() => void) | undefined;
  const apply = (state: Awaited<ReturnType<typeof settings.read>>) => {
    if (state.status !== "ready") return;
    const old = store.config(values);
    const oldPersona = values.botPersona;
    const previouslyForwarding = values.autoForwardToBot;
    values = state.values;
    store.trim(values.maxEvents);
    if (values.autoForwardToBot) store.archiveForwardedCompletions();
    store.expireCompleted(values.completedAutoArchiveMinutes);
    if (!previouslyForwarding && values.autoForwardToBot) syncAttention?.();
    const current = store.config(values);
    if (
      oldPersona !== values.botPersona ||
      Object.keys(old).some(k => old[k as keyof typeof old] !== current[k as keyof typeof old])
    ) {
      store.botStatus(values, oldPersona !== values.botPersona ? { botPersonaOverride: null } : {});
    }
  };

  const cleanupSettings = settings.subscribe(state => { revision++; apply(state); });
  const ready = settings.read().then(state => { if (!revision) apply(state); });
  void ready.catch(err => console.error("Watch settings:", errorText(err)));

  let botRef: DutyBot | null = null;
  const forwardToBot: BotForwardCallback = async (paseo, payload) => {
    if (botRef) {
      await botRef.forwardReplyToBot(paseo, payload);
    }
  };

  const remoteHosts = new RemoteHostWatcher(store, () => values, forwardToBot);
  const monitor = new Monitor(store, () => values, forwardToBot);
  const actions = new Actions(store, monitor, remoteHosts, () => values);
  const media = new WatchMedia(store, () => values, remoteHosts);
  const bot = new DutyBot(store, () => values, monitor, actions, remoteHosts, media);
  botRef = bot;

  // Hooks and agent tools receive the plugin process's API (independent of UI subscriptions).
  let dutyApi: PaseoApi | null = null;
  const observeDuty = (paseo: PaseoApi) => {
    if (dutyApi === paseo) return;
    dutyApi = paseo;
    void monitor.reconcile(paseo);
    void remoteHosts.syncAll(paseo).catch(err => console.warn("[paseo-watch] duty sync:", errorText(err)));
  };
  monitor.register(server, ready, api => { dutyApi = api; });
  bot.register(server, observeDuty);
  syncAttention = () => {
    const live = getLiveSession();
    const api = live?.paseo ?? dutyApi;
    if (!api) return;
    void monitor.reconcile(api);
    void remoteHosts.syncAll(api, live?.signal, { queueIfBusy: true }).catch(err => console.warn("[paseo-watch] sync:", errorText(err)));
  };

  const reconcileTimer = setInterval(() => {
    try {
      const live = getLiveSession();
      const patrolApi = live?.paseo ?? dutyApi;
      if (patrolApi) void bot.tickPatrol(patrolApi).catch(err => console.warn("[paseo-watch] patrol failed:", errorText(err)));
      if (live) {
        void monitor.reconcile(live.paseo).catch(err => console.warn("[paseo-watch] reconcile failed:", errorText(err)));
        void remoteHosts.syncAll(live.paseo, live.signal).catch(err => console.warn("[paseo-watch] syncAll failed:", errorText(err)));
      } else if (dutyApi && (store.state.botAgentId || values.autoForwardToBot)) {
        void monitor.reconcile(dutyApi);
        void remoteHosts.syncAll(dutyApi).catch(err => console.warn("[paseo-watch] duty sync:", errorText(err)));
      } else {
        store.expireCompleted(values.completedAutoArchiveMinutes);
      }
    } catch (err) {
      console.warn("[paseo-watch] reconcile timer error:", errorText(err));
    }
  }, 5_000);

  server.handle(getWatchStateRpc, async ({ includeProviders }, { paseo }) => {
    await ready;
    const live = getLiveSession();
    if (live) {
      // Trigger background sync on a long-lived subscription PaseoApi (never the short-lived RPC PaseoApi).
      void monitor.reconcile(live.paseo).catch(err => console.warn("[paseo-watch] reconcile failed:", errorText(err)));
      void remoteHosts.syncAll(live.paseo, live.signal).catch(err => console.warn("[paseo-watch] syncAll failed:", errorText(err)));
    } else if (!remoteHosts.isSnapshotFresh()) {
      // No active subscriber or stale snapshot: await an ephemeral remote sync before this RPC's PaseoApi is disposed.
      await remoteHosts.syncAll(paseo, undefined, { cacheClients: false }).catch(() => {});
    }
    if (!live && values.autoForwardToBot) await monitor.reconcile(paseo);
    const [localSummary, options] = await Promise.all([
      monitor.activeWithCounts(paseo),
      includeProviders ? providers(paseo) : [],
    ]);
    store.setLocalLiveCounts(localSummary.running, localSummary.totalActive, {
      serverId: localSummary.localHostInfo.serverId,
      hostLabel: localSummary.localHostInfo.label,
      livePermission: localSummary.livePermission,
      liveFailed: localSummary.liveFailed,
    });
    const remoteAgents = remoteHosts.getCachedRemoteActiveAgents();
    const { seq, events, botMessages } = store.state;
    return {
      latestSeq: seq,
      unreadCount: events.filter(e => !e.handled).length,
      localHostLabel: localSummary.localHostInfo.label,
      storageError: store.storageError,
      counts: store.counts(),
      events,
      botMessages,
      memories: store.state.memories,
      botStatus: store.status(values),
      activeAgents: [...localSummary.agents, ...remoteAgents],
      providers: options,
    };
  });

  server.handle(upsertMemoryRpc, async (input) => {
    await ready;
    try { return { ok: true, ...store.upsertMemory({ ...input, source: "user" }) }; }
    catch (err) { return { ok: false, error: errorText(err) }; }
  });

  server.handle(deleteMemoryRpc, async (input) => {
    await ready;
    try { return { ok: true, deleted: store.deleteMemory(input).deleted }; }
    catch (err) { return { ok: false, error: errorText(err) }; }
  });

  server.handle(replyAgentRpc, async (input, { paseo }) => {
    try { return { ok: true, event: await actions.reply(paseo, input) }; }
    catch (err) { return { ok: false, error: errorText(err) }; }
  });

  server.handle(resolvePermissionRpc, async (input, { paseo }) => {
    try { return { ok: true, event: await actions.resolve(paseo, input) }; }
    catch (err) { return { ok: false, error: errorText(err) }; }
  });

  server.handle(dismissEventRpc, ({ eventId, handled }) => {
    const event = store.mark(eventId, handled, "已手动处理");
    return { ok: !!event, event };
  });

  server.handle(clearHandledRpc, async ({ serverId }, { paseo }) => ({ ok: true,
    removedCount: store.clearHandled(serverId === undefined ? undefined : await remoteHosts.normalizeHost(paseo, serverId)),
  }));

  server.handle(sendBotMessageRpc, async (input, { paseo }) => {
    await ready;
    return bot.send(paseo, input);
  });

  server.handle(updateBotConfigRpc, async (input, { paseo }) => {
    await ready;
    try {
      const botStatus = await bot.updateConfigAndRecreate(paseo, input);
      return { ok: true, botStatus };
    } catch (err) {
      return { ok: false, botStatus: store.status(values), error: errorText(err) };
    }
  });

  server.handle(resetBotSessionRpc, async (_, { paseo }) => {
    try { return { ok: true, botStatus: await bot.reset(paseo) }; }
    catch (err) { return { ok: false, botStatus: { ...store.status(values), error: errorText(err) } }; }
  });

  server.handle(ensureNativeBotRpc, async ({ recreate }, { paseo }) => {
    await ready;
    try {
      const { workspaceId, botAgentId } = await bot.ensureNative(paseo, Boolean(recreate));
      return { ok: true, workspaceId, botAgentId, botStatus: store.status(values) };
    } catch (err) {
      return { ok: false, workspaceId: null, botAgentId: null, botStatus: store.status(values), error: errorText(err) };
    }
  });

  server.handle(saveBotPersonaRpc, async (input, { paseo }) => {
    await ready;
    try {
      const res = await bot.savePersona(paseo, input);
      return { ok: true, ...res };
    } catch (err) {
      return {
        ok: false,
        workspaceId: store.state.botWorkspaceId,
        botAgentId: store.state.botAgentId,
        botStatus: store.status(values),
        error: errorText(err),
      };
    }
  });

  server.handle(fetchMediaRpc, async (input, { paseo }) => {
    await ready;
    return media.fetch(input, paseo);
  });
  server.handle(inspectMediaRpc, async (input, { paseo }) => {
    await ready;
    return media.inspect(input, paseo);
  });
  server.handle(readMediaChunkRpc, async (input, { paseo }) => {
    await ready;
    return media.chunk(input, paseo);
  });
  // Backward-compatible RPC for older clients, sharing the strict file policy.
  server.handle(readMediaRpc, async (input, { paseo }) => {
    await ready;
    try {
      const info = await media.inspect(input, paseo);
      if (info.size > 20 * 1024 * 1024) return { ok: false, error: "请更新客户端以分片加载大文件" };
      const chunks: Uint8Array[] = [];
      for (let offset = 0; offset < info.size; offset += 512 * 1024) {
        chunks.push(await media.chunk({ ...input, version: info.version, offset, length: Math.min(512 * 1024, info.size - offset) }, paseo));
      }
      return { ok: true, kind: info.kind, mime: info.mime, name: info.title, dataBase64: Buffer.concat(chunks).toString("base64") };
    } catch (err) { return { ok: false, blocked: true, error: errorText(err) }; }
  });

  server.handle(watchEventsSubscription, ({ sinceSeq }, context) => {
    const session: LiveSession = { paseo: context.paseo, signal: context.signal };
    if (!context.signal.aborted) {
      liveSessions.add(session);
      rebindHostObserver();
      context.signal.addEventListener(
        "abort",
        () => {
          liveSessions.delete(session);
          remoteHosts.invalidateOrigin(context.paseo);
          if (liveSessions.size === 0) {
            remoteHosts.markSnapshotStale();
          }
          if (observedSession === session) {
            observedSession = null;
            // Paseo disposes the shared API then aborts all subscriptions in one shutdown batch.
            queueMicrotask(rebindHostObserver);
          }
        },
        { once: true },
      );
    }
    void monitor.reconcile(context.paseo).catch(err => console.warn("[paseo-watch] reconcile failed:", errorText(err)));
    void remoteHosts.syncAll(context.paseo, context.signal).catch(err => console.warn("[paseo-watch] syncAll failed:", errorText(err)));
    store.subscribe(sinceSeq, e => context.push(e), context.signal);
    void context.push({ type: "counts", seq: store.state.seq, counts: store.counts(), activeEvents: store.activeAlertRefs() }).catch(() => {});
  });

  return async () => {
    clearInterval(reconcileTimer);
    bot.dispose();
    dutyApi = null;
    hostObserverUnsub?.();
    hostObserverUnsub = null;
    observedSession = null;
    liveSessions.clear();
    remoteHosts.dispose();
    cleanupSettings();
    await media.dispose();
  };
}
