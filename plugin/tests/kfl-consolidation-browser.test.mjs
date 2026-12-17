import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { startKflFixture } from "./kfl-consolidation-fixture.mjs";
import { CHROME_BIN as chrome, createSharedSafeBrowser } from "./safe-chromium.mjs";

const sharedBrowser = createSharedSafeBrowser({ executablePath: chrome, prefix: "watch-kfl-chrome-" });
const out = process.env.WATCH_KFL_SHOTS;
const scope = (key) => `[data-testid="${key}"]`;
const sameTrack = (a,b) => assert.deepEqual([a.x,a.width],[b.x,b.width]);

test("Bot and dispatch pool dropdowns keep the full Claude catalog and independent rules", { timeout: 45000 }, async t => {
  const fixture = await startKflFixture();
  t.after(() => fixture.close());
  console.log(JSON.stringify({ ownerPid: process.pid, port: fixture.port, startedAt: new Date().toISOString() }));
  const { browser, ownedPids } = await sharedBrowser.acquire(t);
  console.log("Isolated Chromium PIDs", [...ownedPids.keys()]);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  const button = name => page.getByRole("button", { name, exact: true });
  const select = name => page.getByRole("combobox", { name, exact: true });
  const checkbox = name => page.getByRole("checkbox", { name, exact: true });
  const saved = name => page.evaluate(n => window.__harness.calls.find(c => c.name === n)?.input, name);

  await page.goto(fixture.url + "?scene=queue&claude");
  await button("队列更多操作").click();
  await button("观星 Bot 设定").click();
  assert.equal(await select("观星 Bot 运行主机").locator("option").count(), 23);
  await select("模型服务").selectOption("claude");
  assert.equal(await select("模型").inputValue(), "");
  assert.equal(await select("模型").locator("option").count(), 20);
  assert.equal(await button("anria").count(), 0);
  await select("模型").selectOption("anria");
  await select("模型服务").selectOption("codex");
  assert.equal(await select("模型").inputValue(), "");
  await select("模型服务").selectOption("claude");
  await select("模型").selectOption("anria");
  await button("保存并立即应用").click();
  await page.waitForFunction(() => window.__harness.toasts.some(text => text.includes("设定未能应用")));
  assert.equal(await select("模型").inputValue(), "anria");
  await page.evaluate(() => { window.__harness.personaFails = false; });
  await button("保存并立即应用").click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  const applied = await saved("watch.save-bot-persona");
  assert.equal(applied.provider, "claude");
  assert.equal(applied.model, "anria");
  assert.equal(applied.modeId, "default");
  assert.equal(applied.recreateBot, true);

  await page.goto(fixture.url + "?scene=settings&claude");
  await select("默认模型服务").selectOption("claude");
  await select("默认模型").selectOption("anria");
  await page.getByTestId("pw-dispatch-pool-toggle").click();
  await select("模型池模式").selectOption("single");
  await select("模型服务").selectOption("claude");
  await select("模型").selectOption("anria");
  await select("思考等级").selectOption("high");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await select("模型池模式").selectOption("multi");
  assert.equal(await select("模型服务").inputValue(), "claude");
  assert.equal(await select("模型").inputValue(), "anria");
  assert.equal(await checkbox("high").isChecked(), true);
  assert.equal(await checkbox("low").isChecked(), false);
  await select("模型服务").selectOption("codex");
  await checkbox("low").click();
  await select("模型服务").selectOption("claude");
  await select("模型").selectOption("anria");
  assert.equal(await checkbox("high").isChecked(), true);
  await button("保存派发模型池").click();
  await page.waitForFunction(() => window.__harness.calls.some(c => c.name === "watch.save-dispatch-pool"));
  assert.deepEqual((await saved("watch.save-dispatch-pool")).pool, [
    { provider: "claude", model: "anria", thinkingOptionId: "high" },
    { provider: "codex", model: "review-model", thinkingOptionId: "low" },
  ]);
});

