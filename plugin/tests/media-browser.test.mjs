import "./backend-loader.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { build } from "esbuild";
import { chromium } from "playwright";
const { WatchMedia } = await import("../server/media.ts");
const { Store } = await import("../server/store.ts");
const { WatchSettingsSchema } = await import("../shared/contracts.ts");
const chrome = process.env.CHROME_BIN || [join(process.env.ProgramFiles || "", "Google/Chrome/Application/chrome.exe"),
  join(process.env["ProgramFiles(x86)"] || "", "Microsoft/Edge/Application/msedge.exe")].find(existsSync);
const ffmpeg = process.env.FFMPEG_BIN || join(process.env.USERPROFILE || "", "AppData/Local/hermes/bin/ffmpeg.exe");

test("real React media cards at 390px/1200px: consent, binary RPC, image lightbox, playback/seek, PDF and escaped text", {
  skip: (!chrome || !existsSync(ffmpeg)) && "Set CHROME_BIN and FFMPEG_BIN for browser media verification",
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), "watch-render-test-"));
  const root = join(dir, "workspace"); await mkdir(root);
  let browserServer, browser, http, media;
  const ports = [];
  const ownedBrowserPids = new Map();
  const processSnapshot = async () => {
    if (process.platform !== "win32") return [];
    const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,@{Name='CreatedMs';Expression={([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()}} | ConvertTo-Json -Compress"], { windowsHide: true, timeout: 15000, maxBuffer: 2 ** 20 });
    return JSON.parse(stdout);
  };
  const captureOwnedTree = async () => {
    if (!browserServer) return;
    const processes = await processSnapshot();
    const root = processes.find(p => p.ProcessId === browserServer.process().pid);
    if (root && !ownedBrowserPids.has(root.ProcessId)) ownedBrowserPids.set(root.ProcessId, root.CreatedMs);
    for (let previous = -1; previous !== ownedBrowserPids.size;) {
      previous = ownedBrowserPids.size;
      for (const p of processes) if (ownedBrowserPids.has(p.ParentProcessId) && p.CreatedMs >= ownedBrowserPids.get(p.ParentProcessId)) ownedBrowserPids.set(p.ProcessId, p.CreatedMs);
    }
  };
  t.after(async () => {
    const cleanupErrors = [];
    const clean = async fn => { try { await fn(); } catch (err) { cleanupErrors.push(err.message); } };
    await clean(captureOwnedTree);
    await clean(() => browser?.close()); await clean(() => browserServer?.close());
    await clean(async () => { if (http) { http.closeAllConnections(); await new Promise(ok => http.close(ok)); } });
    await clean(() => media?.dispose());
    await clean(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    for (const port of ports) await assert.rejects(fetch(`http://127.0.0.1:${port}`));
    if (browserServer) assert.notEqual(browserServer.process().exitCode, null, "Chromium still running");
    const survivors = (await processSnapshot()).filter(p => ownedBrowserPids.get(p.ProcessId) === p.CreatedMs);
    assert.deepEqual(survivors, [], "owned Chromium descendant survived teardown");
    assert.deepEqual(cleanupErrors, []);
    t.diagnostic("Test HTTP listener released; Chromium/FFmpeg exited; samples/cache/profile removed");
  });
  const run = async args => {
    const p = spawn(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...args], { windowsHide: true, timeout: 15000, stdio: ["ignore", "ignore", "pipe"] });
    t.diagnostic(`FFmpeg PID ${p.pid}, bounded media fixture generator`);
    let error = ""; p.stderr.on("data", c => { error += c; });
    await new Promise((ok, fail) => { p.on("error", fail); p.on("exit", code => code === 0 ? ok() : fail(Error(error))); });
  };
  await run(["-f", "lavfi", "-i", "color=c=0x334d68:s=640x360:d=2", "-vf", "drawbox=x=80:y=70:w=180:h=180:color=0xe8c89a:t=fill", "-frames:v", "1", join(root, "picture.png")]);
  await run(["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=15:duration=3", "-c:v", "libvpx-vp9", "-an", join(root, "clip.webm")]);
  await run(["-f", "lavfi", "-i", "sine=frequency=440:duration=3", join(root, "tone.wav")]);
  await writeFile(join(root, "report.txt"), '繁星的文件预览\n<img src=x onerror="window.injected=true">\n' + "长行内容".repeat(120));
  // Small, valid one-page PDF fixture with no scripts or external resources.
  const pdfParts = ["%PDF-1.4\n"], offsets = [0];
  for (const object of ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>"]) {
    offsets.push(Buffer.byteLength(pdfParts.join(""))); pdfParts.push(`${offsets.length - 1} 0 obj\n${object}\nendobj\n`);
  }
  const xref = Buffer.byteLength(pdfParts.join("")); pdfParts.push(`xref\n0 4\n0000000000 65535 f \n${offsets.slice(1).map(n => String(n).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  await writeFile(join(root, "page.pdf"), pdfParts.join(""));
  await writeFile(join(root, "bundle.zip"), Buffer.from([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]));
  const settings = WatchSettingsSchema.parse({});
  const api = { agents: { ref: () => ({ cwd: root, refresh: async () => ({ agent: { cwd: root } }) }) } };
  const remote = { normalizeHost: async () => null };
  media = new WatchMedia(new Store(join(dir, "state.json")), () => settings, remote, join(dir, "media-cache"));
  const requests = [];
  const pluginRoot = fileURLToPath(new URL("../", import.meta.url));
  const fanframe = process.env.PASEO_FANFRAME_SOURCE ?? resolve(pluginRoot, "../../paseo-fanframe");
  const fanframeEntry = join(fanframe, "client/rich-message.tsx");
  const mixed = existsSync(fanframeEntry);
  if (process.env.PASEO_FANFRAME_SOURCE) assert.equal(mixed, true, "configured FanFrame source not found");
  const shim = `import React from 'react';
export const Platform={OS:'web'}, Linking={openURL:async()=>{}}, Alert={alert(){}};
function flatten(s){return Array.isArray(s)?Object.assign({},...s.filter(Boolean).map(flatten)):s||{};}
function nativeStyle(raw){const s={borderWidth:0,...flatten(raw)};if(typeof s.lineHeight==='number')s.lineHeight=s.lineHeight+'px';for(const [key,sides] of Object.entries({paddingHorizontal:['paddingLeft','paddingRight'],paddingVertical:['paddingTop','paddingBottom'],marginHorizontal:['marginLeft','marginRight'],marginVertical:['marginTop','marginBottom']})){if(s[key]!==undefined){for(const side of sides)s[side]=s[key];delete s[key]}}if(Object.keys(s).some(k=>/^border.*Width$/.test(k)&&s[k]>0))s.borderStyle='solid';return s;}
function node(tag){return React.forwardRef(({children,style,testID,accessibilityLabel,accessibilityRole,onPress,numberOfLines,...p},ref)=>React.createElement(tag,{...p,ref,'data-testid':testID,'aria-label':accessibilityLabel,role:accessibilityRole,onClick:onPress,style:{...(tag==='div'?{display:'flex',flexDirection:'column',minWidth:0}:{}),...(numberOfLines===1?{whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}:{}),...nativeStyle(typeof style==='function'?style({pressed:false}):style)}},children));}
export const View=node('div'), Text=node('span'), Pressable=node('button'),ScrollView=node('div'),Image=node('img'),ActivityIndicator=node('span');
export const Modal=({visible,children})=>visible?children:null;
export const StyleSheet={create:x=>x,hairlineWidth:1};
export const Icon=({name,size=13,color='currentColor'})=>{const p={Download:'<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',Maximize2:'<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>',Image:'<rect x="3" y="3" width="18" height="18" rx="0"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',Film:'<rect x="2" y="2" width="20" height="20" rx="0"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/>',Volume2:'<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>',FileText:'<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>'};return React.createElement('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:color,strokeWidth:2,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true,style:{flexShrink:0},dangerouslySetInnerHTML:{__html:p[name]||p.FileText}});};
export const Markdown=({children})=>React.createElement('div',null,children);
export const useToast=()=>({show(){}}),copyText=()=>{};
export const useSettings=()=>({});
export const Animated={View,Value:class{setValue(){} interpolate(){return 0}},timing:()=>({start(){},stop(){}}),loop:x=>x};
export const Easing={inOut:x=>x,out:x=>x,ease:x=>x,cubic:x=>x};
const hooks=new Map();
export function callRpc(contract,input,owner="host"){return (async()=>{const r=await fetch('/rpc/'+contract.name,{method:'POST',headers:{'x-test-owner':owner},body:JSON.stringify(input)});if(!r.ok)throw Error(await r.text());return contract.name.endsWith('.chunk')?new Uint8Array(await r.arrayBuffer()):r.json()})();}
export function useRpc(contract){if(!hooks.has(contract.name))hooks.set(contract.name,input=>callRpc(contract,input));return hooks.get(contract.name)}
export const defineRpc=x=>x,defineSettings=x=>x;`;
  const content = ["picture.png", "clip.webm", "tone.wav", "report.txt", "page.pdf", "bundle.zip"].map(name => '```watch-media\n' + JSON.stringify({ path: join(root, name), title: name }) + '\n```').join("\n");
  const entry = `import React from 'react';import{createRoot}from'react-dom/client';
import{WatchRichContent,registerWatchMediaFence}from'./client/WatchMediaBlock';import{callRpc}from'@getpaseo/plugin/client';
${mixed ? 'import{contributeRichMessage}from'+JSON.stringify(fanframeEntry.replaceAll('\\','/'))+';' : ''}import{contributeWatchTimelineCards}from'./client/WatchTimelineCards';
const theme={colors:{surface0:'#121518',surface1:'#191d22',surface2:'#252b33',border:'#303740',foreground:'#e6e9ef',foregroundMuted:'#a0a9b7',accent:'#bb98e8',statusWarning:'#e6b96f',statusDanger:'#e87980'}};
const transforms=[],renderers=[];const cleanup=contributeWatchTimelineCards({addTimelineTransformer:x=>(transforms.push(x),()=>{}),addTimelineRenderer:x=>(renderers.push(x),()=>{})});
const input={type:'assistant_message',text:${JSON.stringify(content)}};const transformed=transforms.find(x=>x.query.itemType==='assistant_message').transform({item:input,phase:'complete'}).items[0];
const Renderer=renderers.find(r=>r.kind===transformed.kind).Component;
function App(){return <main><h1>观星台</h1><Renderer item={transformed} agentId="source" theme={theme} layout={{compact:innerWidth<600}}/><h2>自动转发媒体 · 点按后加载</h2><WatchRichContent content={${JSON.stringify(content.split("\n").slice(0, 3).join("\n"))}} agentId="other" requireConsent theme={theme}/><WatchRichContent content={'![external]('+location.origin+'/external.png)'} requireConsent theme={theme}/></main>}
function Mixed(){
 const host={id:'local',label:'Mixed fixture'}, layout={compact:false,platform:'web'};
 return <MixedRenderer item={mixedRow} agentId='source' theme={theme} host={host} layout={layout}/>;
}
let MixedRenderer,mixedRow;
const query=new URLSearchParams(location.search);
if(query.has('mixed') && ${mixed}){
 const client={addTimelineTransformer:x=>(transforms.push(x),()=>{}),addTimelineRenderer:x=>(renderers.push(x),()=>{})};
 const clearFan=contributeRichMessage(client);
 if(query.get('mixed')==='fan-first') transforms.reverse();
 const text=['媒体之前',${JSON.stringify(content.split('\n').slice(0,3).join('\n'))},'两块之间','[[fanframe-viz:graph-1]]','媒体和图表之后'].join('\\n');
 mixedRow=transforms.filter(x=>x.query.itemType==='assistant_message').map(x=>x.transform({item:{type:'assistant_message',text},phase:'complete'})).find(Boolean).items[0];
 MixedRenderer=renderers.find(x=>x.kind===mixedRow.kind).Component;
 const removeWatch=registerWatchMediaFence({rpc:(c,i)=>callRpc(c,i,'watch-bridge')},()=> 'local');
 window.fixtureCleanup=()=>{removeWatch();clearFan();cleanup()};
}
createRoot(document.getElementById('root')).render(MixedRenderer?<Mixed/>:<App/>);`;
  const bundled = await build({ stdin: { contents: entry, loader: "tsx", resolveDir: fileURLToPath(new URL("../", import.meta.url)) }, bundle: true, write: false, format: "iife", alias: { react: join(pluginRoot, "node_modules/react") }, define: { "process.env.NODE_ENV": '"production"' }, plugins: [{ name: "host-adapters", setup(build) {
    build.onResolve({ filter: /^(?:react-native|@getpaseo\/plugin(?:\/client(?:\/ui)?)?)$/ }, args => ({ path: args.path, namespace: "host-adapters" }));
    build.onLoad({ filter: /.*/, namespace: "host-adapters" }, () => ({ contents: shim, loader: "js", resolveDir: fileURLToPath(new URL("../", import.meta.url)) }));
  } }] });
  const bundle = bundled.outputFiles[0].text;
  http = createServer(async (req, res) => {
    try {
      if (req.url?.startsWith("/rpc/")) {
        let body = ""; for await (const part of req) body += part; const input = JSON.parse(body); requests.push({ method: req.url, owner: req.headers["x-test-owner"], ...input });
        if (req.url === "/rpc/fanframe.visualize.get") {
          res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ title: "混排验证图", html: "<svg role=\"img\" aria-label=\"图表夹具\" viewBox=\"0 0 100 30\"><rect width=\"75\" height=\"25\"/></svg>" }));
          return;
        }
        const value = req.url.endsWith(".cancel") ? media.cancel(input.transferId) : req.url.endsWith(".inspect") ? await media.inspect(input, api) : req.url.endsWith(".chunk") ? await media.chunk(input, api) : await media.fetch(input, api);
        res.writeHead(200, { "Content-Type": value instanceof Uint8Array ? "application/octet-stream" : "application/json" }).end(value instanceof Uint8Array ? value : JSON.stringify(value)); return;
      }
      if (req.url === "/app.js") { res.writeHead(200, { "Content-Type": "text/javascript" }).end(bundle); return; }
      if (req.url === "/external.png") { requests.push({ external: true }); res.writeHead(200, { "Content-Type": "image/png" }).end(await readFile(join(root, "picture.png"))); return; }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;background:#121518;color:#e6e9ef;font:14px system-ui}main{max-width:850px;margin:auto;padding:16px}button{color:inherit;background:transparent;border:0;cursor:pointer;outline:none}button:focus-visible{color:#bb98e8}h1{font-size:18px}h2{font-size:14px}</style><div id="root"></div><script src="/app.js"></script>');
    } catch (err) { res.writeHead(403).end(err.message); }
  });
  await new Promise(ok => http.listen(0, "127.0.0.1", ok)); ports.push(http.address().port);
  browserServer = await chromium.launchServer({ executablePath: chrome, headless: true, args: ["--autoplay-policy=no-user-gesture-required"] });
  t.diagnostic(`Chromium PID ${browserServer.process().pid}; HTTP PID ${process.pid}, port ${ports[0]}, started ${new Date().toISOString()}`);
  browser = await chromium.connect(browserServer.wsEndpoint());
  for (const width of [390, 1200]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, ...(width === 390 ? { isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/145.0.0.0 Mobile Safari/537.36" } : {}) });
    const page = await context.newPage(); const errors = []; page.on("pageerror", e => errors.push(e.message));
    const before = requests.length;
    await page.goto(`http://127.0.0.1:${ports[0]}/`);
    try { await page.waitForSelector("pre", { timeout: 8000 }); await page.waitForSelector("iframe"); }
    catch (err) { t.diagnostic(JSON.stringify({ errors, text: await page.locator("body").innerText(), requests: requests.slice(before).map(r => ({ method: r.method, path: r.path })) })); throw err; }
    await page.waitForFunction(() => [...document.querySelectorAll('video,audio')].every(e => e.readyState >= 1));
    assert.equal(await page.locator("img").count(), 1, "forwarded file loaded before consent");
    assert.ok(!requests.slice(before).some(r => r.agentId === "other"));
    assert.ok(!requests.slice(before).some(r => r.external));
    const dimensions = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: innerWidth, injected: window.injected, raw: document.querySelector('pre').textContent }));
    assert.ok(dimensions.scroll <= dimensions.width, JSON.stringify(dimensions)); assert.equal(dimensions.injected, undefined); assert.match(dimensions.raw, /<img src=x/);
    const headerHeight = await page.locator('[data-testid="paseo-watch-media-card"]').first().evaluate(e => e.firstElementChild.getBoundingClientRect().height);
    assert.ok(headerHeight <= 44, `media header unexpectedly stretched to ${headerHeight}px`);
    // Verify image lightbox has a clear labeled download button with zero focus outline and downloads cleanly.
    await page.locator('img').click(); await page.waitForSelector('#paseo-watch-image-lightbox');
    const lightboxDlBtn = page.locator('[data-testid="paseo-watch-lightbox-download"]');
    await lightboxDlBtn.focus();
    const lbStyle = await lightboxDlBtn.evaluate(el => ({ text: el.textContent, outline: getComputedStyle(el).outlineStyle, shadow: getComputedStyle(el).boxShadow }));
    assert.equal(lbStyle.text, "下载"); assert.equal(lbStyle.outline, "none"); assert.equal(lbStyle.shadow, "none");
    const [lbDownload] = await Promise.all([page.waitForEvent("download"), lightboxDlBtn.click()]);
    assert.equal(lbDownload.suggestedFilename(), "picture.png"); await lbDownload.delete();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('paseo-watch-image-lightbox'));
    // Verify ALL 6 media types (image, video, audio, text, pdf, file) expose visible "下载" buttons with zero focus outline and trigger real downloads.
    const expectedFiles = ["picture.png", "clip.webm", "tone.wav", "report.txt", "page.pdf", "bundle.zip"];
    const dlButtons = page.locator('[data-testid="paseo-watch-media-download"]');
    assert.equal(await dlButtons.count(), expectedFiles.length);
    for (let i = 0; i < expectedFiles.length; i++) {
      const btn = dlButtons.nth(i);
      await btn.focus();
      const btnState = await btn.evaluate(el => ({ text: el.textContent, outline: getComputedStyle(el).outlineStyle, shadow: getComputedStyle(el).boxShadow }));
      assert.equal(btnState.text, "下载"); assert.equal(btnState.outline, "none"); assert.equal(btnState.shadow, "none");
      const [dl] = await Promise.all([page.waitForEvent("download"), btn.click()]);
      assert.equal(dl.suggestedFilename(), expectedFiles[i]); await dl.delete();
    }
    // Verify file card also exposes inline "下载文件" button and consent card exposes one-click download button.
    const [inlineFileDl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "下载此文件" }).click()]);
    assert.equal(inlineFileDl.suggestedFilename(), "bundle.zip"); await inlineFileDl.delete();
    assert.ok((await page.getByRole("button", { name: "加载并下载媒体文件" }).count()) >= 1);
    const playback = await page.evaluate(async () => {
      const results = [];
      for (const element of document.querySelectorAll('video,audio')) {
        await element.play(); const duration = element.duration;
        await new Promise((ok, fail) => { element.addEventListener('seeked', ok, { once: true }); element.addEventListener('error', fail, { once: true }); element.currentTime = Math.min(1.5, duration / 2); });
        results.push({ kind: element.tagName, duration, time: element.currentTime, playing: !element.paused, controls: element.controls, outline: getComputedStyle(element).outlineStyle, scheme: getComputedStyle(element).colorScheme }); element.pause();
      }
      return results;
    });
    assert.equal(playback.length, 2); for (const state of playback) { assert.ok(state.duration >= 2.9); assert.ok(state.time >= 1); assert.equal(state.playing, true); assert.equal(state.controls, true); assert.equal(state.outline, 'none'); assert.equal(state.scheme, 'dark'); }
    const consentBtn = page.getByRole('button', { name: '加载此媒体文件' }).first();
    await consentBtn.scrollIntoViewIfNeeded();
    await consentBtn.click();
    await page.waitForFunction(() => document.querySelectorAll('img').length === 2);
    assert.ok(requests.slice(before).some(r => r.agentId === "other")); assert.deepEqual(errors, []);
    const consentDownloadBtn = page.getByRole('button', { name: '加载并下载媒体文件' }).first();
    await consentDownloadBtn.scrollIntoViewIfNeeded();
    const [consentDownload] = await Promise.all([page.waitForEvent("download"), consentDownloadBtn.click()]);
    assert.equal(consentDownload.suggestedFilename(), "external.png"); await consentDownload.delete();
    await page.waitForFunction(() => document.querySelectorAll('img').length === 3);
    // The React commit can precede the browser's (lazy) image request. Assert the
    // completed load rather than racing the server log after node insertion.
    await page.locator('img[src$="/external.png"]').scrollIntoViewIfNeeded();
    await page.waitForFunction(() => [...document.images].some(img => img.src.endsWith('/external.png') && img.complete && img.naturalWidth > 0));
    assert.ok(requests.slice(before).some(r => r.external));
    await captureOwnedTree();
    if (process.env.WATCH_MEDIA_QA_DIR) { await mkdir(process.env.WATCH_MEDIA_QA_DIR, { recursive: true }); await page.screenshot({ path: join(process.env.WATCH_MEDIA_QA_DIR, `media-${width}.png`), fullPage: true }); }
    t.diagnostic(`${width}px (${width === 390 ? "Android WebView viewport emulation" : "desktop"}): no overflow, image/Escape, video+audio play/seek, PDF Blob, plain text and explicit consent passed`);
    await context.close();
  }
  if (mixed) {
    for (const order of ["watch-first", "fan-first"]) {
      const page = await browser.newPage();
      const before = requests.length;
      const errors = []; page.on("pageerror", error => errors.push(error.message));
      await page.goto("http://127.0.0.1:" + ports[0] + "/?mixed=" + order);
      const row = page.getByTestId("fanframe-rich-message");
      await row.locator("img").waitFor();
      await row.frameLocator("iframe").getByRole("img", { name: "图表夹具" }).waitFor();
      const text = await row.innerText();
      assert.ok(text.indexOf("媒体之前") < text.indexOf("两块之间") && text.indexOf("两块之间") < text.indexOf("混排验证图") && text.indexOf("混排验证图") < text.indexOf("媒体和图表之后"));
      assert.ok(requests.slice(before).some(req => req.method === "/rpc/watch.media.inspect" && req.owner === "watch-bridge"));
      assert.ok(requests.slice(before).some(req => req.method === "/rpc/fanframe.visualize.get" && req.owner === "host"));
      assert.deepEqual(errors, []);
      await page.evaluate(() => window.fixtureCleanup());
      await page.close();
    }
    t.diagnostic("Same assistant row rendered actual Watch image and FanFrame sandboxed chart in both orders");
  }
});
