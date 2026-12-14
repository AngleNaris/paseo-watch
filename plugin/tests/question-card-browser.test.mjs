import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { build, stop } from "esbuild";
import { chromium } from "playwright";

const chrome = process.env.CHROME_BIN || [join(process.env.ProgramFiles || "", "Google/Chrome/Application/chrome.exe"),
  join(process.env["ProgramFiles(x86)"] || "", "Microsoft/Edge/Application/msedge.exe"), "/usr/bin/chromium"].find(existsSync);

// Host adapter only: render the production card and its form. The daemon is never contacted.
const shim = `import React,{useState} from 'react';
export const Platform={OS:'web'};
function flatten(s){return Array.isArray(s)?Object.assign({},...s.filter(Boolean).map(flatten)):s||{}}
function nativeStyle(raw){const s={display:'flex',borderWidth:0,...flatten(raw)};if(typeof s.lineHeight==='number')s.lineHeight+='px';for(const [k,sides]of Object.entries({paddingHorizontal:['paddingLeft','paddingRight'],paddingVertical:['paddingTop','paddingBottom']})){if(s[k]!==undefined){for(const side of sides)s[side]=s[k];delete s[k]}}if(Object.keys(s).some(k=>/^border.*Width$/.test(k)&&s[k]>0))s.borderStyle='solid';return s}
function node(tag){return React.forwardRef(({children,style,testID,accessibilityLabel,accessibilityRole,accessibilityState,onPress,onHoverIn,onHoverOut,onChangeText,numberOfLines,multiline,editable,textAlignVertical,placeholderTextColor,pointerEvents,contentContainerStyle,...p},ref)=>{const[hovered,H]=useState(false),[focused,F]=useState(false);return React.createElement(tag,{...p,ref,'data-testid':testID,'aria-label':accessibilityLabel,role:accessibilityRole,'aria-checked':accessibilityState?.checked,disabled:p.disabled||editable===false,onClick:onPress,onChange:onChangeText?e=>onChangeText(e.target.value):p.onChange,onMouseEnter:()=>{H(true);onHoverIn?.()},onMouseLeave:()=>{H(false);onHoverOut?.()},onFocus:e=>{F(true);p.onFocus?.(e)},onBlur:e=>{F(false);p.onBlur?.(e)},style:{...(tag==='div'?{display:'flex',flexDirection:'column',minWidth:0}:{}),...nativeStyle(typeof style==='function'?style({pressed:false,hovered,focused}):style)}},children)})}
export const View=node('div'),Text=node('span'),Pressable=node('button'),TextInput=node('textarea');
export const ActivityIndicator=()=>React.createElement('span',{'data-testid':'loading'},'…');
export const StyleSheet={create:x=>x,hairlineWidth:1};
// Lucide host icons, represented by their standard SVG paths at the platform boundary.
const paths={Send:'m22 2-7 20-4-9-9-4Z M22 2 11 13',Circle:'',CircleCheck:'m9 12 2 2 4-4',Bot:'M12 8V4H8 M4 8h16v12H4Z M8 12v4 M16 12v4',HelpCircle:'M9 9a3 3 0 0 1 6 0c0 2-3 2-3 5 M12 17h.01',Check:'m20 6-11 11-5-5',X:'m18 6-12 12 M6 6l12 12'};
export const Icon=({name,size=14,color})=>React.createElement('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:color,strokeWidth:2,'aria-hidden':true,style:{flexShrink:0}},name.includes('Circle')?React.createElement('circle',{cx:12,cy:12,r:10}):null,React.createElement('path',{d:paths[name]||paths.HelpCircle}));
export const WatchRichContent=({content})=>React.createElement('span',null,content);
export const buildTailPreview=text=>({preview:text,truncated:false}),parseWatchRichContent=()=>({hasMedia:false});
export const blurActiveWebElement=()=>{},ensureWatchCardStyles=()=>{},stabilizeCardToggleScroll=()=>{};`;

