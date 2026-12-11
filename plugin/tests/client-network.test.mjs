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

function globalFixture(t, rpc){
  const surface=createSurface(),directory=deferred(),subscriptions=[];
  const noop=()=>()=>{};
  const client=new Proxy({paseo:{hosts:{list:()=>directory.promise}},rpc,subscribe:(contract,input,onEvent,options)=>{
    const handle=()=>{};handle.ready=Promise.resolve();subscriptions.push({input,onEvent,options});return handle;
  }},{get:(obj,key)=>key in obj?obj[key]:noop});
  const dispose=contribute(client);t.after(dispose);
  return {surface,directory,subscriptions,dispose};
}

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
    paseo: { hosts: { list() { throw Error("directory unavailable"); } } },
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
