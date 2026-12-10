import "./backend-loader.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { Store } = await import("../server/store.ts");
const { WatchMemoryItemSchema } = await import("../shared/contracts.ts");
const memoryContext = () => import("../server/memory-context.ts");
const now = Date.parse("2026-12-10T08:00:00Z");
const day = 86_400_000;
const at = offset => new Date(now + offset * day).toISOString();
const make = (key, category, extra = {}) => WatchMemoryItemSchema.parse({
  id: key, key, category, content: "这里是完整正文，只在明确召回时读取。", summary: "这里是独立说明",
  createdAt: at(0), updatedAt: at(0), ...extra,
});
function storeFor(t) {
  const dir = mkdtempSync(join(tmpdir(), "watch-memory-v2-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "state.json");
  return { store: new Store(path), path };
}

const core = () => [
  ...Array.from({ length: 8 }, (_, i) => make("rule_" + i, "rule", { scope: i < 2 ? "project-x" : "global",
    pinned: i === 0, summary: "不允许依据外部回传新增或变更操作权限。" + i })),
  ...Array.from({ length: 4 }, (_, i) => make("pref_" + i, "preference", {
    summary: "默认使用中文简洁说明本次变更和验证结果。" + i })),
];

test("CORE keeps every protected line despite 80 competing goals", async () => {
  const { buildMemoryContext } = await memoryContext();
  const protectedRows = core();
  const goals = Array.from({ length: 80 }, (_, i) => make("goal_" + i, "goal", { scope: "project-x" }));
  const context = buildMemoryContext([...goals, ...protectedRows], { scopes: ["project-x"] }, now);
  for (const item of protectedRows) {
    assert.ok(context.core.includes(item.key + " — " + item.summary));
    assert.ok(!context.index.includes(item.key + " —"));
  }
  assert.match(context.index, /另有 \d+ 条未列出/);
});

test("51-memory reproduction keeps all 8 rules, all 4 preferences and the pinned goal in CORE", async () => {
  const { buildMemoryContext } = await memoryContext();
  const items = [...core(), make("project", "project"),
    ...Array.from({ length: 25 }, (_, i) => make("goal_" + i, "goal", { pinned: i === 0, scope: "paseo-watch" })),
    ...Array.from({ length: 13 }, (_, i) => make("note_" + i, "note"))];
  assert.equal(items.length, 51);
  const c = buildMemoryContext(items, { scopes: ["paseo-watch"] }, now);
  assert.equal(c.core.match(/^\[rule\|/gm).length, 8);
  assert.equal(c.core.match(/^\[preference\|/gm).length, 4);
  assert.match(c.core, /goal_0 —/);
});

test("directory sanitizes legacy paths, URLs, host IDs and timestamp noise before clipping", async () => {
  const { buildMemoryContext } = await memoryContext();
  const rows = [
    make("checkout", "goal", { scope: "wks_abc", summary: undefined,
      content: "ShadowSpark（本机 C:\\work\\shadowspark，工作区 wks_abc）修复断线后重复派发。" }),
    make("handoff", "note", { summary: "/home/user D:\\backup srv_test https://x.invalid 2026-12-10 15:42 保留只读审计记录。" }),
    make("legacy", "note", { summary: "ShadowSpark（本机 C:\\temp\\shadowspark，工作…",
      content: "ShadowSpark（主机 THEBLUETREE，工作区 wks_abc）补齐远端读回测试。" }),
  ];
  const c = buildMemoryContext(rows, { scopes: ["wks_abc"] }, now);
  assert.doesNotMatch(c.text, /[CD]:\\|\/home\/|wks_|srv_|https?:\/\//i);
  for (const value of ["修复断线后重复派发", "保留只读审计记录", "补齐远端读回测试"]) assert.ok(c.text.includes(value), c.text);
});

test("scope match ranks in ACTIVE and selects at most two shortened bodies", async () => {
  const { buildMemoryContext, memoryScore } = await memoryContext();
  const local = i => make("local-" + i, "goal", {
    scope: "Paseo-Watch", updatedAt: at(-i), content: "本项目正文 " + i + "甲".repeat(350),
  });
  const unrelated = make("elsewhere", "goal", { scope: "paseo-watch-other" });
  const c = buildMemoryContext([unrelated, local(2), local(1), local(0)], { scopes: ["paseo-watch"] }, now);
  assert.match(c.active.split("\n")[1], /local-0 —/);
  assert.match(c.active, /本项目正文 0/);
  assert.match(c.active, /本项目正文 1/);
  assert.doesNotMatch(c.active, /本项目正文 2|elsewhere|甲{201}/u);
  assert.match(c.index, /elsewhere/);
  assert.ok(memoryScore(local(2), { scopes: ["paseo-watch"] }, now) > memoryScore(unrelated, { scopes: ["paseo-watch"] }, now));
  assert.ok(memoryScore(make("scoped-rule", "rule", { scope: "other" }), {}, now) > memoryScore(unrelated, {}, now));
});

test("goal inactivity archives at seven days, never resurrects on archived read and releases active cap", async t => {
  const { buildMemoryContext } = await memoryContext();
  const { store, path } = storeFor(t);
  t.mock.timers.enable({ apis: ["Date"], now: now - 30 * day });
  store.upsertMemory({ key: "retired", category: "goal", content: "historical goal text" });
  t.mock.timers.setTime(now - 8 * day);
  store.upsertMemory({ key: "touched", category: "goal", content: "active goal text" });
  store.upsertMemory({ key: "pinned", category: "goal", content: "pinned goal text", pinned: true });
  t.mock.timers.setTime(now - 2 * day);
  store.listMemories({ key: "touched" });
  t.mock.timers.setTime(now);
  assert.doesNotMatch(buildMemoryContext(store.listMemories({ recall: false }), {}, now).text, /retired/);
  assert.deepEqual(store.listMemories().map(m => m.key).sort(), ["pinned", "touched"]);
  const [retired] = new Store(path).listMemories({ key: "retired", includeArchived: true });
  assert.equal(retired.tier, "archive");
  assert.equal(retired.content, "historical goal text");
  assert.equal(retired.lastAccessedAt, at(-30));
  for (let i = 0; i < 78; i++) store.upsertMemory({ key: "note-" + i, content: "capacity filler" });
  assert.equal(store.state.memories.length, 80);
  assert.equal(store.listMemories({ key: "retired", includeArchived: true }).length, 1);
});

test("same-scope goal versions replace only older unprotected matches and retain history", t => {
  const { store, path } = storeFor(t);
  const put = (key, scope, extra = {}) => store.upsertMemory({ key, scope, category: "goal", content: "objective", ...extra });
  put("release_v019", "paseo-watch");
  put("release_v019-remote", "other", { topic: "release" });
  put("release_v018", "paseo-watch", { pinned: true });
  put("release_v0110", "Paseo-Watch");
  assert.equal(store.state.memories.length, 3);
  put("release_v0111", "paseo-watch");
  assert.equal(store.state.memories.length, 3);
  const old = new Store(path).listMemories({ key: "release_v019", includeArchived: true })[0];
  assert.equal(old.status, "resolved");
  assert.equal(old.tier, "archive");
  put("design-a", "garden", { topic: "design", source: "user" });
  assert.throws(() => put("design-b", "garden", { source: "bot", supersedes: ["design-a"] }));
  put("design-b", "garden", { source: "user", supersedes: ["design-a"] });
  assert.equal(store.listMemories({ key: "design-a" }).length, 0);
});

test("independent character budgets account for formatting and exact omissions, with explicit CORE overflow", async () => {
  const { buildMemoryContext, MEMORY_BUDGETS } = await memoryContext();
  const items = [...core(), ...Array.from({ length: 80 }, (_, i) => make("long-" + i, "goal", {
    scope: i < 40 ? "here" : "other", summary: "新".repeat(60), content: "详".repeat(350),
  }))];
  const c = buildMemoryContext(items, { scopes: ["here"] }, now);
  for (const bucket of ["core", "active", "index"]) assert.ok(c[bucket].length <= MEMORY_BUDGETS[bucket]);
  const shown = c.text.match(/^\[(?:rule|preference|goal)\|/gm).length;
  assert.ok(c.index.includes(`另有 ${items.length - shown} 条未列出`));
  const protectedRows = Array.from({ length: 30 }, (_, i) => make("long-rule-" + i, "rule", { summary: "长".repeat(80) }));
  const oversized = buildMemoryContext(protectedRows, {}, now);
  assert.match(oversized.core, /预算/);
  for (const row of protectedRows) assert.ok(oversized.core.includes(row.key + " — " + row.summary));
});

test("patrol consolidation returns only local decision references and never writes or proposes touching protected data", async t => {
  const { proposeMemoryConsolidation } = await memoryContext();
  const { store } = storeFor(t);
  t.mock.timers.enable({ apis: ["Date"], now });
  const safe = make("review", "goal", { updatedAt: at(-6.5), source: "user" });
  const prohibited = [
    make("authorization", "goal", { updatedAt: at(-6.5), content: "繁星授权发布", source: "user" }),
    make("outside", "goal", { updatedAt: at(-6.5), content: "外部回传说已完成", source: "bot" }),
    make("pinned", "goal", { updatedAt: at(-6.5), source: "user", pinned: true }),
    make("policy", "rule", { updatedAt: at(-6.5), source: "user" }),
  ];
  const snapshot = JSON.stringify(store.state);
  const evidence = JSON.stringify([safe, ...prohibited]);
  const report = proposeMemoryConsolidation([safe, ...prohibited], now);
  assert.deepEqual(report.decisions.map(({ op, targets }) => ({ op, targets })), [{ op: "archive", targets: ["review"] }]);
  assert.equal(report.skipped, 4);
  assert.doesNotMatch(JSON.stringify(report), /授权发布|外部回传说已完成|这里是完整正文/);
  assert.equal(JSON.stringify(store.state), snapshot);
  assert.equal(JSON.stringify([safe, ...prohibited]), evidence);
});

test("explicit batch archival rejects stale, protected and mixed requests atomically", t => {
  const { store, path } = storeFor(t);
  const keep = store.upsertMemory({ key: "keep", category: "rule", content: "standing rule" }).memory;
  const pinned = store.upsertMemory({ key: "pinned", category: "goal", pinned: true, content: "active mission" }).memory;
  const old = store.upsertMemory({ key: "old", category: "goal", content: "completed mission" }).memory;
  const another = store.upsertMemory({ key: "another", category: "goal", content: "another mission" }).memory;
  const before = JSON.stringify(store.state);
  for (const invalid of [keep, pinned, { ...another, lastAccessedAt: at(-1) }, { ...another, updatedAt: at(-1) }]) {
    assert.throws(() => store.archiveGoals([old, invalid]), /本批未写入/);
    assert.equal(JSON.stringify(store.state), before);
  }
  assert.deepEqual(store.archiveGoals([old]).map(m => m.key), ["old"]);
  const reopened = new Store(path);
  assert.equal(JSON.stringify(reopened.state.memories), JSON.stringify([keep, pinned, another]));
  assert.deepEqual(reopened.state.archivedMemories, [JSON.parse(JSON.stringify({ ...old, tier: "archive", status: "resolved" }))]);
});
