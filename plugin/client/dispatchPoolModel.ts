import type { DispatchPool, ProviderOption } from "../shared/contracts";

export type DispatchPoolMode = "auto" | "all" | "single" | "multi";

export interface DispatchPoolRule {
  provider: string;
  model?: string;
  thinkingOptionId?: string;
}

export function deriveDispatchPoolMode(pool: DispatchPool): DispatchPoolMode {
  if (pool === "all") return "all";
  if (pool.length === 0) return "auto";
  if (pool.length === 1) return "single";
  return "multi";
}

function cleanId(value: string | undefined | null): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || trimmed === "*") return undefined;
  return trimmed;
}

export function ruleKey(rule: DispatchPoolRule): string {
  return `${rule.provider}\0${rule.model ?? ""}\0${rule.thinkingOptionId ?? ""}`;
}

/**
 * Sanitizes, deduplicates, and canonically compacts a rule array so it always
 * conforms to DispatchPoolSchema (no empty strings, no literal "*", no thinking
 * level without model) while preserving foreign/unavailable rules verbatim.
 */
export function normalizeDispatchRules(
  rules: readonly DispatchPoolRule[],
  availableProviders?: readonly ProviderOption[],
): DispatchPoolRule[] {
  const providerWide = new Set<string>();
  const modelWide = new Set<string>();
  const sanitized: DispatchPoolRule[] = [];
  const seen = new Set<string>();

  for (const raw of rules) {
    const provider = cleanId(raw.provider);
    if (!provider || provider.includes("/")) continue;
    const model = cleanId(raw.model);
    const thinkingOptionId = model ? cleanId(raw.thinkingOptionId) : undefined;
    const rule: DispatchPoolRule = model
      ? thinkingOptionId
        ? { provider, model, thinkingOptionId }
        : { provider, model }
      : { provider };
    const key = ruleKey(rule);
    if (seen.has(key)) continue;
    seen.add(key);
    sanitized.push(rule);
    if (!rule.model) {
      providerWide.add(rule.provider);
    } else if (!rule.thinkingOptionId) {
      modelWide.add(`${rule.provider}\0${rule.model}`);
    }
  }

  // Drop narrower rules already subsumed by a wider rule.
  let compacted = sanitized.filter((rule) => {
    if (rule.model && providerWide.has(rule.provider)) return false;
    if (rule.thinkingOptionId && modelWide.has(`${rule.provider}\0${rule.model}`)) return false;
    return true;
  });

  // If all advertised thinking options of a model are individually selected,
  // compact them back to the cleaner model-wide rule `{ provider, model }`.
  if (availableProviders && availableProviders.length > 0) {
    const byModel = new Map<string, Set<string>>();
    for (const rule of compacted) {
      if (rule.model && rule.thinkingOptionId) {
        const key = `${rule.provider}\0${rule.model}`;
        let set = byModel.get(key);
        if (!set) {
          set = new Set();
          byModel.set(key, set);
        }
        set.add(rule.thinkingOptionId);
      }
    }
    const collapseModels = new Set<string>();
    for (const provider of availableProviders) {
      if (!provider.available) continue;
      for (const model of provider.models) {
        const opts = (model.thinkingOptions ?? []).map((o) => o.trim()).filter(Boolean);
        if (opts.length === 0) continue;
        const key = `${provider.id}\0${model.id}`;
        const picked = byModel.get(key);
        if (picked && opts.every((o) => picked.has(o))) {
          collapseModels.add(key);
        }
      }
    }
    if (collapseModels.size > 0) {
      const next: DispatchPoolRule[] = [];
      const emitted = new Set<string>();
      for (const rule of compacted) {
        const mk = rule.model ? `${rule.provider}\0${rule.model}` : "";
        if (mk && collapseModels.has(mk)) {
          if (!emitted.has(mk)) {
            emitted.add(mk);
            next.push({ provider: rule.provider, model: rule.model });
          }
          continue;
        }
        next.push(rule);
      }
      compacted = next;
    }
  }

  return compacted;
}

export function normalizeDispatchPool(
  pool: DispatchPool,
  availableProviders?: readonly ProviderOption[],
): DispatchPool {
  if (pool === "all") return "all";
  return normalizeDispatchRules(pool, availableProviders);
}

