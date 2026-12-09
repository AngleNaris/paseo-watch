import "./backend-loader.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { Store } = await import("../server/store.ts");
const { Monitor } = await import("../server/monitor.ts");
const { RemoteHostWatcher } = await import("../server/remote-hosts.ts");
const { DutyBot } = await import("../server/bot.ts");
const { Actions } = await import("../server/actions.ts");
const { WatchSettingsSchema } = await import("../shared/contracts.ts");

function fixture(t, remote, autoForwardToBot = true) {
  const dir = mkdtempSync(join(tmpdir(), "watch-recovery-"));
  t.after(() => { instances.forEach(i => i.dispose()); rmSync(dir, { recursive: true, force: true }); });
  const path = join(dir, "state.json"), sid = remote ? "remote" : null;
  const settings = WatchSettingsSchema.parse({ autoForwardToBot, completedAutoArchiveMinutes: 0 });
  const a = { id: "parent", title: "Parent", workspaceId: "project", provider: "codex", status: "running",
    labels: {}, metadata: {}, activeTurn: { turnId: "turn-1" }, pendingPermissions: [], requiresAttention: false,
    attentionTimestamp: null, updatedAt: "2026-12-05T01:00:00Z" };
  const child = { ...a, id: "child", labels: { "paseo.parent-agent-id": "parent" } };
  const records = [a, child], deliveries = [], attempts = [];
  let rows = [{ turnId: "turn-1", item: { type: "assistant_message", text: "same result" } }];
  let failRead = false, failSend = false;
  const botAgent = { ...a, id: "bot", status: "idle", activeTurn: null, metadata: { "paseoWatch.role": "duty-bot" } };
  const directory = { self: { serverId: "self", label: "Local" }, hosts: remote ?
    [{ serverId: "remote", label: "Remote", enabled: true, status: "online" }] : [] };
  const api = (agents, hostDirectory) => ({
    hosts: { list: async () => hostDirectory },
    agents: { list: async () => ({ entries: agents.map(agent => ({ agent })), pageInfo: { hasMore: false } }),
      ref: id => ({ refresh: async () => ({ agent: id === "bot" ? botAgent : agents.find(a => a.id === id) }),
        send: async (_, options) => {
          assert.equal(id, "bot"); attempts.push(options.messageId);
          if (failSend) throw Error("ack lost");
          deliveries.push(options.messageId);
        },
        timeline: { append: async () => {}, refetch: async () => {
          if (failRead) throw Error("tail unavailable");
          return { entries: rows };
        } } }) },
    workspaces: { list: async () => ({ entries: [] }), ref: () => ({ refresh: async () => null }) },
    dispose: async () => {},
  });
  const local = api(remote ? [] : records, directory), destination = remote ? api(records, { self: { serverId: "remote" }, hosts: [] }) : local;
  local.hosts.client = async () => destination;
  const instances = [];
  const create = () => {
    const store = new Store(path);
    store.rememberSelf("self");
    let bot;
    const forward = (api, payload) => bot.forwardReplyToBot(api, payload);
    const monitor = new Monitor(store, () => settings, forward);
    const watcher = new RemoteHostWatcher(store, () => settings, forward);
    bot = new DutyBot(store, () => settings, monitor, new Actions(store, monitor, watcher, () => settings), watcher);
    const hooks = new Map();
    monitor.register({ addHook: (name, fn) => hooks.set(name, fn) }, () => Promise.resolve());
    const instance = { store, monitor, watcher, bot,
      scan: () => remote ? watcher.syncAll(local) : monitor.reconcile(local),
      emit: (name, payload) => hooks.get(name)(payload, { paseo: local }),
      dispose: () => { watcher.dispose(); bot.dispose(); store.dispose(); } };
    instances.push(instance);
    return instance;
  };
  t.after(() => instances.forEach(i => i.dispose()));
  const first = create();
  first.store.botStatus(settings, { botAgentId: "bot", botWorkspaceId: "bot-project" });
  const finish = (n = 1) => {
    for (const agent of records) Object.assign(agent, { status: "idle", activeTurn: null, requiresAttention: true,
      attentionReason: "finished", attentionTimestamp: `2026-12-05T01:0${n}:00Z`, updatedAt: `2026-12-05T01:0${n}:00Z` });
    rows = [{ turnId: `turn-${n}`, item: { type: "assistant_message", text: "same result" } }];
  };
  return { first, create, finish, a, child, records, settings, deliveries, attempts, path, sid, directory,
    setRows: value => { rows = value; }, failRead: value => { failRead = value; }, failSend: value => { failSend = value; } };
}

