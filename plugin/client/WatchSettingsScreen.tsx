import {
  type PluginSurfaceProps,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import {
  Icon,
  Loading,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ViewStyle,
} from "react-native";
import {
  deleteMemoryRpc,
  getBotSettingsRpc,
  getWatchStateRpc,
  saveBotPersonaRpc,
  saveDispatchPoolRpc,
  updateBotConfigRpc,
  upsertMemoryRpc,
  watchSettings,
  type DispatchPool,
  type WatchMemoryCategory,
  type WatchMemoryItem,
  type WatchSettings,
} from "../shared/contracts";
import {
  DispatchPoolEditor,
  type DispatchPoolHostChoice,
} from "./DispatchPoolEditor";
import { WatchMemoryPanel } from "./WatchMemoryPanel";
import { FALLBACK_ROWS, MAX_COMPACTIONS, trimBotRpc } from "../shared/bot-history";
import { WatchHistoryPanel } from "./WatchHistoryPanel";
import { dispatchPoolsEqual, normalizeDispatchPool } from "./dispatchPoolModel";
import { watchProjectMetaQueryKey, watchStateQueryKey } from "./useWatchStore";
import { ensureWatchCardStyles } from "./web";

const NO_OUTLINE_WEB =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0, boxShadow: "none" } as unknown as ViewStyle)
    : undefined;

function pickSafeDefaultMode(modes: ReadonlyArray<{ id: string }>): string {
  const safePreferred = modes.find((m) => m.id === "auto" || m.id === "default");
  if (safePreferred) return safePreferred.id;
  const nonDangerous = modes.find(
    (m) => m.id !== "full-access" && m.id !== "bypassPermissions",
  );
  return nonDangerous?.id ?? modes[0]?.id ?? "";
}

const DISPATCH_MODE_PRESETS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "default", label: "跟随目标会话的确认规则" },
  { value: "accept-edits", label: "Accept edits（自动允许编辑）" },
  { value: "plan", label: "Plan（先规划后执行）" },
  { value: "full-access", label: "Full access（全权免确认）" },
];

