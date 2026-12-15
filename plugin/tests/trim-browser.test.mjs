import "./backend-loader.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { CHROME_BIN as chrome, launchSafeBrowser } from "./safe-chromium.mjs";
import { startKflFixture } from "./kfl-consolidation-fixture.mjs";
const { Store } = await import("../server/store.ts");
const { DutyBot } = await import("../server/bot.ts");
const { WatchSettingsSchema } = await import("../shared/contracts.ts");
const { BOT_ROLE, BOT_TAG } = await import("../server/activity.ts");

// Only Paseo itself is simulated. Browser actions use the real range scan,
// archive files, cutover, receipt routing and paged recovery implementation.
function isolatedBot(t, markers) {
  const dir = mkdtempSync(join(tmpdir(), "watch-trim-"));
  const store = new Store(join(dir, "state.json"));
  const settings = WatchSettingsSchema.parse({ botModel: "fixture", botModeId: "default" });
  const id = "review-bot";
  store.botStatus(settings, { botAgentId: id, botWorkspaceId: "review-ws", sessionConfig: store.config(settings) });
  const bot = new DutyBot(store, () => settings);
  t.after(() => { bot.dispose(); store.dispose(); rmSync(dir, { recursive: true, force: true }); });
  const worker = store.trackBotTarget({ agentId: "project", agentTitle: "进行中的项目", phase: "running" });
  store.requestDecision({ title: "待决", prompt: "请选择" });
  const entries = Array.from({ length: 241 }, (_, i) => ({
    seqStart: i + 1, seqEnd: i + 1, timestamp: new Date().toISOString(), turnId: String(i),
    item: markers.includes(i + 1) ? { type: "compaction", status: "completed" } :
      { type: "assistant_message", text: "消息 " + (i + 1) + " <img src=x>" },
  }));
  const agent = { id, metadata: { [BOT_ROLE]: BOT_TAG }, workspaceId: "review-ws", status: "idle", pendingPermissions: [] };
  const sent = [], cards = [];
  const ref = snapshot => ({
    id: snapshot.id, refresh: async () => ({ agent: snapshot }),
    send: async text => sent.push({ text, id: snapshot.id }),
    timeline: {
      append: async item => cards.push(item),
      refetch: async ({ cursor, limit }) => {
        const end = cursor ? cursor.seq - 1 : entries.length;
        const start = Math.max(0, end - limit);
        return { agentId: snapshot.id, entries: entries.slice(start, end), epoch: "one", hasOlder: start > 0,
          startCursor: { seq: start + 1, epoch: "one" } };
      },
    },
  });
  let next;
  const api = { agents: { ref: key => ref(key === id ? agent : next) }, workspaces: { ref: () => ({ agents: {
    create: async input => ref(next = { ...agent, id: input.agentId, metadata: input.metadata }),
  } }) } };
  return { agent, store, sent, cards, async rpc(name, input, keep) {
    if (name === "fixture.send") return api.agents.ref(input.agentId).send(input.text);
    if (name === "watch.recent-conversation") return bot.recentPage(api, input.botAgentId, input.offset);
    assert.equal(name, "watch.trim-bot");
    assert.equal(input.botAgentId, id);
    settings.botKeepCompactions = keep;
    const res = await bot.trimHistory(api, id, input.manual);
    if (res.status === "rotated") {
      await bot.forwardReplyToBot(api, { ...worker, category: "completed", summary: "项目已完成", forwardKey: "turn:test" });
    }
    return res;
  } };
}

