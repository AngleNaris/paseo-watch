import "./backend-loader.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { guardedRead, NetworkBudget, LOCAL_BUSINESS_READ_MS, TARGET_RECOVERY_READ_MS,
  DISPATCH_CREATE_MS, DISPATCH_MODE_MS, DISPATCH_SEND_MS } = await import("../server/network.ts");
const { Store } = await import("../server/store.ts");
const { Monitor } = await import("../server/monitor.ts");
const { RemoteHostWatcher } = await import("../server/remote-hosts.ts");
const { Actions } = await import("../server/actions.ts");
const { DutyBot } = await import("../server/bot.ts");
const { WatchMedia } = await import("../server/media.ts");
const { WatchSettingsSchema, WatchCountsSchema, WatchStreamEventSchema } = await import("../shared/contracts.ts");
const { BOT_ROLE, BOT_TAG, listActiveAgents } = await import("../server/activity.ts");
const { formatWatchReceiptMessage } = await import("../shared/timelineCards.ts");
const { retryRead } = await import("../shared/network.ts");
const {
  WatchCacheGate,
  mergeWatchSnapshot,
  applyWatchStreamEvent,
  countWatchEventsForFilter,
  filterWatchEvents,
  formatWatchSubscriptionNotice,
} = await import("../client/watchTypes.ts");
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return { promise, resolve, reject }; };
const agent = (id, extra = {}) => ({ id, title: id, workspaceId: null, provider: "codex", status: "idle", labels: {}, metadata: {},
  pendingPermissions: [], activeTurn: null, requiresAttention: false, updatedAt: "2026-12-01T00:00:00Z", ...extra });
const api = (agents = [], hosts = []) => ({
  hosts: { list: async () => ({ self: { serverId: "self", label: "self" }, hosts }) },
  agents: { list: async () => ({ entries: agents.map(agent => ({ agent })), pageInfo: { hasMore: false } }),
    ref: id => ({ id, refresh: async () => ({ agent: agents.find(a => a.id === id) }), send: async () => {}, timeline: { append: async () => {}, refetch: async () => ({ entries: [] }) } }) },
  workspaces: { list: async () => ({ entries: [] }), ref: () => ({ refresh: async () => null }) }, dispose: async () => {},
});
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "watch-network-")), path = join(dir,"state.json");
  const store = new Store(path), settings = WatchSettingsSchema.parse({}), monitor = new Monitor(store, () => settings);
  store.rememberSelf("self"); store.botStatus(settings, { botAgentId: "bot" });
  const remote = new RemoteHostWatcher(store, () => settings, async () => {});
  const actions = new Actions(store, monitor, remote, () => settings);
  const bot = new DutyBot(store, () => settings, monitor, actions, remote);
  t.after(() => { bot.dispose(); remote.dispose(); store.dispose(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, path, store, settings, monitor, remote, actions, bot };
}
const host = serverId => ({ serverId, label: serverId, enabled: true, status: "online" });

test("reconnect: an online probe cancels the pending offline alert even before a slow running snapshot arrives", async t => {
  const f = fixture(t), route = host("work"), local = api([agent("bot", { metadata: { [BOT_ROLE]: BOT_TAG } })], [route]);
  const remote = api(), page = deferred(), writes = [];
  const ref = local.agents.ref;
  local.agents.ref = id => ({ ...ref(id), send: async text => writes.push(text) });
  local.hosts.client = async () => remote;
  remote.agents.list = () => page.promise;
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 2_000_000 });
  f.store.setTargetStalledHandler((api, target) => f.bot.notifyDispatchStalled(api, target));
  f.store.trackBotTarget({ serverId: "work", agentId: "a", agentTitle: "ShadowStar", phase: "running" });
  route.status = "offline";
  await f.remote.syncAll(local);
  t.mock.timers.tick(3_001); await tick();
  assert.equal(f.store.getBotTarget("work", "a").phase, "running");
  t.mock.timers.tick(60_000); await f.remote.syncAll(local);
  assert.equal(f.store.getBotTarget("work", "a").phase, "stalled");
  route.status = "online";
  const recovery = f.remote.syncAll(local); await tick();
  t.mock.timers.tick(3_001); await tick();
  assert.deepEqual(writes, []);
  page.resolve({ entries: [{ agent: agent("a", { status: "running", activeTurn: { turnId: "t" } }) }], pageInfo: { hasMore: false } });
  await recovery;
  f.bot.retryDispatchFailures(local); t.mock.timers.tick(5_000); await tick();
  assert.equal(f.store.getBotTarget("work", "a").phase, "running");
  assert.equal(f.store.getBotTarget("work", "a").disconnectedAt, undefined);
  assert.deepEqual(writes, []);
});

test("reconnect: a completed conversation missing from the active page forwards only the verified turn", async t => {
  const f = fixture(t), local = api([agent("bot", { metadata: { [BOT_ROLE]: BOT_TAG } })], [host("work")]);
  const remote = api(), notices = [], ref = local.agents.ref;
  local.hosts.client = async () => remote;
  local.agents.ref = id => ({ ...ref(id), send: async text => notices.push(text) });
  f.remote.onBotForward = (paseo, payload) => f.bot.forwardReplyToBot(paseo, payload);
  f.store.trackBotTarget({ serverId: "work", agentId: "a", agentTitle: "A", phase: "running", activeTurnId: "current" });
  let turnId = "old";
  remote.agents.ref = id => ({ id, refresh: async () => ({ agent: agent(id) }), timeline: { refetch: async () => ({
    agentId: id, entries: [{ turnId, item: { type: "assistant_message", text: "断线期间完成的正文" } }],
  }) } });
  await f.remote.syncAll(local); await tick(); assert.equal(notices.length, 0);
  turnId = "current";
  await f.remote.syncAll(local); await tick();
  await f.remote.syncAll(local); await tick();
  assert.equal(notices.length, 1);
  assert.match(notices[0], /断线期间完成的正文/);
  assert.equal(f.store.recentDispatches.at(-1).phase, "completed");
});

test("reconnect: preflight offline and refused first prompt retry the same worker; no second creation or alert", async t => {
  const f = fixture(t), route = host("work"), local = api([], [route]), remote = api();
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 2_000_000 });
  route.status = "offline";
  local.hosts.client = async () => remote;
  const creates = [], sends = [];
  let checks = 0;
  remote.providers = { waitForReady: async () => {
    if (!checks++) throw Object.assign(Error("route unavailable"), { code: "host_unreachable" });
    return { entries: [{ provider: "codex", enabled: true, status: "ready",
      models: [{ id: "model" }], modes: [{ id: "default" }] }] };
  } };
  const ref = id => ({ id, current: () => ({ currentModeId: "default" }),
    refresh: async () => ({ agent: agent(id, { workspaceId: "ws" }) }),
    send: async (text, options) => {
      sends.push({ id, text, messageId: options.messageId });
      if (sends.length === 1) throw Object.assign(Error("offline"), { code: "host_offline" });
    } });
  remote.agents.ref = ref;
  remote.workspaces.ref = () => ({ refresh: async () => ({ name: "project" }), agents: { create: async input => {
    creates.push(input); return ref(input.agentId);
  } } });
  const dispatch = f.bot.dispatch(local, "bot", { serverId: "work", workspaceId: "ws", title: "worker", prompt: "完整正文" });
  await tick();
  assert.equal(creates.length, 0);
  route.status = "online";
  for (let i = 0; i < 5 && sends.length < 2; i++) { t.mock.timers.tick(10_000); await tick(); }
  const result = await dispatch;
  assert.equal(checks, 2);
  assert.equal(creates.length, 1);
  assert.equal(result.agentId, creates[0].agentId);
  assert.equal(creates[0].requestId, creates[0].idempotencyKey);
  assert.equal(sends.length, 2); assert.deepEqual(sends[0], sends[1]); assert.equal(sends[1].text, "完整正文");
  assert.equal(f.store.getBotTarget("work", result.agentId).alertCount, 0);
});

test("reconnect: transient route refusal reuses reply ID; lost ACK never triggers a second write", async t => {
  const f = fixture(t), local = api([], [host("work")]), remote = api([agent("a")]);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 2_000_000 });
  local.hosts.client = async () => remote;
  const ids = [], base = remote.agents.ref;
  remote.agents.ref = id => ({ ...base(id), send: async (text, options) => {
    ids.push(options.messageId);
    if (ids.length === 1) throw Object.assign(Error("offline"), { code: "host_offline" });
    if (text === "ack") throw Object.assign(Error("lost"), { code: "DAEMON_CONNECTION_LOST" });
  } });
  const input = { agentId: "a", serverId: "work", message: "once" };
  const reply = f.actions.reply(local, input, "bot");
  await tick();
  for (let i = 0; i < 5 && ids.length < 2; i++) { t.mock.timers.tick(10_000); await tick(); }
  await reply;
  assert.equal(ids.length, 2); assert.equal(ids[0], ids[1]);
  await assert.rejects(f.actions.reply(local, { ...input, message: "ack" }, "bot"), /确认不明/);
  t.mock.timers.tick(120_000); await tick();
  assert.equal(ids.length, 3);
  assert.equal(f.store.getBotTarget("work", "a").messageId, ids[2]);
});

