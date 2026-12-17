import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import type { WatchMemoryCategory, WatchMemoryItem } from "../shared/contracts";
import { WatchCollapsible } from "./WatchCollapsible";
import {
  MEMORY_CATEGORY_OPTIONS,
  formatRelativeTime,
  getMemoryCategoryLabel,
} from "./watchTypes";
import { ensureWatchCardStyles } from "./web";
import { IconTooltipButton } from "./IconTooltipButton";

const NO_OUTLINE_WEB =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0, boxShadow: "none" } as unknown as ViewStyle)
    : undefined;

const WEB_CURSOR_POINTER =
  Platform.OS === "web" ? ({ cursor: "pointer" } as unknown as ViewStyle) : undefined;

const WEB_PRE_WRAP =
  Platform.OS === "web"
    ? ({ whiteSpace: "pre-wrap", overflowWrap: "anywhere", wordBreak: "break-word" } as unknown as TextStyle)
    : undefined;

const TAB_CATEGORY_ORDER: readonly WatchMemoryCategory[] = [
  "goal",
  "preference",
  "project",
  "rule",
  "host",
  "note",
];

type MemoryTabKey = "all" | WatchMemoryCategory;

export interface WatchMemoryPanelProps {
  theme: PluginTheme;
  memories: readonly WatchMemoryItem[];
  saving?: boolean;
  deletingId?: string | null;
  collapsible?: boolean;
  defaultExpanded?: boolean;
  surfaceTone?: "embedded" | "modal";
  onSave: (input: {
    key: string;
    content: string;
    category: WatchMemoryCategory;
    scope?: string;
  }) => Promise<boolean>;
  onDelete: (item: WatchMemoryItem) => Promise<void>;
}

