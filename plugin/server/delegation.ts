import { z } from "zod";
import { replyAgentRpc, resolvePermissionRpc } from "../shared/contracts";

export const replyTask = replyAgentRpc.input.partial({ agentId: true });
export const permissionTask = resolvePermissionRpc.input.partial({ agentId: true, requestId: true })
  .extend({ reason: z.string().trim().max(400).optional() });
export const createTask = z.object({
  serverId: z.string().nullable().optional(),
  eventId: z.string().optional(),
  workspaceId: z.string().min(1).optional(),
  provider: z.string().min(1).optional().describe("目标主机 Provider ID，例如 codex、claude"),
  model: z.string().optional().describe("模型 ID，例如 gpt-6.3-astra"),
  thinkingOptionId: z.string().optional().describe("思考强度/推理强度档位 ID，取值必须为目标模型支持的档位（以派发目录/模型 thinkingOptions 为准，如 low、medium、high、xhigh、max、ultra、persistent）"),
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
