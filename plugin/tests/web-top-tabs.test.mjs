import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { test } from "node:test";
import { promisify } from "node:util";
import ts from "typescript";
import { runInNewContext } from "node:vm";
import { CHROME_BIN as chrome, createSafeProfileDir, removeSafeProfileDir } from "./safe-chromium.mjs";

async function exerciseTabs(api) {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const makeShell = () => {
    const shell = document.createElement("header");
    shell.dataset.testid = "composer-dock-header";
    shell.innerHTML = '<div><div class="row"><span data-testid="plugin-surface-title">Host title</span></div></div>';
    return shell;
  };
  // Deliver mutation microtasks separately from frames, including remounts after rAF.
  let frames = [];
  window.requestAnimationFrame = (fn) => frames.push(fn);
  const frame = async () => {
    const pending = frames;
    frames = [];
    pending.forEach(fn => fn());
    await Promise.resolve();
  };
  const other = makeShell();
  const active = makeShell();
  document.body.prepend(other, active);
  let mountedNotices = 0;
  const unsubscribe = api.subscribeWebTopTabs(() => mountedNotices++);
  const tabs = api.mountWebTopTabs({ serverId: "local", onSelectQueue() {}, onSelectBot() {} });
  tabs.update({ botWorkspaceId: "bot" });
  await frame();
  const bar = document.querySelector("#paseo-watch-web-top-tabs");
  const row = active.querySelector(".row");
  check(row.contains(bar), "expected tabs in desktop ScreenHeader");
  const sidebar = document.createElement("nav");
  sidebar.innerHTML =
    '<div data-testid="sidebar-project-row-project">paseo-watch-bot</div>' +
    '<div data-testid="sidebar-workspace-list-project"></div>' +
    '<button data-testid="sidebar-workspace-row-local:bot"></button>' +
    '<button data-testid="sidebar-workspace-row-other:bot"></button>' +
    // Real Paseo 0.19+ ProjectBlock with leading initial "P" + shortcut badge "1" (textContent === "Ppaseo-watch-bot1")
    // Collapsed empty shell (Mac Workspaces list) and expanded bot-only group must BOTH hide.
    '<div role="group" aria-label="paseo-watch-bot" data-testid="real-bot-group">' +
      '<div><div role="button" data-testid="sidebar-project-row-proj_bot">' +
        '<div><div data-testid="project-icon-only"><div><div>P</div></div></div><div><span>paseo-watch-bot</span></div></div>' +
        '<div><span>1</span></div>' +
      '</div></div>' +
      '<div data-testid="sidebar-workspace-list-proj_bot">' +
        '<div role="button" data-testid="sidebar-workspace-row-local:bot"><span data-testid="sidebar-workspace-title-local:bot">观星台</span></div>' +
      '</div>' +
      '<div data-testid="sidebar-project-show-more-proj_bot">Show more</div>' +
    '</div>' +
    // Collapsed Mac Workspaces project header (no child workspace rows in DOM yet)
    '<div role="group" aria-label="paseo-watch-bot" data-testid="collapsed-bot-group">' +
      '<div><div role="button" data-testid="sidebar-project-row-proj_bot_collapsed">' +
        '<div><div data-testid="project-icon-only"><div><div>P</div></div></div><div><span>paseo-watch-bot</span></div></div>' +
      '</div></div>' +
    '</div>' +
    // Guardrail: a mixed group containing ANY ordinary (non-bot) workspace row MUST NEVER hide the group or ordinary row!
    '<div role="group" aria-label="paseo-watch-bot" data-testid="mixed-guard-group">' +
      '<div><div role="button" data-testid="sidebar-project-row-proj_mixed">' +
        '<div><div><span>P</span></div><span>paseo-watch-bot</span></div>' +
      '</div></div>' +
      '<div data-testid="sidebar-workspace-list-proj_mixed">' +
        '<div role="button" data-testid="sidebar-workspace-row-local:bot"><span>观星台</span></div>' +
        '<div role="button" data-testid="sidebar-workspace-row-local:ordinary_user_ws"><span>用户项目</span></div>' +
      '</div>' +
    '</div>' +
    // Adjacent normal projects (including prefix-similar "paseo-watch" and "Starcode") must stay visible
    '<div role="group" aria-label="paseo-watch" data-testid="real-pw-group">' +
      '<div><div role="button" data-testid="sidebar-project-row-proj_pw">' +
        '<div><div data-testid="project-icon-only"><div><div>P</div></div></div><div><span>paseo-watch</span></div></div>' +
      '</div></div>' +
      '<div data-testid="sidebar-workspace-list-proj_pw">' +
        '<div role="button" data-testid="sidebar-workspace-row-local:wks_pw"><span>Paseo Watch</span></div>' +
      '</div>' +
    '</div>' +
    '<div role="group" aria-label="Starcode" data-testid="real-sc-group">' +
      '<div><div role="button" data-testid="sidebar-project-row-proj_sc">' +
        '<div><div data-testid="project-icon-only"><div><div>S</div></div></div><div><span>Starcode</span></div></div>' +
      '</div></div>' +
      '<div data-testid="sidebar-workspace-list-proj_sc">' +
        '<div role="button" data-testid="sidebar-workspace-row-local:wks_sc"><span>Starcode</span></div>' +
      '</div>' +
    '</div>' +
    // Status-grouped standalone workspace rows (remote bot row with project metadata vs normal row)
    '<div role="button" data-testid="sidebar-workspace-row-remote:wks_status_bot"><span>观星台</span><div><span>paseo-watch-bot</span></div></div>' +
    '<div role="button" data-testid="sidebar-workspace-row-remote:wks_status_pw"><span>Paseo Watch</span><div><span>paseo-watch</span></div></div>' +
    // FanFrame Status-By-Project / "近 1 小时活跃" sidebar: plain outer wrapper (no role="group", no sidebar-workspace-list-*),
    // project row with leading "P" + "paseo-watch-bot" + "· THEBLUETREE" (both split spans and single combined span)
    '<div data-testid="ff-status-bucket">' +
      '<div data-testid="ff-bot-block">' +
        '<div data-testid="sidebar-project-row-recent::paseo-watch-bot">' +
          '<div role="button"><div><div><span>P</span></div></div><span>paseo-watch-bot</span><span>· THEBLUETREE</span></div>' +
        '</div>' +
        '<div>' +
          '<div data-testid=\'sidebar-workspace-row-["local","bot"]\'><span>观星台</span></div>' +
        '</div>' +
      '</div>' +
      '<div data-testid="ff-remote-bot-empty-block">' +
        '<div data-testid="sidebar-project-row-recent-remote-1">' +
          '<div role="button"><div><div><span>P</span></div></div><span>paseo-watch-bot · THEBLUETREE</span></div>' +
        '</div>' +
      '</div>' +
      '<div data-testid="ff-pw-block">' +
        '<div data-testid="sidebar-project-row-done::paseo-watch">' +
          '<div role="button"><div><div><span>P</span></div></div><span>paseo-watch</span></div>' +
        '</div>' +
        '<div>' +
          '<div data-testid=\'sidebar-workspace-row-["local","wks_pw"]\'><span>Paseo Watch</span></div>' +
        '</div>' +
      '</div>' +
    '</div>' +
    // FanFrame Pinned / standalone workspace rows using JSON.stringify([serverId, workspaceId]) with no project text
    '<div data-testid=\'sidebar-workspace-row-["local","bot"]\'><span>观星台</span></div>' +
    '<div data-testid=\'sidebar-workspace-row-["local","ordinary"]\'><span>普通工作区</span></div>';
  row.style.opacity = "1";
  document.body.append(sidebar);
  await Promise.resolve();
  await frame();
  const [project, list, botRow, peerRow] = sidebar.children;
  const realBotGroup = sidebar.querySelector('[data-testid="real-bot-group"]');
  const realBotProjectRow = sidebar.querySelector('[data-testid="sidebar-project-row-proj_bot"]');
  const realBotWsList = sidebar.querySelector('[data-testid="sidebar-workspace-list-proj_bot"]');
  const realBotShowMore = sidebar.querySelector('[data-testid="sidebar-project-show-more-proj_bot"]');
  const collapsedBotGroup = sidebar.querySelector('[data-testid="collapsed-bot-group"]');
  const mixedGuardGroup = sidebar.querySelector('[data-testid="mixed-guard-group"]');
  const mixedOrdinaryRow = sidebar.querySelector('[data-testid="sidebar-workspace-row-local:ordinary_user_ws"]');
  const mixedBotRow = mixedGuardGroup.querySelector('[data-testid="sidebar-workspace-row-local:bot"]');
  const realPwGroup = sidebar.querySelector('[data-testid="real-pw-group"]');
  const realPwRow = sidebar.querySelector('[data-testid="sidebar-workspace-row-local:wks_pw"]');
  const realScGroup = sidebar.querySelector('[data-testid="real-sc-group"]');
  const statusRemoteBot = sidebar.querySelector('[data-testid="sidebar-workspace-row-remote:wks_status_bot"]');
  const statusRemotePw = sidebar.querySelector('[data-testid="sidebar-workspace-row-remote:wks_status_pw"]');
  const ffStatusBucket = sidebar.querySelector('[data-testid="ff-status-bucket"]');
  const ffBotBlock = sidebar.querySelector('[data-testid="ff-bot-block"]');
  const ffBotProjectRow = sidebar.querySelector('[data-testid="sidebar-project-row-recent::paseo-watch-bot"]');
  const ffRemoteBotEmpty = sidebar.querySelector('[data-testid="ff-remote-bot-empty-block"]');
  const ffPwBlock = sidebar.querySelector('[data-testid="ff-pw-block"]');
  const ffPwRow = sidebar.querySelector('[data-testid=\'sidebar-workspace-row-["local","wks_pw"]\']');
  const ffPinnedBot = sidebar.querySelector('[data-testid=\'sidebar-workspace-row-["local","bot"]\']');
  const ffPinnedOrdinary = sidebar.querySelector('[data-testid=\'sidebar-workspace-row-["local","ordinary"]\']');
  const hidden = el => getComputedStyle(el).display === "none";
  check(hidden(project) && hidden(list) && hidden(botRow) && !hidden(peerRow), "bot project header/list and verified bot row must hide while peer row stays visible");
  check(
    hidden(realBotGroup) && hidden(realBotProjectRow) && hidden(realBotWsList) && hidden(realBotShowMore) && hidden(collapsedBotGroup),
    "bot-only and collapsed Paseo project blocks must hide cleanly",
  );
  check(
    !hidden(mixedGuardGroup) && !hidden(mixedOrdinaryRow) && hidden(mixedBotRow),
    "guardrail failed: a mixed container holding an ordinary workspace must stay visible while hiding only the bot row",
  );
  check(
    !hidden(realPwGroup) && !hidden(realPwRow) && !hidden(realScGroup) &&
    hidden(statusRemoteBot) && !hidden(statusRemotePw),
    "adjacent ordinary projects must stay visible while status-grouped bot rows hide",
  );
  check(
    hidden(ffBotBlock) && hidden(ffBotProjectRow) && hidden(ffRemoteBotEmpty) && hidden(ffPinnedBot) &&
    !hidden(ffStatusBucket) && !hidden(ffPwBlock) && !hidden(ffPwRow) && !hidden(ffPinnedOrdinary),
    "FanFrame recent-active bot project blocks (including cross-host empty shell) must hide without affecting sibling projects",
  );
  // Recycled DOM nodes must automatically unhide when host rebinds them to normal projects/workspaces
  botRow.dataset.testid = "sidebar-workspace-row-local:ordinary";
  project.textContent = "ordinary";
  realBotGroup.setAttribute("aria-label", "KasidiaSkills");
  realBotProjectRow.querySelector("span").textContent = "KasidiaSkills";
  realBotWsList.querySelector('[data-testid="sidebar-workspace-row-local:bot"]').dataset.testid = "sidebar-workspace-row-local:kasidia_ws";
  statusRemoteBot.querySelector(":scope > div > span").textContent = "KasidiaSkills";
  ffBotProjectRow.dataset.testid = "sidebar-project-row-recent::KasidiaSkills";
  ffBotProjectRow.querySelectorAll("span")[1].textContent = "KasidiaSkills";
  ffBotBlock.querySelector('[data-testid^="sidebar-workspace-row-"]').dataset.testid = 'sidebar-workspace-row-["local","kasidia_ff"]';
  ffPinnedBot.dataset.testid = 'sidebar-workspace-row-["local","ordinary2"]';
  await Promise.resolve();
  await frame();
  const recycledStates = {
    botRow: hidden(botRow),
    project: hidden(project),
    list: hidden(list),
    realBotGroup: hidden(realBotGroup),
    realBotProjectRow: hidden(realBotProjectRow),
    realBotWsList: hidden(realBotWsList),
    realBotShowMore: hidden(realBotShowMore),
    statusRemoteBot: hidden(statusRemoteBot),
    ffBotBlock: hidden(ffBotBlock),
    ffBotProjectRow: hidden(ffBotProjectRow),
    ffPinnedBot: hidden(ffPinnedBot),
  };
  check(
    !Object.values(recycledStates).some(Boolean),
    `recycled sidebar nodes remained hidden: ${JSON.stringify(recycledStates)}`,
  );
  sidebar.remove();
  check(mountedNotices === 1, "mounted state did not publish synchronously");
  check(getComputedStyle(other.firstChild).opacity === "1", "unrelated ScreenHeader was blanked");
  check(getComputedStyle(row.firstChild).display === "none", "native title still showing");
  const controls = document.querySelector('[data-testid="desktop-window-controls"]');
  const gap = () => Math.round(controls.getBoundingClientRect().left - bar.getBoundingClientRect().right);
  check(gap() === 10, "incorrect window button clearance");
  row.style.paddingRight = "140px";
  await Promise.resolve();
  await frame();
  check(gap() === 20 && getComputedStyle(bar).marginRight === "0px", "safe-area padding counted twice");
  controls.hidden = true;
  row.style.paddingRight = "0px";
  await Promise.resolve();
  await frame();
  check(bar.getBoundingClientRect().right === row.getBoundingClientRect().right, "blank space in fullscreen");
  controls.hidden = false;
  await Promise.resolve();
  await frame();
  check(gap() === 10, "window controls returning from fullscreen missed clearance");
  controls.hidden = true;
  await Promise.resolve();
  await frame();

  const mutations = [];
  const audit = new MutationObserver(rs => mutations.push(...rs));
  audit.observe(bar, { subtree: true, attributes: true, childList: true });
  for (let i = 0; i < 8; i++) {
    document.querySelector("main").append(document.createElement("p"));
    tabs.update({ unreadCount: 0 });
    await frame();
  }
  check(mutations.length === 0, "unchanged renders wrote to the tabs");
  audit.disconnect();
  tabs.update({ unreadCount: 7 });
  await frame();
  check(bar.querySelector('[aria-selected="true"]').textContent === "待关注 7", "stale unread count");
  tabs.update({ knownHosts: [{ serverId: "remote", hostLabel: "Remote" }] });
  await frame();
  const switcher = bar.querySelector('[aria-haspopup="menu"]');
  switcher.click();
  const hostItems = [...document.querySelectorAll('[role="menuitemradio"]')];
  check(hostItems.length === 2, "host picker lost its entries");
  const selectedHostItem = hostItems.find(el => el.getAttribute("aria-checked") === "true");
  const unselectedHostItem = hostItems.find(el => el.getAttribute("aria-checked") === "false");
  check(Boolean(selectedHostItem?.querySelector('svg[aria-hidden="true"]')), "selected host menuitem missing SVG check icon");
  check(!/[✓✔]/.test(selectedHostItem?.textContent || ""), "selected host menuitem still uses Unicode checkmark");
  check(!unselectedHostItem?.querySelector("svg") && !/[✓✔]/.test(unselectedHostItem?.textContent || ""),
    "unselected host menuitem should not render check icon or Unicode glyph");
  switcher.click();

  const replacement = makeShell();
  active.replaceWith(replacement);
  check(!api.isWebTopTabsMounted(), "detached subtree reported as mounted");
  await Promise.resolve();
  check(replacement.contains(bar), "header replacement missed pre-paint mutation delivery");
  check(mountedNotices === 1, "replacement published a transient unmounted state");
  history.pushState({}, "", "/h/local/workspace/bot");
  await frame();
  check(bar.querySelector('[aria-selected="true"]').textContent.startsWith("星台对话"), "stale active tab");
  check([...document.querySelectorAll("aside")].every(el => el.getBoundingClientRect().width === 0),
    "retained explorer frames left a visible column");
  for (let i = 0; i < 4; i++) await frame();
  check(frames.length === 0, "layout continues scheduling its own frames");
  history.pushState({}, "", "/h/local/workspace/ordinary");
  await frame();
  check(!bar.isConnected && getComputedStyle(replacement.querySelector("span")).display !== "none",
    "native header was not restored");
  check(mountedNotices === 2, "leaving watch route did not publish unmounted state");

  other.remove();
  replacement.remove();
  history.pushState({}, "", "/h/local/plugin/paseo-watch/surface/watch-queue");
  await frame();
  check(!api.isWebTopTabsMounted(), "missing header reported as mounted");
  const compact = document.createElement("div");
  compact.className = "row";
  compact.innerHTML = '<div><span data-testid="plugin-surface-title">Queue</span></div>';
  document.body.prepend(compact);
  await Promise.resolve();
  check(compact.contains(bar), "late compact header did not acquire the tabs");
  check(mountedNotices === 3, "late header did not publish mounted state");
  compact.style.display = "none";
  await Promise.resolve();
  await frame();
  check(!api.isWebTopTabsMounted(), "hidden retained header still reported mounted");
  compact.style.display = "flex";
  await Promise.resolve();
  await frame();
  check(compact.contains(bar), "retained header becoming visible did not recover tabs");
  tabs.destroy();
  check(mountedNotices === 6, "visibility/disposal did not publish mounted state");
  unsubscribe();
  check(!bar.isConnected && !document.getElementById("paseo-watch-web-top-tabs-style"), "tabs survived disposal");
}

