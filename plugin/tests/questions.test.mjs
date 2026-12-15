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
const { extractQuestions, isQuestionRequest, mapQuestionAnswers, questionSubmissionError } = await import("../shared/questions.ts");

const question = (id = "q", extra = {}) => ({ id, provider: "codex", kind: "question", name: "request_user_input_async", title: "Question",
  input: { questions: [{ id: "0", header: "Question 1", question: "选择发布渠道？", options: [{ label: "测试渠道", description: "先验证手机" }, { label: "正式渠道" }] }] }, ...extra });
const source = { agentId: "a", agentTitle: "目标", provider: "codex", workspaceId: "ws", workspaceName: "项目", serverId: null };

const claudeQuestion = () => question("ask", { provider: "claude", name: "AskUserQuestion", input: { questions: [
  { header: "发布渠道", question: "本次发布到哪里？", options: [{ label: "内测" }, { label: "公开" }], multiSelect: false, allowOther: true },
  { header: "记录位置", question: "把验证结果保存在哪里？", options: [{ label: "项目目录" }, { label: "临时目录" }], multiSelect: false, allowOther: true },
] } });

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
        // Claude rejects an allow with no deliverable answer and leaves the request pending.
        const pending = a.pendingPermissions.find(p => p.id === input.requestId);
        if (a.provider === "claude" && pending?.name === "AskUserQuestion" && input.response.behavior === "allow") {
          const answers = input.response.updatedInput?.answers ?? {};
          if (!pending.input.questions.some(q => answers[q.question] || answers[q.header])) {
            throw Object.assign(Error("Claude requires answers keyed by question text or header"), { code: "question_answer_required" });
          }
        }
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
  const runBot = async (input, name = "watch_reply_agent") => {
    let tools;
    for (const fn of hooks.get("agent.open.before")) tools = await fn({ request: { agentId: "bot", metadata: botAgent.metadata, labels: {}, tools: [], appendSystemPrompt: [] } }, { paseo: local });
    const tool = tools.tools.find(t => t.name === name);
    return tool.execute(tool.input.parse(input), { paseo: local, agent: botAgent, signal: new AbortController().signal });
  };
  return { a, store, sid, settings, monitor, watcher, actions, bot, local, destination, forwards, sent, responses, notices, add, scan, emit, runBot,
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

test("question submit failures distinguish expiry, missing confirmation and validation without disclosing the raw error", () => {
  assert.match(questionSubmissionError(Error("提问已回答或已失效，请刷新后确认")), /已失效/);
  assert.match(questionSubmissionError(Error("尚未收到主机的权限处理回执，请刷新确认")), /先刷新.*避免重复/);
  assert.match(questionSubmissionError(Error("requires updatedInput.answers keyed by text")), /格式/);
  assert.match(questionSubmissionError(Error("提问已变更或已处理，请刷新后重新回答")), /核对题目/);
  assert.equal(questionSubmissionError(Error("private answer and raw transport stack")), "回答未能提交，请重试。");
});

test("Claude rejects ambiguous duplicate text before writing and retains the unanswered card", async t => {
  const f = fixture(t), request = claudeQuestion();
  request.input.questions[1].question = request.input.questions[0].question;
  f.a.provider = "claude";
  f.a.pendingPermissions = [request];
  const id = f.add(request);
  await assert.rejects(f.actions.reply(f.local, { agentId: "a", eventId: id, answers: { 0: "A", 1: "B" }, message: "" }), /正文重复/);
  assert.equal(f.responses.length, 0);
  assert.equal(f.store.state.events[0].handled, false);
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
  test(`${where}: Claude AskUserQuestion maps both card indices to full question text and resolves once`, async t => {
    const f = fixture(t, remote), request = claudeQuestion();
    f.a.provider = "claude";
    f.a.pendingPermissions = [request];
    await f.scan();
    const card = f.store.state.events.find(e => e.permission?.requestId === request.id);
    assert.deepEqual(card.permission.questions.map(q => q.id), ["0", "1"]);
    const input = replyAgentRpc.input.parse({ agentId: "a", serverId: f.sid, eventId: card.id, questionRequestId: request.id,
      message: "", answers: { "0": "内测", "1": "我的自定义目录" } });
    const [first, duplicate] = await Promise.allSettled([f.actions.reply(f.local, input), f.actions.reply(f.local, input)]);
    if (first.status === "rejected") throw first.reason;
    assert.equal(first.value.handled, true);
    assert.equal(duplicate.status, "rejected");
    assert.deepEqual(f.responses, [{ requestId: "ask", response: { behavior: "allow", updatedInput: {
      answers: { "本次发布到哪里？": "内测", "把验证结果保存在哪里？": "我的自定义目录" },
    } } }]);
    assert.equal(f.store.counts().question, 0);
    f.a.pendingPermissions = [request];
    await f.scan();
    assert.equal(f.store.activeAlertRefs().length, 0, "a late pending snapshot must not reopen the answered card");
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
  test(`${where}: Claude Bot answers with repeated headers use the same provider mapping after a failed card retry`, async t => {
    const f = fixture(t, remote), request = claudeQuestion();
    request.input.questions[1].header = request.input.questions[0].header;
    f.a.provider = "claude";
    f.a.pendingPermissions = [request];
    const id = f.add(request);
    const answers = { 0: "内测", 1: "项目目录" };
    f.fail(true);
    await assert.rejects(f.actions.reply(f.local, { agentId: "a", eventId: id, message: "", answers }), /模拟提交失败/);
    assert.equal(f.store.state.events[0].handled, false);
    f.fail(false);
    const result = await f.runBot({ eventId: id, questionRequestId: request.id, answers, message: "" });
    assert.equal(result.isError, false, result.text);
    assert.deepEqual(f.responses.map(r => r.response.updatedInput.answers), [{ "本次发布到哪里？": "内测", "把验证结果保存在哪里？": "项目目录" }]);
    assert.equal(f.store.state.events[0].permission.resolved, true);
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
  assert.equal(f.store.getBotTarget(null, "a").dispatchId, target.dispatchId, "a native question is not the final callback");
});

test("a queued question after an unbound receipt keeps one actionable card without another Bot turn", async t => {
  const f = fixture(t), cards = [], ref = f.local.agents.ref;
  const entries = [], notices = f.notices;
  let reads = 0;
  f.local.agents.ref = id => ({ ...ref(id), timeline: {
    refetch: async () => { reads++; return { agentId: id, entries, hasOlder: false }; },
    append: async card => { cards.push(card); }
  } });
  async function forward(requestId, afterGap) {
    const request = question(requestId);
    f.a.pendingPermissions = [request];
    const id = f.add(request), event = f.store.state.events.find(e => e.id === id);
    await f.bot.forwardReplyToBot(f.local, { ...event, eventId: id, hostLabel: "本机", serverId: null, forwardKey: requestId, automatic: true });
    entries.push({ turnId: "previous", item: { type: "assistant_message", text: "上一轮最终正文" } });
    if (afterGap) entries.push({ item: { type: "plugin", kind: "watch-receipt" } });
    entries.push({ turnId: requestId, item: { type: "tool_call", callId: requestId, name: "agent_message", status: "completed",
      agentMessage: { event: "message", sender: { id: "bot" }, text: notices.at(-1) } } });
    return id;
  }
  const unsafe = await forward("with-gap", true);
  const safe = await forward("bound", false);
  await Promise.all([f.bot.flushCards(f.local), f.bot.flushCards(f.local)]);
  await f.bot.flushCards(f.local);
  assert.equal(reads, 1, "scan the projected turn once for both requests");
  assert.deepEqual(cards.map(c => c.id), ["watch-request:" + unsafe]);
  assert.equal(f.store.state.events.find(e => e.id === unsafe).passiveCardBotId, "bot");
  assert.equal(f.store.state.events.find(e => e.id === safe).passiveCardBotId, undefined);
  assert.equal(notices.length, 2);
});

test("reconnect publishes all three native questions before discovery and restores the same passively closed event", async t => {
  const f = fixture(t, true), sid = f.sid;
  const original = f.add();
  f.store.rememberForward(sid, "a", "perm:q", original);
  f.store.mark(original, true, "问题已处理", undefined, true);
  const b = { ...f.a, id: "b", title: "ShadowStage", pendingPermissions: [question("q"), question("q2")] };
  f.destination.agents.list = async () => ({ entries: [f.a, b].map(agent => ({ agent })), pageInfo: { hasMore: false } });
  for (const a of [f.a, b]) f.store.trackBotTarget({ agentId: a.id, agentTitle: a.title, serverId: sid, phase: "running" });
  const dir = await f.local.hosts.list();
  f.local.hosts.list = async () => dir;
  dir.hosts[0].status = "offline";
  await f.scan();
  dir.hosts[0].status = "online";
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  f.destination.workspaces.list = () => slow;
  const poll = f.scan();
  await new Promise(resolve => setImmediate(resolve));
  try {
    assert.equal(f.store.counts().question, 3);
    assert.equal(f.store.state.events.filter(e => !e.handled && e.id === original).length, 1);
    assert.equal(f.forwards.filter(p => p.agentId === "a").length, 0, "restoring an existing delivery must not notify twice");
    assert.deepEqual(["a", "b"].map(id => f.store.getBotTarget(sid, id).pendingPermissionsCount), [1, 2]);
  } finally { release({ entries: [] }); await poll; }
  const result = await f.runBot({ serverId: sid }, "watch_list_attention");
  assert.equal(result.structuredContent.hosts[0].question, 3);
  assert.deepEqual(result.structuredContent.events.map(e => e.agentId + "/" + e.requestId).sort(), ["a/q", "b/q", "b/q2"]);
  assert.ok(result.structuredContent.dispatches.every(d => d.phase === "blocked_permission"));
  await f.scan();
  assert.equal(f.store.state.events.length, 3);
  const answered = await f.runBot({ serverId: sid, agentId: "a", questionRequestId: "q", message: "", answers: { "0": "测试渠道" } });
  assert.equal(answered.isError, false, answered.text);
  assert.equal(f.store.counts().question, 2);
  assert.equal(f.store.getBotTarget(sid, "a").phase, "running");
  assert.equal(f.store.getBotTarget(sid, "a").pendingPermissionsCount, 0);
  b.status = "closed";
  await f.scan();
  assert.equal(f.store.counts().question, 0);
  assert.equal(f.store.getBotTarget(sid, "b").pendingPermissionsCount, 0);
});

test("a missing list entry plus a failed detail read is not a resolution; a late page cannot undo an answer or dismissal", async t => {
  const f = fixture(t, true);
  const approval = { id: "approve", name: "write_file", kind: "tool", title: "允许写入文件？" };
  f.a.pendingPermissions.push(approval);
  await f.scan();
  const q = f.store.state.events.find(e => e.category === "question");
  const p = f.store.state.events.find(e => e.category === "permission");
  const list = f.destination.agents.list, ref = f.destination.agents.ref;
  f.destination.agents.list = async () => ({ entries: [], pageInfo: { hasMore: false } });
  f.destination.agents.ref = id => ({ ...ref(id), refresh: async () => { throw Error("timeout"); } });
  await f.scan();
  assert.equal(f.store.counts().question, 1); assert.equal(f.store.counts().permission, 1);
  let late;
  f.destination.agents.ref = id => ({ ...ref(id), refresh: () => new Promise(resolve => { late = resolve; }) });
  await f.scan();
  const stale = { ...f.a };
  f.destination.agents.ref = ref;
  f.store.mark(p.id, true, "已手动处理");
  await f.actions.reply(f.local, { eventId: q.id, agentId: "a", message: "测试渠道" });
  f.store.clearHandled();
  late({ agent: stale });
  await new Promise(resolve => setImmediate(resolve));
  f.destination.agents.list = list;
  f.a.pendingPermissions = stale.pendingPermissions;
  await f.scan();
  assert.equal(f.store.counts().question + f.store.counts().permission, 0);
  assert.deepEqual(f.store.activeAlertRefs(), []);
  await assert.rejects(f.actions.reply(f.local, { agentId: "a", serverId: f.sid, questionRequestId: "q", message: "重复" }), /已回答/);
  await assert.rejects(f.actions.resolve(f.local, { agentId: "a", serverId: f.sid, requestId: approval.id, decision: "allow" }), /已处理/);
  assert.equal(f.responses.length, 1);
});

test("unforwarded native requests post one passive timeline row per request, retry failed append and never wake the Bot", async t => {
  const f = fixture(t, true, { autoForwardToBot: false });
  f.a.pendingPermissions.push({ id: "approval", name: "write_file", kind: "tool", title: "允许写入文件？" });
  await f.scan();
  const cards = [], ref = f.local.agents.ref;
  let failedId;
  f.local.agents.ref = id => ({ ...ref(id), timeline: { append: async card => {
    if (!failedId) { failedId = card.id; throw Error("timeout"); }
    cards.push(card);
  } } });
  await Promise.all([f.bot.flushCards(f.local), f.bot.flushCards(f.local)]);
  await f.bot.flushCards(f.local);
  await f.scan();
  await f.bot.flushCards(f.local);
  assert.equal(cards.length, 2);
  assert.ok(cards.some(c => c.id === failedId));
  assert.deepEqual(cards.map(c => c.data.category).sort(), ["permission", "question"]);
  assert.ok(cards.every(c => c.id === "watch-request:" + c.data.eventId && c.data.serverId === f.sid));
  assert.deepEqual(f.notices, []);
});

test("a daemon resolution wins over a lost frame ACK and a stale pending snapshot does not re-block the dispatch", async t => {
  const f = fixture(t, true), id = f.add(), original = f.destination.agents.ref;
  const pending = f.a.pendingPermissions;
  f.store.trackBotTarget({ agentId: "a", agentTitle: "PV", serverId: f.sid, phase: "blocked_permission", pendingPermissionsCount: 1 });
  f.destination.agents.ref = agentId => {
    const ref = original(agentId);
    return { ...ref, respondToPermission: async input => {
      await ref.respondToPermission(input);
      throw Object.assign(Error("transport lost the frame ACK"), { code: "DAEMON_CONNECTION_LOST" });
    } };
  };
  const answer = await f.actions.reply(f.local, { eventId: id, agentId: "a", message: "测试渠道" });
  assert.equal(answer.handled, true);
  f.a.pendingPermissions = pending;
  await f.scan();
  assert.equal(f.store.getBotTarget(f.sid, "a").phase, "running");
  assert.equal(f.store.counts().question, 0);
  assert.equal(f.watcher.getAgents()[0].pendingPermissionsCount, 0);
  assert.equal(f.responses.length, 1);
});

test("a missing approval receipt times out without replay, then a fresh host snapshot retires the card", async t => {
  const f = fixture(t, true);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 2_000_000 });
  f.a.pendingPermissions = [{ id: "p", kind: "tool", name: "write_file", title: "保存文件" }];
  const id = f.add(), original = f.destination.agents.ref;
  f.destination.agents.ref = agentId => ({ ...original(agentId), respondToPermission: async input => { f.responses.push(input); } });
  const result = f.actions.resolve(f.local, { eventId: id, agentId: "a", requestId: "p", decision: "allow" });
  const rejected = assert.rejects(result, /尚未收到主机的权限处理回执/);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(10_001);
  await rejected;
  assert.equal(f.store.counts().permission, 1);
  f.a.pendingPermissions = [];
  t.mock.timers.tick(60_000);
  await f.scan();
  assert.equal(f.responses.length, 1);
  assert.equal(f.store.counts().permission, 0);
  assert.equal(f.releases(), 1);
});