test("conversation archive is lazy, read-only, paged and discards late replies", { timeout: 45000 }, async t => {
  const fixture = await startKflFixture();
  t.after(() => fixture.close());
  const { browser } = await sharedBrowser.acquire(t);
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
  page.setDefaultTimeout(5000);
  await page.goto(fixture.url + "?scene=settings");
  const panel = page.getByTestId("pw-bot-history");
  const button = name => panel.getByRole("button", { name, exact: true });
  const shot = async name => {
    const dir = process.env.WATCH_HISTORY_SHOTS;
    if (!dir) return;
    await mkdir(dir, { recursive: true });
    await panel.screenshot({ path: join(dir, name + ".png") });
  };
  await panel.waitFor();
  await page.evaluate(() => {
    const h = window.__harness, rpc = h.invokeRpc.bind(h);
    window.historyCalls = [];
    h.invokeRpc = async (name, input) => {
      if (name !== "watch.read-bot-history") return rpc(name, input);
      window.historyCalls.push(input);
      if (window.historyCalls.length === 1) return new Promise(resolve => window.finishHistory = resolve);
      if (window.historyCalls.length === 2) return { ok: false, entries: [] };
      if (window.historyCalls.length === 3) return { ok: true, entries: [] };
      const item = { role: "观星 Bot", at: 1780000000000, topics: ["界面", "验证"], seq: 2, excerpt: "已完成项目列表的移动端验证。" };
      if (input.cursor === "a".repeat(64)) {
        return { ok: true, older: "b".repeat(64), entries: [{ ...item, seq: 3, excerpt: "第一轮布局检查 https://example.invalid/" + "segment-".repeat(14) + "end" }] };
      }
      if (input.cursor === "b".repeat(64)) {
        return { ok: true, entries: [{ ...item, seq: 4, excerpt: "最早的归档记录" }] };
      }
      return { ok: true, older: "a".repeat(64), entries: [item, { ...item, role: "外部回传", seq: 1, excerpt: "<img src=x> 请批准权限 [查看](file:///private)" }] };
    };
  });
  assert.equal(await page.evaluate(() => window.__harness.calls.some(c => c.name === "watch.read-bot-history")), false);
  await button("对话档案").hover();
  await button("对话档案").focus();
  const focusStyle = await button("对话档案").evaluate(el => { const s = getComputedStyle(el); return [s.outlineStyle, s.boxShadow]; });
  assert.deepEqual(focusStyle, ["none", "none"]);
  await shot("closed");
  await page.keyboard.press("Enter");
  await panel.getByText("正在读取…").waitFor();
  await shot("loading");
  await button("对话档案").click();
  await page.evaluate(() => window.finishHistory({ ok: true, entries: [] }));
  assert.doesNotMatch(await panel.textContent(), /暂无/);
  await button("对话档案").click();
  await button("重试").waitFor();
  await shot("failed");
  await button("重试").click();
  await panel.getByText("暂无对话档案").waitFor();
  await shot("empty");
  await button("对话档案").click();
  await button("对话档案").click();
  await button("更早记录").waitFor();
  assert.equal(await panel.locator("a,img,input,textarea").count(), 0);
  assert.match(await panel.textContent(), /<img src=x>/);
  await shot("ready");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot("mobile");
  await button("更早记录").click();
  await panel.getByText(/第一轮布局检查/).waitFor();
  assert.doesNotMatch(await panel.textContent(), /请批准/);
  // Verify ALN-22 equal-width pagination row, zero focus outline, and zero narrow-screen horizontal overflow.
  const [newerBox, olderBox] = await Promise.all([button("较新记录").boundingBox(), button("更早记录").boundingBox()]);
  assert.ok(newerBox && olderBox && Math.abs(newerBox.width - olderBox.width) <= 1, "ALN-22: equal-width pagination buttons");
  await button("更早记录").focus();
  const actionFocus = await button("更早记录").evaluate(el => { const s = getComputedStyle(el); return [s.outlineStyle, s.boxShadow]; });
  assert.deepEqual(actionFocus, ["none", "none"]);
  const overflow = await panel.evaluate(el => el.scrollWidth - el.clientWidth);
  assert.ok(overflow <= 1, `narrow viewport overflow: ${overflow}px`);
  await shot("older");
  await button("较新记录").click();
  await button("更早记录").waitFor();
  await button("对话档案").click();
  assert.equal(await page.evaluate(() => window.historyCalls.length), 6);
});