test("desktop top tabs remain stable across host updates, safe-area changes and header replacement", {
  skip: !chrome && "Set CHROME_BIN to a Chromium executable",
}, async t => {
  const src = await readFile(new URL("../client/web.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const html = `<!doctype html><meta charset=utf-8><style>
    *{box-sizing:border-box}body{margin:0}header{position:absolute;inset:0 0 auto}
    .row{display:flex;height:40px;align-items:center;padding-right:8px}
    [data-testid="desktop-window-controls"]{position:absolute;right:0;top:0;width:120px;height:32px}
    section{display:flex}aside{width:160px}
  </style><body><main></main><div data-testid="desktop-window-controls"></div>
    <section><aside id="file-explorer-gesture-host-a"><div data-testid="workspace-explorer-sidebar"></div></aside>
    <aside id="file-explorer-gesture-host-b"><div data-testid="workspace-explorer-sidebar"></div></aside></section>
    <output></output><script>
    const exports = {}, require = () => ({Platform:{OS:"web"}});
    ${outputText}
    (${exerciseTabs})(exports).then(() => document.querySelector("output").textContent = "passed",
      error => document.querySelector("output").textContent = error.stack);
    </script>`;
  const server = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const profile = await createSafeProfileDir("paseo-tabs-test-");
  t.after(() => removeSafeProfileDir(profile));
  const url = `http://127.0.0.1:${server.address().port}/h/local/plugin/paseo-watch/surface/watch-queue`;
  const browser = promisify(execFile)(chrome, [
    "--headless", "--disable-gpu", "--disable-extensions", "--no-first-run", "--disable-background-networking",
    `--user-data-dir=${profile}`, "--window-size=1200,800", "--dump-dom", url,
  ], { timeout: 30000, windowsHide: true, maxBuffer: 2 ** 20 });
  t.diagnostic(`Chromium PID ${browser.child.pid}, ephemeral fixture ${url}`);
  const { stdout } = await browser;
  assert.equal(stdout.match(/<output>([\s\S]*?)<\/output>/)?.[1], "passed");
});

async function exerciseMobileTabs(api) {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  let frames = [];
  window.requestAnimationFrame = (fn) => frames.push(fn);
  const frame = async () => {
    const pending = frames;
    frames = [];
    pending.forEach(fn => fn());
    await Promise.resolve();
  };

  let nativeMenuClicks = 0;
  const header = document.createElement("div");
  header.className = "mobile-compact-row";
  header.innerHTML =
    '<button type="button" data-testid="menu-button">M</button>' +
    '<div class="title-group"><span data-testid="plugin-surface-title">观星台</span><span>paseo-watch</span></div>' +
    '<div class="actions"><button type="button">1</button><button type="button">...</button><button type="button">pane</button></div>';
  header.querySelector('[data-testid="menu-button"]').addEventListener("click", () => { nativeMenuClicks++; });
  document.body.prepend(header);

  const tabs = api.mountWebTopTabs({ serverId: "local", hostLabel: "local-host", onSelectQueue() {}, onSelectBot() {} });
  tabs.update({
    botWorkspaceId: "bot",
    knownHosts: [
      { serverId: "local", hostLabel: "local-host", authoritative: true },
      { serverId: "remote", hostLabel: "remote-host", authoritative: true },
    ],
  });
  await frame();

  const bar = document.querySelector("#paseo-watch-web-top-tabs");
  check(bar && header.contains(bar), "mobile bar did not mount into CompactHeader");
  for (const child of header.children) {
    if (child === bar) continue;
    check(getComputedStyle(child).display === "none", "native CompactHeader sibling was not hidden on mobile");
  }

  const visibleButtons = Array.from(header.querySelectorAll("button")).filter(b => getComputedStyle(b).display !== "none" && b.offsetParent !== null);
  const visibleMenuCount = visibleButtons.filter(b => b.getAttribute("aria-label")?.includes("菜单") || b.dataset.testid === "menu-button").length;
  check(visibleMenuCount === 1, "expected exactly 1 visible hamburger button on mobile");

  const barRect = bar.getBoundingClientRect();
  const headerRect = header.getBoundingClientRect();
  check(barRect.width >= headerRect.width - 24, `mobile bar squeezed: ${barRect.width} vs ${headerRect.width}`);

  const botTab = bar.querySelector('[aria-label="切换到星台对话"]');
  const queueTab = bar.querySelector('[aria-label="切换到待关注队列"]');
  check(botTab.getBoundingClientRect().width >= 72, `botTab squeezed too narrow: ${botTab.getBoundingClientRect().width}`);
  check(queueTab.getBoundingClientRect().width >= 72, `queueTab squeezed too narrow: ${queueTab.getBoundingClientRect().width}`);
  check(getComputedStyle(botTab).backgroundColor !== "rgb(239, 239, 239)", "botTab fell back to light UA button background");
  check(getComputedStyle(queueTab).borderTopWidth === "0px", "queueTab still has UA button border");
  check(getComputedStyle(botTab).height === "26px", `expected 26px mobile tab height, got ${getComputedStyle(botTab).height}`);

  // Restore the one static stylesheet at mutation delivery, before the next paint.
  document.getElementById("paseo-watch-web-top-tabs-style")?.remove();
  await Promise.resolve();
  check(getComputedStyle(header.firstElementChild).display === "none", "native menu reappeared after stylesheet replacement");
  check(getComputedStyle(botTab).backgroundColor === "rgb(37, 43, 51)" || getComputedStyle(botTab).backgroundColor === "rgba(0, 0, 0, 0)",
    "static tab colors missing");

  // Re-heal styleEl on render & verify menu click delegation + clean restore on leaving watch route.
  tabs.update({ unreadCount: 4 });
  await frame();
  check(Boolean(document.getElementById("paseo-watch-web-top-tabs-style")?.isConnected), "styleEl did not self-heal");
  bar.querySelector("button").click();
  check(nativeMenuClicks === 1, "mobile menu click did not delegate to hidden native button");

  const mutations = [];
  const audit = new MutationObserver(rs => mutations.push(...rs));
  audit.observe(bar, { subtree: true, attributes: true, childList: true });
  for (let i = 0; i < 4; i++) {
    document.querySelector("main").append(document.createElement("p"));
    tabs.update({ unreadCount: 4 });
    await frame();
  }
  check(mutations.length === 0 && frames.length === 0, "mobile tabs kept mutating or scheduling frames");
  audit.disconnect();

  // Simulate mobile FloatingHeaderLayout swap on load completion:
  // 1) Inline header unmounts and a brand-new [data-testid="floating-header"] mounts initially at opacity: 0
  // 2) Layout/opacity settles to 1 shortly afterward -> Stargaze top bar must reattach into the new floating header (never replaced by Paseo's native header).
  header.remove();
  await Promise.resolve();
  const floatingHost = document.createElement("div");
  floatingHost.setAttribute("data-testid", "floating-header");
  floatingHost.style.opacity = "0";
  floatingHost.innerHTML =
    '<div class="mobile-compact-row">' +
      '<button type="button" data-testid="menu-button" id="floating-menu">≡</button>' +
      '<div class="title-group"><span data-testid="workspace-header-title">观星台</span></div>' +
      '<div class="actions"><button type="button">⋮</button></div>' +
    '</div>';
  document.body.prepend(floatingHost);
  await Promise.resolve();
  floatingHost.style.opacity = "1";
  await Promise.resolve();
  await frame();
  const floatingRow = floatingHost.querySelector(".mobile-compact-row");
  check(bar.isConnected && bar.parentElement === floatingRow,
    "mobile top bar was replaced by Paseo native header after FloatingHeaderLayout swap");
  check(
    getComputedStyle(floatingHost.querySelector(".title-group")).display === "none" &&
    floatingHost.querySelector('[data-testid="workspace-header-title"]').getBoundingClientRect().width === 0,
    "native workspace-header-title leaked through after FloatingHeaderLayout swap",
  );

  // Simulate legacy v0.1.5 remote host compatibility: version stays 12 so older remote hosts share instead of disposing;
  // upgrading an older manager without revision migrates its entries cleanly and preserves the top bar.
  check(window.__paseoWatchSharedTabs.version === 12 && window.__paseoWatchSharedTabs.revision >= 14,
    "shared manager must keep version 12 for v0.1.5 cross-host compatibility while bumping revision");
  let legacyDisposed = 0;
  const legacyRemoteEntry = {
    key: "remote-a", serverId: "remote-a", hostLabel: "Remote A", botWorkspaceId: "bot-r", unreadCount: 1,
    knownHosts: [], supportsSplit: true, onSelectBot() {}, onSelectQueue() {},
  };
  window.__paseoWatchSharedTabs.dispose();
  window.__paseoWatchSharedTabs = {
    version: 12,
    entries: new Map([["remote-a", legacyRemoteEntry]]),
    theme: { surface0: "#121518", surface1: "#181C20", surface2: "#20262C", border: "#2B323A", foreground: "#EDF0F5", foregroundMuted: "#9BA3AF", accent: "#916DB0" },
    isMounted: () => false,
    isSplitActive: () => false,
    render() {},
    unregister() {},
    dispose() { legacyDisposed += 1; },
  };
  const upgraded = api.mountWebTopTabs({
    serverId: "local",
    hostLabel: "本机",
    onSelectBot() {},
    onSelectQueue() {},
  });
  upgraded.update({ botWorkspaceId: "bot", unreadCount: 2 });
  await frame();
  check(legacyDisposed === 1, "legacy manager without revision was not upgraded cleanly");
  check(window.__paseoWatchSharedTabs.entries.has("remote-a") && window.__paseoWatchSharedTabs.entries.has("local"),
    "migrated legacy remote entry was lost on manager upgrade");
  check(document.querySelector("#paseo-watch-web-top-tabs")?.parentElement === floatingRow,
    "upgraded bar did not re-mount into mobile floating header");

  // Open lightbox then tear down manager -> lightbox DOM & listener must be cleaned up automatically.
  api.openWatchImageLightbox({ url: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", title: "test" });
  check(Boolean(document.getElementById("paseo-watch-image-lightbox")), "lightbox did not open");
  upgraded.destroy();
  window.__paseoWatchSharedTabs.unregister("remote-a");
  check(!document.getElementById("paseo-watch-image-lightbox"), "lightbox leaked after manager dispose");
  check(getComputedStyle(floatingHost.querySelector('[data-testid="menu-button"]')).display !== "none", "native menu button was not restored");
}

async function exerciseWideSplit(api) {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  let frames = [];
  window.requestAnimationFrame = (fn) => frames.push(fn);
  const frame = async () => {
    const pending = frames;
    frames = [];
    pending.forEach(fn => fn());
    await Promise.resolve();
  };

  let splitEvents = [];
  let botSelectCount = 0;
  let settingsClickCount = 0;
  let activeMenuClicks = 0;
  let staleMenuClicks = 0;
  let explorerCloseClicks = 0;
  try { localStorage.removeItem("paseo-watch:dock-collapsed"); } catch {}

  const staleRoute = document.createElement("div");
  staleRoute.setAttribute("aria-hidden", "true");
  staleRoute.innerHTML = '<button type="button" data-testid="menu-button" id="stale-menu-btn">Stale</button>';
  document.body.prepend(staleRoute);
  staleRoute.querySelector("#stale-menu-btn").addEventListener("click", () => { staleMenuClicks += 1; });

  const shell = document.createElement("div");
  shell.className = "app-shell";
  shell.innerHTML =
    '<aside data-testid="desktop-sidebar" style="width:240px;flex:0 0 240px"></aside>' +
    '<div class="workspace-row" style="display:flex;flex:1 1 0%;min-width:0;position:relative">' +
      '<div data-testid="workspace-pane-main" style="flex:1 1 0%;min-width:0;display:flex;flex-direction:column">' +
        '<div>' +
          '<header data-testid="composer-dock-header"><div style="position:relative">' +
            '<div data-window-drag-region style="position:absolute;inset:0;-webkit-app-region:drag"></div>' +
            '<div style="position:absolute;top:0;width:100%;height:4px;-webkit-app-region:no-drag"></div>' +
            '<div class="row"><button type="button" data-testid="menu-button" id="active-menu-btn">M</button><span data-testid="plugin-surface-title">Bot</span><button type="button" data-testid="workspace-explorer-toggle" aria-expanded="true" id="native-explorer-toggle">E</button></div>' +
          '</div></header>' +
          '<div class="agent-tabs">Tab1</div>' +
        '</div>' +
      '</div>' +
      '<aside id="file-explorer-gesture-host-other" style="width:320px"><div data-testid="workspace-explorer-sidebar"><div>Files</div></div></aside>' +
      '<aside id="file-explorer-gesture-host-bot" style="width:320px"><div data-testid="workspace-explorer-sidebar">' +
        '<div class="native-explorer-tabs">Changes | Files | 待关注</div>' +
        '<div data-testid="paseo-watch-queue-dock" style="display:flex;flex-direction:column;flex:1;min-width:0">' +
          '<div data-testid="paseo-watch-dock-header" style="height:40px;display:flex;align-items:center;justify-content:space-between;padding:0 12px">' +
            '<span>待关注</span><button type="button" id="dock-refresh-btn">R</button>' +
          '</div>' +
        '</div>' +
      '</div></aside>' +
    '</div>' +
    '<div data-testid="desktop-window-controls" style="position:fixed;top:0;right:0;width:120px;height:36px"></div>';
  document.body.prepend(shell);
  shell.querySelector("#active-menu-btn").addEventListener("click", () => { activeMenuClicks += 1; });
  const nativeExplorerToggle = shell.querySelector("#native-explorer-toggle");
  nativeExplorerToggle.addEventListener("click", () => {
    explorerCloseClicks += 1;
    nativeExplorerToggle.setAttribute("aria-expanded", "false");
  });

  const tabs = api.mountWebTopTabs({
    serverId: "local",
    hostLabel: "dev-pc",
    supportsSplit: true,
    onSelectBot() { botSelectCount += 1; },
    onSelectQueue() {},
    onOpenSettings() { settingsClickCount += 1; },
    onSplitModeChange(ctx) { splitEvents.push(ctx); },
  });
  tabs.update({ botWorkspaceId: "bot", unreadCount: 3 });
  await frame();

  check(api.isWebSplitMode(), "expected split mode at 1440px");
  check(document.documentElement.getAttribute("data-paseo-watch-split") === "1", "missing split attribute");

  const bar = document.querySelector("#paseo-watch-web-top-tabs");
  const tablist = bar.querySelector('[role="tablist"]');
  const splitTitle = bar.querySelector('[data-testid="paseo-watch-split-title"]');
  const settingsBtn = bar.querySelector('[data-testid="paseo-watch-split-settings"]');
  check(getComputedStyle(tablist).display === "none", "tabs were not hidden in split mode");
  check(getComputedStyle(splitTitle).display !== "none" && splitTitle.textContent.includes("观星台"), "split title missing");
  check(getComputedStyle(settingsBtn).display !== "none", "split settings button missing");
  settingsBtn.focus();
  check(getComputedStyle(settingsBtn).outlineStyle === "none", "split settings button had focus outline");
  settingsBtn.click();
  check(settingsClickCount === 1, "settings click did not fire");

  const botHost = document.querySelector("#file-explorer-gesture-host-bot");
  const otherHost = document.querySelector("#file-explorer-gesture-host-other");
  const mainPane = document.querySelector('[data-testid="workspace-pane-main"]');
  const explorerTabs = botHost.querySelector(".native-explorer-tabs");
  check(Math.abs(botHost.getBoundingClientRect().width - 320) <= 1, `split queue dock must respect host-owned 320px width: ${botHost.getBoundingClientRect().width}`);
  check(mainPane.getBoundingClientRect().width >= 360, `split bot pane too narrow: ${mainPane.getBoundingClientRect().width}`);
  check(otherHost.getBoundingClientRect().width === 0, "stale explorer frame leaked into split view");
  check(getComputedStyle(explorerTabs).display === "none", "native Changes/Files explorer tabs were not hidden");
  check(!document.getElementById("paseo-watch-web-top-tabs-style").textContent.includes(":has("),
    "host chrome selectors must not depend on live conversation descendants");
  const nativeRow = mainPane.querySelector(".agent-tabs");
  check(getComputedStyle(nativeRow).display === "none", "unlabelled native tabs leaked");
  const dragLayer = mainPane.querySelector("[data-window-drag-region]");
  check(dragLayer.offsetWidth === mainPane.offsetWidth && dragLayer.offsetHeight === 40,
    "native titlebar drag layer was hidden with the agent tabs");
  check(dragLayer.nextElementSibling.offsetHeight === 4, "top resize strip was hidden");
  const lateRow = document.createElement("div");
  nativeRow.after(lateRow);
  await Promise.resolve();
  await frame();
  check(getComputedStyle(lateRow).display === "none", "late native strip leaked");
  // Spinner/title churn inside a hidden native tab strip must stay ignored.
  let hiddenChurnRafs = 0;
  const origRaf = window.requestAnimationFrame;
  window.requestAnimationFrame = (cb) => { hiddenChurnRafs += 1; return origRaf(cb); };
  lateRow.append(Object.assign(document.createElement("span"), { textContent: "running" }));
  await Promise.resolve();
  window.requestAnimationFrame = origRaf;
  check(hiddenChurnRafs === 0 && getComputedStyle(lateRow).display === "none",
    `non-protected churn inside hidden strip scheduled ${hiddenChurnRafs} frames`);
  lateRow.append(document.createElement("textarea"));
  await Promise.resolve();
  await frame();
  check(getComputedStyle(lateRow).display !== "none", "recycled input row stayed hidden");
  lateRow.remove();

  // Retained hosts can swap a mounted dock without changing routes.
  const dock = botHost.querySelector('[data-testid="paseo-watch-queue-dock"]');
  const dockParent = dock.parentElement;
  const wrapper = document.createElement("div");
  otherHost.firstElementChild.prepend(wrapper);
  wrapper.append(dock);
  await Promise.resolve();
  await frame();
  check(botHost.offsetWidth === 0 && otherHost.offsetWidth === 320 && wrapper.offsetWidth === 320,
    "moving the dock did not transfer visibility and width to its new path");
  // Inactive retained docks must not claim dock-path attributes.
  const inactiveRoute = document.createElement("div");
  inactiveRoute.setAttribute("aria-hidden", "true");
  const inactiveHost = document.createElement("aside");
  inactiveHost.id = "file-explorer-gesture-host-inactive";
  const inactiveDock = document.createElement("div");
  inactiveDock.dataset.testid = "paseo-watch-queue-dock";
  inactiveHost.append(inactiveDock);
  inactiveRoute.append(inactiveHost);
  document.body.append(inactiveRoute);
  await Promise.resolve();
  await frame();
  check(!inactiveHost.hasAttribute("data-paseo-watch-dock-path") && !inactiveDock.hasAttribute("data-paseo-watch-dock-path"),
    "inactive retained dock leaked data-paseo-watch-dock-path");
  inactiveRoute.remove();
  dockParent.append(dock);
  await Promise.resolve();
  await frame();
  check(otherHost.offsetWidth === 0 && !wrapper.hasAttribute("data-paseo-watch-dock-path"),
    "old dock path was not released");

  const dockHeader = document.querySelector('[data-testid="paseo-watch-dock-header"]');
  const refreshBtn = document.querySelector("#dock-refresh-btn");
  const controls = document.querySelector('[data-testid="desktop-window-controls"]');
  check(refreshBtn.getBoundingClientRect().right <= controls.getBoundingClientRect().left - 8,
    `dock header action overlapped window controls: ${refreshBtn.getBoundingClientRect().right} vs ${controls.getBoundingClientRect().left}`);
  check(splitEvents.some(e => e.splitActive && e.mode === "bot"), "split mode callback missing");

  // Verify the host drag region is untouched and Watch controls stay clickable.
  const appRegionOf = (el, pseudo = null) => {
    const cs = getComputedStyle(el, pseudo);
    return cs.getPropertyValue("-webkit-app-region") || cs.getPropertyValue("app-region") || cs.webkitAppRegion || "";
  };
  check(appRegionOf(bar) !== "drag", `unexpected bar drag region, got "${appRegionOf(bar)}"`);
  check(appRegionOf(dragLayer) === "drag" && appRegionOf(dragLayer.nextElementSibling) === "no-drag",
    "native drag and resize regions must stay intact");
  check(appRegionOf(dockHeader) !== "drag", `unexpected dockHeader drag region, got "${appRegionOf(dockHeader)}"`);
  check(appRegionOf(dockHeader, "::before") === "drag" &&
    parseFloat(getComputedStyle(dockHeader, "::before").right) >= controls.offsetWidth,
    "queue drag surface must stop before the window controls");
  check(appRegionOf(bar.querySelector("button")) === "no-drag", "menu button must be no-drag");
  check(appRegionOf(settingsBtn) === "no-drag", "settings button must be no-drag");
  check(appRegionOf(refreshBtn) === "no-drag", "dock refresh button must be no-drag");
  check(appRegionOf(controls) !== "no-drag", "host window controls must remain untouched");

  // Verify long unbroken JSON wraps inside Bot timeline without horizontal clipping.
  const longP = document.createElement("p");
  longP.textContent = '{"eventId":"evt_1234567890","workspace":"C:\\\\very\\\\long\\\\unbroken\\\\path\\\\without\\\\any\\\\spaces\\\\or\\\\breaks","payload":"' + "x".repeat(260) + '"}';
  mainPane.appendChild(longP);
  check(longP.scrollWidth <= mainPane.clientWidth + 1, `long unbroken JSON overflowed: ${longP.scrollWidth} > ${mainPane.clientWidth}`);
  longP.remove();

  // Verify card collapse styles inject cleanly without multi-frame height bounce.
  api.ensureWatchCardStyles();
  const collapseProbe = document.createElement("div");
  collapseProbe.setAttribute("data-testid", "pw-collapse-closed");
  collapseProbe.innerHTML = '<div data-testid="pw-collapse-inner">content</div>';
  document.body.appendChild(collapseProbe);
  check(getComputedStyle(collapseProbe).display === "none", "closed collapsible must hide immediately without residual height");
  check(!getComputedStyle(collapseProbe).transitionProperty.includes("grid-template-rows"), "collapsible must not run multi-frame grid-template-rows layout animation");
  collapseProbe.setAttribute("data-testid", "pw-collapse-open");
  check(getComputedStyle(collapseProbe).display !== "none" && getComputedStyle(collapseProbe).visibility === "visible", "open collapsible not visible");
  collapseProbe.remove();

  // Verify zero mutation/frame churn in split mode
  const mutations = [];
  const audit = new MutationObserver(rs => mutations.push(...rs));
  audit.observe(bar, { subtree: true, attributes: true, childList: true });
  audit.observe(dockHeader, { attributes: true });
  for (let i = 0; i < 4; i++) {
    tabs.update({ unreadCount: 3 });
    await frame();
  }
  check(mutations.length === 0 && frames.length === 0, "split header kept mutating");
  audit.disconnect();

  // Verify hide/show queue dock toggle in wide PC layout + localStorage persistence + window-control clearance
  const dockToggleBtn = bar.querySelector('[data-testid="paseo-watch-dock-toggle"]');
  const dockToggleBadge = bar.querySelector('[data-testid="paseo-watch-dock-toggle-badge"]');
  check(getComputedStyle(dockToggleBtn).display === "flex", "dock toggle button missing in wide mode");
  check(appRegionOf(dockToggleBtn) === "no-drag", "dock toggle button must be no-drag");
  dockToggleBtn.focus();
  check(getComputedStyle(dockToggleBtn).outlineStyle === "none", "dock toggle button had focus outline");
  const mainWidthSplit = mainPane.getBoundingClientRect().width;
  dockToggleBtn.click();
  await frame();
  check(api.isWebDockCollapsed(), "expected dock collapsed after toggle click");
  check(!api.isWebSplitMode(), "expected split inactive when dock hidden");
  check(document.documentElement.getAttribute("data-paseo-watch-wide") === "1", "wide attribute dropped when dock hidden");
  check(document.documentElement.getAttribute("data-paseo-watch-dock-hidden") === "1", "dock-hidden attribute missing");
  check(botHost.getBoundingClientRect().width === 0, "dock remained visible after hiding");
  check(appRegionOf(dockHeader, "::before") !== "drag" && dragLayer.offsetWidth === mainPane.offsetWidth,
    "collapsed dock must leave only the expanded host drag surface");
  check(mainPane.getBoundingClientRect().width > mainWidthSplit + 200,
    `mainPane did not expand when dock hidden: ${mainPane.getBoundingClientRect().width} vs ${mainWidthSplit}`);
  check(getComputedStyle(tablist).display === "none", "tabs should remain hidden in wide dock-hidden mode");
  check(getComputedStyle(dockToggleBadge).display !== "none" && dockToggleBadge.textContent === "3",
    "unread badge missing on collapsed dock toggle");
  check(settingsBtn.getBoundingClientRect().right <= controls.getBoundingClientRect().left - 8,
    `settings button overlapped window controls when dock hidden: ${settingsBtn.getBoundingClientRect().right} vs ${controls.getBoundingClientRect().left}`);
  check(explorerCloseClicks === 1, "hiding dock did not close expanded native explorer toggle");
  try { check(localStorage.getItem("paseo-watch:dock-collapsed") === "1", "dock collapsed pref not persisted"); } catch {}

  // Re-open dock cleanly
  nativeExplorerToggle.setAttribute("aria-expanded", "true");
  dockToggleBtn.click();
  await frame();
  check(!api.isWebDockCollapsed() && api.isWebSplitMode(), "dock did not reopen on second toggle click");
  check(Math.abs(botHost.getBoundingClientRect().width - 320) <= 1, "reopened dock did not restore host width");
  check(getComputedStyle(dockToggleBadge).display === "none", "unread badge lingered after reopening dock");

  // Change the outer usable area via the app sidebar, never the self-shrinking conversation column.
  const workspaceRow = shell.querySelector(".workspace-row");
  const appSidebar = shell.querySelector('[data-testid="desktop-sidebar"]');
  appSidebar.style.flex = "0 0 620px";
  appSidebar.style.width = "620px";
  window.dispatchEvent(new Event("resize"));
  await frame();
  check(!api.isWebSplitMode(), "split mode stayed active below 900px");
  check(document.documentElement.getAttribute("data-paseo-watch-split") === null, "split attribute lingered");
  check(document.documentElement.getAttribute("data-paseo-watch-wide") === null, "wide attribute lingered on narrow width");
  check(getComputedStyle(tablist).display === "flex", "tabs did not restore on narrow width");
  check(getComputedStyle(settingsBtn).display === "none", "split settings button lingered on narrow width");
  check(getComputedStyle(dockToggleBtn).display === "none", "dock toggle lingered on narrow width");
  check(botHost.getBoundingClientRect().width === 0, "explorer dock stayed visible on narrow width");

  // Narrow PC on Bot page: clicking left menu button must close any expanded explorer AND invoke the active screen's menu-button (never stale aria-hidden route).
  nativeExplorerToggle.setAttribute("aria-expanded", "true");
  bar.querySelector("button").click();
  check(activeMenuClicks === 1 && staleMenuClicks === 0,
    `narrow bot menu click failed: active=${activeMenuClicks}, stale=${staleMenuClicks}`);
  check(nativeExplorerToggle.getAttribute("aria-expanded") === "false",
    "narrow bot menu click did not close expanded explorer");

  // CompactWorkspaceHeader (no composer-dock-header, anchored by workspace-header-title) must stay visible on narrow Bot page.
  const headerWrap = mainPane.querySelector("div");
  headerWrap.innerHTML = '<div class="compact-ws-header"><div class="row"><button type="button" data-testid="menu-button" id="compact-bot-menu">M</button><span data-testid="workspace-header-title">观星台</span></div></div><div class="agent-tabs">Tab1</div>';
  let compactMenuClicks = 0;
  headerWrap.querySelector("#compact-bot-menu").addEventListener("click", () => { compactMenuClicks += 1; });
  tabs.update({ unreadCount: 2 });
  await frame();
  check(getComputedStyle(headerWrap.querySelector(".compact-ws-header")).display !== "none",
    "CompactWorkspaceHeader was hidden by bot agent-tabs CSS rule");
  bar.querySelector("button").click();
  check(compactMenuClicks === 1, "narrow CompactWorkspaceHeader menu button did not trigger");

  // Re-expand and navigate to /surface/watch-queue (standalone plugin screen has no explorer dock beside it) -> redirects seamlessly into split view.
  try { localStorage.removeItem("paseo-watch:dock-collapsed"); } catch {}
  staleRoute.remove();
  botHost.style.display = "none";
  otherHost.style.display = "none";
  appSidebar.style.flex = "0 0 240px";
  appSidebar.style.width = "240px";
  history.pushState({}, "", "/h/local/plugin/paseo-watch/surface/watch-queue");
  await frame();
  check(botSelectCount === 1, `expected wide queue redirect to call onSelectBot once, got ${botSelectCount}`);

  tabs.destroy();
}

test("mobile CompactHeader hides native chrome cleanly and styles full-width tabs at 390px", {
  skip: !chrome && "Set CHROME_BIN to a Chromium executable",
}, async t => {
  const src = await readFile(new URL("../client/web.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const html = `<!doctype html><meta charset=utf-8><style>
    *{box-sizing:border-box}html,body{margin:0;width:390px;max-width:390px;overflow-x:hidden;background:#121518}
    .mobile-compact-row{display:flex;flex-direction:row;align-items:center;justify-content:space-between;width:390px;height:48px;padding:0 10px;gap:8px}
    .title-group{display:flex;flex:1 1 auto;min-width:0;gap:6px;overflow:hidden}
    .actions{display:flex;flex:0 0 auto;gap:6px}
  </style><body><main></main><output></output><script>
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    const exports = {}, require = () => ({Platform:{OS:"web"}});
    ${outputText}
    (${exerciseMobileTabs})(exports).then(() => document.querySelector("output").textContent = "passed",
      error => document.querySelector("output").textContent = error.stack);
    </script>`;
  const server = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const profile = await createSafeProfileDir("paseo-mobile-tabs-test-");
  t.after(() => removeSafeProfileDir(profile));
  const url = `http://127.0.0.1:${server.address().port}/h/local/workspace/bot`;
  const browser = promisify(execFile)(chrome, [
    "--headless", "--disable-gpu", "--disable-extensions", "--no-first-run", "--disable-background-networking",
    `--user-data-dir=${profile}`, "--window-size=390,844", "--dump-dom", url,
  ], { timeout: 15000, windowsHide: true, maxBuffer: 2 ** 20 });
  const { stdout } = await browser;
  assert.equal(stdout.match(/<output>([\s\S]*?)<\/output>/)?.[1], "passed");
});

test("wide desktop activates side-by-side split, hides tabs, keeps settings reachable, and collapses cleanly when narrowed", {
  skip: !chrome && "Set CHROME_BIN to a Chromium executable",
}, async t => {
  const src = await readFile(new URL("../client/web.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const html = `<!doctype html><meta charset=utf-8><style>
    *{box-sizing:border-box}html,body{margin:0;width:1440px;height:900px;background:#121518;color:#edf0f5}
    .app-shell{display:flex;width:1440px;height:900px}
    .row{display:flex;height:40px;align-items:center;padding:0 12px}
  </style><body><main></main><output></output><script>
    const exports = {}, require = () => ({Platform:{OS:"web"}});
    ${outputText}
    (${exerciseWideSplit})(exports).then(() => document.querySelector("output").textContent = "passed",
      error => document.querySelector("output").textContent = error.stack);
    </script>`;
  const server = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const profile = await createSafeProfileDir("paseo-split-tabs-test-");
  t.after(() => removeSafeProfileDir(profile));
  const url = `http://127.0.0.1:${server.address().port}/h/local/workspace/bot`;
  const browser = promisify(execFile)(chrome, [
    "--headless", "--disable-gpu", "--disable-extensions", "--no-first-run", "--disable-background-networking",
    `--user-data-dir=${profile}`, "--window-size=1440,900", "--dump-dom", url,
  ], { timeout: 15000, windowsHide: true, maxBuffer: 2 ** 20 });
  const { stdout } = await browser;
  assert.equal(stdout.match(/<output>([\s\S]*?)<\/output>/)?.[1], "passed");
});

async function exerciseNonMaximizedWindowsControls(api) {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  let frames = [];
  window.requestAnimationFrame = (fn) => frames.push(fn);
  const frame = async () => {
    const pending = frames;
    frames = [];
    pending.forEach(fn => fn());
    await Promise.resolve();
  };
  try { localStorage.removeItem("paseo-watch:dock-collapsed"); } catch {}

  const setViewportWidth = (w) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: w });
    document.documentElement.style.width = `${w}px`;
    document.body.style.width = `${w}px`;
    document.querySelector(".app-shell").style.width = `${w}px`;
    const controls = document.querySelector('[data-testid="desktop-window-controls"]');
    controls.style.left = `${w - 138}px`;
  };

  // Mirror current Paseo desktop DOM: left sidebar uses left-sidebar-resize-handle (no desktop-sidebar testID),
  // retained hidden workspace has an inactive paseo-watch-dock-header BEFORE the active one,
  // and AdaptiveWorkspaceChrome swaps ScreenHeader -> CompactWorkspaceHeader when center column < 500px.
  const stale = document.createElement("div");
  stale.setAttribute("aria-hidden", "true");
  stale.style.display = "none";
  stale.innerHTML =
    '<div data-testid="paseo-watch-dock-header"><span>stale</span><div data-testid="paseo-watch-dock-actions"><button type="button">S</button></div></div>';
  document.body.prepend(stale);

  const shell = document.createElement("div");
  shell.className = "app-shell";
  shell.innerHTML =
    '<div id="agent-list-gesture-host-desktop" style="position:relative;flex:0 0 260px;width:260px;height:100%;display:flex;flex-direction:column">' +
      '<div class="real-left-sidebar" style="position:relative;flex:1;width:260px;height:100%;display:flex;flex-direction:column">' +
        '<div data-testid="sidebar-nav-scroll" style="height:120px">Nav</div>' +
        '<div style="flex:1"></div>' +
        '<div data-testid="sidebar-footer" style="height:40px">Footer</div>' +
        '<div data-testid="left-sidebar-resize-handle" style="position:absolute;top:0;right:0;bottom:0;width:6px"></div>' +
      '</div>' +
    '</div>' +
    '<div class="workspace-row" style="display:flex;flex:1 1 0%;min-width:0;height:100%">' +
      '<div data-testid="workspace-pane-main" style="flex:1 1 0%;min-width:0;display:flex;flex-direction:column">' +
        '<div id="center-header-slot"></div>' +
      '</div>' +
      '<div id="file-explorer-gesture-host-bot" style="flex-shrink:0;width:360px;min-width:0;height:100%;display:flex">' +
        '<div data-testid="workspace-explorer-sidebar" style="flex:1;min-width:0;display:flex;flex-direction:column">' +
          '<div class="native-explorer-tabs" style="height:36px">Changes | Files</div>' +
          '<div data-testid="paseo-watch-queue-dock" style="display:flex;flex-direction:column;flex:1;min-width:0">' +
            '<div data-testid="paseo-watch-dock-header" style="height:40px;display:flex;align-items:center;justify-content:space-between;padding:0 12px;gap:8px">' +
              '<span style="flex:1;min-width:0;white-space:nowrap;overflow:hidden">待关注 5</span>' +
              '<div data-testid="paseo-watch-dock-actions" style="display:flex;gap:4px;flex-shrink:0">' +
                '<button type="button" style="width:28px;height:28px">1</button>' +
                '<button type="button" style="width:28px;height:28px">2</button>' +
                '<button type="button" style="width:28px;height:28px">3</button>' +
                '<button type="button" id="last-dock-btn" style="width:28px;height:28px">4</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>' +
    '<div data-testid="desktop-window-controls" style="position:fixed;top:0;left:1062px;width:138px;height:35px"></div>';
  document.body.prepend(shell);

  const headerSlot = shell.querySelector("#center-header-slot");
  const mountCompactCenterHeader = () => {
    // Mirrors Paseo's real Windows CompactHeader (module 4167): WindowChromeSafeArea -> S.root (paddingTop:8, paddingHorizontal:12) -> S.row (height:56, no bottom border).
    headerSlot.innerHTML =
      '<div class="compact-ws-shell" style="display:flex;flex-direction:column">' +
        '<div class="compact-ws-root" style="display:flex;flex-direction:column;padding:8px 12px 0 12px">' +
          '<div class="compact-ws-row" style="display:flex;flex-direction:row;align-items:center;height:56px;gap:8px">' +
            '<div style="display:flex;flex-direction:row"><button type="button" data-testid="menu-button">M</button></div>' +
            '<div style="flex:1;min-width:0"><span data-testid="workspace-header-title">观星台</span></div>' +
          '</div>' +
        '</div>' +
      '</div>';
  };
  const mountFullScreenHeader = () => {
    headerSlot.innerHTML =
      '<header data-testid="composer-dock-header"><div class="row" style="display:flex;flex-direction:row;align-items:center;height:36px;padding:0 12px;border-bottom:1px solid #2e353f"><button type="button" data-testid="menu-button">M</button><span data-testid="workspace-header-title">观星台</span></div></header>';
  };

  // Case 1: Non-maximized 1200px window with 260px real sidebar -> split active (940 >= 900),
  // center column < 500px so AdaptiveWorkspaceChrome switches to CompactWorkspaceHeader (no composer-dock-header!).
  setViewportWidth(1200);
  mountCompactCenterHeader();
  const tabs = api.mountWebTopTabs({ serverId: "local", hostLabel: "win-pc", supportsSplit: true, onSelectBot() {}, onSelectQueue() {}, onOpenSettings() {} });
  tabs.update({ botWorkspaceId: "bot", unreadCount: 5 });
  await frame();

  const controls = shell.querySelector('[data-testid="desktop-window-controls"]');
  const lastDockBtn = shell.querySelector("#last-dock-btn");
  const dockHeader = shell.querySelector('[data-testid="paseo-watch-dock-header"]');
  const mainPane = shell.querySelector('[data-testid="workspace-pane-main"]');
  const bar = document.querySelector("#paseo-watch-web-top-tabs");
  check(window.__paseoWatchSharedTabs.revision >= 17, "expected shared manager revision >= 17");
  check(api.isWebSplitMode(), "expected split active at 1200px - 260px sidebar = 940px");
  check(bar && headerSlot.contains(bar), "top bar failed to mount into narrowed desktop CompactWorkspaceHeader");
  const gapNonMax = Math.round(controls.getBoundingClientRect().left - lastDockBtn.getBoundingClientRect().right);
  check(gapNonMax >= 10, `non-maximized dock buttons overlapped window controls: gap=${gapNonMax}`);

  // Preserve CompactHeader's 8px safe area and 56px row. Only the plugin dock follows it.
  const compactShell = headerSlot.querySelector(".compact-ws-shell");
  const compactRoot = headerSlot.querySelector(".compact-ws-root");
  const compactRow = headerSlot.querySelector(".compact-ws-row");
  const leftRectNonMax = compactShell.getBoundingClientRect();
  const dockRectNonMax = dockHeader.getBoundingClientRect();
  const paneRectNonMax = mainPane.getBoundingClientRect();
  check(Math.round(leftRectNonMax.top) === 0 && Math.round(dockRectNonMax.top) === 0,
    `top edge misaligned in non-maximized compact split: left=${leftRectNonMax.top}, right=${dockRectNonMax.top}`);
  check(Math.round(leftRectNonMax.bottom) === 64 && Math.round(dockRectNonMax.bottom) === 64,
    `bottom divider misaligned in non-maximized compact split: left=${leftRectNonMax.bottom}, right=${dockRectNonMax.bottom}`);
  check(Math.round(leftRectNonMax.left) === Math.round(paneRectNonMax.left) && Math.round(leftRectNonMax.right) === Math.round(paneRectNonMax.right),
    `compact desktop header left/right floating gap detected: header=${leftRectNonMax.left}..${leftRectNonMax.right} vs pane=${paneRectNonMax.left}..${paneRectNonMax.right}`);
  check(getComputedStyle(compactShell).borderBottomWidth === "0px" && getComputedStyle(compactRoot).padding === "8px 12px 0px",
    "plugin changed the host's border or safe-area padding");
  check(!headerSlot.querySelector("[data-paseo-watch-compact-root],[data-paseo-watch-compact-shell]"),
    "plugin marked a compact header ancestor");
  check(compactRow.getBoundingClientRect().height === 56 && bar.getBoundingClientRect().left === paneRectNonMax.left + 12,
    "plugin changed the compact header height or horizontal inset");
  const midY = el => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2;
  check(Math.abs(midY(bar.querySelector('[data-testid="paseo-watch-split-settings"]')) - midY(lastDockBtn)) <= 0.5,
    "compact split actions are not centered on the same line");

  // Case 1b: Non-maximized 960px window with left sidebar COLLAPSED (≡ visible) -> split active (960 >= 900) with narrowed center CompactHeader.
  const leftSidebar = shell.querySelector("#agent-list-gesture-host-desktop");
  leftSidebar.style.display = "none";
  setViewportWidth(960);
  window.dispatchEvent(new Event("resize"));
  await frame();
  check(api.isWebSplitMode(), "expected split active at 960px when left sidebar collapsed");
  const leftRectCollapsed = headerSlot.querySelector(".compact-ws-shell").getBoundingClientRect();
  const dockRectCollapsed = dockHeader.getBoundingClientRect();
  check(Math.round(leftRectCollapsed.top) === Math.round(dockRectCollapsed.top) && Math.round(leftRectCollapsed.bottom) === Math.round(dockRectCollapsed.bottom) && Math.round(dockRectCollapsed.height) === 64,
    `collapsed-sidebar non-maximized headers misaligned: left=${leftRectCollapsed.top}..${leftRectCollapsed.bottom}, right=${dockRectCollapsed.top}..${dockRectCollapsed.bottom}`);
  const gapCollapsed = Math.round(controls.getBoundingClientRect().left - lastDockBtn.getBoundingClientRect().right);
  check(gapCollapsed >= 10, `collapsed-sidebar dock buttons overlapped window controls: gap=${gapCollapsed}`);
  leftSidebar.style.display = "flex";
  setViewportWidth(1200);
  window.dispatchEvent(new Event("resize"));
  await frame();

  // Case 2: Even if center header is temporarily detached/missing, dock buttons MUST still clear window controls.
  headerSlot.innerHTML = "";
  await Promise.resolve();
  await frame();
  const gapNoHeader = Math.round(controls.getBoundingClientRect().left - lastDockBtn.getBoundingClientRect().right);
  check(gapNoHeader >= 10, `dock buttons lost window-control clearance when center header detached: gap=${gapNoHeader}`);

  // Case 3: Non-maximized medium window (1080px - 260px sidebar = 820px < 900px) -> accurately exits split mode
  // and top bar clears window controls cleanly.
  setViewportWidth(1080);
  mountFullScreenHeader();
  window.dispatchEvent(new Event("resize"));
  await frame();
  check(!api.isWebSplitMode(), "expected split inactive at 1080px with 260px real sidebar (820px < 900px)");
  const gapSingle = Math.round(controls.getBoundingClientRect().left - bar.getBoundingClientRect().right);
  check(gapSingle >= 10, `single-column non-maximized top bar overlapped window controls: gap=${gapSingle}`);

  // Case 4: Maximized window (1920px, ScreenHeader) -> split active, >= 10px clearance, and exact 36px left/right alignment.
  setViewportWidth(1920);
  mountFullScreenHeader();
  window.dispatchEvent(new Event("resize"));
  await frame();
  check(api.isWebSplitMode(), "expected split active at maximized 1920px");
  const gapMax = Math.round(controls.getBoundingClientRect().left - lastDockBtn.getBoundingClientRect().right);
  check(gapMax >= 10, `maximized dock buttons overlapped window controls: gap=${gapMax}`);
  const leftRectMax = headerSlot.querySelector('[data-testid="composer-dock-header"] .row').getBoundingClientRect();
  const dockRectMax = dockHeader.getBoundingClientRect();
  check(Math.round(leftRectMax.top) === 0 && Math.round(dockRectMax.top) === 0 && Math.round(leftRectMax.bottom) === 36 && Math.round(dockRectMax.bottom) === 36,
    `maximized headers misaligned: left=${leftRectMax.top}..${leftRectMax.bottom}, right=${dockRectMax.top}..${dockRectMax.bottom}`);

  // Case 5: Restore from maximized back to non-maximized 1240px with CompactWorkspaceHeader -> stays clear.
  setViewportWidth(1240);
  mountCompactCenterHeader();
  window.dispatchEvent(new Event("resize"));
  await frame();
  check(api.isWebSplitMode(), "expected split active at restored 1240px (980px >= 900px)");
  const gapRestored = Math.round(controls.getBoundingClientRect().left - lastDockBtn.getBoundingClientRect().right);
  check(gapRestored >= 10, `restored non-maximized dock buttons overlapped window controls: gap=${gapRestored}`);

  // Case 6: Fullscreen (controls hidden) -> padding-right returns to 12px with zero blank gap.
  controls.style.display = "none";
  await Promise.resolve();
  await frame();
  check(
    getComputedStyle(document.documentElement).getPropertyValue("--pw-dock-padding-right").trim() === "12px",
    "dock padding-right did not reset to 12px when window controls hidden",
  );

  tabs.destroy();
}

test("non-maximized and maximized Windows desktop windows keep dock actions clear of native window controls", {
  skip: !chrome && "Set CHROME_BIN to a Chromium executable",
}, async t => {
  const src = await readFile(new URL("../client/web.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const html = `<!doctype html><meta charset=utf-8><style>
    *{box-sizing:border-box}html,body{margin:0;height:800px;background:#121518;color:#edf0f5}
    .app-shell{display:flex;height:800px}
  </style><body><main></main><output></output><script>
    const exports = {}, require = () => ({Platform:{OS:"web"}});
    ${outputText}
    (${exerciseNonMaximizedWindowsControls})(exports).then(() => document.querySelector("output").textContent = "passed",
      error => document.querySelector("output").textContent = error.stack);
    </script>`;
  const server = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const profile = await createSafeProfileDir("paseo-nonmax-tabs-test-");
  t.after(() => removeSafeProfileDir(profile));
  const url = `http://127.0.0.1:${server.address().port}/h/local/workspace/bot`;
  const browser = promisify(execFile)(chrome, [
    "--headless", "--disable-gpu", "--disable-extensions", "--no-first-run", "--disable-background-networking",
    `--user-data-dir=${profile}`, "--window-size=1920,800", "--dump-dom", url,
  ], { timeout: 15000, windowsHide: true, maxBuffer: 2 ** 20 });
  const { stdout } = await browser;
  assert.equal(stdout.match(/<output>([\s\S]*?)<\/output>/)?.[1], "passed");
});

test("macOS native layout fills inner explorer sidebar, hides duplicate explorer toggle, hides native agent tab strip and hides redundant hamburger when desktop sidebar is expanded", {
  skip: !chrome && "Set CHROME_BIN to a Chromium executable",
}, async t => {
  const src = await readFile(new URL("../client/web.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  async function exerciseMacLayout(api) {
    const check = (ok, msg) => { if (!ok) throw new Error(msg); };
    let frames = [];
    window.requestAnimationFrame = fn => frames.push(fn);
    const frame = async () => {
      const pending = frames; frames = [];
      pending.forEach(fn => fn());
      await Promise.resolve();
    };
    document.querySelector("main").innerHTML =
      '<div class="shell" style="display:flex;width:1440px;height:860px">' +
        '<aside data-testid="desktop-sidebar" style="flex:0 0 260px;height:860px;background:#181c20">Sidebar</aside>' +
        '<div style="flex:1 1 0%;min-width:0;display:flex;height:860px">' +
          '<div data-testid="workspace-pane-main" style="flex:1 1 0%;min-width:0;display:flex;flex-direction:column;height:860px">' +
            '<header data-testid="composer-dock-header" style="display:flex;flex-direction:column">' +
              '<div class="row" style="display:flex;flex-direction:row;align-items:center;height:36px;padding:0 12px">' +
                '<span data-testid="workspace-header-title">观星台</span>' +
              '</div>' +
              '<div class="native-header-tab-strip" style="display:flex;flex-direction:row;align-items:center;height:32px">' +
                '<button role="tab">观星 Bot</button><button role="tab">MacBook Pro</button><button aria-label="New agent">+</button>' +
              '</div>' +
            '</header>' +
            '<div class="native-standalone-tab-strip" role="tablist" style="display:flex;flex-direction:row;align-items:center;height:34px">' +
              '<button role="tab">观星 Bot</button><button role="tab">子对话</button><button>+</button>' +
            '</div>' +
            '<div data-testid="agent-chat-scroll" style="flex:1;min-height:200px"><div data-message-id="m1">聊天内容</div></div>' +
            '<div data-testid="message-input-root" style="height:80px"><textarea>draft</textarea></div>' +
          '</div>' +
          // Exact 10-layer Paseo 0.21.0 macOS right dock DOM tree with inline ResizableDockFrame width: 320px and 1px ResizeHandle
          '<aside id="file-explorer-gesture-host-mac" style="flex-shrink:0;min-height:0;height:860px;background:#121518">' +
            '<div class="mobile-panel-overlay-1" style="flex:1;min-height:0;overflow:hidden;display:flex;flex-direction:column">' +
              '<div class="mobile-panel-overlay-2" style="flex:1;min-height:0;overflow:hidden;display:flex;flex-direction:column">' +
                '<div class="resizable-dock-frame" data-testid="resizable-dock-frame" style="position:relative;flex:1;min-height:0;width:320px;display:flex;flex-direction:column">' +
                  '<div class="frame-content" style="flex:1;min-height:0;display:flex;flex-direction:column">' +
                    '<div class="explorer-frame-content" style="flex:1;min-height:0;display:flex;flex-direction:row;position:relative">' +
                      '<div class="resize-handle-wrap" style="position:absolute;left:0;top:0;bottom:0;width:1px">' +
                        '<div data-testid="workspace-explorer-sidebar-resize-handle" style="width:1px;height:100%"></div>' +
                      '</div>' +
                      '<div class="retained-panel-outer" style="flex:1;min-height:0;display:flex;flex-direction:column">' +
                        '<div data-testid="workspace-explorer-sidebar" style="flex:1;min-height:0;display:flex;flex-direction:column">' +
                          '<div class="native-explorer-tab-rail" style="height:32px">Files | Changes</div>' +
                          '<div class="explorer-content" style="flex:1;min-height:0;display:flex;flex-direction:column">' +
                            '<div class="retained-panel-inner" style="flex:1;min-height:0;display:flex;flex-direction:column">' +
                              '<div data-testid="plugin-panel-safe-area" style="flex:1;min-height:0;display:flex;flex-direction:column">' +
                                '<div data-testid="paseo-watch-queue-dock" style="position:relative;flex:1;min-width:0;display:flex;flex-direction:column">' +
                                  '<div data-testid="paseo-watch-dock-header" style="height:36px;display:flex;align-items:center;justify-content:space-between"><span>待关注</span></div>' +
                                '</div>' +
                              '</div>' +
                            '</div>' +
                          '</div>' +
                        '</div>' +
                      '</div>' +
                    '</div>' +
                  '</div>' +
                '</div>' +
              '</div>' +
            '</div>' +
          '</aside>' +
        '</div>' +
      '</div>' +
      '<button type="button" data-testid="workspace-explorer-toggle" aria-expanded="true" style="position:fixed;top:5px;right:10px;width:26px;height:26px">◨</button>';

    const tabs = api.mountWebTopTabs({ serverId: "local", hostLabel: "MacBook Pro", supportsSplit: true, onSelectBot() {}, onSelectQueue() {} });
    tabs.update({ botWorkspaceId: "bot", unreadCount: 1 });
    await frame();
    await frame();

    const hostEl = document.querySelector("#file-explorer-gesture-host-mac");
    const dockFrameEl = document.querySelector('[data-testid="resizable-dock-frame"]');
    const resizeHandleEl = document.querySelector('[data-testid="workspace-explorer-sidebar-resize-handle"]');
    const sidebarEl = document.querySelector('[data-testid="workspace-explorer-sidebar"]');
    const queueDockEl = document.querySelector('[data-testid="paseo-watch-queue-dock"]');
    const dockHeader = document.querySelector('[data-testid="paseo-watch-dock-header"]');
    const nativeTabRail = document.querySelector(".native-explorer-tab-rail");
    const macToggle = document.querySelector('[data-testid="workspace-explorer-toggle"]');
    const headerTabStrip = document.querySelector(".native-header-tab-strip");
    const standaloneTabStrip = document.querySelector(".native-standalone-tab-strip");
    const chatScroll = document.querySelector('[data-testid="agent-chat-scroll"]');
    const composerRoot = document.querySelector('[data-testid="message-input-root"]');
    const bar = document.getElementById("paseo-watch-web-top-tabs");
    const menuBtn = bar.querySelector("button");

    const assertDockWidth = (expectedWidth, stageLabel) => {
      const hostRect = hostEl.getBoundingClientRect();
      const dockFrameRect = dockFrameEl.getBoundingClientRect();
      const innerRect = sidebarEl.getBoundingClientRect();
      const queueDockRect = queueDockEl.getBoundingClientRect();
      const dockHeaderRect = dockHeader.getBoundingClientRect();
      const handleRect = resizeHandleEl.getBoundingClientRect();
      check(Math.abs(hostRect.width - expectedWidth) <= 0.5, `${stageLabel}: gestureHost width locked or mismatched (expected=${expectedWidth}, got=${hostRect.width})`);
      check(Math.abs(dockFrameRect.width - expectedWidth) <= 0.5, `${stageLabel}: ResizableDockFrame width locked or mismatched (expected=${expectedWidth}, got=${dockFrameRect.width})`);
      check(Math.abs(innerRect.width - expectedWidth) <= 0.5, `${stageLabel}: workspace-explorer-sidebar width mismatched (expected=${expectedWidth}, got=${innerRect.width})`);
      check(Math.abs(queueDockRect.width - expectedWidth) <= 0.5 && Math.abs(hostRect.right - queueDockRect.right) <= 0.5, `${stageLabel}: paseo-watch-queue-dock right gap detected (host=${hostRect.left}..${hostRect.right}, dock=${queueDockRect.left}..${queueDockRect.right})`);
      check(Math.abs(hostRect.right - dockHeaderRect.right) <= 0.5, `${stageLabel}: dock header did not reach right edge (hostRight=${hostRect.right}, dockRight=${dockHeaderRect.right})`);
      check(Math.abs(handleRect.width - 1) <= 0.2, `${stageLabel}: ResizeHandle width altered (${handleRect.width})`);
    };

    // 1. Default 320px -> 2. Drag wider to 500px -> 3. Drag narrower to 280px (never locked, always 0px right gap)
    assertDockWidth(320, "default-320px");
    dockFrameEl.style.width = "500px";
    await frame();
    assertDockWidth(500, "dragged-500px");
    dockFrameEl.style.width = "280px";
    await frame();
    assertDockWidth(280, "dragged-280px");
    dockFrameEl.style.width = "320px";
    await frame();
    check(getComputedStyle(nativeTabRail).display === "none", "native explorer tab rail must stay hidden");
    check(getComputedStyle(macToggle).display === "none", "duplicate macOS workspace-explorer-toggle must hide in wide mode");
    check(getComputedStyle(headerTabStrip).display === "none", "native agent tab strip inside composer-dock-header must hide");
    check(getComputedStyle(standaloneTabStrip).display === "none", "standalone native agent tab strip below header must hide");
    check(getComputedStyle(chatScroll).display !== "none" && getComputedStyle(composerRoot).display !== "none", "chat stream or composer was mistakenly hidden");
    check(getComputedStyle(menuBtn).display === "none", "hamburger menu button must hide when desktop sidebar is expanded");

    // Re-render pass must keep standalone tab strip hidden (no flicker/unhide oscillation)
    window.__paseoWatchSharedTabs.render();
    await frame();
    check(getComputedStyle(standaloneTabStrip).display === "none", "standalone tab strip unhid on subsequent render");

    // Collapse left desktop sidebar -> hamburger menu button must immediately reappear
    document.querySelector('[data-testid="desktop-sidebar"]').style.display = "none";
    window.dispatchEvent(new Event("resize"));
    await frame();
    check(getComputedStyle(menuBtn).display !== "none", "hamburger menu button must reappear when desktop sidebar collapses");

    tabs.destroy();
  }
  const html = `<!doctype html><meta charset=utf-8><style>*{box-sizing:border-box}html,body{margin:0;height:860px;background:#121518;color:#edf0f5}</style><body><main></main><output></output><script>
    const exports = {}, require = () => ({Platform:{OS:"web"}});
    ${outputText}
    (${exerciseMacLayout})(exports).then(() => document.querySelector("output").textContent = "passed",
      error => document.querySelector("output").textContent = error.stack);
  </script></body>`;
  const server = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const profile = await createSafeProfileDir("paseo-mac-layout-test-");
  t.after(() => removeSafeProfileDir(profile));
  const url = `http://127.0.0.1:${server.address().port}/h/local/workspace/bot`;
  const browser = promisify(execFile)(chrome, [
    "--headless", "--disable-gpu", "--disable-extensions", "--no-first-run", "--disable-background-networking",
    `--user-data-dir=${profile}`, "--window-size=1440,860", "--dump-dom", url,
  ], { timeout: 15000, windowsHide: true, maxBuffer: 2 ** 20 });
  const { stdout } = await browser;
  assert.equal(stdout.match(/<output>([\s\S]*?)<\/output>/)?.[1], "passed");
});

test("cross-host navigation uses the registered host action and never rewrites a private path", async () => {
  const src = await readFile(new URL("../client/web.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const exports = {}, calls = [], location = { href: "/untouched" };
  const window = { location, __paseoWatchSharedTabs: { entries: new Map([[1, { serverId: "host/with space", onSelectBot: () => calls.push("bot") }]]) } };
  runInNewContext(outputText, { exports, window, require: () => ({ Platform: { OS: "web" } }) });
  await exports.navigateWatchHostSurface("host/with space", "watchtower");
  assert.deepEqual(calls, ["bot"]);
  await assert.rejects(exports.navigateWatchHostSurface("remote", "watch-queue"), /请先在 Paseo 切换到该主机/);
  assert.equal(location.href, "/untouched");
});

test("single-column desktop tab switch (workspace <-> watch-queue) hides Paseo PluginSurface host/close controls, keeps identical topbar geometry, preserves drag surface, and renders EXAMPLEHOST untruncated", {
  skip: !chrome && "Set CHROME_BIN to a Chromium executable",
}, async t => {
  const src = await readFile(new URL("../client/web.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  async function exerciseUnifiedSingleColumnTabs(api) {
    const check = (ok, message) => { if (!ok) throw new Error(message); };
    let frames = [];
    window.requestAnimationFrame = (fn) => frames.push(fn);
    const frame = async () => {
      const pending = frames;
      frames = [];
      pending.forEach(fn => fn());
      await Promise.resolve();
    };

    const shell = document.createElement("div");
    shell.style.cssText = "display:flex;width:860px;height:720px";
    shell.innerHTML =
      '<div id="agent-list-gesture-host-desktop" style="position:relative;flex:0 0 230px;width:230px;height:100%;display:flex;flex-direction:column">' +
        '<div data-testid="sidebar-nav-scroll" style="height:120px">Nav</div>' +
        '<div data-testid="sidebar-footer" style="height:40px">Footer</div>' +
        '<div data-testid="left-sidebar-resize-handle" style="position:absolute;top:0;right:0;bottom:0;width:6px"></div>' +
      '</div>' +
      '<div data-testid="workspace-pane-main" style="flex:1 1 0%;min-width:0;display:flex;flex-direction:column">' +
        '<div id="header-host"></div>' +
      '</div>' +
      '<div data-testid="desktop-window-controls" style="position:fixed;top:0;right:0;width:138px;height:36px"></div>';
    document.body.prepend(shell);
    const headerHost = shell.querySelector("#header-host");

    const mountWorkspaceHeader = () => {
      headerHost.innerHTML =
        '<header data-testid="composer-dock-header"><div style="position:relative">' +
          '<div data-window-drag-region style="position:absolute;inset:0;-webkit-app-region:drag"></div>' +
          '<div style="position:absolute;top:0;width:100%;height:4px;-webkit-app-region:no-drag"></div>' +
          '<div class="row" style="display:flex;flex-direction:row;align-items:center;justify-content:space-between;height:36px;padding:0 12px">' +
            '<div class="left" style="display:flex;align-items:center;gap:8px;flex:1;min-width:0"><button type="button" data-testid="menu-button">M</button><span data-testid="workspace-header-title">观星台</span></div>' +
            '<div class="right" style="display:flex;align-items:center;gap:8px"><button type="button" data-testid="workspace-explorer-toggle">E</button></div>' +
          '</div>' +
        '</div></header>';
    };

    const mountPluginSurfaceQueueHeader = (withImmediateHostPicker = true) => {
      headerHost.innerHTML =
        '<header data-testid="composer-dock-header"><div style="position:relative">' +
          '<div data-window-drag-region style="position:absolute;inset:0;-webkit-app-region:drag"></div>' +
          '<div style="position:absolute;top:0;width:100%;height:4px;-webkit-app-region:no-drag"></div>' +
          '<div class="row" style="display:flex;flex-direction:row;align-items:center;justify-content:space-between;height:36px;padding:0 12px">' +
            '<div class="left" style="display:flex;align-items:center;gap:8px;flex:1;min-width:0"><button type="button" data-testid="menu-button">M</button><span data-testid="plugin-surface-title">待关注</span></div>' +
            '<div class="right" style="display:flex;align-items:center;gap:8px;flex-shrink:0">' +
              (withImmediateHostPicker ? '<button type="button" data-testid="plugin-host-filter-trigger">EXAMPLEHOST</button>' : '') +
              '<button type="button" data-testid="plugin-surface-close" aria-label="Close plugin">×</button>' +
            '</div>' +
          '</div>' +
        '</div></header>';
    };

    mountWorkspaceHeader();
    let activeProjectKey = null;
    const tabs = api.mountWebTopTabs({
      serverId: "local",
      hostLabel: "EXAMPLEHOST",
      supportsSplit: true,
      onSelectBot() {
        history.pushState({}, "", "/h/local/workspace/bot");
        mountWorkspaceHeader();
        window.dispatchEvent(new Event("paseo-watch-nav"));
      },
      onSelectQueue() {
        history.pushState({}, "", "/h/local/plugin/paseo-watch/surface/watch-queue");
        mountPluginSurfaceQueueHeader(true);
        window.dispatchEvent(new Event("paseo-watch-nav"));
      },
      onSelectProject(k) {
        activeProjectKey = k;
        tabs.update({ activeProjectKey });
      },
      onOpenSettings() {},
    });
    tabs.update({
      botWorkspaceId: "bot",
      unreadCount: 3,
      knownHosts: [
        { serverId: "local", hostLabel: "EXAMPLEHOST" },
        { serverId: "work", hostLabel: "WORK" },
        { serverId: "mac", hostLabel: "Mac" },
      ],
      projects: [
        { projectKey: JSON.stringify([null, "wks_pw"]), workspaceName: "paseo-watch", workspaceId: "wks_pw", lastActivityAt: "2026-12-15T10:00:00.000Z", pendingCount: 2, openDecisions: 0 },
      ],
    });
    await frame();

    const measure = () => {
      const bar = document.getElementById("paseo-watch-web-top-tabs");
      const tablist = bar.querySelector('[role="tablist"]');
      const projWrap = bar.querySelector('[data-testid="paseo-watch-project-wrap"]');
      const hostBtn = bar.querySelector('[aria-haspopup="menu"]');
      const hostLabel = hostBtn.querySelector('[data-pw-host-label="1"]');
      const dragLayer = headerHost.querySelector("[data-window-drag-region]");
      const resizeStrip = dragLayer?.nextElementSibling;
      return {
        bar: bar.getBoundingClientRect().toJSON(),
        tablist: tablist.getBoundingClientRect().toJSON(),
        projWrap: projWrap.getBoundingClientRect().toJSON(),
        projVisible: getComputedStyle(projWrap).display !== "none" && !projWrap.hasAttribute("hidden"),
        hostBtn: hostBtn.getBoundingClientRect().toJSON(),
        hostTruncated: hostLabel.scrollWidth > hostLabel.clientWidth + 1,
        dragRegion: dragLayer ? getComputedStyle(dragLayer).getPropertyValue("-webkit-app-region") : "",
        dragH: dragLayer?.offsetHeight ?? 0,
        resizeH: resizeStrip?.offsetHeight ?? 0,
      };
    };

    const botMetrics = measure();
    check(botMetrics.projVisible, "project filter must be visible on 星台对话");
    check(!botMetrics.hostTruncated, "EXAMPLEHOST must not truncate on 星台对话 at 860px window");
    check(botMetrics.dragRegion === "drag" && botMetrics.dragH === 36 && botMetrics.resizeH === 4, "drag surface broken on 星台对话");

    // Switch to 待关注 -> PluginSurface right cluster (plugin-host-filter-trigger + plugin-surface-close) must hide,
    // project filter must stay visible, and every control box must match 星台对话 to 0px.
    document.querySelector('#paseo-watch-web-top-tabs [aria-label="切换到待关注队列"]').click();
    await frame();

    const leakedHost = headerHost.querySelector('[data-testid="plugin-host-filter-trigger"]');
    const leakedClose = headerHost.querySelector('[data-testid="plugin-surface-close"]');
    check(leakedHost && leakedHost.getBoundingClientRect().width === 0, "Paseo plugin-host-filter-trigger leaked on 待关注");
    check(leakedClose && leakedClose.getBoundingClientRect().width === 0, "Paseo plugin-surface-close leaked on 待关注");

    const queueMetrics = measure();
    check(queueMetrics.projVisible, "project filter disappeared on 待关注");
    check(!queueMetrics.hostTruncated, "EXAMPLEHOST truncated on 待关注");
    check(queueMetrics.dragRegion === "drag" && queueMetrics.dragH === 36 && queueMetrics.resizeH === 4, "drag surface broken on 待关注");
    for (const key of ["bar", "tablist", "projWrap", "hostBtn"]) {
      check(
        Math.abs(botMetrics[key].left - queueMetrics[key].left) <= 0.5 &&
        Math.abs(botMetrics[key].width - queueMetrics[key].width) <= 0.5,
        `${key} shifted between 星台对话 and 待关注: ${JSON.stringify(botMetrics[key])} vs ${JSON.stringify(queueMetrics[key])}`,
      );
    }

    // Selecting a project while on 待关注 keeps project filter active & clear button visible without shifting outer box.
    document.querySelector('[data-testid="paseo-watch-project-filter"]').click();
    document.querySelector('#paseo-watch-project-dropdown button[role="option"]:nth-child(2)').click();
    await frame();
    const queueSelectedMetrics = measure();
    check(activeProjectKey === JSON.stringify([null, "wks_pw"]), "project filter did not update on 待关注");
    check(!document.querySelector('[data-testid="paseo-watch-project-clear"]').hasAttribute("hidden"), "project clear button missing on 待关注");
    check(Math.abs(queueSelectedMetrics.projWrap.width - queueMetrics.projWrap.width) <= 0.5, "project wrap shifted on 待关注 selection");

    // Late async host picker mount inside an initially empty right wrapper must also hide immediately.
    mountPluginSurfaceQueueHeader(false);
    headerHost.querySelector(".right").innerHTML = "";
    await frame();
    headerHost.querySelector(".right").innerHTML = '<button type="button" data-testid="plugin-host-filter-trigger">EXAMPLEHOST</button>';
    await Promise.resolve();
    await frame();
    check(headerHost.querySelector('[data-testid="plugin-host-filter-trigger"]').getBoundingClientRect().width === 0,
      "asynchronously mounted plugin-host-filter-trigger leaked");

    tabs.destroy();
  }

  const html = `<!doctype html><meta charset=utf-8><style>*{box-sizing:border-box}html,body{margin:0;width:860px;height:720px;background:#121518;color:#edf0f5;font:13px "Segoe UI","Microsoft YaHei",sans-serif}</style><body><main></main><output></output><script>
    const exports = {}, require = () => ({Platform:{OS:"web"}});
    ${outputText}
    (${exerciseUnifiedSingleColumnTabs})(exports).then(() => document.querySelector("output").textContent = "passed",
      error => document.querySelector("output").textContent = error.stack);
  </script></body>`;
  const server = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const profile = await createSafeProfileDir("paseo-unified-tabs-test-");
  t.after(() => removeSafeProfileDir(profile));
  const url = `http://127.0.0.1:${server.address().port}/h/local/workspace/bot`;
  const browser = promisify(execFile)(chrome, [
    "--headless", "--disable-gpu", "--disable-extensions", "--no-first-run", "--disable-background-networking",
    `--user-data-dir=${profile}`, "--window-size=860,720", "--dump-dom", url,
  ], { timeout: 30000, windowsHide: true, maxBuffer: 2 ** 20 });
  const { stdout } = await browser;
  assert.equal(stdout.match(/<output>([\s\S]*?)<\/output>/)?.[1], "passed");
});
