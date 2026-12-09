import type { PluginHostProps } from "@getpaseo/plugin/client";
import type { ComponentType } from "react";
export type FenceProps = PluginHostProps & { source: string; agentId: string };
type Provider = (hostId: string) => Promise<ComponentType<FenceProps> | null>;
const key = Symbol.for("paseo.rich-fence.v1");
const changeKey = Symbol.for("paseo.rich-fence.v1.listeners");
const scope = globalThis as typeof globalThis & { [key]?: Map<string, Set<Provider>>; [changeKey]?: Set<() => void> };

function notify() {
  for (const listener of scope[changeKey] ?? []) listener();
}

export function subscribeRichFences(listener: () => void): () => void {
  const listeners = scope[changeKey] ??= new Set();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && scope[changeKey] === listeners) delete scope[changeKey];
  };
}
export function registerRichFence(info: string, provider: Provider): () => void {
  const registry = scope[key] ??= new Map();
  const providers = registry.get(info) ?? new Set<Provider>();
  registry.set(info, providers);
  providers.add(provider);
  notify();
  return () => {
    providers.delete(provider);
    if (providers.size === 0 && registry.get(info) === providers) registry.delete(info);
    notify();
    if (registry.size === 0 && scope[key] === registry) delete scope[key];
  };
}
export async function resolveRichFence(info: string, hostId: string) {
  if (!hostId) return null;
  const providers = scope[key]?.get(info);
  if (!providers) return null;
  const results = await Promise.allSettled([...providers].map(async provider => ({ provider, Component: await provider(hostId) })));
  for (const result of results) {
    if (result.status === "fulfilled" && providers.has(result.value.provider) && result.value.Component) return result.value.Component;
  }
  return null;
}

// Timeline transformers do not receive host props. Host identity is optional
// until the owning installation has resolved its SDK host directory.
type MarkerOwner = () => string | null;
const ownerKey = Symbol.for("paseo.rich-fence.v1.marker-owners");
const ownerScope = globalThis as typeof globalThis & { [ownerKey]?: Map<string, Set<MarkerOwner>> };

export function registerRichMarkerOwner(info: string, getHostId: MarkerOwner): () => void {
  const owners = ownerScope[ownerKey] ??= new Map();
  const matching = owners.get(info) ?? new Set<MarkerOwner>();
  owners.set(info, matching);
  matching.add(getHostId);
  return () => {
    matching.delete(getHostId);
    if (matching.size === 0 && owners.get(info) === matching) owners.delete(info);
    if (owners.size === 0 && ownerScope[ownerKey] === owners) delete ownerScope[ownerKey];
  };
}

export function hasRichMarkerOwner(info: string, hostId: string | null): boolean {
  for (const owner of ownerScope[ownerKey]?.get(info) ?? []) {
    const ownHost = owner();
    if (!hostId || !ownHost || ownHost === hostId) return true;
  }
  return false;
}
