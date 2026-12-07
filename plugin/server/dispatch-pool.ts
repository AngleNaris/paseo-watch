import type { DispatchPool } from "../shared/contracts";

type Choice = { provider: string; model: string; thinkingOptionId: string };

export function describePool(pool: DispatchPool) {
  if (pool === "all") return "全部可用 Provider、模型及思考等级";
  if (!pool.length) return "自主决定（无限制）";
  return JSON.stringify(pool) + "（省略 model 或 thinkingOptionId 表示该项下全部可用选项）";
}

export function selectDispatch(pool: DispatchPool, input: Partial<Choice>, defaultProvider: string): Choice {
  const choice = { provider: input.provider?.trim() ?? "", model: input.model?.trim() ?? "",
    thinkingOptionId: input.thinkingOptionId?.trim() ?? "" };
  if (pool === "all" || !pool.length) return { ...choice, provider: input.provider ?? defaultProvider };
  if (pool.some(rule => rule.provider === choice.provider && (!rule.model || rule.model === choice.model) &&
    (!rule.thinkingOptionId || rule.thinkingOptionId === choice.thinkingOptionId))) return choice;

  const matches = pool.filter(rule => (!choice.provider || rule.provider === choice.provider) &&
    (!choice.model || !rule.model || rule.model === choice.model) &&
    (!choice.thinkingOptionId || !rule.thinkingOptionId || rule.thinkingOptionId === choice.thinkingOptionId));
  const candidates = matches.map(rule => ({ provider: rule.provider, model: choice.model || rule.model || "",
    thinkingOptionId: choice.thinkingOptionId || rule.thinkingOptionId || "" }));
  const first = candidates[0];
  if (!first) throw new Error("派发选择超出允许范围：" + describePool(pool));
  if (candidates.some(c => c.provider !== first.provider || c.model !== first.model || c.thinkingOptionId !== first.thinkingOptionId)) {
    throw new Error("请指定要派发的组合。当前允许范围：" + describePool(pool));
  }
  return first;
}