export function dispatchPoolsEqual(a: DispatchPool, b: DispatchPool): boolean {
  if (a === "all" || b === "all") return a === b;
  const na = normalizeDispatchRules(a).map(ruleKey).sort();
  const nb = normalizeDispatchRules(b).map(ruleKey).sort();
  if (na.length !== nb.length) return false;
  return na.every((item, idx) => item === nb[idx]);
}

export function getProviderSelectionState(
  rules: readonly DispatchPoolRule[],
  providerId: string,
): "all" | "partial" | "none" {
  let hasChild = false;
  for (const rule of rules) {
    if (rule.provider !== providerId) continue;
    if (!rule.model) return "all";
    hasChild = true;
  }
  return hasChild ? "partial" : "none";
}

export function getModelSelectionState(
  rules: readonly DispatchPoolRule[],
  providerId: string,
  modelId: string,
): "inherited" | "all" | "partial" | "none" {
  let hasThinking = false;
  for (const rule of rules) {
    if (rule.provider !== providerId) continue;
    if (!rule.model) return "inherited";
    if (rule.model !== modelId) continue;
    if (!rule.thinkingOptionId) return "all";
    hasThinking = true;
  }
  return hasThinking ? "partial" : "none";
}

export function isThinkingSelected(
  rules: readonly DispatchPoolRule[],
  providerId: string,
  modelId: string,
  thinkingOptionId: string,
): boolean {
  for (const rule of rules) {
    if (rule.provider !== providerId) continue;
    if (!rule.model) return true;
    if (rule.model !== modelId) continue;
    if (!rule.thinkingOptionId) return true;
    if (rule.thinkingOptionId === thinkingOptionId) return true;
  }
  return false;
}

export function toggleProviderRule(
  rules: readonly DispatchPoolRule[],
  providerId: string,
  availableProviders?: readonly ProviderOption[],
): DispatchPoolRule[] {
  const state = getProviderSelectionState(rules, providerId);
  const rest = rules.filter((r) => r.provider !== providerId);
  if (state === "all") {
    return normalizeDispatchRules(rest, availableProviders);
  }
  return normalizeDispatchRules([...rest, { provider: providerId }], availableProviders);
}

export function toggleModelRule(
  rules: readonly DispatchPoolRule[],
  providerId: string,
  modelId: string,
  availableProviders: readonly ProviderOption[],
): DispatchPoolRule[] {
  const state = getModelSelectionState(rules, providerId, modelId);
  if (state === "inherited") {
    // Expand provider-wide rule into sibling models excluding this model.
    const provider = availableProviders.find((p) => p.id === providerId && p.available);
    const siblings = (provider?.models ?? [])
      .filter((m) => m.id !== modelId)
      .map((m) => ({ provider: providerId, model: m.id }));
    const rest = rules.filter((r) => r.provider !== providerId);
    return normalizeDispatchRules([...rest, ...siblings], availableProviders);
  }
  if (state === "all") {
    return normalizeDispatchRules(
      rules.filter((r) => !(r.provider === providerId && r.model === modelId)),
      availableProviders,
    );
  }
  // none or partial -> select entire model (all thinking levels)
  const rest = rules.filter((r) => !(r.provider === providerId && r.model === modelId));
  return normalizeDispatchRules([...rest, { provider: providerId, model: modelId }], availableProviders);
}

