import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { historyCursor } from "./bot-history";
import { ReplyFileAttachmentSchema, ReplyImageAttachmentSchema } from "./contracts";

export const CHAT_PAGE = 48;
const message = z.strictObject({
  id: z.string(), sourceBotId: z.string(), sourceMessageId: z.string().optional(),
  seq: z.number().int().nonnegative(), turnId: z.string().optional(), at: z.string(),
  role: z.enum(["user", "assistant", "card", "system"]), text: z.string(),
  card: z.object({ kind: z.string(), data: z.unknown() }).optional(),
  quote: z.string().optional(), attachments: z.array(z.string()).optional(),
});
export type ConversationMessage = z.infer<typeof message>;

export const readConversationRpc = defineRpc({
  name: "watch.read-bot-conversation",
  input: z.strictObject({ before: historyCursor.optional() }),
  output: z.strictObject({
    conversationId: z.string(), revision: z.number(), botAgentId: z.string(), epoch: historyCursor,
    entries: z.array(message).max(CHAT_PAGE), older: historyCursor.optional(),
    partial: z.boolean(), legacySummaries: z.boolean(), running: z.boolean(), pendingPermissions: z.boolean(),
  }),
});
export const sendConversationRpc = defineRpc({
  name: "watch.send-conversation",
  input: z.strictObject({
    conversationId: z.string().min(1), text: z.string().max(100_000),
    images: z.array(ReplyImageAttachmentSchema).max(8),
    files: z.array(ReplyFileAttachmentSchema).max(8),
  }),
  output: z.strictObject({ messageId: z.string(), botAgentId: z.string() }),
});
