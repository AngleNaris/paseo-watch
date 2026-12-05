import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import ts from "typescript";

// Run in Chromium so CSS serialization, flex geometry and mutation delivery are real.
const chrome = process.env.CHROME_BIN || [
  join(process.env.ProgramFiles || "", "Google/Chrome/Application/chrome.exe"),
  join(process.env["ProgramFiles(x86)"] || "", "Microsoft/Edge/Application/msedge.exe"),
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/chromium", "/usr/bin/google-chrome",
].find(existsSync);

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
  const tabs = api.mountWebTopTabs({ serverId: "local", onSelectQueue() {}, onSelectBot() {} });
  tabs.update({ botWorkspaceId: "bot" });
  await frame();
  const bar = document.querySelector("#paseo-watch-web-top-tabs");
  const row = active.querySelector(".row");
  check(row.contains(bar), "expected tabs in desktop ScreenHeader");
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
  check(document.querySelectorAll('[role="menuitemradio"]').length === 2, "host picker lost its entries");
  switcher.click();

  const replacement = makeShell();
  active.replaceWith(replacement);
  check(!api.isWebTopTabsMounted(), "detached subtree reported as mounted");
  await Promise.resolve();
  check(replacement.contains(bar), "header replacement missed pre-paint mutation delivery");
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
  tabs.destroy();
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
  const profile = await mkdtemp(join(tmpdir(), "paseo-tabs-test-"));
  t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
  const url = `http://127.0.0.1:${server.address().port}/h/local/plugin/paseo-watch/surface/watch-queue`;
  const browser = promisify(execFile)(chrome, [
    "--headless", "--disable-gpu", "--disable-extensions", "--no-first-run", "--disable-background-networking",
    `--user-data-dir=${profile}`, "--window-size=1200,800", "--dump-dom", url,
  ], { timeout: 30000, windowsHide: true, maxBuffer: 2 ** 20 });
  t.diagnostic(`Chromium PID ${browser.child.pid}, ephemeral fixture ${url}`);
  const { stdout } = await browser;
  assert.equal(stdout.match(/<output>([\s\S]*?)<\/output>/)?.[1], "passed");
});