export function toggleThinkingRule(
  rules: readonly DispatchPoolRule[],
  providerId: string,
  modelId: string,
  thinkingOptionId: string,
  availableProviders: readonly ProviderOption[],
): DispatchPoolRule[] {
  const provider = availableProviders.find((p) => p.id === providerId && p.available);
  const model = provider?.models.find((m) => m.id === modelId);
  const allThinking = (model?.thinkingOptions ?? []).map((o) => o.trim()).filter(Boolean);
  const state = getModelSelectionState(rules, providerId, modelId);

  if (state === "inherited") {
    // Expand provider-wide into sibling models + all other thinking levels of this model.
    const siblings = (provider?.models ?? [])
      .filter((m) => m.id !== modelId)
      .map((m) => ({ provider: providerId, model: m.id }));
    const keptThinking = allThinking
      .filter((opt) => opt !== thinkingOptionId)
      .map((opt) => ({ provider: providerId, model: modelId, thinkingOptionId: opt }));
    const rest = rules.filter((r) => r.provider !== providerId);
    return normalizeDispatchRules([...rest, ...siblings, ...keptThinking], availableProviders);
  }

  if (state === "all") {
    const keptThinking = allThinking
      .filter((opt) => opt !== thinkingOptionId)
      .map((opt) => ({ provider: providerId, model: modelId, thinkingOptionId: opt }));
    const rest = rules.filter((r) => !(r.provider === providerId && r.model === modelId));
    return normalizeDispatchRules([...rest, ...keptThinking], availableProviders);
  }

  const exists = rules.some(
    (r) =>
      r.provider === providerId &&
      r.model === modelId &&
      r.thinkingOptionId === thinkingOptionId,
  );
  if (exists) {
    return normalizeDispatchRules(
      rules.filter(
        (r) =>
          !(
            r.provider === providerId &&
            r.model === modelId &&
            r.thinkingOptionId === thinkingOptionId
          ),
      ),
      availableProviders,
    );
  }
  return normalizeDispatchRules(
    [...rules, { provider: providerId, model: modelId, thinkingOptionId }],
    availableProviders,
  );
}

export function buildSingleRule(
  providerId: string,
  modelId?: string,
  thinkingOptionId?: string,
): DispatchPoolRule[] {
  const provider = cleanId(providerId);
  if (!provider) return [];
  const model = cleanId(modelId);
  const thinking = model ? cleanId(thinkingOptionId) : undefined;
  return [model ? (thinking ? { provider, model, thinkingOptionId: thinking } : { provider, model }) : { provider }];
}

/**
 * Returns rules that do not appear in the currently available provider catalog
 * (for example rules saved for another host or a temporarily unavailable provider)
 * so the UI can display and preserve them across catalog refreshes.
 */
export function findUnavailableRules(
  rules: readonly DispatchPoolRule[],
  providers: readonly ProviderOption[],
): DispatchPoolRule[] {
  const availableMap = new Map<string, ProviderOption>();
  for (const p of providers) {
    if (p.available) availableMap.set(p.id, p);
  }
  return rules.filter((rule) => {
    const provider = availableMap.get(rule.provider);
    if (!provider) return true;
    if (!rule.model) return false;
    const model = provider.models.find((m) => m.id === rule.model);
    if (!model) return true;
    if (!rule.thinkingOptionId) return false;
    return !(model.thinkingOptions ?? []).includes(rule.thinkingOptionId);
  });
}

export function formatRuleLabel(
  rule: DispatchPoolRule,
  providers: readonly ProviderOption[],
): string {
  const provider = providers.find((p) => p.id === rule.provider);
  const providerLabel = provider?.label || rule.provider;
  if (!rule.model) return `${providerLabel}（全部模型）`;
  const model = provider?.models.find((m) => m.id === rule.model);
  const modelLabel = model?.label || rule.model;
  const options = (model?.thinkingOptions ?? []).map((o) => o.trim()).filter(Boolean);
  if (!rule.thinkingOptionId) {
    return `${providerLabel} / ${modelLabel}（全部等级${options.length ? `：${options.join("/")}` : ""}）`;
  }
  return `${providerLabel} / ${modelLabel} · ${rule.thinkingOptionId}`;
}

export function describeDispatchPool(
  pool: DispatchPool,
  providers: readonly ProviderOption[],
): string {
  if (pool === "all") {
    return "全局全选：允许 Bot 使用目标主机全部可用 Provider、模型与思考等级。";
  }
  if (pool.length === 0) {
    return "自主决定：未限制范围，沿用默认派发默认选择规则。";
  }
  if (pool.length === 1) {
    return `单选锁定：${formatRuleLabel(pool[0]!, providers)}`;
  }
  const preview = pool.slice(0, 2).map((r) => formatRuleLabel(r, providers)).join("、");
  const extra = pool.length > 2 ? ` 等 ${pool.length} 项` : "";
  return `自定义范围（${pool.length} 项）：${preview}${extra}`;
}
