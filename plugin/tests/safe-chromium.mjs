import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { promisify } from "node:util";
import { chromium } from "playwright";

const execFileAsync = promisify(execFile);

export function findChromiumExecutable() {
  return (
    process.env.CHROME_BIN ||
    [
      join(process.env.ProgramFiles || "", "Google/Chrome/Application/chrome.exe"),
      join(process.env["ProgramFiles(x86)"] || "", "Microsoft/Edge/Application/msedge.exe"),
      "/usr/bin/chromium",
      "/usr/bin/google-chrome",
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ].find(existsSync)
  );
}

export const CHROME_BIN = findChromiumExecutable();

let resolvedPasswordLastChanged = false;
let cachedPasswordLastChanged = null;

/**
 * Reads only the current local Windows user's PasswordLastSet metadata timestamp
 * and converts it from Windows FILETIME (100ns ticks since 1601-01-01 UTC) to
 * Chrome FILETIME microseconds. Never touches passwords, credentials, or any
 * real browser profile. Returns null on non-Windows platforms.
 */
export function getWindowsPasswordLastChangedMicros() {
  if (process.platform !== "win32") return null;
  if (resolvedPasswordLastChanged) return cachedPasswordLastChanged;
  resolvedPasswordLastChanged = true;
  try {
    const stdout = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "$u = Get-LocalUser -Name $env:USERNAME -ErrorAction SilentlyContinue; if ($u -and $u.PasswordLastSet) { $u.PasswordLastSet.ToFileTimeUtc() }",
      ],
      { windowsHide: true, timeout: 15000, encoding: "utf8" },
    );
    const raw = stdout.trim();
    if (/^\d+$/.test(raw)) {
      // Windows NetUserGetInfo() reports usri1_password_age truncated to whole seconds,
      // so Chromium computes last_changed = Now() - Seconds(age) up to ~1s after PasswordLastSet
      // and adds its own skew buffer when persisting kOsPasswordLastChanged. Adding 5s guarantees
      // last_changed <= pref_last_changed regardless of sub-second rounding or minor clock skew.
      cachedPasswordLastChanged = (BigInt(raw) / 10n + 5_000_000n).toString();
    }
  } catch {
    cachedPasswordLastChanged = null;
  }
  return cachedPasswordLastChanged;
}

/**
 * On Windows, seeds a fresh temporary Chromium userDataDir with minimal Local State
 * password_manager metadata so Chromium's CheckBlankPasswordWithPrefs() skips its
 * empty-password LogonUserW probe (which otherwise logs Security Event 4625 per
 * fresh profile and can trigger Windows account lockout).
 */
export async function seedSafeProfileDir(profileDir) {
  if (process.platform !== "win32") return;
  const lastChanged = getWindowsPasswordLastChangedMicros();
  if (!lastChanged) return;
  const localState = {
    password_manager: {
      os_password_blank: false,
      os_password_last_changed: lastChanged,
    },
  };
  await writeFile(join(profileDir, "Local State"), JSON.stringify(localState), "utf8");
}

export async function createSafeProfileDir(prefix = "paseo-watch-chrome-") {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  await seedSafeProfileDir(dir);
  return dir;
}

export async function removeSafeProfileDir(profileDir) {
  if (!profileDir) return;
  await rm(profileDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 120 });
  assert.equal(existsSync(profileDir), false, `Temporary Chromium profile survived cleanup: ${profileDir}`);
}

export async function snapshotWindowsProcesses() {
  if (process.platform !== "win32") return [];
  const { stdout } = await execFileAsync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine,@{Name='CreatedMs';Expression={if($_.CreationDate){([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()}else{0}}} | ConvertTo-Json -Compress",
    ],
    { windowsHide: true, timeout: 15000, maxBuffer: 2 ** 23 },
  );
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  const parsed = JSON.parse(trimmed);
  return Array.isArray(parsed) ? parsed : [parsed];
}