function parseExtraMediaDirs(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\r\n;]+/)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function WatchSettingsScreen({ theme, layout, host, onTrimmed }: PluginSurfaceProps & {
  onTrimmed: (previousId: string, agentId: string, options?: { manual?: boolean; baseSeq?: number }) => Promise<void>;
}) {
  const trimBot = useRpc(trimBotRpc);
  const [trimming, setTrimming] = useState(false);
  const [trimFeedback, setTrimFeedback] = useState("");
  const [historyVersion, setHistoryVersion] = useState(0);
  const mountedRef = useRef(true);
  const activeHostIdRef = useRef(host.id);
  activeHostIdRef.current = host.id;
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const settings = useSettings(watchSettings);
  const toast = useToast();
  const queryClient = useQueryClient();
  const getWatchState = useRpc(getWatchStateRpc);
  const getBotSettings = useRpc(getBotSettingsRpc);
  const saveBotPersona = useRpc(saveBotPersonaRpc);
  const saveDispatchPool = useRpc(saveDispatchPoolRpc);
  const updateBotConfig = useRpc(updateBotConfigRpc);
  const upsertMemory = useRpc(upsertMemoryRpc);
  const deleteMemory = useRpc(deleteMemoryRpc);

  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles(theme.colors);
  }, [theme.colors]);

  // Fast initial load of effective persona & saved dispatch pool (no provider probe delay).
  const botSettingsQuery = useQuery({
    queryKey: ["paseo-watch", "bot-settings", host.id],
    queryFn: () => getBotSettings({}),
    staleTime: 15_000,
  });

  // Catalog host selector (defaults to null = local host).
  const [catalogServerId, setCatalogServerId] = useState<string | null>(null);

  // Full provider/model/thinkingOptions catalog for dispatch pool (and local bot model options).
  const catalogQuery = useQuery({
    queryKey: ["paseo-watch", "bot-settings-catalog", host.id, catalogServerId ?? "__local__"],
    queryFn: () =>
      getBotSettings({
        includeProviders: true,
        ...(catalogServerId ? { serverId: catalogServerId } : {}),
      }),
    staleTime: 30_000,
  });

  // Always keep local host providers available for Bot's own Provider/Model dropdowns.
  const localCatalogQuery = useQuery({
    queryKey: ["paseo-watch", "bot-settings-catalog", host.id, "__local__"],
    queryFn: () => getBotSettings({ includeProviders: true }),
    staleTime: 30_000,
  });

  // Lightweight state snapshot for memories & known remote hosts list.
  const watchStateQuery = useQuery({
    queryKey: ["paseo-watch", "settings-watch-state", host.id],
    queryFn: () => getWatchState({ includeProviders: false }),
    staleTime: 20_000,
  });

  // Host settings form state
  const [draft, setDraft] = useState<WatchSettings | null>(null);
  const [maxEventsText, setMaxEventsText] = useState("120");
  const [autoArchiveText, setAutoArchiveText] = useState("30");
  const [extraMediaDirsText, setExtraMediaDirsText] = useState("");
  const [mediaDirsFocused, setMediaDirsFocused] = useState(false);
  const settingsBaseline = useRef<{ hostId: string; values: WatchSettings } | null>(null);
  const [numberErrors, setNumberErrors] = useState<{ max?: string; archive?: string }>({});
  const [maxInputVersion, setMaxInputVersion] = useState(0);
  const [resetDraftVersion, setResetDraftVersion] = useState(0);
  const [archiveInputVersion, setArchiveInputVersion] = useState(0);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [savedFeedback, setSavedFeedback] = useState<string | null>(null);

  // Persona editor state (backed by watch.get-bot-settings + watch.save-bot-persona)
  const [personaInitialized, setPersonaInitialized] = useState(false);
  const [savedPersona, setSavedPersona] = useState("");
  const [personaDraft, setPersonaDraft] = useState("");
  const [personaFocused, setPersonaFocused] = useState(false);
  const [savingPersona, setSavingPersona] = useState(false);
  const [personaError, setPersonaError] = useState<string | null>(null);
  const [personaFeedback, setPersonaFeedback] = useState<string | null>(null);
  const personaDirtyRef = useRef(false);

  // Dispatch pool editor state (backed by watch.get-bot-settings + watch.save-dispatch-pool)
  const [poolInitialized, setPoolInitialized] = useState(false);
  const [savedPool, setSavedPool] = useState<DispatchPool>([]);
  const [poolDraft, setPoolDraft] = useState<DispatchPool>([]);
  const [savingPool, setSavingPool] = useState(false);
  const [manualCatalogRefreshing, setManualCatalogRefreshing] = useState(false);
  const [poolError, setPoolError] = useState<string | null>(null);
  const [poolFeedback, setPoolFeedback] = useState<string | null>(null);
  const poolDirtyRef = useRef(false);

  // Memory state
  const [savingMemory, setSavingMemory] = useState(false);
  const [deletingMemoryId, setDeletingMemoryId] = useState<string | null>(null);

  const personaDirty = personaInitialized && personaDraft !== savedPersona;
  personaDirtyRef.current = personaDirty;

  const poolDirty = poolInitialized && !dispatchPoolsEqual(poolDraft, savedPool);
  poolDirtyRef.current = poolDirty;

  // Reset local editor baselines when switching host.
  useEffect(() => {
    setCatalogServerId(null);
    setPersonaInitialized(false);
    setPoolInitialized(false);
    setPersonaError(null);
    setPersonaFeedback(null);
    setPoolError(null);
    setPoolFeedback(null);
    setTrimming(false);
    setTrimFeedback("");
  }, [host.id]);

  // Adopt updated saved fields unless the user has edited that field locally.
  useEffect(() => {
    if (settings.status !== "ready") return;
    const next = settings.values;
    const previous = settingsBaseline.current;
    const prior = previous?.hostId === host.id ? previous.values : null;
    settingsBaseline.current = { hostId: host.id, values: next };
    setDraft((local) => {
      if (!prior || !local) return next;
      const merged = { ...next };
      const retain = <K extends keyof WatchSettings>(key: K) => {
        if (JSON.stringify(local[key]) !== JSON.stringify(prior[key])) merged[key] = local[key];
      };
      (Object.keys(local) as (keyof WatchSettings)[]).forEach(retain);
      return merged;
    });
    const nextMax = String(next.maxEvents);
    const nextArchive = String(next.completedAutoArchiveMinutes ?? 30);
    if ((!prior || maxEventsText === String(prior.maxEvents)) && (!prior || maxEventsText !== nextMax)) {
      setMaxEventsText(nextMax);
      setMaxInputVersion((v) => v + 1);
    }
    if ((!prior || autoArchiveText === String(prior.completedAutoArchiveMinutes ?? 30)) && (!prior || autoArchiveText !== nextArchive)) {
      setAutoArchiveText(nextArchive);
      setArchiveInputVersion((v) => v + 1);
    }
    if (!prior || extraMediaDirsText === (prior.mediaExtraAllowedDirs ?? []).join("\n")) {
      setExtraMediaDirsText((next.mediaExtraAllowedDirs ?? []).join("\n"));
    }
    if (!prior) setNumberErrors({});
  }, [host.id, resetDraftVersion, settings.status, settings.status === "ready" ? settings.revision : ""]);

  // Async persona & pool initialization + safe background refresh (never clobber active drafts).
  const latestBotSettings = botSettingsQuery.data ?? catalogQuery.data;
  useEffect(() => {
    if (!latestBotSettings) return;
    if (!personaInitialized || !personaDirtyRef.current) {
      setSavedPersona(latestBotSettings.persona);
      setPersonaDraft(latestBotSettings.persona);
      setPersonaInitialized(true);
    } else {
      setSavedPersona(latestBotSettings.persona);
    }
    if (!poolInitialized || !poolDirtyRef.current) {
      setSavedPool(latestBotSettings.pool);
      setPoolDraft(latestBotSettings.pool);
      setPoolInitialized(true);
    } else {
      setSavedPool(latestBotSettings.pool);
    }
  }, [latestBotSettings, personaInitialized, poolInitialized]);

  const localProviders = localCatalogQuery.data?.providers ?? [];
  const catalogProviders = catalogQuery.data?.providers ?? localProviders;

  const hostChoices = useMemo<DispatchPoolHostChoice[]>(() => {
    const hosts = watchStateQuery.data?.counts.hosts ?? [];
    if (hosts.length <= 1) return [];
    const list: DispatchPoolHostChoice[] = [
      {
        serverId: null,
        label: watchStateQuery.data?.localHostLabel || host.label || "本机",
      },
    ];
    for (const h of hosts) {
      if (h.authoritative) continue;
      if (list.some((item) => item.serverId === h.serverId)) continue;
      list.push({ serverId: h.serverId, label: h.hostLabel || h.serverId });
    }
    return list;
  }, [host.label, watchStateQuery.data?.counts.hosts, watchStateQuery.data?.localHostLabel]);

  const providerOptions = useMemo(() => {
    const list = localProviders.map((p) => ({
      value: p.id,
      label: p.available ? p.label : `${p.label} (不可用)`,
    }));
    if (draft?.botProvider && !list.some((p) => p.value === draft.botProvider)) {
      list.unshift({ value: draft.botProvider, label: draft.botProvider });
    }
    if (list.length === 0) {
      list.push({ value: "codex", label: "codex" });
    }
    return list;
  }, [draft?.botProvider, localProviders]);

  const selectedProvider = useMemo(
    () => localProviders.find((p) => p.id === draft?.botProvider),
    [draft?.botProvider, localProviders],
  );

  const modelOptions = useMemo(() => {
    const list = [{ value: "", label: "默认模型" }];
    for (const model of selectedProvider?.models ?? []) {
      list.push({ value: model.id, label: model.label });
    }
    if (draft?.botModel && !list.some((m) => m.value === draft.botModel)) {
      list.push({ value: draft.botModel, label: draft.botModel });
    }
    return list;
  }, [draft?.botModel, selectedProvider?.models]);

  const modeOptions = useMemo(() => {
    const list = [{ value: "", label: "默认模式" }];
    for (const m of selectedProvider?.modes ?? []) {
      list.push({ value: m.id, label: m.label });
    }
    if (draft?.botModeId && !list.some((m) => m.value === draft.botModeId)) {
      list.push({ value: draft.botModeId, label: draft.botModeId });
    }
    return list;
  }, [draft?.botModeId, selectedProvider?.modes]);

  const thinkingOptions = useMemo(() => {
    const model = selectedProvider?.models.find((m) => m.id === draft?.botModel);
    const list = [{ value: "", label: "默认" }];
    for (const opt of model?.thinkingOptions ?? []) {
      list.push({ value: opt, label: opt });
    }
    if (
      draft?.botThinkingOptionId &&
      !list.some((t) => t.value === draft.botThinkingOptionId)
    ) {
      list.push({ value: draft.botThinkingOptionId, label: draft.botThinkingOptionId });
    }
    return list;
  }, [draft?.botModel, draft?.botThinkingOptionId, selectedProvider?.models]);

  const dispatchModeOptions = useMemo(() => {
    const list = [...DISPATCH_MODE_PRESETS];
    const current = draft?.dispatchModeId?.trim();
    if (current && !list.some((item) => item.value === current)) {
      list.push({ value: current, label: current });
    }
    return list;
  }, [draft?.dispatchModeId]);

  if (settings.status === "loading" || (settings.status === "ready" && !draft)) {
    return (
      <View style={styles.root}>
        <Loading />
      </View>
    );
  }

  if (settings.status === "error" || settings.status === "invalid") {
    return (
      <View
        testID="pw-settings-error"
        style={[
          styles.errorContainer,
          {
            paddingVertical: layout.compact ? 12 : 16,
          },
        ]}
      >
        <Text style={[styles.errorHeading, { color: theme.colors.statusDanger }]}>
          配置读取失败
        </Text>
        <Text style={[styles.errorDetail, { color: theme.colors.foregroundMuted }]}>
          请重新加载设置，或在确认后恢复默认值。
        </Text>
        <View style={styles.errorActions}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void settings.reload();
            }}
            style={[
              styles.button,
              NO_OUTLINE_WEB,
              {
                backgroundColor: theme.colors.surface1,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
            <Text style={[styles.buttonText, { color: theme.colors.foreground }]}>
              重新加载
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void settings.reset();
            }}
            style={[
              styles.button,
              NO_OUTLINE_WEB,
              {
                backgroundColor: theme.colors.surface1,
                borderColor: theme.colors.statusDanger,
              },
            ]}
          >
            <Icon name="RotateCcw" size={14} color={theme.colors.statusDanger} />
            <Text style={[styles.buttonText, { color: theme.colors.statusDanger }]}>
              恢复默认
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const currentDraft = draft!;
  const savedValues = settings.values;
  const revision = settings.revision;

  const parsedExtraDirs = parseExtraMediaDirs(extraMediaDirsText);
  // Host-settings dirty check deliberately excludes botPersona (saved via saveBotPersonaRpc).
  const isHostSettingsDirty =
    JSON.stringify({ ...currentDraft, botPersona: savedValues.botPersona }) !==
      JSON.stringify(savedValues) ||
    maxEventsText.trim() !== String(savedValues.maxEvents) ||
    autoArchiveText.trim() !== String(savedValues.completedAutoArchiveMinutes ?? 30) ||
    JSON.stringify(parsedExtraDirs) !== JSON.stringify(savedValues.mediaExtraAllowedDirs ?? []);

  async function handleTrim() {
    if (trimming) return;
    const startedHostId = host.id;
    const isStillActive = () => mountedRef.current && activeHostIdRef.current === startedHostId;
    setTrimming(true);
    setTrimFeedback("");
    try {
      const state = await getWatchState({ includeProviders: false });
      const botAgentId = state.botStatus.botAgentId;
      if (!botAgentId) {
        if (isStillActive()) setTrimFeedback("尚未建立观星 Bot 对话。");
        return;
      }
      const result = await trimBot({ botAgentId, manual: true });
      if (result.status === "busy") {
        if (isStillActive()) setTrimFeedback("对话正在更新，请在当前回合结束后重试。");
        return;
      }
      if (result.status === "retained") {
        if (isStillActive()) setTrimFeedback("当前对话都在保留范围内，无需裁剪。");
        return;
      }
      if (result.status !== "rotated" || !result.botAgentId) {
        if (isStillActive()) setTrimFeedback("无法核对完整对话，已保留原会话。");
        return;
      }
      void queryClient.invalidateQueries({ queryKey: ["paseo-watch", "settings-watch-state", startedHostId] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-watch", "state", startedHostId] });
      void queryClient.invalidateQueries({ queryKey: watchProjectMetaQueryKey(startedHostId) });
      const stillActive = isStillActive();
      if (stillActive) {
        setHistoryVersion(v => v + 1);
        setTrimFeedback("已裁剪。近期对话可在新会话的恢复卡中查看。");
      }
      try { await onTrimmed(botAgentId, result.botAgentId, { manual: stillActive, baseSeq: state.latestSeq }); }
      catch { if (isStillActive()) setTrimFeedback("已裁剪，请重新打开观星台查看近期对话。"); }
    } catch { if (isStillActive()) setTrimFeedback("暂时无法确认裁剪结果，请重新打开观星台核对。"); }
    finally { if (isStillActive()) setTrimming(false); }
  }

  async function handleSavePersona(recreateBot: boolean) {
    setPersonaError(null);
    setPersonaFeedback(null);
    setSavingPersona(true);
    try {
      const res = await saveBotPersona({
        persona: personaDraft,
        recreateBot,
      });
      if (!res.ok) {
        let msg = "未能保存人格设定，草稿已保留。请重试。";
        try {
          const latest = await getBotSettings({});
          setSavedPersona(latest.persona);
          setPersonaInitialized(true);
          if (latest.persona === personaDraft) {
            msg = recreateBot
              ? "人格设定已保存，但未能在新会话中应用。请重试。"
              : "人格设定已保存，但未能打开观星 Bot 会话。";
          }
        } catch {
          msg = "未能确认保存结果，草稿已保留。请重试。";
        }
        setPersonaError(msg);
        toast.error(msg);
        return;
      }
      const persisted = res.botStatus.persona ?? personaDraft;
      setSavedPersona(persisted);
      setPersonaDraft(persisted);
      setPersonaInitialized(true);
      const msg = recreateBot ? "人格设定已保存，已在新会话中应用" : "人格设定已保存";
      setPersonaFeedback(msg);
      toast.show(msg, { variant: "success" });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["paseo-watch", "bot-settings", host.id] }),
        queryClient.invalidateQueries({ queryKey: watchStateQueryKey(host.id, true) }),
        queryClient.invalidateQueries({ queryKey: watchStateQueryKey(host.id, false) }),
      ]);
    } catch (err) {
      const msg = "无法保存人格设定，草稿已保留。请重试。";
      setPersonaError(msg);
      toast.error(msg);
    } finally {
      setSavingPersona(false);
    }
  }

  async function handleSaveDispatchPool() {
    setPoolError(null);
    setPoolFeedback(null);
    setSavingPool(true);
    try {
      const normalized = normalizeDispatchPool(poolDraft, catalogProviders);
      const res = await saveDispatchPool({ pool: normalized });
      setSavedPool(res.pool);
      setPoolDraft(res.pool);
      setPoolInitialized(true);
      setPoolFeedback("派发模型池已保存");
      toast.show("派发模型池已保存", { variant: "success" });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["paseo-watch", "bot-settings", host.id] }),
        queryClient.invalidateQueries({
          queryKey: ["paseo-watch", "bot-settings-catalog", host.id],
        }),
      ]);
    } catch (err) {
      // Preserve draft on save failure per contract.
      const msg = "模型池未能保存，草稿已保留。请重试。";
      setPoolError(msg);
      toast.error(msg);
    } finally {
      setSavingPool(false);
    }
  }

  async function handleSaveHostSettings() {
    setValidationError(null);
    setSavedFeedback(null);

    const maxInput = maxEventsText.trim();
    const archiveInput = autoArchiveText.trim();
    const parsedMax = Number(maxInput);
    const parsedArchive = Number(archiveInput);
    const errors: typeof numberErrors = {};
    if (!/^\d+$/.test(maxInput) || parsedMax < 20 || parsedMax > 500) errors.max = "请输入 20 至 500 之间的整数。";
    if (!/^\d+$/.test(archiveInput) || parsedArchive < 0 || parsedArchive > 1440) {
      errors.archive = "请输入 0 至 1440 之间的整数（0 为不自动归档）。";
    }
    setNumberErrors(errors);
    if (errors.max || errors.archive) return;

    // Preserve original settings.values.botPersona verbatim per contract.
    const nextValues: WatchSettings = {
      ...currentDraft,
      botPersona: savedValues.botPersona,
      maxEvents: parsedMax,
      completedAutoArchiveMinutes: parsedArchive,
      mediaExtraAllowedDirs: parseExtraMediaDirs(extraMediaDirsText),
    };

    const botModelChanged =
      nextValues.botProvider !== savedValues.botProvider ||
      nextValues.botModel !== savedValues.botModel ||
      nextValues.botModeId !== savedValues.botModeId ||
      nextValues.botThinkingOptionId !== savedValues.botThinkingOptionId;

    const ok = await settings.save(nextValues, revision);
    if (ok) {
      if (botModelChanged) {
        try {
          const res = await updateBotConfig({
            provider: nextValues.botProvider,
            model: nextValues.botModel,
            modeId: nextValues.botModeId,
            thinkingOptionId: nextValues.botThinkingOptionId,
          });
          if (!res.ok) {
            const msg = "设置已保存，但未能打开使用新配置的 Bot 会话。";
            setValidationError(msg);
            toast.error(msg);
            return;
          }
        } catch (err) {
          const msg = "设置已保存，但未能打开使用新配置的 Bot 会话。";
          setValidationError(msg);
          toast.error(msg);
          return;
        }
      }
      setSavedFeedback(botModelChanged ? "设置已保存，新会话已使用所选配置" : "设置已保存");
      toast.show(botModelChanged ? "观星台设置已保存，观星 Bot 已更新" : "观星台设置已保存", {
        variant: "success",
      });
    }
  }

  async function handleReset() {
    setValidationError(null);
    setSavedFeedback(null);
    const ok = await settings.reset();
    if (ok) {
      settingsBaseline.current = null;
      setResetDraftVersion((v) => v + 1);
      setSavedFeedback("已恢复默认设置");
      toast.show("已恢复默认设置", { variant: "info" });
    }
  }

  async function refreshMemoryQueries() {
    await Promise.all([
      watchStateQuery.refetch(),
      queryClient.invalidateQueries({ queryKey: watchStateQueryKey(host.id, true) }),
      queryClient.invalidateQueries({ queryKey: watchStateQueryKey(host.id, false) }),
    ]);
  }

  async function handleSaveMemory(input: {
    key: string;
    content: string;
    category: WatchMemoryCategory;
    scope?: string;
  }): Promise<boolean> {
    setSavingMemory(true);
    try {
      const res = await upsertMemory(input);
      if (!res.ok) {
        toast.error("未能保存记忆，请重试。");
        return false;
      }
      await refreshMemoryQueries();
      toast.show(res.created ? "已写入长期记忆" : "已更新长期记忆", {
        variant: "success",
      });
      return true;
    } catch (err) {
      toast.error("未能保存记忆，请重试。");
      return false;
    } finally {
      setSavingMemory(false);
    }
  }

  async function handleDeleteMemory(item: WatchMemoryItem) {
    setDeletingMemoryId(item.id);
    try {
      const res = await deleteMemory({ id: item.id, key: item.key });
      if (!res.ok) {
        toast.error("未能删除记忆，请重试。");
        return;
      }
      await refreshMemoryQueries();
      toast.show(`已删除记忆`, { variant: "info" });
    } catch (err) {
      toast.error("未能删除记忆，请重试。");
    } finally {
      setDeletingMemoryId((prev) => (prev === item.id ? null : prev));
    }
  }

  const personaLineCount = personaDraft ? personaDraft.split(/\r?\n/).length : 0;

  return (
    <ScrollView
      testID="pw-settings-root"
      style={styles.root}
      contentContainerStyle={[
        styles.content,
        { paddingTop: layout.compact ? 8 : 12, paddingBottom: layout.compact ? 24 : 32 },
      ]}
    >
      {/* 1. Dedicated Multi-Line Bot Persona Section */}
      <SettingsSection title="观星 Bot 人格设定">
        <View
          testID="pw-persona-card"
          style={[
            styles.customCard,
            {
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <View style={styles.cardHeaderRow}>
            <View style={styles.cardHeaderTitleWrap}>
              <Text style={[styles.cardTitle, { color: theme.colors.foreground }]}>
                人格与自定义指引
              </Text>
              <Text style={[styles.cardHint, { color: theme.colors.foregroundMuted }]}>
                保存后将用于下次新会话。如需现在生效，请选择「保存并立即应用」。
              </Text>
            </View>
            {personaInitialized ? (
              <Text style={[styles.metaStats, { color: theme.colors.foregroundMuted }]}>
                {personaDraft.length} 字{personaLineCount > 1 ? ` · ${personaLineCount} 行` : ""}
              </Text>
            ) : null}
          </View>

          {!personaInitialized && botSettingsQuery.isLoading ? (
            <View style={styles.inlineLoading}>
              <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
              <Text style={[styles.cardHint, { color: theme.colors.foregroundMuted }]}>
                正在读取当前生效的人格设定…
              </Text>
            </View>
          ) : (
            <TextInput
              testID="pw-persona-textarea"
              accessibilityLabel="观星 Bot 人格与自定义指引"
              value={personaDraft}
              onChangeText={(text) => {
                setPersonaDraft(text);
                setPersonaError(null);
                setPersonaFeedback(null);
              }}
              onFocus={() => setPersonaFocused(true)}
              onBlur={() => setPersonaFocused(false)}
              multiline
              numberOfLines={8}
              editable={!savingPersona}
              placeholder="例如：用简短活泼的语气替我盯着各个对话；遇到权限审批或出错先帮我提炼重点，不要擅自改动无关文件…"
              placeholderTextColor={theme.colors.foregroundMuted}
              textAlignVertical="top"
              style={[
                styles.personaTextarea,
                NO_OUTLINE_WEB,
                {
                  color: theme.colors.foreground,
                  backgroundColor: theme.colors.surface0,
                  borderColor: personaFocused ? theme.colors.accent : theme.colors.border,
                },
              ]}
            />
          )}

          {botSettingsQuery.isError && !personaInitialized ? (
            <Text style={[styles.feedbackText, { color: theme.colors.statusDanger }]}>
              读取人格设定失败：请稍后重试
            </Text>
          ) : personaError ? (
            <Text style={[styles.feedbackText, { color: theme.colors.statusDanger }]}>
              {personaError}
            </Text>
          ) : personaFeedback ? (
            <Text style={[styles.feedbackText, { color: theme.colors.statusSuccess }]}>
              {personaFeedback}
            </Text>
          ) : null}

          <View style={styles.cardActionRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="撤销人格修改"
              disabled={savingPersona || !personaDirty}
              onPress={() => {
                setPersonaDraft(savedPersona);
                setPersonaError(null);
                setPersonaFeedback(null);
              }}
              style={[
                styles.secondaryBtn,
                NO_OUTLINE_WEB,
                {
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                  opacity: savingPersona || !personaDirty ? 0.55 : 1,
                },
              ]}
            >
              <Text style={[styles.compactBtnText, { color: theme.colors.foregroundMuted }]}>
                撤销修改
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="仅保存人格设定"
              disabled={savingPersona || !personaDirty}
              onPress={() => {
                void handleSavePersona(false);
              }}
              style={({ pressed }) => [
                styles.primaryCompactBtn,
                NO_OUTLINE_WEB,
                {
                  backgroundColor:
                    personaDirty && !savingPersona ? theme.colors.accent : theme.colors.surface2,
                  borderColor:
                    personaDirty && !savingPersona ? theme.colors.accent : theme.colors.border,
                  opacity: !personaDirty || savingPersona ? 0.55 : pressed ? 0.85 : 1,
                },
              ]}
            >
              {savingPersona ? (
                <ActivityIndicator size="small" color={theme.colors.accentForeground} />
              ) : (
                <Icon
                  name="Check"
                  size={13}
                  color={
                    personaDirty ? theme.colors.accentForeground : theme.colors.foregroundMuted
                  }
                />
              )}
              <Text
                style={[
                  styles.compactBtnText,
                  {
                    color: personaDirty
                      ? theme.colors.accentForeground
                      : theme.colors.foregroundMuted,
                  },
                ]}
              >
                保存人格
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="保存人格并立即应用"
              disabled={savingPersona || !personaInitialized}
              onPress={() => {
                void handleSavePersona(true);
              }}
              style={({ pressed }) => [
                styles.secondaryBtn,
                NO_OUTLINE_WEB,
                {
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                  opacity: savingPersona || !personaInitialized ? 0.55 : pressed ? 0.82 : 1,
                },
              ]}
            >
              <Icon name="RefreshCw" size={12} color={theme.colors.foreground} />
              <Text style={[styles.compactBtnText, { color: theme.colors.foreground }]}>
                {layout.compact ? "保存并应用" : "保存并立即应用"}
              </Text>
            </Pressable>
          </View>
        </View>
      </SettingsSection>

      {/* 2. Bot Dispatch Pool (Provider / Model / Thinking Level) — default collapsed */}
      <SettingsSection title="Bot 派发可选模型池">
        <DispatchPoolEditor
          theme={theme}
          compact={layout.compact}
          defaultExpanded={false}
          pool={poolDraft}
          savedPool={savedPool}
          providers={catalogProviders}
          loadingCatalog={
            !(!personaInitialized && botSettingsQuery.isLoading) &&
            (catalogQuery.isLoading || manualCatalogRefreshing)
          }
          catalogError={
            catalogQuery.isError
              ? "无法获取模型目录，请重试。"
              : null
          }
          saving={savingPool}
          saveError={poolError}
          savedFeedback={poolFeedback}
          hostChoices={hostChoices}
          catalogServerId={catalogServerId}
          onChangeCatalogServerId={setCatalogServerId}
          onRefreshCatalog={() => {
            setManualCatalogRefreshing(true);
            void catalogQuery.refetch().finally(() => {
              setManualCatalogRefreshing(false);
            });
          }}
          onChangePool={(next) => {
            setPoolDraft(next);
            setPoolError(null);
            setPoolFeedback(null);
          }}
          onSave={() => {
            void handleSaveDispatchPool();
          }}
          onDiscard={() => {
            setPoolDraft(savedPool);
            setPoolError(null);
            setPoolFeedback(null);
          }}
        />
      </SettingsSection>

      {/* 3. Persistent Bot Memory — default collapsed with category tabs */}
      <SettingsSection title="观星 Bot 长期记忆">
        <WatchMemoryPanel
          theme={theme}
          collapsible
          defaultExpanded={false}
          memories={watchStateQuery.data?.memories ?? []}
          saving={savingMemory}
          deletingId={deletingMemoryId}
          onSave={handleSaveMemory}
          onDelete={handleDeleteMemory}
        />
        <SettingsCard>
          <SettingsSelect
            label="主对话自动裁剪"
            hint="当前 Bot 达到所选压缩次数后，在回合结束且无草稿时切换原生会话。提供方未报告压缩时不会自动裁剪。"
            value={currentDraft.botAutoTrim ? String(currentDraft.botKeepCompactions) : "off"}
            options={[{ value: "off", label: "关闭自动裁剪" },
              ...Array.from({ length: MAX_COMPACTIONS }, (_, i) => ({ value: String(i + 1), label: `自动压缩 ${i + 1} 次后裁剪` }))]}
            disabled={settings.saving || trimming}
            onValueChange={value => {
              setDraft(prev => prev && { ...prev, botAutoTrim: value !== "off",
                botKeepCompactions: value === "off" ? prev.botKeepCompactions : Number(value) });
              setSavedFeedback(null);
              setTrimFeedback("");
            }}
          />
          <SettingsAction label="裁剪观星 Bot 主对话"
            hint={currentDraft.botKeepCompactions !== savedValues.botKeepCompactions ? "请先保存设置以应用新的保留范围。" :
              `手动裁剪保留最近 ${currentDraft.botKeepCompactions} 次压缩至今的对话。无压缩记录时至少保留最近 ${FALLBACK_ROWS} 条及完整回合。派发和待决卡继续有效。`}
            actionLabel={trimming ? "裁剪中…" : "立即裁剪"}
            disabled={trimming || settings.saving || currentDraft.botKeepCompactions !== savedValues.botKeepCompactions}
            onPress={() => void handleTrim()} />
          {trimFeedback ? (
            <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
              {trimFeedback}
            </Text>
          ) : null}
        </SettingsCard>
        <WatchHistoryPanel key={`${host.id}:${historyVersion}`} theme={theme} />
      </SettingsSection>

      {/* 3. Duty Bot Own Model & Automation Behavior */}
      <SettingsSection title="观星 Bot 默认模型与行为">
        <SettingsCard>
          <SettingsSwitch
            label="启用自动转发给 Bot"
            hint="开启后自动将本机与远端主机的待关注消息转发给观星 Bot 处理，并结合「任务目标」记忆自主指挥与汇报；普通「回合完成」转交后将自动归入已处理，审批 / 提问 / 出错仍保留在待处理"
            value={Boolean(currentDraft.autoForwardToBot)}
            disabled={settings.saving}
            onValueChange={(value) => {
              setSavedFeedback(null);
              setDraft((prev) => (prev ? { ...prev, autoForwardToBot: value } : prev));
            }}
          />
          <SettingsSwitch
            label="启用代我审批"
            hint="默认关闭：观星 Bot 仅提交审批提案，须由你在待关注卡片点击确认后才会执行权限审批。开启后才允许 Bot 自动代为批准或拒绝工具权限（高风险，请谨慎开启）"
            value={Boolean(currentDraft.botCanResolvePermissions)}
            disabled={settings.saving}
            onValueChange={(value) => {
              setSavedFeedback(null);
              setDraft((prev) => (prev ? { ...prev, botCanResolvePermissions: value } : prev));
            }}
          />
          <SettingsSelect
            label="默认模型服务"
            hint="保存后将在新会话中使用所选服务。也可从待关注队列的更多操作打开 Bot 设定。"
            value={currentDraft.botProvider}
            options={providerOptions}
            disabled={settings.saving}
            onValueChange={(value) => {
              setSavedFeedback(null);
              const nextProvider = localProviders.find((p) => p.id === value);
              setDraft((prev) =>
                prev
                  ? {
                      ...prev,
                      botProvider: value,
                      botModel: "",
                      botModeId: pickSafeDefaultMode(nextProvider?.modes ?? []),
                      botThinkingOptionId: "",
                    }
                  : prev,
              );
            }}
          />
          <SettingsSelect
            label="默认模型"
            value={currentDraft.botModel}
            options={modelOptions}
            disabled={settings.saving}
            onValueChange={(value) => {
              setSavedFeedback(null);
              setDraft((prev) =>
                prev ? { ...prev, botModel: value, botThinkingOptionId: "" } : prev,
              );
            }}
          />
          <SettingsSelect
            label="默认权限模式"
            value={currentDraft.botModeId}
            options={modeOptions}
            disabled={settings.saving}
            onValueChange={(value) => {
              setSavedFeedback(null);
              setDraft((prev) => (prev ? { ...prev, botModeId: value } : prev));
            }}
          />
          <SettingsSelect
            label="默认思考强度"
            value={currentDraft.botThinkingOptionId}
            options={thinkingOptions}
            disabled={settings.saving}
            onValueChange={(value) => {
              setSavedFeedback(null);
              setDraft((prev) => (prev ? { ...prev, botThinkingOptionId: value } : prev));
            }}
          />
          <SettingsSelect
            label="Bot 派发子代理默认权限"
            hint="观星 Bot 新建会话或子代理时采用此权限。保存后生效，无需重新打开会话。"
            value={currentDraft.dispatchModeId ?? "default"}
            options={dispatchModeOptions}
            disabled={settings.saving}
            onValueChange={(value) => {
              setSavedFeedback(null);
              setDraft((prev) => (prev ? { ...prev, dispatchModeId: value } : prev));
            }}
          />
        </SettingsCard>
      </SettingsSection>

      {/* 4. Event Monitoring & Notification Filtering */}
      <SettingsSection title="事件监控与通知过滤">
        <SettingsCard>
          <SettingsSwitch
            label="权限审批请求"
            hint="Agent 等待工具或命令授权时立即转发到观星台"
            value={currentDraft.notifyOnPermission}
            disabled={settings.saving}
            onValueChange={(value) => {
              setSavedFeedback(null);
              setDraft((prev) => (prev ? { ...prev, notifyOnPermission: value } : prev));
            }}
          />
          <SettingsSwitch
            label="等待用户输入"
            hint="Agent 提出问题或等待确认时转发"
            value={currentDraft.notifyOnQuestion}
            disabled={settings.saving}
            onValueChange={(value) => {
              setSavedFeedback(null);
              setDraft((prev) => (prev ? { ...prev, notifyOnQuestion: value } : prev));
            }}
          />
          <SettingsSwitch
            label="执行出错"
            hint="Agent 回合异常结束或出错时转发"
            value={currentDraft.notifyOnFailed}
            disabled={settings.saving}
            onValueChange={(value) => {
              setSavedFeedback(null);
              setDraft((prev) => (prev ? { ...prev, notifyOnFailed: value } : prev));
            }}
          />
          <SettingsSwitch
            label="回合完成"
            hint="Agent 完成常规回复时也记录到观星台待关注队列"
            value={currentDraft.notifyOnCompleted}
            disabled={settings.saving}
            onValueChange={(value) => {
              setSavedFeedback(null);
              setDraft((prev) => (prev ? { ...prev, notifyOnCompleted: value } : prev));
            }}
          />
          <SettingsSwitch
            label="包含子代理事件"
            hint="默认仅监听主对话，开启后同步监听后台子代理"
            value={currentDraft.includeSubagents}
            disabled={settings.saving}
            onValueChange={(value) => {
              setSavedFeedback(null);
              setDraft((prev) => (prev ? { ...prev, includeSubagents: value } : prev));
            }}
          />
          <SettingsInput
            key={`max-${maxInputVersion}`}
            label="队列最大保留条数"
            hint="范围 20 - 500，超出后自动移除最早的记录"
            initialValue={maxEventsText}
            disabled={settings.saving}
            error={numberErrors.max}
            onChangeText={(text) => {
              setSavedFeedback(null);
              setNumberErrors((prev) => ({ ...prev, max: undefined }));
              setMaxEventsText(text);
            }}
            placeholder="120"
          />
          <SettingsInput
            key={`archive-${archiveInputVersion}`}
            label="已完成卡片自动归档（分钟）"
            hint="到时自动归档已完成的卡片。填 0 关闭定时归档。"
            initialValue={autoArchiveText}
            disabled={settings.saving}
            error={numberErrors.archive}
            onChangeText={(text) => {
              setSavedFeedback(null);
              setNumberErrors((prev) => ({ ...prev, archive: undefined }));
              setAutoArchiveText(text);
            }}
            placeholder="30"
          />
        </SettingsCard>
      </SettingsSection>

      {/* 5. Media Preview Access Scope */}
      <SettingsSection title="媒体预览文件访问范围">
        <SettingsCard>
          <SettingsSwitch
            label="允许预览工作区外文件"
            hint="默认关闭：仅允许预览对应会话工作目录及下方额外目录内的本机图片、音视频与 PDF"
            value={Boolean(currentDraft.mediaAllowAllPaths)}
            disabled={settings.saving}
            onValueChange={(value) => {
              setSavedFeedback(null);
              setDraft((prev) => (prev ? { ...prev, mediaAllowAllPaths: value } : prev));
            }}
          />
          <View style={[styles.mediaDirsBlock, { borderTopColor: theme.colors.border }]}>
            <Text style={[styles.cardTitle, { color: theme.colors.foreground }]}>
              额外允许预览的本机目录
            </Text>
            <Text style={[styles.cardHint, { color: theme.colors.foregroundMuted }]}>
              当上方开关关闭时生效；每行或用分号 ; 分隔一个绝对目录路径
            </Text>
            <TextInput
              value={extraMediaDirsText}
              onChangeText={(text) => {
                setSavedFeedback(null);
                setValidationError(null);
                setExtraMediaDirsText(text);
              }}
              onFocus={() => setMediaDirsFocused(true)}
              onBlur={() => setMediaDirsFocused(false)}
              multiline
              numberOfLines={3}
              editable={!settings.saving && !Boolean(currentDraft.mediaAllowAllPaths)}
              placeholder={"例如：\nD:\\Pictures\n/Users/alice/exports"}
              placeholderTextColor={theme.colors.foregroundMuted}
              textAlignVertical="top"
              style={[
                styles.mediaDirsTextarea,
                NO_OUTLINE_WEB,
                {
                  color: theme.colors.foreground,
                  backgroundColor: theme.colors.surface0,
                  borderColor: mediaDirsFocused ? theme.colors.accent : theme.colors.border,
                  opacity: currentDraft.mediaAllowAllPaths ? 0.5 : 1,
                },
              ]}
            />
          </View>
        </SettingsCard>
      </SettingsSection>

      {settings.saveError ? (
        <Text style={[styles.feedbackText, { color: theme.colors.statusDanger }]}>
          设置未能保存，请刷新后重试。
        </Text>
      ) : validationError ? (
        <Text style={[styles.feedbackText, { color: theme.colors.statusDanger }]}>
          {validationError}
        </Text>
      ) : savedFeedback ? (
        <Text style={[styles.feedbackText, { color: theme.colors.statusSuccess }]}>
          {savedFeedback}
        </Text>
      ) : null}

      <View style={styles.footerRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="保存观星台设置"
          disabled={settings.saving || !isHostSettingsDirty}
          onPress={() => {
            void handleSaveHostSettings();
          }}
          style={({ pressed }) => [
            styles.button,
            NO_OUTLINE_WEB,
            {
              backgroundColor:
                isHostSettingsDirty && !settings.saving
                  ? theme.colors.accent
                  : theme.colors.surface2,
              borderColor:
                isHostSettingsDirty && !settings.saving
                  ? theme.colors.accent
                  : theme.colors.border,
              opacity: !isHostSettingsDirty || settings.saving ? 0.55 : pressed ? 0.85 : 1,
            },
          ]}
        >
          {settings.saving ? (
            <ActivityIndicator size="small" color={theme.colors.accentForeground} />
          ) : (
            <Icon
              name="Check"
              size={14}
              color={
                isHostSettingsDirty
                  ? theme.colors.accentForeground
                  : theme.colors.foregroundMuted
              }
            />
          )}
          <Text
            style={[
              styles.buttonText,
              {
                color: isHostSettingsDirty
                  ? theme.colors.accentForeground
                  : theme.colors.foregroundMuted,
              },
            ]}
          >
            保存通用设置
          </Text>
        </Pressable>
      </View>

      {/* 7. Low-frequency Tier 3 Reset */}
      <SettingsSection title="重置">
        <SettingsCard>
          <SettingsAction
            label="恢复默认设置"
            hint="将过滤规则与默认观星 Bot 配置重置为初始值"
            actionLabel="恢复默认"
            disabled={settings.saving}
            onPress={() => {
              void handleReset();
            }}
          />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    width: "100%",
    minWidth: 0,
    backgroundColor: "transparent",
  },
  content: {
    gap: 20,
    width: "100%",
    minWidth: 0,
    paddingHorizontal: 0,
  },
  customCard: {
    width: "100%",
    minWidth: 0,
    borderWidth: 1,
    padding: 12,
    gap: 10,
  },
  cardHeaderRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 10,
  },
  cardHeaderTitleWrap: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  cardTitle: {
    fontSize: 13,
    fontWeight: "600",
  },
  cardHint: {
    fontSize: 12,
    lineHeight: 17,
  },
  metaStats: {
    fontSize: 11.5,
    flexShrink: 0,
    paddingTop: 2,
  },
  inlineLoading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 14,
  },
  personaTextarea: {
    minHeight: 168,
    maxHeight: 360,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
    lineHeight: 21,
  },
  mediaDirsBlock: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
    borderTopWidth: 1,
  },
  mediaDirsTextarea: {
    minHeight: 74,
    maxHeight: 180,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 12.5,
    lineHeight: 19,
  },
  cardActionRow: {
    flexDirection: "row",
    alignItems: "stretch",
    width: "100%",
    minWidth: 0,
    gap: 8,
  },
  primaryCompactBtn: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderWidth: 1,
    minHeight: 34,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  secondaryBtn: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderWidth: 1,
    minHeight: 34,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  compactBtnText: {
    fontSize: 12.5,
    fontWeight: "600",
  },
  errorContainer: {
    flex: 1,
    width: "100%",
    minWidth: 0,
    backgroundColor: "transparent",
    gap: 10,
  },
  errorHeading: {
    fontSize: 15,
    fontWeight: "600",
  },
  errorDetail: {
    fontSize: 13,
    lineHeight: 19,
  },
  errorActions: {
    flexDirection: "row",
    width: "100%",
    gap: 10,
    marginTop: 6,
  },
  feedbackText: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  footerRow: {
    flexDirection: "row",
    width: "100%",
    gap: 10,
  },
  button: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderWidth: 1,
    minHeight: 38,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  buttonText: {
    fontSize: 13,
    fontWeight: "600",
  },
});