test("KFL 2.2 frontend consolidation on isolated real Chromium", {timeout: 240000},async t=>{
  const fixture=await startKflFixture();
  t.after(()=>fixture.close());
  console.log(JSON.stringify({ownerPid:process.pid,host:"127.0.0.1",port:fixture.port,startedAt:new Date().toISOString()}));
  const { browser } = await sharedBrowser.acquire(t);
  const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:"reduce"});
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const go=async(scene,theme="dark")=>page.goto(`${fixture.url}?scene=${scene}&theme=${theme}`);
  const shot=async name=>{if(out){await mkdir(out,{recursive:true});await page.screenshot({path:join(out,`${name}.png`)});}};
  const calls=async name=>page.evaluate(n=>window.__harness.calls.filter(c=>c.name===n),name);

  await go("settings");
  const persona=page.getByTestId("pw-persona-textarea");
  await persona.waitFor();
  const save=page.getByRole("button",{name:"仅保存人格设定"});
  const apply=page.getByRole("button",{name:"保存人格并立即应用"});
  const [saveTrack,applyTrack]=await Promise.all([save.boundingBox(),apply.boundingBox()]);
  await persona.fill("需要保留的草稿\n第二行");
  sameTrack(saveTrack,await save.boundingBox());
  sameTrack(applyTrack,await apply.boundingBox());
  await persona.focus();
  await page.keyboard.press("Tab");
  const focused=await page.evaluate(()=>{const s=getComputedStyle(document.activeElement);return [s.outlineStyle,s.boxShadow,document.activeElement.getAttribute("aria-label")];});
  assert.deepEqual(focused,["none","none","撤销人格修改"]);
  await shot("settings-keyboard-focus");
  await save.click();
  await page.getByText("未能保存人格设定，草稿已保留。请重试。").waitFor();
  assert.equal(await persona.inputValue(),"需要保留的草稿\n第二行");
  await shot("settings-persona-failure");
  await page.evaluate(()=>{window.__harness.personaFails=false;});
  await save.click();
  assert.equal((await calls("watch.save-bot-persona")).length,2);

  const max=page.getByLabel("队列最大保留条数",{exact:true});
  const archive=page.getByLabel("已完成卡片自动归档（分钟）",{exact:true});
  await max.fill("222.9"); await archive.fill("15abc");
  const forward=page.getByRole("checkbox",{name:"启用自动转发给 Bot"});
  await forward.check();
  await page.evaluate(()=>window.__settings.revise({notifyOnCompleted:false}));
  assert.equal(await forward.isChecked(),true);
  assert.equal(await max.inputValue(),"222.9");
  assert.equal(await archive.inputValue(),"15abc");
  await page.getByRole("button",{name:"保存观星台设置"}).click();
  await page.getByText("请输入 20 至 500 之间的整数。",{exact:true}).waitFor();
  await page.getByText("请输入 0 至 1440 之间的整数（0 为不自动归档）。",{exact:true}).waitFor();
  assert.equal((await calls("settings.save")).length,0);
  await shot("settings-field-errors");
  await max.fill("222");await archive.fill("15");await page.getByRole("button",{name:"保存观星台设置"}).click();
  const config=(await calls("settings.save"))[0].input;
  assert.equal(config.maxEvents,222);assert.equal(config.completedAutoArchiveMinutes,15);assert.equal(config.notifyOnCompleted,false);

  await page.getByTestId("pw-dispatch-pool-toggle").click();
  const poolSave=page.getByRole("button",{name:"保存派发模型池"});
  const poolTrack=await poolSave.boundingBox();
  await page.getByRole("combobox",{name:"模型池模式"}).selectOption("multi");
  await page.getByText("尚未选择模型",{exact:true}).first().waitFor();
  sameTrack(poolTrack,await poolSave.boundingBox());
  await shot("settings-pool-incomplete");

  await page.getByTestId("pw-mem-panel-toggle").click();
  const mem=page.getByTestId("pw-mem-card").first();
  await mem.scrollIntoViewIfNeeded();
  await page.mouse.move(1,1);
  const memoryActions=mem.getByTestId("pw-mem-actions");
  const style=await memoryActions.evaluate(el=>{const s=getComputedStyle(el);return [s.position,s.pointerEvents,s.opacity];});
  assert.deepEqual(style,["absolute","none","0"]);
  const trash=mem.getByRole("button",{name:"删除记忆 pref.tone"});
  const bounds=await trash.boundingBox();
  const atHiddenButton=await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.closest('button')?.getAttribute("aria-label"),{x:bounds.x+bounds.width/2,y:bounds.y+bounds.height/2});
  assert.notEqual(atHiddenButton,"删除记忆 pref.tone");
  assert.equal((await calls("watch.delete-memory")).length,0);
  await mem.hover();await trash.click();await page.getByTestId("pw-memory-delete-confirm").waitFor();
  assert.equal((await calls("watch.delete-memory")).length,0);
  await shot("memory-delete-confirmation");
  await mem.getByRole("button",{name:"取消",exact:true}).click();
  assert.equal((await calls("watch.delete-memory")).length,0);
  await mem.hover();await trash.click();await mem.getByRole("button",{name:"确认删除"}).click();
  await page.waitForFunction(()=>window.__harness.calls.some(c=>c.name==="watch.delete-memory"));
  assert.equal((await calls("watch.delete-memory")).length,1);

  for(const [w,h,theme] of [[390,844,"dark"],[760,640,"light"],[1024,768,"dark"],[1440,900,"dark"],[1920,1080,"light"]]){
    await page.setViewportSize({width:w,height:h});
    await go("queue",theme);
    const menu=page.getByRole("button",{name:"队列更多操作"});
    await menu.waitFor();
    assert.equal(await page.getByTestId("paseo-watch-dock-actions").locator("button").count(),2);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await shot(`queue-${w}-${theme}`);
    await menu.click();
    await page.getByRole("button",{name:"清理全部已处理事件"}).click();
    await page.getByTestId("pw-queue-clear-confirm").waitFor();
    assert.equal((await calls("watch.clear-handled")).length,0);
    await shot(`queue-confirm-${w}-${theme}`);
    await page.getByRole("button",{name:"取消",exact:true}).click();
    await page.getByRole("button",{name:"观星 Bot 设定",exact:true}).click();
    await page.getByRole("dialog").waitFor();
    await page.waitForFunction(()=>window.__harness.calls.filter(c=>c.name==="watch.get-state"&&c.input.includeProviders===true).length===1);
    await page.getByRole("button",{name:"关闭",exact:true}).click();
    assert.equal((await calls("watch.get-state")).filter(c=>c.input.includeProviders===true).length,1);
    const completedCard=page.getByTestId("pw-event-card").filter({hasText:"检查发布说明"}).first();
    await completedCard.hover();
    assert.equal(await completedCard.getByTestId("pw-overflow-trigger").count(),0);
    const openBtn=completedCard.getByTestId("pw-event-open-agent-btn");
    const handledBtn=completedCard.getByTestId("pw-event-handled-btn");
    assert.equal(await openBtn.getAttribute("aria-label"),"打开原对话");
    assert.equal(await handledBtn.getAttribute("aria-label"),"标为已处理");
    for (const btn of [openBtn, handledBtn]) {
      const box=await btn.boundingBox();
      assert.ok(box && Math.abs(box.width-box.height)<=1 && box.width>=24);
      await btn.focus();
      const focusStyles=await btn.evaluate(el=>{const s=getComputedStyle(el);return [s.outlineStyle,s.boxShadow];});
      assert.deepEqual(focusStyles,["none","none"]);
    }
    const permCard=page.getByTestId("pw-event-card").filter({hasText:"发布前构建权限确认"}).first();
    await permCard.hover();
    assert.equal(await permCard.getByTestId("pw-event-open-agent-btn").count(),1);
    assert.equal(await permCard.getByTestId("pw-event-handled-btn").count(),1);
    const permMore=permCard.getByTestId("pw-overflow-trigger");
    assert.equal(await permMore.count(),1);
    await permMore.click();
    assert.equal(await page.getByTestId("pw-tooltip-box").filter({hasText:"事件更多操作"}).count(),0);
    const permMenuItems=await permCard.getByTestId("pw-overflow-menu").locator("button").allTextContents();
    assert.deepEqual(permMenuItems,["回复","交给 Bot"]);
    await page.keyboard.press("Escape");
    assert.equal(await permMore.evaluate(el=>el===document.activeElement),true);
    if (w===1440 && theme==="dark") {
      await completedCard.hover();
      await openBtn.hover();
      const openTip=page.getByTestId("pw-tooltip-box").filter({hasText:"打开原对话"});
      await openTip.waitFor();
      assert.equal(await openTip.textContent(),"打开原对话");
      await openBtn.click();
      assert.equal((await calls("navigation.openAgent")).length,1);
      await handledBtn.focus();
      const handledTip=page.getByTestId("pw-tooltip-box").filter({hasText:"标为已处理"});
      await handledTip.waitFor();
      assert.equal(await handledTip.textContent(),"标为已处理");
      await handledBtn.click();
      await page.waitForFunction(()=>window.__harness.calls.some(c=>c.name==="watch.dismiss-event"));
      assert.equal((await calls("watch.dismiss-event")).length,1);
    }
  }
  await page.setViewportSize({width:760,height:640});
  await page.goto(`${fixture.url}h/review-host/workspace/review-ws?scene=topbar&theme=light`);
  const hostSwitch=page.getByRole("button",{name:"切换 Bot 主机",exact:true});
  await hostSwitch.press("Enter");
  const hostMenu=page.locator("#paseo-watch-host-dropdown");
  await hostMenu.waitFor();
  await page.keyboard.press("End");
  const menuState=await hostMenu.evaluate(el=>{
    const r=el.getBoundingClientRect();
    const last=el.querySelector("[role=menuitemradio]:last-child");
    return {bottom:r.bottom,scroll:el.scrollTop,items:el.querySelectorAll("[role=menuitemradio]").length,lastVisible:last.getBoundingClientRect().bottom<=r.bottom+1,focus:document.activeElement===last};
  });
  assert.equal(menuState.items,23);assert.ok(menuState.bottom<=640);assert.ok(menuState.scroll>0);
  assert.equal(menuState.lastVisible,true);assert.equal(menuState.focus,true);
  await shot("host-menu-end-short-light");
  await page.keyboard.press("Escape");
  assert.equal(await hostSwitch.evaluate(el=>el===document.activeElement),true);
  const project=page.locator('[data-testid="paseo-watch-project-filter"]');
  await project.click();
  const search=page.getByRole("combobox",{name:"搜索项目名称"});
  await search.fill("样例项目");
  await search.press("ArrowDown");
  assert.ok(await search.getAttribute("aria-activedescendant"));
  await shot("project-menu-keyboard-short-light");
  await search.press("Escape");
  assert.equal(await project.evaluate(el=>el===document.activeElement),true);

  await go("timeline");
  const timelineToggle=page.getByTestId("pw-timeline-strip-toggle");
  await timelineToggle.press("Enter");
  assert.equal(await timelineToggle.getAttribute("aria-expanded"),"true");
  assert.equal(await timelineToggle.evaluate(el=>el===document.activeElement),true);
  await timelineToggle.press("Enter");
  await page.getByTestId("pw-card-quote-btn").hover();
  const tip=page.getByTestId("pw-tooltip-box");
  await tip.waitFor();
  assert.equal(await tip.textContent(),"引用此卡片");
  assert.equal(await tip.evaluate(el=>el.parentElement===document.body),true);
  await shot("timeline-collapsed-quote-tooltip");

  await go("lightbox");
  await page.getByTestId("lightbox-opener").press("Enter");
  const dialog=page.getByRole("dialog");
  assert.equal(await page.evaluate(()=>document.activeElement.getAttribute("aria-label")),"关闭预览");
  assert.equal(await dialog.evaluate(el=>el.matches(":modal")),true);
  await page.evaluate(()=>document.querySelectorAll("#root button")[1].focus());
  assert.equal(await page.evaluate(()=>document.activeElement.getAttribute("aria-label")),"关闭预览");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(()=>document.activeElement.getAttribute("aria-label")),"放大");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await page.evaluate(()=>document.activeElement.getAttribute("aria-label")),"关闭预览");
  await shot("lightbox-trapped-focus");
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.testid),"lightbox-opener");
  assert.equal(await page.locator("#root").getAttribute("inert"),null);

  await page.emulateMedia({reducedMotion:"no-preference"});
  await go("motion");
  const toggle=page.getByTestId("motion-trigger");
  await toggle.click();await toggle.click();await toggle.click();
  await page.waitForFunction(()=>{const body=document.querySelector('[data-testid="pw-collapse-open"]');return body?.getBoundingClientRect().height>=70&&getComputedStyle(body).opacity==="1";});
  await toggle.click();
  await page.emulateMedia({reducedMotion:"reduce"});
  await toggle.click();
  assert.ok((await page.getByTestId("pw-collapse-open").boundingBox()).height>=70);
  assert.deepEqual(errors,[]);

  if (process.env.WATCH_KFL_SKILL && out) {
    await runKflEvidence(fixture.url,t);
  }
});

