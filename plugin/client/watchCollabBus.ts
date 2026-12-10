import type {
  WatchDecisionRecord,
  WatchProjectSummarySchema,
} from "../shared/contracts";
import type { QuoteRef } from "../shared/quote";
import type { z } from "zod";

export type WatchProjectSummary = z.infer<typeof WatchProjectSummarySchema>;

export interface ActiveQuoteDraft {
  hostId: string | null;
  quoteRef: QuoteRef;
  sourceLabel?: string;
  projectLabel?: string;
  restoreFocusTarget?: unknown;
  target?: "native-composer" | "project-screen";
}

export interface WatchLocateRequest {
  hostId: string | null;
  messageId: string;
  projectKey?: string;
  nonce: number;
}

export interface WatchProjectFilterState {
  projectKey: string | null;
}

type Listener = () => void;

const quoteListeners = new Set<Listener>();
let activeQuote: ActiveQuoteDraft | null = null;

export function getActiveQuoteDraft(): ActiveQuoteDraft | null {
  return activeQuote;
}

export function setActiveQuoteDraft(next: ActiveQuoteDraft | null): void {
  activeQuote = next;
  for (const fn of quoteListeners) {
    try {
      fn();
    } catch {
      // Ignore individual listener errors.
    }
  }
}

export function clearActiveQuoteDraft(hostId?: string | null): void {
  if (!activeQuote) return;
  if (hostId && activeQuote.hostId && activeQuote.hostId !== hostId) return;
  setActiveQuoteDraft(null);
}

export function subscribeActiveQuoteDraft(listener: Listener): () => void {
  quoteListeners.add(listener);
  return () => {
    quoteListeners.delete(listener);
  };
}

const projectFilterByHost = new Map<string, string | null>();
const projectFilterListeners = new Set<Listener>();

function normalizeHostKey(hostId: string | null | undefined): string {
  return hostId?.trim() || "__default__";
}

export function getActiveProjectFilter(hostId: string | null | undefined): string | null {
  return projectFilterByHost.get(normalizeHostKey(hostId)) ?? null;
}

export function setActiveProjectFilter(
  hostId: string | null | undefined,
  projectKey: string | null,
): void {
  const key = normalizeHostKey(hostId);
  const normalized = projectKey?.trim() || null;
  if ((projectFilterByHost.get(key) ?? null) === normalized) return;
  if (normalized === null) {
    projectFilterByHost.delete(key);
  } else {
    projectFilterByHost.set(key, normalized);
  }
  for (const fn of projectFilterListeners) {
    try {
      fn();
    } catch {
      // Ignore individual listener errors.
    }
  }
}

export function subscribeProjectFilter(listener: Listener): () => void {
  projectFilterListeners.add(listener);
  return () => {
    projectFilterListeners.delete(listener);
  };
}

const EMPTY_PROJECTS: readonly WatchProjectSummary[] = [];
const projectCatalogByHost = new Map<string, readonly WatchProjectSummary[]>();
const projectCatalogListeners = new Set<Listener>();

export function getCachedProjects(
  hostId: string | null | undefined,
): readonly WatchProjectSummary[] {
  return projectCatalogByHost.get(normalizeHostKey(hostId)) ?? EMPTY_PROJECTS;
}

export function setCachedProjects(
  hostId: string | null | undefined,
  projects: readonly WatchProjectSummary[],
): void {
  const key = normalizeHostKey(hostId);
  projectCatalogByHost.set(key, projects);
  for (const fn of projectCatalogListeners) {
    try {
      fn();
    } catch {
      // Ignore individual listener errors.
    }
  }
}

export function subscribeCachedProjects(listener: Listener): () => void {
  projectCatalogListeners.add(listener);
  return () => {
    projectCatalogListeners.delete(listener);
  };
}

export function resolveProjectDisplayName(
  projectKey: string | undefined,
  hostId?: string | null,
  fallbackWorkspaceName?: string,
): string | undefined {
  if (fallbackWorkspaceName?.trim()) return fallbackWorkspaceName.trim();
  if (!projectKey) return undefined;
  const cached = getCachedProjects(hostId).find((p) => p.projectKey === projectKey);
  if (cached?.workspaceName?.trim()) return cached.workspaceName.trim();
  if (cached?.workspaceId?.trim()) return cached.workspaceId.trim();
  try {
    const parsed = JSON.parse(projectKey);
    if (Array.isArray(parsed) && typeof parsed[1] === "string" && parsed[1].trim()) {
      return parsed[1].trim();
    }
  } catch {
    // Non-JSON projectKey fallback.
  }
  return projectKey.length > 24 ? `${projectKey.slice(0, 23)}…` : projectKey;
}