for (const remote of [false, true]) {
  const host = remote ? "remote" : "local";
  test(`${host}: first cold snapshot and unchanged reload never replay historical finished agents`, async t => {
    const f = fixture(t, remote); f.finish();
    await f.first.scan(); await f.first.scan();
    assert.equal(f.first.store.state.events.length, 0); assert.equal(f.deliveries.length, 0);
    assert.ok(new Store(f.path).state.lastSeenAt);
    f.first.dispose(); const reloaded = f.create(); await reloaded.scan();
    assert.equal(reloaded.store.state.events.length, 0); assert.equal(f.deliveries.length, 0);
    f.a.updatedAt = "2026-12-05T01:09:00Z"; await reloaded.scan();
    assert.equal(f.deliveries.length, 0, "metadata updates must not replay the historical output");
  });

  for (const forwarding of [false, true]) test(`${host}: reload recovers running -> finished exactly once (forward=${forwarding})`, async t => {
    const f = fixture(t, remote, forwarding);
    await f.first.scan();
    assert.equal(new Store(f.path).observation(f.sid, "parent").status, "running");
    f.first.dispose(); f.finish();
    const recovered = f.create(); await recovered.scan(); await recovered.scan();
    assert.equal(recovered.store.state.events.length, 1);
    assert.equal(recovered.store.state.events[0].agentId, "parent");
    assert.equal(f.deliveries.length, forwarding ? 1 : 0);
    assert.equal(recovered.store.state.events[0].handled, forwarding);
    recovered.dispose(); const again = f.create(); await again.scan();
    assert.equal(again.store.state.events.length, 1); assert.equal(f.deliveries.length, forwarding ? 1 : 0);
  });

  test(`${host}: two foreground rounds survive consuming the first dispatch callback and filter children`, async t => {
    const f = fixture(t, remote), h = f.first;
    h.store.trackBotTarget({ serverId: f.sid, agentId: "parent", agentTitle: "Parent", initialAttention: null });
    await h.scan(); f.finish(); await h.scan();
    assert.equal(f.deliveries.length, 1); assert.equal(h.store.getBotTarget(f.sid, "parent"), undefined);
    for (const a of [f.a, f.child]) Object.assign(a, { status: "running", activeTurn: { turnId: "turn-2" } });
    await h.scan(); f.finish(2); await h.scan(); await h.scan();
    assert.equal(f.deliveries.length, 2); assert.equal(new Set(f.deliveries).size, 2);
    assert.deepEqual(h.store.state.events.map(e => e.turnId).sort(), ["turn-1", "turn-2"]);
    assert.ok(h.store.state.events.every(e => e.agentId === "parent"));
    assert.equal(new Store(f.path).dispatches()[0].phase, "completed");
  });

  test(`${host}: missing turn IDs and unchanged timestamps/text still distinguish observed foreground rounds`, async t => {
    const f = fixture(t, remote), h = f.first;
    f.a.activeTurn = null; await h.scan();
    f.finish(); f.a.attentionTimestamp = null; f.setRows([{ item: { type: "assistant_message", text: "same result" } }]);
    await h.scan(); assert.equal(f.deliveries.length, 1);
    f.a.status = "running"; await h.scan();
    f.a.status = "idle"; await h.scan(); await h.scan();
    assert.equal(f.deliveries.length, 2);
    assert.deepEqual(h.store.state.events.map(e => e.turnId).sort(), ["watch-run:1", "watch-run:2"]);
  });

  test(`${host}: new attention recovers an entirely missed round, including identical text and reused timeline ID`, async t => {
    const f = fixture(t, remote), h = f.first;
    f.finish(); await h.scan(); // historical baseline
    f.finish(2); await h.scan(); assert.equal(f.deliveries.length, 1);
    f.finish(3); f.setRows([{ turnId: "turn-2", item: { type: "assistant_message", text: "same result" } }]);
    await h.scan(); await h.scan(); assert.equal(f.deliveries.length, 2);
  });

  test(`${host}: updated output without a timestamp or turn ID is captured once`, async t => {
    const f = fixture(t, remote), h = f.first;
    await h.scan(); f.finish(); f.a.attentionTimestamp = null;
    f.setRows([{ item: { type: "assistant_message", text: "first answer" } }]); await h.scan();
    f.a.updatedAt = "2026-12-05T01:05:00Z";
    f.setRows([{ item: { type: "assistant_message", text: "second answer" } }]);
    await h.scan(); await h.scan(); assert.equal(f.deliveries.length, 2);
  });

  test(`${host}: a new completed agent appearing after a known host watermark is recovered`, async t => {
    const f = fixture(t, remote), h = f.first;
    f.records.length = 0; await h.scan();
    f.finish(); f.a.status = "idle"; f.a.activeTurn = null; f.a.requiresAttention = true;
    f.a.attentionReason = "finished"; f.a.attentionTimestamp = new Date(Date.now() + 1000).toISOString();
    f.records.push(f.a); await h.scan(); await h.scan();
    assert.equal(f.deliveries.length, 1);
  });

  test(`${host}: repeated run with an unchanged attention timestamp and reused turn ID has its own receipt`, async t => {
    const f = fixture(t, remote), h = f.first;
    await h.scan(); f.finish(); await h.scan();
    f.a.status = "running"; f.a.activeTurn = { turnId: "turn-1" }; await h.scan();
    f.a.status = "idle"; f.a.activeTurn = null; await h.scan(); await h.scan();
    assert.equal(f.deliveries.length, 2); assert.equal(new Set(f.deliveries).size, 2);
  });

  test(`${host}: failed tail fetch remains pending across reload and retries without losing the completion`, async t => {
    const f = fixture(t, remote), h = f.first;
    await h.scan(); f.finish(); f.failRead(true); await h.scan();
    assert.equal(f.deliveries.length, 0); assert.equal(h.store.state.events.length, 0);
    assert.equal(new Store(f.path).observation(f.sid, "parent").pendingCompletion, true);
    h.dispose(); f.failRead(false); const reloaded = f.create(); await reloaded.scan(); await reloaded.scan();
    assert.equal(f.deliveries.length, 1); assert.equal(reloaded.store.state.events.length, 1);
  });

  test(`${host}: completion waits for a lagging timeline to catch up, including across reload`, async t => {
    const f = fixture(t, remote), h = f.first;
    await h.scan(); f.finish(); await h.scan();
    f.a.status = "running"; f.a.activeTurn = { turnId: "turn-2" }; await h.scan();
    f.finish(2); f.setRows([{ turnId: "turn-1", item: { type: "assistant_message", text: "same result" } }]);
    await h.scan(); assert.equal(f.deliveries.length, 1);
    assert.equal(new Store(f.path).observation(f.sid, "parent").pendingTurnId, "turn-2");
    h.dispose(); const reloaded = f.create(); await reloaded.scan(); assert.equal(f.deliveries.length, 1);
    f.setRows([{ turnId: "turn-2", item: { type: "assistant_message", text: "final result" } }]);
    await reloaded.scan(); await reloaded.scan(); assert.equal(f.deliveries.length, 2);
    assert.equal(reloaded.store.state.events[0].detail, "final result");
  });

  test(`${host}: a successful empty tail remains pending until the actual reply arrives`, async t => {
    const f = fixture(t, remote), h = f.first;
    await h.scan(); f.finish(); f.setRows([]); await h.scan();
    assert.equal(f.deliveries.length, 0); assert.equal(h.store.state.events.length, 0);
    assert.equal(h.store.observation(f.sid, "parent").pendingCompletion, true);
    h.dispose(); const reloaded = f.create();
    f.setRows([{ turnId: "turn-1", item: { type: "assistant_message", text: "actual reply" } }]);
    await reloaded.scan(); await reloaded.scan();
    assert.equal(f.deliveries.length, 1); assert.equal(reloaded.store.state.events[0].detail, "actual reply");
  });

  test(`${host}: failed Bot delivery retries after reload with the same daemon message ID`, async t => {
    const f = fixture(t, remote), h = f.first;
    await h.scan(); f.finish(); f.failSend(true); await h.scan();
    assert.equal(f.deliveries.length, 0); assert.equal(h.store.state.events[0].handled, false);
    h.dispose(); f.failSend(false); const reloaded = f.create(); await reloaded.scan(); await reloaded.scan();
    assert.equal(f.deliveries.length, 1); assert.equal(new Set(f.attempts).size, 1);
    assert.equal(reloaded.store.state.events.length, 1);
  });

  test(`${host}: a tracked completion retries a failed tail without automatic notifications`, async t => {
    const f = fixture(t, remote, false), h = f.first;
    f.settings.notifyOnCompleted = false;
    h.store.trackBotTarget({ serverId: f.sid, agentId: "parent", agentTitle: "Parent", initialAttention: null });
    await h.scan(); f.finish(); f.a.attentionTimestamp = null;
    f.failRead(true); await h.scan();
    assert.equal(f.deliveries.length, 0);
    assert.equal(h.store.getBotTarget(f.sid, "parent").phase, "running");
    h.dispose(); f.failRead(false); const reloaded = f.create(); await reloaded.scan();
    assert.equal(f.deliveries.length, 1); assert.equal(reloaded.store.getBotTarget(f.sid, "parent"), undefined);
  });

  test(`${host}: status-only running snapshots advance accepted dispatches, preserving queued ownership`, async t => {
    const f = fixture(t, remote), h = f.first; f.a.activeTurn = null;
    h.store.trackBotTarget({ serverId: f.sid, agentId: "parent", agentTitle: "Parent" });
    await h.scan(); assert.equal(h.store.getBotTarget(f.sid, "parent").phase, "running");
    assert.ok(h.store.getBotTarget(f.sid, "parent").startedAt);
    h.store.trackBotTarget({ serverId: f.sid, agentId: "parent", agentTitle: "Parent", phase: "queued", queuedBehindTurn: true });
    await h.scan(); assert.equal(h.store.getBotTarget(f.sid, "parent").phase, "queued");
  });
}

