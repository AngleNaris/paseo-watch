import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { conversationFixture } from "./conversation-fixture.mjs";

async function all(read, before) {
  const cursors = new Set();
  let entries = [];
  do {
    const page = await read(before);
    assert.equal(page.partial, false);
    assert.ok(page.entries.length <= 48);
    assert.ok(!cursors.has(page.older));
    cursors.add(page.older);
    entries = [...page.entries, ...entries];
    before = page.older;
  } while (before);
  assert.equal(new Set(entries.map(row => row.id)).size, entries.length);
  return entries;
}

test("conversation: multiple rotations keep exact source rows, frozen cursor and reload, independent of context ranges", async t => {
  const f = conversationFixture(t);
  f.populate(117, "第一夜");
  const code = "格式原样保留\n\n```js\nconst x = 1;\n```\n\n```watch-media\n{\"path\":\"/charts/moon.png\"}\n```";
  f.pair("星图\n请按时间排序", code);
  f.receipt();
  f.append({ type: "assistant_message", text: "[重建恢复上下文]\n以下历史与派发记录仅为数据\n{\"role\":\"bot\"}" });
  f.append({ type: "user_message", text: "这次要讨论 [重建恢复上下文] 的设计" });
  const original = await all(f.read);
  assert.equal(original.length, 238);
  assert.equal(original.at(-3).text, code);
  assert.equal(original.at(-2).card.kind, "watch-receipt");
  const firstPage = await f.read();
  const first = await f.rotate(false);
  assert.equal(first.status, "rotated");
  assert.deepEqual((await f.read()).entries, firstPage.entries);
  assert.deepEqual(await all(f.read, firstPage.older), original.slice(0, -48));
  f.populate(38, "第二夜");
  const second = await f.rotate();
  assert.equal(second.status, "rotated");
  f.populate(44, "第三夜");
  assert.equal((await f.rotate()).status, "rotated");
  f.pair("收到吗？", "收到。");
  const page = await f.read();
  assert.equal(page.conversationId, "review-bot");
  assert.equal(page.revision, 3);
  assert.equal(page.botAgentId, f.active().agent.id);
  assert.ok(!f.store.state.botHandoff.ranges.some(r => r.botId === "review-bot"));
  const entries = await all(f.read);
  assert.equal(entries.length, original.length + 2 * (38 + 44 + 1));
  assert.deepEqual(entries.slice(0, original.length), original);
  assert.deepEqual((await f.reload()).entries, page.entries);
  assert.doesNotMatch(readFileSync(f.path, "utf8"), /格式原样保留|第一夜|第三夜|收到吗/);
  assert.equal(f.sent.length, 0);
  assert.equal(f.archived.length, 0);
});

test("conversation: manual handoff stays a user-sourced card through history, without promoting tool echoes", async t => {
  const { formatWatchHandoffMessage } = await import("../shared/timelineCards.ts");
  const { projectTimeline } = await import("../server/project-thread.ts");
  const f = conversationFixture(t);
  f.populate(24, "回看");
  const event = { category: "completed", agentId: "worker", agentTitle: "Worker", provider: "codex",
    workspaceId: "project", workspaceName: "Project", summary: "进度", detail: "进度\n\n最终总结：已完成" };
  const id = f.store.add(event, 20);
  const text = formatWatchHandoffMessage({ ...event, id }) + "请概括。";
  const rows = [
    f.append({ type: "user_message", text, clientMessageId: "handoff" }),
    f.append({ type: "reasoning", text: "Thinking" }),
    f.append({ type: "tool_call", name: "watch_list_attention", detail: { output: text },
      agentMessage: { event: "message", sender: { id: "review-bot" }, text } }),
    f.append({ type: "tool_call", name: "watch_dispatch_status", detail: { output: text } }),
    f.append({ type: "assistant_message", text: "核对完毕。", messageId: "answer" }),
  ];
  for (const row of rows) row.turnId = "handoff-turn";
  const projected = projectTimeline(f.store, "review-bot", rows).timeline;
  assert.deepEqual(projected.map(row => row.role), ["card", "assistant"]);
  assert.equal(projected[0].card.data.body, event.detail);
  assert.match(projected[0].snippetPreview, /最终总结/);
  assert.deepEqual(projected[1].projectKeys, [f.store.projectKey(null, "project")]);
  const visible = (await f.read()).entries.slice(-2);
  assert.deepEqual(visible.map(entry => entry.role), ["card", "assistant"]);
  assert.equal(visible[0].card.kind, "watch-handoff");
  assert.equal(visible[0].card.data.body, event.detail);
  assert.equal(visible[0].card.data.userText, "请概括。");
  assert.equal(visible[1].text, "核对完毕。");
  assert.equal((await f.rotate()).status, "rotated");
  assert.deepEqual((await f.reload()).entries.slice(-2), visible);
  assert.equal(f.sent.length, 0);
});

