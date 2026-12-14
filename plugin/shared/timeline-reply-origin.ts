import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const verifyTimelineRepliesRpc = defineRpc({
  name: "watch.verify-timeline-replies",
  input: z.object({ candidates: z.array(z.object({
    messageId: z.string().min(1).max(256), text: z.string().max(52_000),
  })).max(16) }),
  output: z.object({ botId: z.string().optional(), verified: z.array(z.number().int().min(0).max(15)) }),
});