test("remote: offline cache purge retains durable cursors and reconnect backfills once", async t => {
  const f = fixture(t, true), h = f.first; await h.scan();
  f.directory.hosts[0].status = "offline"; await h.scan();
  assert.equal(h.watcher.getCachedRemoteActiveAgents().length, 0);
  assert.equal(new Store(f.path).observation("remote", "parent").status, "running");
  f.finish(); f.directory.hosts[0].status = "online"; await h.scan(); await h.scan();
  assert.equal(f.deliveries.length, 1); assert.equal(h.store.state.events.length, 1);
  f.directory.hosts[0].status = "offline"; await h.scan();
  f.directory.hosts[0].status = "online"; await h.scan(); assert.equal(f.deliveries.length, 1);
});

test("local: before hook persists a run even before any snapshot, then restart recovers completion", async t => {
  const f = fixture(t, false), h = f.first;
  await h.emit("agent.turn.before", { agent: f.a, turnId: "turn-1" });
  h.dispose(); f.finish(); const reloaded = f.create(); await reloaded.scan();
  await reloaded.emit("agent.turn.after", { agent: f.a, turnId: "turn-1", outcome: { kind: "completed" } });
  assert.equal(f.deliveries.length, 1); assert.equal(reloaded.store.state.events.length, 1);
});