test("reconnect: a durable callback survives source disappearance and reconciles a lost ACK before replay", async t => {
  const f = fixture(t), local = api([agent("bot", { metadata: { [BOT_ROLE]: BOT_TAG } })]);
  const target = f.store.trackBotTarget({ agentId: "a", agentTitle: "任务", serverId: "work", phase: "running" });
  const event = { category: "completed", serverId: "work", agentId: "a", agentTitle: "任务", workspaceId: "ws",
    summary: "完成", detail: "完整回传正文\n第二行", turnId: "turn", provider: "codex", workspaceName: "项目" };
  const id = f.store.add(event, 1, target.dispatchId);
  const payload = { ...event, eventId: id, dispatchId: target.dispatchId, forwardKey: "turn:turn:completed" };
  const writes = [], base = local.agents.ref;
  let gap = true;
  local.agents.ref = agentId => ({ ...base(agentId), send: async (text, options) => {
    writes.push({ text, id: options.messageId }); throw Object.assign(Error("timeout"), { code: "DAEMON_REQUEST_TIMEOUT" });
  }, timeline: { refetch: async () => ({ agentId: "bot", epoch: "e", hasOlder: false, gap, entries: gap ? [] : [
    { item: { type: "user_message", text: writes[0].text, clientMessageId: writes[0].id } },
  ] }) } });
  await Promise.all([f.bot.forwardReplyToBot(local, payload), f.bot.forwardReplyToBot(local, payload)]);
  assert.equal(writes.length, 1);
  assert.match(writes[0].text, /完整回传正文\n第二行/);
  f.store.add({ ...event, agentId: "other", turnId: "other" }, 1);
  const store = new Store(f.path);
  const bot = new DutyBot(store, () => f.settings, f.monitor, f.actions, f.remote);
  t.after(() => { bot.dispose(); store.dispose(); });
  const current = () => store.state.events.find(e => e.id === id);
  assert.equal(current().pendingForward.confirming, true);
  assert.equal(current().detail, event.detail);
  store.untrackBotTarget("work", "a");
  bot.retryPendingForwards(local); await tick();
  assert.equal(writes.length, 1); assert.equal(current().handled, false);
  gap = false;
  bot.retryForwards.clear();
  bot.retryPendingForwards(local); await tick();
  assert.equal(current().forwardDelivered, true); assert.equal(current().handled, true);
  assert.equal(current().pendingForward, undefined);
  assert.equal(writes.length, 1); assert.ok(store.getBotMessage("bot", writes[0].id));
});

test("reconnect: a refused callback is retried with the saved body and cannot consume the next dispatch", async t => {
  const f = fixture(t), local = api([agent("bot", { metadata: { [BOT_ROLE]: BOT_TAG } })]);
  const first = f.store.trackBotTarget({ agentId: "a", agentTitle: "A", serverId: "work" });
  const event = { serverId: "work", agentId: "a", agentTitle: "A", workspaceId: "ws", workspaceName: "预演",
    provider: "codex", turnId: "t1", category: "completed", summary: "摘要", detail: "完整正文\n第二行" };
  const id = f.store.add(event, 1, first.dispatchId), writes = [], base = local.agents.ref;
  local.agents.ref = agentId => ({ ...base(agentId), send: async (text, options) => {
    writes.push({ text, messageId: options.messageId });
    if (writes.length === 1) throw Object.assign(Error("offline"), { code: "host_offline" });
  } });
  t.mock.timers.enable({ apis: ["Date"], now: 2_000_000 });
  await f.bot.forwardReplyToBot(local, { ...event, eventId: id, forwardKey: "turn:t1:completed", dispatchId: first.dispatchId });
  const next = f.store.trackBotTarget({ agentId: "a", agentTitle: "A", serverId: "work" });
  f.store.resolveAgentEvents("a", ["completed"], "新回合", "work");
  t.mock.timers.tick(15_001);
  f.bot.retryPendingForwards(local); f.bot.retryPendingForwards(local);
  await tick();
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], writes[0]);
  assert.match(writes[1].text, /完整正文\n第二行/);
  assert.equal(f.store.getBotTarget("work", "a").dispatchId, next.dispatchId);
  assert.equal(f.store.state.events.find(e => e.id === id).handled, true);
});

test("legacy migration keeps explicit resolutions and dismissals across history cleanup but permits passive recovery", t => {
  const f = fixture(t);
  const rows = ["answered", "dismissed", "absent"];
  for (const requestId of rows) {
    const id = f.store.add({ serverId: "work", agentId: "a", agentTitle: "A", workspaceId: null, workspaceName: null,
      category: "question", provider: "codex", summary: "问题", permission: { requestId, resolved: false } });
    f.store.mark(id, true, requestId === "dismissed" ? "已手动处理" : "问题已处理", requestId === "answered" ? "allow" : undefined);
  }
  const state = JSON.parse(readFileSync(f.path, "utf8"));
  delete state.closedRequests;
  writeFileSync(f.path, JSON.stringify(state));
  const reloaded = new Store(f.path); t.after(() => reloaded.dispose());
  reloaded.clearHandled();
  assert.deepEqual(rows.map(id => reloaded.requestClosed("work", "a", id)), [true, true, false]);
  assert.equal(reloaded.requestClosed("another", "a", "answered"), false);
});

test("weak link: one failed directory read incurs one backoff even with overlapping polls", async t => {
  const { remote } = fixture(t), local = api(), held = deferred();
  t.mock.timers.enable({apis:["Date","setTimeout"], now:2_000_000});
  let calls = 0;
  local.hosts.list = () => { calls++; return held.promise; };
  const polls = Array.from({ length: 8 }, () => remote.syncAll(local));
  await tick(); held.reject(Error("offline")); await Promise.all(polls);
  assert.equal(calls, 1);
  local.hosts.list = async () => { calls++; return {self:{serverId:"self"}, hosts:[]}; };
  t.mock.timers.tick(4999); await remote.syncAll(local); assert.equal(calls, 1);
  t.mock.timers.tick(1); await remote.syncAll(local); assert.equal(calls, 2);
});

test("weak link: delayed directory from an older origin cannot evict a recovered host", async t => {
  const { remote } = fixture(t), previous = api(), current = api([], [host("peer")]), held = deferred();
  previous.hosts.list = () => held.promise;
  current.hosts.client = async () => api([agent("new", { status:"running" })]);
  const oldPoll = remote.syncAll(previous); await tick();
  await remote.syncAll(current);
  held.resolve({self:{serverId:"self"}, hosts:[]}); await oldPoll;
  assert.deepEqual(remote.getCachedRemoteActiveAgents().map(a => a.id), ["new"]);
});

test("weak link: offline then online cancels the old scan before a late permission can reappear", async t => {
  const { remote, store } = fixture(t), hosts = [host("peer")], local = api([], hosts);
  const old = api([agent("old", { pendingPermissions:[{id:"stale", name:"tool", title:"old"}] })]);
  const fresh = api([agent("new", {status:"running"})]), held = deferred();
  const list = old.agents.list; let opens = 0;
  old.agents.list = input => input.scope ? held.promise : list(input);
  local.hosts.client = async () => ++opens === 1 ? old : fresh;
  const first = remote.syncAll(local); await tick();
  hosts[0].status = "offline"; await remote.syncAll(local);
  hosts[0].status = "online"; const recovery = remote.syncAll(local); await tick();
  const opensBeforeLatePage = opens;
  held.resolve(await list()); await Promise.all([first, recovery]);
  assert.equal(opensBeforeLatePage, 2);
  assert.deepEqual(remote.getCachedRemoteActiveAgents().map(a => a.id), ["new"]);
  assert.equal(store.state.events.some(e => e.permission?.requestId === "stale"), false);
});

test("weak link: an incomplete or repeated active cursor cannot publish a partial snapshot", async () => {
  for (const nextCursor of [undefined, "duplicate"]) {
    const local = api(); let reads = 0;
    local.agents.list = async () => ({entries:[], pageInfo:{hasMore:++reads < 4, nextCursor}});
    await assert.rejects(listActiveAgents(local), /游标/);
    assert.equal(reads, nextCursor ? 2 : 1);
  }
});

