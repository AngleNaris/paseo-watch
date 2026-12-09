import "./backend-loader.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { Store } = await import("../server/store.ts");
const { Monitor, replyAttention } = await import("../server/monitor.ts");
const { Actions } = await import("../server/actions.ts");
const { RemoteHostWatcher } = await import("../server/remote-hosts.ts");
const { DutyBot } = await import("../server/bot.ts");
const { permissionAttention } = await import("../server/questions.ts");
const { WatchSettingsSchema, WatchEventItemSchema, replyAgentRpc } = await import("../shared/contracts.ts");
const { extractQuestions, isQuestionRequest, mapQuestionAnswers } = await import("../shared/questions.ts");

const question = (id = "q", extra = {}) => ({ id, provider: "codex", kind: "question", name: "request_user_input_async", title: "Question",
  input: { questions: [{ id: "0", header: "Question 1", question: "选择发布渠道？", options: [{ label: "测试渠道", description: "先验证手机" }, { label: "正式渠道" }] }] }, ...extra });
const source = { agentId: "a", agentTitle: "目标", provider: "codex", workspaceId: "ws", workspaceName: "项目", serverId: null };

function fixture(t, remote = false, settingsInput = {}) {
  const dir = mkdtempSync(join(tmpdir(), "watch-questions-"));
  const settings = WatchSettingsSchema.parse({ autoForwardToBot: true, ...settingsInput });
  const store = new Store(join(dir, "state.json")); store.rememberSelf("self");
  const sid = remote ? "remote" : null, forwards = [], sent = [], responses = [], notices = [], hooks = new Map();
  const a = { id: "a", title: "目标", provider: "codex", workspaceId: "ws", labels: {}, metadata: {}, status: "running",
    activeTurn: { turnId: "t1" }, pendingPermissions: [question()], requiresAttention: true, updatedAt: "2026-12-06T00:00:00Z" };
  const botAgent = { ...a, id: "bot", status: "idle", pendingPermissions: [], activeTurn: null, metadata: { "paseoWatch.role": "duty-bot" } };
  store.botStatus(settings, { botAgentId: "bot", botWorkspaceId: "bot-ws" });
  const monitor = new Monitor(store, () => settings, async (_, p) => forwards.push(p));
  const watcher = new RemoteHostWatcher(store, () => settings, async (_, p) => forwards.push(p));
  const actions = new Actions(store, monitor, watcher, () => settings);
  const bot = new DutyBot(store, () => settings, monitor, actions, watcher);
  const server = { addHook(name, fn) { hooks.set(name, [...(hooks.get(name) ?? []), fn]); } };
  const emit = async (name, payload) => { for (const fn of hooks.get(name) ?? []) await fn(payload, { paseo: local }); };
  monitor.register(server, () => Promise.resolve()); bot.register(server, () => {});
  let listener, releaseCount = 0, rejectWrite = false, onReady = () => {};
  const api = records => ({ hosts: { list: async () => ({ self: { serverId: "self", label: "本机" }, hosts: remote ? [{ serverId: sid, label: "远程", enabled: true, status: "online" }] : [] }) },
    workspaces: { list: async () => ({ entries: [] }), ref: () => ({ refresh: async () => null }) },
    agents: { list: async () => ({ entries: records.map(agent => ({ agent })), pageInfo: { hasMore: false } }), ref: id => ({
      id, get pendingPermissions() { return id === "bot" ? [] : a.pendingPermissions; },
      refresh: async () => ({ agent: id === "bot" ? botAgent : a }),
      send: async text => { (id === "bot" ? notices : sent).push(text); },
      respondToPermission: async input => {
        if (rejectWrite) throw Error("模拟提交失败");
        responses.push(input); a.pendingPermissions = a.pendingPermissions.filter(p => p.id !== input.requestId);
        if (remote) listener({ event: { type: "permission_resolved", requestId: input.requestId, resolution: input.response } });
        else await emit("agent.permission.after", { agent: a, requestId: input.requestId, resolution: input.response });
      },
      timeline: { refetch: async () => ({ entries: [] }), append: async () => {}, subscribe(fn) { listener = fn;
        return { ready: Promise.resolve().then(() => onReady()), release: async () => { releaseCount++; } }; } },
    }) }, dispose: async () => {} });
  const local = api(remote ? [] : [a]), destination = remote ? api([a]) : local;
  local.hosts.client = async () => destination;
  t.after(() => { bot.dispose(); watcher.dispose(); store.dispose(); rmSync(dir, { recursive: true, force: true }); });
  const add = (request = a.pendingPermissions[0], legacy = false) => store.add({ ...source, serverId: sid,
    ...(legacy ? { category: "permission", summary: "Question", permission: { requestId: request.id, kind: request.kind, resolved: false } } : permissionAttention(request)) }, 120);
  const scan = () => remote ? watcher.syncAll(local) : monitor.reconcile(local);
  const runBot = async input => {
    let tools;
    for (const fn of hooks.get("agent.open.before")) tools = await fn({ request: { agentId: "bot", metadata: botAgent.metadata, labels: {}, tools: [], appendSystemPrompt: [] } }, { paseo: local });
    const tool = tools.tools.find(t => t.name === "watch_reply_agent");
    return tool.execute(tool.input.parse(input), { paseo: local, agent: botAgent, signal: new AbortController().signal });
  };
  return { a, store, sid, settings, monitor, watcher, actions, bot, local, forwards, sent, responses, notices, add, scan, emit, runBot,
    releases: () => releaseCount, fail: value => { rejectWrite = value; }, onReady: fn => { onReady = fn; } };
}

