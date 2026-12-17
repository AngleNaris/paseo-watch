import type { PluginClientContext } from "@getpaseo/plugin/client";
import { canReplaceNativeTrigger, NATIVE_TURN_WINDOW } from "../shared/native-turn";
import { deadline } from "../shared/network";
import { WATCH_PLUGIN_ID } from "../shared/contracts";
import { isAgentMessageTool, parseWatchForwardMessage, WATCH_FORWARD_KIND, WatchForwardTimelineDataSchema } from "../shared/timelineCards";
import { boundaryTimelineCards, pairedQuestionNotices, type BoundaryTimelineCardEntry } from "./web";

const MAX_GUARD_PAGES = 8;

interface PendingCandidate {
  eventId?: string;
  card?: { kind: string; data: unknown };
}

interface GuardRowMeta {
  domIds: string[];
  timestamp?: string | Date;
  pairedWithPassive: boolean;
}

// The host projects and memoizes individual items (including streaming
// updates) out of order. Never infer adjacency from transformer call order.
export function nativeTurnGuard(
  client: PluginClientContext,
  refresh: () => void,
  options?: {
    resolveNoticeCard?: (
      rawText: string,
      messageId?: string,
      botId?: string,
    ) => { kind: string; data: unknown } | undefined;
    getHostId?: () => string | null;
  },
) {
  const controller = new AbortController();
  const pending = new Map<string, PendingCandidate>();
  const knownCards = new Map<string, { kind: string; data: unknown }>();
  const parsedNoCard = new Set<string>();
  const rowMeta = new Map<string, GuardRowMeta>();
  const decisions = new Map<string, boolean>();
  const pairedByEvent = new Map<string, { eventId: string; turnId?: string | null; callId: string }>();
  const boundaryEntries = new Map<string, BoundaryTimelineCardEntry>();
  let reading = false;
  let boundarySyncScheduled = false;
  let boundarySyncedOnce = false;
  let owner: string | undefined;
  const notices = pairedQuestionNotices();
  const boundaries = boundaryTimelineCards();

  function rememberNoCard(key: string) {
    if (parsedNoCard.has(key)) return;
    if (parsedNoCard.size >= 4096) {
      const first = parsedNoCard.values().next().value;
      if (first !== undefined) parsedNoCard.delete(first);
    }
    parsedNoCard.add(key);
  }

  function rememberCard(key: string, card: { kind: string; data: unknown } | undefined) {
    if (!card) return;
    parsedNoCard.delete(key);
    if (!knownCards.has(key) && knownCards.size >= 4096) {
      const first = knownCards.keys().next().value;
      if (first !== undefined) knownCards.delete(first);
    }
    knownCards.set(key, card);
  }

  function rememberRowMeta(key: string, meta: GuardRowMeta) {
    if (!rowMeta.has(key) && rowMeta.size >= 4096) {
      const first = rowMeta.keys().next().value;
      if (first !== undefined) rowMeta.delete(first);
    }
    rowMeta.set(key, meta);
  }

  function sameBoundaryEntry(a: BoundaryTimelineCardEntry | undefined, b: BoundaryTimelineCardEntry): boolean {
    if (!a) return false;
    if (a.card.kind !== b.card.kind || a.card.data !== b.card.data) return false;
    if (a.timestamp !== b.timestamp) return false;
    if (a.messageIds.length !== b.messageIds.length) return false;
    for (let i = 0; i < a.messageIds.length; i += 1) {
      if (a.messageIds[i] !== b.messageIds[i]) return false;
    }
    return true;
  }

  function upsertBoundaryEntry(primaryDomId: string, entry: BoundaryTimelineCardEntry): boolean {
    const prev = boundaryEntries.get(primaryDomId);
    if (sameBoundaryEntry(prev, entry)) return false;
    if (!prev && boundaryEntries.size >= 1024) {
      const oldest = boundaryEntries.keys().next().value;
      if (oldest !== undefined) boundaryEntries.delete(oldest);
    }
    boundaryEntries.set(primaryDomId, entry);
    return true;
  }

  function scheduleBoundarySync() {
    if (boundarySyncScheduled || controller.signal.aborted) return;
    boundarySyncScheduled = true;
    void Promise.resolve().then(() => {
      boundarySyncScheduled = false;
      if (controller.signal.aborted) return;
      boundaries.sync([...boundaryEntries.values()], options?.getHostId?.() ?? null);
    });
  }

  function rowKeys(
    item: {
      type: string;
      clientMessageId?: string;
      messageId?: string;
      callId?: string;
      name?: string;
      status?: string;
      agentMessage?: { event?: string; sender?: { id?: string; serverId?: string | null }; text?: string };
    },
    botId: string,
  ): string[] {
    if (item.type === "user_message") {
      const ids = [item.clientMessageId, item.messageId].filter(
        (v): v is string => typeof v === "string" && v.length > 0,
      );
      return [...new Set(ids)].map((id) => "user:" + id);
    }
    if (
      item.type === "tool_call" &&
      isAgentMessageTool(item) &&
      item.agentMessage?.event === "message" &&
      item.agentMessage.sender?.id === botId &&
      !item.agentMessage.sender.serverId &&
      typeof item.callId === "string" &&
      item.callId.length > 0
    ) {
      return ["agent:" + item.callId];
    }
    return [];
  }

  function rowDomMessageIds(
    row: {
      turnId?: string | null;
      item: {
        type: string;
        clientMessageId?: string;
        messageId?: string;
        callId?: string;
      };
    },
  ): string[] {
    const { item } = row;
    if (item.type === "tool_call" && typeof item.callId === "string" && item.callId.length > 0) {
      return row.turnId
        ? [
            `agent_tool_turn:${encodeURIComponent(row.turnId)}/${encodeURIComponent(item.callId)}`,
            `agent_tool_${item.callId}`,
          ]
        : [`agent_tool_${item.callId}`];
    }
    if (item.type === "user_message") {
      return [
        ...new Set(
          [item.clientMessageId, item.messageId].filter(
            (v): v is string => typeof v === "string" && v.length > 0,
          ),
        ),
      ];
    }
    return [];
  }

  async function read() {
    try {
      while (!controller.signal.aborted && pending.size && owner) {
        const botId = owner;
        const batch = new Map(pending);
        try {
          const first = await deadline(client.paseo.agents.ref(botId).timeline.refetch({
            direction: "tail", projection: "projected", limit: NATIVE_TURN_WINDOW,
          }), 4000, controller.signal);
          if (controller.signal.aborted || owner !== botId || first.agentId !== botId ||
              first.error || first.gap || first.staleCursor) continue;

          let entries = [...first.entries];
          let hasOlder = Boolean(first.hasOlder);
          let cursor = first.startCursor;
          const epoch = first.epoch;
          const seenCursors = new Set<string>();

          const needsOlderPage = () => {
            if (!hasOlder || !cursor) return false;
            const resolved = new Set<string>();
            entries.forEach(({ item }, idx) => {
              if (idx === 0) return;
              for (const k of rowKeys(item, botId)) resolved.add(k);
            });
            for (const k of batch.keys()) {
              if (!resolved.has(k)) return true;
            }
            return false;
          };

          let pages = 1;
          while (pages < MAX_GUARD_PAGES && needsOlderPage() && !controller.signal.aborted && owner === botId) {
            const cursorKey = JSON.stringify(cursor);
            if (!cursor || seenCursors.has(cursorKey)) break;
            seenCursors.add(cursorKey);
            const older = await deadline(client.paseo.agents.ref(botId).timeline.refetch({
              direction: "before", cursor, projection: "projected", limit: NATIVE_TURN_WINDOW,
            }), 4000, controller.signal);
            if (controller.signal.aborted || owner !== botId || older.agentId !== botId ||
                (epoch && older.epoch && older.epoch !== epoch) ||
                older.error || older.gap || older.staleCursor) break;
            entries = [...older.entries, ...entries];
            hasOlder = Boolean(older.hasOlder);
            cursor = older.startCursor;
            pages += 1;
          }

          const posted = new Set<string>();
          let noticesDirty = false;
          for (const [index, { item: prev }] of entries.entries()) {
            if (prev.type !== "plugin" || prev.pluginId !== WATCH_PLUGIN_ID || prev.kind !== WATCH_FORWARD_KIND) continue;
            posted.add(prev.id);
            // A queued notice can arrive immediately after its passive card.
            // Keep the trigger in the host's turn model even in this case.
            const next = entries[index + 1];
            const item = next?.item;
            if (prev.version !== 1 || item?.type !== "tool_call" || !isAgentMessageTool(item) || item.agentMessage?.event !== "message" ||
                item.agentMessage.sender?.id !== botId || item.agentMessage.sender.serverId) continue;
            const card = WatchForwardTimelineDataSchema.safeParse(prev.data).data;
            if (card?.category !== "question" || !card.eventId || !card.agentId || prev.id !== "watch-request:" + card.eventId) continue;
            const notice = parseWatchForwardMessage(item.agentMessage.text);
            if (notice?.category === "question" && notice.eventId === card.eventId &&
                notice.agentId === card.agentId && notice.serverId === card.serverId) {
              const prevPaired = pairedByEvent.get(card.eventId);
              if (!prevPaired || prevPaired.turnId !== next.turnId || prevPaired.callId !== item.callId) {
                pairedByEvent.set(card.eventId, { eventId: card.eventId, turnId: next.turnId, callId: item.callId });
                noticesDirty = true;
              }
            }
          }
          if (noticesDirty) notices.sync([...pairedByEvent.values()]);

          let changed = false;
          let boundaryDirty = false;
          const windowPage = { entries, hasOlder };
          entries.forEach((row, index) => {
            const keys = rowKeys(row.item, botId);
            if (!keys.length) return;
            const inBatch = keys.some((k) => batch.has(k));
            if (index === 0 && hasOlder && !inBatch) return;

            const meta = keys.map((k) => batch.get(k)).find(Boolean);
            const knownCard = meta?.card ?? keys.map((k) => knownCards.get(k)).find(Boolean);
            let card = knownCard;
            if (!card && (inBatch || !keys.every((k) => parsedNoCard.has(k)))) {
              const rawText =
                row.item.type === "user_message"
                  ? row.item.text
                  : row.item.type === "tool_call"
                    ? row.item.agentMessage?.text
                    : undefined;
              const rowMessageId =
                row.item.type === "user_message"
                  ? row.item.clientMessageId ?? row.item.messageId
                  : undefined;
              card = rawText ? options?.resolveNoticeCard?.(rawText, rowMessageId, botId) : undefined;
              if (!card) {
                for (const k of keys) rememberNoCard(k);
              }
            }
            for (const k of keys) rememberCard(k, card);

            const eventId =
              meta?.eventId ??
              (card?.kind === WATCH_FORWARD_KIND &&
              card.data &&
              typeof card.data === "object" &&
              "eventId" in card.data &&
              typeof card.data.eventId === "string"
                ? card.data.eventId
                : undefined);
            const pairedWithPassive = Boolean(eventId && posted.has("watch-request:" + eventId));
            const safe = canReplaceNativeTrigger(windowPage, index) && !pairedWithPassive;

            for (const k of keys) {
              if (batch.has(k) || decisions.size < 4096) {
                const prevDecision = decisions.get(k);
                decisions.set(k, safe);
                if (safe && prevDecision !== true && batch.has(k)) changed = true;
              }
            }

            const domIds = rowDomMessageIds(row);
            for (const k of keys) {
              rememberRowMeta(k, {
                domIds,
                timestamp: row.timestamp,
                pairedWithPassive,
              });
            }
            const primaryDomId = domIds[0];
            if (!primaryDomId) return;
            if (!safe && !pairedWithPassive && card) {
              if (
                upsertBoundaryEntry(primaryDomId, {
                  messageIds: domIds,
                  timestamp: row.timestamp,
                  card,
                })
              ) {
                boundaryDirty = true;
              }
            } else if (boundaryEntries.delete(primaryDomId)) {
              boundaryDirty = true;
            }
          });

          if (boundaryDirty || (!boundarySyncedOnce && boundaryEntries.size > 0)) {
            boundarySyncedOnce = true;
            boundaries.sync([...boundaryEntries.values()], options?.getHostId?.() ?? null);
          }

          // Unloaded history beyond the pagination cap stays native. Bound admission rather
          // than evict visible rows and triggering another read on every registration.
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
        notices.clear();
        boundaries.clear();
        pairedByEvent.clear();
        boundaryEntries.clear();
        knownCards.clear();
        parsedNoCard.clear();
        rowMeta.clear();
        boundarySyncScheduled = false;
        boundarySyncedOnce = false;
        owner = botId;
        pending.clear();
        decisions.clear();
      }
      const key = kind + ":" + id;
      rememberCard(key, card);
      if (decisions.has(key)) {
        const decision = decisions.get(key)!;
        if (!decision && card) {
          const meta = rowMeta.get(key);
          const primaryDomId = meta?.domIds[0];
          if (meta && !meta.pairedWithPassive && primaryDomId) {
            const prev = boundaryEntries.get(primaryDomId);
            if (!prev || prev.card.kind !== card.kind || prev.card.data !== card.data) {
              upsertBoundaryEntry(primaryDomId, {
                messageIds: meta.domIds,
                timestamp: meta.timestamp,
                card,
              });
              scheduleBoundarySync();
            }
          }
        }
        return decision;
      }
      if (pending.has(key) || pending.size + decisions.size >= 4096) return false;
      const data = card?.kind === WATCH_FORWARD_KIND ? card.data : undefined;
      const eventId =
        data && typeof data === "object" && "eventId" in data && typeof data.eventId === "string"
          ? data.eventId
          : undefined;
      pending.set(key, { eventId, card });
      if (!reading) {
        reading = true;
        void Promise.resolve().then(read);
      }
      return false;
    },
    dispose() {
      controller.abort();
      boundarySyncScheduled = false;
      boundarySyncedOnce = false;
      notices.clear();
      boundaries.clear();
      pairedByEvent.clear();
      boundaryEntries.clear();
      knownCards.clear();
      parsedNoCard.clear();
      rowMeta.clear();
      pending.clear();
      decisions.clear();
    },
  };
}