test("weak link: a hung remote unsubscribe cannot hold a confirmed approval or block the next lease", async t => {
  const f = fixture(t), local = api([], [host("peer")]), held = deferred();
  t.mock.timers.enable({apis:["Date","setTimeout"],now:2_000_000});
  const pendingPermissions = [{id:"p", name:"tool", title:"approval"}];
  const peer = api([agent("a", {pendingPermissions})]), ref = peer.agents.ref;
  let listener, writes = 0, opens = 0;
  local.hosts.client = async () => { opens++; return peer; };
  peer.agents.ref = id => ({...ref(id), pendingPermissions,
    timeline:{subscribe(fn) { listener = fn; return {ready:Promise.resolve(), release:() => held.promise}; }},
    respondToPermission:async ({requestId,response}) => {
      writes++; listener({event:{type:"permission_resolved", requestId, resolution:response}});
    },
  });
  const approval = f.actions.resolve(local, {serverId:"peer", agentId:"a", requestId:"p", decision:"allow"});
  await tick();
  const queued = f.remote.apiFor(local, "peer"); await tick();
  t.mock.timers.tick(2000); await tick();
  const opensBeforeCleanup = opens;
  held.resolve(); await approval; await (await queued).release();
  assert.equal(writes, 1); assert.equal(opensBeforeCleanup, 2);
});

test("weak link: a directory flap cannot bypass a write lease still awaiting its receipt", async t => {
  const { remote } = fixture(t), hosts = [host("peer")], local = api([], hosts);
  let opens = 0;
  local.hosts.client = async () => { opens++; return api(); };
  const lease = await remote.apiFor(local, "peer");
  hosts[0].status = "offline"; await remote.syncAll(local);
  hosts[0].status = "online";
  const next = remote.apiFor(local, "peer"); await tick();
  const beforeRelease = opens;
  await lease.release(); await (await next).release();
  assert.equal(beforeRelease, 1);
  assert.equal(opens, 2);
});

test("weak link: synchronous dispose error on isolated remote client cannot clobber a confirmed approval", async t => {
  const f = fixture(t), local = api([], [host("peer")]);
  const pendingPermissions = [{id:"p", name:"tool", title:"approval"}];
  const peer = api([agent("a", {pendingPermissions})]), ref = peer.agents.ref;
  let listener, opens = 0;
  peer.dispose = () => { throw new Error("socket already destroyed"); };
  local.hosts.client = async () => { opens++; return peer; };
  peer.agents.ref = id => ({...ref(id), pendingPermissions,
    timeline:{subscribe(fn) { listener = fn; return {ready:Promise.resolve(), release:async () => {}}; }},
    respondToPermission:async ({requestId,response}) => {
      listener({event:{type:"permission_resolved", requestId, resolution:response}});
    },
  });
  await f.actions.resolve(local, {serverId:"peer", agentId:"a", requestId:"p", decision:"allow"});
  const next = await f.remote.apiFor(local, "peer");
  await next.release();
  assert.equal(opens, 2);
});

test("weak link: a successful response during retry backoff avoids a duplicate RPC", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  t.mock.method(Math, "random", () => 1);
  const held = deferred(); let reads = 0;
  const result = retryRead(() => ++reads === 1 ? held.promise : Promise.resolve("duplicate"),
    new AbortController().signal, { attempts:2, timeoutMs:1000, baseMs:250 });
  await tick(); t.mock.timers.tick(1000); await tick();
  held.resolve("original"); await tick(); t.mock.timers.tick(250);
  assert.equal(await result, "original");
  assert.equal(reads, 1);
});

test("registered host survives first RPC failure, backoff, offline and recovery in counts and stream", async t => {
  const f = fixture(t), sid = "srv_remote_host", remote = api([agent("working", { status: "running" })]);
  const hosts = [{ ...host(sid), label: "远端主机" }], local = api([], hosts);
  let opens = 0;
  local.hosts.client = async () => { opens++; throw Error("network unavailable"); };
  const controller = new AbortController(), frames = [];
  t.after(() => controller.abort());
  f.store.subscribe(undefined, async e => frames.push(WatchStreamEventSchema.parse(e)), controller.signal);
  const row = () => WatchCountsSchema.parse(f.store.counts()).hosts.find(h => h.serverId === sid);
  await f.remote.syncAll(local); await tick();
  assert.equal(row().hostLabel, "远端主机");
  assert.equal(row().stale, true); assert.equal(row().businessHealth, "degraded");
  assert.equal(row().lastSuccessAt, null); assert.equal(row().running, 0);
  assert.ok(frames.some(e => e.type === "counts" && e.counts.hosts.some(h => h.serverId === sid)));
  await f.remote.syncAll(local); assert.equal(opens, 1); assert.ok(row(), "backoff keeps membership");
  local.hosts.client = async () => remote;
  f.remote.retries.get(sid).nextRetryAtMs = 0;
  await f.remote.syncAll(local);
  const success = row().lastSuccessAt;
  assert.ok(success); assert.equal(row().running, 1); assert.equal(row().stale, false);
  hosts[0].status = "offline";
  await f.remote.syncAll(local); await tick();
  assert.equal(row().status, "offline"); assert.equal(row().businessHealth, "unreachable");
  assert.equal(row().stale, true); assert.equal(row().running, 0); assert.equal(row().lastSuccessAt, success);
  assert.equal(f.remote.getHosts().find(h => h.serverId === sid).businessHealth, "unreachable");
  assert.ok(frames.some(e => e.type === "counts" && e.counts.hosts.some(h => h.serverId === sid && h.status === "offline")));
  hosts[0].status = "online";
  await f.remote.syncAll(local); assert.equal(row().running, 1); assert.equal(row().businessHealth, "healthy");
  hosts.splice(0);
  await f.remote.syncAll(local); assert.equal(row(), undefined, "only unregistering removes the host");
});

test("cold offline/connecting/disabled hosts and failed first business read remain in snapshots", async t => {
  const f = fixture(t), hosts = ["offline", "connecting", "online"].map(status => ({ ...host(status), status }));
  hosts.push({ ...host("disabled"), enabled: false });
  const peer = api(); peer.agents.list = async () => { throw Error("business RPC failed"); };
  const local = api([], hosts); local.hosts.client = async () => peer;
  await f.remote.syncAll(local);
  const rows = WatchCountsSchema.parse(f.store.counts()).hosts.filter(h => h.serverId !== "self");
  assert.deepEqual(rows.map(h => h.serverId).sort(), hosts.map(h => h.serverId).sort());
  for (const h of rows) { assert.equal(h.stale, true); assert.equal(h.running, 0); }
  assert.equal(rows.find(h => h.serverId === "offline").businessHealth, "unreachable");
  assert.equal(rows.find(h => h.serverId === "disabled").enabled, false);
  local.hosts.list = async () => { throw Error("directory offline"); };
  await f.remote.syncAll(local); await f.remote.syncAll(local);
  assert.equal(f.store.counts().hosts.filter(h => h.serverId !== "self").length, hosts.length, "directory failure/backoff preserves registration");
});

test("slow host publishes healthy peers before its deadline; timeout aging runs even while reads fail", async t => {
  const f = fixture(t); t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 2_000_000 });
  const stalled = deferred(), slow = api(), healthy = api([agent("working", { status: "running" })]);
  slow.agents.list = () => stalled.promise;
  const local = api([], [host("slow"),host("healthy")]); local.hosts.client = async sid => sid === "slow" ? slow : healthy;
  const target = f.store.trackBotTarget({ serverId: "slow", agentId: "old", agentTitle: "old", phase: "accepted", dispatchedAt: new Date(Date.now()-46_000).toISOString() });
  const sync = f.remote.syncAll(local); await tick();
  assert.equal(f.remote.getHosts().find(h => h.serverId === "healthy").running, 1);
  healthy.agents.list = async () => ({ entries: [agent("working"),agent("next")].map(agent => ({agent})), pageInfo: {hasMore:false} });
  const nextCycle = f.remote.syncAll(local); await tick();
  assert.equal(f.remote.getHosts().find(h=>h.serverId==="healthy").totalActive,2,"a second healthy refresh proceeds while the first host is still stuck");
  assert.equal(f.store.getBotTarget("slow","old").phase, "stalled");
  assert.equal(f.store.getBotTarget("slow","old").dispatchId, target.dispatchId);
  t.mock.timers.tick(30_000); await Promise.all([sync,nextCycle]);
  assert.equal(f.remote.getHosts().find(h => h.serverId === "healthy").businessHealth, "healthy");
  stalled.resolve({ entries: [], pageInfo: { hasMore: false } }); await tick();
});

