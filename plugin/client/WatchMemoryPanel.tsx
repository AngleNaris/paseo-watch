import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { WatchMemoryCategory, WatchMemoryItem } from "../shared/contracts";
import {
  MEMORY_CATEGORY_OPTIONS,
  formatRelativeTime,
  getMemoryCategoryLabel,
} from "./watchTypes";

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
  };

  return (
    <View style={styles.root}>
      <View
        style={[
          styles.formBox,
          {
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.border,
          },
        ]}
      >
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
            placeholder={
              categoryDraft === "goal"
                ? "标识 key（如 goal.paseo-watch）"
                : "标识 key（如 pref.tone）"
            }
            placeholderTextColor={theme.colors.foregroundMuted}
            style={[
              styles.input,
              styles.keyInput,
              {
                color: theme.colors.foreground,
                backgroundColor: theme.colors.surface0,
                borderColor: theme.colors.border,
              },
            ]}
          />
          <TextInput
            value={scopeDraft}
            onChangeText={setScopeDraft}
            placeholder={
              categoryDraft === "goal"
                ? "所属项目/工作区（如 paseo-watch）"
                : "范围（可选，如 remote-host）"
            }
            placeholderTextColor={theme.colors.foregroundMuted}
            style={[
              styles.input,
              styles.scopeInput,
              {
                color: theme.colors.foreground,
                backgroundColor: theme.colors.surface0,
                borderColor: theme.colors.border,
              },
            ]}
          />
        </View>

        <TextInput
          value={contentDraft}
          onChangeText={(text) => {
            setContentDraft(text);
            setFormError(null);
          }}
          multiline
          placeholder={
            categoryDraft === "goal"
              ? "填写该项目或阶段的明确任务目标，启用自动转发后观星 Bot 将以此为指挥与推进依据…"
              : "写入你的偏好、项目任务目标、主机约定或长期事项（Bot 重建后也会自动带入）…"
          }
          placeholderTextColor={theme.colors.foregroundMuted}
          textAlignVertical="top"
          style={[
            styles.input,
            styles.contentInput,
            {
              color: theme.colors.foreground,
              backgroundColor: theme.colors.surface0,
              borderColor: theme.colors.border,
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
            return (
              <View
                key={item.id}
                style={[
                  styles.itemCard,
                  {
                    backgroundColor: theme.colors.surface1,
                    borderColor:
                      editingKey === item.key ? theme.colors.accent : theme.colors.border,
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

                  <View style={styles.itemActions}>
                    {rel ? (
                      <Text style={[styles.timeText, { color: theme.colors.foregroundMuted }]}>
                        {rel}
                      </Text>
                    ) : null}
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`编辑记忆 ${item.key}`}
                      onPress={() => startEdit(item)}
                      style={styles.iconBtn}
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
                      style={[styles.iconBtn, { opacity: busy ? 0.45 : 1 }]}
                    >
                      {busy ? (
                        <ActivityIndicator size="small" color={theme.colors.statusDanger} />
                      ) : (
                        <Icon name="Trash2" size={12} color={theme.colors.statusDanger} />
                      )}
                    </Pressable>
                  </View>
                </View>

                <Text style={[styles.itemContent, { color: theme.colors.foreground }]}>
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
    padding: 10,
    gap: 8,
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
    paddingHorizontal: 8,
    paddingVertical: 6,
    fontSize: 12.5,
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
    minHeight: 60,
    lineHeight: 18,
  },
  errorText: {
    fontSize: 12,
  },
  formActions: {
    flexDirection: "row",
    width: "100%",
    gap: 8,
  },
  actionBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderWidth: 1,
    minHeight: 34,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  actionBtnText: {
    fontSize: 12,
    fontWeight: "600",
  },
  emptyBox: {
    borderWidth: 1,
    padding: 10,
  },
  emptyText: {
    fontSize: 12,
    lineHeight: 17,
  },
  list: {
    gap: 6,
  },
  itemCard: {
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 5,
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
    fontSize: 12,
    fontWeight: "600",
    flexShrink: 1,
  },
  scopeTag: {
    fontSize: 11,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderWidth: 1,
    maxWidth: 110,
  },
  itemActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  timeText: {
    fontSize: 11,
  },
  iconBtn: {
    padding: 3,
  },
  itemContent: {
    fontSize: 12.5,
    lineHeight: 18,
  },
});
