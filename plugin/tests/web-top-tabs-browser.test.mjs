import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import ts from "typescript";
import { chromium } from "playwright";
import { queuePanelFixture } from "./queue-panel-fixture.mjs";

const chrome = process.env.CHROME_BIN || [
  join(process.env.ProgramFiles || "", "Google/Chrome/Application/chrome.exe"),
  join(process.env["ProgramFiles(x86)"] || "", "Microsoft/Edge/Application/msedge.exe"),
  "/usr/bin/chromium", "/usr/bin/google-chrome",
].find(existsSync);

// Deliberately mirrors SplitContainer's deep RetainedPanel/WindowChromeRegion/group
// wrappers. The former four-ancestor lookup measured the shrinking main column.
const fixture = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
*{box-sizing:border-box}html,body{margin:0;height:100%;background:#121518;color:#edf0f5;font:13px Arial,sans-serif}
.shell,.workspace-row{display:flex;min-width:0;height:100%}.workspace-row,.main-column{flex:1;min-width:0}
.main-column>div,.main-column>div>div,.main-column>div>div>div,.main-column>div>div>div>div,.main-column>div>div>div>div>div{width:100%;min-width:0}
[data-testid=desktop-sidebar]{flex:0 0 240px;background:#181c20}.row{display:flex;flex-direction:row;align-items:center;justify-content:space-between;height:40px;padding:0 12px;background:#181c20}
[data-testid=workspace-pane-main]{display:flex;flex-direction:column;min-width:0;height:100%}
.messages,.cards{padding:16px;overflow:auto;overflow-wrap:anywhere}.messages{height:500px}.cards>p{padding:12px;border:1px solid #2e353f}
#file-explorer-gesture-host-bot{width:380px;flex-shrink:0;min-width:0;background:#181c20}
[data-testid=paseo-watch-dock-header]{height:40px;display:flex;align-items:center;justify-content:space-between;padding:0 12px}
[data-testid=desktop-window-controls]{position:fixed;top:0;right:0;width:120px;height:32px;display:flex;justify-content:space-around;background:#252b33}
[data-testid=paseo-watch-queue-dock]{min-width:0;height:100%}
@media(max-width:1000px){[data-testid=desktop-sidebar]{display:none}}
@media(max-width:639px){[data-testid=desktop-window-controls]{display:none}.row{height:48px;padding:0 10px}}
</style><div class="shell"><aside data-testid="desktop-sidebar">Paseo</aside><div class="workspace-row">
<div class="main-column"><div><div><div><div><div><div data-testid="workspace-pane-main">
<div><header data-testid="composer-dock-header"><div class="row"><button data-testid="menu-button">菜单</button><span data-testid="plugin-surface-title">原生标题</span><div class="native-actions">原生操作</div></div></header><div>原生 Agent Tab</div></div>
<main class="messages"><p>浏览器验收夹具：持续消息更新</p><div id="message"></div></main>
</div></div></div></div></div></div></div>
<aside id="file-explorer-gesture-host-bot"><div data-testid="workspace-explorer-sidebar"><div>Changes | Files</div><div data-testid="paseo-watch-queue-dock">
<div data-testid="paseo-watch-dock-header"><span>待关注</span><button id="refresh">刷新</button></div><div class="cards"><p>浏览器验收夹具：待关注事件</p><div id="card"></div></div>
</div></div></aside></div></div><div data-testid="desktop-window-controls"><span>−</span><span>□</span><span>×</span></div>
<script src="/web.js"></script><script>
window.actions={menu:0,settings:0,splits:[],frames:0,writes:0,auditing:false};
const tracked=el=>el===document.documentElement||el.id==='paseo-watch-web-top-tabs'||el.closest?.('#paseo-watch-web-top-tabs')||el.matches?.('[data-paseo-watch-header],[data-testid=paseo-watch-dock-header]');
for(const name of ['setAttribute','removeAttribute']){const original=Element.prototype[name];Element.prototype[name]=function(...args){if(actions.auditing&&tracked(this))actions.writes++;return original.apply(this,args)}}
const trackedStyles=new WeakSet();window.trackStyles=()=>{for(const el of document.querySelectorAll('html,[data-paseo-watch-header],[data-testid=paseo-watch-dock-header],#paseo-watch-web-top-tabs,#paseo-watch-web-top-tabs *'))trackedStyles.add(el.style)};
for(const name of ['setProperty','removeProperty']){const original=CSSStyleDeclaration.prototype[name];CSSStyleDeclaration.prototype[name]=function(...args){if(actions.auditing&&trackedStyles.has(this))actions.writes++;return original.apply(this,args)}}
for(const name of ['display','color','backgroundColor','borderColor','fontWeight','height','width','maxWidth','lineHeight','marginRight','paddingRight']){const d=Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype,name);if(d?.set)Object.defineProperty(CSSStyleDeclaration.prototype,name,{...d,set(value){if(actions.auditing&&trackedStyles.has(this))actions.writes++;d.set.call(this,value)}})}
const nativeFrame=requestAnimationFrame.bind(window);window.requestAnimationFrame=fn=>{if(new Error().stack.includes('/web.js'))actions.frames++;return nativeFrame(fn)};
document.querySelector('[data-testid=menu-button]').onclick=()=>actions.menu++;
window.tabs=watchApi.mountWebTopTabs({serverId:'local',hostLabel:'验收主机',supportsSplit:true,onSelectBot(){},onSelectQueue(){},onOpenSettings(){actions.settings++},onSplitModeChange(ctx){actions.splits.push(ctx.splitActive)}});
tabs.update({botWorkspaceId:'bot',unreadCount:3});
</script>`;

async function processTree() {
  if (process.platform !== "win32") return [];
  const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command",
    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress"],
  { windowsHide: true, timeout: 15000, maxBuffer: 2 ** 20 });
  return JSON.parse(stdout);
}

test("real frames: deep host layout never oscillates; streaming and host style resets cause zero plugin header writes", {
  skip: !chrome && "Set CHROME_BIN to Chromium", timeout: 180000,
}, async t => {
  let server, browserServer, browser, browserProfile;
  const ownedPids = new Set();
  const ports = [];
  const captureTree = async () => {
    if (!browserServer) return;
    ownedPids.add(browserServer.process().pid);
    const ps = await processTree();
    for (let old = -1; old !== ownedPids.size;) {
      old = ownedPids.size;
      for (const p of ps) if (ownedPids.has(p.ParentProcessId)) ownedPids.add(p.ProcessId);
    }
  };
  t.after(async () => {
    const cleanupErrors = [];
    const clean = async fn => { try { await fn(); } catch (error) { cleanupErrors.push(error.message); } };
    await clean(captureTree);
    await clean(() => browser?.close());
    await clean(() => browserServer?.close());
    await clean(async () => { if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } });
    for (const port of ports) await clean(() => assert.rejects(fetch(`http://127.0.0.1:${port}`)));
    await clean(async () => { if (browserServer) assert.notEqual(browserServer.process().exitCode, null); });
    await clean(async () => { if (browserProfile) assert.equal(existsSync(browserProfile), false, "Chromium profile survived"); });
    await clean(async () => assert.deepEqual((await processTree()).filter(p => ownedPids.has(p.ProcessId)), [], "owned Chromium process survived"));
    assert.deepEqual(cleanupErrors, []);
    t.diagnostic(`Cleanup verified: PIDs ${[...ownedPids].join(",")}; ports ${ports.join(",")} released`);
  });
  const src = await readFile(new URL("../client/web.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const js = `const exports={},require=()=>({Platform:{OS:'web'}});${outputText};window.watchApi=exports;`;
  server = createServer((req, res) => res.writeHead(200, { "content-type": req.url === "/web.js" ? "application/javascript" : "text/html; charset=utf-8" }).end(req.url === "/web.js" ? js : fixture));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  ports.push(server.address().port);
  browserServer = await chromium.launchServer({ executablePath: chrome, headless: true });
  browserProfile = browserServer.process().spawnargs.find(arg => arg.startsWith("--user-data-dir="))?.slice("--user-data-dir=".length);
  ports.push(Number(new URL(browserServer.wsEndpoint()).port));
  t.diagnostic(`Owned Chromium PID ${browserServer.process().pid}; Node PID ${process.pid}; ${new Date().toISOString()}; command ${chrome} --headless; fixture/automation ports ${ports.join(",")}`);
  browser = await chromium.connect(browserServer.wsEndpoint());
  await captureTree();
  const page = await browser.newPage({ viewport: { width: 920, height: 844 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
  const url = `http://127.0.0.1:${ports[0]}/h/local/workspace/bot`;
  const settle = () => page.evaluate(() => new Promise(resolve => {
    let n=0; const tick=()=>++n===8?resolve():requestAnimationFrame(tick); requestAnimationFrame(tick);
  }));
  await page.goto(url);
  await settle();

  const samples = [];
  // Every integer width around the threshold, in both directions; only 899/900 may switch.
  for (const width of [390, 920, 1440, 1000, 1001, 1139, 1140, ...Array.from({length:71},(_,i)=>890+i), ...Array.from({length:71},(_,i)=>960-i)]) {
    await page.setViewportSize({ width, height: 844 });
    await settle();
    const result = await page.evaluate(async () => {
      const bar=document.getElementById('paseo-watch-web-top-tabs');
      const row=bar.parentElement, dock=document.querySelector('[data-testid=paseo-watch-dock-header]');
      const main=document.querySelector('[data-testid=workspace-pane-main]');
      const expected=(innerWidth-(innerWidth>1000?240:0))>=900;
      const before=actions.splits.length;
      const baseline=JSON.stringify([bar.getBoundingClientRect().toJSON(),getComputedStyle(bar.querySelector('[role=tablist]')).display,getComputedStyle(row.firstElementChild).display]);
      let writes=0, shifts=0, rebuilt=0;
      trackStyles();actions.writes=0;actions.auditing=true;
      const audit=new MutationObserver(rs=>{writes+=rs.filter(r=>r.type==='attributes'&&(r.target===document.documentElement||bar.contains(r.target)||r.target===dock||r.target===row)).length});
      audit.observe(document.documentElement,{attributes:true,subtree:true});
      for(let i=0;i<12;i++){
        await new Promise(requestAnimationFrame);
        document.getElementById('message').textContent='消息 '+i+' '+('stream '.repeat(i));
        const card=document.getElementById('card');card.replaceChildren(document.createTextNode('状态 '+i));
        // React may reset host-owned properties. Static CSS must hide these in the same frame.
        row.firstElementChild.style.display=i%2?'flex':'block';
        row.firstElementChild.className='host-render-'+i;
        tabs.update({botWorkspaceId:'bot',unreadCount:3+i});
        await Promise.resolve();
        if(document.getElementById('paseo-watch-web-top-tabs')!==bar||bar.parentElement!==row)rebuilt++;
        if(JSON.stringify([bar.getBoundingClientRect().toJSON(),getComputedStyle(bar.querySelector('[role=tablist]')).display,getComputedStyle(row.firstElementChild).display])!==baseline)shifts++;
      }
      // An explicit sync must be a DOM no-op, even when called repeatedly.
      for(let i=0;i<4;i++){window.__paseoWatchSharedTabs.render();await new Promise(requestAnimationFrame)}
      const scheduled=actions.frames;
      for(let i=0;i<8;i++)await new Promise(requestAnimationFrame);
      const idleFrames=actions.frames-scheduled;
      actions.auditing=false;
      audit.disconnect();
      return {width:innerWidth,expected,split:watchApi.isWebSplitMode(),writes,setterCalls:actions.writes,idleFrames,shifts,rebuilt,transitions:actions.splits.length-before,
        overflow:document.documentElement.scrollWidth>innerWidth,
        tabs:getComputedStyle(bar.querySelector('[role=tablist]')).display,
        dock:document.querySelector('#file-explorer-gesture-host-bot').getBoundingClientRect().width,
        main:main.getBoundingClientRect().width};
    });
    samples.push(result);
    assert.equal(result.split, result.expected, JSON.stringify(result));
    assert.equal(result.transitions, 0, JSON.stringify(result));
    assert.equal(result.writes, 0, JSON.stringify(result));
    assert.equal(result.setterCalls, 0, JSON.stringify(result));
    assert.equal(result.idleFrames, 0, JSON.stringify(result));
    assert.equal(result.shifts, 0, JSON.stringify(result));
    assert.equal(result.rebuilt, 0, JSON.stringify(result));
    assert.equal(result.overflow, false, JSON.stringify(result));
    assert.equal(result.tabs, result.expected ? "none" : "flex");
    if (process.env.WATCH_TABS_QA_DIR && [390,920,1440].includes(width)) {
      await mkdir(process.env.WATCH_TABS_QA_DIR,{recursive:true});
      await page.screenshot({path:join(process.env.WATCH_TABS_QA_DIR,`tabs-${width}.png`)});
    }
  }
  // Exercise the real React queue header through loading/data refreshes as well.
  await page.setViewportSize({width:920,height:844});
  await page.addScriptTag({content:await queuePanelFixture()});
  await settle();
  const reactResult=await page.evaluate(async()=>{
    const bar=document.getElementById('paseo-watch-web-top-tabs');
    const dock=document.querySelector('[data-testid=paseo-watch-dock-header]');
    const root=dock.closest('[data-testid=paseo-watch-queue-dock]');
    let rebuilt=0,attributes=0;
    const audit=new MutationObserver(rs=>{attributes+=rs.filter(r=>r.target===dock||r.target===document.documentElement||bar.contains(r.target)).length});
    audit.observe(document.documentElement,{attributes:true,subtree:true});
    for(let i=0;i<24;i++){
      updateQueueFixture({isLoading:i%2===0,state:i%2===0?null:{botStatus:{},counts:{hosts:[]},events:[],unreadCount:3}});
      await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
      if(document.querySelector('[data-testid=paseo-watch-dock-header]')!==dock||document.querySelector('[data-testid=paseo-watch-queue-dock]')!==root||document.getElementById('paseo-watch-web-top-tabs')!==bar)rebuilt++;
    }
    audit.disconnect();
    const settings=bar.querySelector('[data-testid=paseo-watch-split-settings]');settings.focus();settings.click();bar.querySelector('button').click();
    const controls=document.querySelector('[data-testid=desktop-window-controls]').getBoundingClientRect();
    const buttons=[...dock.querySelectorAll('button')];
    return {rebuilt,attributes,menu:actions.menu,settings:actions.settings,outline:getComputedStyle(settings).outlineStyle,
      clearance:buttons.every(b=>b.getBoundingClientRect().right<=controls.left-8),overflow:document.documentElement.scrollWidth>innerWidth};
  });
  assert.deepEqual(reactResult,{rebuilt:0,attributes:0,menu:1,settings:1,outline:"none",clearance:true,overflow:false});
  t.diagnostic(`Production WatchQueuePanel, 24 loading/data updates: ${JSON.stringify(reactResult)}`);
  await page.clock.install();
  await page.addScriptTag({content:await queuePanelFixture({watchtower:true})});
  await page.getByText("正在进入 验收主机 观星台对话…").waitFor();
  const evidence = process.env.WATCH_OPEN_QA_DIR;
  if (evidence) await page.screenshot({path:join(evidence,"loading.png")});
  await page.clock.fastForward(20_001);
  await page.getByText("初始化观星台超时，请重试").waitFor();
  const retry = page.getByRole("button",{name:"重试打开对话"});
  await retry.focus();
  assert.deepEqual(await retry.evaluate(el => {
    const style = getComputedStyle(el);
    return {outline:style.outlineStyle,shadow:style.boxShadow};
  }),{outline:"none",shadow:"none"});
  if (evidence) await page.screenshot({path:join(evidence,"retry.png")});
  await retry.press("Enter");
  await retry.waitFor({state:"detached"});
  assert.deepEqual(await page.evaluate(() => openedAgents), ["bot"]);

  // A late host-layout exception must restore the host chrome and exact Bot row.
  assert.deepEqual(await page.evaluate(async () => {
    const row=document.createElement("div");
    row.dataset.testid="sidebar-workspace-row-local:bot";
    document.body.append(row);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const hidden=getComputedStyle(row).display==="none";
    const query=document.querySelectorAll;
    document.querySelectorAll=function(selector) {
      if (selector==='[data-testid^="sidebar-workspace-row-"]') throw Error("host DOM changed");
      return query.call(this, selector);
    };
    window.__paseoWatchSharedTabs.render();
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    document.querySelectorAll=query;
    const restored=getComputedStyle(row).display!=="none" && !document.querySelector("#paseo-watch-web-top-tabs");
    return {hidden,restored};
  }),{hidden:true,restored:true});
  assert.deepEqual(errors, []);
  t.diagnostic(`Dynamic samples ${samples.length}: ${JSON.stringify(samples.slice(0,3))}`);
});