test("synthetic timeout cannot stack reads and cancels any subsequent pages", async () => {
  const pending = deferred(), owner = {}, local = api(); let calls = 0;
  local.agents.list = async () => { calls++; return pending.promise; };
  await assert.rejects(guardedRead(owner, "pages", signal => listActiveAgents(local, signal), 5), /超时/);
  await assert.rejects(guardedRead(owner, "pages", signal => listActiveAgents(local, signal), 5), /仍未结束/);
  pending.resolve({ entries: [], pageInfo: { hasMore: true, nextCursor: "more" } }); await tick();
  assert.equal(calls, 1);
});

test("local business reads require two failures and remote route failures preserve the last confirmed phase",async t=>{
  const f=fixture(t),local=api([agent("a",{status:"running"})]);
  f.store.trackBotTarget({agentId:"a",agentTitle:"a",phase:"running"});
  const wakes = [];
  f.store.setTargetStalledHandler((paseo, target) => { wakes.push([paseo, target.agentId]); });
  f.store.setLocalLiveCounts(1,1);
  const healthy = local.agents.list;
  const timeout = async () => { throw Object.assign(Error("daemon timed out"),{code:"DAEMON_REQUEST_TIMEOUT"}); };
  local.agents.list=timeout;
  await f.monitor.reconcile(local);
  assert.equal(f.store.getBotTarget(null,"a").phase,"running");
  assert.equal(f.store.counts().running,1);
  assert.deepEqual(wakes, []);
  local.agents.list=healthy;
  await f.monitor.activeWithCounts(local); // A successful foreground read also clears the streak.
  local.agents.list=timeout;
  await f.monitor.reconcile(local);
  assert.equal(f.store.getBotTarget(null,"a").phase,"running");
  assert.deepEqual(wakes, []);
  await f.monitor.reconcile(local);assert.equal(f.store.getBotTarget(null,"a").phase,"stalled");
  assert.deepEqual(wakes, [[local, "a"]]);
  assert.equal(f.store.counts().hosts.find(h=>h.serverId==="self").stale,true);
  assert.equal(f.store.counts().running,0);
  local.agents.list=healthy;
  await f.monitor.reconcile(local);
  assert.equal(f.store.getBotTarget(null,"a").phase,"running");
  assert.notEqual(f.store.counts().hosts.find(h=>h.serverId==="self").stale,true);
  local.agents.list=timeout;
  await f.monitor.reconcile(local);
  assert.equal(f.store.getBotTarget(null,"a").phase,"running");
  assert.deepEqual(wakes, [[local,"a"]]);
  const peer=api();peer.agents.list=timeout;
  const origin=api([],[host("peer")]);origin.hosts.client=async()=>peer;
  f.store.trackBotTarget({serverId:"peer",agentId:"b",agentTitle:"b",phase:"running"});
  const uncertain=f.store.trackBotTarget({serverId:"peer",agentId:"c",agentTitle:"c",phase:"stalled",blockedReason:"消息确认不明，请核对",messageId:"stable"});
  await f.remote.syncAll(origin);assert.equal(f.store.getBotTarget("peer","b").phase,"running");
  assert.equal(f.store.getBotTarget("peer","b").hostDegraded,true);
  assert.equal(f.store.getBotTarget("peer","c").messageId,uncertain.messageId);assert.match(f.store.getBotTarget("peer","c").blockedReason,/确认不明/);
});

test("a 12-second local timeout counts once even across foreground waiters and polling ticks", async t => {
  const f=fixture(t), local=api([agent("a",{status:"running"})]), pending=deferred(), wakes=[];
  t.mock.timers.enable({apis:["Date","setTimeout"],now:2_000_000});
  f.store.trackBotTarget({agentId:"a",agentTitle:"a",phase:"running"});
  f.store.setTargetStalledHandler((_,target)=>wakes.push(target.agentId));
  let reads=0, pollFinished=false;
  const normalList=local.agents.list;
  local.agents.list=input=>input.scope==="active" ? (++reads,pending.promise) : normalList(input);
  const poll=f.monitor.reconcile(local).then(()=>{pollFinished=true;});
  await tick();
  const foreground=assert.rejects(f.monitor.activeWithCounts({...local}),/超时/);
  await tick();
  t.mock.timers.tick(11_999); await tick();
  assert.equal(pollFinished,false);
  assert.equal(reads,1);
  t.mock.timers.tick(1);
  await Promise.all([poll,foreground]);
  await f.monitor.reconcile(local);
  await f.monitor.reconcile(local);
  assert.equal(reads,1,"a still-pending physical read is not a second timeout");
  assert.equal(f.store.getBotTarget(null,"a").phase,"running");
  assert.deepEqual(wakes,[]);
  pending.resolve({entries:[],pageInfo:{hasMore:false}}); await tick();
  local.agents.list=async()=>{throw Object.assign(Error("daemon timed out"),{code:"DAEMON_REQUEST_TIMEOUT"});};
  await f.monitor.reconcile(local);
  assert.equal(f.store.getBotTarget(null,"a").phase,"stalled");
  assert.deepEqual(wakes,["a"]);
});

test("network admission bounds concurrency, queue size, queue deadline and cancellation", async () => {
  const budget = new NetworkBudget(1,1,5), first = await budget.acquire(), controller = new AbortController();
  const second = budget.acquire(controller.signal); const rejected = assert.rejects(second);
  await assert.rejects(budget.acquire(), /队列已满/); controller.abort(); await rejected;
  await assert.rejects(budget.acquire(), /排队超时/);
  first(); const release = await budget.acquire(); release(); release();
});

test("refresh and write admission cannot bypass host backoff or the half-open single probe", async t => {
  const f = fixture(t), local = api([], [host("peer")]), peer = api(); let opens = 0;
  local.hosts.client = async () => { opens++; return peer; };
  peer.agents.list = async () => { throw Object.assign(new Error("timeout"), { code: "DAEMON_REQUEST_TIMEOUT" }); };
  await f.remote.syncAll(local);
  await f.remote.syncAll(local, undefined, { refreshDiscovery: true });
  await assert.rejects(f.remote.apiFor(local,"peer"), /退避/); assert.equal(opens,1);
  // Expire the breaker deterministically; one lease owns the next probe.
  f.remote.retries.get("peer").nextRetryAtMs = 0;
  const lease = await f.remote.apiFor(local,"peer"); let secondOpened = false;
  const waiting = f.remote.apiFor(local,"peer").then(value => { secondOpened=true; return value; });
  await tick(); assert.equal(secondOpened,false); await lease.release(); const second = await waiting; await second.release();
});

test("20s relay core and discovery reads recover after backoff without an aggregate sync timeout", async t => {
  const f = fixture(t); t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 2_000_000 });
  t.mock.method(Math, "random", () => 1);
  const sid = "peer", peer = api([agent("working", { status: "running" })]);
  const local = api([], [{ ...host(sid), label: "Peer" }]); local.hosts.client = async () => peer;
  const originalList = peer.agents.list;
  peer.agents.list = async () => { throw Object.assign(Error("timeout"), { code: "DAEMON_REQUEST_TIMEOUT" }); };
  await f.remote.syncAll(local);
  t.mock.timers.tick(15_000);
  const active = deferred(), workspaces = deferred(), recent = deferred();
  peer.agents.list = opts => opts.scope ? active.promise : recent.promise;
  peer.workspaces.list = () => workspaces.promise;
  const recovering = f.remote.syncAll(local, undefined, { refreshDiscovery: true }); await tick();
  t.mock.timers.tick(20_000); active.resolve(await originalList()); await tick();
  assert.equal(f.remote.retries.has(sid), false, "core success closes the breaker before heavy pages finish");
  assert.equal(f.store.counts().hosts.find(h => h.serverId === sid).running, 1);
  let sends = 0; const ref = peer.agents.ref;
  peer.agents.ref = id => ({ ...ref(id), send: async () => { sends++; } });
  await f.actions.reply(local, { serverId: sid, agentId: "working", message: "continue" });
  assert.equal(sends, 1, "discovery does not hold write admission");
  t.mock.timers.tick(20_000);
  workspaces.resolve({ entries: [{ id: "project", name: "Project" }] }); recent.resolve(await originalList());
  await recovering;
  assert.deepEqual(f.remote.getWorkspaces().map(w => w.id), ["project"]);
  assert.equal(f.remote.retries.has(sid), false); assert.equal(f.remote.isSnapshotFresh(), true);
});