test("Chromium: manual and automatic trims replace the live Bot, route replies and page retained dialogue without reload", { timeout: 60000 }, async t => {
  const fixture = await startKflFixture();
  t.after(() => fixture.close());
  const browserHandle = await launchSafeBrowser({ executablePath: chrome, prefix: "watch-trim-chrome-" });
  t.after(() => browserHandle.close());
  const { browser } = browserHandle;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(5000);
  let run;
  await page.exposeFunction("trimFixture", async (name, input, keep) => {
    if (name === "watch.trim-bot") assert.equal(input.manual, run.manual);
    const res = await run.rpc(name, input, keep);
    if (res?.status === "rotated") {
      const frame = run.store.state.journal.find(e => e.trimmedFromAgentId === "review-bot");
      assert.equal(frame.botStatus.botAgentId, res.botAgentId);
      assert.equal(run.cards[0].id, "context-restored:" + res.botAgentId);
      await page.evaluate(({ event, card }) => {
        window.__harness.card = card;
        window.__harness.emit(event);
      }, { event: frame, card: run.cards[0] });
    }
    return res;
  });
  const connect = () => page.evaluate(() => {
    const h = window.__harness, rpc = h.invokeRpc.bind(h);
    h.invokeRpc = (name, input) => ["watch.trim-bot", "watch.recent-conversation", "fixture.send"].includes(name)
      ? window.trimFixture(name, input, window.__settings.get().values.botKeepCompactions) : rpc(name, input);
  });
  for (const [markers, keep, start, manual = true] of [[[], 2, 42], [[61], 2, 61], [[40, 160], 2, 40],
    [[12, 52, 118, 203], 3, 52], [[40, 160], 2, 40, false]]) {
    run = isolatedBot(t, markers);
    run.manual = manual;
    await page.goto(fixture.url + (manual ? "?scene=trim" : "h/review-host/agent/review-bot?scene=trim&auto"));
    await connect();
    if (manual) {
      const select = page.getByLabel("主对话自动裁剪");
      assert.equal(await select.inputValue(), "2");
      const trim = page.getByRole("button", { name: "立即裁剪" });
      if (!markers.length) {
        await select.selectOption("off");
        await page.getByRole("button", { name: "保存观星台设置" }).click();
        await page.waitForFunction(() => window.__settings.get().values.botAutoTrim === false);
        assert.equal(await select.inputValue(), "off");
        assert.equal(await page.evaluate(() => window.__settings.get().values.botKeepCompactions), 2);
      }
      if (keep !== 2) {
        await select.selectOption(String(keep));
        assert.ok(await trim.isDisabled());
        await page.getByRole("button", { name: "保存观星台设置" }).click();
      }
      run.agent.activeTurn = { turnId: "busy" };
      await trim.click();
      await page.getByText(/请在当前回合结束后重试/).waitFor();
      run.agent.activeTurn = null;
      await trim.click();
    } else {
      await page.waitForFunction(() => !!window.__harness.emit);
      await page.evaluate(() => window.__harness.emit({ type: "bot_status", seq: 4,
        botStatus: { botAgentId: "review-bot", botWorkspaceId: "review-ws", historyReady: true, running: false } }));
    }
    const timeline = page.getByTestId("current-timeline");
    await timeline.waitFor();
    assert.equal(await page.getByTestId("pw-chat-root").count(), 0);
    assert.equal(await page.getByLabel("发送消息").count(), 1);
    const id = run.store.state.botAgentId;
    assert.notEqual(id, "review-bot");
    assert.equal(run.store.state.botHandoff.ranges[0].from, start);
    assert.equal(run.store.state.decisions[0].status, "open");
    assert.deepEqual(run.sent.map(s => s.id), [id]);
    assert.match(run.sent[0].text, /项目已完成/);
    assert.equal(run.cards.length, 1);
    assert.equal(await page.getByTestId("old-timeline").count(), 0);
    assert.equal(await timeline.getAttribute("data-agent"), id);
    const composer = page.getByLabel("发送消息");
    await composer.fill("继续");
    await composer.press("Enter");
    await page.waitForFunction(() => window.__harness.sent);
    assert.deepEqual(run.sent.at(-1), { id, text: "继续" });
    assert.deepEqual(await page.evaluate(() => window.__harness.calls.filter(c => c.name === "select")), [{ name: "select", id }]);
    await page.getByTestId("pw-timeline-strip-toggle").click();
    const openBtn = page.getByRole("button", { name: "查看近期对话" });
    await openBtn.focus();
    const openFocus = await openBtn.evaluate(el => {
      const cs = getComputedStyle(el);
      return { outline: cs.outlineStyle, shadow: cs.boxShadow };
    });
    assert.equal(openFocus.outline, "none");
    assert.equal(openFocus.shadow, "none");
    await openBtn.click();
    const recent = page.getByTestId("pw-recent-conversation");
    await recent.getByText(/消息 241 /).waitFor();
    assert.equal(await recent.locator("img,a").count(), 0);
    assert.ok(await recent.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    const olderBtn = recent.getByRole("button", { name: "更早对话" });
    await olderBtn.focus();
    const olderFocus = await olderBtn.evaluate(el => {
      const cs = getComputedStyle(el);
      return { outline: cs.outlineStyle, shadow: cs.boxShadow };
    });
    assert.equal(olderFocus.outline, "none");
    assert.equal(olderFocus.shadow, "none");
    await olderBtn.click();
    await recent.getByText(/消息 217 /).waitFor();
    assert.doesNotMatch(await recent.textContent(), /消息 241 /);
  }

  // Manual trim falls back to watchtower screen when composer.focus() rejects on a newly created Bot.
  run = isolatedBot(t, []);
  run.manual = true;
  await page.goto(fixture.url + "?scene=trim&noFocus");
  await connect();
  await page.getByRole("button", { name: "立即裁剪" }).click();
  await page.getByTestId("current-timeline").waitFor();
  const fallbackId = run.store.state.botAgentId;
  assert.notEqual(fallbackId, "review-bot");
  const openCalls = await page.evaluate(() => window.__harness.calls.filter(c => c.name === "openScreen"));
  assert.equal(openCalls.length, 1);
  assert.equal(openCalls[0].input.screenId, "watchtower");
  assert.equal(openCalls[0].input.params.agentId, fallbackId);
  assert.equal(openCalls[0].input.params.keepSession, "1");

  // Closing Settings while manual trim is in flight must not hijack navigation when the user is elsewhere.
  run = isolatedBot(t, []);
  run.manual = true;
  let releaseTrim;
  const origRpc = run.rpc.bind(run);
  run.rpc = async (name, input, keep) => {
    if (name === "watch.trim-bot") {
      await new Promise(resolve => { releaseTrim = resolve; });
    }
    return origRpc(name, input, keep);
  };
  await page.goto(fixture.url + "?scene=trim");
  await connect();
  await page.getByRole("button", { name: "立即裁剪" }).click();
  await page.waitForFunction(() => document.body.textContent.includes("裁剪中"));
  await page.evaluate(() => window.__harness.closeSettings());
  releaseTrim();
  await page.waitForTimeout(150);
  assert.notEqual(run.store.state.botAgentId, "review-bot");
  assert.equal(await page.getByTestId("current-timeline").count(), 0);
  assert.equal(await page.evaluate(() => window.__harness.calls.filter(c => c.name === "select").length), 0);
});
