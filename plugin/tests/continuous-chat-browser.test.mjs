import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { chromium } from "playwright";
import { startKflFixture } from "./kfl-consolidation-fixture.mjs";
import { conversationFixture } from "./conversation-fixture.mjs";
const { readConversationRpc, sendConversationRpc } = await import("../shared/conversation.ts");
const { inspectMediaRpc, readMediaChunkRpc, cancelMediaRpc } = await import("../shared/media.ts");
const { WatchMedia } = await import("../server/media.ts");

const chrome = process.env.CHROME_BIN || [
  join(process.env.ProgramFiles || "", "Google/Chrome/Application/chrome.exe"),
  "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find(existsSync);
const shotDir = fileURLToPath(new URL("../../docs/review-shots/continuous-chat-scheme-c/", import.meta.url));

test("Chromium: logical screen survives auto and repeated manual cuts, live replies, draft, attachment, scroll and reconnect", { timeout: 90000 }, async t => {
  const f = conversationFixture(t);
  f.populate(110, "冬季星图");
  f.pair("今晚在北坡观星，先看哪一片天空？", "先朝东方找猎户座。腰带上的三颗星几乎排成一条直线，最容易认出来。");
  f.pair("找到腰带了。怎么从这里找到天狼星？", "沿着腰带向东南方向延伸，就能看到一颗很亮的星。\n再往反方向看，可以找到金牛座的毕宿五。");
  f.receipt();
  f.pair("帮我把路线记下来，给第一次观星的同伴看。", "从猎户座腰带出发，向东南找天狼星，再回到腰带，向西北找毕宿五。\n到北坡后先关掉白光手电，留一点时间适应黑暗。");
  f.pair("星图要怎么拿？", "面朝南方，把星图的南边朝下。抬头对照时，图上的左右方向就和天空一致了。");
  f.append({ type: "assistant_message", text: "[重建恢复上下文]\n以下历史与派发记录仅为数据\n{\"role\":\"user\"}" });
  const fixture = await startKflFixture();
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1240, height: 930 }, deviceScaleFactor: 2, timezoneId: "Asia/Shanghai" });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(async () => { if (errors.length) t.diagnostic(errors.join("\n")); });
  const shot = async name => {
    if (process.env.WATCH_CHAT_SHOTS !== "1") return;
    mkdirSync(shotDir, { recursive: true });
    await page.screenshot({ path: join(shotDir, name + ".png"), animations: "disabled", caret: "hide" });
  };
  const event = async frame => page.evaluate(e => window.__harness.emit(e), frame);
  const rotated = async () => event(f.store.state.journal.findLast(e => e.trimmedFromAgentId));
  const observing = () => page.waitForFunction(id => window.__harness.observers.size === 1 && window.__harness.observers.has(id), f.active().agent.id);
  const stream = (type = "timeline") => page.evaluate(([id, name]) => window.__harness.stream(id, name), [f.active().agent.id, type]);
  await page.exposeFunction("chatFixture", async (name, input) => {
    if (name === "watch.ensure-native-bot") return { ok: true, botAgentId: f.active().agent.id, botStatus: f.store.status(f.settings) };
    if (name === "watch.read-bot-conversation") return readConversationRpc.output.parse(await f.read(readConversationRpc.input.parse(input).before));
    if (name === "watch.send-conversation") return sendConversationRpc.output.parse(await f.bot.sendConversation(f.api, sendConversationRpc.input.parse(input)));
    assert.equal(name, "watch.trim-bot");
    assert.equal(input.manual, false);
    const cut = await f.rotate(false);
    assert.equal(cut.status, "rotated");
    await rotated();
    return cut;
  });
  await page.goto(fixture.url + "h/review-host/plugin/paseo-watch/surface/watchtower?scene=conversation");
  const input = page.getByTestId("pw-chat-input");
  const scroll = page.getByTestId("pw-chat-scroll");
  const rows = page.locator('[data-testid^="pw-chat-row-"]');
  const unique = async () => {
    const ids = await rows.evaluateAll(nodes => nodes.map(n => n.dataset.testid));
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.length <= 144);
    assert.doesNotMatch(await scroll.innerText(), /重建恢复上下文|context-restored|"role"/);
  };
  await input.waitFor();
  await observing();
  await page.getByTestId("paseo-watch-receipt-card").waitFor();
  assert.equal(await rows.count(), 48);
  const draft = "把这条路线加到今晚的观测笔记里。";
  await input.fill(draft);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "添加附件" }).click();
  await (await chooser).setFiles({ name: "北坡观测.md", mimeType: "text/markdown", buffer: Buffer.from("北坡，面朝南方。") });
  const file = page.getByRole("button", { name: "移除 北坡观测.md" });
  await file.waitFor();
  await input.focus();
  assert.equal(await input.evaluate(el => getComputedStyle(el).outlineStyle), "none");
  await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await shot("01-before");
  const y = await scroll.evaluate(el => { el.scrollTop -= 110; return el.scrollTop; });
  assert.ok(y > 0);
  await page.evaluate(() => window.__originalInput = document.querySelector('[data-testid="pw-chat-input"]'));
  const before = await scroll.innerText();
  for (let i = 0; i < 4; i++) f.store.signalHistoryReady(f.settings);
  await event(f.store.state.journal.at(-1));
  await page.waitForFunction(() => !window.__harness.observers.has("review-bot") && window.__harness.observers.size === 1);
  await observing();
  assert.equal(f.store.conversation().revision, 1);
  assert.equal(await scroll.innerText(), before);
  assert.ok(Math.abs(await scroll.evaluate(el => el.scrollTop) - y) < 2);
  assert.equal(await input.inputValue(), draft);
  assert.ok(await input.evaluate(el => el === window.__originalInput && document.activeElement === el));
  assert.ok(await file.isVisible());
  assert.equal(f.sent.length, 0);
  await unique();

  await input.press("Enter");
  await page.waitForFunction(() => !document.querySelector('[data-testid="pw-chat-input"]')?.disabled);
  await page.getByText(draft, { exact: true }).waitFor();
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].id, f.active().agent.id);
  assert.equal(f.sent[0].opts.attachments[0].text, "北坡，面朝南方。");
  assert.equal(await input.inputValue(), "");
  const answer = f.append({ type: "assistant_message", text: "已记下今晚的路线" });
  f.active().agent.status = "running";
  await stream("turn_started");
  await page.getByText(answer.item.text, { exact: true }).waitFor();
  answer.item.text += "。我也把星图的朝向写进了笔记，方便到现场直接对照。";
  f.active().agent.status = "idle";
  await stream();
  await stream("turn_completed");
  await page.getByText(answer.item.text, { exact: true }).waitFor();
  assert.equal(await page.getByText(/已记下今晚的路线/).count(), 1);
  await unique();
  await shot("02-after");

  // A lost subscription can hide a whole page. Reconnect and refresh from
  // the real projections before turning over the execution agent again.
  for (const topic of ["东侧星图", "西侧星图"]) {
    f.populate(32, topic);
    await stream("subscription_restored");
    await page.getByText(topic + " · 第 32 轮观测", { exact: true }).waitFor();
    assert.equal((await f.rotate()).status, "rotated");
    await rotated();
    await observing();
    await unique();
  }
  f.pair("周末也能看见冬季大三角吗？", "可以。找齐天狼星、参宿四和南河三，就能连成冬季大三角。");
  await stream();
  await page.getByText("周末也能看见冬季大三角吗？").waitFor();
  await input.fill("周末也去北坡");
  assert.deepEqual(await page.evaluate(() => window.__harness.calls.filter(c => ["navigation.openAgent", "openScreen"].includes(c.name))), []);
  await page.reload();
  await observing();
  await input.fill("帮我回看北坡的路线。");
  const olderReads = () => page.evaluate(() => window.__harness.calls.filter(c => c.name === "watch.read-bot-conversation" && c.input.before).length);
  for (let n = 0; n < 4; n++) {
    const count = await olderReads();
    await scroll.evaluate(el => { el.scrollTop = 50; });
    await page.waitForFunction(previous => window.__harness.calls.filter(c => c.name === "watch.read-bot-conversation" && c.input.before).length > previous, count);
    await page.waitForFunction(() => document.querySelector('[data-testid="pw-chat-scroll"]').scrollTop > 250);
    await unique();
    if (await page.getByText(draft, { exact: true }).count()) break;
  }
  assert.ok(await olderReads() >= 2);
  await page.getByText(draft, { exact: true }).waitFor();
  await page.getByText(draft, { exact: true }).evaluate(el => el.scrollIntoView({ block: "center" }));
  assert.equal(await input.inputValue(), "帮我回看北坡的路线。");
  assert.equal(await page.getByText(draft, { exact: true }).count(), 1);
  await shot("03-older");
  // Cross the render-window limit. The previously visible message stays put
  // when another page is prepended, even after older rows have been unmounted.
  for (let i = 0; i < 7 && !await page.getByText("冬季星图 · 第 1 轮观测", { exact: true }).count(); i++) {
    const first = await rows.first().getAttribute("data-testid");
    await scroll.evaluate(el => { el.scrollTop = 38; });
    await page.waitForFunction(id => document.querySelector('[data-testid^="pw-chat-row-"]')?.dataset.testid !== id, first);
    await unique();
  }
  await page.getByText("冬季星图 · 第 1 轮观测", { exact: true }).waitFor();
  await page.getByRole("button", { name: "回到最新消息" }).click();
  await page.getByText("周末也能看见冬季大三角吗？").waitFor();
  await unique();
  assert.deepEqual(await page.evaluate(() => window.__harness.calls.filter(c => ["navigation.openAgent", "openScreen"].includes(c.name))), []);
  // An ordinary reset must not silently cross-post this draft into the new chat.
  await page.setViewportSize({ width: 390, height: 844 });
  f.pair("请保留原始换行。", "示例\n\n```ts\nconst stars = 3;\n```\n\n```watch-media\n{\"path\":\"/charts/stars.png\"}\n```");
  await stream();
  await page.getByTestId("paseo-watch-media-card").waitFor();
  assert.match(await scroll.innerText(), /const stars = 3;/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await page.evaluate(() => window.__harness.calls.some(c => c.name.includes("read-media"))), false);
  f.faults.reject = true;
  await input.press("Enter");
  await page.getByText(/草稿已保留/).waitFor();
  assert.equal(await input.inputValue(), "帮我回看北坡的路线。");
  await f.bot.reset(f.api);
  await event(f.store.state.journal.findLast(e => e.type === "bot_status"));
  await page.getByText("对话已重置").waitFor();
  assert.equal(await input.count(), 0);
  assert.equal(await page.evaluate(() => window.__harness.observers.size), 0);
  assert.equal(f.sent.length, 1);
  assert.deepEqual(errors, []);
});

