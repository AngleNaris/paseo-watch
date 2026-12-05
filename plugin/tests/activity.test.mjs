import assert from "node:assert/strict";
import test from "node:test";
import { listActiveAgents, runningConversationIds } from "../server/activity.ts";

const idle = (id, extra = {}) => ({ id, status: "idle", ...extra });
const child = (id, parent, extra) => idle(id, { labels: { "paseo.parent-agent-id": parent }, ...extra });

test("a parent stays running across pages until its last running descendant finishes", async () => {
  const leaf = child("leaf", "middle", { activeTurn: { turnId: "t" } });
  const sibling = child("sibling", "parent", { status: "running" });
  const pages = [[idle("parent"), leaf], [child("middle", "parent"), sibling]];
  const agents = await listActiveAgents({ agents: { list: async ({ page }) => ({
    entries: pages[Number(page.cursor ?? 0)].map(agent => ({ agent })),
    pageInfo: page.cursor ? { hasMore: false } : { hasMore: true, nextCursor: "1" },
  }) } });
  const running = () => runningConversationIds(agents, "local");
  assert.deepEqual(running(), new Set(["parent", "middle", "leaf", "sibling"]));
  leaf.activeTurn = null;
  assert.deepEqual(running(), new Set(["parent", "sibling"]));
  sibling.status = "idle";
  assert.deepEqual(running(), new Set());
});

test("background work counts one conversation and honors an explicit zero runningCount", () => {
  const agents = [
    idle("multiple", { backgroundWork: { count: 4, runningCount: 2 } }),
    idle("finished", { backgroundWork: { count: 3, runningCount: 0 } }),
    idle("legacy", { backgroundWork: { count: 1 } }),
    idle("none"),
  ];
  assert.deepEqual(runningConversationIds(agents, "local"), new Set(["multiple", "legacy"]));
});

test("archived, closed, hidden helpers, duty bots and foreign parents do not activate a local parent", () => {
  const agents = [idle("parent"),
    ...[{ archivedAt: "2026-01-02" }, { status: "closed" }, { background: true },
      { metadata: { "paseoWatch.role": "duty-bot" } }].map((flags, i) =>
      child(String(i), "parent", { activeTurn: { turnId: "t" }, ...flags })),
    child("known-bot", "parent", { status: "running" }),
    idle("remote-child", { status: "running", labels: {
      "paseo.parent-server-id": "other", "paseo.parent-agent-id": "parent",
    } }),
  ];
  assert.deepEqual(runningConversationIds(agents, "local", "known-bot"), new Set(["remote-child"]));
});
