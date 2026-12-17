import "./backend-loader.mjs";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import assert from "node:assert/strict";
import test from "node:test";
import { QueryObserver } from "@tanstack/react-query";
import { createRuntime } from "./client-network-runtime.mjs";
import { createSurface } from "./global-network-runtime.mjs";
registerHooks({resolve(specifier,context,next){
  if(context.parentURL?.endsWith("/client/WatchtowerScreen.tsx")&&["react","react-native","@getpaseo/plugin/client","@getpaseo/plugin/client/ui","@tanstack/react-query"].includes(specifier))return {url:new URL("./client-network-runtime.mjs",import.meta.url).href,shortCircuit:true};
  if(context.parentURL?.endsWith("/client/useWatchStore.ts")&&["react","@getpaseo/plugin/client","@tanstack/react-query"].includes(specifier))return {url:new URL("./client-network-runtime.mjs",import.meta.url).href,shortCircuit:true};
  if(context.parentURL?.endsWith("/index.client.tsx")&&specifier.startsWith("./client/")&&!/useWatchStore|watchTypes/.test(specifier))return {url:new URL("./global-network-runtime.mjs",import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
},load(url,context,next){if(/(?:index[.]client|WatchtowerScreen)[.]tsx$/.test(url))return {format:"module",shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(url),"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}}).outputText};return next(url,context);}});
const { useWatchStore, watchStateQueryKey, useWatchStreamSync, watchSnapshotSharing, useWatchStreamBusSync, publishWatchStreamEvent } = await import("../client/useWatchStore.ts");
const { applyWatchStreamEvent, countWatchEventsForFilter, filterWatchEvents } = await import("../client/watchTypes.ts");
const { default: contribute } = await import("../index.client.tsx");
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
const tick=()=>new Promise(r=>setImmediate(r));
const snapshot=(seq=0,revision=0)=>({latestSeq:seq,countsRevision:revision,counts:{running:revision,countsRevision:revision},events:[],botMessages:[],providers:[],unreadCount:0,botStatus:{}});

test("history windows stay bounded through replay and repeated older pages without slicing media", async () => {
  const { threadWindow, THREAD_WINDOW, THREAD_PAGE, BOT_MESSAGE_LIMIT } = await import("../shared/history-window.ts");
  const media = "```watch-media\n{\"path\":\"/work/preview.png\"}\n```";
  let items = [], state = snapshot();
  const stream = seq => ({ type: "bot_message", message: { id: String(seq), seq, text: media }, seq });
  for (let seq = 1; seq <= 3000; seq++) state = applyWatchStreamEvent(state, stream(seq));
  state = applyWatchStreamEvent(state, stream(1));
  state = applyWatchStreamEvent(state, stream(3000));
  assert.equal(state.botMessages.length, BOT_MESSAGE_LIMIT);
  assert.equal(state.botMessages.at(-1).seq, 3000);
  const page = start => Array.from({ length: THREAD_PAGE }, (_, i) => ({ messageId: String(start + i), text: media }));
  for (let i = 60; i > 0; i--) {
    const older = page(i * THREAD_PAGE);
    items = threadWindow(items, [...older, older[0]], true);
    assert.equal(items[0].messageId, older[0].messageId);
    assert.ok(items.length <= THREAD_WINDOW);
    assert.equal(new Set(items.map(item => item.messageId)).size, items.length);
    assert.ok(items.every(item => item.text === media));
  }
  assert.deepEqual(threadWindow(items, page(5000), false), page(5000));
});

// Drive both production subscription callbacks and TanStack's final cache write independently.
function decisionFixture(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const runtime = createRuntime();
  const client = runtime.queryClient;
  const invalidations = runtime.invalidated;
  let host = "decisions-A";
  runtime.render(() => {
    useWatchStreamBusSync(host);
    return useWatchStore(host);
  });
  t.after(() => runtime.dispose());
  const options = () => runtime.queries.find(q => q.queryKey[1] === "project-meta");
  const ids = () => (client.getQueryData(options().queryKey)?.decisions ?? []).map(d => d.id);
  const emit = (source, event) => source === "queue"
    ? runtime.subscription.onEvent(event) : publishWatchStreamEvent(host, event);
  const frame = (source, seq, id, status = "open") => emit(source, {
    type: "decision_updated", seq, decision: { id, status, createdAt: "2026-12-10" },
  });
  const pendingRead = () => {
    const hold = deferred();
    runtime.rpc.set("watch.get-project-thread", () => hold.promise);
    const read = client.fetchQuery({ ...options(), staleTime: 0 });
    return async (seq, decisions = []) => {
      hold.resolve({ ok: true, snapshotSeq: seq, projects: [], decisions });
      await read;
    };
  };
  const visible = (...expected) => assert.deepEqual(ids(), expected);
  const fresh = () => { frame("queue", 43, "fresh"); visible("fresh"); };
  return { runtime, client, options, visible, fresh, pendingRead, frame, invalidations,
    resume: seq => emit("sidebar", { type: "counts", subscriptionStart: true, seq, counts: {} }),
    switchHost: () => { host = "decisions-B"; runtime.render(); },
  };
}

test("a current empty decision snapshot rejects every historical frame from both subscriptions", async t => {
  const f = decisionFixture(t);
  await f.pendingRead()(42);
  f.visible();
  f.frame("sidebar", 40, "old"); f.visible();
  f.frame("queue", 41, "old", "resolving"); f.visible();
  f.frame("sidebar", 42, "old", "resolved"); f.visible();
  f.fresh();
});

test("cold decision replay is invisible while the first snapshot is pending", async t => {
  const f = decisionFixture(t);
  const finish = f.pendingRead();
  f.frame("queue", 40, "old"); f.visible();
  f.frame("sidebar", 42, "old", "dismissed"); f.visible();
  f.frame("queue", 43, "fresh"); f.visible();
  await finish(42); f.visible("fresh");
  f.frame("sidebar", 40, "old"); f.visible("fresh");
});

test("a terminal decision survives a late open, duplicate frames and an older RPC", async t => {
  const f = decisionFixture(t);
  await f.pendingRead()(39);
  const stale = f.pendingRead();
  f.frame("sidebar", 40, "old"); f.visible("old");
  f.frame("queue", 42, "old", "superseded"); f.visible();
  f.frame("sidebar", 40, "old"); f.visible();
  f.frame("sidebar", 42, "old"); f.visible();
  await stale(40, [{ id: "old", status: "open" }]); f.visible();
  assert.equal(f.client.getQueryData(f.options().queryKey).decisionRecords[0].status, "superseded");
  await f.pendingRead()(42); f.visible();
  await f.pendingRead()(40, [{ id: "old", status: "open" }]); f.visible();
  f.fresh();
});

test("a resume counts frame and live transition refresh decisions even when full already reached 42", async t => {
  const f = decisionFixture(t);
  await f.pendingRead()(38, [{ id: "missed-close", status: "open" }]);
  f.client.setQueryData(watchStateQueryKey("decisions-A", true), snapshot(42));
  f.runtime.status = "error"; f.runtime.render();
  const stale = f.pendingRead();
  f.frame("sidebar", 40, "old"); f.visible("missed-close");
  f.resume(42);
  const refreshed = () => f.invalidations.some(key => key[1] === "project-meta");
  assert.ok(refreshed(), "transparent resume invalidates project-meta");
  f.invalidations.length = 0;
  f.runtime.status = "live"; f.runtime.render();
  assert.ok(refreshed(), "explicit reconnect invalidates project-meta");
  f.frame("queue", 40, "old"); f.visible("missed-close");
  await stale(40, [{ id: "old", status: "open" }]); f.visible("missed-close");
  const latest = f.pendingRead();
  f.frame("sidebar", 43, "fresh"); f.visible("missed-close");
  await latest(42); f.visible("fresh");
  f.frame("sidebar", 40, "old"); f.visible("fresh");
  f.invalidations.length = 0;
  t.mock.timers.tick(15_000);
  assert.ok(refreshed(), "poll repairs a missed decision when the SDK stays live");
});

test("switching hosts never exposes the previous host's cached decision as placeholder", async t => {
  const f = decisionFixture(t);
  f.client.setQueryDefaults(["paseo-watch", "project-meta"], { placeholderData: previous => previous });
  await f.pendingRead()(41, [{ id: "only-A", status: "open" }]);
  const observer = new QueryObserver(f.client, f.options());
  const unsubscribe = observer.subscribe(() => {});
  t.after(unsubscribe);
  f.visible("only-A");
  f.switchHost();
  const finish = f.pendingRead();
  observer.setOptions(f.options());
  assert.deepEqual(observer.getCurrentResult().data?.decisions ?? [], []);
  f.visible();
  publishWatchStreamEvent("decisions-A", { type: "decision_updated", seq: 42, decision: { id: "only-A", status: "open" } });
  f.visible();
  await finish(42); f.visible();
  f.fresh();
});

test("all mutation success callbacks remain bound to their source host after a host switch",async t=>{
  const names=["replyMutation","resolvePermissionMutation","dismissEventMutation","clearHandledMutation","updateBotConfigMutation","ensureNativeBotMutation","saveBotPersonaMutation","upsertMemoryMutation","deleteMemoryMutation","answerDecisionMutation","dismissDecisionMutation","sendBotReplyMutation"];
  for(let i=0;i<names.length;i++){
    const runtime=createRuntime();t.after(()=>runtime.dispose());let host="origin";const pending=deferred();
    // Obtain the actual contract names from the live hook boundaries rather than mirroring names.
    const model=runtime.render(()=>useWatchStore(host));
    runtime.mutations[i].options.mutationFn=()=>pending.promise;
    for(const full of [true,false]){runtime.queryClient.setQueryData(watchStateQueryKey("origin",full),snapshot());runtime.queryClient.setQueryData(watchStateQueryKey("destination",full),snapshot());}
    const work=model[names[i]].mutateAsync({});host="destination";runtime.render();
    pending.resolve({ok:true,event:{id:"event",seq:1,handled:false,createdAt:"2026-12-01"},botStatus:{botAgentId:"origin-bot"}});await work;
    for(const full of [true,false])assert.deepEqual(runtime.queryClient.getQueryData(watchStateQueryKey("destination",full)),snapshot(),names[i]);
    assert.ok(runtime.invalidated.every(key=>key[2]!=="destination"),names[i]);
    runtime.dispose();
  }
});

test("transparent live recovery compensates both cache variants without a closed transition",async t=>{
  t.mock.timers.enable({apis:["setInterval","setTimeout"]});
  const runtime=createRuntime();t.after(()=>runtime.dispose());runtime.render(()=>useWatchStreamSync("transparent"));
  assert.equal(runtime.subscription.input.sinceSeq,0);
  runtime.subscription.onEvent({type:"counts",seq:12,countsRevision:3,counts:{running:1}});
  assert.ok(runtime.invalidated.some(key=>key[3]==="full"));assert.ok(runtime.invalidated.some(key=>key[3]==="lite"));
  runtime.invalidated.length=0;t.mock.timers.tick(15000);
  assert.equal(runtime.status,"live");assert.ok(runtime.invalidated.some(key=>key[3]==="full"));assert.ok(runtime.invalidated.some(key=>key[3]==="lite"));
});

test("terminal subscription retry resumes from the latest applied cursor instead of the cold-start cursor",async t=>{
  t.mock.timers.enable({apis:["setTimeout","setInterval"]});
  const runtime=createRuntime();t.after(()=>runtime.dispose());runtime.render(()=>useWatchStreamSync("recover"));
  runtime.queryClient.setQueryData(watchStateQueryKey("recover",true),snapshot(17,7));
  runtime.status="error";runtime.render();t.mock.timers.tick(501);
  assert.equal(runtime.subscription.input.sinceSeq,17);assert.equal(runtime.subscription.input.recoveryEpoch,1);
});

test("final structural sharing rejects a snapshot which resolves after a newer stream write",()=>{
  const share=watchSnapshotSharing("snapshot-race");
  const before=snapshot(4,8),newer=snapshot(5,10),slow=snapshot(4,9);
  const result=share(newer,slow);assert.equal(result.latestSeq,5);assert.equal(result.counts.running,10);
  assert.equal(share(before,newer).latestSeq,5);
});

function globalFixture(t, rpc, ready = () => Promise.resolve()){
  const surface=createSurface(),directory=deferred(),subscriptions=[];
  const noop=()=>()=>{};
  const client=new Proxy({paseo:{hosts:{list:()=>directory.promise},agents:{ref:()=>({})}},rpc,subscribe:(contract,input,onEvent,options)=>{
    const sub={input,onEvent,options,releases:0};
    const handle=()=>{sub.releases++;};handle.ready=ready();subscriptions.push(sub);return handle;
  }},{get:(obj,key)=>key in obj?obj[key]:noop});
  const dispose=contribute(client);t.after(dispose);
  return {surface,directory,subscriptions,dispose,client};
}

test("a late project catalog cannot restore the decision badge after another surface answers", async t => {
  const old = deferred(), summary = deferred();
  let reads = 0;
  const f = globalFixture(t, contract => {
    if (contract.name !== "watch.get-project-thread") return summary.promise;
    return ++reads === 1 ? old.promise : Promise.resolve({ ok: true, projects: [], decisions: [], snapshotSeq: 12 });
  });
  f.directory.resolve({ self: { serverId: "local" }, hosts: [] });
  await tick();
  f.surface.options.onRefreshProjects();
  const emit = f.subscriptions[0].onEvent;
  emit({ type: "decision_updated", seq: 11, decision: { id: "card", status: "resolving" } });
  emit({ type: "decision_updated", seq: 12, decision: { id: "card", status: "resolved" } });
  old.resolve({ ok: true, projects: [], decisions: [{ id: "card", status: "open" }], snapshotSeq: 10 });
  await tick();
  assert.equal(reads, 2);
  assert.equal(f.surface.updates.some(x => x.openDecisions === 1), false);
  assert.equal(f.surface.updates.findLast(x => x.openDecisions !== undefined).openDecisions, 0);
});

test("return from native previews keeps the current Bot even with an empty composer", async t => {
  const screens = [];
  const f = globalFixture(t, async () => snapshot(1, 1));
  f.client.composers = () => [];
  f.client.openScreen = input => screens.push(input);
  f.directory.resolve({ self: { serverId: "local" }, hosts: [] });
  await tick();
  f.subscriptions[0].onEvent({ type: "bot_status", seq: 2,
    botStatus: { botAgentId: "current", botWorkspaceId: "ws", running: true } });
  assert.equal(f.surface.options.getBotAgentId(), "current");
  f.surface.options.onSelectBot(true);
  f.surface.options.onSelectBot(false);
  assert.equal(screens[0].screenId, "watchtower");
  assert.equal(screens[0].params.keepSession, "1");
  assert.equal(screens[1].params.keepSession, undefined);
});

test("auto trim follows the visible Bot only, coalesces notifications and preserves drafts and navigation", async t => {
  const requests = [], screens = [], replies = [deferred(), deferred()];
  const f = globalFixture(t, (contract, input) => {
    if (contract.name !== "watch.trim-bot") return Promise.resolve(snapshot(1, 1));
    requests.push(input);
    return replies[requests.length - 1].promise;
  });
  f.directory.resolve({ self: { serverId: "local", label: "本机" }, hosts: [] });
  const composer = { prompt: "未发草稿", attachments: [] };
  f.client.composers = () => [composer];
  f.client.openScreen = input => screens.push(input);
  f.surface.conversation = { hostId: "local", agentId: "bot" };
  await tick();
  const ready = seq => f.subscriptions[0].onEvent({ type: "bot_status", seq,
    botStatus: { botAgentId: "bot", botWorkspaceId: "ws", historyReady: true, running: false } });
  ready(2);
  composer.prompt = "";
  composer.attachments = [{}];
  ready(3);
  composer.attachments = [];
  f.surface.conversation.hostId = "remote";
  ready(4);
  assert.equal(requests.length, 0);
  f.surface.conversation.hostId = "local";
  ready(5);
  ready(6);
  assert.deepEqual(requests, [{ botAgentId: "bot", manual: false }]);
  f.surface.conversation.agentId = "elsewhere";
  replies[0].resolve({ status: "rotated", botAgentId: "next" });
  await tick();
  assert.equal(screens.length, 0);
  f.surface.conversation.agentId = "bot";
  ready(6);
  ready(7);
  replies[1].resolve({ status: "rotated", botAgentId: "next" });
  await tick();
  assert.equal(requests.length, 2);
  assert.equal(screens.length, 1);
  assert.equal(screens[0].params.keepSession, "1");
  assert.equal(screens[0].params.agentId, "next");
});

for (const first of ["stream", "rpc"]) test("trim follows the successor once when " + first + " arrives first", async t => {
  const summary = deferred(), trim = deferred(), project = deferred(), focused = [];
  const f = globalFixture(t, contract => {
    if (contract.name === "watch.trim-bot") return trim.promise;
    if (contract.name === "watch.get-project-thread") return project.promise;
    return summary.promise;
  });
  f.directory.resolve({ self: { serverId: "local" }, hosts: [] });
  const old = { prompt: "", attachments: [] };
  f.client.composers = sel => sel.agentId === "next"
    ? [{ focus: async () => focused.push(sel.agentId) }] : [old];
  f.surface.conversation = { hostId: "local", workspaceId: "ws" };
  await tick();
  const emit = f.subscriptions[0].onEvent;
  const ready = { type: "bot_status", seq: 2, botStatus: { botAgentId: "bot", botWorkspaceId: "ws", historyReady: true } };
  emit(ready);
  f.surface.options.onRefreshProjects();
  const push = () => emit({ type: "bot_status", seq: 3, trimmedFromAgentId: "bot",
    botStatus: { botAgentId: "next", botWorkspaceId: "ws" } });
  const reply = () => trim.resolve({ status: "rotated", botAgentId: "next" });
  (first === "stream" ? push : reply)();
  await tick();
  assert.deepEqual(focused, ["next"]);
  summary.resolve({ ...snapshot(2), botStatus: ready.botStatus });
  project.resolve({ ok: true, projects: [], decisions: [], watchBotId: "bot", snapshotSeq: 2 });
  await tick();
  assert.deepEqual(f.surface.binding, { hostId: "local", agentId: "next" });
  (first === "stream" ? reply : push)();
  await tick();
  emit(ready);
  assert.equal(f.surface.binding.agentId, "next");
  assert.deepEqual(focused, ["next"]);
});

test("followTrim bounds a hung composer.focus(), rejects non-duty-bot composers, and falls back to watchtower", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
  const screens = [];
  let badFocusCalls = 0;
  const f = globalFixture(t, async () => snapshot(1, 1));
  f.directory.resolve({ self: { serverId: "local" }, hosts: [] });
  f.client.openScreen = input => screens.push(input);
  const old = { context: "agent", prompt: "", attachments: [], agent: { metadata: { "paseoWatch.role": "duty-bot" } } };
  f.client.composers = sel => {
    if (sel.agentId === "next-hung") {
      return [{ context: "agent", agent: { metadata: { "paseoWatch.role": "duty-bot" } }, focus: () => new Promise(() => {}) }];
    }
    if (sel.agentId === "next-foreign") {
      return [{ context: "agent", agent: { metadata: {} }, focus: async () => { badFocusCalls++; } }];
    }
    return [old];
  };
  f.surface.conversation = { hostId: "local", agentId: "bot" };
  await tick();
  const emit = f.subscriptions[0].onEvent;
  emit({ type: "bot_status", seq: 2, botStatus: { botAgentId: "bot", botWorkspaceId: "ws" } });
  emit({ type: "bot_status", seq: 3, trimmedFromAgentId: "bot", botStatus: { botAgentId: "next-hung", botWorkspaceId: "ws" } });
  await tick();
  assert.equal(screens.length, 0);
  t.mock.timers.tick(5_001);
  await tick();
  assert.equal(screens.length, 1);
  assert.equal(screens[0].params.agentId, "next-hung");
  assert.equal(screens[0].params.keepSession, "1");

  f.surface.conversation.agentId = "next-hung";
  emit({ type: "bot_status", seq: 4, trimmedFromAgentId: "next-hung", botStatus: { botAgentId: "next-foreign", botWorkspaceId: "ws" } });
  await tick();
  assert.equal(badFocusCalls, 0);
  assert.equal(screens.length, 2);
  assert.equal(screens[1].params.agentId, "next-foreign");
});

test("trim stream follows even when summary RPC raced ahead, while replayed historical trims never hijack navigation", async t => {
  const summary = deferred(), screens = [];
  const f = globalFixture(t, () => summary.promise);
  f.directory.resolve({ self: { serverId: "local" }, hosts: [] });
  f.client.openScreen = input => screens.push(input);
  f.client.composers = sel => sel.agentId === "bot"
    ? [{ context: "agent", prompt: "", attachments: [], agent: { metadata: { "paseoWatch.role": "duty-bot" } } }]
    : [];
  f.surface.conversation = { hostId: "local", agentId: "bot" };
  await tick();
  const emit = f.subscriptions[0].onEvent;
  emit({ type: "bot_status", seq: 2, botStatus: { botAgentId: "bot", botWorkspaceId: "ws" } });
  // Summary RPC resolves at seq 5 (e.g. a receipt bumped seq right after seq 4 trim) before stream delivers seq 4.
  summary.resolve({ ...snapshot(5, 2), botStatus: { botAgentId: "next", botWorkspaceId: "ws", running: false } });
  await tick();
  emit({ type: "bot_status", seq: 4, trimmedFromAgentId: "bot", botStatus: { botAgentId: "next", botWorkspaceId: "ws" } });
  await tick();
  assert.equal(screens.length, 1);
  assert.equal(screens[0].params.agentId, "next");

  // Replayed frame after counts already advanced latestObservedSeq must NOT hijack navigation.
  f.surface.conversation.agentId = "next";
  emit({ type: "counts", subscriptionStart: true, seq: 10, countsRevision: 3, counts: { running: 0 } });
  emit({ type: "bot_status", seq: 9, trimmedFromAgentId: "next", botStatus: { botAgentId: "later", botWorkspaceId: "ws" } });
  await tick();
  assert.equal(screens.length, 1);
  assert.equal(f.surface.binding.agentId, "later");
});

test("stale summary with a newer seq than pre-trim stream cannot roll activeBotAgentId back to trimmed bot", async t => {
  const summary = deferred(), trim = deferred();
  const f = globalFixture(t, contract => contract.name === "watch.trim-bot" ? trim.promise : summary.promise);
  f.directory.resolve({ self: { serverId: "local" }, hosts: [] });
  f.client.composers = sel => sel.agentId === "next"
    ? [{ context: "agent", agent: { metadata: { "paseoWatch.role": "duty-bot" } }, focus: async () => {} }]
    : [{ context: "agent", prompt: "", attachments: [], agent: { metadata: { "paseoWatch.role": "duty-bot" } } }];
  f.surface.conversation = { hostId: "local", agentId: "bot" };
  await tick();
  f.subscriptions[0].onEvent({ type: "bot_status", seq: 2, botStatus: { botAgentId: "bot", botWorkspaceId: "ws", historyReady: true } });
  trim.resolve({ status: "rotated", botAgentId: "next" });
  await tick();
  assert.equal(f.surface.binding.agentId, "next");
  // Summary captured seq 3 (e.g. an unrelated attention event) before the seq 4 trim and resolves late.
  summary.resolve({ ...snapshot(3, 2), botStatus: { botAgentId: "bot", botWorkspaceId: "ws", running: false } });
  await tick();
  assert.equal(f.surface.binding.agentId, "next");
});

test("weak link: a hung auto trim RPC times out cleanly and does not permanently wedge later trims", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
  const requests = [], replies = [deferred(), deferred()];
  const f = globalFixture(t, (contract, input) => {
    if (contract.name !== "watch.trim-bot") return Promise.resolve(snapshot(1, 1));
    requests.push(input);
    return replies[requests.length - 1].promise;
  });
  f.directory.resolve({ self: { serverId: "local", label: "本机" }, hosts: [] });
  f.client.composers = () => [{ prompt: "", attachments: [] }];
  f.surface.conversation = { hostId: "local", agentId: "bot" };
  await tick();
  const ready = seq => f.subscriptions[0].onEvent({ type: "bot_status", seq,
    botStatus: { botAgentId: "bot", botWorkspaceId: "ws", historyReady: true, running: false } });
  ready(2);
  assert.equal(requests.length, 1);
  t.mock.timers.tick(20_001);
  await tick();
  ready(3);
  assert.equal(requests.length, 2);
  replies[1].resolve({ status: "retained" });
  await tick();
});

test("weak link: a dead global subscription cannot interrupt its replacement or publish late frames", async t => {
  t.mock.timers.enable({apis:["setTimeout","setInterval","Date"],now:1_000_000});
  const f = globalFixture(t, async () => snapshot(7, 7));
  await tick();
  const old = f.subscriptions[0];
  old.options.onClosed({});
  t.mock.timers.tick(501); await tick();
  assert.equal(f.subscriptions.length, 2);
  f.subscriptions[1].onEvent({type:"counts", seq:7, countsRevision:8, counts:{running:8}});
  old.options.onClosed({});
  old.onEvent({type:"counts", seq:99, countsRevision:99, counts:{running:99}});
  t.mock.timers.tick(2000); await tick();
  assert.equal(f.subscriptions.length, 2);
  assert.equal(f.surface.counts.at(-1).running, 8);
});

test("weak link: missing subscription handshake recovers even when summaries also hang", async t => {
  t.mock.timers.enable({apis:["setTimeout","setInterval","Date"],now:1_000_000});
  const held = deferred();
  const f = globalFixture(t, () => held.promise, () => held.promise);
  const runtime = createRuntime(); t.after(() => runtime.dispose());
  runtime.status = "connecting"; runtime.render(() => useWatchStreamSync("pending-handshake"));
  t.mock.timers.tick(29_999); await tick();
  assert.equal(f.subscriptions.length, 1);
  assert.equal(runtime.subscription.input.recoveryEpoch, 0);
  t.mock.timers.tick(1); await tick();
  t.mock.timers.tick(501); await tick();
  assert.equal(f.subscriptions.length, 2);
  assert.equal(f.subscriptions[0].releases, 1);
  assert.equal(runtime.subscription.input.recoveryEpoch, 1);
  f.dispose();
  t.mock.timers.tick(60_000); await tick();
  assert.equal(f.subscriptions.length, 2);
});

test("weak link: rapid live-close flaps retain backoff and recovery survives a prolonged outage", async t => {
  t.mock.timers.enable({apis:["setTimeout","setInterval","Date"],now:1_000_000});
  t.mock.method(Math, "random", () => 1);
  const f = globalFixture(t, () => new Promise(() => {}));
  await tick();
  for (const delay of [500, 1000, 2000, 4000, 8000, 15000, 15000]) {
    const count = f.subscriptions.length, sub = f.subscriptions.at(-1);
    sub.onEvent({type:"counts", seq:0, countsRevision:count, counts:{running:0}});
    sub.options.onClosed({});
    t.mock.timers.tick(delay - 1); await tick();
    assert.equal(f.subscriptions.length, count);
    t.mock.timers.tick(1); await tick();
    assert.equal(f.subscriptions.length, count + 1);
  }
});

test("weak link: only a sustained gap between the summary and a live stream triggers recovery", async t => {
  t.mock.timers.enable({apis:["setTimeout","setInterval","Date"],now:1_000_000});
  let revision = 1;
  const f = globalFixture(t, async () => snapshot(1, revision));
  const counts = () => f.subscriptions[0].onEvent({type:"counts", seq:1, countsRevision:revision, counts:{running:revision}});
  counts(); await tick();
  t.mock.timers.tick(60_000); await tick();
  assert.equal(f.subscriptions.length, 1, "a quiet stream is healthy");
  revision++; t.mock.timers.tick(15_000); await tick();
  t.mock.timers.tick(20_000); counts(); await tick();
  t.mock.timers.tick(15_000); await tick();
  assert.equal(f.subscriptions.length, 1, "a delayed frame clears suspicion");
  revision++; t.mock.timers.tick(15_000); await tick();
  assert.equal(f.surface.counts.at(-1).running, revision);
  t.mock.timers.tick(30_000); await tick();
  t.mock.timers.tick(501); await tick();
  assert.equal(f.subscriptions.length, 2);
  assert.equal(f.subscriptions[0].releases, 1);
});

test("weak link: a timed-out summary rejoined after a live update cannot restore stale badges", async t => {
  t.mock.timers.enable({apis:["setTimeout","setInterval","Date"],now:1_000_000});
  const held = deferred(); let reads = 0;
  const f = globalFixture(t, () => { reads++; return held.promise; });
  f.subscriptions[0].onEvent({type:"counts", seq:8, countsRevision:10, counts:{running:2}, activeEvents:[{id:"a"}]});
  await tick(); t.mock.timers.tick(12_000); await tick();
  t.mock.timers.tick(801); await tick();
  held.resolve({...snapshot(7, 9), unreadCount:12, botStatus:{botWorkspaceId:"old"}});
  await tick();
  assert.equal(reads, 1);
  assert.equal(f.surface.updates.at(-1).unreadCount, 1);
});

test("weak link: a resume counts frame with unchanged revision still schedules catch-up past an older summary", async t => {
  t.mock.timers.enable({apis:["setTimeout","setInterval","Date"],now:1_000_000});
  const second = deferred(); let reads = 0;
  const f = globalFixture(t, () => {
    reads++;
    if (reads === 1) return Promise.resolve(snapshot(5, 10));
    if (reads === 2) return second.promise;
    return Promise.resolve(snapshot(6, 10));
  });
  f.subscriptions[0].onEvent({type:"counts", subscriptionStart:true, seq:5, countsRevision:10, counts:{running:10}});
  await tick();
  assert.equal(reads, 1);
  // Trigger a slow poll at seq 5 while a stream resume reports seq 6 with identical countsRevision.
  t.mock.timers.tick(15_000); await tick();
  assert.equal(reads, 2);
  f.subscriptions[0].onEvent({type:"counts", subscriptionStart:true, seq:6, countsRevision:10, counts:{running:10}});
  second.resolve(snapshot(5, 10)); await tick();
  t.mock.timers.tick(501); await tick();
  assert.equal(reads, 3);
  f.subscriptions[0].options.onClosed({});
  t.mock.timers.tick(501); await tick();
  assert.equal(f.subscriptions.at(-1).input.sinceSeq, 6);
});

test("weak link: stalled stream timeout releases the dead subscription immediately before backoff completes", async t => {
  t.mock.timers.enable({apis:["setTimeout","setInterval","Date"],now:1_000_000});
  const held = deferred();
  const f = globalFixture(t, () => held.promise, () => held.promise);
  t.mock.timers.tick(30_000); await tick();
  assert.equal(f.subscriptions[0].releases, 1);
  assert.equal(f.subscriptions.length, 1);
  t.mock.timers.tick(501); await tick();
  assert.equal(f.subscriptions.length, 2);
  assert.equal(f.subscriptions[0].releases, 1);
});

test("global summary generation and shared revision gate cannot roll back newer live counts",async t=>{
  t.mock.timers.enable({apis:["setTimeout","setInterval","Date"],now:1_000_000});
  const pending=deferred();let calls=0;
  const f=globalFixture(t,async()=>{calls++;return pending.promise;});await tick();
  f.subscriptions[0].onEvent({type:"counts",seq:12,countsRevision:10,counts:{running:10,hosts:[]},activeEvents:[]});
  pending.resolve({...snapshot(1,9),botStatus:{botAgentId:"old"}});await tick();
  assert.equal(f.surface.counts.at(-1).running,10);
  f.subscriptions[0].onEvent({type:"counts",seq:12,countsRevision:9,counts:{running:9,hosts:[]}});
  assert.equal(f.surface.counts.at(-1).running,10);f.dispose();
});

test("global summary failure retries with bounded backoff and terminal reconnect uses the applied cursor",async t=>{
  t.mock.timers.enable({apis:["setTimeout","setInterval","Date"],now:2_000_000});
  let calls=0;
  const f=globalFixture(t,async()=>{if(++calls===1)throw Error("offline");return {...snapshot(19,30),botStatus:{botAgentId:"bot"}};});
  await tick();assert.equal(calls,1);t.mock.timers.tick(801);await tick();
  assert.equal(calls,2);assert.equal(f.surface.counts.at(-1).running,30);
  f.subscriptions[0].options.onClosed({error:Error("terminated")});t.mock.timers.tick(501);await tick();
  assert.equal(f.subscriptions.at(-1).input.sinceSeq,19);assert.ok(calls<=3);f.dispose();
});

test("weak link: authoritative counts restore the event bus when the startup directory never returns", async t => {
  const hostId = "directory-stuck";
  const f = globalFixture(t, async () => ({...snapshot(0, 1), counts:{running:0, hosts:[
    {serverId:"peer", authoritative:false}, {serverId:hostId, authoritative:true},
  ]}}));
  await tick();
  f.subscriptions[0].onEvent({type:"attention",seq:1,event:{id:"notice",seq:1,handled:false,createdAt:"2026-12-01"}});
  assert.deepEqual(watchSnapshotSharing(hostId)(undefined,snapshot()).events.map(e => e.id), ["notice"]);
});

test("weak link: a passive sidebar catches up across a replay gap without advancing the data cursor", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const runtime = createRuntime(), host = "passive-gap";
  t.after(() => runtime.dispose());
  runtime.render(() => useWatchStreamBusSync(host));
  const key = watchStateQueryKey(host, false);
  runtime.queryClient.setQueryData(key, snapshot(3, 5));
  for (let i = 0; i < 5; i++) publishWatchStreamEvent(host, {type:"counts", subscriptionStart:true, seq:8, countsRevision:6, counts:{running:1}});
  t.mock.timers.tick(351);
  assert.equal(runtime.invalidated.filter(k => k[3] === "lite").length, 1);
  assert.equal(runtime.queryClient.getQueryData(key).latestSeq, 3);
});

test("global early events buffer until host identity resolves and replay into the first snapshot",async t=>{
  const f=globalFixture(t,()=>new Promise(()=>{}));
  f.subscriptions[0].onEvent({type:"attention",seq:25,event:{id:"early",seq:25,handled:false,createdAt:"2026-12-01"}});
  f.directory.resolve({self:{serverId:"early-source",label:"source"},hosts:[]});await tick();
  const result=watchSnapshotSharing("early-source")(undefined,snapshot(0,0));assert.equal(result.events[0].id,"early");f.dispose();
});

test("background reconnect preserves backoff saturation instead of resetting to rapid bursts",async t=>{
  t.mock.timers.enable({apis:["setTimeout","setInterval"]});
  const runtime=createRuntime();t.after(()=>runtime.dispose());
  const sub=runtime.render(()=>useWatchStreamSync("backoff-preserve"));
  runtime.status="error";runtime.render();
  // Advance through 6 attempts so backoff saturates at 15_000ms.
  for(const delay of [501,1001,2001,4001,8001,15001]){t.mock.timers.tick(delay);runtime.render();}
  const epochAfterSaturation=runtime.subscription.input.recoveryEpoch;
  // Background poll reconnect with resetBackoff:false bumps epoch once, and next retry must STILL wait 15s (not 500ms!).
  sub.reconnect({resetBackoff:false});runtime.render();
  const epochAfterBg=runtime.subscription.input.recoveryEpoch;
  assert.equal(epochAfterBg,epochAfterSaturation+1);
  t.mock.timers.tick(2000);runtime.render();
  assert.equal(runtime.subscription.input.recoveryEpoch,epochAfterBg,"backoff must not reset to 500ms burst");
  t.mock.timers.tick(13005);runtime.render();
  assert.equal(runtime.subscription.input.recoveryEpoch,epochAfterBg+1,"next retry should fire after saturated 15s delay");
});

test("archived forwarded completions leave pending queue and unread badge while blocking forwarded cards stay pending", () => {
  const baseEvent = (overrides) => ({
    id: overrides.id,
    seq: overrides.seq,
    category: overrides.category,
    agentId: `agent-${overrides.id}`,
    agentTitle: `任务 ${overrides.id}`,
    summary: "summary",
    createdAt: "2026-12-07T06:00:00.000Z",
    handled: false,
    forwardDelivered: true,
    ...overrides,
  });

  const pendingPermission = baseEvent({ id: "perm-1", seq: 1, category: "permission" });
  const pendingQuestion = baseEvent({ id: "q-1", seq: 2, category: "question" });
  const pendingFailed = baseEvent({ id: "fail-1", seq: 3, category: "failed" });
  const pendingCompletion = baseEvent({ id: "done-1", seq: 4, category: "completed", forwardDelivered: false });

  let state = {
    ...snapshot(4, 1),
    unreadCount: 4,
    events: [pendingCompletion, pendingFailed, pendingQuestion, pendingPermission],
  };

  // Stream delivers archived forwarded completion update (handled: true, forwardDelivered: true)
  const archivedCompletion = {
    ...pendingCompletion,
    seq: 5,
    handled: true,
    handledNote: "已转交 Bot 回传",
    forwardDelivered: true,
  };
  state = applyWatchStreamEvent(state, { type: "attention_updated", seq: 5, event: archivedCompletion });

  assert.equal(state.unreadCount, 3, "archived forwarded completion must drop unread badge");
  assert.deepEqual(countWatchEventsForFilter(state.events, "pending"), { total: 3, pending: 3 });
  assert.deepEqual(countWatchEventsForFilter(state.events, "completed"), { total: 1, pending: 0 });
  assert.deepEqual(countWatchEventsForFilter(state.events, "all"), { total: 4, pending: 3 });
  assert.deepEqual(
    filterWatchEvents(state.events, "pending").map((e) => e.id),
    ["fail-1", "q-1", "perm-1"],
  );
  const allIds = filterWatchEvents(state.events, "all").map((e) => e.id);
  assert.deepEqual(allIds, ["fail-1", "q-1", "perm-1", "done-1"]);
  const completedList = filterWatchEvents(state.events, "completed");
  assert.equal(completedList.length, 1);
  assert.equal(completedList[0].forwardDelivered, true);
  assert.equal(completedList[0].handled, true);
});

test("native entries register before optional startup and command opens immediately without ensure RPC", async t => {
  const surface = createSurface(), order = [], commands = new Map(), screens = [], contributedScreens = new Map();
  surface.onMount = () => { order.push("mount"); throw Error("unsupported DOM"); };
  const client = new Proxy({
    paseo: { hosts: { list() { throw Error("directory unavailable"); } }, agents: { ref: () => ({}) } },
    subscribe() { order.push("subscribe"); throw Error("stream unavailable"); },
    rpc(contract) { assert.equal(contract.name, "watch.get-state"); return new Promise(() => {}); },
    openScreen(input) { screens.push(input); },
    addComposerItem() { return () => {}; },
    addScreen(def) { contributedScreens.set(def.id, def); order.push(def.id); return () => {}; },
    addCommandCenterItem(def) { commands.set(def.id, def); order.push(def.id); return () => {}; },
  }, { get: (obj, key) => key in obj ? obj[key] : def => { order.push(def.id); return () => {}; } });
  const dispose = contribute(client);
  t.after(dispose);
  for (const id of ["watchtower", "watch-queue", "watch-queue-dock", "watchtower-nav", "watch-settings", "open-watchtower"]) {
    assert.ok(order.indexOf(id) >= 0 && order.indexOf(id) < order.indexOf("mount"), id);
  }
  assert.ok(order.indexOf("subscribe") > order.indexOf("mount"));
  commands.get("open-watchtower").onSelect();
  assert.equal(screens[0].screenId, "watchtower");
  assert.equal(screens[0].params.openNative, "1");
  assert.equal(screens[0].params.continuous, undefined);
  assert.ok(!screens[0].params.agentId, "initialization belongs to the destination screen");
  contributedScreens.get("watch-queue").Component({}).props.onOpenWatch();
  assert.equal(screens[1].screenId, "watchtower");
  assert.notEqual(screens[1].params.nonce, screens[0].params.nonce);
  const navigationError = Error("host router unavailable");
  client.openScreen = () => { throw navigationError; };
  commands.get("open-watchtower").onSelect();
  assert.deepEqual(surface.reported, ["无法打开观星台", navigationError]);
  commands.get("open-watch-queue").onSelect();
  assert.deepEqual(surface.reported, ["无法打开待关注队列", navigationError]);
  await tick();
});

test("settings action reports the original host failure", async t => {
  const surface = createSurface(), original = Error("host settings unavailable");
  const dispose = contribute(new Proxy({
    paseo: { hosts: { list: () => new Promise(() => {}) } },
    rpc: () => new Promise(() => {}),
    subscribe: () => () => {},
    openSettings() { throw original; },
  }, { get: (obj, key) => key in obj ? obj[key] : () => () => {} }));
  t.after(dispose);
  await surface.options.onOpenSettings();
  assert.deepEqual(surface.reported, ["无法打开观星台设置", original]);
});

const { WatchtowerScreen } = await import("../client/WatchtowerScreen.tsx");
const { ensureNativeBotRpc } = await import("../shared/contracts.ts");
const walk = function* (node) {
  if (Array.isArray(node)) { for (const child of node) yield* walk(child); }
  else if (node != null) { yield node; yield* walk(node.props?.children); }
};
const content = runtime => [...walk(runtime.result)].filter(node => typeof node === "string").join("");
const retry = runtime => [...walk(runtime.result)].find(node => node.type === "button")?.props.onPress();

test("only explicit Watchtower navigation without a draft or a preset opts into rotation", async () => {
  for (const params of [{}, { keepSession: "1" }, { agentId: "pinned" }]) {
    const runtime = createRuntime(), inputs = [];
    try {
      runtime.rpc.set(ensureNativeBotRpc.name, async input => {
        inputs.push(input);
        return { ok: true, botAgentId: "current" };
      });
      runtime.render(() => WatchtowerScreen({
        host: { id: "local", label: "本机" }, theme: { colors: {} }, params, navigation: { openAgent() {} },
      }));
      await tick();
      assert.deepEqual(inputs, [Object.keys(params).length ? {} : { openWatchtower: true }]);
    } finally { runtime.dispose(); }
  }
});

for (const preset of [false, true]) test("watchtower surfaces " + (preset ? "preset navigation failure" : "RPC timeout and resolved navigation failure") + " and retries", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const runtime = createRuntime(), hung = deferred(), opened = [];
  t.after(() => runtime.dispose());
  let calls = 0;
  runtime.rpc.set(ensureNativeBotRpc.name, () => ++calls === 1 && !preset ? hung.promise : Promise.resolve({ ok: true, botAgentId: "fresh-" + calls }));
  runtime.render(() => WatchtowerScreen({
    host: { id: "local", label: "本机" }, theme: { colors: {} },
    params: preset ? { agentId: "stale" } : {},
    navigation: { openAgent({ agentId }) { opened.push(agentId); if (opened.length === 1) throw Error("original navigation failure"); } },
  }));
  assert.match(content(runtime), /正在进入/);
  await tick();
  if (!preset) {
    assert.equal(calls, 1);
    t.mock.timers.tick(20_000);
    await tick();
    assert.match(content(runtime), /初始化观星台超时/);
    retry(runtime);
    await tick();
    hung.resolve({ ok: true, botAgentId: "late" });
  }
  assert.match(content(runtime), /无法打开观星台对话，请重试/);
  assert.doesNotMatch(content(runtime), /original navigation failure/);
  retry(runtime);
  await tick();
  assert.deepEqual(opened, preset ? ["fresh-1", "fresh-2"] : ["fresh-2", "fresh-3"]);
});

test("watchtower surfaces server-side timeout and pending creation errors without exposing raw errors", async t => {
  for (const serverError of ["初始化观星台超时，请重试", "观星 Bot 创建仍待确认，请稍后重试"]) {
    const runtime = createRuntime();
    t.after(() => runtime.dispose());
    runtime.rpc.set(ensureNativeBotRpc.name, async () => ({ ok: false, error: serverError }));
    runtime.render(() => WatchtowerScreen({
      host: { id: "local", label: "本机" }, theme: { colors: {} }, params: {}, navigation: { openAgent() {} },
    }));
    await tick();
    assert.ok(content(runtime).includes(serverError), `expected "${serverError}" in "${content(runtime)}"`);
  }
});
