import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Modal, SettingsCard, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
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
import type {
  ProviderOption,
  WatchMemoryCategory,
  WatchMemoryItem,
} from "../shared/contracts";
import { WatchMemoryPanel } from "./WatchMemoryPanel";
import { ensureWatchCardStyles } from "./web";

const NO_OUTLINE_WEB =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0, boxShadow: "none" } as unknown as ViewStyle)
    : undefined;

const WEB_CURSOR_POINTER =
  Platform.OS === "web" ? ({ cursor: "pointer" } as unknown as ViewStyle) : undefined;

type BotSettingsTab = "config" | "memory";

export interface WatchBotSettingsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  theme: PluginTheme;
  compact: boolean;
  hostId: string;
  hostLabel: string;
  localServerId: string;
  monitoredHosts: ReadonlyArray<{ serverId: string; hostLabel: string }>;
  onSwitchHost: (serverId: string) => void;
  loadingProviders: boolean;
  providerOptions: readonly ProviderOption[];
  serviceOptions: readonly { value: string; label: string }[];
  modelOptions: readonly { value: string; label: string }[];
  activeProviderAvailable: boolean;
  providerDraft: string;
  modelDraft: string;
  onChangeProvider: (providerId: string) => void;
  onChangeModel: (modelId: string) => void;
  personaDraft: string;
  onChangePersona: (text: string) => void;
  hasPendingChanges: boolean;
  providerChanged: boolean;
  savingPersona: boolean;
  pendingAction: "save" | "apply" | null;
  onSaveOnly: () => void;
  onSaveAndApply: () => void;
  memories: readonly WatchMemoryItem[];
  savingMemory: boolean;
  deletingMemoryId: string | null;
  onSaveMemory: (input: {
    key: string;
    content: string;
    category: WatchMemoryCategory;
    scope?: string;
  }) => Promise<boolean>;
  onDeleteMemory: (item: WatchMemoryItem) => Promise<void>;
}

