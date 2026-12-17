/// <reference types="node" />
import type { PaseoApi } from "./server/paseo-types";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { verifyTimelineRepliesRpc } from "./shared/timeline-reply-origin";
import { buildWatchQuoteAttachmentItem, quoteSnippet } from "./shared/quote";
import {
  clearHandledRpc,
  dismissEventRpc,
  ensureNativeBotRpc,
  getBotSettingsRpc,
  getWatchStateRpc,
  getProjectThreadRpc, sendBotReplyRpc, answerDecisionRpc, dismissDecisionRpc,
  upsertMemoryRpc,
  deleteMemoryRpc,
  archiveGoalsRpc,
  readMediaRpc,
  replyAgentRpc,
  resetBotSessionRpc,
  resolvePermissionRpc,
  saveBotPersonaRpc,
  saveDispatchPoolRpc,
  searchQuoteAttachmentsRpc,
  sendBotMessageRpc,
  updateBotConfigRpc,
  watchEventsSubscription,
  watchSettings,
  WatchSettingsSchema,
} from "./shared/contracts";
import { WatchMedia } from "./server/media";
import { fetchMediaRpc, inspectMediaRpc, readMediaChunkRpc, cancelMediaRpc } from "./shared/media";
import { Store, errorText } from "./server/store";
import { Monitor, providers } from "./server/monitor";
import { Actions } from "./server/actions";
import { getProjectThread } from "./server/project-thread";
import { readConversation } from "./server/bot-conversation";
import { readConversationRpc, sendConversationRpc } from "./shared/conversation";
import { readHistory } from "./server/bot-history";
import { readBotHistoryRpc, recentConversationRpc, trimBotRpc } from "./shared/bot-history";
import { DutyBot } from "./server/bot";
import { RemoteHostWatcher, type BotForwardCallback } from "./server/remote-hosts";
import { deadline } from "./shared/network";
import { guardedRead } from "./server/network";
import { questionSubmissionError } from "./shared/questions";

