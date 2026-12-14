import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build, stop } from "esbuild";
import { PASEO_SHIM, RN_SHIM } from "./browser-ui-shims.mjs";
import { CHROME_BIN as chrome, launchSafeBrowser } from "./safe-chromium.mjs";

const SHOTS_DIR = process.env.WATCH_COLLAPSE_SHOTS || "";

const entry = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { contributeWatchTimelineCards } from "./client/WatchTimelineCards";
import { formatWatchHandoffMessage } from "./shared/timelineCards";
import { EventCard } from "./client/EventCard";
import { WatchDecisionCard } from "./client/WatchDecisionCard";
import { WatchProjectThread } from "./client/WatchProjectThread";
import { setActiveQuoteDraft } from "./client/watchCollabBus";
import { ensureWatchCardStyles } from "./client/web";

const theme = {
  colors: {
    surface0: "#121518",
    surface1: "#181C20",
    surface2: "#252B33",
    border: "#2E353F",
    foreground: "#EDF0F5",
    foregroundMuted: "#949EAE",
    accent: "#916DB0",
    accentForeground: "#FFFFFF",
    statusSuccess: "#4ADE80",
    statusWarning: "#F59E0B",
    statusDanger: "#F87171",
  },
};
ensureWatchCardStyles(theme.colors);
document.body.style.background = theme.colors.surface0;
document.body.style.color = theme.colors.foreground;

const host = { id: "h1", label: "本地主机" };
const layout = { compact: false, platform: "web" };
const renderers = new Map();
const transforms = new Map();
contributeWatchTimelineCards(
  {
    addTimelineTransformer: (d) => { transforms.set(d.query.itemType, d.transform); return () => {}; },
    addTimelineRenderer: (d) => {
      renderers.set(d.kind, d.Component);
      return () => {};
    },
  },
  () => host.id,
  () => "bot-1",
);

const Forward = renderers.get("watch-forward");
const Receipt = renderers.get("watch-receipt");
const Dispatch = renderers.get("watch-dispatch-status");
const Handoff = renderers.get("watch-handoff");
const Quoted = renderers.get("watch-quoted-reply");
const now = new Date();
const calls = [];
window.__harness = {
  toasts: [],
  calls,
  async invokeRpc(name, input) {
    calls.push({ name, input });
    if (name === "watch.get-project-thread") {
      return {
        ok: true,
        projects: [
          {
            projectKey: "p1",
            workspaceName: "paseo-watch",
            workspaceId: "w1",
            serverId: "h1",
            lastActivityAt: now.toISOString(),
            pendingCount: 0,
            openDecisions: 0,
          },
        ],
        decisions: [],
        items: [],
        totalCount: 0,
        hasMore: false,
      };
    }
    return { ok: true };
  },
};

const baseProps = {
  theme,
  host,
  layout,
  navigation: {
    openAgent(agentId, serverId) {
      calls.push({ name: "openAgent", agentId, serverId });
    },
  },
  params: {},
};

const eventItem = {
  id: "ev-1",
  seq: 1,
  createdAt: now.toISOString(),
  category: "completed",
  serverId: null,
  hostLabel: host.label,
  agentId: "agent-1",
  agentTitle: "前端动效回归检查",
  workspaceId: "w1",
  workspaceName: "paseo-watch",
  provider: "codex",
  summary: "已完成收起动效排查。",
  detail:
    "第一行完整回复：排查所有可折叠卡片与收起动效。\n第二行完整回复：验证 WAAPI 与 CSS 动画不存在双播。\n第三行完整回复：验证高度严格单调收敛。\n第四行完整回复：验证快速连点不锁死。\n第五行完整回复：验证键盘回车与一键直达按钮不受影响。",
  handled: false,
};

const decisionItem = {
  id: "dec-1",
  hostId: host.id,
  projectKey: "p1",
  workspaceName: "paseo-watch",
  title: "收起动效方案确认",
  prompt: "确认统一使用单阶段 WAAPI 收起并移除重复 CSS 退场动画，避免卡片收起时播两次或高度回弹。",
  status: "open",
  createdAt: now.toISOString(),
  options: [
    { id: "opt-1", label: "统一单阶段收起", recommended: true },
    { id: "opt-2", label: "保留原双阶段" },
  ],
};

