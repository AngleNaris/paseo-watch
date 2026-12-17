import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { startKflFixture } from "./kfl-consolidation-fixture.mjs";
import { CHROME_BIN as chrome, createSharedSafeBrowser } from "./safe-chromium.mjs";

const sharedBrowser = createSharedSafeBrowser({
  executablePath: chrome,
  prefix: "watch-bot-settings-chrome-",
});

const SHOT_DIR = process.env.WATCH_BOT_SETTINGS_SHOTS
  ? resolve(process.env.WATCH_BOT_SETTINGS_SHOTS)
  : null;

const KFL_SKILL = process.env.WATCH_KFL_SKILL || null;
const KFL_RUN_DIR = process.env.WATCH_KFL_RUN_DIR ? resolve(process.env.WATCH_KFL_RUN_DIR) : null;

async function assertEqualRowTracks(locatorA, locatorB, label) {
  const [boxA, boxB] = await Promise.all([locatorA.boundingBox(), locatorB.boundingBox()]);
  assert.ok(boxA && boxB, `${label}: both controls must be visible`);
  assert.ok(
    Math.abs(boxA.width - boxB.width) <= 1.5,
    `${label}: equal-width ALN-22 mismatch (${boxA.width} vs ${boxB.width})`,
  );
  assert.ok(
    Math.abs(boxA.y - boxB.y) <= 1.5,
    `${label}: controls must align on the same horizontal row (${boxA.y} vs ${boxB.y})`,
  );
  return [boxA, boxB];
}

async function assertZeroHorizontalOverflow(page, label) {
  const info = await page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const content = document.querySelector('[data-testid="paseo-modal-content"]');
    const root = document.querySelector('[data-testid="pw-queue-persona"]');
    return {
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      dialogOverflow: dialog ? dialog.scrollWidth - dialog.clientWidth : 0,
      contentOverflow: content ? content.scrollWidth - content.clientWidth : 0,
      rootOverflow: root ? root.scrollWidth - root.clientWidth : 0,
    };
  });
  assert.ok(info.docOverflow <= 1, `${label}: document overflow ${info.docOverflow}px`);
  assert.ok(info.dialogOverflow <= 1, `${label}: dialog overflow ${info.dialogOverflow}px`);
  assert.ok(info.contentOverflow <= 1, `${label}: modal content overflow ${info.contentOverflow}px`);
  assert.ok(info.rootOverflow <= 1, `${label}: modal root overflow ${info.rootOverflow}px`);
}

async function assertNoFocusOutline(locator, label) {
  await locator.focus();
  const styles = await locator.evaluate((el) => {
    const s = getComputedStyle(el);
    return { outlineStyle: s.outlineStyle, boxShadow: s.boxShadow };
  });
  assert.deepEqual(
    styles,
    { outlineStyle: "none", boxShadow: "none" },
    `${label}: KFL INT-2 forbids focus outline or box-shadow ring`,
  );
}

