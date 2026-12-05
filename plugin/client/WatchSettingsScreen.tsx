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
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import {
  deleteMemoryRpc,
  getWatchStateRpc,
  updateBotConfigRpc,
  upsertMemoryRpc,
  watchSettings,
  type WatchMemoryCategory,
  type WatchMemoryItem,
  type WatchSettings,
} from "../shared/contracts";
import { WatchMemoryPanel } from "./WatchMemoryPanel";
import { watchStateQueryKey } from "./useWatchStore";
import { extractErrorMessage } from "./watchTypes";

function pickSafeDefaultMode(modes: ReadonlyArray<{ id: string }>): string {
  const safePreferred = modes.find((m) => m.id === "auto" || m.id === "default");
  if (safePreferred) return safePreferred.id;
  const nonDangerous = modes.find(
    (m) => m.id !== "full-access" && m.id !== "bypassPermissions",
  );
  return nonDangerous?.id ?? modes[0]?.id ?? "";
}

const DISPATCH_MODE_PRESETS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "default", label: "Default（按目标确认策略）" },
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

export function WatchSettingsScreen({ theme, layout, host }: PluginSurfaceProps) {
  const settings = useSettings(watchSettings);
  const toast = useToast();
  const queryClient = useQueryClient();
  const getWatchState = useRpc(getWatchStateRpc);
  const updateBotConfig = useRpc(updateBotConfigRpc);
  const upsertMemory = useRpc(upsertMemoryRpc);
  const deleteMemory = useRpc(deleteMemoryRpc);

  const providersQuery = useQuery({
    queryKey: ["paseo-watch", "settings-providers", host.id],
    queryFn: () => getWatchState({ includeProviders: true }),
    staleTime: 30_000,
  });

  const [draft, setDraft] = useState<WatchSettings | null>(null);
  const [maxEventsText, setMaxEventsText] = useState("120");
  const [autoArchiveText, setAutoArchiveText] = useState("30");
  const [extraMediaDirsText, setExtraMediaDirsText] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [savedFeedback, setSavedFeedback] = useState<string | null>(null);
  const [savingMemory, setSavingMemory] = useState(false);
  const [deletingMemoryId, setDeletingMemoryId] = useState<string | null>(null);

  useEffect(() => {
    if (settings.status === "ready") {
      setDraft(settings.values);
      setMaxEventsText(String(settings.values.maxEvents));
      setAutoArchiveText(String(settings.values.completedAutoArchiveMinutes ?? 30));
      setExtraMediaDirsText((settings.values.mediaExtraAllowedDirs ?? []).join("\n"));
    }
  }, [settings.status, settings.status === "ready" ? settings.revision : ""]);

  const providers = providersQuery.data?.providers ?? [];

  const providerOptions = useMemo(() => {
    const list = providers.map((p) => ({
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
  }, [draft?.botProvider, providers]);

  const selectedProvider = useMemo(
    () => providers.find((p) => p.id === draft?.botProvider),
    [draft?.botProvider, providers],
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
      <View style={[styles.root, { backgroundColor: theme.colors.surface0 }]}>
        <Loading />
      </View>
    );
  }

  if (settings.status === "error" || settings.status === "invalid") {
    return (
      <View
        style={[
          styles.errorContainer,
          {
            backgroundColor: theme.colors.surface0,
            padding: layout.compact ? 16 : 24,
          },
        ]}
      >
        <Text style={[styles.errorHeading, { color: theme.colors.statusDanger }]}>
          配置读取失败
        </Text>
        <Text style={[styles.errorDetail, { color: theme.colors.foregroundMuted }]}>
          {settings.error}
        </Text>
        <View style={styles.errorActions}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void settings.reload();
            }}
            style={[
              styles.button,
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
  const isDirty =
    JSON.stringify(currentDraft) !== JSON.stringify(savedValues) ||
    maxEventsText.trim() !== String(savedValues.maxEvents) ||
    autoArchiveText.trim() !== String(savedValues.completedAutoArchiveMinutes ?? 30) ||
    JSON.stringify(parsedExtraDirs) !== JSON.stringify(savedValues.mediaExtraAllowedDirs ?? []);

  async function handleSave() {
    setValidationError(null);
    setSavedFeedback(null);

    const parsedMax = Number.parseInt(maxEventsText.trim(), 10);
    if (!Number.isFinite(parsedMax) || parsedMax < 20 || parsedMax > 500) {
      setValidationError("最大事件保留条数需为 20 至 500 之间的整数。");
      return;
    }

    const parsedArchive = Number.parseInt(autoArchiveText.trim(), 10);
    if (!Number.isFinite(parsedArchive) || parsedArchive < 0 || parsedArchive > 1440) {
      setValidationError("已完成自动归档分钟数需为 0 至 1440 之间的整数（0 为不自动归档）。");
      return;
    }

    const nextValues: WatchSettings = {
      ...currentDraft,
      maxEvents: parsedMax,
      completedAutoArchiveMinutes: parsedArchive,
      mediaExtraAllowedDirs: parseExtraMediaDirs(extraMediaDirsText),
    };

    const botChanged =
      nextValues.botProvider !== savedValues.botProvider ||
      nextValues.botModel !== savedValues.botModel ||
      nextValues.botModeId !== savedValues.botModeId ||
      nextValues.botThinkingOptionId !== savedValues.botThinkingOptionId ||
      nextValues.botPersona !== savedValues.botPersona;

    const ok = await settings.save(nextValues, revision);
    if (ok) {
      if (botChanged) {
        try {
          const res = await updateBotConfig({
            provider: nextValues.botProvider,
            model: nextValues.botModel,
            modeId: nextValues.botModeId,
            thinkingOptionId: nextValues.botThinkingOptionId,
          });
          if (!res.ok) {
            const msg = `设置已保存，但观星 Bot 重建失败：${res.error ?? "未知错误"}`;
            setValidationError(msg);
            toast.error(msg);
            return;
          }
        } catch (err) {
          const msg = `设置已保存，但观星 Bot 重建失败：${extractErrorMessage(err, "请稍后重试")}`;
          setValidationError(msg);
          toast.error(msg);
          return;
        }
      }
      setSavedFeedback(botChanged ? "设置已保存，观星 Bot 已按新配置重建" : "设置已保存");
      toast.show(botChanged ? "观星台设置已保存，观星 Bot 已更新" : "观星台设置已保存", {
        variant: "success",
      });
    }
  }

  async function handleReset() {
    setValidationError(null);
    setSavedFeedback(null);
    const ok = await settings.reset();
    if (ok) {
      setSavedFeedback("已恢复默认设置");
      toast.show("已恢复默认设置", { variant: "info" });
    }
  }

  async function refreshMemoryQueries() {
    await Promise.all([
      providersQuery.refetch(),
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
        toast.error(res.error ?? "保存记忆失败");
        return false;
      }
      await refreshMemoryQueries();
      toast.show(res.created ? "已写入持久化记忆" : "已更新持久化记忆", {
        variant: "success",
      });
      return true;
    } catch (err) {
      toast.error(extractErrorMessage(err, "保存记忆失败"));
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
        toast.error(res.error ?? "删除记忆失败");
        return;
      }
      await refreshMemoryQueries();
      toast.show(`已移除记忆 ${item.key}`, { variant: "info" });
    } catch (err) {
      toast.error(extractErrorMessage(err, "删除记忆失败"));
    } finally {
      setDeletingMemoryId((prev) => (prev === item.id ? null : prev));
    }
  }

  return (
    <ScrollView
      style={[styles.root, { backgroundColor: theme.colors.surface0 }]}
      contentContainerStyle={[
        styles.content,
        { padding: layout.compact ? 16 : 24 },
      ]}
    >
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
            key={`${revision}-max`}
            label="队列最大保留条数"
            hint="范围 20 - 500，超出后自动淘汰最早记录"
            initialValue={maxEventsText}
            disabled={settings.saving}
            error={validationError}
            onChangeText={(text) => {
              setSavedFeedback(null);
              setValidationError(null);
              setMaxEventsText(text);
            }}
            placeholder="120"
          />
          <SettingsInput
            key={`${revision}-archive`}
            label="已完成卡片自动归档（分钟）"
            hint="超时或已在原对话查看/回复的卡片会自动收敛，填 0 关闭定时归档"
            initialValue={autoArchiveText}
            disabled={settings.saving}
            onChangeText={(text) => {
              setSavedFeedback(null);
              setValidationError(null);
              setAutoArchiveText(text);
            }}
            placeholder="30"
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="观星 Bot 人格与默认模型">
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
          <SettingsInput
            key={`${revision}-persona`}
            label="观星 Bot 人格 / 自定义系统提示词"
            hint="注入原生观星 Bot 的系统提示词（也可在右侧待关注面板随时点设定按钮修改并立即重建会话）"
            initialValue={currentDraft.botPersona ?? ""}
            disabled={settings.saving}
            onChangeText={(text) => {
              setSavedFeedback(null);
              setDraft((prev) => (prev ? { ...prev, botPersona: text } : prev));
            }}
            placeholder="例如：用简短活泼的语气替我盯着各个对话，发现需要审批或出错时先帮我提炼重点…"
          />
          <SettingsSelect
            label="默认 Provider"
            hint="保存后会自动用新 Provider 重建观星 Bot；也可在待关注页右上角设定随时切换"
            value={currentDraft.botProvider}
            options={providerOptions}
            disabled={settings.saving}
            onValueChange={(value) => {
              setSavedFeedback(null);
              const nextProvider = providers.find((p) => p.id === value);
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
            hint="Bot 通过 watch_dispatch_new_agent 新建会话/子代理时默认应用（兼容映射 auto / acceptEdits / plan / full-access，保存即生效，无需重建 Bot）"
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

      <SettingsSection title="媒体预览文件访问范围">
        <SettingsCard>
          <SettingsSwitch
            label="允许预览工作区外文件"
            hint="默认关闭：仅允许预览对应会话工作目录及下方额外目录内的本机图片、音视频与 PDF（参照 FanFrame 安全范围）"
            value={Boolean(currentDraft.mediaAllowAllPaths)}
            disabled={settings.saving}
            onValueChange={(value) => {
              setSavedFeedback(null);
              setDraft((prev) => (prev ? { ...prev, mediaAllowAllPaths: value } : prev));
            }}
          />
          <SettingsInput
            key={`${revision}-media-dirs`}
            label="额外允许预览的本机目录"
            hint="当上方开关关闭时生效；每行或用分号 ; 分隔一个绝对目录路径"
            initialValue={extraMediaDirsText}
            disabled={settings.saving || Boolean(currentDraft.mediaAllowAllPaths)}
            onChangeText={(text) => {
              setSavedFeedback(null);
              setValidationError(null);
              setExtraMediaDirsText(text);
            }}
            placeholder="例如：D:\Pictures 或 /Users/alice/exports"
          />
        </SettingsCard>
      </SettingsSection>

      {settings.saveError ? (
        <Text style={[styles.feedbackText, { color: theme.colors.statusDanger }]}>
          {settings.saveError}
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
          disabled={settings.saving || !isDirty}
          onPress={() => {
            void handleSave();
          }}
          style={({ pressed }) => [
            styles.button,
            {
              backgroundColor:
                isDirty && !settings.saving ? theme.colors.accent : theme.colors.surface2,
              borderColor:
                isDirty && !settings.saving ? theme.colors.accent : theme.colors.border,
              opacity: !isDirty || settings.saving ? 0.55 : pressed ? 0.85 : 1,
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
                isDirty ? theme.colors.accentForeground : theme.colors.foregroundMuted
              }
            />
          )}
          <Text
            style={[
              styles.buttonText,
              {
                color: isDirty
                  ? theme.colors.accentForeground
                  : theme.colors.foregroundMuted,
              },
            ]}
          >
            保存设置
          </Text>
        </Pressable>
      </View>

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

      <SettingsSection title="观星 Bot 持久化记忆">
        <WatchMemoryPanel
          theme={theme}
          memories={providersQuery.data?.memories ?? []}
          saving={savingMemory}
          deletingId={deletingMemoryId}
          onSave={handleSaveMemory}
          onDelete={handleDeleteMemory}
        />
      </SettingsSection>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  content: {
    gap: 20,
    width: "100%",
    maxWidth: 860,
    alignSelf: "center",
  },
  errorContainer: {
    flex: 1,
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
    fontSize: 13,
  },
  footerRow: {
    flexDirection: "row",
    width: "100%",
    gap: 10,
  },
  button: {
    flex: 1,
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