test("local: a stale snapshot cannot overwrite a newer before hook", async t => {
  const f = fixture(t, false), h = f.first;
  f.finish(); await h.scan();
  const original = h.monitor.localActivity.bind(h.monitor);
  let entered, release;
  const reading = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  h.monitor.localActivity = async (...args) => {
    const snapshot = await original(...args); entered(); await gate; return snapshot;
  };
  const scan = h.scan(); await reading;
  await h.emit("agent.turn.before", { agent: f.a, turnId: "turn-2" });
  release(); await scan;
  assert.equal(h.store.observation(null, "parent").status, "running");
  assert.equal(h.store.observation(null, "parent").activeTurnId, "turn-2");
  h.monitor.localActivity = original;
  f.finish(2); await h.scan(); assert.equal(f.deliveries.length, 1);
});

test("local: a completion hook receiving an empty tail defers its dispatch callback to reconciliation", async t => {
  const f = fixture(t, false, false), h = f.first;
  h.store.trackBotTarget({ agentId: "parent", agentTitle: "Parent", initialAttention: null });
  await h.emit("agent.turn.before", { agent: f.a, turnId: "turn-1" });
  f.finish(); f.setRows([]);
  await h.emit("agent.turn.after", { agent: f.a, turnId: "turn-1", outcome: { kind: "completed" } });
  assert.equal(f.deliveries.length, 0); assert.equal(h.store.getBotTarget(null, "parent").phase, "running");
  f.setRows([{ turnId: "turn-1", item: { type: "assistant_message", text: "actual reply" } }]);
  await h.scan(); assert.equal(f.deliveries.length, 1);
});