test("explicit replies share one lightweight half-open probe and need no full list to recover", async t => {
  const f = fixture(t); t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 2_000_000 });
  t.mock.method(Math, "random", () => 1);
  const peer = api([agent("a"), agent("b")]), local = api([], [host("peer")]);
  let opens = 0, probes = 0, lists = 0, sends = 0;
  local.hosts.client = async () => { opens++; return peer; };
  const probe = deferred(), ref = peer.agents.ref;
  peer.hosts.list = async () => { probes++; return probe.promise; };
  peer.agents.list = async () => { lists++; throw Error("full lists are unnecessary for a write probe"); };
  peer.agents.ref = id => ({ ...ref(id), send: async () => { sends++; } });
  f.remote.reportFailure("peer", Object.assign(Error("timeout"), { code: "DAEMON_REQUEST_TIMEOUT" }));
  await assert.rejects(f.remote.apiFor(local, "peer"), /退避/); assert.equal(opens, 0);
  t.mock.timers.tick(15_000);
  const first = f.actions.reply(local, { serverId: "peer", agentId: "a", message: "continue" });
  const second = f.actions.reply(local, { serverId: "peer", agentId: "b", message: "continue" });
  await tick(); assert.equal(probes, 1); assert.equal(opens, 1); assert.equal(sends, 0);
  t.mock.timers.tick(750); probe.resolve({ self: { serverId: "peer" }, hosts: [] });
  await Promise.all([first, second]);
  assert.equal(probes, 1); assert.equal(lists, 0); assert.equal(sends, 2);
  assert.equal(f.remote.retries.has("peer"), false);
});

test("a failed half-open probe backs off once and never sends or opens a queued second probe", async t => {
  const f = fixture(t); t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 2_000_000 });
  t.mock.method(Math, "random", () => 1);
  const peer = api(), local = api([], [host("peer")]), probe = deferred(); let probes = 0, opens = 0;
  local.hosts.client = async () => { opens++; return peer; };
  peer.hosts.list = async () => { probes++; return probe.promise; };
  f.remote.reportFailure("peer", Object.assign(Error("timeout"), { code: "DAEMON_REQUEST_TIMEOUT" }));
  t.mock.timers.tick(15_000);
  const first = assert.rejects(f.remote.apiFor(local, "peer"), /超时/);
  const second = assert.rejects(f.remote.apiFor(local, "peer"), /退避/);
  await tick(); t.mock.timers.tick(30_000); await Promise.all([first, second]);
  assert.equal(probes, 1); assert.equal(opens, 1);
  assert.equal(f.remote.retries.get("peer").failures, 2);
  assert.equal(f.remote.retries.get("peer").nextRetryAtMs, Date.now() + 30_000);
  probe.resolve({ self: { serverId: "peer" }, hosts: [] }); await tick();
  assert.equal(f.remote.retries.has("peer"), true, "late probe cannot close a failed breaker");
});

test("hung auxiliary pages cool down independently and never lock writes or core refresh", async t => {
  const f = fixture(t); t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 2_000_000 });
  t.mock.method(Math, "random", () => 1);
  const records = [agent("a")], peer = api(records), local = api([], [{ ...host("peer"), label: "Peer" }]);
  let opens = 0, workspaceReads = 0, sends = 0; const held = deferred(), ref = peer.agents.ref;
  local.hosts.client = async () => { opens++; return peer; };
  peer.workspaces.list = () => { workspaceReads++; return held.promise; };
  peer.agents.ref = id => ({ ...ref(id), send: async () => { sends++; } });
  const sync = f.remote.syncAll(local); await tick();
  await f.actions.reply(local, { serverId: "peer", agentId: "a", message: "continue" });
  t.mock.timers.tick(25_000); await sync;
  assert.equal(f.remote.retries.has("peer"), false);
  assert.equal(f.remote.auxiliaryRetries.has("peer"), true);
  records.push(agent("b", { status: "running" }));
  await f.remote.syncAll(local, undefined, { refreshDiscovery: true });
  assert.equal(f.remote.getHosts().find(h => h.serverId === "peer").running, 1);
  assert.ok(f.remote.getAgents().some(a => a.id === "b"), "core discovery stays current during auxiliary cooldown");
  await f.actions.reply(local, { serverId: "peer", agentId: "a", message: "next" });
  assert.equal(sends, 2); assert.equal(workspaceReads, 1); assert.equal(opens, 3, "one monitor and two owned write clients");
  t.mock.timers.tick(15_000); await f.remote.syncAll(local);
  assert.equal(workspaceReads, 1, "pending SDK read retains its slot even after auxiliary cooldown");
  assert.equal(f.remote.retries.has("peer"), false);
  held.resolve({ entries: [{ id: "late" }] }); await tick();
  assert.deepEqual(f.remote.getWorkspaces(), [], "late page cannot overwrite the cache");
  peer.workspaces.list = async () => ({ entries: [{ id: "recovered" }] });
  t.mock.timers.tick(30_000); await f.remote.syncAll(local);
  assert.deepEqual(f.remote.getWorkspaces().map(w => w.id), ["recovered"]);
  assert.equal(f.remote.auxiliaryRetries.has("peer"), false);
});

test("late enrichment cannot clear a newer uncertain-write breaker or republish healthy counts", async t => {
  const f = fixture(t), held = deferred(), peer = api([agent("a", { status: "running" })]);
  const local = api([], [{ ...host("peer"), label: "Peer" }]); local.hosts.client = async () => peer;
  peer.workspaces.list = () => held.promise;
  const sync = f.remote.syncAll(local); await tick();
  f.remote.reportFailure("peer", Object.assign(Error("ack timeout"), { code: "DAEMON_REQUEST_TIMEOUT" }));
  held.resolve({ entries: [] }); await sync;
  assert.equal(f.remote.retries.has("peer"), true);
  const row = f.store.counts().hosts.find(h => h.serverId === "peer");
  assert.equal(row.stale, true); assert.equal(row.running, 0);
  await assert.rejects(f.remote.apiFor(local, "peer"), /退避/);
});

test("pre-reply enrichment cannot complete a dispatch using the old idle agent snapshot", async t => {
  const f = fixture(t), held = deferred(), peer = api([agent("a")]);
  const local = api([], [{ ...host("peer"), label: "Peer" }]); local.hosts.client = async () => peer;
  peer.workspaces.list = () => held.promise;
  const ref = peer.agents.ref;
  peer.agents.ref = id => ({ ...ref(id), send: async () => {} });
  const sync = f.remote.syncAll(local); await tick();
  await f.actions.reply(local, { serverId: "peer", agentId: "a", message: "continue" }, "bot");
  const before = f.store.getBotTarget("peer", "a");
  assert.equal(before.phase, "accepted");
  held.resolve({ entries: [] }); await sync;
  assert.equal(f.store.getBotTarget("peer", "a").phase, "accepted");
  assert.equal(f.store.getBotTarget("peer", "a").dispatchId, before.dispatchId);
});

test("slow subscribers have bounded item/byte queues and a send deadline; critical events replay", async t => {
  const f = fixture(t), controller = new AbortController(), held = deferred(); let error;
  t.after(() => controller.abort());
  f.store.subscribe(0, () => held.promise, controller.signal, cause => { error=cause; }, { items: 3, bytes: 65536, sendMs: 1000 });
  for (let i=0;i<4;i++) f.store.add({ agentId:"a", agentTitle:"a", category:"permission", summary:String(i), permission:{requestId:String(i)} },20);
  assert.match(error.message,/队列已满/); assert.equal(f.store.listeners.size,0);
  const replay=[]; f.store.subscribe(0, async e => replay.push(e), controller.signal); await tick();
  assert.equal(replay.filter(e=>e.type==="attention").length,4);
  const bytesController = new AbortController(); t.after(()=>bytesController.abort());
  let bytesError;
  f.store.subscribe(undefined, async()=>{}, bytesController.signal, e=>{bytesError=e;},{items:10,bytes:1,sendMs:5});
  assert.match(bytesError.message,/队列已满/);
  let timeout;
  const timeoutController=new AbortController();t.after(()=>timeoutController.abort());
  f.store.subscribe(undefined,()=>held.promise,timeoutController.signal,e=>{timeout=e;},{items:10,bytes:65536,sendMs:5});
  await new Promise(r=>setTimeout(r,15)); assert.match(timeout.message,/发送超时/); held.resolve();
});

test("online replaceable frames coalesce while approvals retain their order", async t => {
  const f=fixture(t), held=deferred(), controller=new AbortController(), received=[]; t.after(()=>controller.abort());
  f.store.subscribe(undefined,async e=>{received.push(e);if(received.length===1)await held.promise;},controller.signal);
  for(let i=0;i<30;i++){f.store.stale();f.store.setLocalLiveCounts(i,30);}
  f.store.add({agentId:"a",agentTitle:"a",category:"permission",summary:"must retain",permission:{requestId:"p"}},20);
  held.resolve(); await tick();
  assert.equal(received.filter(e=>e.type==="snapshot_stale").length,1);
  assert.ok(received.filter(e=>e.type==="counts").length<=2);
  assert.equal(received.filter(e=>e.type==="attention").length,1);
});