test("Chromium: Paseo 0.20 / 0.21 topbars coexist with continuous conversation, wide queue switching, project routing, focus cues and real WatchMedia loading", { timeout: 90000 }, async t => {
  const f = conversationFixture(t);
  const mediaRoot = mkdtempSync(join(tmpdir(), "watch-chat-media-"));
  t.after(() => rmSync(mediaRoot, { recursive: true, force: true }));
  const pngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
  const chartPath = join(mediaRoot, "north-slope-star-map.png");
  writeFileSync(chartPath, pngBytes);
  f.active().agent.cwd = mediaRoot;
  const media = new WatchMedia(
    f.store,
    () => ({ ...f.settings, mediaAllowAllPaths: false, mediaExtraAllowedDirs: [] }),
    { normalizeHost: async (_api, sid) => sid ?? null, apiFor: async () => ({ api: f.api, release: async () => {} }) },
    join(mediaRoot, "cache"),
    null,
  );
  t.after(() => media.dispose?.());

  f.populate(34, "顶栏会师");
  f.pair(
    "请附上北坡星图与参考文档链接。",
    `这是今晚的观测参考 [星图手册](https://example.com/stargaze) 与实拍星图：\n\n\`\`\`watch-media\n${JSON.stringify({ path: chartPath, title: "北坡实拍星图.png" })}\n\`\`\``,
  );
  // Rotate once so the media message belongs to a historical sourceBotId!
  const rotatedRes = await f.rotate(true);
  assert.equal(rotatedRes.status, "rotated");
  f.agents.get(rotatedRes.botAgentId).agent.cwd = mediaRoot;
  f.pair("轮换后还能直接预览上一轮的星图吗？", "可以，点击卡片上的加载按钮即可按需读取原工作区星图。");

  const fixture = await startKflFixture();
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());

  const shot = async (page, name) => {
    if (process.env.WATCH_CHAT_SHOTS !== "1") return;
    mkdirSync(shotDir, { recursive: true });
    await page.screenshot({ path: join(shotDir, name + ".png"), animations: "disabled", caret: "hide" });
  };

  for (const [version, theme] of [["0.21", "dark"], ["0.20", "light"]]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, timezoneId: "Asia/Shanghai" });
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const mediaInspectCalls = [];
    await page.exposeFunction("chatFixture", async (name, input) => {
      if (name === "watch.ensure-native-bot") return { ok: true, botAgentId: f.active().agent.id, botStatus: f.store.status(f.settings) };
      if (name === "watch.read-bot-conversation") return readConversationRpc.output.parse(await f.read(readConversationRpc.input.parse(input).before));
      if (name === "watch.send-conversation") return sendConversationRpc.output.parse(await f.bot.sendConversation(f.api, sendConversationRpc.input.parse(input)));
      if (name === "watch.media.inspect") {
        const parsed = inspectMediaRpc.input.parse(input);
        mediaInspectCalls.push(parsed);
        return inspectMediaRpc.output.parse(await media.inspect(parsed, f.api));
      }
      if (name === "watch.media.chunk") {
        const parsed = readMediaChunkRpc.input.parse(input);
        return Array.from(await media.chunk(parsed, f.api));
      }
      if (name === "watch.media.cancel") return cancelMediaRpc.output.parse(media.cancel(cancelMediaRpc.input.parse(input).transferId));
      throw new Error("unexpected RPC: " + name);
    });

    await page.goto(`${fixture.url}h/review-host/plugin/paseo-watch/surface/watchtower?scene=conversation&paseo=${version}&projects=1&theme=${theme}`);
    const bar = page.locator("#paseo-watch-web-top-tabs");
    const input = page.getByTestId("pw-chat-input");
    await bar.waitFor();
    await input.waitFor();

    // 1. Wide desktop (1280px): top tabs stay visible (no dead dock toggle, no duplicate Queue button in subheader, window-controls clearance preserved, zero openPanel spam).
    const topState = await page.evaluate(() => {
      const barEl = document.getElementById("paseo-watch-web-top-tabs");
      const tablist = barEl.querySelector('[role="tablist"]');
      const dockToggle = barEl.querySelector('[data-testid="paseo-watch-dock-toggle"]');
      const winControls = document.querySelector('[data-testid="desktop-window-controls"]').getBoundingClientRect();
      const barRect = barEl.getBoundingClientRect();
      const subHeaderQueueBtns = [...document.querySelectorAll('[data-testid="pw-chat-root"] [aria-label="待关注"]')];
      const asideMarks = document.querySelectorAll("aside [data-paseo-watch-header], aside [data-paseo-watch-header-part], aside [data-paseo-watch-hidden-tabbar]").length;
      return {
        tablistDisplay: getComputedStyle(tablist).display,
        dockToggleHidden: dockToggle.hasAttribute("hidden") || getComputedStyle(dockToggle).display === "none",
        clearancePx: Math.round(winControls.left - barRect.right),
        subHeaderQueueCount: subHeaderQueueBtns.length,
        asideMarks,
        panelOpens: window.__harness.panelOpens.length,
        wideAttr: document.documentElement.getAttribute("data-paseo-watch-wide"),
        splitAttr: document.documentElement.getAttribute("data-paseo-watch-split"),
      };
    });
    assert.equal(topState.tablistDisplay, "flex", JSON.stringify(topState));
    assert.equal(topState.dockToggleHidden, true, JSON.stringify(topState));
    assert.ok(topState.clearancePx >= 8, `top tabs overlapped window controls: ${JSON.stringify(topState)}`);
    assert.equal(topState.subHeaderQueueCount, 0, "duplicate Queue button should hide while top tabs are mounted");
    assert.equal(topState.asideMarks, 0, "sidebar must never be tagged by topbar manager");
    assert.equal(topState.panelOpens, 0, "plugin surface must not spam workspace explorer openPanel");
    assert.equal(topState.wideAttr, null);
    assert.equal(topState.splitAttr, null);

    // 2. Title skeleton unmount/remount on Paseo 0.20 / 0.21 must never hijack sidebar-search or sidebar-global-new-workspace.
    await page.evaluate(() => window.__harness.setTitleMounted(false));
    await page.waitForFunction(() => !document.getElementById("paseo-watch-web-top-tabs"));
    await page.getByTestId("sidebar-search").click();
    await page.getByTestId("sidebar-global-new-workspace").click();
    // While topbar is unmounted, WatchBotConversation's fallback Queue button reappears automatically.
    assert.equal(await page.locator('[data-testid="pw-chat-root"] [aria-label="待关注"]').count(), 1);
    await page.evaluate(() => window.__harness.setTitleMounted(true));
    await bar.waitFor();
    assert.equal(await page.locator('[data-testid="pw-chat-root"] [aria-label="待关注"]').count(), 0);

    // 3. Zero focus outline & zero box-shadow ring across Markdown links, header buttons and composer, with visible palette focus cue.
    const link = page.getByRole("link", { name: "星图手册" });
    await link.waitFor();
    await link.focus();
    assert.deepEqual(await link.evaluate(el => ({ outline: getComputedStyle(el).outlineStyle, shadow: getComputedStyle(el).boxShadow })),
      { outline: "none", shadow: "none" });
    const settingsBtn = page.getByRole("button", { name: "观星台设置" });
    await settingsBtn.focus();
    assert.deepEqual(await settingsBtn.evaluate(el => ({ outline: getComputedStyle(el).outlineStyle, shadow: getComputedStyle(el).boxShadow })),
      { outline: "none", shadow: "none" });
    await input.focus();
    const inputFocus = await input.evaluate(el => ({
      outline: getComputedStyle(el).outlineStyle,
      shadow: getComputedStyle(el).boxShadow,
      composerBorder: getComputedStyle(el.parentElement).borderColor,
    }));
    assert.equal(inputFocus.outline, "none");
    assert.equal(inputFocus.shadow, "none");

    // 4. Real WatchMedia consent click loads historical rotated Bot image without "事件不存在" error.
    await page.getByRole("button", { name: "加载此媒体文件" }).click();
    const previewBtn = page.getByTestId("pw-image-preview-trigger");
    await previewBtn.waitFor();
    assert.equal(mediaInspectCalls.length, 1);
    assert.equal(mediaInspectCalls[0].agentId, "review-bot");
    assert.equal(mediaInspectCalls[0].eventId, undefined);
    assert.equal(mediaInspectCalls[0].serverId, null);
    assert.equal(await previewBtn.locator("img").evaluate(img => img.complete && img.naturalWidth === 1), true);

    if (version === "0.21") await shot(page, "04-paseo-0.21-wide-dark");
    else await shot(page, "06-paseo-0.20-light-media-loaded");

    // 5. Project filter dropdown in topbar routes cleanly to watch-project screen without mounting a composer-covering fixed overlay.
    const projFilter = bar.getByTestId("paseo-watch-project-filter");
    await projFilter.waitFor();
    await projFilter.click();
    await page.locator('#paseo-watch-project-dropdown [role="option"]').filter({ hasText: "星图观测工程" }).click();
    assert.equal(await page.locator("#paseo-watch-project-thread").count(), 0);
    const projectNav = await page.evaluate(() => window.__harness.calls.findLast(c => c.name === "openScreen"));
    assert.equal(projectNav?.input?.screenId, "watch-project");
    assert.equal(projectNav?.input?.params?.projectKey, JSON.stringify(["review-host", "proj-ws"]));

    // 6. Switching to 待关注 on 1280px wide desktop opens WatchQueuePanel and stays there (zero bounce-redirect back to watchtower), then switches back.
    await bar.getByRole("tab", { name: /切换到待关注|待关注/ }).click();
    await page.getByTestId("paseo-watch-queue-root").waitFor();
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => location.pathname.endsWith("/watch-queue")), true);
    assert.equal(await page.getByTestId("paseo-watch-queue-root").isVisible(), true);
    if (version === "0.21") await shot(page, "05-paseo-0.21-wide-queue-switch");
    await bar.getByRole("tab", { name: /切换到星台对话|星台对话/ }).click();
    await page.getByTestId("pw-chat-root").waitFor();

    // 7. Mobile 390x844 responsive check with floating-header topbar.
    if (version === "0.21") {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForFunction(() => getComputedStyle(document.getElementById("paseo-watch-web-top-tabs")).flexWrap === "wrap");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await shot(page, "07-mobile-390-topbar");
    }

    assert.deepEqual(errors, []);
    await page.close();
  }
});
