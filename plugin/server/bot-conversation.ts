import { createHash } from "node:crypto";
import type { RpcOutput } from "@getpaseo/plugin";
import { CHAT_PAGE, type ConversationMessage, type readConversationRpc } from "../shared/conversation";
import { WATCH_PLUGIN_ID } from "../shared/contracts";
import { decodeWatchQuote } from "../shared/quote";
import {
  isAgentMessageTool, parseWatchForwardMessage, parseWatchHandoffMessage, parseWatchPatrolMessage, parseWatchReceiptMessage,
  WATCH_DISPATCH_STATUS_KIND, WATCH_FORWARD_KIND, WATCH_HANDOFF_KIND, WATCH_MEMORY_NOTICE_KIND,
  WATCH_PATROL_KIND, WATCH_RECEIPT_KIND,
} from "../shared/timelineCards";
import { checkedPage, hasRecoveryMaterial, readDisplaySegment, sensitiveHistory, trustedSource } from "./bot-history";
import { BOT_ROLE, BOT_TAG } from "./activity";
import { guardedRead } from "./network";
import { decodeProjectReply, timelineMessageId } from "./project-thread";
import type { PaseoAgentHandle, PaseoApi } from "./paseo-types";
import type { Store } from "./store";

type Row = Awaited<ReturnType<PaseoAgentHandle["timeline"]["refetch"]>>["entries"][number];
type Anchor = { conversationId: string; botId: string; epoch: string; before: number };
const issued = new WeakMap<Store, Map<string, Anchor>>();
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

function issue(store: Store, point: Anchor) {
  const key = hash(JSON.stringify(point));
  const cache = issued.get(store) ?? new Map<string, Anchor>();
  cache.set(key, point);
  if (cache.size > 2048) cache.delete(cache.keys().next().value!);
  issued.set(store, cache);
  return key;
}

const cards = new Set([WATCH_DISPATCH_STATUS_KIND, WATCH_FORWARD_KIND, WATCH_HANDOFF_KIND,
  WATCH_MEMORY_NOTICE_KIND, WATCH_PATROL_KIND, WATCH_RECEIPT_KIND]);

function notice(text: string) {
  const forward = parseWatchForwardMessage(text);
  if (forward) return { kind: WATCH_FORWARD_KIND, data: forward };
  const receipt = parseWatchReceiptMessage(text);
  if (receipt) return { kind: WATCH_RECEIPT_KIND, data: receipt };
  const handoff = parseWatchHandoffMessage(text);
  if (handoff) return { kind: WATCH_HANDOFF_KIND, data: handoff };
  const patrol = parseWatchPatrolMessage(text);
  if (patrol) return { kind: WATCH_PATROL_KIND, data: patrol };
}

// Keep the dedicated conversation and the native timeline at one actionable
// card per request when the original notice had to stay a native trigger.
function noticeCard(store: Store, botId: string, base: Omit<ConversationMessage, "role" | "text">, text: string): ConversationMessage | undefined {
  const card = notice(text);
  if (!card) return;
  const eventId = card.kind === WATCH_FORWARD_KIND && "eventId" in card.data ? card.data.eventId : undefined;
  if (eventId && store.state.events.some(e => e.id === eventId && e.passiveCardBotId === botId)) return;
  return { ...base, role: "card", text: "", card };
}

// Only project the source timeline. Prompt material, tools and restoration
// cards never become conversation entries, even on a second rotation.
function display(store: Store, botId: string, epoch: string, row: Row): ConversationMessage | undefined {
  const { item, seqStart: seq } = row;
  const sourceMessageId = timelineMessageId(botId, row);
  const base = { id: hash(JSON.stringify([botId, epoch, seq])), sourceBotId: botId,
    sourceMessageId, seq, at: row.timestamp, turnId: row.turnId ?? undefined };
  let card: ConversationMessage["card"];
  if (item.type === "plugin" && item.pluginId === WATCH_PLUGIN_ID && item.version === 1 && cards.has(item.kind))
    card = { kind: item.kind, data: item.data };
  if (item.type === "tool_call" && isAgentMessageTool(item) && item.agentMessage?.event === "message" &&
      item.agentMessage.sender?.id === botId && !store.hostId(item.agentMessage.sender.serverId))
    return noticeCard(store, botId, base, item.agentMessage.text);
  if (card) return { ...base, role: "card", text: "", card };
  if (item.type === "error") return { ...base, role: "system", text: "本回合执行失败，请查看原会话。" };
  if (item.type !== "user_message" && item.type !== "assistant_message") return;
  let text = item.text;
  let quote: string | undefined;
  if (item.type === "user_message") {
    const indexed = store.state.botMessageIndex.find(m => m.watchBotId === botId && m.messageId === sourceMessageId);
    if (indexed?.watchEnvelope === "notice" && !indexed.watchPending) {
      return noticeCard(store, botId, base, text);
    }
    if (sourceMessageId && store.verifyReply(botId, sourceMessageId, text)) {
      const decoded = decodeWatchQuote(text);
      quote = decoded?.quoteRef.snippet;
      text = decoded?.replyText ?? decodeProjectReply(text)?.text ?? text;
    }
    if (/^(星台|值班台)上下文（数据）\r?\n/.test(text))
      text = text.split(/\r?\n\r?\n用户本次指令\r?\n/).slice(1).join("\n\n用户本次指令\n");
  }
  if (hasRecoveryMaterial(text)) return;
  const attachments = "attachments" in item && Array.isArray(item.attachments)
    ? item.attachments.map((a: unknown) => {
        if (!a || typeof a !== "object") return "附件";
        const label = "fileName" in a ? a.fileName : "title" in a ? a.title : undefined;
        return typeof label === "string" ? label.split(/[\\/]/).at(-1)!.slice(0, 160) : "附件";
      }) : undefined;
  if (item.type === "user_message" && !quote && !attachments?.length && text === item.text && text.includes("[处理事件：")) {
    const handoff = parseWatchHandoffMessage(text);
    if (handoff?.body && handoff.eventId) return { ...base, role: "card", text: "", card: { kind: WATCH_HANDOFF_KIND, data: handoff } };
  }
  if (!text.trim() && !attachments?.length) return;
  return { ...base, role: item.type === "user_message" ? "user" : "assistant",
    text, quote: quote && sensitiveHistory(quote) ? "[敏感内容已省略]" : quote, attachments };
}

