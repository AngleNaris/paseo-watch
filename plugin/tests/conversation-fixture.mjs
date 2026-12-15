import "./backend-loader.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const { Store } = await import("../server/store.ts");
const { DutyBot } = await import("../server/bot.ts");
const { readConversation } = await import("../server/bot-conversation.ts");
const { WatchSettingsSchema, WATCH_PLUGIN_ID } = await import("../shared/contracts.ts");
const { BOT_ROLE, BOT_TAG } = await import("../server/activity.ts");

// Only native Paseo handles are simulated. Each agent gets a separate timeline
// with its own epoch, cursor space, observer and permission state.
export function conversationFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "watch-continuous-"));
  const path = join(dir, "state.json");
  const store = new Store(path);
  const settings = WatchSettingsSchema.parse({ botModel: "fixture", botModeId: "default" });
  const bot = new DutyBot(store, () => settings);
  t.after(() => { bot.dispose(); store.dispose(); rmSync(dir, { recursive: true, force: true }); });
  const agents = new Map(), sent = [], archived = [];
  const faults = {};
  let tick = Date.parse("2026-12-14T06:00:00Z");
  const active = () => agents.get(store.state.botAgentId);
  const append = (item, source = active()) => {
    const seq = source.rows.length + 1;
    const row = { seqStart: seq, seqEnd: seq, timestamp: new Date(tick += 60000).toISOString(),
      turnId: String(Math.ceil(seq / 2)), item };
    source.rows.push(row);
    return row;
  };
  function create(id, metadata = { [BOT_ROLE]: BOT_TAG }) {
    const agent = { id, metadata, workspaceId: "review-ws", status: "idle", pendingPermissions: [] };
    const rows = [];
    const source = { agent, rows, epoch: "timeline-" + id };
    const ref = {
      id, refresh: async () => ({ agent }),
      archive: async () => { archived.push(id); agent.archivedAt = new Date().toISOString(); },
      send: async (text, opts) => {
        if (faults.reject) throw new Error("transport not connected");
        sent.push({ id, text, opts });
        append({ type: "user_message", text, clientMessageId: opts.messageId, attachments: opts.attachments }, source);
      },
      timeline: {
        append: async item => {
          if (faults.append) throw new Error("restore card failed");
          if (!rows.some(row => row.item.id === item.id))
            append({ ...item, type: "plugin", pluginId: WATCH_PLUGIN_ID }, source);
        },
        refetch: async ({ cursor, limit }) => {
          const entries = rows.filter(row => !cursor || row.seqStart < cursor.seq);
          const page = entries.slice(-limit);
          return { agentId: id, epoch: source.epoch, entries: page, hasOlder: entries.length > limit,
            startCursor: page.length ? { seq: page[0].seqStart, epoch: source.epoch } : null };
        },
      },
    };
    agents.set(id, Object.assign(source, { ref }));
    return ref;
  }
  const api = {
    agents: { ref: id => agents.get(id).ref },
    workspaces: { ref: () => ({ agents: { create: async input => {
      const ref = agents.get(input.agentId)?.ref ?? create(input.agentId, input.metadata);
      await faults.creating?.();
      return ref;
    } } }) },
  };
  create("review-bot");
  store.botStatus(settings, { botAgentId: "review-bot", botWorkspaceId: "review-ws", sessionConfig: store.config(settings) });
  const pair = (question, answer) => {
    append({ type: "user_message", text: question });
    append({ type: "assistant_message", text: answer });
  };
  const populate = (count, topic) => {
    for (let i = 1; i <= count; i++) {
      if (i === 3 || i === count - 3) append({ type: "compaction", status: "completed" });
      pair(topic + " · 第 " + i + " 轮观测", "观测记录 " + i + " 已核对，时间与星图一致。");
    }
  };
  const rotate = (manual = true) => bot.trimHistory(api, store.state.botAgentId, manual);
  const read = before => readConversation(store, api, before);
  const send = (text, conversationId = "review-bot") => bot.sendConversation(api, { conversationId, text, images: [], files: [] });
  const receipt = () => append({ type: "plugin", id: "dispatch-" + tick, pluginId: WATCH_PLUGIN_ID,
    kind: "watch-receipt", version: 1, data: { tool: "watch_dispatch_new_agent", status: "ok", phase: "completed",
      agentTitle: "观测路线核对", message: "星图与路线已核对。", rawText: "星图与路线已核对。" } });
  return { store, bot, api, settings, agents, sent, archived, faults, active, path, create,
    append, pair, populate, receipt, rotate, read, send,
    async reload(before) {
      const copy = new Store(path);
      try { return await readConversation(copy, api, before); }
      finally { copy.dispose(); }
    },
  };
}
