import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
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
import {
  MEMORY_CATEGORY_OPTIONS,
  formatRelativeTime,
  getMemoryCategoryLabel,
} from "./watchTypes";
import { ensureWatchCardStyles } from "./web";

const NO_OUTLINE_WEB =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0, boxShadow: "none" } as unknown as ViewStyle)
    : undefined;

const WEB_PRE_WRAP =
  Platform.OS === "web"
    ? ({ whiteSpace: "pre-wrap", overflowWrap: "anywhere", wordBreak: "break-word" } as unknown as TextStyle)
    : undefined;

export interface WatchMemoryPanelProps {
  theme: PluginTheme;
  memories: readonly WatchMemoryItem[];
  saving?: boolean;
  deletingId?: string | null;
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
  onSave,
  onDelete,
}: WatchMemoryPanelProps) {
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
    if (Platform.OS === "web") ensureWatchCardStyles();
  }, []);

  const resetForm = () => {
    setKeyDraft("");
    setScopeDraft("");
    setContentDraft("");
    setEditingKey(null);
    setFormError(null);
  };

  const handleSubmit = async () => {
    const cleanKey = keyDraft.trim();
    const cleanContent = contentDraft.trim();
    const cleanScope = scopeDraft.trim();
    if (!cleanKey) {
      setFormError("请输入记忆标识 key（如 pref.tone 或 host.remote）");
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
      resetForm();
    }
  };

  const startEdit = (item: WatchMemoryItem) => {
    setEditingKey(item.key);
    setKeyDraft(item.key);
    setCategoryDraft(item.category);
    setScopeDraft(item.scope ?? "");
    setContentDraft(item.content);
    setFormError(null);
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

  return (
    <View testID="pw-mem-root" style={styles.root}>
      <View
        ref={formRef as never}
        style={[
          styles.formBox,
          {
            backgroundColor: theme.colors.surface1,
            borderColor: editingKey ? theme.colors.accent : theme.colors.border,
          },
        ]}
      >
        {editingKey ? (
          <View style={styles.editingHeader}>
            <Text style={[styles.editingLabel, { color: theme.colors.accent }]} numberOfLines={1}>
              正在编辑记忆：{editingKey}
            </Text>
            <Text style={[styles.metaCount, { color: theme.colors.foregroundMuted }]}>
              {contentDraft.length} 字{lineCount > 1 ? ` · ${lineCount} 行` : ""}
            </Text>
          </View>
        ) : null}

        <View style={styles.chipRow}>
          {MEMORY_CATEGORY_OPTIONS.map((opt) => {
            const active = categoryDraft === opt.key;
            return (
              <Pressable
                key={opt.key}
                accessibilityRole="button"
                onPress={() => setCategoryDraft(opt.key)}
                style={[
                  styles.chip,
                  NO_OUTLINE_WEB,
                  {
                    backgroundColor: active ? theme.colors.surface2 : theme.colors.surface0,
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
          <TextInput
            value={keyDraft}
            onChangeText={(text) => {
              setKeyDraft(text);
              setFormError(null);
            }}
            onFocus={() => setFocusedField("key")}
            onBlur={() => setFocusedField((prev) => (prev === "key" ? null : prev))}
            placeholder={
              categoryDraft === "goal"
                ? "标识 key（如 goal.paseo-watch）"
                : "标识 key（如 pref.tone）"
            }
            placeholderTextColor={theme.colors.foregroundMuted}
            style={[
              styles.input,
              styles.keyInput,
              NO_OUTLINE_WEB,
              {
                color: theme.colors.foreground,
                backgroundColor: theme.colors.surface0,
                borderColor:
                  focusedField === "key" ? theme.colors.accent : theme.colors.border,
              },
            ]}
          />
          <TextInput
            value={scopeDraft}
            onChangeText={setScopeDraft}
            onFocus={() => setFocusedField("scope")}
            onBlur={() => setFocusedField((prev) => (prev === "scope" ? null : prev))}
            placeholder={
              categoryDraft === "goal"
                ? "所属项目/工作区（如 paseo-watch）"
                : "范围（可选，如 remote-host）"
            }
            placeholderTextColor={theme.colors.foregroundMuted}
            style={[
              styles.input,
              styles.scopeInput,
              NO_OUTLINE_WEB,
              {
                color: theme.colors.foreground,
                backgroundColor: theme.colors.surface0,
                borderColor:
                  focusedField === "scope" ? theme.colors.accent : theme.colors.border,
              },
            ]}
          />
        </View>

        <TextInput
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
              backgroundColor: theme.colors.surface0,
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

        <View style={styles.formActions}>
          {editingKey ? (
            <Pressable
              accessibilityRole="button"
              onPress={resetForm}
              style={[
                styles.actionBtn,
                styles.cancelBtn,
                NO_OUTLINE_WEB,
                {
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Text style={[styles.actionBtnText, { color: theme.colors.foregroundMuted }]}>
                取消编辑
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            accessibilityRole="button"
            disabled={saving}
            onPress={() => {
              void handleSubmit();
            }}
            style={[
              styles.actionBtn,
              NO_OUTLINE_WEB,
              {
                backgroundColor: theme.colors.accent,
                borderColor: theme.colors.accent,
                opacity: saving ? 0.6 : 1,
              },
            ]}
          >
            {saving ? (
              <ActivityIndicator size="small" color={theme.colors.accentForeground} />
            ) : (
              <Icon name="Bookmark" size={12} color={theme.colors.accentForeground} />
            )}
            <Text style={[styles.actionBtnText, { color: theme.colors.accentForeground }]}>
              {editingKey ? "更新记忆" : "写入记忆"}
            </Text>
          </Pressable>
        </View>
      </View>

      {memories.length === 0 ? (
        <View
          style={[
            styles.emptyBox,
            {
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
            暂无持久化记忆。你可以在此添加，或直接让观星 Bot 帮你记住偏好与约定。
          </Text>
        </View>
      ) : (
        <View style={styles.list}>
          {memories.map((item) => {
            const busy = deletingId === item.id;
            const rel = formatRelativeTime(item.updatedAt);
            const isEditing = editingKey === item.key;
            return (
              <View
                key={item.id}
                testID={isEditing ? "pw-mem-card-editing" : "pw-mem-card"}
                style={[
                  styles.itemCard,
                  {
                    backgroundColor: theme.colors.surface1,
                    borderColor: isEditing ? theme.colors.accent : theme.colors.border,
                  },
                ]}
              >
                <View style={styles.itemHeader}>
                  <View style={styles.itemBadges}>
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
                                : theme.colors.foreground,
                          },
                        ]}
                      >
                        {getMemoryCategoryLabel(item.category)}
                      </Text>
                    </View>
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
                            backgroundColor: theme.colors.surface0,
                          },
                        ]}
                        numberOfLines={1}
                      >
                        {item.scope}
                      </Text>
                    ) : null}
                  </View>

                  <View style={styles.itemMetaRight}>
                    {rel ? (
                      <Text style={[styles.timeText, { color: theme.colors.foregroundMuted }]}>
                        {rel}
                      </Text>
                    ) : null}
                    <View testID="pw-mem-actions" style={styles.itemActions}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`编辑记忆 ${item.key}`}
                        onPress={() => startEdit(item)}
                        style={[styles.iconBtn, NO_OUTLINE_WEB]}
                      >
                        <Icon name="Pencil" size={12} color={theme.colors.foregroundMuted} />
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`删除记忆 ${item.key}`}
                        disabled={busy}
                        onPress={() => {
                          void onDelete(item);
                        }}
                        style={[styles.iconBtn, NO_OUTLINE_WEB, { opacity: busy ? 0.45 : 1 }]}
                      >
                        {busy ? (
                          <ActivityIndicator size="small" color={theme.colors.statusDanger} />
                        ) : (
                          <Icon name="Trash2" size={12} color={theme.colors.statusDanger} />
                        )}
                      </Pressable>
                    </View>
                  </View>
                </View>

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
}

const styles = StyleSheet.create({
  root: {
    gap: 8,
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
    flex: 1,
    minWidth: 72,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  chipText: {
    fontSize: 11.5,
  },
  rowInputs: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  input: {
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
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
    justifyContent: "flex-end",
    width: "100%",
    gap: 8,
  },
  cancelBtn: {
    flexShrink: 0,
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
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
    gap: 6,
  },
  itemCard: {
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 9,
    gap: 6,
  },
  itemHeader: {
    flexDirection: "row",
    alignItems: "center",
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
  },
  iconBtn: {
    padding: 4,
  },
  itemContent: {
    fontSize: 12.5,
    lineHeight: 19,
  },
});