test("healthy replay larger than the live queue streams all approvals before newer live events",async t=>{
  const f=fixture(t),controller=new AbortController(),received=[];t.after(()=>controller.abort());
  for(let i=0;i<150;i++)f.store.add({agentId:"a",agentTitle:"a",category:"permission",summary:String(i),permission:{requestId:String(i)}},500);
  let added=false,error;
  f.store.subscribe(0,async frame=>{received.push(frame);if(frame.type==="attention"&&!added){added=true;f.store.add({agentId:"a",agentTitle:"a",category:"permission",summary:"live",permission:{requestId:"live"}},500);}},controller.signal,e=>{error=e;},{items:3,bytes:65536,sendMs:1000});
  await tick();const approvals=received.filter(e=>e.type==="attention");assert.equal(error,undefined);assert.equal(approvals.length,151);
  assert.equal(approvals.at(-1).event.summary,"live");assert.deepEqual(approvals.map(e=>e.seq),[...approvals.map(e=>e.seq)].sort((a,b)=>a-b));
});

test("overlapping reply requests serialize by host/agent and never resurrect a failed dispatch", async t => {
    const f=fixture(t), gates=[deferred(),deferred()], local=api([agent("a")]);let sends=0;
    const base=local.agents.ref;local.agents.ref=id=>({...base(id),send:()=>gates[sends++].promise});
    const first=f.actions.reply(local,{agentId:"a",message:"one"},"bot").catch(e=>e);
    await tick(); const second=f.actions.reply(local,{agentId:"a",message:"two"},"bot").catch(e=>e);await tick();
    assert.equal(sends,1,"only one write may be in flight for a conversation");
    gates[0].reject(Error("definitively rejected"));await tick();assert.equal(sends,2);gates[1].reject(Error("definitively rejected"));
    await Promise.all([first,second]); assert.equal(f.store.getBotTarget(null,"a"),undefined);
    assert.equal(f.store.recentDispatches.filter(t=>t.phase==="failed").length,2);
});

test("lost send acknowledgement retains a durable message identity and a stalled tracker", async t => {
  const f=fixture(t),local=api([agent("a")]);let sent,sends=0;
  const base=local.agents.ref;local.agents.ref=id=>({...base(id),send:async(_,options)=>{sends++;sent=options.messageId;throw Object.assign(Error("ack timed out"),{code:"DAEMON_REQUEST_TIMEOUT"});}});
  await assert.rejects(f.actions.reply(local,{agentId:"a",message:"once"},"bot"),/确认不明/);
  const tracked=new Store(f.path).getBotTarget(null,"a");assert.equal(tracked.messageId,sent);assert.equal(tracked.phase,"stalled");assert.ok(tracked.dispatchId);
  await assert.rejects(f.actions.reply(local,{agentId:"a",message:"retry"},"bot"),/确认不明/);assert.equal(sends,1,"unknown acknowledgement must not trigger a second write");
});

test("unknown agent creation acknowledgement keeps the preallocated durable agent/operation IDs",async t=>{
  const f=fixture(t),local=api();let request;
  local.providers={waitForReady:async()=>({entries:[{provider:"codex",enabled:true,status:"ready",models:[{id:"model"}],modes:[{id:"default"}]}]})};
  local.workspaces.ref=()=>({refresh:async()=>({name:"project"}),agents:{create:async input=>{request=input;throw Object.assign(Error("create timed out"),{code:"DAEMON_REQUEST_TIMEOUT"});}}});
  await assert.rejects(f.bot.dispatch(local,"bot",{workspaceId:"ws",title:"worker",prompt:"task"}),/创建确认不明/);
  const tracked=new Store(f.path).getBotTarget(null,request.agentId);assert.equal(tracked.phase,"stalled");assert.equal(tracked.dispatchId,request.requestId);assert.ok(tracked.messageId);
});

test("read and dispatch budgets match the approved deadlines",()=>{
  assert.deepEqual([LOCAL_BUSINESS_READ_MS,TARGET_RECOVERY_READ_MS,DISPATCH_CREATE_MS,DISPATCH_MODE_MS,DISPATCH_SEND_MS],
    [12_000,5_000,45_000,10_000,45_000]);
});

test("long dispatch handshakes accept a create, mode change and initial send just inside 45s, 10s and 45s", async t=>{
  const f=fixture(t), local=api(), create=deferred(), mode=deferred(), send=deferred(), steps=[];
  t.mock.timers.enable({apis:["Date","setTimeout"],now:2_000_000});
  local.providers={waitForReady:async()=>({entries:[{provider:"codex",enabled:true,status:"ready",models:[{id:"model"}],modes:[{id:"default"}]}]})};
  local.workspaces.ref=()=>({refresh:async()=>({name:"project"}),agents:{create:async input=>{
    steps.push("create"); await create.promise;
    return {id:input.agentId,setMode:()=>{steps.push("mode");return mode.promise;},send:()=>{steps.push("send");return send.promise;}};
  }}});
  let finished=false;
  const result=f.bot.dispatch(local,"bot",{workspaceId:"ws",title:"worker",prompt:"task"})
    .finally(()=>{finished=true;});
  void result.catch(()=>{});
  await tick();
  assert.deepEqual(steps,["create"]);
  t.mock.timers.tick(44_999); await tick();
  assert.equal(finished,false);
  create.resolve(); await tick();
  assert.deepEqual(steps,["create","mode"]);
  t.mock.timers.tick(9_999); await tick();
  assert.equal(finished,false);
  mode.resolve(); await tick();
  assert.deepEqual(steps,["create","mode","send"]);
  t.mock.timers.tick(44_999); await tick();
  assert.equal(finished,false);
  send.resolve();
  const outcome=await result;
  assert.equal(f.store.getBotTarget(null,outcome.agentId).phase,"accepted");
});

test("ordinary replies expire at 45 seconds without replaying an uncertain send", async t=>{
  const f=fixture(t), local=api([agent("a")]), send=deferred(), base=local.agents.ref;
  t.mock.timers.enable({apis:["Date","setTimeout"],now:2_000_000});
  let sends=0, finished=false;
  local.agents.ref=id=>({...base(id),send:()=>{sends++;return send.promise;}});
  const result=assert.rejects(f.actions.reply(local,{agentId:"a",message:"once"},"bot"),/确认不明/)
    .then(()=>{finished=true;});
  await tick();
  assert.equal(sends,1);
  t.mock.timers.tick(44_999); await tick();
  assert.equal(finished,false);
  t.mock.timers.tick(1); await result;
  assert.equal(f.store.getBotTarget(null,"a").phase,"stalled");
  assert.equal(sends,1);
  send.resolve();
});

test("a pending reply acknowledgement is not aged by the shorter idle queue clock",t=>{
  const f=fixture(t),local=api();
  t.mock.timers.enable({apis:["Date"],now:2_000_000});
  const queued=f.store.trackBotTarget({agentId:"a",agentTitle:"A",phase:"queued",
    queuedBehindTurn:true,queuedIdleSince:new Date(Date.now()).toISOString()});
  f.store.pendingDispatches.set(queued.dispatchId,queued);
  t.mock.timers.tick(30_001);
  f.store.stallTarget(null,"a",local);
  assert.equal(f.store.getBotTarget(null,"a").phase,"queued");
  f.store.pendingDispatches.delete(queued.dispatchId);
  f.store.stallTarget(null,"a",local);
  assert.equal(f.store.getBotTarget(null,"a").phase,"stalled","ordinary queue aging resumes after acknowledgement");
});

test("receipt outbox persists failures, retries with one card ID and removes only acknowledged receipts", async t => {
  const f=fixture(t), local=api(), ids=[];let fails=true;
  local.agents.ref=id=>({id,refresh:async()=>({agent:agent(id,{metadata:{[BOT_ROLE]:BOT_TAG}})}),
    send:async()=>assert.fail("receipt must not enter the prompt queue"),
    timeline:{append:async item=>{ids.push(item.id);if(fails)throw Error("offline");}}});
  const id="7f905ff1-16a7-4702-b084-d0bcf67abc26";
  f.store.enqueueReceipt(id,"bot",formatWatchReceiptMessage({tool:"watch_reply_agent",status:"accepted",message:"receipt"}));await f.bot.flushReceipts(local);
  assert.equal(new Store(f.path).state.receiptOutbox[0].attempts,1);
  await f.bot.flushReceipts(local);assert.equal(ids.length,1);
  f.store.updateReceipt(id,{attempts:1,nextAttemptAt:0});fails=false;
  await f.bot.flushReceipts(local);assert.deepEqual(ids,[`watch-receipt:${id}`,`watch-receipt:${id}`]);assert.equal(new Store(f.path).state.receiptOutbox.length,0);
});

