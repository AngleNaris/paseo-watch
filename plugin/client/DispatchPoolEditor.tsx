import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import type { DispatchPool, ProviderOption } from "../shared/contracts";
import { WatchCollapsible } from "./WatchCollapsible";
import {
  type DispatchPoolMode,
  type DispatchPoolRule,
  buildSingleRule,
  deriveDispatchPoolMode,
  describeDispatchPool,
  dispatchPoolsEqual,
  findUnavailableRules,
  formatRuleLabel,
  getModelSelectionState,
  getProviderSelectionState,
  isThinkingSelected,
  normalizeDispatchPool,
  ruleKey,
  toggleModelRule,
  toggleProviderRule,
  toggleThinkingRule,
} from "./dispatchPoolModel";
import { IconTooltipButton } from "./IconTooltipButton";
import { ensureWatchCardStyles } from "./web";

const NO_OUTLINE_WEB =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0, boxShadow: "none" } as unknown as ViewStyle)
    : undefined;

const MODE_ITEMS: readonly { key: DispatchPoolMode; label: string; hint: string }[] = [
  { key: "auto", label: "自主决定", hint: "沿用默认派发" },
  { key: "all", label: "全局全选", hint: "放开全部可用" },
  { key: "single", label: "锁定单个", hint: "固定单一组合" },
  { key: "multi", label: "自定义范围", hint: "限定可选范围" },
];

export interface DispatchPoolHostChoice {
  serverId: string | null;
  label: string;
}

export interface DispatchPoolEditorProps {
  theme: PluginTheme;
  compact: boolean;
  pool: DispatchPool;
  savedPool: DispatchPool;
  providers: readonly ProviderOption[];
  loadingCatalog: boolean;
  catalogError: string | null;
  saving: boolean;
  saveError: string | null;
  savedFeedback: string | null;
  defaultExpanded?: boolean;
  hostChoices?: readonly DispatchPoolHostChoice[];
  catalogServerId: string | null;
  onChangeCatalogServerId?: (serverId: string | null) => void;
  onRefreshCatalog: () => void;
  onChangePool: (next: DispatchPool) => void;
  onSave: () => void;
  onDiscard: () => void;
}

function SelectionBox({
  state,
  theme,
}: {
  state: "all" | "partial" | "none";
  theme: PluginTheme;
}) {
  const active = state !== "none";
  return (
    <View
      style={[
        styles.checkBox,
        {
          backgroundColor:
            state === "all"
              ? theme.colors.accent
              : state === "partial"
                ? theme.colors.surface2
                : theme.colors.surface0,
          borderColor: active ? theme.colors.accent : theme.colors.border,
        },
      ]}
    >
      {state === "all" ? (
        <Icon name="Check" size={11} color={theme.colors.accentForeground} />
      ) : state === "partial" ? (
        <View style={[styles.partialDot, { backgroundColor: theme.colors.accent }]} />
      ) : null}
    </View>
  );
}