test("async question input, IDs, headers, options and descriptions survive schema and timeline extraction", () => {
  const attention = permissionAttention(question());
  assert.equal(attention.category, "question"); assert.equal(attention.summary, "选择发布渠道？");
  assert.match(attention.detail, /Question 1\n选择发布渠道？/); assert.match(attention.detail, /测试渠道 — 先验证手机/);
  assert.notEqual(attention.detail, "Question"); assert.equal(attention.permission.requestId, "q");
  const event = WatchEventItemSchema.parse({ ...source, ...attention, id: "e", seq: 1, createdAt: "now", handled: false });
  assert.deepEqual(event.permission.questions, extractQuestions(question()));
  assert.match(replyAttention([{ item: { ...question(), type: "tool_call" } }]).detail, /选择发布渠道/);
  assert.match(replyAttention([{ item: { type: "tool_call", name: "request_user_input_async", detail: { type: "plain_text", text: "真实问题\n测试渠道" } } }]).detail, /真实问题/);
});

test("question identification never promotes command/file permissions just because input contains questions", () => {
  assert.equal(isQuestionRequest(question("q", { kind: undefined })), true);
  assert.equal(isQuestionRequest({ input: question().input }), true);
  for (const request of [question("p", { kind: "tool", name: "exec_command" }), question("p", { detail: { type: "shell_command" } }),
    question("p", { kind: "tool", name: "request_user_input_async", detail: { type: "file_change" } })]) {
    assert.equal(isQuestionRequest(request), false); assert.equal(permissionAttention(request).category, "permission");
  }
});

test("multi-question answers require every ID; unique headers and single free text map to actual IDs", () => {
  const qs = extractQuestions(question());
  assert.deepEqual(mapQuestionAnswers(qs, { "Question 1": "测试渠道" }), { "0": "测试渠道" });
  assert.deepEqual(mapQuestionAnswers(qs, undefined, "自定义答复"), { "0": "自定义答复" });
  const multiple = [...qs, { ...qs[0], id: "destination", header: "目标" }];
  assert.throws(() => mapQuestionAnswers(multiple, { "0": "A" }), /请回答/);
  assert.throws(() => mapQuestionAnswers(multiple, undefined, "不能广播给所有题"), /请回答/);
  assert.deepEqual(mapQuestionAnswers(multiple, { "0": "A", destination: "B" }), { "0": "A", destination: "B" });
  assert.throws(() => mapQuestionAnswers(qs, { "0": "A", extra: "B" }), /不匹配/);
});

