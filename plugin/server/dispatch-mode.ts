import type { PaseoAgentHandle, PaseoApi } from "@getpaseo/client";

interface ProviderMode {
  id: string;
  isDefault?: boolean;
  isUnattended?: boolean;
  colorTier?: string;
}

const presets = {
  default: ["default", "auto", "ask"],
  edits: ["acceptedits", "autoedit", "workspacesession", "autoreview"],
  plan: ["plan", "planmode", "readonly"],
  full: ["fullaccess", "bypasspermissions", "dontask", "session"],
};
const normalize = (id: string) => id.toLowerCase().replace(/[-_\s]/g, "");

export function resolveDispatchMode(configured: string, modes: ProviderMode[], provider: string, defaultModeId?: string | null): string {
  const exact = modes.find(m => m.id === configured);
  if (exact) return exact.id;
  const name = normalize(configured);
  const normalized = modes.find(m => normalize(m.id) === name);
  if (normalized) return normalized.id;
  const firstAlias = (aliases: string[], candidates: ProviderMode[]) => {
    for (const alias of aliases) {
      const match = candidates.find(m => normalize(m.id) === alias);
      if (match) return match;
    }
  };
  const safe = modes.filter(m => !m.isUnattended && m.colorTier !== "dangerous" && !presets.full.includes(normalize(m.id)));
  const aliases = Object.values(presets).find(group => group.includes(name));
  const mapped = aliases && firstAlias(aliases, aliases === presets.default || aliases === presets.plan ? safe : modes);
  if (mapped) return mapped.id;
  if (aliases === presets.full) {
    const unattended = modes.find(m => m.isUnattended);
    if (unattended) return unattended.id;
  }
  const defaults = safe.filter(m => !presets.edits.includes(normalize(m.id)));
  const mode = firstAlias(presets.default, defaults) ?? defaults.find(m => m.id === defaultModeId || m.isDefault) ?? firstAlias(presets.plan, defaults)
    ?? defaults.find(m => m.colorTier === "safe" || m.colorTier === "planning");
  if (!mode) throw new Error(`Provider ${provider} 未提供可用于「${configured}」的安全权限模式，未创建派发会话`);
  return mode.id;
}

function snapshotConfirms(ref: PaseoAgentHandle, modeId: string): boolean {
  const snapshot = ref.current?.();
  const runtimeMode = snapshot?.runtimeInfo?.modeId ?? ref.runtimeInfo?.modeId;
  const currentMode = snapshot?.currentModeId;
  return (runtimeMode ?? currentMode) === modeId && (!currentMode || currentMode === modeId);
}

// 0.18.1 exposes sessionMode on send. Some host adapters also expose an explicit setter.
export async function prepareDispatchMode(api: PaseoApi, ref: PaseoAgentHandle, modeId: string) {
  if (snapshotConfirms(ref, modeId)) {
    return { modeApplication: "snapshot" as const };
  }
  const handle = ref as PaseoAgentHandle & { setMode?(id: string): Promise<unknown> };
  const host = api as PaseoApi & { setAgentMode?(agentId: string, id: string): Promise<unknown> };
  // The daemon awaits setAgentMode before running a prompt carrying sessionMode.
  const firstPrompt = { modeApplication: "first-prompt" as const, sessionMode: modeId };
  try {
    if (typeof handle.setMode === "function") {
      await handle.setMode(modeId);
    } else if (typeof host.setAgentMode === "function") {
      await host.setAgentMode(ref.id, modeId);
    } else {
      return firstPrompt;
    }
    if (snapshotConfirms(ref, modeId)) return { modeApplication: "setter" as const };
  } catch (error) {
    console.warn("[paseo-watch] dispatch mode setter failed; binding mode to first prompt:", modeId,
      error instanceof Error ? error.message : String(error));
  }
  return firstPrompt;
}
