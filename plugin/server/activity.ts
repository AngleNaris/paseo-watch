import type { PaseoAgent, PaseoApi } from "./paseo-types";

export const BOT_ROLE = "paseoWatch.role";
export const BOT_TAG = "duty-bot";

export async function listActiveAgents(paseo: PaseoApi, signal?: AbortSignal) {
  const agents: PaseoAgent[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    signal?.throwIfAborted();
    const page = await paseo.agents.list({ scope: "active", page: { limit: 200, cursor } });
    signal?.throwIfAborted();
    for (const entry of page.entries) agents.push(entry.agent);
    if (!page.pageInfo.hasMore) break;
    cursor = page.pageInfo.nextCursor ?? undefined;
    // A partial list would incorrectly archive the agents on the missing pages.
    if (!cursor || cursors.has(cursor)) throw new Error("活动对话分页游标缺失或重复");
    cursors.add(cursor);
  } while (cursor);
  return agents;
}

// Use the complete host snapshot: a parent and its children can be on different pages.
export function runningConversationIds(agents: readonly PaseoAgent[], serverId: string | null, botId?: string | null) {
  const byId = new Map(agents.filter(agent =>
    !agent.archivedAt && !agent.background && agent.status !== "closed" &&
    agent.metadata?.[BOT_ROLE] !== BOT_TAG && agent.id !== botId
  ).map(agent => [agent.id, agent]));
  const running = new Set<string>();
  for (const agent of byId.values()) {
    // Paseo's sidebar prefers runningCount: count can include finished background tasks.
    const work = agent.backgroundWork;
    if (!agent.activeTurn && agent.status !== "running" && (work?.runningCount ?? work?.count ?? 0) <= 0) continue;

    let current: PaseoAgent | undefined = agent;
    while (current && !running.has(current.id)) {
      running.add(current.id);
      const parentHost: string | undefined = current.labels?.["paseo.parent-server-id"];
      if (parentHost && parentHost !== serverId) break;
      current = byId.get(current.labels?.["paseo.parent-agent-id"] ?? "");
    }
  }
  return running;
}
