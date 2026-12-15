import { createHash } from "node:crypto";
import type { PaseoApi } from "./paseo-types";
import type { WatchEventItem, WatchSettings } from "../shared/contracts";
import type { Store } from "./store";

export const forwardedCompletionNote = "已自动转交 Bot";
export const forwardedCallbackCompletionNote = "已转交 Bot 回传";
export const manualForwardNote = "已手动转交 Bot";
export function isForwardedCompletionNote(note: string | null | undefined): boolean {
  return note === manualForwardNote || note === forwardedCompletionNote || note === forwardedCallbackCompletionNote;
}
// Non-blocking completed turns and plain-text "question" turns (without a native Paseo permission/question request)
// can be delegated to the Duty Bot and kept out of the human pending queue once delivered.
export function isBotDelegatableTurnEvent(e: Pick<WatchEventItem, "category" | "permission">): boolean {
  return e.category === "completed" || (e.category === "question" && !e.permission);
}

type EventInput = Omit<WatchEventItem, "id" | "createdAt" | "seq" | "handled">;
export interface ForwardPayload {
  serverId: string | null;
  hostLabel: string | null;
  agentId: string;
  agentTitle: string;
  category: WatchEventItem["category"];
  summary: string;
  detail?: string;
  permission?: WatchEventItem["permission"];
  forwardKey: string;
  eventId?: string;
  workspaceId?: string | null;
  workspaceName?: string | null;
  automatic?: boolean;
  subagent?: boolean;
  dispatchId?: string;
}
export type BotForwardCallback = (api: PaseoApi, payload: ForwardPayload) => Promise<void>;

export function attentionKey(e: Pick<EventInput, "category" | "turnId" | "permission" | "summary" | "detail">) {
  if (e.permission?.requestId) return `perm:${e.permission.requestId}`;
  const identity = e.turnId || createHash("sha256").update(e.detail || e.summary).digest("hex");
  return `turn:${identity}:${e.category}`;
}

export function notificationEnabled(s: WatchSettings, category: WatchEventItem["category"]) {
  return { permission: s.notifyOnPermission, completed: s.notifyOnCompleted, failed: s.notifyOnFailed, question: s.notifyOnQuestion }[category];
}

function forwardRoute(store: Store, settings: WatchSettings, e: EventInput, hasEvent: boolean,
  dispatchId: string | undefined, subagent: boolean) {
  const sid = store.hostId(e.serverId);
  const target = store.getBotTarget(sid, e.agentId);
  if (dispatchId && target?.dispatchId === dispatchId && target.notifyBot !== false) {
    return store.state.botAgentId && store.shouldForwardBotTarget(sid, e.agentId, attentionKey(e)) ? "tracked" : undefined;
  }
  const internal = !sid && !!e.workspaceId && e.workspaceId === store.state.botWorkspaceId;
  if (settings.autoForwardToBot && !internal && (!subagent || settings.includeSubagents) && hasEvent &&
      notificationEnabled(settings, e.category)) return "automatic";
}

// Call only for a live source already checked for background, duty Bot and subagent visibility.
export async function offerAttention(store: Store, settings: WatchSettings, forward: BotForwardCallback | undefined,
  api: PaseoApi, e: EventInput, eventId?: string, dispatchId?: string, subagent = false, ownsDeferredEvent = false) {
  if (!forward || (!ownsDeferredEvent && eventId && store.isAttentionDeferred(eventId))) return;
  const route = forwardRoute(store, settings, e, !!eventId, dispatchId, subagent);
  if (!route) return;
  const sid = store.hostId(e.serverId);
  const forwardKey = attentionKey(e);
  if (store.wasForwarded(sid, e.agentId, forwardKey, eventId)) return;
  await forward(api, { ...e, serverId: sid, hostLabel: e.hostLabel ?? null, eventId, forwardKey,
    automatic: route === "automatic", subagent, dispatchId: route === "tracked" ? dispatchId : undefined });
}

export async function recordAttention(store: Store, settings: WatchSettings, forward: BotForwardCallback | undefined,
  api: PaseoApi, input: EventInput, dispatchId?: string, subagent = false) {
  const sid = store.hostId(input.serverId);
  if (!input.turnId && !input.permission && input.category !== "permission") {
    // A snapshot can omit the ID even after the hook's delivery archived this turn.
    const latest = store.state.events.find(e => e.agentId === input.agentId && store.hostId(e.serverId) === sid && e.category !== "permission");
    if (latest?.turnId && (!latest.handled || isForwardedCompletionNote(latest.handledNote)) &&
        latest.category === input.category && (latest.detail || latest.summary) === (input.detail || input.summary)) {
      input = { ...input, turnId: latest.turnId };
    }
  }
  const key = attentionKey(input);
  const previous = store.state.events.find(e => e.agentId === input.agentId && store.hostId(e.serverId) === sid && attentionKey(e) === key);
  if (input.permission && store.requestClosed(sid, input.agentId, input.permission.requestId)) return;
  if (previous?.handled) {
    // Older versions also wrote these notes when a reconnect returned an empty page.
    if (!input.permission || previous.permission?.resolved ||
        !["问题已处理", "权限已处理", "远程对话已归档"].includes(previous.handledNote ?? "")) return;
    store.mark(previous.id, false, "");
  }
  if (previous && input.category === "question" && input.permission) store.updateQuestion(previous.id, input);
  // Event retention and the bounded delivery index may both have been pruned.
  if (!previous && !input.permission && store.observation(sid, input.agentId)?.lastHandledEventKey === key) return;
  if (!previous && isBotDelegatableTurnEvent(input) && store.wasForwarded(sid, input.agentId, key)) return;
  let eventId = previous?.id;
  let deferred = false;
  if (!eventId) {
    if (!input.permission && input.category !== "permission") store.resolveAgentEvents(input.agentId, ["completed", "question", "failed"], "已被新回合替代", sid);
    if (notificationEnabled(settings, input.category) || dispatchId) {
      // Non-blocking completions and plain-text questions (no native permission/question request) can be delegated away from the human queue.
      deferred = isBotDelegatableTurnEvent(input) && !!forward && !!forwardRoute(store, settings, input, true, dispatchId, subagent);
      eventId = store.add(input, settings.maxEvents, dispatchId, deferred);
    }
  }
  try {
    await offerAttention(store, settings, forward, api, input, eventId, dispatchId, subagent, deferred);
  } finally {
    if (deferred && eventId) store.publishDeferredAttention(eventId, settings.maxEvents);
  }
}