export function WatchBotSettingsModal({
  open,
  onOpenChange,
  theme,
  compact,
  hostId,
  hostLabel,
  localServerId,
  monitoredHosts,
  onSwitchHost,
  loadingProviders,
  providerOptions,
  serviceOptions,
  modelOptions,
  activeProviderAvailable,
  providerDraft,
  modelDraft,
  onChangeProvider,
  onChangeModel,
  personaDraft,
  onChangePersona,
  hasPendingChanges,
  providerChanged,
  savingPersona,
  pendingAction,
  onSaveOnly,
  onSaveAndApply,
  memories,
  savingMemory,
  deletingMemoryId,
  onSaveMemory,
  onDeleteMemory,
}: WatchBotSettingsModalProps) {
  const [activeTab, setActiveTab] = useState<BotSettingsTab>("config");
  const [personaFocused, setPersonaFocused] = useState(false);

  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles(theme.colors);
  }, [theme.colors]);

  useEffect(() => {
    if (!open) {
      setActiveTab("config");
      setPersonaFocused(false);
    }
  }, [hostId, open]);

  const personaLineCount = personaDraft ? personaDraft.split(/\r?\n/).length : 0;
  const hostOptions = monitoredHosts.map((h) => ({ value: h.serverId, label: h.hostLabel }));
  const showModelHint = !loadingProviders && providerOptions.length > 0;

  return (
    <Modal
      title={`观星台 Bot 设定 · ${hostLabel}`}
      open={open}
      onOpenChange={onOpenChange}
    >
      <Modal.Content
        style={{ backgroundColor: theme.colors.surface0 }}
        contentContainerStyle={compact ? styles.modalContentCompact : styles.modalContent}
      >
        <View testID="pw-queue-persona" style={styles.root}>
          {/* Equal-width segmented peer view switcher (KFL REU-2, ALN-22) */}
          <View
            testID="pw-bot-settings-tabs"
            accessibilityRole="tablist"
            accessibilityLabel="观星台 Bot 设定分区"
            style={[
              styles.tabBar,
              {
                backgroundColor: theme.colors.surface1,
                borderColor: theme.colors.border,
              },
            ]}
          >
            {(
              [
                { key: "config" as const, label: "基础设定", icon: "SlidersHorizontal" },
                { key: "memory" as const, label: "长期记忆", icon: "Bookmark" },
              ] as const
            ).map((tab) => {
              const active = activeTab === tab.key;
              return (
                <Pressable
                  key={tab.key}
                  testID={`pw-bot-settings-tab-${tab.key}`}
                  accessibilityRole="tab"
                  accessibilityLabel={tab.label}
                  accessibilityState={{ selected: active }}
                  aria-selected={active}
                  onPress={() => setActiveTab(tab.key)}
                  style={({ hovered, focused, pressed }: {
                    hovered?: boolean;
                    focused?: boolean;
                    pressed: boolean;
                  }) => [
                    styles.tabBtn,
                    NO_OUTLINE_WEB,
                    WEB_CURSOR_POINTER,
                    {
                      backgroundColor: active
                        ? theme.colors.surface2
                        : hovered || focused
                          ? theme.colors.surface0
                          : "transparent",
                      borderColor: active || focused
                        ? theme.colors.accent
                        : hovered
                          ? theme.colors.border
                          : "transparent",
                      opacity: pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Icon
                    name={tab.icon}
                    size={13}
                    color={active ? theme.colors.accent : theme.colors.foregroundMuted}
                  />
                  <Text
                    style={[
                      styles.tabLabel,
                      {
                        color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                        fontWeight: active ? "600" : "500",
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {tab.label}
                  </Text>
                  {tab.key === "config" && hasPendingChanges ? (
                    <Text
                      testID="pw-bot-settings-dirty-tag"
                      style={[styles.tabBadge, { color: theme.colors.accent }]}
                      numberOfLines={1}
                    >
                      未保存
                    </Text>
                  ) : tab.key === "memory" ? (
                    <Text
                      testID="pw-bot-settings-memory-count"
                      style={[
                        styles.tabCount,
                        { color: active ? theme.colors.accent : theme.colors.foregroundMuted },
                      ]}
                    >
                      {memories.length}
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
          </View>

          {activeTab === "config" ? (
            <View testID="pw-bot-settings-panel-config" style={styles.configPanel}>
              {/* Section 1: Runtime Host & Model */}
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Text style={[styles.sectionTitle, { color: theme.colors.foregroundMuted }]}>
                    运行与模型
                  </Text>
                  {providerChanged ? (
                    <Text
                      testID="pw-bot-model-changed-tag"
                      style={[styles.sectionStatus, { color: theme.colors.accent }]}
                      numberOfLines={1}
                    >
                      保存后开启新会话
                    </Text>
                  ) : null}
                </View>

                <SettingsCard testID="pw-bot-model-card">
                  {monitoredHosts.length > 1 ? (
                    <SettingsSelect
                      label="观星 Bot 运行主机"
                      value={localServerId}
                      options={hostOptions}
                      onValueChange={onSwitchHost}
                    />
                  ) : null}

                  {loadingProviders ? (
                    <View
                      testID="pw-bot-providers-loading"
                      style={[
                        styles.inlineStateRow,
                        monitoredHosts.length > 1
                          ? { borderTopWidth: 1, borderTopColor: theme.colors.border }
                          : null,
                      ]}
                    >
                      <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
                      <Text style={[styles.inlineStateText, { color: theme.colors.foregroundMuted }]}>
                        正在读取可用模型目录…
                      </Text>
                    </View>
                  ) : providerOptions.length === 0 ? (
                    <View
                      testID="pw-bot-providers-empty"
                      style={[
                        styles.inlineStateRow,
                        monitoredHosts.length > 1
                          ? { borderTopWidth: 1, borderTopColor: theme.colors.border }
                          : null,
                      ]}
                    >
                      <Text style={[styles.inlineStateText, { color: theme.colors.foregroundMuted }]}>
                        暂无可用模型目录，请稍后重新打开设定。
                      </Text>
                    </View>
                  ) : (
                    <>
                      <SettingsSelect
                        label="模型服务"
                        value={providerDraft}
                        options={serviceOptions}
                        disabled={savingPersona}
                        onValueChange={onChangeProvider}
                      />
                      <SettingsSelect
                        label="模型"
                        value={modelDraft}
                        options={modelOptions}
                        disabled={!activeProviderAvailable || modelOptions.length === 1 || savingPersona}
                        onValueChange={onChangeModel}
                      />
                    </>
                  )}
                </SettingsCard>

                {showModelHint ? (
                  <Text
                    style={[
                      styles.sectionFootnote,
                      {
                        color: providerChanged
                          ? theme.colors.accent
                          : theme.colors.foregroundMuted,
                      },
                    ]}
                  >
                    更改服务或模型后，保存时将开启新的 Bot 会话。
                  </Text>
                ) : null}
              </View>

              {/* Section 2: Persona & System Prompt */}
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Text style={[styles.sectionTitle, { color: theme.colors.foregroundMuted }]}>
                    人格与系统提示词
                  </Text>
                  <Text
                    testID="pw-bot-persona-stats"
                    style={[styles.metaStats, { color: theme.colors.foregroundMuted }]}
                  >
                    {personaDraft.length} 字{personaLineCount > 1 ? ` · ${personaLineCount} 行` : ""}
                  </Text>
                </View>

                <View
                  testID="pw-bot-persona-card"
                  style={[
                    styles.personaCard,
                    {
                      backgroundColor: theme.colors.surface1,
                      borderColor: personaFocused ? theme.colors.accent : theme.colors.border,
                    },
                  ]}
                >
                  <Text style={[styles.personaHint, { color: theme.colors.foregroundMuted }]}>
                    设定观星台 Bot 的语气、角色定位或调度规则。
                  </Text>
                  <TextInput
                    testID="pw-bot-persona-input"
                    accessibilityLabel="人格与系统提示词"
                    value={personaDraft}
                    onChangeText={onChangePersona}
                    onFocus={() => setPersonaFocused(true)}
                    onBlur={() => setPersonaFocused(false)}
                    editable={!savingPersona}
                    multiline
                    numberOfLines={6}
                    placeholder="例如：用简短清晰的语气汇报进展；遇到高风险命令先提醒我再执行…"
                    placeholderTextColor={theme.colors.foregroundMuted}
                    textAlignVertical="top"
                    style={[
                      styles.personaInput,
                      NO_OUTLINE_WEB,
                      {
                        color: theme.colors.foreground,
                        backgroundColor: theme.colors.surface0,
                        borderColor: personaFocused ? theme.colors.accent : theme.colors.border,
                      },
                    ]}
                  />
                </View>
              </View>

              {/* Dedicated equal-width action row (KFL ALN-22, MIN-3, MIN-5) */}
              <View
                testID="pw-bot-settings-actions"
                style={[styles.actionFooter, { borderTopColor: theme.colors.border }]}
              >
                <Pressable
                  testID="pw-bot-save-only-btn"
                  accessibilityRole="button"
                  disabled={savingPersona}
                  onPress={onSaveOnly}
                  style={({ hovered, focused, pressed }: {
                    hovered?: boolean;
                    focused?: boolean;
                    pressed: boolean;
                  }) => [
                    styles.actionBtn,
                    NO_OUTLINE_WEB,
                    WEB_CURSOR_POINTER,
                    {
                      backgroundColor:
                        hovered || focused ? theme.colors.surface2 : theme.colors.surface1,
                      borderColor: focused
                        ? theme.colors.accent
                        : hovered
                          ? theme.colors.foregroundMuted
                          : theme.colors.border,
                      opacity: savingPersona ? 0.55 : pressed ? 0.84 : 1,
                    },
                  ]}
                >
                  {savingPersona && pendingAction === "save" ? (
                    <ActivityIndicator size="small" color={theme.colors.foreground} />
                  ) : (
                    <Icon name="Check" size={13} color={theme.colors.foregroundMuted} />
                  )}
                  <Text
                    style={[styles.actionBtnText, { color: theme.colors.foreground }]}
                    numberOfLines={1}
                  >
                    仅保存
                  </Text>
                </Pressable>

                <Pressable
                  testID="pw-bot-save-apply-btn"
                  accessibilityRole="button"
                  disabled={savingPersona}
                  onPress={onSaveAndApply}
                  style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [
                    styles.actionBtn,
                    NO_OUTLINE_WEB,
                    WEB_CURSOR_POINTER,
                    {
                      backgroundColor: theme.colors.accent,
                      borderColor: theme.colors.accent,
                      opacity: savingPersona ? 0.58 : pressed ? 0.82 : hovered ? 0.92 : 1,
                    },
                  ]}
                >
                  {savingPersona && pendingAction === "apply" ? (
                    <ActivityIndicator size="small" color={theme.colors.accentForeground} />
                  ) : (
                    <Icon name="RefreshCw" size={13} color={theme.colors.accentForeground} />
                  )}
                  <Text
                    style={[styles.actionBtnText, { color: theme.colors.accentForeground }]}
                    numberOfLines={1}
                  >
                    保存并立即应用
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <View testID="pw-bot-settings-panel-memory" style={styles.memoryPanel}>
              <WatchMemoryPanel
                theme={theme}
                surfaceTone="modal"
                memories={memories}
                saving={savingMemory}
                deletingId={deletingMemoryId}
                onSave={onSaveMemory}
                onDelete={onDeleteMemory}
              />
            </View>
          )}
        </View>
      </Modal.Content>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalContent: {
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 18,
    gap: 0,
  },
  modalContentCompact: {
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 16,
    gap: 0,
  },
  root: {
    gap: 12,
    width: "100%",
    minWidth: 0,
  },
  tabBar: {
    flexDirection: "row",
    alignItems: "stretch",
    width: "100%",
    minWidth: 0,
    borderWidth: 1,
    padding: 3,
    gap: 3,
  },
  tabBtn: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    minHeight: 32,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  tabLabel: {
    fontSize: 12.5,
    flexShrink: 1,
  },
  tabBadge: {
    fontSize: 11,
    fontWeight: "600",
    flexShrink: 0,
  },
  tabCount: {
    fontSize: 11.5,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
    flexShrink: 0,
  },
  configPanel: {
    gap: 12,
    width: "100%",
    minWidth: 0,
  },
  memoryPanel: {
    width: "100%",
    minWidth: 0,
  },
  section: {
    gap: 6,
    width: "100%",
    minWidth: 0,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 1,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 16,
  },
  sectionStatus: {
    fontSize: 11.5,
    fontWeight: "500",
    lineHeight: 16,
    flexShrink: 0,
  },
  metaStats: {
    fontSize: 11.5,
    lineHeight: 16,
    fontVariant: ["tabular-nums"],
    flexShrink: 0,
  },
  inlineStateRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minWidth: 0,
  },
  inlineStateText: {
    fontSize: 12.5,
    lineHeight: 18,
    flex: 1,
    minWidth: 0,
  },
  sectionFootnote: {
    fontSize: 11.5,
    lineHeight: 17,
    paddingHorizontal: 2,
  },
  personaCard: {
    borderWidth: 1,
    padding: 12,
    gap: 8,
    width: "100%",
    minWidth: 0,
  },
  personaHint: {
    fontSize: 12,
    lineHeight: 17,
  },
  personaInput: {
    minHeight: 116,
    maxHeight: 280,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 9,
    fontSize: 13,
    lineHeight: 20,
  },
  actionFooter: {
    flexDirection: "row",
    alignItems: "stretch",
    width: "100%",
    minWidth: 0,
    gap: 8,
    paddingTop: 12,
    borderTopWidth: 1,
  },
  actionBtn: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderWidth: 1,
    minHeight: 36,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  actionBtnText: {
    fontSize: 12.5,
    fontWeight: "600",
  },
});
