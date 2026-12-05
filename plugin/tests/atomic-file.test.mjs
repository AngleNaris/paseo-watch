import "./backend-loader.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, writeFileSync, renameSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const { replaceAtomicFile } = await import("../server/atomic-file.ts");

test("Windows atomic replacement retries transient locks without deleting the original", t => {
  const dir = mkdtempSync(join(tmpdir(), "watch-atomic-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const from = join(dir, "state.tmp"), to = join(dir, "state.json"), pauses = [];
  writeFileSync(from, "new"); writeFileSync(to, "old");
  let attempts = 0;
  replaceAtomicFile(from, to, (a, b) => {
    assert.equal(readFileSync(b, "utf8"), "old");
    if (++attempts < 3) throw Object.assign(Error("scanner lock"), { code: "EPERM" });
    renameSync(a, b);
  }, "win32", ms => pauses.push(ms));
  assert.equal(readFileSync(to, "utf8"), "new"); assert.equal(existsSync(from), false);
  assert.deepEqual(pauses, [8, 16]);
});

test("atomic replacement limits Windows retries and propagates permanent or non-Windows errors", () => {
  for (const [platform, code, expected] of [["win32", "EPERM", 4], ["win32", "ENOSPC", 1], ["linux", "EPERM", 1]]) {
    let attempts = 0;
    assert.throws(() => replaceAtomicFile("from", "to", () => { attempts++; throw Object.assign(Error(code), { code }); }, platform, () => {}), new RegExp(code));
    assert.equal(attempts, expected);
  }
});