function collectOwnedPids(processes, profileDir, ownedPids) {
  const needle = profileDir ? profileDir.toLowerCase() : null;
  if (needle) {
    for (const p of processes) {
      if (typeof p.CommandLine === "string" && p.CommandLine.toLowerCase().includes(needle)) {
        if (!ownedPids.has(p.ProcessId)) ownedPids.set(p.ProcessId, p.CreatedMs ?? 0);
      }
    }
  }
  for (let prev = -1; prev !== ownedPids.size; ) {
    prev = ownedPids.size;
    for (const p of processes) {
      if (ownedPids.has(p.ParentProcessId) && (p.CreatedMs ?? 0) >= ownedPids.get(p.ParentProcessId)) {
        if (!ownedPids.has(p.ProcessId)) ownedPids.set(p.ProcessId, p.CreatedMs ?? 0);
      }
    }
  }
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

async function waitForOwnedProcessesExit(ownedPids, profileDir) {
  if (process.platform !== "win32") return;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const anyAlive = [...ownedPids.keys()].some(isPidAlive);
    if (!anyAlive) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const needle = profileDir ? profileDir.toLowerCase() : null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const processes = await snapshotWindowsProcesses();
    const survivors = processes.filter(
      (p) =>
        (ownedPids.has(p.ProcessId) && ownedPids.get(p.ProcessId) === (p.CreatedMs ?? 0)) ||
        (needle && typeof p.CommandLine === "string" && p.CommandLine.toLowerCase().includes(needle)),
    );
    if (survivors.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const processes = await snapshotWindowsProcesses();
  const survivors = processes.filter(
    (p) =>
      (ownedPids.has(p.ProcessId) && ownedPids.get(p.ProcessId) === (p.CreatedMs ?? 0)) ||
      (needle && typeof p.CommandLine === "string" && p.CommandLine.toLowerCase().includes(needle)),
  );
  assert.deepEqual(survivors, [], "Owned Chromium process survived teardown");
}

/**
 * Launches Chromium safely with an isolated temporary userDataDir on Windows
 * (pre-seeded with Local State to prevent Security Event 4625) and standard
 * isolated launch on non-Windows platforms.
 */
export async function launchSafeBrowser(options = {}) {
  const {
    executablePath = CHROME_BIN,
    headless = true,
    args = [],
    prefix = "paseo-watch-chrome-",
    verifyCleanup = true,
  } = options;

  let closed = false;

  if (process.platform !== "win32") {
    const browser = await chromium.launch({ executablePath, headless, args });
    return {
      browser,
      profileDir: null,
      ownedPids: new Map(),
      captureOwnedPids: async () => {},
      async close() {
        if (closed) return;
        closed = true;
        await browser.close();
      },
    };
  }

  const profileDir = await createSafeProfileDir(prefix);
  const ownedPids = new Map();
  let persistentContext;
  let browser;
  try {
    persistentContext = await chromium.launchPersistentContext(profileDir, {
      executablePath,
      headless,
      args,
      acceptDownloads: true,
    });
    browser = persistentContext.browser();
    if (!browser) {
      throw new Error("Playwright launchPersistentContext did not return an underlying Browser instance");
    }
  } catch (error) {
    try {
      await persistentContext?.close();
    } catch {}
    await rm(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
    throw error;
  }

  const captureOwnedPids = async () => {
    const processes = await snapshotWindowsProcesses();
    collectOwnedPids(processes, profileDir, ownedPids);
  };

  if (verifyCleanup) {
    await captureOwnedPids();
  }

  return {
    browser,
    profileDir,
    ownedPids,
    captureOwnedPids,
    async close() {
      if (closed) return;
      closed = true;
      const cleanupErrors = [];
      const clean = async (fn) => {
        try {
          await fn();
        } catch (err) {
          cleanupErrors.push(err instanceof Error ? err.message : String(err));
        }
      };
      if (verifyCleanup) {
        await clean(captureOwnedPids);
      }
      await clean(() => persistentContext.close());
      if (verifyCleanup) {
        await clean(() => waitForOwnedProcessesExit(ownedPids, profileDir));
      }
      await clean(() => removeSafeProfileDir(profileDir));
      assert.deepEqual(cleanupErrors, []);
    },
  };
}

/**
 * Creates a file-scoped shared safe browser that launches lazily on first use,
 * gives each test isolated BrowserContexts/Pages that are automatically closed
 * when the test finishes, and tears down + verifies the browser once at file end.
 */
export function createSharedSafeBrowser(options = {}) {
  let handlePromise = null;
  let handle = null;

  after(async () => {
    if (!handle && handlePromise) {
      try {
        handle = await handlePromise;
      } catch {
        return;
      }
    }
    if (handle) {
      const target = handle;
      handle = null;
      handlePromise = null;
      await target.close();
    }
  });

  async function ensureHandle() {
    if (!handlePromise) {
      handlePromise = launchSafeBrowser(options).then((created) => {
        handle = created;
        return created;
      });
    }
    return handlePromise;
  }

  return {
    async acquire(t) {
      const current = await ensureHandle();
      const openedContexts = new Set();
      t.after(async () => {
        const errors = [];
        for (const ctx of [...openedContexts]) {
          openedContexts.delete(ctx);
          try {
            await ctx.close();
          } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
          }
        }
        assert.deepEqual(errors, []);
      });

      const scopedBrowser = {
        async newContext(ctxOptions = {}) {
          const ctx = await current.browser.newContext(ctxOptions);
          openedContexts.add(ctx);
          const origClose = ctx.close.bind(ctx);
          ctx.close = async (...closeArgs) => {
            openedContexts.delete(ctx);
            return origClose(...closeArgs);
          };
          return ctx;
        },
        async newPage(pageOptions = {}) {
          const ctx = await scopedBrowser.newContext(pageOptions);
          const page = await ctx.newPage();
          const origClose = page.close.bind(page);
          page.close = async (...closeArgs) => {
            await origClose(...closeArgs);
            await ctx.close();
          };
          return page;
        },
      };

      return {
        browser: scopedBrowser,
        profileDir: current.profileDir,
        ownedPids: current.ownedPids,
      };
    },
  };
}