export async function readConversation(store: Store, paseo: PaseoApi, before?: string): Promise<RpcOutput<typeof readConversationRpc>> {
  const chain = store.conversation();
  const point = before ? issued.get(store)?.get(before) : undefined;
  if (!chain || (before && point?.conversationId !== chain.id)) throw new Error("对话分页已失效");
  const { activeBotId: id, segments } = chain;
  const ref = paseo.agents.ref(id);
  const snap = (await guardedRead(paseo, "chat:source:" + id, () => ref.refresh(), 2000))?.agent;
  if (!snap || snap.id !== id || snap.background || snap.archivedAt || snap.metadata?.[BOT_ROLE] !== BOT_TAG ||
      !snap.workspaceId || snap.workspaceId !== store.state.botWorkspaceId) throw new Error("观星 Bot 不可用");
  const tail = await guardedRead(paseo, "chat:tail:" + id, () =>
    ref.timeline.refetch({ direction: "tail", projection: "projected", limit: CHAT_PAGE }), 3000);
  if (!tail.epoch || tail.agentId !== id || tail.error || tail.gap || tail.staleCursor ||
      (tail.entries.length ? !checkedPage(tail, id, null) : tail.hasOlder)) throw new Error("对话时间线不可用");
  const epoch = hash(tail.epoch);
  let live = !point || point.botId === id;
  if (live && point && point.epoch !== epoch) throw new Error("对话版本已变化");
  let end = point?.before;
  let segment = segments.length - 1;
  if (point && !live) {
    segment = segments.findLastIndex(r => r.botId === point.botId && r.epochHash === point.epoch && r.from < point.before);
    if (segment < 0) throw new Error("历史位置失效");
  }
  const entries: ConversationMessage[] = [];
  const receipts = new Set<string>();
  const tails = new Map<string, typeof tail>();
  let older: string | undefined;
  let partial = false;
  // Even a page of pure tool updates must advance its cursor. Do not do
  // unbounded work trying to find one more human-readable row.
  for (let pass = 0; pass < 5 && (live || segment >= 0); pass++) {
    const range = live ? undefined : segments[segment];
    const source = range?.botId ?? id;
    const version = range?.epochHash ?? epoch;
    let rows: Row[], hasMore = false;
    if (!range) {
      const cursor = end === undefined ? null : { epoch: tail.epoch, seq: end };
      const page = cursor ? await guardedRead(paseo, "chat:before:" + id + ":" + epoch + ":" + end,
        () => ref.timeline.refetch({ direction: "before", cursor, projection: "projected", limit: CHAT_PAGE }), 3000) : tail;
      if (cursor && !checkedPage(page, id, cursor)) throw new Error("对话游标已失效");
      rows = page.entries;
      hasMore = page.hasOlder;
    } else {
      try {
        let snapshot = tails.get(source);
        if (!snapshot) {
          if (!await trustedSource(store, paseo, source)) throw new Error("历史来源失效");
          const latest = await guardedRead(paseo, "chat:version:" + source,
            () => paseo.agents.ref(source).timeline.refetch({ direction: "tail", limit: CHAT_PAGE, projection: "projected" }), 2000);
          if (!checkedPage(latest, source, null)) throw new Error("旧会话不可读");
          snapshot = latest;
          tails.set(source, latest);
        }
        rows = (await readDisplaySegment(paseo, range, snapshot, segments[segment + 1])).filter(r => end === undefined || r.seqStart < end);
      } catch {
        partial = true;
        older = undefined;
        break;
      }
    }
    let i = rows.length - 1;
    for (; i >= 0 && entries.length < CHAT_PAGE; i--) {
      const entry = display(store, source, version, rows[i]);
      if (entry?.card?.kind === WATCH_RECEIPT_KIND && entry.sourceMessageId?.startsWith("watch-receipt:")) {
        if (receipts.has(entry.sourceMessageId)) continue;
        receipts.add(entry.sourceMessageId);
      }
      if (entry) entries.push(entry);
    }
    if (i >= 0 || hasMore) {
      end = rows[i + 1].seqStart;
      older = issue(store, { conversationId: chain.id, botId: source, epoch: version, before: end });
    } else {
      if (live) live = false;
      else segment--;
      end = undefined;
      const next = segments[segment];
      older = next ? issue(store, { conversationId: chain.id, botId: next.botId,
        epoch: next.epochHash, before: next.through + 1 }) : undefined;
    }
    if (entries.length === CHAT_PAGE) break;
  }
  if (store.state.botAgentId !== id || store.conversation()?.id !== chain.id) throw new Error("观星 Bot 已轮换");
  return { conversationId: chain.id, revision: chain.revision, botAgentId: id, epoch, entries: entries.reverse(),
    older, partial, legacySummaries: !!chain.legacySummaries, running: !!snap.activeTurn || snap.status === "running", pendingPermissions: !!snap.pendingPermissions?.length };
}