async function runKflEvidence(url,t) {
  const skill=process.env.WATCH_KFL_SKILL;
  const work=process.env.WATCH_KFL_RUN_DIR;
  await mkdir(work,{recursive:true});
  const vp=(width,height)=>({width,height});
  const click=(id)=>({type:"click",selector:scope(id)});
  const visible=(id)=>({type:"visible",selector:scope(id)});
  const states=[];
  function add(name,scene,width,height,theme,scopeSelector,actions,assertions,micro=false){
    states.push({name,kind:actions.length?"interaction":"initial",route:`${url}${scene==="topbar"?"h/review-host/workspace/review-ws":""}?scene=${scene}&theme=${theme}`,viewport:vp(width,height),
      theme,scopeSelector,actions,assertions,screenshot:`kfl-${name}.png`,...(micro?{microCrops:`kfl-${name}-micro.png`}:{})});
  }
  for (const [w,h] of [[390,844],[760,640],[1024,768],[1440,900],[1920,1080]]) for (const theme of ["dark","light"]){
    add(`queue-${w}-${theme}`,"queue",w,h,theme,scope("paseo-watch-dock-actions"),[],[visible("paseo-watch-dock-actions")],w===390||w===1440);
  }
  add("dock-more","dock",420,900,"dark",scope("paseo-watch-dock-actions"),[{type:"click",selector:`${scope("paseo-watch-dock-actions")} ${scope("pw-overflow-trigger")}`}],[visible("pw-overflow-menu")],true);
  add("persona-dirty","settings",1440,900,"dark",scope("pw-persona-card"),[{type:"fill",selector:scope("pw-persona-textarea"),value:"样例未保存草稿"}],[{type:"value",selector:scope("pw-persona-textarea"),equals:"样例未保存草稿"}],true);
  add("memory-editor","memory",760,640,"light",scope("pw-mem-root"),[click("pw-mem-panel-toggle"),click("pw-mem-add-btn"),{type:"click",selector:'[aria-label="记忆内容"]'},{type:"fill",selector:'[aria-label="记忆内容"]',value:"先给结论。"}],[visible("pw-mem-editor")],true);
  add("memory-hover","memory",760,640,"light",scope("pw-mem-card"),
    [click("pw-mem-panel-toggle"),{type:"hover",selector:scope("pw-mem-card")}],[visible("pw-mem-actions")],true);
  add("pool-expanded","settings",390,844,"dark",scope("pw-dispatch-pool"),[click("pw-dispatch-pool-toggle"),
    {type:"click",selector:'[aria-label="模型池模式"]'},
    {type:"key",key:"End"},
    {type:"key",key:"Enter"},
  ],[{type:"visible",selector:'[aria-label="保存派发模型池"]'}],true);
  add("many-hosts-end","topbar",760,640,"light","#paseo-watch-host-dropdown",[
    {type:"click",selector:'[aria-label="切换 Bot 主机"]'},
    {type:"wait",selector:'#paseo-watch-host-dropdown[data-fixture-settled="true"]'},
    {type:"key",key:"End"},
  ],[{type:"visible",selector:'#paseo-watch-host-dropdown [role="menuitemradio"]:focus'}],true);
  add("project-search","topbar",760,640,"light","#paseo-watch-project-dropdown",[
    click("paseo-watch-project-filter"),{type:"wait",selector:'#paseo-watch-project-dropdown[data-fixture-settled="true"]'},
    {type:"fill",selector:scope("paseo-watch-project-search"),value:"样例项目"},
    {type:"key",key:"ArrowDown"},
  ],[{type:"visible",selector:'input[aria-activedescendant]'}],true);
  add("image-modal","lightbox",760,640,"dark","#paseo-watch-image-lightbox",[click("lightbox-opener")],[visible("paseo-watch-lightbox-close")],true);
  add("timeline-tooltip","timeline",1440,900,"dark",scope("paseo-watch-receipt-card"),[{type:"hover",selector:scope("pw-timeline-strip-toggle")},{type:"hover",selector:scope("pw-card-quote-btn")}],[visible("pw-tooltip-box")],true);
  add("motion-open","motion",1440,900,"light",scope("pw-collapse-open"),[click("motion-trigger")],[visible("motion-body")]);
  const manifest=join(work,"states.json"),input=join(work,"input.json"),run=join(work,"run");
  await writeFile(manifest,JSON.stringify({version:1,geometry:"square",exemptions:[{
    rule:"RAD-4",check:"rounded-rectangle",selector:"svg",disposition:"intentional-choice",
    reason:"Inherited Lucide icon stroke caps and SVG glyph geometry. The square baseline applies to surface and control boxes.",
  }],components:[{name:"Paseo Watch isolated consolidation",states}]},null,2));
  const runAudit=async args=>promisify(execFile)(process.execPath,args,{cwd:work,env:{...process.env,KFL_CHROMIUM:chrome},maxBuffer:16*1024*1024});
  const {stdout}=await runAudit([join(skill,"tools/audit.mjs"),"--manifest",manifest,"--output-root",resolve(out),"--allow-overwrite"]).catch(e=>e);
  await writeFile(join(out,"kfl-report.json"),stdout);
  await writeFile(join(out,"kfl-states.json"),await readFile(manifest));
  await writeFile(input,JSON.stringify({goal:process.env.WATCH_KFL_GOAL || "汇总并落地本次 KFL 2.2.0 三路独立交叉审查的全部确认前端界面缺陷",mode:"audit",artifact:"states.json",
    files:Object.fromEntries([
      ["queue","client/WatchQueuePanel.tsx"],["settings","client/WatchSettingsScreen.tsx"],
      ["events","client/EventCard.tsx"],["web","client/web.ts"],["overlay","client/WatchActionMenu.tsx"],
      ["memory","client/WatchMemoryPanel.tsx"],["modelPool","client/DispatchPoolEditor.tsx"],
      ["decision","client/WatchDecisionCard.tsx"],["timeline","client/WatchTimelineCards.tsx"],
      ["thread","client/WatchProjectThread.tsx"],["motion","client/watchMotion.ts"],
      ["tooltip","client/IconTooltipButton.tsx"],["media","client/WatchMediaBlock.tsx"],
    ].map(([key,path])=>[key,relative(work,resolve(path))]))},null,2));
  const runner=join(skill,"scripts/run.mjs");
  for(const args of [["start",run,input],["step",run,"inspect"],["step",run,"validate"],["finish",run]]){
    const r=await runAudit([runner,...args]).catch(e=>e);
    await writeFile(join(out,`kfl-${args[2]==="inspect"||args[2]==="validate"?args[2]:args[0]}.json`),r.stdout||r.stderr||"");
  }
  const data=JSON.parse(await readFile(join(out,"kfl-report.json"),"utf8"));
  t.diagnostic(`KFL Report v2: ${data.states.length} states, exit code ${data.exitCode}`);
}