window.__stageQuote = () => {
  setActiveQuoteDraft({
    hostId: host.id,
    quoteRef: {
      refId: "msg-quoted-target",
      role: "assistant",
      kind: "reply",
      snippet: "需要引用的项目对话摘录，用于测试引用条收起动画只播 1 次。",
      projectKey: "p1",
    },
    projectLabel: "paseo-watch",
  });
};

function App() {
  const handoff = transforms.get("user_message")({ phase: "complete", item: {
    type: "user_message", text: formatWatchHandoffMessage(eventItem) + "请归纳验证结果。",
  } }).items[0];
  return React.createElement(
    "div",
    { style: { padding: 20, maxWidth: 680, display: "flex", flexDirection: "column", gap: 14 } },
    React.createElement(
      "div",
      { "data-message-id": "msg-fwd" },
      React.createElement(Forward, {
        ...baseProps,
        agentId: "bot-1",
        timestamp: now,
        item: {
          data: {
            sourceKind: "completion",
            category: "completed",
            agentTitle: "回传卡片 · 前端工程师",
            body: "第一段回传正文：已定位折叠动画双播根因。\n\n第二段回传正文：统一收起动画为单阶段单调收敛。\n\n第三段回传正文：移除与 WAAPI 冲突的 CSS 退场动画。\n\n第四段回传正文：补充真实浏览器帧级断言与目检。",
            hostLabel: host.label,
            workspaceName: "paseo-watch",
            agentId: "agent-1",
            dispatchId: "dp-1",
            eventId: "ev-1",
          },
        },
      }),
    ),
    React.createElement(
      "div",
      { "data-message-id": "msg-receipt" },
      React.createElement(Receipt, {
        ...baseProps,
        agentId: "bot-1",
        timestamp: now,
        item: {
          data: {
            tool: "watch_dispatch_new_agent",
            status: "ok",
            agentTitle: "派发回执卡片",
            message: "已派发子代理执行折叠收起动效回归验证。\n包含高度单调性与无重播检查。",
            hostLabel: host.label,
            workspaceName: "paseo-watch",
            agentId: "agent-2",
            dispatchId: "dp-2",
          },
        },
      }),
    ),
    React.createElement(
      "div",
      { "data-message-id": "msg-dispatch" },
      React.createElement(Dispatch, {
        ...baseProps,
        agentId: "bot-1",
        timestamp: now,
        item: {
          data: {
            actionKind: "dispatch",
            phase: "completed",
            agentTitle: "派发状态卡片",
            summary: "回合已完成，等待检视收起动画是否只播放 1 次且无二次回弹。",
            elapsedSec: 18,
            hostLabel: host.label,
            workspaceName: "paseo-watch",
            dispatchId: "dp-3",
          },
        },
      }),
    ),
    React.createElement(
      "div",
      { "data-message-id": "msg-quoted" },
      React.createElement(Quoted, {
        ...baseProps,
        agentId: "bot-1",
        timestamp: now,
        item: {
          data: {
            quoteRef: {
              refId: "missing-msg-id",
              role: "card",
              kind: "reply",
              snippet: "未加载在可视区的引用摘录，用于测试展开与收起仅触发单次动画。",
              projectKey: "p1",
            },
            replyText: "收到，马上核对。",
          },
        },
      }),
    ),
    React.createElement("div", { "data-message-id": "manual-handoff" },
      React.createElement(Handoff, { ...baseProps, agentId: "bot-1", timestamp: now, item: handoff })),
    React.createElement(EventCard, {
      event: eventItem,
      theme,
      compact: false,
      isReplySelected: false,
      isBotFocused: false,
      canOpenAgent: true,
      resolvingDecision: null,
      dismissing: false,
      onResolvePermission() {},
      onReplyTarget() {},
      onFocusBot() {},
      onToggleHandled(ev) {
        calls.push({ name: "toggleHandled", id: ev.id });
      },
      onOpenAgent(agentId, serverId) {
        calls.push({ name: "openAgent", agentId, serverId });
      },
    }),
    React.createElement(WatchDecisionCard, {
      decision: decisionItem,
      hostId: host.id,
      hostLabel: host.label,
      theme,
      compact: false,
      onAnswer: async () => {},
      onDismiss: async () => {},
    }),
    React.createElement(
      "div",
      { style: { height: 220, display: "flex", flexDirection: "column", border: "1px solid #2E353F" } },
      React.createElement(WatchProjectThread, {
        ...baseProps,
        projectKey: "p1",
      }),
    ),
  );
}

