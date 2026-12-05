import "./backend-loader.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { guardedRead, NetworkBudget } = await import("../server/network.ts");
const { Store } = await import("../server/store.ts");
const { Monitor } = await import("../server/monitor.ts");
const { RemoteHostWatcher } = await import("../server/remote-hosts.ts");
const { Actions } = await import("../server/actions.ts");
const { DutyBot } = await import("../server/bot.ts");
const { WatchSettingsSchema } = await import("../shared/contracts.ts");
const { listActiveAgents } = await import("../server/activity.ts");
const { retryRead } = await import("../shared/network.ts");
const { WatchCacheGate, mergeWatchSnapshot, applyWatchStreamEvent } = await import("../client/watchTypes.ts");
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

test("slow host publishes healthy peers before its deadline; timeout aging runs even while reads fail", async t => {
  const f = fixture(t); t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 2_000_000 });
  const stalled = deferred(), slow = api(), healthy = api([agent("working", { status: "running" })]);
  slow.agents.list = () => stalled.promise;
  const local = api([], [host("slow"),host("healthy")]); local.hosts.client = async sid => sid === "slow" ? slow : healthy;
  const target = f.store.trackBotTarget({ serverId: "slow", agentId: "old", agentTitle: "old", phase: "accepted", dispatchedAt: new Date(Date.now()-31_000).toISOString() });
  const sync = f.remote.syncAll(local); await tick();
  assert.equal(f.remote.getHosts().find(h => h.serverId === "healthy").running, 1);
  healthy.agents.list = async () => ({ entries: [agent("working"),agent("next")].map(agent => ({agent})), pageInfo: {hasMore:false} });
  const nextCycle = f.remote.syncAll(local); await tick();
  assert.equal(f.remote.getHosts().find(h=>h.serverId==="healthy").totalActive,2,"a second healthy refresh proceeds while the first host is still stuck");
  assert.equal(f.store.getBotTarget("slow","old").phase, "stalled");
  assert.equal(f.store.getBotTarget("slow","old").dispatchId, target.dispatchId);
  t.mock.timers.tick(10_000); await Promise.all([sync,nextCycle]);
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

test("business read failure degrades tracked running work on both local and remote hosts",async t=>{
  const f=fixture(t),local=api([agent("a",{status:"running"})]);
  f.store.trackBotTarget({agentId:"a",agentTitle:"a",phase:"running"});
  f.store.setLocalLiveCounts(1,1);
  local.agents.list=async()=>{throw Object.assign(Error("daemon timed out"),{code:"DAEMON_REQUEST_TIMEOUT"});};
  await f.monitor.reconcile(local);assert.equal(f.store.getBotTarget(null,"a").phase,"stalled");
  assert.equal(f.store.counts().hosts.find(h=>h.serverId==="self").stale,true);
  assert.equal(f.store.counts().running,0);
  const peer=api();peer.agents.list=local.agents.list;
  const origin=api([],[host("peer")]);origin.hosts.client=async()=>peer;
  f.store.trackBotTarget({serverId:"peer",agentId:"b",agentTitle:"b",phase:"running"});
  const uncertain=f.store.trackBotTarget({serverId:"peer",agentId:"c",agentTitle:"c",phase:"stalled",blockedReason:"消息确认不明，请核对",messageId:"stable"});
  await f.remote.syncAll(origin);assert.equal(f.store.getBotTarget("peer","b").phase,"stalled");
  assert.equal(f.store.getBotTarget("peer","c").messageId,uncertain.messageId);assert.match(f.store.getBotTarget("peer","c").blockedReason,/确认不明/);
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

test("receipt outbox persists failures, retries with one message ID and removes only acknowledged receipts", async t => {
  const f=fixture(t), local=api(), ids=[];let fails=true;
  local.agents.ref=()=>({send:async(_,options)=>{ids.push(options.messageId);if(fails)throw Error("offline");}});
  const id="7f905ff1-16a7-4702-b084-d0bcf67abc26";
  f.store.enqueueReceipt(id,"bot","receipt");await f.bot.flushReceipts(local);
  assert.equal(new Store(f.path).state.receiptOutbox[0].attempts,1);
  await f.bot.flushReceipts(local);assert.equal(ids.length,1);
  f.store.updateReceipt(id,{attempts:1,nextAttemptAt:0});fails=false;
  await f.bot.flushReceipts(local);assert.deepEqual(ids,[id,id]);assert.equal(new Store(f.path).state.receiptOutbox.length,0);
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
