import type { PluginClientContext } from "@getpaseo/plugin/client";
import { canReplaceNativeTrigger, NATIVE_TURN_WINDOW } from "../shared/native-turn";
import { deadline } from "../shared/network";
import { WATCH_PLUGIN_ID } from "../shared/contracts";
import { WATCH_FORWARD_KIND } from "../shared/timelineCards";

// The host projects and memoizes individual items (including streaming
// updates) out of order. Never infer adjacency from transformer call order.
export function nativeTurnGuard(client: PluginClientContext, refresh: () => void) {
  const controller = new AbortController();
  const pending = new Map<string, string | undefined>();
  const decisions = new Map<string, boolean>();
  let reading = false;
  let owner: string | undefined;

  async function read() {
    try {
      while (!controller.signal.aborted && pending.size && owner) {
        const botId = owner;
        const batch = new Map(pending);
        try {
          const page = await deadline(client.paseo.agents.ref(botId).timeline.refetch({
            direction: "tail", projection: "projected", limit: NATIVE_TURN_WINDOW,
          }), 4000, controller.signal);
          if (controller.signal.aborted || owner !== botId || page.agentId !== botId ||
              page.error || page.gap || page.staleCursor) continue;
          const posted = new Set(page.entries.flatMap(({ item }) =>
            item.type === "plugin" && item.pluginId === WATCH_PLUGIN_ID && item.kind === WATCH_FORWARD_KIND
              ? [item.id] : []));
          let changed = false;
          page.entries.forEach(({ item }, index) => {
            const key = item.type === "user_message" ? "user:" + (item.clientMessageId ?? item.messageId) :
              item.type === "tool_call" && item.agentMessage?.event === "message" &&
              item.agentMessage.sender?.id === botId ? "agent:" + item.callId : undefined;
            if (!key || !batch.has(key)) return;
            const eventId = batch.get(key);
            const safe = canReplaceNativeTrigger(page, index) && (!eventId || !posted.has("watch-request:" + eventId));
            decisions.set(key, safe);
            changed ||= safe;
          });
          // Unloaded history stays native. Bound admission rather than evict
          // visible rows and triggering another read on every registration.
          for (const key of batch.keys()) if (!decisions.has(key)) decisions.set(key, false);
          if (changed) refresh();
        } catch { /* On reconnect a subsequent projection can try again. */ }
        finally {
          if (owner === botId) for (const key of batch.keys()) pending.delete(key);
        }
      }
    } finally { reading = false; }
  }

  return {
    canReplace(botId: string | undefined, kind: "user" | "agent", id: string | undefined,
      card?: { kind: string; data: unknown }) {
      if (!client.paseo?.agents?.ref) return true;
      if (!botId || !id || controller.signal.aborted) return false;
      if (owner !== botId) {
        owner = botId;
        pending.clear();
        decisions.clear();
      }
      const key = kind + ":" + id;
      if (decisions.has(key)) return decisions.get(key);
      if (pending.has(key) || pending.size + decisions.size >= 4096) return false;
      const data = card?.kind === WATCH_FORWARD_KIND ? card.data : undefined;
      pending.set(key, data && typeof data === "object" && "eventId" in data &&
        typeof data.eventId === "string" ? data.eventId : undefined);
      if (!reading) {
        reading = true;
        void Promise.resolve().then(read);
      }
      return false;
    },
    dispose() {
      controller.abort();
      pending.clear();
      decisions.clear();
    },
  };
}