export default function contribute(server: PluginServerContext) {
  const store = new Store();
  const settings = server.registerSettings(watchSettings);
  let values = WatchSettingsSchema.parse({});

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
    let sub: ReturnType<PaseoApi["hosts"]["observe"]> | null = null;
    try {
      sub = next.paseo.hosts.observe();
      let syncDebounce: ReturnType<typeof setTimeout> | null = null;
      const triggerSync = () => {
        if (syncDebounce) return;
        syncDebounce = setTimeout(() => {
          syncDebounce = null;
          const current = getLiveSession();
          if (current) {
            void remoteHosts
              .syncAll(current.paseo, current.signal, { queueIfBusy: true })
              .catch(err => console.warn("[paseo-watch] observer sync failed:", errorText(err)));
          }
        }, 1_000);
      };
      const unsub = sub.subscribe({
        snapshot: triggerSync,
        update: triggerSync,
      });
      const activeSub = sub;
      hostObserverUnsub = () => {
        if (syncDebounce) {
          clearTimeout(syncDebounce);
          syncDebounce = null;
        }
        try { unsub(); } catch { /* ignore */ }
        void activeSub.release().catch(() => {});
      };
    } catch (err) {
      if (sub) void sub.release().catch(() => {});
      console.warn("[paseo-watch] hosts.observe failed:", errorText(err));
    }
  };

  let syncAttention: (() => void) | undefined;
  let loadedSettings = false;
  const apply = (state: Awaited<ReturnType<typeof settings.read>>) => {
    if (state.status !== "ready") return;
    const old = store.config(values);
    const previousPersona = loadedSettings ? values.botPersona : store.state.botPersonaBase;
    // Preserve a pre-upgrade override on first load and record the host text it overrides.
    let personaPatch: { botPersonaOverride?: string | null } = {};
    if (previousPersona !== undefined && previousPersona !== state.values.botPersona) {
      personaPatch = { botPersonaOverride: null };
    } else if (!loadedSettings && previousPersona === undefined && store.state.botPersonaOverride !== null) {
      personaPatch = { botPersonaOverride: store.state.botPersonaOverride };
    }
    const previouslyForwarding = values.autoForwardToBot;
    values = state.values;
    store.trim(values.maxEvents);
    store.archiveForwardedCompletions();
    store.expireCompleted(values.completedAutoArchiveMinutes);
    if (!previouslyForwarding && values.autoForwardToBot) syncAttention?.();
    const current = store.config(values);
    if (
      personaPatch.botPersonaOverride !== undefined ||
      Object.keys(old).some(k => old[k as keyof typeof old] !== current[k as keyof typeof old])
    ) {
      store.botStatus(values, personaPatch);
    }
    loadedSettings = true;
  };

  const cleanupSettings = settings.subscribe(apply);
  let settingsRead: Promise<void> | null = null;
  const ready = () => {
    if (loadedSettings) return Promise.resolve();
    if (settingsRead) return settingsRead;
    settingsRead = guardedRead(settings, "initial-settings", () => settings.read(), 1_500).then(state => {
      if (!loadedSettings) apply(state);
      if (!loadedSettings) console.warn("[paseo-watch] settings not ready, using defaults");
    }).finally(() => { settingsRead = null; });
    return settingsRead;
  };
  void ready().catch(err => console.error("Watch settings:", errorText(err)));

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
  const bot = new DutyBot(store, () => values, monitor, actions, remoteHosts, media, () => !loadedSettings);
  botRef = bot;
  store.setTargetStalledHandler((paseo, target) => bot.notifyDispatchStalled(paseo, target));

  // Hooks and agent tools receive the plugin process's API (independent of UI subscriptions).
  let dutyApi: PaseoApi | null = null;
  const observeDuty = (paseo: PaseoApi) => {
    if (dutyApi === paseo) return;
    dutyApi = paseo;
    void monitor.reconcile(paseo);
    void remoteHosts.syncAll(paseo).catch(err => console.warn("[paseo-watch] duty sync:", errorText(err)));
  };
  monitor.register(server, ready, api => { dutyApi = api; });
  bot.register(server, observeDuty, ready);
  syncAttention = () => {
    const live = getLiveSession();
    const api = live?.paseo ?? dutyApi;
    if (!api) return;
    void monitor.reconcile(api);
    void remoteHosts.syncAll(api, live?.signal, { queueIfBusy: true }).catch(err => console.warn("[paseo-watch] sync:", errorText(err)));
  };

  const reconcileTimer = setInterval(() => {
    try {
      store.cleanMemories();
      const live = getLiveSession();
      const patrolApi = live?.paseo ?? dutyApi;
      if (patrolApi) {
        for (const target of Object.values(store.state.botTargets)) store.stallTarget(target.serverId, target.agentId, patrolApi);
        void bot.flushReceipts(patrolApi);
        bot.retryPendingForwards(patrolApi);
        bot.retryDispatchFailures(patrolApi);
        void bot.reconcileDecisionAnswers(patrolApi)?.catch(err => console.warn("[paseo-watch] decision reconciliation failed:", errorText(err)));
      }
      if (patrolApi) void bot.tickPatrol(patrolApi).catch(err => console.warn("[paseo-watch] patrol failed:", errorText(err)));
      if (live) {
        void monitor.reconcile(live.paseo).catch(err => console.warn("[paseo-watch] reconcile failed:", errorText(err)));
        if (!remoteHosts.isSnapshotFresh(9_500)) {
          void remoteHosts.syncAll(live.paseo, live.signal).catch(err => console.warn("[paseo-watch] syncAll failed:", errorText(err)));
        }
      } else if (dutyApi && (store.state.botAgentId || values.autoForwardToBot)) {
        void monitor.reconcile(dutyApi);
        if (!remoteHosts.isSnapshotFresh(9_500)) {
          void remoteHosts.syncAll(dutyApi).catch(err => console.warn("[paseo-watch] duty sync:", errorText(err)));
        }
      } else {
        store.expireCompleted(values.completedAutoArchiveMinutes);
      }
    } catch (err) {
      console.warn("[paseo-watch] reconcile timer error:", errorText(err));
    }
  }, 5_000);

  let inFlightLocalSummary: Promise<Awaited<ReturnType<Monitor["activeWithCounts"]>>> | null = null;
  let inFlightProviders: Promise<Awaited<ReturnType<typeof providers>>> | null = null;
  let cachedProviders: { options: Awaited<ReturnType<typeof providers>>; expires: number } | null = null;
  let cachedLocalSummary: Awaited<ReturnType<Monitor["activeWithCounts"]>> | null = null;
  let lastLocalSummaryAt: string | null = null;

  const loadLocalSummary = (paseo: PaseoApi) => {
    if (inFlightLocalSummary) return inFlightLocalSummary;
    const run = guardedRead(monitor, "summary", () => monitor.activeWithCounts(paseo), 6500).then(summary => {
      cachedLocalSummary = summary; lastLocalSummaryAt = new Date().toISOString(); return summary;
    }).finally(() => {
      if (inFlightLocalSummary === run) inFlightLocalSummary = null;
    });
    inFlightLocalSummary = run;
    return run;
  };

  const loadProviders = (paseo: PaseoApi) => {
    if (cachedProviders && cachedProviders.expires > Date.now()) {
      return Promise.resolve(cachedProviders.options);
    }
    if (inFlightProviders) return inFlightProviders;
    const run = guardedRead(monitor, "providers", () => providers(paseo), 8500)
      .then((options) => {
        cachedProviders = { options, expires: Date.now() + 30_000 };
        return options;
      })
      .finally(() => {
        if (inFlightProviders === run) inFlightProviders = null;
      });
    inFlightProviders = run;
    return run;
  };

  server.handle(getBotSettingsRpc, async ({ includeProviders, serverId }, { paseo }) => {
    await ready();
    let options: Awaited<ReturnType<typeof providers>> = [];
    if (includeProviders) {
      const target = await remoteHosts.apiFor(paseo, serverId);
      try { options = target.serverId ? await providers(target.api) : await loadProviders(paseo); }
      finally { await target.release(); }
    }
    return { pool: store.state.dispatchPool, persona: store.persona(values), providers: options };
  });

  server.handle(saveDispatchPoolRpc, ({ pool }) => {
    store.saveDispatchPool(pool);
    return { pool: store.state.dispatchPool };
  });

  server.handle(getWatchStateRpc, async ({ includeProviders }, { paseo }) => {
    await ready();
    const live = getLiveSession();
    const backgroundApi = live?.paseo ?? dutyApi;
    if (backgroundApi) {
      // Only trigger background remote refresh when stale; live timers & hooks already maintain state without feedback loops.
      if (!remoteHosts.isSnapshotFresh(15_000)) {
        void remoteHosts.syncAll(backgroundApi, live?.signal).catch(err => console.warn("[paseo-watch] syncAll failed:", errorText(err)));
      }
    } else if (!remoteHosts.isSnapshotFresh()) {
      // Only the RPC-scoped API is available. Finish its work before returning.
      const controller = new AbortController();
      // An ephemeral scope must stay alive for relay core reads and optional discovery.
      // Live subscribers keep the usual cached, non-blocking path above.
      try { await deadline(remoteHosts.syncAll(paseo, controller.signal, { cacheClients: false }), 65_000, undefined, () => controller.abort()); }
      catch { /* Return the latest per-host caches; cancellation prevents further pages. */ }
    }
    if (!live && values.autoForwardToBot) await deadline(monitor.reconcile(paseo), 1000).catch(() => {});
    let localStale = false;
    const [localSummary, options] = await Promise.all([
      loadLocalSummary(paseo).catch(() => {
        localStale = true;
        return cachedLocalSummary ?? { agents: [], running: 0, totalActive: 0, livePermission: 0, liveFailed: 0,
          localHostInfo: { serverId: store.localServerId || null, label: monitor.localHostLabel || "本机" } };
      }),
      includeProviders ? loadProviders(paseo).catch(() => cachedProviders?.options ?? []) : Promise.resolve([]),
    ]);
    store.setLocalLiveCounts(localStale ? 0 : localSummary.running, localSummary.totalActive, {
      serverId: localSummary.localHostInfo.serverId,
      hostLabel: localSummary.localHostInfo.label,
      stale: localStale,
      livePermission: localSummary.livePermission,
      liveFailed: localSummary.liveFailed,
    });
    const remoteAgents = remoteHosts.getCachedRemoteActiveAgents();
    store.cleanMemories();
    const { seq, botMessages, memories } = store.state;
    const events = store.attentionEvents();
    return {
      latestSeq: seq,
      countsRevision: store.counts().countsRevision,
      stale: localStale,
      lastSuccessAt: lastLocalSummaryAt,
      unreadCount: events.filter(e => !e.handled).length,
      localHostLabel: localSummary.localHostInfo.label,
      storageError: store.storageError,
      counts: store.counts(),
      events,
      botMessages,
      memories,
      botStatus: store.status(values),
      activeAgents: [...localSummary.agents, ...remoteAgents],
      providers: options,
    };
  });

  server.handle(upsertMemoryRpc, async (input) => {
    await ready();
    try { return { ok: true, ...store.upsertMemory({ ...input, source: "user" }) }; }
    catch (err) { return { ok: false, error: errorText(err) }; }
  });

  server.handle(deleteMemoryRpc, async (input) => {
    await ready();
    try { return { ok: true, deleted: store.deleteMemory(input).deleted }; }
    catch (err) { return { ok: false, error: errorText(err) }; }
  });

  server.handle(archiveGoalsRpc, async ({ targets }) => {
    await ready();
    try { return { ok: true, archived: store.archiveGoals(targets).map(m => m.key) }; }
    catch (err) { return { ok: false, error: errorText(err) }; }
  });

  server.handle(replyAgentRpc, async (input, { paseo }) => {
    try { return { ok: true, event: await actions.reply(paseo, input) }; }
    catch (err) {
      if (input.questionRequestId || input.answers) {
        console.warn("[paseo-watch] question submission failed", questionSubmissionError(err));
      }
      return { ok: false, error: errorText(err) };
    }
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

  server.handle(getProjectThreadRpc, async (input, { paseo }) => {
    try { await ready(); return await getProjectThread(store, paseo, input, remoteHosts); }
    catch (err) { return { ok: false, error: errorText(err), snapshotSeq: store.state.seq, projects: [], decisions: [], items: [], totalCount: 0, hiddenSystemCardCount: 0, hasMore: false }; }
  });

  server.handle(verifyTimelineRepliesRpc, async ({ candidates }) => {
    await ready();
    const botId = store.state.botAgentId;
    return { botId: botId ?? undefined, verified: botId ? candidates.flatMap(({ messageId, text }, index) =>
      (text.startsWith("[星台引用 ") || text.startsWith("[星台项目 ")) &&
      store.verifyReply(botId, messageId, text) ? [index] : []) : [] };
  });

  server.handle(sendBotReplyRpc, async (input, { paseo }) => {
    try { await ready(); return await bot.sendReply(paseo, input); }
    catch (err) { return { ok: false, error: errorText(err) }; }
  });

  server.handle(answerDecisionRpc, async (input, { paseo }) => {
    try { await ready(); const result = await bot.answerDecision(paseo, input); return { ...result, seq: store.state.seq }; }
    catch (err) { return { ok: false, error: errorText(err) }; }
  });

  server.handle(dismissDecisionRpc, async input => {
    try { await ready(); const result = await bot.dismissDecision(input); return { ...result, seq: store.state.seq }; }
    catch (err) { return { ok: false, error: errorText(err) }; }
  });

  server.handle(searchQuoteAttachmentsRpc, async ({ query }, { paseo }) => {
    await ready();
    const needle = query.trim().toLowerCase();
    const items: ReturnType<typeof buildWatchQuoteAttachmentItem>[] = [];
    const seenIds = new Set<string>();
    const liveLocalNames = new Map<string, string>();
    try {
      const wsPage = await paseo?.workspaces?.list?.({ page: { limit: 100 } });
      for (const ws of wsPage?.entries ?? []) {
        if (ws?.id && ws?.name?.trim()) liveLocalNames.set(ws.id, ws.name.trim());
      }
    } catch { /* best-effort live workspace name lookup */ }
    const projectLabelForKey = (key?: string): string | undefined => {
      if (!key) return undefined;
      try {
        const parsed: unknown = JSON.parse(key);
        if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[1] === "string") {
          const sid = typeof parsed[0] === "string" ? parsed[0] : null;
          if (sid === null && liveLocalNames.has(parsed[1])) return liveLocalNames.get(parsed[1]);
          const live = store.getLiveWorkspaceName(sid, parsed[1]);
          if (live?.name?.trim()) return live.name.trim();
        }
      } catch { /* non-JSON project key */ }
      const eventMatch = store.state.events.find(e => store.projectKey(e.serverId, e.workspaceId) === key && e.workspaceName?.trim());
      if (eventMatch?.workspaceName?.trim()) return eventMatch.workspaceName.trim();
      const targetMatch = Object.values(store.state.botTargets).find(t => (t.projectKey === key || store.projectKey(t.serverId, t.workspaceId) === key) && t.workspaceName?.trim());
      if (targetMatch?.workspaceName?.trim()) return targetMatch.workspaceName.trim();
      return undefined;
    };
    const pushItem = (item: ReturnType<typeof buildWatchQuoteAttachmentItem>, searchable: string) => {
      if (!item || seenIds.has(item.id)) return;
      if (needle && !searchable.toLowerCase().includes(needle)) return;
      seenIds.add(item.id);
      items.push(item);
    };

    const botId = store.state.botAgentId;
    const recentIndex = store.state.botMessageIndex
      .filter(entry => !entry.watchPending && (!botId || entry.watchBotId === botId) && entry.snippetPreview.trim())
      .slice(-80)
      .reverse();
    for (const entry of recentIndex) {
      if (items.length >= 20) break;
      const pk = entry.projectKeys.length === 1 ? entry.projectKeys[0] : undefined;
      const projLabel = projectLabelForKey(pk);
      const item = buildWatchQuoteAttachmentItem(
        {
          refId: entry.messageId,
          role: entry.role,
          kind: "reply",
          snippet: quoteSnippet(entry.snippetPreview),
          ...(pk ? { projectKey: pk } : {}),
        },
        { projectLabel: projLabel },
      );
      pushItem(item, `${entry.snippetPreview} ${projLabel ?? ""} ${item?.identifier ?? ""}`);
    }

    if (items.length < 20) {
      for (const ev of store.state.events.slice(-40).reverse()) {
        if (items.length >= 20) break;
        const snippet = quoteSnippet(ev.summary || ev.detail || ev.agentTitle);
        if (!snippet) continue;
        const pk = store.projectKey(ev.serverId, ev.workspaceId) ?? undefined;
        const liveName =
          (ev.serverId === null && ev.workspaceId ? liveLocalNames.get(ev.workspaceId) : undefined) ||
          (ev.workspaceId ? store.getLiveWorkspaceName(ev.serverId, ev.workspaceId)?.name : undefined);
        const projLabel = liveName?.trim() || ev.workspaceName?.trim() || undefined;
        const item = buildWatchQuoteAttachmentItem(
          {
            refId: `event:${ev.id}`,
            role: "card",
            kind: "reply",
            snippet,
            ...(pk ? { projectKey: pk } : {}),
          },
          { projectLabel: projLabel, sourceLabel: ev.agentTitle },
        );
        pushItem(item, `${ev.agentTitle} ${snippet} ${projLabel ?? ""} ${ev.hostLabel ?? ""}`);
      }
    }

    return { items: items.filter((x): x is NonNullable<typeof x> => x !== null) };
  });

  server.handle(sendBotMessageRpc, async (input, { paseo }) => {
    await ready();
    return bot.send(paseo, input);
  });

  server.handle(updateBotConfigRpc, async (input, { paseo }) => {
    await ready();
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

  server.handle(readConversationRpc, ({ before }, { paseo }) => readConversation(store, paseo, before));
  server.handle(sendConversationRpc, async (input, { paseo }) => {
    await ready();
    return bot.sendConversation(paseo, input);
  });

  server.handle(trimBotRpc, async ({ botAgentId, manual }, { paseo }) => {
    try {
      await ready();
      const result = await bot.trimHistory(paseo, botAgentId, manual);
      return result.status === "rotated" ? { status: result.status, botAgentId: result.botAgentId } : result;
    } catch { return { status: "unavailable" as const }; }
  });
  server.handle(recentConversationRpc, ({ botAgentId, offset }, { paseo }) => bot.recentPage(paseo, botAgentId, offset));

  server.handle(readBotHistoryRpc, async ({ cursor }, { paseo }) => {
    try { return await readHistory(store, paseo, cursor); }
    catch { return { ok: false, entries: [] }; }
  });

  server.handle(ensureNativeBotRpc, async ({ recreate, openWatchtower }, { paseo }) => {
    try {
      await ready().catch(err => console.warn("[paseo-watch] Bot ensure settings fallback:", errorText(err)));
      const { workspaceId, botAgentId } = openWatchtower && !recreate
        ? await bot.openWatchtower(paseo) : await bot.ensureNative(paseo, Boolean(recreate));
      return { ok: true, workspaceId, botAgentId, botStatus: store.status(values) };
    } catch (err) {
      return { ok: false, workspaceId: null, botAgentId: null, botStatus: store.status(values), error: errorText(err) };
    }
  });

  server.handle(saveBotPersonaRpc, async (input, { paseo }) => {
    await ready();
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
    await ready();
    return media.fetch(input, paseo);
  });
  server.handle(cancelMediaRpc, input => media.cancel(input.transferId));
  server.handle(inspectMediaRpc, async (input, { paseo }) => {
    await ready();
    return media.inspect(input, paseo);
  });
  server.handle(readMediaChunkRpc, async (input, { paseo }) => {
    await ready();
    return media.chunk(input, paseo);
  });
  // Backward-compatible RPC for older clients, sharing the strict file policy.
  server.handle(readMediaRpc, async (input, { paseo }) => {
    await ready();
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
    if (context.signal.aborted) return Promise.resolve();
    const lifetime = new AbortController();
    const session: LiveSession = { paseo: context.paseo, signal: lifetime.signal };
    liveSessions.add(session);
    rebindHostObserver();
    void monitor.reconcile(context.paseo).catch(err => console.warn("[paseo-watch] reconcile failed:", errorText(err)));
    void remoteHosts.syncAll(context.paseo, session.signal).catch(err => console.warn("[paseo-watch] syncAll failed:", errorText(err)));
    return new Promise<void>((resolve, reject) => {
      // Store closes on failed pushes and queue overflow as well as SDK abort.
      const finish = (error?: Error) => {
        lifetime.abort();
        liveSessions.delete(session);
        remoteHosts.releaseAbortedClients();
        if (!liveSessions.size) remoteHosts.markSnapshotStale();
        if (observedSession === session) {
          observedSession = null;
          // Allow all subscriptions in the same SDK shutdown batch to close first.
          queueMicrotask(rebindHostObserver);
        }
        if (error) reject(error); else resolve();
      };
      if (context.signal.aborted) finish();
      else store.subscribe(sinceSeq, e => context.push(e), context.signal, finish);
    });
  });

  console.log("[paseo-watch] reconnect recovery ready",
    { pendingForwards: store.state.events.filter(e => !!e.pendingForward).length,
      openRequests: store.state.events.filter(e => e.permission && !e.handled).length });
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
    try {
      await media.dispose();
    } catch (err) {
      console.warn("[paseo-watch] media dispose failed:", errorText(err));
    } finally {
      store.dispose();
    }
  };
}