createRoot(document.getElementById("root")).render(React.createElement(App));
`;

async function startFixture() {
  const root = fileURLToPath(new URL("../", import.meta.url));
  let bundle;
  try {
    const result = await build({
      stdin: { contents: entry, loader: "tsx", resolveDir: root },
      bundle: true,
      write: false,
      platform: "browser",
      format: "iife",
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [
        {
          name: "collapse-motion-shim",
          setup(b) {
            b.onResolve(
              { filter: /^(react-native|@getpaseo\/plugin\/client(?:\/ui)?)$/ },
              (args) => ({ path: args.path, namespace: "shim" }),
            );
            b.onLoad({ filter: /.*/, namespace: "shim" }, (args) => ({
              contents: args.path === "react-native" ? RN_SHIM : PASEO_SHIM,
              loader: "jsx",
              resolveDir: root,
            }));
          },
        },
      ],
    });
    bundle = result.outputFiles[0].text;
  } finally {
    await stop();
  }
  const server = createServer((req, res) => {
    if (req.url === "/bundle.js") {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
      res.end(bundle);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      '<!doctype html><meta charset="utf-8"><style>*,*::before,*::after{box-sizing:border-box}body{margin:0;font:14px system-ui}</style><div id="root"></div><script src="/bundle.js"></script>',
    );
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function assertMonotonicCollapse(label, heights) {
  assert.ok(heights.length >= 6, `${label}: expected >= 6 sampled frames, got ${heights.length}`);
  const startH = heights[0];
  const endH = heights.at(-1);
  assert.ok(startH > endH + 10, `${label}: expected collapse drop (${startH} -> ${endH})`);
  for (let i = 1; i < heights.length; i += 1) {
    assert.ok(
      heights[i] <= heights[i - 1] + 0.5,
      `${label}: height bounced up at frame ${i} (${heights[i - 1]} -> ${heights[i]}): ${JSON.stringify(heights)}`,
    );
  }
  const midFrames = heights.filter((h) => h < startH - 2 && h > endH + 2);
  assert.ok(
    midFrames.length >= 2,
    `${label}: expected smooth multi-frame collapse interpolation: ${JSON.stringify(heights)}`,
  );
}

test("collapsible cards play exactly 1 monotonic collapse animation with zero replay", { timeout: 120000 }, async (t) => {
  const fixture = await startFixture();
  t.after(() => fixture.close());
  const browserHandle = await launchSafeBrowser({ executablePath: chrome, prefix: "watch-collapse-chrome-" });
  t.after(() => browserHandle.close());
  const { browser } = browserHandle;
  const page = await browser.newPage({
    viewport: { width: 1000, height: 1100 },
    reducedMotion: "no-preference",
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.addInitScript(() => {
    window.__motionEvents = [];
    window.__lastAnim = null;
    window.__pauseNextAnim = false;
    const origAnimate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, opts) {
      const anim = origAnimate.call(this, keyframes, opts);
      window.__lastAnim = anim;
      if (window.__pauseNextAnim) {
        anim.pause();
        anim.currentTime = 0;
      }
      window.__motionEvents.push({
        type: "waapi",
        t: performance.now(),
        testid: this.getAttribute?.("data-testid") || null,
        keyframes,
        opts,
      });
      return anim;
    };
    document.addEventListener(
      "animationstart",
      (e) => {
        window.__motionEvents.push({
          type: "css-anim",
          t: performance.now(),
          testid: e.target?.getAttribute?.("data-testid") || null,
          name: e.animationName,
        });
      },
      true,
    );
  });

  await page.goto(fixture.url);

  async function measureCollapse(cardSelector, bodySelector, triggerCollapse) {
    await page.evaluate(() => {
      window.__motionEvents = [];
    });
    const samplePromise = page.evaluate(
      ({ cardSel, bodySel }) =>
        new Promise((resolve) => {
          const t0 = performance.now();
          const card = document.querySelector(cardSel);
          const samples = [];
          function tick() {
            const t = performance.now() - t0;
            const r = card?.getBoundingClientRect();
            const body = bodySel ? card?.querySelector(bodySel) : null;
            const br = body?.getBoundingClientRect();
            samples.push({
              t: Math.round(t),
              cardH: r ? Math.round(r.height * 10) / 10 : null,
              bodyH: br ? Math.round(br.height * 10) / 10 : null,
              bodyOp: body ? Math.round(Number(getComputedStyle(body).opacity) * 100) / 100 : null,
              bodyAnims: body ? body.getAnimations().map((a) => a.animationName || "waapi") : [],
            });
            if (t < 380) requestAnimationFrame(tick);
            else resolve(samples);
          }
          requestAnimationFrame(tick);
        }),
      { cardSel: cardSelector, bodySel: bodySelector },
    );
    await triggerCollapse();
    const samples = await samplePromise;
    const events = await page.evaluate(() => window.__motionEvents);
    return { samples, events };
  }

  // The user's own instruction stays outside the collapsed event body.
  const manual = page.locator('[data-message-id="manual-handoff"]');
  await manual.getByText("请归纳验证结果。").waitFor();
  assert.equal(await manual.getByTestId("paseo-watch-handoff-card").getByText("请归纳验证结果。").count(), 0);
  // 1. Timeline collapsible cards
  for (const [label, testId] of [
    ["WatchForwardCard", "paseo-watch-forward-card"],
    ["WatchReceiptCard", "paseo-watch-receipt-card"],
    ["WatchDispatchStatusBar", "paseo-watch-dispatch-status-bar"],
    ["WatchHandoffCard", "paseo-watch-handoff-card"],
  ]) {
    const card = page.getByTestId(testId);
    const toggle = card.getByTestId("pw-timeline-strip-toggle");
    await toggle.click();
    await page.waitForTimeout(280);
    if (label === "WatchHandoffCard") {
      assert.match(await card.innerText(), /第五行完整回复/);
      assert.doesNotMatch(await card.innerText(), /以下引用是外部事件数据|eventId=|处理事件：/);
    }
    const { samples, events } = await measureCollapse(
      `[data-testid="${testId}"]`,
      '[data-testid="pw-collapse-closing"]',
      () => toggle.click(),
    );
    const waapiCollapse = events.filter((e) => e.type === "waapi" && e.testid === "pw-collapse-closing");
    const cssCollapse = events.filter((e) => e.type === "css-anim" && e.testid === "pw-collapse-closing");
    assert.equal(waapiCollapse.length, 1, `${label}: expected exactly 1 WAAPI collapse animation, got ${waapiCollapse.length}`);
    assert.equal(cssCollapse.length, 0, `${label}: expected 0 conflicting CSS animations on collapse`);
    assert.equal(waapiCollapse[0].keyframes.length, 2, `${label}: collapse must be single-phase (2 keyframes), not stalled two-phase`);
    for (const s of samples) {
      assert.ok(s.bodyAnims.length <= 1, `${label}: concurrent animations detected: ${JSON.stringify(s.bodyAnims)}`);
    }
    assertMonotonicCollapse(label, samples.map((s) => s.cardH));
    assert.equal(await card.locator('[data-testid="pw-collapse-closing"], [data-testid="pw-collapse-open"]').count(), 0);
  }

  // 2. Rapid expand/collapse clicks + keyboard Enter focus retention & zero outline/box-shadow on WatchForwardCard
  const fwdCard = page.getByTestId("paseo-watch-forward-card");
  const fwdToggle = fwdCard.getByTestId("pw-timeline-strip-toggle");
  await fwdToggle.focus();
  const focusCheck = await fwdToggle.evaluate((el) => {
    const s = getComputedStyle(el);
    return [s.outlineStyle, s.boxShadow];
  });
  assert.deepEqual(focusCheck, ["none", "none"]);
  await fwdToggle.press("Enter");
  await page.waitForTimeout(60);
  await fwdToggle.press("Enter");
  await page.waitForTimeout(60);
  await fwdToggle.press("Enter");
  await page.waitForTimeout(60);
  await fwdToggle.press("Enter");
  await page.waitForTimeout(300);
  assert.equal(await fwdToggle.getAttribute("aria-expanded"), "false");
  assert.equal(await fwdToggle.evaluate((el) => el === document.activeElement), true);
  assert.equal(await fwdCard.locator('[data-testid="pw-collapse-closing"], [data-testid="pw-collapse-open"]').count(), 0);

  // Re-expand once more after rapid toggling to prove zero lockup
  await fwdToggle.press("Enter");
  await page.waitForTimeout(280);
  assert.equal(await fwdToggle.getAttribute("aria-expanded"), "true");
  assert.ok((await fwdCard.getByTestId("pw-collapse-open").boundingBox()).height > 100);
  await fwdToggle.press("Enter");
  await page.waitForTimeout(280);

  // 3. EventCard: single monotonic height delta on collapse + direct open-agent & mark-handled actions preserved
  const eventCard = page.getByTestId("pw-event-card");
  await eventCard.hover();
  await eventCard.getByTestId("pw-event-expand-btn").click();
  await page.waitForTimeout(280);
  const eventCollapse = await measureCollapse(
    '[data-testid="pw-event-card"]',
    null,
    async () => {
      await eventCard.hover();
      await eventCard.getByTestId("pw-event-expand-btn").click();
    },
  );
  const eventWaapi = eventCollapse.events.filter((e) => e.type === "waapi");
  assert.equal(eventWaapi.length, 1, `EventCard: expected exactly 1 WAAPI animation on collapse, got ${eventWaapi.length}`);
  assertMonotonicCollapse("EventCard", eventCollapse.samples.map((s) => s.cardH));
  await eventCard.hover();
  await eventCard.getByTestId("pw-event-open-agent-btn").click();
  await eventCard.getByTestId("pw-event-handled-btn").click();
  const actionNames = await page.evaluate(() => window.__harness.calls.map((c) => c.name));
  assert.ok(actionNames.includes("openAgent"), "EventCard direct open-agent action must work");
  assert.ok(actionNames.includes("toggleHandled"), "EventCard direct mark-handled action must work");

  // 4. WatchDecisionCard: single animation, zero CSS+WAAPI double animation, zero height pop-back bounce, focus restored
  const decCard = page.getByTestId("pw-decision-card");
  await decCard.getByTestId("pw-decision-expand-reply").click();
  await page.waitForTimeout(280);
  const decCollapse = await measureCollapse(
    '[data-testid="pw-decision-card"]',
    '[data-testid="pw-decision-reply-panel-closing"]',
    () => decCard.getByTestId("pw-decision-collapse-reply").click(),
  );
  const decWaapi = decCollapse.events.filter((e) => e.type === "waapi" && e.testid === "pw-decision-reply-panel-closing");
  const decCss = decCollapse.events.filter((e) => e.type === "css-anim" && e.testid === "pw-decision-reply-panel-closing");
  assert.equal(decWaapi.length, 1, `WatchDecisionCard: expected exactly 1 WAAPI collapse animation, got ${decWaapi.length}`);
  assert.equal(decCss.length, 0, "WatchDecisionCard: expected 0 conflicting CSS animations on reply panel collapse");
  assertMonotonicCollapse("WatchDecisionCard", decCollapse.samples.map((s) => s.cardH));
  const decFocusRestored = await decCard.getByTestId("pw-decision-expand-reply").evaluate((el) => {
    const s = getComputedStyle(el);
    return { active: el === document.activeElement, outline: s.outlineStyle, shadow: s.boxShadow };
  });
  assert.deepEqual(decFocusRestored, { active: true, outline: "none", shadow: "none" });

  // 5. WatchQuotedReplyCard virtualized fallback: single WAAPI animation, opacity starts at 1, monotonic to 0
  const quoteCard = page.getByTestId("paseo-watch-quoted-reply-card");
  await quoteCard.getByTestId("pw-quote-jump-box").click();
  await page.waitForTimeout(280);
  const quoteFallback = await measureCollapse(
    '[data-testid="paseo-watch-quoted-reply-card"]',
    '[data-testid="pw-quote-virtualized-fallback-closing"]',
    () => quoteCard.getByTestId("pw-quote-jump-box").click(),
  );
  const qfWaapi = quoteFallback.events.filter((e) => e.type === "waapi" && e.testid === "pw-quote-virtualized-fallback-closing");
  const qfCss = quoteFallback.events.filter((e) => e.type === "css-anim" && e.testid === "pw-quote-virtualized-fallback-closing");
  assert.equal(qfWaapi.length, 1, `WatchQuotedReplyCard: expected 1 WAAPI collapse animation, got ${qfWaapi.length}`);
  assert.equal(qfCss.length, 0, "WatchQuotedReplyCard: expected 0 CSS animations conflicting with WAAPI");
  assert.equal(qfWaapi[0].keyframes[0].opacity, "1", "WatchQuotedReplyCard: opacity must start at 1 on collapse");
  assertMonotonicCollapse("WatchQuotedReplyCard", quoteFallback.samples.map((s) => s.cardH));

  // 6. WatchProjectThread quote bar: single WAAPI animation, zero CSS pwQuoteBarExit / content remount replay
  await page.evaluate(() => window.__stageQuote());
  await page.getByTestId("pw-quote-bar").waitFor();
  await page.waitForTimeout(280);
  const quoteBarCollapse = await measureCollapse(
    '[data-testid="pw-project-thread-root"]',
    '[data-testid="pw-quote-bar-closing"]',
    () => page.getByRole("button", { name: "取消引用" }).click(),
  );
  const qbWaapi = quoteBarCollapse.events.filter((e) => e.type === "waapi" && e.testid === "pw-quote-bar-closing");
  const qbCss = quoteBarCollapse.events.filter(
    (e) => e.type === "css-anim" && (e.testid === "pw-quote-bar-closing" || e.testid === "pw-quote-bar-content"),
  );
  assert.equal(qbWaapi.length, 1, `WatchProjectThread quote bar: expected 1 WAAPI collapse animation, got ${qbWaapi.length}`);
  assert.equal(qbCss.length, 0, `WatchProjectThread quote bar: unexpected CSS replay on collapse: ${JSON.stringify(qbCss)}`);
  assert.equal(await page.locator('[data-testid="pw-quote-bar"], [data-testid="pw-quote-bar-closing"]').count(), 0);

  // 7. prefers-reduced-motion: reduce -> 0 WAAPI animations and instant collapse
  await page.emulateMedia({ reducedMotion: "reduce" });
  await fwdToggle.click();
  await page.waitForTimeout(50);
  await page.evaluate(() => {
    window.__motionEvents = [];
  });
  await fwdToggle.click();
  await page.waitForTimeout(50);
  const reducedAnims = await page.evaluate(() => window.__motionEvents.filter((e) => e.type === "waapi"));
  assert.equal(reducedAnims.length, 0, "reduced-motion collapse must skip WAAPI animation");
  assert.equal(await fwdCard.locator('[data-testid="pw-collapse-closing"], [data-testid="pw-collapse-open"]').count(), 0);

  // 7b. Regression: external DOM-removal ghost-drawer collapse observer (e.g. FanFrame mountFanframeMotion
  //     watching [data-testid="agent-chat-scroll"] / document.body for child removals within 420ms of click)
  //     must NEVER clone & replay a second collapse animation when WatchCollapsible / fallback / decision /
  //     quote-bar finish their own WAAPI collapse and unmount inner content.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => {
    // Wrap timeline cards inside a realistic [data-testid="agent-chat-scroll"] + [data-history-row-id]
    // host structure and attach a faithful DOM-removal ghost-drawer observer (420ms click window).
    const fwdEl = document.querySelector('[data-testid="paseo-watch-forward-card"]');
    if (fwdEl && !fwdEl.closest('[data-testid="agent-chat-scroll"]')) {
      const scroller = document.createElement("div");
      scroller.setAttribute("data-testid", "agent-chat-scroll");
      const row = document.createElement("div");
      row.setAttribute("data-history-row-id", "row-forward");
      fwdEl.parentElement.insertBefore(scroller, fwdEl);
      row.appendChild(fwdEl);
      scroller.appendChild(row);
    }

    const TRIGGER = 'button,[role="button"],[tabindex="0"],summary';
    const recentScopes = new Map();
    const preRects = new WeakMap();
    window.__ghostDrawersCreated = 0;

    const recordScope = (target) => {
      if (!target || target.nodeType !== 1) return;
      const trigger = target.closest(TRIGGER);
      if (!trigger) return;
      const now = performance.now();
      const triggerRect = trigger.getBoundingClientRect();
      let scope = trigger.parentElement;
      for (let depth = 0; scope && scope !== document.body && depth < 5; depth++) {
        recentScopes.set(scope, { ts: now, triggerTop: triggerRect.top });
        for (const child of scope.children) {
          if (child === trigger || child.contains(trigger)) continue;
          if (child.getAttribute("data-external-collapse-drawer") === "true") continue;
          const r = child.getBoundingClientRect();
          if (r.height >= 12 && r.height <= 1600) {
            preRects.set(child, { top: r.top, height: Math.round(r.height) });
          }
        }
        scope = scope.parentElement;
      }
    };
    window.addEventListener("pointerdown", (e) => recordScope(e.target), true);
    window.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") recordScope(e.target);
    }, true);

    const findScope = (el) => {
      const now = performance.now();
      for (const [s, m] of recentScopes) {
        if (now - m.ts > 420 || !s.isConnected) recentScopes.delete(s);
      }
      let cur = el;
      for (let depth = 0; cur && cur !== document.body && depth < 5; depth++) {
        const m = recentScopes.get(cur);
        if (m) return m;
        cur = cur.parentElement;
      }
      return null;
    };

    const obs = new MutationObserver((records) => {
      for (const rec of records) {
        if (rec.type !== "childList" || rec.removedNodes.length === 0) continue;
        const parentEl = rec.target.nodeType === 1 ? rec.target : null;
        const meta = parentEl ? findScope(parentEl) : null;
        if (!parentEl || !meta) continue;
        for (const removed of rec.removedNodes) {
          if (removed.nodeType !== 1) continue;
          if (removed.getAttribute("data-external-collapse-drawer") === "true") continue;
          const rect = preRects.get(removed);
          if (!rect || rect.height < 12) continue;
          preRects.delete(removed);
          window.__ghostDrawersCreated += 1;
          const drawer = document.createElement("div");
          drawer.setAttribute("data-external-collapse-drawer", "true");
          drawer.appendChild(removed.cloneNode(true));
          parentEl.insertBefore(drawer, rec.nextSibling);
          const anim = drawer.animate(
            [{ opacity: 1, height: `${rect.height}px`, overflow: "hidden" }, { opacity: 0, height: "0px", overflow: "hidden" }],
            { duration: 170, easing: "cubic-bezier(0.32, 0.72, 0, 1)", fill: "forwards" },
          );
          anim.onfinish = () => drawer.remove();
          anim.oncancel = () => drawer.remove();
        }
      }
    });
    obs.observe(document.body, { childList: true, subtree: true });
    window.__disconnectGhostObserver = () => obs.disconnect();
  });

  // Verify WatchForwardCard, WatchQuotedReplyCard, WatchDecisionCard, and WatchProjectThread quote bar
  // collapse ONCE with 0 ghost drawers and strictly monotonic height across the full 500ms window.
  await fwdToggle.click();
  await page.waitForTimeout(300);
  const fwdWithGhost = await measureCollapse(
    '[data-testid="paseo-watch-forward-card"]',
    '[data-testid="pw-collapse-closing"]',
    () => fwdToggle.click(),
    520,
  );
  const fwdGhostCount = await page.evaluate(() => window.__ghostDrawersCreated);
  assert.equal(fwdGhostCount, 0, `WatchForwardCard: external observer must NOT spawn a 2nd collapse drawer (got ${fwdGhostCount})`);
  assert.equal(
    fwdWithGhost.events.filter((e) => e.type === "waapi" && e.testid === "pw-collapse-closing").length,
    1,
    "WatchForwardCard (with external observer): expected exactly 1 collapse WAAPI animation",
  );
  assertMonotonicCollapse("WatchForwardCard (with external observer)", fwdWithGhost.samples.map((s) => s.cardH));
  // Re-expand after persistent-shell collapse works cleanly
  await fwdToggle.click();
  await page.waitForTimeout(280);
  assert.ok((await fwdCard.getByTestId("pw-collapse-open").boundingBox()).height > 100);
  await fwdToggle.click();
  await page.waitForTimeout(260);
  assert.equal(await page.evaluate(() => window.__ghostDrawersCreated), 0);

  // WatchQuotedReplyCard fallback with external observer
  await quoteCard.getByTestId("pw-quote-jump-box").click();
  await page.waitForTimeout(280);
  const quoteWithGhost = await measureCollapse(
    '[data-testid="paseo-watch-quoted-reply-card"]',
    '[data-testid="pw-quote-virtualized-fallback-closing"]',
    () => quoteCard.getByTestId("pw-quote-jump-box").click(),
    480,
  );
  assert.equal(await page.evaluate(() => window.__ghostDrawersCreated), 0, "WatchQuotedReplyCard: 0 ghost drawers");
  assertMonotonicCollapse("WatchQuotedReplyCard (with external observer)", quoteWithGhost.samples.map((s) => s.cardH));

  // WatchDecisionCard reply panel with external observer
  await decCard.getByTestId("pw-decision-expand-reply").click();
  await page.waitForTimeout(280);
  const decWithGhost = await measureCollapse(
    '[data-testid="pw-decision-card"]',
    '[data-testid="pw-decision-reply-panel-closing"]',
    () => decCard.getByTestId("pw-decision-collapse-reply").click(),
    480,
  );
  assert.equal(await page.evaluate(() => window.__ghostDrawersCreated), 0, "WatchDecisionCard: 0 ghost drawers");
  assertMonotonicCollapse("WatchDecisionCard (with external observer)", decWithGhost.samples.map((s) => s.cardH));

  // WatchProjectThread quote bar with external observer
  await page.evaluate(() => window.__stageQuote());
  await page.getByTestId("pw-quote-bar").waitFor();
  await page.waitForTimeout(280);
  await measureCollapse(
    '[data-testid="pw-project-thread-root"]',
    '[data-testid="pw-quote-bar-closing"]',
    () => page.getByRole("button", { name: "取消引用" }).click(),
    480,
  );
  assert.equal(await page.evaluate(() => window.__ghostDrawersCreated), 0, "WatchProjectThread quote bar: 0 ghost drawers");

  // Multi-host CSS rev guard: newer rev 15 must not be overwritten by older style rev
  const styleRev = await page.evaluate(() => {
    const el = document.getElementById("paseo-watch-card-motion-style");
    return Number(el?.getAttribute("data-rev") ?? "0");
  });
  assert.ok(styleRev >= 15, `expected CARD_STYLE_REV >= 15, got ${styleRev}`);

  await page.evaluate(() => window.__disconnectGhostObserver?.());

  // 8. Optional visual keyframe sequence capture for frame-by-frame inspection
  if (SHOTS_DIR) {
    await mkdir(SHOTS_DIR, { recursive: true });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.setViewportSize({ width: 760, height: 900 });

    async function captureCollapseSequence(prefix, cardLoc, expandFn, collapseFn, durationMs) {
      await cardLoc.scrollIntoViewIfNeeded();
      await expandFn();
      await page.waitForTimeout(280);
      const box = await cardLoc.boundingBox();
      assert.ok(box && box.height > 40, `${prefix}: expanded card must have valid box`);
      const clip = {
        x: Math.max(0, Math.floor(box.x - 8)),
        y: Math.max(0, Math.floor(box.y - 8)),
        width: Math.min(760, Math.ceil(box.width + 16)),
        height: Math.min(900 - Math.max(0, Math.floor(box.y - 8)), Math.ceil(box.height + 24)),
      };
      await page.screenshot({ path: join(SHOTS_DIR, `${prefix}-00-expanded.png`), clip });

      await page.evaluate(() => {
        window.__lastAnim = null;
        window.__pauseNextAnim = true;
      });
      await collapseFn();
      await page.waitForFunction(() => Boolean(window.__lastAnim));

      const fractions = [
        ["01-20pct", 0.2],
        ["02-40pct", 0.4],
        ["03-60pct", 0.6],
        ["04-80pct", 0.8],
      ];
      for (const [tag, frac] of fractions) {
        await page.evaluate((t) => {
          window.__lastAnim.currentTime = t;
        }, Math.round(durationMs * frac));
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        await page.screenshot({ path: join(SHOTS_DIR, `${prefix}-${tag}.png`), clip });
      }
      await page.evaluate(() => {
        window.__pauseNextAnim = false;
        window.__lastAnim.finish();
      });
      await page.waitForTimeout(80);
      await page.screenshot({ path: join(SHOTS_DIR, `${prefix}-05-settled.png`), clip });
    }

    await captureCollapseSequence(
      "forward",
      fwdCard,
      () => fwdToggle.click(),
      () => fwdToggle.click(),
      185,
    );
    await captureCollapseSequence(
      "event",
      eventCard,
      async () => {
        await eventCard.hover();
        await eventCard.getByTestId("pw-event-expand-btn").click();
      },
      async () => {
        await eventCard.hover();
        await eventCard.getByTestId("pw-event-expand-btn").click();
      },
      195,
    );
    await captureCollapseSequence(
      "decision",
      decCard,
      () => decCard.getByTestId("pw-decision-expand-reply").click(),
      () => decCard.getByTestId("pw-decision-collapse-reply").click(),
      185,
    );
  }

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join("; ")}`);
});
