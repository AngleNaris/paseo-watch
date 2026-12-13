import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const historyCursor = z.string().regex(/^[a-f0-9]{64}$/);
export const HISTORY_PAGE_SIZE = 24;
export const DEFAULT_COMPACTIONS = 2;
export const MAX_COMPACTIONS = 10;
export const FALLBACK_ROWS = 200;

export const trimBotRpc = defineRpc({
  name: "watch.trim-bot",
  input: z.strictObject({ botAgentId: z.string().min(1), manual: z.boolean() }),
  output: z.strictObject({
    status: z.enum(["rotated", "busy", "retained", "unavailable"]),
    botAgentId: z.string().optional(),
  }),
});

export const recentConversationRpc = defineRpc({
  name: "watch.recent-conversation",
  input: z.strictObject({ botAgentId: z.string().min(1), offset: z.number().int().nonnegative() }),
  output: z.strictObject({
    entries: z.array(z.strictObject({ role: z.enum(["user", "bot", "system"]), text: z.string() })).max(HISTORY_PAGE_SIZE),
    more: z.boolean(),
  }),
});
export const historyRow = z.strictObject({
  seq: z.number().int().nonnegative(),
  at: z.number().int().min(0).max(8_640_000_000_000_000),
  role: z.enum(["用户", "观星 Bot", "外部回传", "系统记录"]),
  topics: z.array(z.enum(["对话", "派发", "决策", "审批", "记忆", "巡检", "媒体", "网络", "界面", "性能",
    "安全", "实现", "修复", "验证", "发布", "待确认", "已完成", "异常", "敏感内容已省略"])).min(1).max(5),
});
export type HistoryRow = z.infer<typeof historyRow>;

export const readBotHistoryRpc = defineRpc({
  name: "watch.read-bot-history",
  input: z.strictObject({ cursor: historyCursor.optional() }),
  output: z.strictObject({
    ok: z.boolean(),
    entries: z.array(historyRow.extend({ excerpt: z.string().max(240).optional() })).max(HISTORY_PAGE_SIZE),
    older: historyCursor.optional(),
  }),
});
