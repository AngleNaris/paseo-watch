import { z } from "zod";
import { replyAgentRpc, resolvePermissionRpc } from "../shared/contracts";

export const replyTask = replyAgentRpc.input.partial({ agentId: true });
export const permissionTask = resolvePermissionRpc.input.partial({ agentId: true, requestId: true })
  .extend({ reason: z.string().trim().max(400).optional() });
export const createTask = z.object({
  serverId: z.string().nullable().optional(),
  eventId: z.string().optional(),
  workspaceId: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),
  model: z.string().optional(),
  thinkingOptionId: z.string().optional(),
  title: z.string().min(1),
  prompt: z.string().min(1),
});
// A worker can redeem exactly the operation its dispatcher supplied, once.
export const delegatedAction = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("watch_reply_agent"), input: replyTask }),
  z.object({ tool: z.literal("watch_resolve_permission"), input: permissionTask }),
  z.object({ tool: z.literal("watch_dispatch_new_agent"), input: createTask }),
]);
export type DelegatedAction = z.infer<typeof delegatedAction>;