for (const remote of [false, true]) {
  const where = remote ? "remote" : "local";
  test(`${where}: scan upgrades legacy Question cards, forwards real structured questions, retains running async cards`, async t => {
    const f = fixture(t, remote), id = f.add(undefined, true);
    await f.scan(); const event = f.store.state.events.find(e => e.id === id);
    assert.equal(event.category, "question"); assert.equal(event.handled, false); assert.match(event.detail, /测试渠道/);
    assert.equal(f.store.state.events.filter(e => e.permission?.requestId === "q").length, 1);
    assert.equal(f.forwards.length, 1); assert.equal(f.forwards[0].permission.questions[0].id, "0");
    assert.match(f.forwards[0].detail, /选择发布渠道/);
    assert.equal(f.store.counts().permission, 0);
    if (!remote) await f.emit("agent.turn.before", { agent: f.a, turnId: "t2" });
    assert.equal(f.store.state.events.find(e => e.id === id).handled, false);
    f.a.pendingPermissions = []; await f.scan();
    assert.equal(f.store.state.events.find(e => e.id === id).handled, true);
  });
  test(`${where}: UI reply RPC sends exact answers and archives after daemon receipt`, async t => {
    const f = fixture(t, remote), id = f.add();
    const input = replyAgentRpc.input.parse({ agentId: "a", eventId: id, questionRequestId: "q", answers: { "0": "测试渠道" }, message: "" });
    const result = await f.actions.reply(f.local, input);
    assert.deepEqual(f.responses, [{ requestId: "q", response: { behavior: "allow", updatedInput: { answers: { "0": "测试渠道" } } } }]);
    assert.equal(result.handled, true); assert.equal(result.permission.resolved, true); assert.deepEqual(f.sent, []);
    assert.equal(f.store.activeAlertRefs().length, 0); if (remote) assert.equal(f.releases(), 1);
  });
  test(`${where}: multiple answers resolve only the chosen question alongside a dangerous pending tool`, async t => {
    const f = fixture(t, remote), q = question();
    q.input.questions.push({ id: "target", header: "目标", question: "保存在哪里？", options: [] });
    const tool = question("danger", { name: "exec_command", kind: "tool", detail: { type: "shell_command" } });
    f.a.pendingPermissions = [q, tool]; const id = f.add(q), permissionId = f.add(tool);
    const result = await f.actions.reply(f.local, { agentId: "a", eventId: id, message: "", answers: { "Question 1": "测试渠道", target: "记录目录" } }, "bot");
    assert.equal(result.handled, true);
    assert.deepEqual(f.responses, [{ requestId: "q", response: { behavior: "allow", updatedInput: { answers: { "0": "测试渠道", target: "记录目录" } } } }]);
    assert.equal(f.store.state.events.find(e => e.id === permissionId).handled, false);
    assert.deepEqual(f.a.pendingPermissions.map(p => p.id), ["danger"]);
  });
  test(`${where}: Bot explicitly answers question while permission approval stays proposal-only`, async t => {
    const f = fixture(t, remote), id = f.add();
    assert.equal("botCanResolvePermissions" in f.settings, false);
    const result = await f.runBot({ eventId: id, message: "测试渠道" });
    assert.equal(result.isError, false, result.text); assert.match(result.text, /已回答/);
    assert.equal(f.responses.length, 1); assert.deepEqual(f.sent, []); assert.equal(f.store.state.events[0].handled, true);
  });
  test(`${where}: explicit questionRequestId cannot approve a tool or an impersonating command`, async t => {
    const f = fixture(t, remote);
    for (const request of [question("p", { name: "exec_command", kind: "tool" }),
      question("p", { kind: "tool", detail: { type: "shell_command" } })]) {
      f.a.pendingPermissions = [request];
      const result = await f.runBot({ agentId: "a", serverId: f.sid, questionRequestId: "p", message: "允许" });
      assert.equal(result.isError, true); assert.match(result.text, /不是提问/);
    }
    assert.deepEqual(f.responses, []); assert.deepEqual(f.sent, []);
  });
  test(`${where}: failed write preserves card; missing answers and stale requests send nothing`, async t => {
    const f = fixture(t, remote), id = f.add(); f.fail(true);
    await assert.rejects(f.actions.reply(f.local, { agentId: "a", eventId: id, message: "答案" }), /模拟提交失败/);
    assert.equal(f.store.state.events[0].handled, false); f.fail(false);
    await assert.rejects(f.actions.reply(f.local, { agentId: "a", eventId: id, message: "" }), /请回答/);
    f.a.pendingPermissions = [];
    await assert.rejects(f.actions.reply(f.local, { agentId: "a", eventId: id, message: "答案" }), /已回答或已失效/);
    assert.deepEqual(f.responses, []); assert.deepEqual(f.sent, []);
  });
}

test("local permission hook classifies question independently of permission notification setting", async t => {
  const f = fixture(t, false, { notifyOnPermission: false });
  await f.emit("agent.permission.before", { agent: f.a, request: question() });
  assert.equal(f.store.state.events[0].category, "question"); assert.match(f.store.state.events[0].detail, /测试渠道/);
});

test("answered async tool transcripts cannot resurrect question cards; a new assistant question still counts", () => {
  const item = { type: "tool_call", name: "request_user_input_async", status: "completed",
    detail: { type: "plain_text", text: "渠道选择好了，请继续？" } };
  assert.equal(replyAttention([{ item }]).category, "completed");
  assert.equal(replyAttention([{ item }, { item: { type: "assistant_message", text: "还有别的问题吗？" } }]).category, "question");
});

test("remote request changed while subscribing cannot become a permission write", async t => {
  const f = fixture(t, true), id = f.add();
  f.onReady(() => { f.a.pendingPermissions = [question("q", { kind: "tool", name: "exec_command" })]; });
  await assert.rejects(f.actions.reply(f.local, { agentId: "a", eventId: id, message: "答案" }), /已变更/);
  assert.deepEqual(f.responses, []); assert.equal(f.releases(), 1); assert.equal(f.store.state.events[0].handled, false);
});

test("automatic and tracked Bot forwards carry questions and request ID in the actual notice", async t => {
  const f = fixture(t), id = f.add(), event = f.store.state.events[0];
  await f.bot.forwardReplyToBot(f.local, { ...event, eventId: id, hostLabel: "本机", serverId: null, forwardKey: "auto-q", automatic: true });
  assert.match(f.notices[0], /选择发布渠道/); assert.match(f.notices[0], /测试渠道/); assert.match(f.notices[0], /questionRequestId/);
  f.a.pendingPermissions = [question("q2")];
  const secondId = f.add(), second = f.store.state.events[0];
  const target = f.store.trackBotTarget({ agentId: "a", agentTitle: "目标" });
  await f.bot.forwardReplyToBot(f.local, { ...second, eventId: secondId, hostLabel: "本机", serverId: null,
    forwardKey: "callback-q", dispatchId: target.dispatchId });
  assert.match(f.notices[1], /提问请求ID：q2/); assert.match(f.notices[1], /选择发布渠道/);
  assert.equal(f.store.state.events[0].handled, false);
});