export function WatchMemoryPanel({
  theme,
  memories,
  saving = false,
  deletingId = null,
  collapsible = false,
  defaultExpanded = true,
  surfaceTone,
  onSave,
  onDelete,
}: WatchMemoryPanelProps) {
  const isModalSurface = surfaceTone ? surfaceTone === "modal" : !collapsible;
  const cardBg = isModalSurface ? theme.colors.surface1 : theme.colors.surface0;
  const inputBg = isModalSurface ? theme.colors.surface0 : theme.colors.surface1;
  const [panelOpen, setPanelOpen] = useState(!collapsible || defaultExpanded);
  const [toggleHover, setToggleHover] = useState(false);
  const [activeTab, setActiveTab] = useState<MemoryTabKey>("all");
  const [editorOpen, setEditorOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const deleteLock = useRef(false);

  const [keyDraft, setKeyDraft] = useState("");
  const [categoryDraft, setCategoryDraft] = useState<WatchMemoryCategory>("preference");
  const [scopeDraft, setScopeDraft] = useState("");
  const [contentDraft, setContentDraft] = useState("");
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [focusedField, setFocusedField] = useState<"key" | "scope" | "content" | null>(null);
  const formRef = useRef<unknown>(null);
  const contentInputRef = useRef<unknown>(null);

  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles(theme.colors);
  }, [theme.colors]);

  const categoryCounts = useMemo(() => {
    const map = new Map<WatchMemoryCategory, number>();
    for (const item of memories) {
      const cat = item.category ?? "note";
      map.set(cat, (map.get(cat) ?? 0) + 1);
    }
    return map;
  }, [memories]);

  const visibleTabs = useMemo(() => {
    const tabs: Array<{ key: MemoryTabKey; label: string; count: number }> = [
      { key: "all", label: "全部", count: memories.length },
    ];
    for (const cat of TAB_CATEGORY_ORDER) {
      const count = categoryCounts.get(cat) ?? 0;
      if (count > 0 || activeTab === cat) {
        tabs.push({ key: cat, label: getMemoryCategoryLabel(cat), count });
      }
    }
    return tabs;
  }, [activeTab, categoryCounts, memories.length]);

  useEffect(() => {
    if (activeTab !== "all" && (categoryCounts.get(activeTab) ?? 0) === 0) {
      setActiveTab("all");
    }
  }, [activeTab, categoryCounts]);

  const filteredMemories = useMemo(() => {
    if (activeTab === "all") return memories;
    return memories.filter((item) => (item.category ?? "note") === activeTab);
  }, [activeTab, memories]);

  const collapsedBreakdown = useMemo(() => {
    if (memories.length === 0) return "暂无长期记忆";
    const parts: string[] = [];
    for (const cat of TAB_CATEGORY_ORDER) {
      const c = categoryCounts.get(cat) ?? 0;
      if (c > 0) parts.push(`${getMemoryCategoryLabel(cat)} ${c}`);
    }
    return parts.join(" · ");
  }, [categoryCounts, memories.length]);

  const activeTabLabel =
    activeTab === "all" ? "全部" : getMemoryCategoryLabel(activeTab);
  const headerSummaryText =
    activeTab === "all"
      ? `共 ${memories.length} 条记忆`
      : `${activeTabLabel} · ${filteredMemories.length} / ${memories.length} 条`;

  const resetForm = (closeEditor = true) => {
    setKeyDraft("");
    setScopeDraft("");
    setContentDraft("");
    setEditingKey(null);
    setFormError(null);
    if (closeEditor) setEditorOpen(false);
  };

  const openCreateForm = () => {
    setEditingKey(null);
    setKeyDraft("");
    setScopeDraft("");
    setContentDraft("");
    setCategoryDraft(activeTab === "all" ? "preference" : activeTab);
    setFormError(null);
    setEditorOpen(true);
  };

  const handleSubmit = async () => {
    const cleanKey = keyDraft.trim();
    const cleanContent = contentDraft.trim();
    const cleanScope = scopeDraft.trim();
    if (!cleanKey) {
      setFormError("请输入记忆标识（如 pref.tone 或 host.remote）");
      return;
    }
    if (!cleanContent) {
      setFormError("请输入需要长期记住的内容");
      return;
    }
    setFormError(null);
    const ok = await onSave({
      key: cleanKey,
      content: cleanContent,
      category: categoryDraft,
      ...(cleanScope ? { scope: cleanScope } : {}),
    });
    if (ok) {
      resetForm(true);
    }
  };

  const startEdit = (item: WatchMemoryItem) => {
    setEditingKey(item.key);
    setKeyDraft(item.key);
    setCategoryDraft(item.category);
    setScopeDraft(item.scope ?? "");
    setContentDraft(item.content);
    setFormError(null);
    setEditorOpen(true);
    if (Platform.OS === "web") {
      requestAnimationFrame(() => {
        const box = formRef.current as { scrollIntoView?: (opts: { behavior?: string; block?: string }) => void } | null;
        box?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
        const input = contentInputRef.current as { focus?: (opts?: { preventScroll?: boolean }) => void } | null;
        input?.focus?.({ preventScroll: true });
      });
    }
  };

  const lineCount = contentDraft ? contentDraft.split(/\r?\n/).length : 0;

  const panelBody = (
    <View style={styles.expandedInner}>
      {/* Dedicated Header Row (Summary + Single Tier-1 Create Trigger) */}
      <View style={styles.headerRow}>
        <Text
          testID="pw-mem-summary"
          style={[styles.headerSummary, { color: theme.colors.foregroundMuted }]}
          numberOfLines={1}
        >
          {headerSummaryText}
        </Text>

        <Pressable
          testID="pw-mem-add-btn"
          accessibilityRole="button"
          accessibilityLabel={editorOpen && !editingKey ? "收起新增记忆表单" : "新增记忆"}
          onPress={() => {
            if (editorOpen && !editingKey) {
              resetForm(true);
            } else {
              openCreateForm();
            }
          }}
          style={({ hovered, focused, pressed }: {
            hovered?: boolean;
            focused?: boolean;
            pressed: boolean;
          }) => [
            styles.addBtn,
            NO_OUTLINE_WEB,
            WEB_CURSOR_POINTER,
            {
              backgroundColor:
                editorOpen && !editingKey
                  ? theme.colors.surface2
                  : hovered || focused
                    ? theme.colors.surface2
                    : cardBg,
              borderColor:
                (editorOpen && !editingKey) || focused
                  ? theme.colors.accent
                  : hovered
                    ? theme.colors.foregroundMuted
                    : theme.colors.border,
              opacity: pressed ? 0.84 : 1,
            },
          ]}
        >
          <Icon
            name={editorOpen && !editingKey ? "X" : "Plus"}
            size={12}
            color={editorOpen && !editingKey ? theme.colors.foreground : theme.colors.accent}
          />
          <Text style={[styles.addBtnText, { color: theme.colors.foreground }]} numberOfLines={1}>
            {editorOpen && !editingKey ? "收起" : "新增记忆"}
          </Text>
        </Pressable>
      </View>

      {/* Full-width Category Filter Strip (never collides with Add button) */}
      {visibleTabs.length > 1 ? (
        <View style={styles.tabStrip} accessibilityRole="tablist" accessibilityLabel="记忆分类筛选">
          {visibleTabs.map((tab) => {
            const active = activeTab === tab.key;
            return (
              <Pressable
                key={tab.key}
                testID={`pw-mem-tab-${tab.key}`}
                accessibilityRole="tab"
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
                        ? theme.colors.surface2
                        : cardBg,
                    borderColor: active || focused
                      ? theme.colors.accent
                      : hovered
                        ? theme.colors.foregroundMuted
                        : theme.colors.border,
                    opacity: pressed ? 0.84 : 1,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.tabLabel,
                    {
                      color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                      fontWeight: active ? "600" : "400",
                    },
                  ]}
                  numberOfLines={1}
                >
                  {tab.label}
                </Text>
                <Text
                  style={[
                    styles.tabCount,
                    {
                      color: active ? theme.colors.accent : theme.colors.foregroundMuted,
                    },
                  ]}
                >
                  {tab.count}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {/* On-demand multi-line editor */}
      <WatchCollapsible open={editorOpen}>
        <View
          ref={formRef as never}
          testID="pw-mem-editor"
          style={[
            styles.formBox,
            {
              backgroundColor: cardBg,
              borderColor: editingKey ? theme.colors.accent : theme.colors.border,
            },
          ]}
        >
          <View style={styles.editingHeader}>
            <Text
              style={[
                styles.editingLabel,
                { color: editingKey ? theme.colors.accent : theme.colors.foreground },
              ]}
              numberOfLines={1}
            >
              {editingKey ? `正在编辑记忆：${editingKey}` : "新增记忆"}
            </Text>
            <Text style={[styles.metaCount, { color: theme.colors.foregroundMuted }]}>
              {contentDraft.length} 字{lineCount > 1 ? ` · ${lineCount} 行` : ""}
            </Text>
          </View>

          <View accessibilityRole="radiogroup" accessibilityLabel="记忆分类" style={styles.chipRow}>
            {MEMORY_CATEGORY_OPTIONS.map((opt) => {
              const active = categoryDraft === opt.key;
              return (
                <Pressable
                  key={opt.key}
                  accessibilityRole="radio"
                  aria-checked={active}
                  onPress={() => setCategoryDraft(opt.key)}
                  style={[
                    styles.chip,
                    NO_OUTLINE_WEB,
                    {
                      backgroundColor: active ? theme.colors.surface2 : inputBg,
                      borderColor: active ? theme.colors.accent : theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      {
                        color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                        fontWeight: active ? "600" : "400",
                      },
                    ]}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.rowInputs}>
            <View style={styles.field}>
              <Text style={[styles.fieldLabel, { color: theme.colors.foreground }]}>记忆标识</Text>
              <TextInput
              accessibilityLabel="记忆标识"
              value={keyDraft}
              onChangeText={(text) => {
                setKeyDraft(text);
                setFormError(null);
              }}
              onFocus={() => setFocusedField("key")}
              onBlur={() => setFocusedField((prev) => (prev === "key" ? null : prev))}
              placeholder={
                categoryDraft === "goal"
                  ? "例如 goal.paseo-watch"
                  : "例如 pref.tone"
              }
              placeholderTextColor={theme.colors.foregroundMuted}
              style={[
                styles.input,
                NO_OUTLINE_WEB,
                {
                  color: theme.colors.foreground,
                  backgroundColor: inputBg,
                  borderColor:
                    focusedField === "key" ? theme.colors.accent : theme.colors.border,
                },
              ]}
              />
            </View>
            <View style={styles.field}>
              <Text style={[styles.fieldLabel, { color: theme.colors.foreground }]}>适用范围（可选）</Text>
              <TextInput
              accessibilityLabel="适用范围（可选）"
              value={scopeDraft}
              onChangeText={setScopeDraft}
              onFocus={() => setFocusedField("scope")}
              onBlur={() => setFocusedField((prev) => (prev === "scope" ? null : prev))}
              placeholder={
                categoryDraft === "goal"
                  ? "例如 paseo-watch"
                  : "例如 remote-host"
              }
              placeholderTextColor={theme.colors.foregroundMuted}
              style={[
                styles.input,
                NO_OUTLINE_WEB,
                {
                  color: theme.colors.foreground,
                  backgroundColor: inputBg,
                  borderColor:
                    focusedField === "scope" ? theme.colors.accent : theme.colors.border,
                },
              ]}
              />
            </View>
          </View>

          <Text style={[styles.fieldLabel, { color: theme.colors.foreground }]}>记忆内容</Text>
          <TextInput
            accessibilityLabel="记忆内容"
            ref={contentInputRef as never}
            value={contentDraft}
            onChangeText={(text) => {
              setContentDraft(text);
              setFormError(null);
            }}
            onFocus={() => setFocusedField("content")}
            onBlur={() => setFocusedField((prev) => (prev === "content" ? null : prev))}
            multiline
            numberOfLines={5}
            placeholder={
              categoryDraft === "goal"
                ? "填写该项目或阶段的明确任务目标，启用自动转发后观星 Bot 将以此为指挥与推进依据…"
                : "写入你的偏好、项目任务目标、主机约定或长期事项（支持多行，Bot 重建后自动带入）…"
            }
            placeholderTextColor={theme.colors.foregroundMuted}
            textAlignVertical="top"
            style={[
              styles.input,
              styles.contentInput,
              NO_OUTLINE_WEB,
              {
                color: theme.colors.foreground,
                backgroundColor: inputBg,
                borderColor:
                  focusedField === "content" ? theme.colors.accent : theme.colors.border,
              },
            ]}
          />

          {formError ? (
            <Text style={[styles.errorText, { color: theme.colors.statusDanger }]}>
              {formError}
            </Text>
          ) : null}

          <View testID="pw-mem-form-actions" style={styles.formActions}>
            <Pressable
              accessibilityRole="button"
              onPress={() => resetForm(true)}
              style={({ hovered, focused, pressed }: {
                hovered?: boolean;
                focused?: boolean;
                pressed: boolean;
              }) => [
                styles.actionBtn,
                NO_OUTLINE_WEB,
                WEB_CURSOR_POINTER,
                {
                  backgroundColor: hovered || focused ? theme.colors.surface2 : inputBg,
                  borderColor: focused
                    ? theme.colors.accent
                    : hovered
                      ? theme.colors.foregroundMuted
                      : theme.colors.border,
                  opacity: pressed ? 0.84 : 1,
                },
              ]}
            >
              <Text style={[styles.actionBtnText, { color: theme.colors.foregroundMuted }]} numberOfLines={1}>
                取消
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              disabled={saving}
              onPress={() => {
                void handleSubmit();
              }}
              style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [
                styles.actionBtn,
                NO_OUTLINE_WEB,
                WEB_CURSOR_POINTER,
                {
                  backgroundColor: theme.colors.accent,
                  borderColor: theme.colors.accent,
                  opacity: saving ? 0.6 : pressed ? 0.82 : hovered ? 0.92 : 1,
                },
              ]}
            >
              {saving ? (
                <ActivityIndicator size="small" color={theme.colors.accentForeground} />
              ) : (
                <Icon name="Check" size={12} color={theme.colors.accentForeground} />
              )}
              <Text style={[styles.actionBtnText, { color: theme.colors.accentForeground }]} numberOfLines={1}>
                {editingKey ? "更新记忆" : "写入记忆"}
              </Text>
            </Pressable>
          </View>
        </View>
      </WatchCollapsible>

      {/* Filtered Memory List */}
      {filteredMemories.length === 0 ? (
        <View
          style={[
            styles.emptyBox,
            {
              backgroundColor: cardBg,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
            {memories.length === 0
              ? "暂无长期记忆。点击右上角「新增记忆」添加，或在对话中让观星 Bot 记住偏好与约定。"
              : "当前分类下暂无记忆。"}
          </Text>
        </View>
      ) : (
        <View style={styles.list}>
          {filteredMemories.map((item) => {
            const busy = deletingId === item.id;
            const rel = formatRelativeTime(item.updatedAt);
            const isEditing = editingKey === item.key && editorOpen;
            return (
              <View
                key={item.id}
                testID={isEditing ? "pw-mem-card-editing" : "pw-mem-card"}
                style={[
                  styles.itemCard,
                  {
                    backgroundColor: cardBg,
                    borderColor: isEditing ? theme.colors.accent : theme.colors.border,
                  },
                ]}
              >
                <View style={styles.itemHeader}>
                  <View style={styles.itemBadges}>
                    {activeTab === "all" ? (
                      <View
                        style={[
                          styles.catPill,
                          {
                            backgroundColor: theme.colors.surface2,
                            borderColor:
                              item.category === "goal" ? theme.colors.accent : theme.colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.catText,
                            {
                              color:
                                item.category === "goal"
                                  ? theme.colors.accent
                                  : theme.colors.foregroundMuted,
                            },
                          ]}
                        >
                          {getMemoryCategoryLabel(item.category)}
                        </Text>
                      </View>
                    ) : null}
                    <Text
                      style={[styles.itemKey, { color: theme.colors.foreground }]}
                      numberOfLines={1}
                    >
                      {item.key}
                    </Text>
                    {item.scope ? (
                      <Text
                        style={[
                          styles.scopeTag,
                          {
                            color: theme.colors.foregroundMuted,
                            borderColor: theme.colors.border,
                            backgroundColor: inputBg,
                          },
                        ]}
                        numberOfLines={1}
                      >
                        {item.scope}
                      </Text>
                    ) : null}
                  </View>

                  <View testID="pw-mem-meta" style={styles.itemMetaRight}>
                    {rel ? (
                      <Text testID="pw-mem-time" style={[styles.timeText, { color: theme.colors.foregroundMuted }]}>
                        {rel}
                      </Text>
                    ) : null}
                    <View testID="pw-mem-actions" style={styles.itemActions}>
                      <IconTooltipButton
                        theme={theme}
                        icon="Pencil"
                        tooltip={`编辑记忆 ${item.key}`}
                        size={26}
                        onPress={() => { setConfirmDeleteId(null); startEdit(item); }}
                      />
                      <IconTooltipButton
                        theme={theme}
                        icon="Trash2"
                        iconColor={theme.colors.statusDanger}
                        tooltip={`删除记忆 ${item.key}`}
                        size={26}
                        disabled={busy}
                        loading={busy}
                        hideTooltip={confirmDeleteId === item.id}
                        onPress={() => setConfirmDeleteId((id) => id === item.id ? null : item.id)}
                      />
                    </View>
                  </View>
                </View>

                {confirmDeleteId === item.id ? (
                  <View
                    testID="pw-memory-delete-confirm"
                    style={[
                      styles.confirmBox,
                      {
                        backgroundColor: inputBg,
                        borderColor: theme.colors.statusDanger,
                      },
                    ]}
                  >
                    <Text
                      accessibilityRole="alert"
                      style={[styles.confirmText, { color: theme.colors.foreground }]}
                    >
                      删除这条记忆？删除后无法恢复。
                    </Text>
                    <View style={styles.confirmActions}>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => setConfirmDeleteId(null)}
                        ref={((node: unknown) => (node as { focus?(): void } | null)?.focus?.()) as never}
                        style={({ hovered, focused, pressed }: {
                          hovered?: boolean;
                          focused?: boolean;
                          pressed: boolean;
                        }) => [
                          styles.confirmButton,
                          NO_OUTLINE_WEB,
                          WEB_CURSOR_POINTER,
                          {
                            backgroundColor: hovered || focused ? theme.colors.surface2 : cardBg,
                            borderColor: focused
                              ? theme.colors.accent
                              : hovered
                                ? theme.colors.foregroundMuted
                                : theme.colors.border,
                            opacity: pressed ? 0.84 : 1,
                          },
                        ]}
                      >
                        <Text style={[styles.confirmBtnText, { color: theme.colors.foreground }]}>
                          取消
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        disabled={busy}
                        onPress={async () => {
                          if (deleteLock.current) return;
                          deleteLock.current = true;
                          try { await onDelete(item); }
                          finally {
                            deleteLock.current = false;
                            setConfirmDeleteId((id) => id === item.id ? null : id);
                          }
                        }}
                        style={({ hovered, focused, pressed }: {
                          hovered?: boolean;
                          focused?: boolean;
                          pressed: boolean;
                        }) => [
                          styles.confirmButton,
                          NO_OUTLINE_WEB,
                          WEB_CURSOR_POINTER,
                          {
                            backgroundColor: hovered || focused ? theme.colors.surface2 : cardBg,
                            borderColor: theme.colors.statusDanger,
                            opacity: busy ? 0.55 : pressed ? 0.84 : 1,
                          },
                        ]}
                      >
                        <Text style={[styles.confirmBtnText, { color: theme.colors.statusDanger }]}>
                          确认删除
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                ) : null}

                <Text
                  style={[
                    styles.itemContent,
                    WEB_PRE_WRAP,
                    { color: theme.colors.foreground },
                  ]}
                >
                  {item.content}
                </Text>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );

  if (!collapsible) {
    return (
      <View testID="pw-mem-root" style={styles.root}>
        {panelBody}
      </View>
    );
  }

  return (
    <View
      testID="pw-mem-root"
      style={[
        styles.collapsibleShell,
        {
          backgroundColor: theme.colors.surface1,
          borderColor: toggleHover ? theme.colors.accent : theme.colors.border,
        },
      ]}
    >
      <Pressable
        testID="pw-mem-panel-toggle"
        accessibilityRole="button"
        accessibilityLabel={`${panelOpen ? "收起" : "展开"}长期记忆`}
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
          <Icon name="Bookmark" size={13} color={theme.colors.accent} />
          <Text style={[styles.collapseTitle, { color: theme.colors.foreground }]}>
            {`共 ${memories.length} 条记忆`}
          </Text>
          {memories.length > 0 ? (
            <Text
              style={[styles.collapseBreakdown, { color: theme.colors.foregroundMuted }]}
              numberOfLines={1}
            >
              {collapsedBreakdown}
            </Text>
          ) : null}
        </View>

        <View style={styles.collapseBarRight}>
          <Text style={[styles.toggleLabel, { color: theme.colors.foregroundMuted }]}>
            {panelOpen ? "收起" : "管理"}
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
            styles.collapsibleBody,
            { borderTopColor: theme.colors.border },
          ]}
        >
          {panelBody}
        </View>
      </WatchCollapsible>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    width: "100%",
    minWidth: 0,
  },
  collapsibleShell: {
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
  collapseTitle: {
    fontSize: 12.5,
    fontWeight: "600",
    flexShrink: 0,
  },
  collapseBreakdown: {
    fontSize: 12,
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
  toggleLabel: {
    fontSize: 12,
  },
  chevronWrap: {
    alignItems: "center",
    justifyContent: "center",
  },
  collapsibleBody: {
    borderTopWidth: 1,
    padding: 12,
  },
  expandedInner: {
    gap: 10,
    width: "100%",
    minWidth: 0,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    width: "100%",
    minWidth: 0,
  },
  headerSummary: {
    fontSize: 12,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
    flex: 1,
    minWidth: 0,
  },
  tabStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    width: "100%",
    minWidth: 0,
  },
  tabBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderWidth: 1,
    minHeight: 28,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  tabLabel: {
    fontSize: 12,
  },
  tabCount: {
    fontSize: 11,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  addBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderWidth: 1,
    minHeight: 30,
    paddingHorizontal: 10,
    paddingVertical: 4,
    flexShrink: 0,
  },
  addBtnText: {
    fontSize: 12,
    fontWeight: "600",
  },
  formBox: {
    borderWidth: 1,
    padding: 12,
    gap: 9,
  },
  editingHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  editingLabel: {
    fontSize: 12,
    fontWeight: "600",
    flex: 1,
    minWidth: 0,
  },
  metaCount: {
    fontSize: 11.5,
    flexShrink: 0,
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    width: "100%",
    gap: 6,
  },
  chip: {
    flexGrow: 1,
    flexBasis: "30%",
    minWidth: 84,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  chipText: {
    fontSize: 11.5,
  },
  field: { flex: 1, minWidth: 140, gap: 4 },
  fieldLabel: { fontSize: 12, lineHeight: 17, fontWeight: "500" },
  confirmBox: {
    borderWidth: 1,
    padding: 9,
    gap: 8,
    width: "100%",
    minWidth: 0,
  },
  confirmText: {
    fontSize: 12,
    lineHeight: 17,
  },
  confirmActions: {
    flexDirection: "row",
    alignItems: "stretch",
    width: "100%",
    minWidth: 0,
    gap: 8,
  },
  confirmButton: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    minHeight: 30,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
    alignItems: "center",
    justifyContent: "center",
  },
  confirmBtnText: {
    fontSize: 12,
    fontWeight: "600",
  },
  rowInputs: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  input: {
    borderWidth: 1,
    minHeight: 34,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 13,
  },
  keyInput: {
    flex: 1,
    minWidth: 130,
  },
  scopeInput: {
    flex: 1,
    minWidth: 120,
  },
  contentInput: {
    minHeight: 112,
    maxHeight: 280,
    lineHeight: 20,
    paddingVertical: 9,
  },
  errorText: {
    fontSize: 12,
  },
  formActions: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    minWidth: 0,
    gap: 8,
  },
  actionBtn: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderWidth: 1,
    minHeight: 34,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  actionBtnText: {
    fontSize: 12.5,
    fontWeight: "600",
  },
  emptyBox: {
    borderWidth: 1,
    padding: 12,
  },
  emptyText: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  list: {
    gap: 8,
  },
  itemCard: {
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
  },
  itemHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
  },
  itemBadges: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
    flexWrap: "wrap",
  },
  catPill: {
    borderWidth: 1,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  catText: {
    fontSize: 11,
    fontWeight: "600",
  },
  itemKey: {
    fontSize: 12.5,
    fontWeight: "600",
    flexShrink: 1,
  },
  scopeTag: {
    fontSize: 11,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderWidth: 1,
    maxWidth: 120,
  },
  itemMetaRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  itemActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  timeText: {
    fontSize: 11,
    fontVariant: ["tabular-nums"],
  },
  iconBtn: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 4,
    ...(Platform.OS === "web" ? ({ boxSizing: "border-box", lineHeight: 0 } as unknown as ViewStyle) : {}),
  },
  itemContent: {
    fontSize: 12.5,
    lineHeight: 19.5,
  },
});
