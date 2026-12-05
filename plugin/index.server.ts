/// <reference types="node" />
import { open as openFile, realpath } from "node:fs/promises";
import { basename, extname, isAbsolute, relative } from "node:path";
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
  const bot = new DutyBot(store, () => values, monitor, actions, remoteHosts);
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

  const MEDIA_MIME_MAP: Record<string, { kind: "image" | "video" | "audio" | "pdf"; mime: string; maxBytes: number }> = {
    ".png": { kind: "image", mime: "image/png", maxBytes: 12 * 1024 * 1024 },
    ".jpg": { kind: "image", mime: "image/jpeg", maxBytes: 12 * 1024 * 1024 },
    ".jpeg": { kind: "image", mime: "image/jpeg", maxBytes: 12 * 1024 * 1024 },
    ".webp": { kind: "image", mime: "image/webp", maxBytes: 12 * 1024 * 1024 },
    ".gif": { kind: "image", mime: "image/gif", maxBytes: 12 * 1024 * 1024 },
    ".bmp": { kind: "image", mime: "image/bmp", maxBytes: 12 * 1024 * 1024 },
    ".svg": { kind: "image", mime: "image/svg+xml", maxBytes: 4 * 1024 * 1024 },
    ".avif": { kind: "image", mime: "image/avif", maxBytes: 12 * 1024 * 1024 },
    ".mp4": { kind: "video", mime: "video/mp4", maxBytes: 20 * 1024 * 1024 },
    ".webm": { kind: "video", mime: "video/webm", maxBytes: 20 * 1024 * 1024 },
    ".mov": { kind: "video", mime: "video/quicktime", maxBytes: 20 * 1024 * 1024 },
    ".m4v": { kind: "video", mime: "video/x-m4v", maxBytes: 20 * 1024 * 1024 },
    ".mp3": { kind: "audio", mime: "audio/mpeg", maxBytes: 20 * 1024 * 1024 },
    ".wav": { kind: "audio", mime: "audio/wav", maxBytes: 20 * 1024 * 1024 },
    ".ogg": { kind: "audio", mime: "audio/ogg", maxBytes: 20 * 1024 * 1024 },
    ".m4a": { kind: "audio", mime: "audio/mp4", maxBytes: 20 * 1024 * 1024 },
    ".flac": { kind: "audio", mime: "audio/flac", maxBytes: 20 * 1024 * 1024 },
    ".pdf": { kind: "pdf", mime: "application/pdf", maxBytes: 20 * 1024 * 1024 },
  };

  function normalizeMediaFilePath(raw: string): string {
    let p = raw.trim().split(/[?#]/)[0] ?? "";
    if (/^file:\/\//i.test(p)) {
      p = p.replace(/^file:\/\//i, "");
      if (/^\/[a-zA-Z]:/.test(p)) p = p.slice(1);
      try { p = decodeURIComponent(p); } catch { /* ignore */ }
    }
    return p;
  }

  const isWithinCanonicalRoot = (resolvedFile: string, resolvedRoot: string): boolean => {
    const caseInsensitive = process.platform === "win32";
    const fileCmp = caseInsensitive ? resolvedFile.toLowerCase() : resolvedFile;
    const rootCmp = caseInsensitive ? resolvedRoot.toLowerCase() : resolvedRoot;
    const rel = relative(rootCmp, fileCmp);
    if (!rel) return false;
    return rel !== ".." && !rel.startsWith("..\\") && !rel.startsWith("../") && !isAbsolute(rel);
  };

  // Mirror FanFrame's workspace-root + extraAllowedDirs + opt-in allowAllPaths media access containment.
  server.handle(readMediaRpc, async ({ path: rawPath, serverId, agentId, eventId }, { paseo }) => {
    await ready;
    const ev = eventId ? store.state.events.find(e => e.id === eventId) : undefined;
    if (await remoteHosts.normalizeHost(paseo, serverId) || await remoteHosts.normalizeHost(paseo, ev?.serverId)) {
      return { ok: false, error: "该媒体文件位于远程主机，请点击“打开原对话”查看" };
    }
    const cleanPath = normalizeMediaFilePath(rawPath);
    if (!isAbsolute(cleanPath)) {
      return { ok: false, error: "媒体路径必须为绝对路径" };
    }
    const ext = extname(cleanPath).toLowerCase();
    const spec = MEDIA_MIME_MAP[ext];
    if (!spec) {
      return { ok: false, error: `暂不支持内嵌预览该文件类型 (${ext || "未知"})` };
    }

    let resolvedFile: string;
    if (values.mediaAllowAllPaths === true) {
      try {
        resolvedFile = await realpath(cleanPath);
      } catch {
        return { ok: false, error: "无法读取媒体文件：文件不存在或无访问权限" };
      }
    } else {
      const targetAgentId = ev?.agentId ?? agentId ?? null;
      const targetWorkspaceId = ev?.workspaceId ?? null;

      const candidateRoots: string[] = [];
      if (targetAgentId) {
        const agentRef = paseo.agents.ref(targetAgentId);
        let cwd = agentRef.cwd;
        if (!cwd) {
          const refreshed = await agentRef.refresh().catch(() => null);
          cwd = refreshed?.agent.cwd ?? agentRef.cwd;
        }
        if (cwd) candidateRoots.push(cwd);
      }
      if (candidateRoots.length === 0 && targetWorkspaceId) {
        const ws = await paseo.workspaces.ref(targetWorkspaceId).refresh().catch(() => null);
        if (ws?.workspaceDirectory) candidateRoots.push(ws.workspaceDirectory);
      }
      for (const dir of values.mediaExtraAllowedDirs ?? []) {
        const normalized = normalizeMediaFilePath(dir);
        if (normalized && isAbsolute(normalized)) candidateRoots.push(normalized);
      }

      if (candidateRoots.length === 0) {
        return {
          ok: false,
          blocked: true,
          error: "无法校验该对话的工作区目录，请在观星台设置中配置允许的额外目录",
        };
      }

      const canonicalRoots: string[] = [];
      for (const root of candidateRoots) {
        try {
          canonicalRoots.push(await realpath(root));
        } catch {
          // Ignore inaccessible roots.
        }
      }
      if (canonicalRoots.length === 0) {
        return { ok: false, blocked: true, error: "无法解析可访问的工作区根目录" };
      }

      try {
        resolvedFile = await realpath(cleanPath);
      } catch {
        const lexicallyAllowed = candidateRoots.some(root => isWithinCanonicalRoot(cleanPath, root));
        if (!lexicallyAllowed) {
          return {
            ok: false,
            blocked: true,
            error: "该文件位于当前工作区外，可在观星台设置中将其目录加入白名单后预览",
          };
        }
        return { ok: false, error: "无法读取媒体文件：文件不存在或无访问权限" };
      }

      if (!canonicalRoots.some(root => isWithinCanonicalRoot(resolvedFile, root))) {
        return {
          ok: false,
          blocked: true,
          error: "该文件位于当前工作区外，可在观星台设置中将其目录加入白名单后预览",
        };
      }
    }

    let handle: Awaited<ReturnType<typeof openFile>> | null = null;
    try {
      handle = await openFile(resolvedFile, "r");
      const st = await handle.stat();
      if (!st.isFile()) return { ok: false, error: "目标不是有效文件" };
      if (st.size > spec.maxBytes) {
        return {
          ok: false,
          kind: spec.kind,
          mime: spec.mime,
          name: basename(resolvedFile),
          error: `文件较大 (${(st.size / 1024 / 1024).toFixed(1)} MB)，请打开原对话查看`,
        };
      }
      const buf = Buffer.alloc(st.size);
      let offset = 0;
      while (offset < st.size) {
        const { bytesRead } = await handle.read(buf, offset, st.size - offset, offset);
        if (bytesRead <= 0) break;
        offset += bytesRead;
      }
      const exact = offset === st.size ? buf : buf.subarray(0, offset);
      return {
        ok: true,
        kind: spec.kind,
        mime: spec.mime,
        name: basename(resolvedFile),
        dataBase64: exact.toString("base64"),
      };
    } catch (err) {
      return { ok: false, error: `无法读取媒体文件：${errorText(err)}` };
    } finally {
      await handle?.close().catch(() => {});
    }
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

  return () => {
    clearInterval(reconcileTimer);
    bot.dispose();
    dutyApi = null;
    hostObserverUnsub?.();
    hostObserverUnsub = null;
    observedSession = null;
    liveSessions.clear();
    remoteHosts.dispose();
    cleanupSettings();
  };
}