test("Bot settings modal KFL structure, interactions, scroll, and responsive verification", { timeout: 180000 }, async (t) => {
  const fixture = await startKflFixture();
  t.after(() => fixture.close());
  const { browser } = await sharedBrowser.acquire(t);

  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));

  const shot = async (name) => {
    if (!SHOT_DIR) return;
    await mkdir(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: join(SHOT_DIR, `${name}.png`) });
  };

  const button = (name) => page.getByRole("button", { name, exact: true });
  const select = (name) => page.getByRole("combobox", { name, exact: true });
  const modalUrl = (theme) =>
    `${fixture.url}?scene=queue&host=TEST-DESKTOP&claude&richMemories=1&provider=claude&model=anria&theme=${theme}`;

  async function openBotSettings() {
    await button("队列更多操作").click();
    await button("观星 Bot 设定").click();
    await page.getByTestId("pw-queue-persona").waitFor();
    await page.getByTestId("pw-bot-model-card").waitFor();
    await select("模型服务").waitFor();
  }

  // 1. Desktop Dark (1440x900) — full interaction journey
  await page.goto(modalUrl("dark"));
  await openBotSettings();

  const tabConfig = page.getByTestId("pw-bot-settings-tab-config");
  const tabMemory = page.getByTestId("pw-bot-settings-tab-memory");
  const saveOnlyBtn = page.getByTestId("pw-bot-save-only-btn");
  const saveApplyBtn = page.getByTestId("pw-bot-save-apply-btn");

  assert.equal(await tabConfig.getAttribute("aria-selected"), "true");
  assert.equal(await tabMemory.getAttribute("aria-selected"), "false");
  assert.equal(await page.getByTestId("pw-bot-settings-memory-count").textContent(), "12");
  assert.equal(await select("观星 Bot 运行主机").locator("option").count(), 23);
  assert.equal(await select("模型服务").inputValue(), "claude");
  assert.equal(await select("模型").inputValue(), "anria");

  await assertEqualRowTracks(tabConfig, tabMemory, "desktop-dark tabs");
  const [initialSaveBox, initialApplyBox] = await assertEqualRowTracks(
    saveOnlyBtn,
    saveApplyBtn,
    "desktop-dark save actions",
  );
  await assertZeroHorizontalOverflow(page, "desktop-dark config");
  await shot("01-desktop-dark-config-1440x900");

  // Edit provider/model & persona, verify dirty tag, stats update, zero track jump, zero focus outline
  await select("模型服务").selectOption("codex");
  assert.equal(await select("模型").inputValue(), "");
  await page.getByTestId("pw-bot-model-changed-tag").waitFor();
  await select("模型服务").selectOption("claude");
  await select("模型").selectOption("anria");

  const personaInput = page.getByTestId("pw-bot-persona-input");
  const editedPersona = "你是观星台值班搭档。\n1. 先给结论与关键风险。\n2. 仅做插件级重载。";
  await personaInput.fill(editedPersona);
  await page.getByTestId("pw-bot-settings-dirty-tag").waitFor();
  const statsText = await page.getByTestId("pw-bot-persona-stats").textContent();
  assert.match(statsText || "", /\d+ 字 · 3 行/);

  const [afterEditSaveBox, afterEditApplyBox] = await assertEqualRowTracks(
    saveOnlyBtn,
    saveApplyBtn,
    "desktop-dark save actions after edit",
  );
  assert.equal(afterEditSaveBox.x, initialSaveBox.x, "ALN-22: 仅保存 x must not shift");
  assert.equal(afterEditSaveBox.width, initialSaveBox.width, "ALN-22: 仅保存 width must not shift");
  assert.equal(afterEditApplyBox.x, initialApplyBox.x, "ALN-22: 保存并立即应用 x must not shift");
  assert.equal(afterEditApplyBox.width, initialApplyBox.width, "ALN-22: 保存并立即应用 width must not shift");

  await assertNoFocusOutline(personaInput, "persona textarea");
  await assertNoFocusOutline(saveOnlyBtn, "仅保存 button");
  await assertNoFocusOutline(saveApplyBtn, "保存并立即应用 button");
  await assertNoFocusOutline(tabMemory, "长期记忆 tab");

  // Switch to Long-Term Memory tab while config draft is dirty
  await tabMemory.click();
  await page.getByTestId("pw-bot-settings-panel-memory").waitFor();
  assert.equal(await tabMemory.getAttribute("aria-selected"), "true");
  assert.equal(await page.getByTestId("pw-bot-settings-dirty-tag").isVisible(), true);
  assert.equal(await page.getByTestId("pw-mem-summary").textContent(), "共 12 条记忆");

  // Verify header row ("新增记忆") sits strictly above filter tab strip (never collides on narrow wrap)
  const addBtn = page.getByTestId("pw-mem-add-btn");
  const goalTab = page.getByTestId("pw-mem-tab-goal");
  const [addBox, goalTabBox] = await Promise.all([addBtn.boundingBox(), goalTab.boundingBox()]);
  assert.ok(addBox && goalTabBox && addBox.y + addBox.height <= goalTabBox.y + 1,
    "新增记忆 button must stay in dedicated header row above filter tabs");

  await assertZeroHorizontalOverflow(page, "desktop-dark memory");
  await shot("02-desktop-dark-memory-1440x900");

  // Filter by 任务目标 & test hover reveal with 0px layout shift
  await goalTab.click();
  assert.equal(await page.getByTestId("pw-mem-summary").textContent(), "任务目标 · 3 / 12 条");
  assert.equal(await page.getByTestId("pw-mem-card").count(), 3);

  const firstCard = page.getByTestId("pw-mem-card").first();
  await page.mouse.move(1, 1);
  const restingBox = await firstCard.boundingBox();
  const restActionStyle = await firstCard.getByTestId("pw-mem-actions").evaluate((el) => {
    const s = getComputedStyle(el);
    return [s.position, s.pointerEvents, s.opacity];
  });
  assert.deepEqual(restActionStyle, ["absolute", "none", "0"]);

  await firstCard.hover();
  const hoveredBox = await firstCard.boundingBox();
  assert.equal(hoveredBox.height, restingBox.height, "MIN-7: hover reveal must cause 0px height shift");
  const hoveredActionOpacity = await firstCard
    .getByTestId("pw-mem-actions")
    .evaluate((el) => getComputedStyle(el).opacity);
  assert.equal(hoveredActionOpacity, "1");
  await shot("03-desktop-dark-memory-hover-1440x900");

  // Open Add Memory inline editor, check ALN-22 form actions, submit new memory
  await addBtn.click();
  await page.getByTestId("pw-mem-editor").waitFor();
  const formCancel = page.getByTestId("pw-mem-form-actions").getByRole("button", { name: "取消", exact: true });
  const formSubmit = page.getByTestId("pw-mem-form-actions").getByRole("button", { name: "写入记忆", exact: true });
  await assertEqualRowTracks(formCancel, formSubmit, "memory editor form actions");
  await page.getByLabel("记忆标识", { exact: true }).fill("goal.kfl-verify");
  await page.getByLabel("适用范围（可选）", { exact: true }).fill("paseo-watch");
  await page.getByLabel("记忆内容", { exact: true }).fill("确认弹窗在宽屏、窄屏与深浅主题下均无溢出。");
  await shot("04-desktop-dark-memory-editor-1440x900");
  await formSubmit.click();
  await page.waitForFunction(() => window.__harness.calls.some((c) => c.name === "watch.upsert-memory"));
  await page.getByTestId("pw-mem-tab-all").click();
  await page.waitForFunction(() =>
    document.querySelector('[data-testid="pw-bot-settings-memory-count"]')?.textContent === "13",
  );

  // Test inline delete confirm (cancel preserves, confirm deletes) & scroll inside modal
  const cardToDelete = page.getByTestId("pw-mem-card").first();
  await cardToDelete.hover();
  await cardToDelete.locator('[aria-label^="删除记忆"]').click();
  const confirmBox = page.getByTestId("pw-memory-delete-confirm");
  await confirmBox.waitFor();
  await assertEqualRowTracks(
    confirmBox.getByRole("button", { name: "取消", exact: true }),
    confirmBox.getByRole("button", { name: "确认删除", exact: true }),
    "memory delete confirmation actions",
  );
  await shot("05-desktop-dark-memory-delete-confirm-1440x900");
  await confirmBox.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(await page.getByTestId("pw-memory-delete-confirm").count(), 0);

  // Scroll down modal body to verify scrollability and long-URL wrapping
  const scrolled = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="paseo-modal-content"]');
    if (!el) return { scrollable: false, scrollTop: 0 };
    el.scrollTop = el.scrollHeight;
    return { scrollable: el.scrollHeight > el.clientHeight, scrollTop: el.scrollTop };
  });
  assert.equal(scrolled.scrollable, true, "modal content must scroll with many memories");
  assert.ok(scrolled.scrollTop > 0, "modal scrollTop must advance");
  await assertZeroHorizontalOverflow(page, "desktop-dark memory scrolled");

  // Switch back to 基础设定 tab and verify draft was preserved
  await tabConfig.click();
  assert.equal(await personaInput.inputValue(), editedPersona);

  // Test failure preserves draft, then 仅保存 succeeds with recreateBot: false
  await saveOnlyBtn.click();
  await page.waitForFunction(() => window.__harness.toasts.some((msg) => msg.includes("设定未能应用")));
  assert.equal(await personaInput.inputValue(), editedPersona);

  await page.evaluate(() => { window.__harness.personaFails = false; });
  await saveOnlyBtn.click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  const saveOnlyCall = await page.evaluate(() =>
    window.__harness.calls.filter((c) => c.name === "watch.save-bot-persona").at(-1)?.input,
  );
  assert.equal(saveOnlyCall.persona, editedPersona);
  assert.equal(saveOnlyCall.recreateBot, false);

  // Reopen, test Escape closes cleanly
  await openBotSettings();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });

  // 2. Desktop Light (1440x900)
  await page.goto(modalUrl("light"));
  await openBotSettings();
  await assertZeroHorizontalOverflow(page, "desktop-light config");
  await shot("06-desktop-light-config-1440x900");
  await page.getByTestId("pw-bot-settings-tab-memory").click();
  await page.getByTestId("pw-bot-settings-panel-memory").waitFor();
  await assertZeroHorizontalOverflow(page, "desktop-light memory");
  await shot("07-desktop-light-memory-1440x900");

  // 3. Narrow Desktop (760x640) — Dark Config & Light Memory
  await page.setViewportSize({ width: 760, height: 640 });
  await page.goto(modalUrl("dark"));
  await openBotSettings();
  await assertEqualRowTracks(
    page.getByTestId("pw-bot-save-only-btn"),
    page.getByTestId("pw-bot-save-apply-btn"),
    "narrow-desktop-dark save actions",
  );
  await assertZeroHorizontalOverflow(page, "narrow-desktop-dark config");
  await shot("08-narrow-desktop-dark-config-760x640");

  await page.goto(modalUrl("light"));
  await openBotSettings();
  await page.getByTestId("pw-bot-settings-tab-memory").click();
  await page.getByTestId("pw-bot-settings-panel-memory").waitFor();
  await assertZeroHorizontalOverflow(page, "narrow-desktop-light memory");
  await shot("09-narrow-desktop-light-memory-760x640");

  // 4. Mobile Compact (390x844) — Dark Config, Dark Memory, Light Config
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(modalUrl("dark"));
  await openBotSettings();
  await assertEqualRowTracks(
    page.getByTestId("pw-bot-settings-tab-config"),
    page.getByTestId("pw-bot-settings-tab-memory"),
    "mobile-dark tabs",
  );
  await assertEqualRowTracks(
    page.getByTestId("pw-bot-save-only-btn"),
    page.getByTestId("pw-bot-save-apply-btn"),
    "mobile-dark save actions",
  );
  await assertZeroHorizontalOverflow(page, "mobile-dark config");
  await shot("10-mobile-dark-config-390x844");

  await page.getByTestId("pw-bot-settings-tab-memory").click();
  await page.getByTestId("pw-bot-settings-panel-memory").waitFor();
  await assertZeroHorizontalOverflow(page, "mobile-dark memory");
  await shot("11-mobile-dark-memory-390x844");

  await page.goto(modalUrl("light"));
  await openBotSettings();
  await assertZeroHorizontalOverflow(page, "mobile-light config");
  await shot("12-mobile-light-config-390x844");

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join("; ")}`);

  if (KFL_SKILL && SHOT_DIR && KFL_RUN_DIR) {
    await runBotSettingsKflAudit(fixture.url, t);
  }
});

async function runBotSettingsKflAudit(url, t) {
  await mkdir(KFL_RUN_DIR, { recursive: true });
  await mkdir(SHOT_DIR, { recursive: true });
  const openActions = [
    { type: "click", selector: '[aria-label="队列更多操作"]' },
    { type: "click", selector: 'button:has-text("观星 Bot 设定")' },
    { type: "wait", selector: '[data-testid="pw-bot-model-card"] select[aria-label="模型服务"]' },
  ];
  const baseQuery = "scene=queue&host=TEST-DESKTOP&claude&richMemories=1&provider=claude&model=anria";
  const states = [
    {
      name: "config-desktop-dark",
      kind: "interaction",
      route: `${url}?${baseQuery}&theme=dark`,
      viewport: { width: 1440, height: 900 },
      theme: "dark",
      scopeSelector: '[role="dialog"]',
      modalSelector: '[role="dialog"]',
      actions: [
        ...openActions,
        { type: "fill", selector: '[data-testid="pw-bot-persona-input"]', value: "先给结论与关键风险，仅做插件级重载。" },
      ],
      assertions: [
        { type: "visible", selector: '[data-testid="pw-bot-settings-dirty-tag"]' },
        { type: "visible", selector: '[data-testid="pw-bot-save-apply-btn"]' },
      ],
      screenshot: "kfl-audit-config-desktop-dark.png",
      microCrops: "kfl-audit-config-desktop-dark-micro.png",
    },
    {
      name: "config-desktop-light",
      kind: "interaction",
      route: `${url}?${baseQuery}&theme=light`,
      viewport: { width: 1440, height: 900 },
      theme: "light",
      scopeSelector: '[data-testid="pw-queue-persona"]',
      modalSelector: '[role="dialog"]',
      actions: openActions,
      assertions: [
        { type: "visible", selector: '[data-testid="pw-bot-model-card"]' },
        { type: "visible", selector: '[data-testid="pw-bot-persona-card"]' },
      ],
      screenshot: "kfl-audit-config-desktop-light.png",
    },
    {
      name: "memory-desktop-dark-hover",
      kind: "interaction",
      route: `${url}?${baseQuery}&theme=dark`,
      viewport: { width: 1440, height: 900 },
      theme: "dark",
      scopeSelector: '[data-testid="pw-queue-persona"]',
      modalSelector: '[role="dialog"]',
      actions: [
        ...openActions,
        { type: "click", selector: '[data-testid="pw-bot-settings-tab-memory"]' },
        { type: "hover", selector: '[data-testid="pw-mem-card"]:first-child' },
      ],
      assertions: [
        { type: "visible", selector: '[data-testid="pw-mem-card"]:first-child [data-testid="pw-mem-actions"]' },
      ],
      screenshot: "kfl-audit-memory-desktop-dark-hover.png",
      microCrops: "kfl-audit-memory-desktop-dark-micro.png",
    },
    {
      name: "memory-desktop-light-editor",
      kind: "interaction",
      route: `${url}?${baseQuery}&theme=light`,
      viewport: { width: 760, height: 640 },
      theme: "light",
      scopeSelector: '[data-testid="pw-queue-persona"]',
      modalSelector: '[role="dialog"]',
      actions: [
        ...openActions,
        { type: "click", selector: '[data-testid="pw-bot-settings-tab-memory"]' },
        { type: "click", selector: '[data-testid="pw-mem-add-btn"]' },
        { type: "fill", selector: '[aria-label="记忆标识"]', value: "pref.concise" },
        { type: "fill", selector: '[aria-label="记忆内容"]', value: "汇报保持简洁克制。" },
      ],
      assertions: [
        { type: "visible", selector: '[data-testid="pw-mem-editor"]' },
        { type: "value", selector: '[aria-label="记忆标识"]', equals: "pref.concise" },
      ],
      screenshot: "kfl-audit-memory-760-light-editor.png",
      microCrops: "kfl-audit-memory-760-light-editor-micro.png",
    },
    {
      name: "config-mobile-dark",
      kind: "interaction",
      route: `${url}?${baseQuery}&theme=dark`,
      viewport: { width: 390, height: 844 },
      theme: "dark",
      scopeSelector: '[role="dialog"]',
      modalSelector: '[role="dialog"]',
      actions: openActions,
      assertions: [
        { type: "visible", selector: '[data-testid="pw-bot-save-only-btn"]' },
        { type: "visible", selector: '[data-testid="pw-bot-save-apply-btn"]' },
      ],
      screenshot: "kfl-audit-config-mobile-dark.png",
      microCrops: "kfl-audit-config-mobile-dark-micro.png",
    },
  ];

  const manifestPath = join(KFL_RUN_DIR, "states.json");
  const inputPath = join(KFL_RUN_DIR, "input.json");
  const runDir = join(KFL_RUN_DIR, "run");
  const outputRelFromRun = relative(KFL_RUN_DIR, SHOT_DIR).replace(/\\/g, "/");
  const manifest = {
    version: 1,
    geometry: "square",
    exemptions: [
      {
        rule: "RAD-4",
        check: "rounded-rectangle",
        selector: "svg",
        disposition: "intentional-choice",
        reason: "Inherited Lucide icon stroke caps and SVG glyph geometry. The square baseline applies to surface and control boxes.",
      },
    ],
    components: [{ name: "WatchBotSettingsModal", states }],
  };
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));

  const runExec = (args) =>
    promisify(execFile)(process.execPath, args, {
      cwd: KFL_RUN_DIR,
      env: { ...process.env, KFL_CHROMIUM: chrome },
      maxBuffer: 16 * 1024 * 1024,
    });

  const auditRes = await runExec([
    join(KFL_SKILL, "tools/audit.mjs"),
    "--manifest",
    manifestPath,
    "--output-root",
    SHOT_DIR,
    "--allow-overwrite",
  ]).catch((e) => e);
  const reportText = auditRes.stdout || "";
  await writeFile(join(KFL_RUN_DIR, "kfl-report.json"), reportText);

  const inputPayload = {
    goal: "基于 KFL 优化 paseo-watch 观星台 Bot 设定弹窗的视觉与交互结构，保持主机/模型服务/模型选择、人格与系统提示词、仅保存/保存并立即应用及长期记忆功能完整不变",
    mode: "audit",
    artifact: "states.json",
    files: {
      modal: relative(KFL_RUN_DIR, resolve("client/WatchBotSettingsModal.tsx")).replace(/\\/g, "/"),
      memory: relative(KFL_RUN_DIR, resolve("client/WatchMemoryPanel.tsx")).replace(/\\/g, "/"),
      queue: relative(KFL_RUN_DIR, resolve("client/WatchQueuePanel.tsx")).replace(/\\/g, "/"),
      web: relative(KFL_RUN_DIR, resolve("client/web.ts")).replace(/\\/g, "/"),
      shotsDir: outputRelFromRun,
    },
  };
  await writeFile(inputPath, JSON.stringify(inputPayload, null, 2));

  const runner = join(KFL_SKILL, "scripts/run.mjs");
  for (const [label, args] of [
    ["start", ["start", runDir, inputPath]],
    ["inspect", ["step", runDir, "inspect"]],
    ["validate", ["step", runDir, "validate"]],
    ["finish", ["finish", runDir]],
  ]) {
    const r = await runExec([runner, ...args]).catch((e) => e);
    await writeFile(join(KFL_RUN_DIR, `kfl-${label}.json`), r.stdout || r.stderr || "");
  }

  const parsed = JSON.parse(reportText);
  t.diagnostic(`KFL Bot Settings Audit: ${parsed.states.length} states, exitCode=${parsed.exitCode}`);
  assert.equal(parsed.exitCode, 0, `KFL audit returned exitCode=${parsed.exitCode}`);
}