test("exhausted receipt retries move to bounded durable failure records and free queue capacity",async t=>{
  const f=fixture(t),local=api();local.agents.ref=()=>({send:async()=>{throw Error("offline");}});
  f.store.enqueueReceipt("exhausted","bot","payload");f.store.updateReceipt("exhausted",{attempts:5,nextAttemptAt:0});
  await f.bot.flushReceipts(local);const persisted=new Store(f.path);
  assert.equal(persisted.state.receiptOutbox.length,0);assert.equal(persisted.state.failedReceipts[0].id,"exhausted");
  assert.match(persisted.state.botMessages.at(-1).text,/补发失败/);
  for(let i=0;i<129;i++)f.store.enqueueReceipt(`overflow-${i}`,"bot","payload");
  assert.equal(f.store.state.receiptOutbox.length,128);assert.ok(f.store.state.failedReceipts.some(r=>r.id==="overflow-128"));
});

test("observation batches write once per scan; cursor cap and expiry reclaim old sessions", async t => {
  const f=fixture(t);let writes=0;const write=f.store.writeDisk.bind(f.store);f.store.writeDisk=draft=>{writes++;write(draft);};
  const cursor={status:"idle",activeTurnId:null,attentionTimestamp:null,updatedAt:null,generation:0};
  for(let i=0;i<100;i++)f.store.saveObservation(null,String(i),cursor);
  assert.equal(writes,0);f.store.finishObservation(null,new Date().toISOString());assert.equal(writes,1);
  const state=JSON.parse(readFileSync(f.path,"utf8"));state.monitorCursors={};
  for(let i=0;i<10002;i++)state.monitorCursors[`local:${i}`]={...cursor,observedAt:new Date().toISOString()};
  state.monitorCursors["local:expired"]={...cursor,observedAt:"2020-01-01T00:00:00Z"};writeFileSync(f.path,JSON.stringify(state));
  const reloaded=new Store(f.path);reloaded.finishObservation(null,new Date().toISOString());
  assert.ok(Object.keys(reloaded.state.monitorCursors).length<=10000);assert.equal(reloaded.observation(null,"expired"),undefined);reloaded.dispose();
});

const snapshot=(seq,revision)=>({latestSeq:seq,countsRevision:revision,counts:{running:revision,countsRevision:revision},events:[],botMessages:[],providers:[],unreadCount:0,botStatus:{}});
test("slow snapshots and same-sequence old counts cannot regress either cache; pre-load events replay",()=>{
  const gate=new WatchCacheGate(), current=snapshot(10,20),slow=snapshot(9,19);
  assert.equal(mergeWatchSnapshot(current,slow).counts.running,20);
  assert.equal(mergeWatchSnapshot(current,slow).latestSeq,10);
  assert.equal(applyWatchStreamEvent(current,{type:"counts",seq:10,countsRevision:19,counts:{running:19}}),current);
  assert.equal(applyWatchStreamEvent(current,{type:"counts",seq:10,countsRevision:20,counts:{running:1}}),current,"equal revisions never replace an applied counts value");
  gate.accept({type:"attention",seq:11,event:{id:"approval",seq:11,handled:false,createdAt:"2026-12-01"}});
  gate.accept({type:"counts",seq:11,countsRevision:21,counts:{running:21}});
  const loaded=gate.snapshot(undefined,current);assert.equal(loaded.events[0].id,"approval");assert.equal(loaded.counts.running,21);
  const next=gate.snapshot(loaded,slow);assert.equal(next.latestSeq,11);assert.equal(next.counts.running,21);
});

test("client idempotent retry reuses a pending timed-out RPC; transient rejection retries and abort stops",async()=>{
  const controller=new AbortController();let calls=0;
  const value=await retryRead(async()=>{if(++calls===1)throw Error("network temporarily unavailable");return 7;},controller.signal,{attempts:3,timeoutMs:20,baseMs:1});
  assert.equal(value,7);assert.equal(calls,2);
  const pending=deferred();calls=0;
  await assert.rejects(retryRead(()=>{calls++;return pending.promise;},controller.signal,{attempts:2,timeoutMs:5,baseMs:1}),/超时/);
  assert.equal(calls,1);pending.resolve(3);
  controller.abort();await assert.rejects(retryRead(async()=>{throw Error("should never run");},controller.signal));
});

test("category filter counts add up to All, keep handled history visible with pending first, and format subscription errors cleanly", () => {
  const mk = (id, category, handled, seq) => ({
    id, seq, agentId: `a-${id}`, agentTitle: `Agent ${id}`, provider: "codex",
    category, summary: `msg-${id}`, createdAt: `2026-12-06T00:00:0${seq}.000Z`, handled,
  });
  const events = [
    mk("1", "completed", true, 1),
    mk("2", "failed", true, 2),
    mk("3", "permission", true, 3),
    mk("4", "question", true, 4),
    mk("5", "failed", false, 5),
  ];
  assert.deepEqual(countWatchEventsForFilter(events, "pending"), { total: 1, pending: 1 });
  assert.deepEqual(countWatchEventsForFilter(events, "all"), { total: 5, pending: 1 });
  const perm = countWatchEventsForFilter(events, "permission");
  const ques = countWatchEventsForFilter(events, "question");
  const fail = countWatchEventsForFilter(events, "failed");
  const comp = countWatchEventsForFilter(events, "completed");
  assert.equal(perm.total + ques.total + fail.total + comp.total, countWatchEventsForFilter(events, "all").total);
  assert.deepEqual(fail, { total: 2, pending: 1 });
  assert.deepEqual(filterWatchEvents(events, "failed").map(e => e.id), ["5", "2"]);
  assert.deepEqual(filterWatchEvents(events, "completed").map(e => e.id), ["1"]);
  assert.deepEqual(filterWatchEvents(events, "pending").map(e => e.id), ["5"]);

  assert.equal(formatWatchSubscriptionNotice("live", null), null);
  assert.equal(formatWatchSubscriptionNotice("closed", null), "实时连接已断开，正在自动重连…");
  const reloadMsg = formatWatchSubscriptionNotice("error", new Error("Subscription is not available: paseo-watch.watch-events.subscribe.request"));
  assert.equal(reloadMsg, "观星台插件重载中，正在自动重连…");
  assert.doesNotMatch(reloadMsg, /paseo-watch|subscribe\.request|is not available/i);
  assert.equal(formatWatchSubscriptionNotice("error", new Error("request timed out")), "实时连接超时，正在自动重连…");
  assert.equal(formatWatchSubscriptionNotice("error", new Error("websocket disconnected")), "网络连接波动，正在自动重连…");
});