test("local: the first snapshot binds a hook receipt to delayed attention metadata without hiding the next round", async t => {
  const f = fixture(t, false), h = f.first;
  f.a.status = "idle"; f.a.activeTurn = null;
  await h.emit("agent.turn.after", { agent: f.a, turnId: "turn-1", outcome: { kind: "completed" } });
  f.finish(); await h.scan(); await h.scan(); assert.equal(f.deliveries.length, 1);
  f.finish(2); f.setRows([{ turnId: "turn-1", item: { type: "assistant_message", text: "same result" } }]);
  await h.scan(); assert.equal(f.deliveries.length, 2);
});

test("local: pruning handled events and evicting delivery receipts cannot replay the latest completed hook", async t => {
  const f = fixture(t, false), h = f.first;
  f.finish();
  await h.emit("agent.turn.after", { agent: f.a, turnId: "turn-1", outcome: { kind: "completed" } });
  h.store.clearHandled();
  for (let i = 0; i < 201; i++) h.store.rememberForward(null, `other-${i}`, "other");
  assert.equal(h.store.wasForwarded(null, "parent", "turn:turn-1:completed"), false);
  h.dispose(); const reloaded = f.create();
  await reloaded.emit("agent.turn.after", { agent: f.a, turnId: "turn-1", outcome: { kind: "completed" } });
  await reloaded.scan(); assert.equal(f.deliveries.length, 1); assert.equal(reloaded.store.state.events.length, 0);
});

test("legacy state without monitoring fields migrates to a silent baseline without losing existing state", async t => {
  const f = fixture(t, false); f.first.dispose();
  const data = JSON.parse(readFileSync(f.path, "utf8"));
  for (const key of ["monitorCursors", "monitorHosts", "lastSeenAt"]) delete data[key];
  writeFileSync(f.path, JSON.stringify(data));
  f.finish(); const migrated = f.create(); await migrated.scan();
  assert.equal(migrated.store.storageError, null); assert.equal(migrated.store.state.botAgentId, "bot");
  assert.equal(f.deliveries.length, 0); assert.ok(new Store(f.path).hostLastSeen(null));
});
