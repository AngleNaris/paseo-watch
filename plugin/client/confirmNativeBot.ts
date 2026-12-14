import type { ensureNativeBotRpc } from "../shared/contracts";
import type { RpcOutput } from "@getpaseo/plugin";
import { deadline } from "../shared/network";

export async function confirmNativeBot(
  ensure: (input: {}) => Promise<RpcOutput<typeof ensureNativeBotRpc>>,
  signal?: AbortSignal,
) {
  const result = await deadline(ensure({}), 20_000, signal, undefined, "初始化观星台超时，请重试");
  if (!result.ok || !result.botAgentId) throw new Error(result.error ?? "打开观星台原生对话失败");
  return { ...result, botAgentId: result.botAgentId };
}