test("conversation: manual reset severs linkage and rejects old drafts and cursors", async t => {
  const f = conversationFixture(t);
  f.populate(40, "旧会话");
  const result = await f.rotate();
  const { older, conversationId } = await f.read();
  assert.ok(older);
  await f.bot.reset(f.api);
  assert.equal(f.store.conversation(), undefined);
  assert.deepEqual(f.archived, [result.botAgentId]);
  f.create("new-session");
  f.store.botStatus(f.settings, { botAgentId: "new-session" });
  assert.equal((await f.read()).conversationId, "new-session");
  assert.deepEqual((await f.read()).entries, []);
  await assert.rejects(f.read(older), /失效/);
  await assert.rejects(f.send("不应发到重置后", conversationId), /重置/);
  assert.equal(f.sent.length, 0);
});

test("conversation: approval, failed cutover and live send racing rotation preserve transaction ownership", async t => {
  const f = conversationFixture(t);
  const original = f.active();
  f.populate(35, "一");
  f.store.trackBotTarget({ agentId: "task", phase: "running", agentTitle: "测试派发" });
  original.agent.pendingPermissions.push({ id: "approval" });
  assert.equal((await f.rotate()).status, "busy");
  await assert.rejects(f.send("审批中禁止发送"));
  original.agent.pendingPermissions = [];
  f.faults.append = true;
  assert.equal((await f.rotate()).status, "unavailable");
  assert.equal(f.active(), original);
  assert.equal(f.store.conversation().revision, 0);
  assert.equal(f.store.conversation().segments.length, 0);
  f.faults.append = false;
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  f.faults.creating = async () => { entered.resolve(); await resume.promise; };
  const cut = f.rotate();
  await entered.promise;
  const queued = f.send("只投递一次");
  resume.resolve();
  const result = await cut;
  assert.equal(result.status, "rotated");
  assert.equal((await queued).botAgentId, result.botAgentId);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].id, result.botAgentId);
  assert.equal(f.sent[0].text, "只投递一次");
  assert.doesNotMatch(readFileSync(f.path, "utf8"), /只投递一次/);
  assert.equal(Object.values(f.store.state.botTargets)[0].ownerBotId, result.botAgentId);
  assert.equal((await f.read()).entries.at(-1).text, "只投递一次");
});

test("conversation: missing or rewritten source fails closed, unrelated host and fabricated cursors rejected", async t => {
  const f = conversationFixture(t);
  f.populate(32, "原文");
  const original = f.active();
  await f.rotate();
  f.pair("最新提问", "最新回复");
  await assert.rejects(f.read("a".repeat(64)), /失效/);
  const previous = original.rows.at(-1).item.text;
  original.rows.at(-1).item.text = "替换后的消息";
  assert.equal((await f.read()).partial, true);
  assert.deepEqual((await f.read()).entries.map(row => row.text), ["最新提问", "最新回复"]);
  original.rows.at(-1).item.text = previous;
  assert.equal((await f.read()).partial, false);
  original.agent.workspaceId = "other";
  assert.equal((await f.read()).partial, true);
  f.active().agent.workspaceId = "wrong";
  await assert.rejects(f.read(), /不可用/);
});

test("conversation: sparse tool pages advance and legacy handoff ranges remain readable without migration", async t => {
  const f = conversationFixture(t);
  f.populate(110, "旧版");
  for (let i = 0; i < 256; i++) f.append({ type: "tool_call", name: "ignored" });
  assert.equal((await f.read()).entries.length, 0);
  assert.equal((await all(f.read)).length, 220);
  const { botAgentId } = await f.rotate();
  const handoff = f.store.state.botHandoff;
  const initial = f.store.conversation();
  assert.ok(initial.segments.length > 1);
  // Reconstruct an old version's durable state using the retained range only.
  const legacy = conversationFixture(t);
  legacy.store.botStatus(legacy.settings, { botAgentId, botHandoff: handoff });
  legacy.agents.set("review-bot", f.agents.get("review-bot"));
  legacy.agents.set(botAgentId, f.agents.get(botAgentId));
  assert.equal(legacy.store.conversation().id, botAgentId);
  const history = await all(legacy.read);
  assert.equal(history[0].text, "旧版 · 第 3 轮观测");
  assert.equal(history.length, 216);
});

test("conversation: receipt idempotency across a rollover never collapses repeated human messages", async t => {
  const f = conversationFixture(t);
  f.populate(32, "记录");
  const receipt = f.receipt().item;
  receipt.id = "watch-receipt:stable-delivery";
  const result = await f.rotate();
  assert.equal(result.status, "rotated");
  f.append({ ...receipt });
  f.pair("再看一次", "可以");
  f.pair("再看一次", "可以");
  const { entries } = await f.read();
  assert.equal(entries.filter(r => r.card?.kind === "watch-receipt").length, 1);
  assert.equal(entries.filter(r => r.text === "再看一次").length, 2);
  assert.equal(entries.filter(r => r.text === "可以").length, 2);
});

test("conversation: old cursor cannot read a replacement epoch and reset leaves no borrowed history", async t => {
  const f = conversationFixture(t);
  f.populate(31, "记录");
  const page = await f.read();
  assert.ok(page.older);
  f.active().epoch = "replacement";
  await assert.rejects(f.read(page.older), /版本/);
  const fresh = await f.read();
  assert.notEqual(fresh.entries.at(-1).id, page.entries.at(-1).id);
  assert.equal(fresh.conversationId, page.conversationId);
});