const locateListeners = new Set<(req: WatchLocateRequest) => void>();
let locateNonce = 0;

export function requestLocateBotMessage(input: {
  hostId: string | null;
  messageId: string;
  projectKey?: string;
}): void {
  const req: WatchLocateRequest = {
    hostId: input.hostId,
    messageId: input.messageId,
    projectKey: input.projectKey,
    nonce: ++locateNonce,
  };
  for (const fn of locateListeners) {
    try {
      fn(req);
    } catch {
      // Ignore individual listener errors.
    }
  }
}

export function subscribeLocateBotMessage(
  listener: (req: WatchLocateRequest) => void,
): () => void {
  locateListeners.add(listener);
  return () => {
    locateListeners.delete(listener);
  };
}

const watchBotAgentByHost = new Map<string, string>();
const watchBotAgentListeners = new Set<Listener>();

export function getWatchBotAgentId(hostId: string | null | undefined): string | null {
  return watchBotAgentByHost.get(normalizeHostKey(hostId)) ?? null;
}

export function setWatchBotAgentId(
  hostId: string | null | undefined,
  botAgentId: string | null | undefined,
): void {
  const key = normalizeHostKey(hostId);
  const normalized = botAgentId?.trim() || null;
  const prev = watchBotAgentByHost.get(key) ?? null;
  if (prev === normalized) return;
  if (normalized === null) {
    watchBotAgentByHost.delete(key);
  } else {
    watchBotAgentByHost.set(key, normalized);
  }
  for (const fn of watchBotAgentListeners) {
    try {
      fn();
    } catch {
      // Ignore individual listener errors.
    }
  }
}

export function subscribeWatchBotAgentId(listener: Listener): () => void {
  watchBotAgentListeners.add(listener);
  return () => {
    watchBotAgentListeners.delete(listener);
  };
}

export function isActiveDecisionStatus(status: WatchDecisionRecord["status"]): boolean {
  return status === "open" || status === "resolving";
}

export function sortActiveDecisions(
  list: readonly WatchDecisionRecord[],
): WatchDecisionRecord[] {
  return list
    .filter((item) => isActiveDecisionStatus(item.status))
    .sort((a, b) => {
      const diff = (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });
}

export function upsertOpenDecisionList(
  list: readonly WatchDecisionRecord[],
  incoming: WatchDecisionRecord,
): WatchDecisionRecord[] {
  const without = list.filter((item) => item.id !== incoming.id);
  if (!isActiveDecisionStatus(incoming.status)) {
    return sortActiveDecisions(without);
  }
  return sortActiveDecisions([incoming, ...without]);
}

// Single-loading coordinator across panes (e.g. Web Project Focused View + Right Queue Dock)
// so the visible UI never displays multiple concurrent loading spinners at once.
const primaryLoadingOwners = new Set<string>();
const primaryLoadingListeners = new Set<Listener>();
let primaryLoadingVersion = 0;

export function setPrimaryLoadingActive(ownerId: string, active: boolean): void {
  const id = ownerId.trim();
  if (!id) return;
  const had = primaryLoadingOwners.has(id);
  if (active === had) return;
  if (active) primaryLoadingOwners.add(id);
  else primaryLoadingOwners.delete(id);
  primaryLoadingVersion += 1;
  for (const fn of primaryLoadingListeners) {
    try {
      fn();
    } catch {
      // Ignore individual listener errors.
    }
  }
}

export function hasOtherPrimaryLoading(excludeOwnerId: string): boolean {
  for (const id of primaryLoadingOwners) {
    if (id !== excludeOwnerId) return true;
  }
  return false;
}

export function getPrimaryLoadingVersion(): number {
  return primaryLoadingVersion;
}

export function subscribePrimaryLoading(listener: Listener): () => void {
  primaryLoadingListeners.add(listener);
  return () => {
    primaryLoadingListeners.delete(listener);
  };
}

// Expose a lightweight global bridge so standalone web.ts (transpiled without imports in unit tests)
// can report primary project-thread loading state to the coordinator.
try {
  (globalThis as unknown as {
    __paseoWatchSetPrimaryLoading?: (ownerId: string, active: boolean) => void;
  }).__paseoWatchSetPrimaryLoading = setPrimaryLoadingActive;
} catch {
  // Ignore non-writable global environments.
}
