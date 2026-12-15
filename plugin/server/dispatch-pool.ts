import type { DispatchPool, ProviderOption } from "../shared/contracts";

type Choice = { provider: string; model: string; thinkingOptionId: string };
type ModelOption = ProviderOption["models"][number];

export interface DispatchCatalogEntry {
  provider: string;
  models: { id: string; thinkingOptions?: string[] }[];
}

function thinkingIds(model?: ModelOption) {
  return [...new Set((model?.thinkingOptions ?? []).map(option => option.trim()).filter(Boolean))];
}

export function describePool(pool: DispatchPool, providers?: readonly ProviderOption[]) {
  if (pool === "all") return "全部可用 Provider、模型及思考等级";
  if (!pool.length) return "自主决定（无限制）";
  const details = providers?.length ? poolThinkingDetails(pool, providers) : [];
  const suffix = details.length ? "；可用思考等级：" + details.join("；") : "";
  return JSON.stringify(pool) + `（省略 model 或 thinkingOptionId 表示该项下全部可用选项${suffix}）`;
}

function poolThinkingDetails(pool: Exclude<DispatchPool, "all">, providers: readonly ProviderOption[]) {
  const details: string[] = [];
  for (const rule of pool) {
    const provider = providers.find(p => p.id === rule.provider && p.available)
      ?? providers.find(p => p.id === rule.provider);
    if (!provider) continue;
    if (rule.model) {
      const options = thinkingIds(provider.models.find(m => m.id === rule.model));
      if (rule.thinkingOptionId) details.push(`${rule.provider}/${rule.model}: ${rule.thinkingOptionId}`);
      else if (options.length) details.push(`${rule.provider}/${rule.model}: ${options.join("/")}`);
    } else {
      const models = provider.models.map(model => {
        const options = thinkingIds(model);
        return options.length ? `${model.id}[${options.join("/")}]` : model.id;
      });
      if (models.length) details.push(`${rule.provider}: ${models.join("、")}`);
    }
  }
  return details;
}

// Only providers/models reachable through the configured pool (all available
// models for automatic/global modes), with the exact thinkingOptionId values
// the target host can accept.
export function dispatchCatalog(pool: DispatchPool, providers: readonly ProviderOption[]): DispatchCatalogEntry[] {
  const rules = Array.isArray(pool) ? pool : [];
  return providers.filter(provider => provider.available).flatMap(provider => {
    const providerRules = rules.filter(rule => rule.provider === provider.id);
    if (rules.length && providerRules.length === 0) return [];
    const models = provider.models.filter(model => !providerRules.length ||
      providerRules.some(rule => !rule.model || rule.model === model.id));
    if (!models.length) return [];
    return [{ provider: provider.id, models: models.map(model => {
      const options = thinkingIds(model);
      const applicable = providerRules.filter(rule => !rule.model || rule.model === model.id);
      const unrestricted = !rules.length || applicable.some(rule => !rule.thinkingOptionId);
      const thinkingOptions = unrestricted ? options
        : [...new Set(applicable.map(rule => rule.thinkingOptionId).filter((id): id is string => !!id))];
      return thinkingOptions.length ? { id: model.id, thinkingOptions } : { id: model.id };
    }) }];
  });
}

export function formatDispatchCatalog(catalog: readonly DispatchCatalogEntry[]) {
  return catalog.map(entry => `${entry.provider}: ` + entry.models.map(model =>
    model.thinkingOptions?.length ? `${model.id}[${model.thinkingOptions.join("/")}]` : model.id).join("、")).join("；");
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