test("question cards at 390px and desktop dual columns: answers, validation, retry, receipt and no outline", { skip: !chrome && "Chromium required", timeout: 90000 }, async t => {
  let http, browserServer, browser;
  const ports = [], owned = new Set(), requests = [];
  const processes = async () => {
    if (process.platform !== "win32") return [];
    const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command",
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress"], { windowsHide: true, timeout: 15000, maxBuffer: 2 ** 22 });
    return JSON.parse(stdout);
  };
  const capture = async () => {
    if (!browserServer) return;
    owned.add(browserServer.process().pid);
    for (const snapshot = await processes();;) {
      const size = owned.size;
      for (const p of snapshot) if (owned.has(p.ParentProcessId)) owned.add(p.ProcessId);
      if (size === owned.size) break;
    }
  };
  t.after(async () => {
    const errors = [], clean = async fn => { try { await fn(); } catch (e) { errors.push(e.message); } };
    await clean(capture); await clean(() => browser?.close()); await clean(() => browserServer?.close());
    await clean(async () => { if (http) { http.closeAllConnections(); await new Promise(ok => http.close(ok)); } });
    await clean(() => stop());
    for (const port of ports) await clean(() => assert.rejects(fetch(`http://127.0.0.1:${port}`)));
    await clean(async () => assert.deepEqual((await processes()).filter(p => owned.has(p.ProcessId)), [], "owned browser survived"));
    assert.deepEqual(errors, []); t.diagnostic(`Cleanup verified: owned Chromium PIDs ${[...owned]}; ports ${ports}`);
  });
  const entry = `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{EventCard}from'./client/EventCard';
const theme={colors:location.search.includes('light')?{surface0:'#ffffff',surface1:'#f5f5f6',surface2:'#e9e9ed',border:'#ccccd2',foreground:'#202027',foregroundMuted:'#60606b',accent:'#775395',accentForeground:'#ffffff',statusDanger:'#ad3242',statusSuccess:'#32815b',statusWarning:'#8d672a'}:{surface0:'#121518',surface1:'#191d22',surface2:'#252b33',border:'#303740',foreground:'#e6e9ef',foregroundMuted:'#a0a9b7',accent:'#bb98e8',accentForeground:'#19131e',statusDanger:'#e87980',statusSuccess:'#83b896',statusWarning:'#e6b96f'}};
const initial={id:'e',agentId:'a',agentTitle:'Codex 提问验收',workspaceName:'项目',hostLabel:'验收主机',provider:'codex',createdAt:new Date().toISOString(),category:'question',summary:'选择发布渠道？',permission:{requestId:'q',kind:'question',resolved:false,questions:[{id:'0',header:'Question 1',question:'选择发布渠道？先检查手机通知和回复，再决定发布范围。',options:[{label:'测试渠道',description:'仅验证测试设备，保留完整日志'},{label:'正式渠道',description:'面向全部设备'}]},{id:'destination',header:'目标目录',question:'把验证记录保存到哪里？',options:[]}]},handled:false};
function App(){const[event,E]=useState(initial);return <main style={{background:theme.colors.surface0,color:theme.colors.foreground}}><section aria-label="提问卡片">{event.handled?<p>待关注问题已归档</p>:<EventCard event={event} theme={theme} compact={innerWidth<600} isReplySelected={false} isBotFocused={false} canOpenAgent={false} resolvingDecision={null} dismissing={false} onResolvePermission={()=>{throw Error('question approved as tool')}} onReplyTarget={()=>{}} onFocusBot={()=>{}} onToggleHandled={()=>{}} onAnswerQuestion={async(item,answers)=>{const r=await fetch('/reply',{method:'POST',body:JSON.stringify({agentId:item.agentId,eventId:item.id,questionRequestId:item.permission.requestId,message:'',answers})});if(!r.ok)throw Error(await r.text());E({...item,handled:true})}}/>}</section><section aria-label="普通权限卡片"><EventCard event={{...initial,id:'p',category:'permission',summary:'执行需要确认的工具',permission:{requestId:'tool',kind:'tool',resolved:false}}} theme={theme} compact={innerWidth<600} isReplySelected={false} isBotFocused={false} canOpenAgent={false} resolvingDecision={null} dismissing={false} onResolvePermission={()=>{}} onReplyTarget={()=>{}} onFocusBot={()=>{}} onToggleHandled={()=>{}}/></section></main>}
createRoot(document.getElementById('root')).render(<App/>);`;
  const bundled = await build({ stdin: { contents: entry, loader: "tsx", resolveDir: fileURLToPath(new URL("../", import.meta.url)) }, bundle: true, write: false,
    platform: "browser", format: "iife", define: { "process.env.NODE_ENV": '"production"' }, plugins: [{ name: "host", setup(b) {
      b.onResolve({ filter: /^(react-native|@getpaseo\/plugin\/client\/ui)$|\/(WatchMediaBlock|web)$/ }, () => ({ path: "host", namespace: "host" }));
      b.onLoad({ filter: /.*/, namespace: "host" }, () => ({ contents: shim, loader: "jsx", resolveDir: fileURLToPath(new URL("../", import.meta.url)) }));
    } }] });
  let fail = true;
  http = createServer(async (req, res) => {
    if (req.url === "/app.js") return res.writeHead(200, { "Content-Type": "application/javascript" }).end(bundled.outputFiles[0].text);
    if (req.url === "/reply") {
      let body = ""; for await (const data of req) body += data; requests.push(JSON.parse(body));
      if (fail) return res.writeHead(503).end("模拟网络失败，请重试");
      await new Promise(ok => setTimeout(ok, 150)); return res.writeHead(200).end('{}');
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;font:14px system-ui}main{display:grid;grid-template-columns:minmax(0,1fr);min-height:100vh;padding:12px;gap:20px}section{min-width:0}button,textarea{font:inherit}textarea{resize:vertical;width:100%}@media(min-width:900px){main{grid-template-columns:minmax(0,1fr) minmax(0,1fr);padding:24px}}</style><div id="root"></div><script src="/app.js"></script>');
  });
  await new Promise(ok => http.listen(0, "127.0.0.1", ok)); ports.push(http.address().port);
  browserServer = await chromium.launchServer({ executablePath: chrome, headless: true }); ports.push(Number(new URL(browserServer.wsEndpoint()).port));
  t.diagnostic(`Owned browser PID ${browserServer.process().pid}, Node ${process.pid}, command ${chrome} --headless, start ${new Date().toISOString()}, ports ${ports}`);
  browser = await chromium.connect(browserServer.wsEndpoint()); await capture();
  const artifacts = await mkdtemp(fileURLToPath(new URL("./.question-card-evidence-", import.meta.url)));
  t.after(() => rm(artifacts, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  for (const width of [390, 1200]) {
    for (const mode of ["dark", "light"]) {
      fail = true;
      const context = await browser.newContext({ viewport: { width, height: 1000 }, isMobile: width === 390, hasTouch: width === 390 });
      try {
        const page = await context.newPage(), errors = []; page.on("pageerror", e => errors.push(e.message));
        await page.goto(`http://127.0.0.1:${ports[0]}/?${mode}`);
        const card = page.getByRole("region", { name: "提问卡片" });
        await page.getByText("选择发布渠道？先检查手机通知和回复，再决定发布范围。", { exact: true }).waitFor();
        assert.equal(await card.getByRole("button", { name: "批准该权限请求" }).count(), 0);
        await card.getByRole("button", { name: "提交问题回答" }).click(); await card.getByText(/请回答/).waitFor();
        const radio = card.getByRole("radio", { name: "测试渠道" }); await radio.click();
        await card.getByRole("textbox", { name: "回答 目标目录" }).fill('C:/验证/手机与PC');
        assert.equal(await card.getByText(/请回答/).count(), 0);
        const input = card.getByRole("textbox", { name: "回答 Question 1" });
        await input.focus();
        assert.equal(await input.inputValue(), "测试渠道");
        const style = await input.evaluate(e => ({ outline: getComputedStyle(e).outlineStyle, shadow: getComputedStyle(e).boxShadow }));
        assert.equal(style.outline, "none"); assert.equal(style.shadow, "none");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        const rects = await page.locator('section').evaluateAll(es => es.map(e => ({ x: e.getBoundingClientRect().x, y: e.getBoundingClientRect().y })));
        assert.equal(width === 1200 ? rects[0].y === rects[1].y : rects[0].x === rects[1].x, true);
        await page.screenshot({ path: join(artifacts, `${width}-${mode}.png`), fullPage: true });
        await card.getByRole("button", { name: "提交问题回答" }).click(); await card.getByText("回答未能提交，请重试。").waitFor();
        assert.equal(await input.inputValue(), "测试渠道"); assert.equal(await card.getByRole('button', { name: '提交问题回答' }).isEnabled(), true);
        fail = false; const start = requests.length;
        await card.getByRole("button", { name: "提交问题回答" }).dblclick();
        await page.getByText("待关注问题已归档").waitFor(); assert.equal(requests.length, start + 1);
        assert.deepEqual(requests.at(-1), { agentId: "a", eventId: "e", questionRequestId: "q", message: "", answers: { "0": "测试渠道", destination: "C:/验证/手机与PC" } });
        assert.equal(await page.getByTestId('loading').count(), 0); assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }
  }
});