test("memory & handle hardening: botTargets TTL/cap, archive untrack, guardedRead grace eviction, media init recovery, and dispatch failure archive", async t => {
  const { store, dir } = fixture(t);
  const oldIso = new Date(Date.now() - 26 * 60 * 60_000).toISOString();
  const freshIso = new Date().toISOString();

  // 1. botTargets TTL (24h for terminal/stalled) + hard cap + milestones cleanup
  store.trackBotTarget({ serverId: null, agentId: "old-stalled", agentTitle: "Old", dispatchId: "d-old", phase: "stalled", dispatchedAt: freshIso, phaseUpdatedAt: freshIso });
  store.trackBotTarget({ serverId: null, agentId: "fresh-running", agentTitle: "Fresh", dispatchId: "d-fresh", phase: "running", dispatchedAt: freshIso, phaseUpdatedAt: freshIso });
  store.updateTarget(null, "old-stalled", { phase: "stalled", blockedReason: "timeout" });
  const pruned = store.pruneBotTargets(Date.now() + 25 * 60 * 60_000, 24 * 60 * 60_000, 200);
  assert.equal(pruned, 1);
  assert.equal(store.getBotTarget(null, "old-stalled"), undefined);
  assert.ok(store.getBotTarget(null, "fresh-running"));

  // Hard cap evicts oldest entries
  for (let i = 0; i < 6; i++) {
    const ts = new Date(Date.now() - (10 - i) * 60_000).toISOString();
    store.trackBotTarget({ serverId: null, agentId: `cap-${i}`, agentTitle: `Cap ${i}`, dispatchId: `d-cap-${i}`, phase: "completed", dispatchedAt: ts, phaseUpdatedAt: ts });
  }
  store.pruneBotTargets(Date.now(), 24 * 60 * 60_000, 4);
  assert.equal(Object.keys(store.state.botTargets).length, 4);
  assert.ok(store.getBotTarget(null, "fresh-running"), "active running target should be retained ahead of completed ones");

  // 2. agent.archive.after untracks botTargets
  const hooks = new Map();
  const monitor = new Monitor(store, () => WatchSettingsSchema.parse({}));
  monitor.register({ addHook: (name, fn) => hooks.set(name, fn) }, () => Promise.resolve());
  await hooks.get("agent.archive.after")({ agent: agent("fresh-running") }, { paseo: api() });
  assert.equal(store.getBotTarget(null, "fresh-running"), undefined);

  // 3. guardedRead evicts hung expired slot after grace TTL instead of wedging permanently
  const owner = {};
  await assert.rejects(guardedRead(owner, "hung-key", () => new Promise(() => {}), 10, undefined, 25), /超时/);
  await assert.rejects(guardedRead(owner, "hung-key", async () => "ok", 50, undefined, 25), /上次读取仍未结束/);
  await new Promise(resolve => setTimeout(resolve, 35));
  assert.equal(await guardedRead(owner, "hung-key", async () => "recovered", 50, undefined, 25), "recovered");

  // 4. RemoteHostWatcher drops cached client after 3 consecutive auxiliary timeouts
  let disposedRemote = 0;
  const watcher = new RemoteHostWatcher(store, () => WatchSettingsSchema.parse({}), async () => {});
  const fakeRemoteApi = { dispose: async () => { disposedRemote += 1; } };
  watcher.clients.set("remote-1", { api: fakeRemoteApi, origin: {}, signal: undefined });
  watcher.deferAuxiliary("remote-1", fakeRemoteApi, new Error("request timed out"));
  watcher.deferAuxiliary("remote-1", fakeRemoteApi, new Error("request timed out"));
  assert.equal(disposedRemote, 0);
  watcher.deferAuxiliary("remote-1", fakeRemoteApi, new Error("request timed out"));
  assert.equal(disposedRemote, 1);
  assert.equal(watcher.clients.has("remote-1"), false);
  watcher.dispose();

  // 5. WatchMedia clears rejected init promise and dispose never throws
  const blockedDir = join(dir, "media-file-blocker");
  writeFileSync(blockedDir, "not-a-dir");
  const media = new WatchMedia(store, () => WatchSettingsSchema.parse({}), watcher, blockedDir);
  await assert.rejects(media.init());
  assert.equal(media.initialized, undefined);
  await media.dispose();

  // 6. DutyBot.dispatch archives newly created worker when first send fails with a definite error
  let archivedCount = 0;
  store.botStatus(WatchSettingsSchema.parse({}), { botAgentId: "bot-1", botWorkspaceId: "ws-bot" });
  const bot = new DutyBot(store, () => WatchSettingsSchema.parse({}), monitor, new Actions(store, monitor, watcher, () => WatchSettingsSchema.parse({})), watcher, media);
  const dispatchApi = {
    hosts: { list: async () => ({ self: { serverId: "self", label: "self" }, hosts: [] }) },
    providers: {
      waitForReady: async () => ({ entries: [{ provider: "codex", enabled: true, status: "ready", modes: [{ id: "read-only" }] }] }),
      listModels: async () => ({ models: [{ id: "gpt-5.4", isDefault: true }] }),
    },
    workspaces: {
      list: async () => ({ entries: [{ id: "ws-1", name: "Proj" }] }),
      ref: () => ({
        refresh: async () => ({ id: "ws-1", name: "Proj" }),
        agents: {
          create: async ({ agentId }) => ({
            id: agentId,
            refresh: async () => ({ agent: agent(agentId, { modeId: "read-only" }) }),
            send: async () => { throw new Error("invalid prompt payload"); },
            archive: async () => { archivedCount += 1; },
          }),
        },
      }),
    },
    agents: {
      list: async () => ({ entries: [] }),
      ref: id => ({ id, address: { agentId: id }, refresh: async () => ({ agent: agent(id) }) }),
    },
  };
  await assert.rejects(
    bot.dispatch(dispatchApi, "bot-1", { workspaceId: "ws-1", title: "Worker", prompt: "hi", provider: "codex" }),
    /首条消息未获确认/,
  );
  assert.equal(archivedCount, 1);
  bot.dispose();
  store.dispose();
});

test("remote timeline reads stay bounded without wholeTurns, isolate slow agents from host client drops, and cap per-sync fan-out", async t => {
  const f = fixture(t);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 2_000_000 });
  t.mock.method(Math, "random", () => 1);
  const completed = Array.from({ length: 6 }, (_, i) =>
    agent(`done-${i}`, { status: "idle", requiresAttention: true, attentionReason: "finished", attentionTimestamp: "2026-12-17T08:00:00Z" }),
  );
  // Seed prior running observations so all 6 transition from running on the next sync.
  for (const a of completed) {
    f.store.saveObservation("work", a.id, { status: "running", updatedAt: "2026-12-17T07:59:00Z" });
  }
  const seenOpts = [];
  const refetchCounts = new Map();
  let disposed = 0;
  const peer = api(completed);
  peer.dispose = async () => { disposed++; };
  peer.agents.ref = id => ({
    id,
    refresh: async () => ({ agent: completed.find(a => a.id === id) }),
    send: async () => {},
    timeline: {
      append: async () => {},
      refetch: async opts => {
        seenOpts.push({ id, opts });
        refetchCounts.set(id, (refetchCounts.get(id) ?? 0) + 1);
        if (id === "done-0") throw Object.assign(new Error("request timed out"), { code: "DAEMON_REQUEST_TIMEOUT" });
        return { agentId: id, entries: [{ turnId: `t-${id}`, item: { type: "assistant_message", text: `ok ${id}` } }] };
      },
    },
  });
  let opens = 0;
  const local = api([], [{ ...host("work"), label: "WORK" }]);
  local.hosts.client = async () => { opens++; return peer; };

  await f.remote.syncAll(local);
  // 1) Bounded projected tail read (no wholeTurns: true).
  assert.ok(seenOpts.length > 0 && seenOpts.length <= 4, `expected <=4 timeline reads per sync, got ${seenOpts.length}`);
  for (const { opts } of seenOpts) {
    assert.equal(opts.wholeTurns, undefined);
    assert.equal(opts.projection, "projected");
    assert.equal(opts.direction, "tail");
    assert.ok(typeof opts.limit === "number" && opts.limit <= 32);
  }
  // 2) Single slow agent timeout does not poison host auxiliaryRetries or drop the shared client.
  assert.equal(f.remote.auxiliaryRetries.has("work"), false);
  assert.equal(disposed, 0);
  assert.equal(opens, 1);

  // 3) Repeated syncs within per-agent backoff do not hammer done-0 again, while picking up remaining capped agents.
  await f.remote.syncAll(local);
  assert.equal(refetchCounts.get("done-0"), 1, "slow agent stays in per-agent cooldown");
  assert.equal(refetchCounts.get("done-4"), 1);
  assert.equal(refetchCounts.get("done-5"), 1);
  assert.equal(disposed, 0);
  assert.equal(opens, 1);

  // 4) After 15s backoff expires, done-0 retries smoothly on the same cached client.
  t.mock.timers.tick(15_000);
  await f.remote.syncAll(local);
  assert.equal(refetchCounts.get("done-0"), 2);
  assert.equal(opens, 1);
});

test("getProjectThread reuses RemoteHostWatcher cached workspaces without opening extra remote host routes", async t => {
  const { getProjectThread } = await import("../server/project-thread.ts");
  const f = fixture(t);
  const remoteKey = f.store.projectKey("work", "ws-work");
  f.store.add({ serverId: "work", agentId: "a1", agentTitle: "A1", workspaceId: "ws-work", workspaceName: "OldName", category: "completed", summary: "done" });
  const peer = api([], []);
  peer.workspaces.list = async () => ({ entries: [{ id: "ws-work", name: "LiveWorkProj", workspaceDirectory: "C:\\work\\proj", status: "active" }] });
  let opens = 0;
  const local = api([], [{ ...host("work"), label: "WORK" }]);
  local.hosts.client = async () => { opens++; return peer; };

  await f.remote.syncAll(local);
  assert.equal(opens, 1);

  // Multiple getProjectThread calls with remoteHosts must reuse cached workspaces with zero extra hosts.client opens.
  for (let i = 0; i < 4; i++) {
    const res = await getProjectThread(f.store, local, { limit: 1 }, f.remote);
    const proj = res.projects.find(p => p.projectKey === remoteKey);
    assert.equal(proj?.workspaceName, "LiveWorkProj");
  }
  assert.equal(opens, 1, "getProjectThread must not spawn throwaway hosts.route.open.request calls");
});