export function DispatchPoolEditor({
  theme,
  compact,
  pool,
  savedPool,
  providers,
  loadingCatalog,
  catalogError,
  saving,
  saveError,
  savedFeedback,
  defaultExpanded = false,
  hostChoices,
  catalogServerId,
  onChangeCatalogServerId,
  onRefreshCatalog,
  onChangePool,
  onSave,
  onDiscard,
}: DispatchPoolEditorProps) {
  const [panelOpen, setPanelOpen] = useState(defaultExpanded);
  const [toggleHover, setToggleHover] = useState(false);

  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles(theme.colors);
  }, [theme.colors]);

  const availableProviders = useMemo(
    () => providers.filter((p) => p.available),
    [providers],
  );

  const derivedMode = useMemo(() => deriveDispatchPoolMode(pool), [pool]);
  const [explicitMode, setExplicitMode] = useState<DispatchPoolMode | null>(null);

  const isDirty = useMemo(() => !dispatchPoolsEqual(pool, savedPool), [pool, savedPool]);
  useEffect(() => {
    if (!isDirty) {
      setExplicitMode(null);
    }
  }, [isDirty, savedPool]);

  const mode: DispatchPoolMode = explicitMode ?? derivedMode;
  const modeLabel = MODE_ITEMS.find((m) => m.key === mode)?.label ?? "自主决定";

  const rules: readonly DispatchPoolRule[] = useMemo(
    () => (Array.isArray(pool) ? pool : []),
    [pool],
  );

  // Every Provider accordion defaults to collapsed so expanding the pool stays calm and scannable.
  const [expandedProviders, setExpandedProviders] = useState<Record<string, boolean>>({});
  const [hostMenuOpen, setHostMenuOpen] = useState(false);
  const hostTrigger = useRef<{ focus?(): void; contains?(node: unknown): boolean } | null>(null);
  const hostPanel = useRef<{ contains?(node: unknown): boolean } | null>(null);
  useEffect(() => {
    if (!hostMenuOpen || Platform.OS !== "web") return;
    type Event = { key?: string; target?: unknown; preventDefault?(): void };
    const g = globalThis as unknown as {
      addEventListener(type: string, handler: (event: Event) => void): void;
      removeEventListener(type: string, handler: (event: Event) => void): void;
    };
    const inside = (target: unknown) => hostPanel.current?.contains?.(target) || hostTrigger.current?.contains?.(target);
    const pointer = (event: Event) => { if (!inside(event.target)) setHostMenuOpen(false); };
    const key = (event: Event) => {
      if (event.key !== "Escape" || !inside(event.target)) return;
      event.preventDefault?.();
      setHostMenuOpen(false);
      hostTrigger.current?.focus?.();
    };
    g.addEventListener("pointerdown", pointer);
    g.addEventListener("keydown", key);
    return () => { g.removeEventListener("pointerdown", pointer); g.removeEventListener("keydown", key); };
  }, [hostMenuOpen]);
  const [hoveredHostChoice, setHoveredHostChoice] = useState<string | null>(null);

  const unavailableRules = useMemo(
    () => (Array.isArray(pool) ? findUnavailableRules(pool, providers) : []),
    [pool, providers],
  );

  const summaryText = explicitMode && explicitMode !== derivedMode && rules.length === 0
    ? "尚未选择模型"
    : describeDispatchPool(pool, providers);

  const handleSelectMode = (nextMode: DispatchPoolMode) => {
    setExplicitMode(nextMode);
    if (nextMode === "auto") {
      onChangePool([]);
      return;
    }
    if (nextMode === "all") {
      onChangePool("all");
      return;
    }
    if (nextMode === "single") {
      if (Array.isArray(pool) && pool.length > 0) {
        onChangePool([pool[0]!]);
      } else if (availableProviders[0]) {
        onChangePool(buildSingleRule(availableProviders[0].id));
      } else {
        onChangePool([]);
      }
      return;
    }
    if (pool === "all") {
      onChangePool(availableProviders.map((p) => ({ provider: p.id })));
    } else if (Array.isArray(pool)) {
      onChangePool(normalizeDispatchPool(pool, availableProviders));
    }
  };

  const singleRule: DispatchPoolRule | null =
    mode === "single" && rules.length > 0 ? rules[0]! : null;
  const singleProvider = useMemo(
    () => availableProviders.find((p) => p.id === singleRule?.provider) ?? null,
    [availableProviders, singleRule?.provider],
  );
  const singleModel = useMemo(
    () => singleProvider?.models.find((m) => m.id === singleRule?.model) ?? null,
    [singleProvider, singleRule?.model],
  );
  const singleThinkingOptions = useMemo(
    () => (singleModel?.thinkingOptions ?? []).map((o) => o.trim()).filter(Boolean),
    [singleModel],
  );

  const activeHostLabel = useMemo(() => {
    if (!hostChoices || hostChoices.length <= 1) return null;
    return (
      hostChoices.find((h) => h.serverId === catalogServerId)?.label ??
      hostChoices[0]?.label ??
      "本机"
    );
  }, [catalogServerId, hostChoices]);

  const removeRule = (target: DispatchPoolRule) => {
    if (!Array.isArray(pool)) return;
    const key = ruleKey(target);
    onChangePool(pool.filter((item) => ruleKey(item) !== key));
  };

  return (
    <View
      testID="pw-dispatch-pool"
      style={[
        styles.shell,
        {
          backgroundColor: theme.colors.surface1,
          borderColor:
            isDirty || toggleHover ? theme.colors.accent : theme.colors.border,
        },
      ]}
    >
      {/* Default-collapsed single-line summary toggle */}
      <Pressable
        testID="pw-dispatch-pool-toggle"
        accessibilityRole="button"
        accessibilityLabel={`${panelOpen ? "收起" : "展开"} Bot 派发可选模型池`}
        aria-expanded={panelOpen}
        onHoverIn={() => setToggleHover(true)}
        onHoverOut={() => setToggleHover(false)}
        onFocus={() => setToggleHover(true)}
        onBlur={() => setToggleHover(false)}
        onPress={() => setPanelOpen((prev) => !prev)}
        style={[
          styles.collapseBar,
          NO_OUTLINE_WEB,
          {
            backgroundColor: toggleHover ? theme.colors.surface2 : theme.colors.surface1,
          },
        ]}
      >
        <View style={styles.collapseBarLeft}>
          <View
            style={[
              styles.modePill,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: mode === "auto" ? theme.colors.border : theme.colors.accent,
              },
            ]}
          >
            <Text
              style={[
                styles.modePillText,
                {
                  color: mode === "auto" ? theme.colors.foregroundMuted : theme.colors.accent,
                },
              ]}
              numberOfLines={1}
            >
              {modeLabel}
            </Text>
          </View>
          <Text
            style={[styles.collapseSummaryText, { color: theme.colors.foreground }]}
            numberOfLines={1}
          >
            {summaryText}
          </Text>
        </View>

        <View style={styles.collapseBarRight}>
          {isDirty ? (
            <Text style={[styles.dirtyTag, { color: theme.colors.accent }]}>未保存</Text>
          ) : null}
          <Text style={[styles.toggleLabel, { color: theme.colors.foregroundMuted }]}>
            {panelOpen ? "收起" : "配置"}
          </Text>
          <View
            testID={panelOpen ? "pw-chevron-open" : "pw-chevron-closed"}
            style={styles.chevronWrap}
          >
            <Icon name="ChevronDown" size={14} color={theme.colors.foregroundMuted} />
          </View>
        </View>
      </Pressable>

      <WatchCollapsible open={panelOpen}>
        <View
          style={[
            styles.expandedBody,
            {
              borderTopColor: theme.colors.border,
            },
          ]}
        >
          {/* 4-mode segmented selector */}
          <View style={styles.modeGrid}>
            {MODE_ITEMS.map((item) => {
              const active = mode === item.key;
              return (
                <Pressable
                  key={item.key}
                  accessibilityRole="button"
                  accessibilityLabel={`模型池模式：${item.label}`}
                  disabled={saving}
                  onPress={() => handleSelectMode(item.key)}
                  style={({ pressed }) => [
                    styles.modeBtn,
                    compact ? styles.modeBtnCompact : styles.modeBtnDesktop,
                    NO_OUTLINE_WEB,
                    {
                      backgroundColor: active ? theme.colors.surface2 : theme.colors.surface0,
                      borderColor: active ? theme.colors.accent : theme.colors.border,
                      opacity: saving ? 0.6 : pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.modeBtnLabel,
                      {
                        color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                        fontWeight: active ? "600" : "500",
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {item.label}
                  </Text>
                  <Text
                    style={[styles.modeBtnHint, { color: theme.colors.foregroundMuted }]}
                    numberOfLines={1}
                  >
                    {item.hint}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Truthful summary & catalog utility bar */}
          <View
            style={[
              styles.summaryBar,
              {
                backgroundColor: theme.colors.surface0,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Text style={[styles.summaryText, { color: theme.colors.foreground }]}>
              {summaryText}
            </Text>
            <View style={styles.catalogControls}>
              {hostChoices && hostChoices.length > 1 && onChangeCatalogServerId ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="切换查看模型目录的主机"
                  ref={hostTrigger as never}
                  aria-expanded={hostMenuOpen}
                  aria-controls="pw-pool-host-options"
                  onPress={() => setHostMenuOpen((prev) => !prev)}
                  style={[
                    styles.catalogBtn,
                    NO_OUTLINE_WEB,
                    {
                      backgroundColor: theme.colors.surface1,
                      borderColor: hostMenuOpen ? theme.colors.accent : theme.colors.border,
                    },
                  ]}
                >
                  <Icon name="Server" size={12} color={theme.colors.foregroundMuted} />
                  <Text
                    style={[styles.catalogBtnText, { color: theme.colors.foregroundMuted }]}
                    numberOfLines={1}
                  >
                    {activeHostLabel}
                  </Text>
                  <Icon
                    name={hostMenuOpen ? "ChevronUp" : "ChevronDown"}
                    size={12}
                    color={theme.colors.foregroundMuted}
                  />
                </Pressable>
              ) : null}

              <IconTooltipButton theme={theme} icon="RefreshCw" tooltip="刷新可用模型目录"
                size={28} disabled={loadingCatalog} loading={loadingCatalog && availableProviders.length > 0}
                onPress={onRefreshCatalog} />
            </View>
          </View>

          {hostMenuOpen && hostChoices && hostChoices.length > 1 && onChangeCatalogServerId ? (
            <View
              ref={hostPanel as never}
              nativeID="pw-pool-host-options"
              style={[
                styles.hostPickerRow,
                {
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Text style={[styles.hostPickerHint, { color: theme.colors.foregroundMuted }]}>
                目录主机（仅预览该主机可用选项，保存仍作用于当前观星台）：
              </Text>
              <View style={styles.pillWrap}>
                {hostChoices.map((choice) => {
                  const choiceKey = choice.serverId ?? "__local__";
                  const active = choice.serverId === catalogServerId;
                  const hovered = hoveredHostChoice === choiceKey;
                  return (
                    <Pressable
                      key={choiceKey}
                      accessibilityRole="button"
                      onHoverIn={() => setHoveredHostChoice(choiceKey)}
                      onHoverOut={() => setHoveredHostChoice((prev) => (prev === choiceKey ? null : prev))}
                      onPress={() => {
                        onChangeCatalogServerId(choice.serverId);
                        setHostMenuOpen(false);
                        hostTrigger.current?.focus?.();
                      }}
                      style={[
                        styles.pill,
                        NO_OUTLINE_WEB,
                        Platform.OS === "web" ? ({ cursor: "pointer" } as unknown as ViewStyle) : undefined,
                        {
                          backgroundColor: active || hovered ? theme.colors.surface2 : theme.colors.surface1,
                          borderColor: active
                            ? theme.colors.accent
                            : hovered
                              ? theme.colors.foregroundMuted
                              : theme.colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.pillText,
                          {
                            color: active || hovered ? theme.colors.foreground : theme.colors.foregroundMuted,
                            fontWeight: active ? "600" : hovered ? "500" : "400",
                          },
                        ]}
                      >
                        {choice.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          {catalogError ? (
            <Text style={[styles.feedbackText, { color: theme.colors.statusDanger }]}>
              模型目录读取失败：{catalogError}
            </Text>
          ) : null}

          {/* Single-lock selector */}
          {mode === "single" ? (
            <View style={styles.selectorBody}>
              {loadingCatalog && availableProviders.length === 0 ? (
                <View style={styles.loadingRow}>
                  <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
                  <Text style={[styles.hintText, { color: theme.colors.foregroundMuted }]}>
                    正在读取可用模型…
                  </Text>
                </View>
              ) : availableProviders.length === 0 ? (
                <Text style={[styles.hintText, { color: theme.colors.foregroundMuted }]}>
                  此主机暂无可用模型服务。可刷新后重试。
                </Text>
              ) : (
                <>
                  <View style={styles.fieldGroup}>
                    <Text style={[styles.fieldLabel, { color: theme.colors.foreground }]}>
                      模型服务
                    </Text>
                    <View style={styles.pillWrap}>
                      {availableProviders.map((p) => {
                        const active = singleRule?.provider === p.id;
                        return (
                          <Pressable
                            key={p.id}
                            accessibilityRole="button"
                            onPress={() => onChangePool(buildSingleRule(p.id))}
                            style={[
                              styles.pill,
                              NO_OUTLINE_WEB,
                              {
                                backgroundColor: active ? theme.colors.surface2 : theme.colors.surface0,
                                borderColor: active ? theme.colors.accent : theme.colors.border,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.pillText,
                                {
                                  color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                                  fontWeight: active ? "600" : "400",
                                },
                              ]}
                            >
                              {p.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                      {singleRule && !singleProvider ? (
                        <View
                          style={[
                            styles.pill,
                            {
                              backgroundColor: theme.colors.surface2,
                              borderColor: theme.colors.statusWarning,
                            },
                          ]}
                        >
                          <Text style={[styles.pillText, { color: theme.colors.foreground }]}>
                            {singleRule.provider}（当前主机未列出）
                          </Text>
                        </View>
                      ) : null}
                    </View>
                  </View>

                  {singleProvider && singleProvider.models.length > 0 ? (
                    <View style={styles.fieldGroup}>
                      <Text style={[styles.fieldLabel, { color: theme.colors.foreground }]}>
                        模型
                      </Text>
                      <View style={styles.pillWrap}>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => onChangePool(buildSingleRule(singleProvider.id))}
                          style={[
                            styles.pill,
                            NO_OUTLINE_WEB,
                            {
                              backgroundColor: !singleRule?.model
                                ? theme.colors.surface2
                                : theme.colors.surface0,
                              borderColor: !singleRule?.model
                                ? theme.colors.accent
                                : theme.colors.border,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.pillText,
                              {
                                color: !singleRule?.model
                                  ? theme.colors.foreground
                                  : theme.colors.foregroundMuted,
                                fontWeight: !singleRule?.model ? "600" : "400",
                              },
                            ]}
                          >
                            全部模型
                          </Text>
                        </Pressable>
                        {singleProvider.models.map((m) => {
                          const active = singleRule?.model === m.id;
                          return (
                            <Pressable
                              key={m.id}
                              accessibilityRole="button"
                              onPress={() => onChangePool(buildSingleRule(singleProvider.id, m.id))}
                              style={[
                                styles.pill,
                                NO_OUTLINE_WEB,
                                {
                                  backgroundColor: active
                                    ? theme.colors.surface2
                                    : theme.colors.surface0,
                                  borderColor: active ? theme.colors.accent : theme.colors.border,
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.pillText,
                                  {
                                    color: active
                                      ? theme.colors.foreground
                                      : theme.colors.foregroundMuted,
                                    fontWeight: active ? "600" : "400",
                                  },
                                ]}
                              >
                                {m.label}
                              </Text>
                            </Pressable>
                          );
                        })}
                        {singleRule?.model && !singleModel ? (
                          <View
                            style={[
                              styles.pill,
                              {
                                backgroundColor: theme.colors.surface2,
                                borderColor: theme.colors.statusWarning,
                              },
                            ]}
                          >
                            <Text style={[styles.pillText, { color: theme.colors.foreground }]}>
                              {singleRule.model}（当前主机未列出）
                            </Text>
                          </View>
                        ) : null}
                      </View>
                    </View>
                  ) : null}

                  {singleProvider && singleModel && singleThinkingOptions.length > 0 ? (
                    <View style={styles.fieldGroup}>
                      <Text style={[styles.fieldLabel, { color: theme.colors.foreground }]}>
                        思考等级
                      </Text>
                      <View style={styles.pillWrap}>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() =>
                            onChangePool(buildSingleRule(singleProvider.id, singleModel.id))
                          }
                          style={[
                            styles.pill,
                            NO_OUTLINE_WEB,
                            {
                              backgroundColor: !singleRule?.thinkingOptionId
                                ? theme.colors.surface2
                                : theme.colors.surface0,
                              borderColor: !singleRule?.thinkingOptionId
                                ? theme.colors.accent
                                : theme.colors.border,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.pillText,
                              {
                                color: !singleRule?.thinkingOptionId
                                  ? theme.colors.foreground
                                  : theme.colors.foregroundMuted,
                                fontWeight: !singleRule?.thinkingOptionId ? "600" : "400",
                              },
                            ]}
                          >
                            全部等级
                          </Text>
                        </Pressable>
                        {singleThinkingOptions.map((opt) => {
                          const active = singleRule?.thinkingOptionId === opt;
                          return (
                            <Pressable
                              key={opt}
                              accessibilityRole="button"
                              onPress={() =>
                                onChangePool(buildSingleRule(singleProvider.id, singleModel.id, opt))
                              }
                              style={[
                                styles.pill,
                                NO_OUTLINE_WEB,
                                {
                                  backgroundColor: active
                                    ? theme.colors.surface2
                                    : theme.colors.surface0,
                                  borderColor: active ? theme.colors.accent : theme.colors.border,
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.pillText,
                                  {
                                    color: active
                                      ? theme.colors.foreground
                                      : theme.colors.foregroundMuted,
                                    fontWeight: active ? "600" : "400",
                                  },
                                ]}
                              >
                                {opt}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>
                  ) : null}
                </>
              )}
            </View>
          ) : null}

          {/* Multi-select accordion (all providers default collapsed) */}
          {mode === "multi" ? (
            <View style={styles.selectorBody}>
              {loadingCatalog && availableProviders.length === 0 ? (
                <View style={styles.loadingRow}>
                  <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
                  <Text style={[styles.hintText, { color: theme.colors.foregroundMuted }]}>
                    正在读取可用模型…
                  </Text>
                </View>
              ) : availableProviders.length === 0 ? (
                <Text style={[styles.hintText, { color: theme.colors.foregroundMuted }]}>
                  此主机暂无可用模型服务。可刷新后重试。
                </Text>
              ) : (
                <View style={styles.providerList}>
                  {availableProviders.map((provider) => {
                    const pState = getProviderSelectionState(rules, provider.id);
                    const isExpanded = Boolean(expandedProviders[provider.id]);
                    const pRuleCount = rules.filter((r) => r.provider === provider.id).length;
                    const statusLabel =
                      pState === "all"
                        ? "全部模型"
                        : pState === "partial"
                          ? `已选 ${pRuleCount} 项`
                          : "未选";
                    return (
                      <View
                        key={provider.id}
                        style={[
                          styles.providerBox,
                          {
                            backgroundColor: theme.colors.surface0,
                            borderColor:
                              pState !== "none" ? theme.colors.accent : theme.colors.border,
                          },
                        ]}
                      >
                        <View style={styles.providerHeader}>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`全选或取消 ${provider.label} 的模型`}
                            onPress={() =>
                              onChangePool(toggleProviderRule(rules, provider.id, availableProviders))
                            }
                            style={[styles.providerToggleArea, NO_OUTLINE_WEB]}
                          >
                            <SelectionBox state={pState} theme={theme} />
                            <Text
                              style={[styles.providerTitle, { color: theme.colors.foreground }]}
                              numberOfLines={1}
                            >
                              {provider.label}
                            </Text>
                          </Pressable>

                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`${isExpanded ? "收起" : "展开"} ${provider.label} 模型列表`}
                            onPress={() =>
                              setExpandedProviders((prev) => ({
                                ...prev,
                                [provider.id]: !prev[provider.id],
                              }))
                            }
                            style={[styles.providerExpandBtn, NO_OUTLINE_WEB]}
                          >
                            <Text
                              style={[
                                styles.providerStatusText,
                                {
                                  color:
                                    pState !== "none"
                                      ? theme.colors.accent
                                      : theme.colors.foregroundMuted,
                                },
                              ]}
                            >
                              {statusLabel}
                            </Text>
                            <View
                              testID={isExpanded ? "pw-chevron-open" : "pw-chevron-closed"}
                              style={styles.chevronWrap}
                            >
                              <Icon
                                name="ChevronDown"
                                size={14}
                                color={theme.colors.foregroundMuted}
                              />
                            </View>
                          </Pressable>
                        </View>

                        <WatchCollapsible open={isExpanded}>
                          <View
                            style={[
                              styles.modelList,
                              { borderTopColor: theme.colors.border },
                            ]}
                          >
                            {provider.models.length === 0 ? (
                              <Text style={[styles.hintText, { color: theme.colors.foregroundMuted }]}>
                                此服务未列出具体模型，可选择该服务提供的全部模型。
                              </Text>
                            ) : (
                              provider.models.map((model) => {
                                const mState = getModelSelectionState(rules, provider.id, model.id);
                                const checkState: "all" | "partial" | "none" =
                                  mState === "inherited" || mState === "all"
                                    ? "all"
                                    : mState === "partial"
                                      ? "partial"
                                      : "none";
                                const tOpts = (model.thinkingOptions ?? [])
                                  .map((o) => o.trim())
                                  .filter(Boolean);
                                return (
                                  <View
                                    key={model.id}
                                    style={[
                                      styles.modelRow,
                                      {
                                        backgroundColor: theme.colors.surface1,
                                        borderColor: theme.colors.border,
                                      },
                                    ]}
                                  >
                                    <Pressable
                                      accessibilityRole="button"
                                      accessibilityLabel={`选择模型 ${provider.label} ${model.label}`}
                                      onPress={() =>
                                        onChangePool(
                                          toggleModelRule(
                                            rules,
                                            provider.id,
                                            model.id,
                                            availableProviders,
                                          ),
                                        )
                                      }
                                      style={[styles.modelHeaderBtn, NO_OUTLINE_WEB]}
                                    >
                                      <SelectionBox state={checkState} theme={theme} />
                                      <Text
                                        style={[
                                          styles.modelLabel,
                                          {
                                            color:
                                              checkState !== "none"
                                                ? theme.colors.foreground
                                                : theme.colors.foregroundMuted,
                                            fontWeight: checkState !== "none" ? "600" : "400",
                                          },
                                        ]}
                                      >
                                        {model.label}
                                      </Text>
                                      {checkState === "all" && tOpts.length > 0 ? (
                                        <Text
                                          style={[
                                            styles.modelScopeTag,
                                            { color: theme.colors.foregroundMuted },
                                          ]}
                                        >
                                          全部等级
                                        </Text>
                                      ) : null}
                                    </Pressable>

                                    {tOpts.length > 0 ? (
                                      <View style={styles.thinkingRow}>
                                        {tOpts.map((opt) => {
                                          const picked = isThinkingSelected(
                                            rules,
                                            provider.id,
                                            model.id,
                                            opt,
                                          );
                                          return (
                                            <Pressable
                                              key={opt}
                                              accessibilityRole="button"
                                              accessibilityLabel={`${model.label} 思考等级 ${opt}`}
                                              onPress={() =>
                                                onChangePool(
                                                  toggleThinkingRule(
                                                    rules,
                                                    provider.id,
                                                    model.id,
                                                    opt,
                                                    availableProviders,
                                                  ),
                                                )
                                              }
                                              style={[
                                                styles.thinkingChip,
                                                NO_OUTLINE_WEB,
                                                {
                                                  backgroundColor: picked
                                                    ? theme.colors.surface2
                                                    : theme.colors.surface0,
                                                  borderColor: picked
                                                    ? theme.colors.accent
                                                    : theme.colors.border,
                                                },
                                              ]}
                                            >
                                              <Text
                                                style={[
                                                  styles.thinkingChipText,
                                                  {
                                                    color: picked
                                                      ? theme.colors.foreground
                                                      : theme.colors.foregroundMuted,
                                                    fontWeight: picked ? "600" : "400",
                                                  },
                                                ]}
                                              >
                                                {opt}
                                              </Text>
                                            </Pressable>
                                          );
                                        })}
                                      </View>
                                    ) : null}
                                  </View>
                                );
                              })
                            )}
                          </View>
                        </WatchCollapsible>
                      </View>
                    );
                  })}
                </View>
              )}
            </View>
          ) : null}

          {/* Preserved unavailable / other-host entries */}
          {(mode === "single" || mode === "multi") && unavailableRules.length > 0 ? (
            <View
              style={[
                styles.preservedBox,
                {
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Text style={[styles.preservedTitle, { color: theme.colors.foregroundMuted }]}>
                已保留的其他主机或当前不可用条目（刷新目录不会丢失）
              </Text>
              <View style={styles.pillWrap}>
                {unavailableRules.map((rule) => (
                  <View
                    key={ruleKey(rule)}
                    style={[
                      styles.preservedPill,
                      {
                        backgroundColor: theme.colors.surface1,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <Text style={[styles.pillText, { color: theme.colors.foreground }]}>
                      {formatRuleLabel(rule, providers)}
                    </Text>
                    <IconTooltipButton theme={theme} icon="X" tooltip={`移除保留条目 ${formatRuleLabel(rule, providers)}`}
                      size={26} onPress={() => removeRule(rule)} />
                  </View>
                ))}
              </View>
            </View>
          ) : null}

          {saveError ? (
            <Text style={[styles.feedbackText, { color: theme.colors.statusDanger }]}>
              {saveError}
            </Text>
          ) : savedFeedback ? (
            <Text style={[styles.feedbackText, { color: theme.colors.statusSuccess }]}>
              {savedFeedback}
            </Text>
          ) : null}

          {/* Tier 1 + Tier 2 footer */}
          <View style={styles.actionFooter}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="撤销模型池修改"
              disabled={saving || (!isDirty && explicitMode === null)}
              onPress={() => {
                setExplicitMode(null);
                onDiscard();
              }}
              style={[
                styles.secondaryBtn,
                NO_OUTLINE_WEB,
                {
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                  opacity: saving || (!isDirty && explicitMode === null) ? 0.55 : 1,
                },
              ]}
            >
              <Text style={[styles.btnText, { color: theme.colors.foregroundMuted }]}>
                撤销修改
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="保存派发模型池"
              disabled={saving || !isDirty}
              onPress={onSave}
              style={({ pressed }) => [
                styles.primaryBtn,
                NO_OUTLINE_WEB,
                {
                  backgroundColor:
                    isDirty && !saving ? theme.colors.accent : theme.colors.surface2,
                  borderColor:
                    isDirty && !saving ? theme.colors.accent : theme.colors.border,
                  opacity: !isDirty || saving ? 0.55 : pressed ? 0.85 : 1,
                },
              ]}
            >
              {saving ? (
                <ActivityIndicator size="small" color={theme.colors.accentForeground} />
              ) : (
                <Icon
                  name="Check"
                  size={13}
                  color={isDirty ? theme.colors.accentForeground : theme.colors.foregroundMuted}
                />
              )}
              <Text
                style={[
                  styles.btnText,
                  {
                    color: isDirty ? theme.colors.accentForeground : theme.colors.foregroundMuted,
                  },
                ]}
              >
                保存模型池
              </Text>
            </Pressable>
          </View>
        </View>
      </WatchCollapsible>
    </View>
  );
}

const styles = StyleSheet.create({
  shell: {
    borderWidth: 1,
    width: "100%",
    minWidth: 0,
  },
  collapseBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    minHeight: 42,
    paddingHorizontal: 12,
    paddingVertical: 9,
    width: "100%",
    minWidth: 0,
  },
  collapseBarLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  modePill: {
    borderWidth: 1,
    paddingHorizontal: 7,
    paddingVertical: 2,
    flexShrink: 0,
  },
  modePillText: {
    fontSize: 11.5,
    fontWeight: "600",
  },
  collapseSummaryText: {
    fontSize: 12.5,
    flex: 1,
    minWidth: 0,
    textAlign: "left",
  },
  collapseBarRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  dirtyTag: {
    fontSize: 11.5,
    fontWeight: "600",
  },
  toggleLabel: {
    fontSize: 12,
  },
  chevronWrap: {
    alignItems: "center",
    justifyContent: "center",
  },
  expandedBody: {
    borderTopWidth: 1,
    padding: 12,
    gap: 10,
  },
  modeGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  modeBtn: {
    flexDirection: "column",
    alignItems: "flex-start",
    justifyContent: "center",
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 2,
    minWidth: 0,
  },
  modeBtnDesktop: {
    flex: 1,
    minWidth: 120,
  },
  modeBtnCompact: {
    flexBasis: "48%",
    flexGrow: 1,
    minWidth: 132,
  },
  modeBtnLabel: {
    fontSize: 12.5,
    textAlign: "left",
  },
  modeBtnHint: {
    fontSize: 11,
    textAlign: "left",
  },
  summaryBar: {
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  summaryText: {
    fontSize: 12.5,
    lineHeight: 18,
    flex: 1,
    minWidth: 0,
  },
  catalogControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  catalogBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderWidth: 1,
    height: 28,
    paddingHorizontal: 8,
    maxWidth: 150,
  },
  catalogBtnText: {
    fontSize: 11.5,
    flexShrink: 1,
  },
  iconOnlyBtn: {
    display: "flex",
    flexDirection: "row",
    width: 28,
    height: 28,
    padding: 0,
    margin: 0,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    ...(Platform.OS === "web" ? ({ boxSizing: "border-box", lineHeight: 0 } as unknown as ViewStyle) : {}),
  },
  hostPickerRow: {
    borderWidth: 1,
    padding: 8,
    gap: 6,
  },
  hostPickerHint: {
    fontSize: 11.5,
    lineHeight: 16,
  },
  selectorBody: {
    gap: 10,
  },
  loadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 6,
  },
  hintText: {
    fontSize: 12,
    lineHeight: 17,
  },
  fieldGroup: {
    gap: 6,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: "600",
  },
  pillWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  pill: {
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  pillText: {
    fontSize: 12,
  },
  providerList: {
    gap: 8,
  },
  providerBox: {
    borderWidth: 1,
  },
  providerHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 38,
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 8,
  },
  providerToggleArea: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  providerTitle: {
    fontSize: 13,
    fontWeight: "600",
    flexShrink: 1,
    textAlign: "left",
  },
  providerExpandBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 2,
    paddingLeft: 6,
    flexShrink: 0,
  },
  providerStatusText: {
    fontSize: 11.5,
    fontWeight: "500",
  },
  checkBox: {
    width: 16,
    height: 16,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  partialDot: {
    width: 8,
    height: 2,
  },
  modelList: {
    borderTopWidth: 1,
    padding: 8,
    gap: 6,
  },
  modelRow: {
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 7,
    gap: 7,
  },
  modelHeaderBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
    gap: 8,
    width: "100%",
    minWidth: 0,
  },
  modelLabel: {
    fontSize: 12.5,
    flex: 1,
    minWidth: 0,
    textAlign: "left",
  },
  modelScopeTag: {
    fontSize: 11,
    flexShrink: 0,
  },
  thinkingRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 5,
    paddingLeft: 24,
  },
  thinkingChip: {
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  thinkingChipText: {
    fontSize: 11.5,
  },
  preservedBox: {
    borderWidth: 1,
    padding: 9,
    gap: 6,
  },
  preservedTitle: {
    fontSize: 11.5,
    lineHeight: 16,
  },
  preservedPill: {
    borderWidth: 1,
    paddingLeft: 9,
    paddingRight: 5,
    paddingVertical: 4,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  removePillBtn: {
    padding: 2,
  },
  feedbackText: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  actionFooter: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    minWidth: 0,
    gap: 8,
  },
  secondaryBtn: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    borderWidth: 1,
    minHeight: 34,
    paddingHorizontal: 12,
    paddingVertical: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryBtn: {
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
  btnText: {
    fontSize: 12.5,
    fontWeight: "600",
  },
});
