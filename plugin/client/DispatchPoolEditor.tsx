import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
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

type ScopeState = ReturnType<typeof getModelSelectionState>;

function scopeLabel(label: string, state: ScopeState) {
  if (state === "none") return label;
  return label + (state === "partial" ? "（部分已选）" : "（已选）");
}

function ScopeCheckbox({ theme, label, state, disabled, onPress }: {
  theme: PluginTheme;
  label: string;
  state: ScopeState;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      aria-checked={state === "partial" ? "mixed" : state !== "none"}
      disabled={disabled}
      onPress={onPress}
      style={[styles.scopeCheckbox, NO_OUTLINE_WEB]}
    >
      <SelectionBox state={state === "inherited" ? "all" : state} theme={theme} />
      <Text style={[styles.scopeLabel, { color: theme.colors.foreground }]}>{label}</Text>
    </Pressable>
  );
}

export function DispatchPoolEditor({
  theme,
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

  // Browsing the multi-select catalog must not change the saved scope.
  const [browse, setBrowse] = useState({ provider: "", model: "" });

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
    if (mode === "single" && rules[0]) {
      setBrowse({ provider: rules[0].provider, model: rules[0].model ?? "" });
    }
    if (pool === "all") {
      onChangePool(availableProviders.map((p) => ({ provider: p.id })));
    } else if (Array.isArray(pool)) {
      onChangePool(normalizeDispatchPool(pool, availableProviders));
    }
  };

  const singleRule: DispatchPoolRule | null =
    mode === "single" && rules.length > 0 ? rules[0]! : null;
  const multi = mode === "multi";
  const provider = multi
    ? availableProviders.find(p => p.id === browse.provider) ?? availableProviders[0]
    : availableProviders.find(p => p.id === singleRule?.provider);
  const model = multi
    ? provider?.models.find(m => m.id === browse.model && provider.id === browse.provider) ?? provider?.models[0]
    : provider?.models.find(m => m.id === singleRule?.model);
  const thinkingOptions = (model?.thinkingOptions ?? []).map(o => o.trim()).filter(Boolean);
  const serviceOptions = availableProviders.map(p => ({
    value: p.id,
    label: multi ? scopeLabel(p.label, getProviderSelectionState(rules, p.id)) : p.label,
  }));
  if (!provider) {
    serviceOptions.unshift({ value: singleRule?.provider ?? "", label: singleRule
      ? `${singleRule.provider}（当前主机未列出）` : "请选择模型服务" });
  }
  const modelOptions = provider?.models.map(m => ({
    value: m.id,
    label: multi ? scopeLabel(m.label, getModelSelectionState(rules, provider.id, m.id)) : m.label,
  })) ?? [];
  if (!multi) {
    modelOptions.unshift({ value: "", label: "全部模型" });
    if (singleRule?.model && !model) {
      modelOptions.push({ value: singleRule.model, label: `${singleRule.model}（当前主机未列出）` });
    }
  }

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
          <SettingsSelect
            label="模型池模式"
            value={mode}
            options={MODE_ITEMS.map(item => ({ value: item.key, label: item.label }))}
            hint={MODE_ITEMS.find(item => item.key === mode)?.hint}
            disabled={saving}
            onValueChange={next => { if (next !== mode) handleSelectMode(next); }}
          />
          {hostChoices && hostChoices.length > 1 && onChangeCatalogServerId ? (
            <SettingsSelect
              label="目录主机"
              hint="仅预览该主机的可用选项，保存仍作用于当前观星台。"
              value={catalogServerId ?? ""}
              options={hostChoices.map(h => ({ value: h.serverId ?? "", label: h.label }))}
              onValueChange={id => onChangeCatalogServerId(id || null)}
              disabled={saving}
            />
          ) : null}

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
            <IconTooltipButton theme={theme} icon="RefreshCw" tooltip="刷新可用模型目录"
              size={28} disabled={loadingCatalog} loading={loadingCatalog && availableProviders.length > 0}
              onPress={onRefreshCatalog} />
          </View>

          {catalogError ? (
            <Text style={[styles.feedbackText, { color: theme.colors.statusDanger }]}>
              模型目录读取失败：{catalogError}
            </Text>
          ) : null}

          {mode === "single" || multi ? (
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
                  <SettingsSelect
                    label="模型服务"
                    hint={multi ? "用下拉选单查看模型，勾选要允许的范围。" : undefined}
                    value={provider?.id ?? singleRule?.provider ?? ""}
                    options={serviceOptions}
                    disabled={saving}
                    onValueChange={id => {
                      if (id === provider?.id) return;
                      if (multi) setBrowse({ provider: id, model: "" });
                      else onChangePool(buildSingleRule(id));
                    }}
                  />
                  {multi && provider ? (
                    <ScopeCheckbox
                      theme={theme}
                      label="允许该服务的全部模型"
                      state={getProviderSelectionState(rules, provider.id)}
                      disabled={saving}
                      onPress={() => onChangePool(toggleProviderRule(rules, provider.id, availableProviders))}
                    />
                  ) : null}
                  {provider && (provider.models.length > 0 || singleRule?.model) ? (
                    <SettingsSelect
                      label="模型"
                      value={model?.id ?? singleRule?.model ?? ""}
                      options={modelOptions}
                      disabled={saving}
                      onValueChange={id => {
                        if (id === model?.id) return;
                        if (multi) setBrowse({ provider: provider.id, model: id });
                        else onChangePool(buildSingleRule(provider.id, id));
                      }}
                    />
                  ) : null}
                  {multi && provider && model ? (
                    <>
                      <ScopeCheckbox
                        theme={theme}
                        label={thinkingOptions.length ? "允许该模型的全部思考等级" : "允许该模型"}
                        state={getModelSelectionState(rules, provider.id, model.id)}
                        disabled={saving}
                        onPress={() => onChangePool(toggleModelRule(rules, provider.id, model.id, availableProviders))}
                      />
                      {thinkingOptions.length ? (
                        <View style={styles.levels}>
                          {thinkingOptions.map(level => (
                            <ScopeCheckbox
                              key={level}
                              theme={theme}
                              label={level}
                              state={isThinkingSelected(rules, provider.id, model.id, level) ? "all" : "none"}
                              disabled={saving}
                              onPress={() => onChangePool(toggleThinkingRule(rules, provider.id, model.id, level, availableProviders))}
                            />
                          ))}
                        </View>
                      ) : null}
                    </>
                  ) : null}
                  {singleRule && provider && model && (thinkingOptions.length || singleRule.thinkingOptionId) ? (
                    <SettingsSelect
                      label="思考等级"
                      value={singleRule.thinkingOptionId ?? ""}
                      options={[
                        { value: "", label: "全部等级" },
                        ...thinkingOptions.map(level => ({ value: level, label: level })),
                        ...(singleRule.thinkingOptionId && !thinkingOptions.includes(singleRule.thinkingOptionId)
                          ? [{ value: singleRule.thinkingOptionId, label: `${singleRule.thinkingOptionId}（当前主机未列出）` }] : []),
                      ]}
                      disabled={saving}
                      onValueChange={level => onChangePool(buildSingleRule(provider.id, model.id, level))}
                    />
                  ) : null}
                </>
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
              <View style={styles.preservedList}>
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
                    <Text style={[styles.scopeLabel, { color: theme.colors.foreground }]}>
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
  scopeCheckbox: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 32,
    gap: 8,
  },
  scopeLabel: {
    flex: 1,
    fontSize: 12.5,
    textAlign: "left",
  },
  levels: {
    paddingLeft: 24,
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
  preservedList: {
    gap: 6,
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
