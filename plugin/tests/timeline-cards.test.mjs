import assert from "node:assert/strict";
import test from "node:test";
import {
  WatchContextRestoredTimelineDataSchema,
  WatchDispatchStatusTimelineDataSchema,
  WatchForwardTimelineDataSchema,
  WatchHandoffTimelineDataSchema,
  WatchMemoryNoticeTimelineDataSchema,
  WatchPatrolTimelineDataSchema,
  WatchReceiptTimelineDataSchema,
  formatWatchForwardMessage,
  formatWatchPatrolMessage,
  formatWatchReceiptMessage,
  parseWatchForwardMessage,
  parseWatchHandoffMessage,
  parseWatchPatrolMessage,
  parseWatchReceiptMessage,
} from "../shared/timelineCards.ts";

const clone = (v) => JSON.parse(JSON.stringify(v));

test("parseWatchReceiptMessage handles structured receipts and legacy receipts", () => {
  const formatted = formatWatchReceiptMessage({
    tool: "watch_reply_agent",
    status: "queued",
    phase: "queued",
    serverId: "srv_remote",
    hostLabel: "remote-host",
    workspaceName: "starcode",
    agentId: "agent-12345678",
    agentTitle: "后端修复 (codex)",
    dispatchId: "disp-9999",
    message: "已向目标对话发送消息，回合结果将自动回传",
  });
  assert.equal(formatted.includes("[星台操作回执 · watch_reply_agent]"), true);
  assert.equal(formatted.includes("（queued）"), true);
  const parsed = parseWatchReceiptMessage(formatted);
  assert.ok(parsed);
  assert.equal(parsed.tool, "watch_reply_agent");
  assert.equal(parsed.status, "queued");
  assert.equal(parsed.phase, "queued");
  assert.equal(parsed.hostLabel, "remote-host");
  assert.equal(parsed.agentTitle, "后端修复 (codex)");
  assert.equal(parsed.agentId, "agent-12345678");
  assert.equal(parsed.serverId, "srv_remote");
  assert.equal(parsed.workspaceName, "starcode");
  assert.equal(parsed.dispatchId, "disp-9999");
  assert.equal(WatchReceiptTimelineDataSchema.safeParse(clone(parsed)).success, true);

  const blockedFormatted = formatWatchReceiptMessage({
    tool: "watch_reply_agent",
    status: "blocked",
    phase: "blocked_permission",
    agentId: "agent-12345678",
    agentTitle: "权限对话",
    message: "目标正在等待权限审批",
  });
  const blockedParsed = parseWatchReceiptMessage(blockedFormatted);
  assert.ok(blockedParsed);
  assert.equal(blockedParsed.status, "blocked");
  assert.equal(blockedParsed.phase, "blocked_permission");

  const legacyOk = parseWatchReceiptMessage(
    "[值班操作回执 · watch_reply_agent] 已向目标对话发送消息，回合结果将自动回传",
  );
  assert.ok(legacyOk);
  assert.equal(legacyOk.tool, "watch_reply_agent");
  assert.equal(legacyOk.status, "accepted");
  assert.equal(WatchReceiptTimelineDataSchema.safeParse(clone(legacyOk)).success, true);

  const legacyFail = parseWatchReceiptMessage(
    "[值班操作回执 · watch_dispatch_new_agent] 远程主机 srv_1 当前离线或不可用",
  );
  assert.ok(legacyFail);
  assert.equal(legacyFail.status, "failed");

  const legacyDeny = parseWatchReceiptMessage(
    "[值班操作回执 · watch_resolve_permission] 已拒绝指定请求",
  );
  assert.ok(legacyDeny);
  assert.equal(legacyDeny.status, "ok");

  assert.equal(parseWatchReceiptMessage("普通用户消息，不应命中"), null);
});

test("parseWatchForwardMessage extracts metadata, strips footer prompt, and validates schema", () => {
  const formatted = formatWatchForwardMessage({
    serverId: "srv_remote",
    hostLabel: "remote-host",
    agentId: "agent-abcd",
    agentTitle: "测试回归",
    category: "question",
    categoryLabel: "等待回答",
    dispatchId: "disp-42",
    body: "第一行结果\n\n请确认是否继续部署？",
  });
  const parsed = parseWatchForwardMessage(formatted);
  assert.ok(parsed);
  assert.equal(parsed.category, "question");
  assert.equal(parsed.hostLabel, "remote-host");
  assert.equal(parsed.agentTitle, "测试回归");
  assert.equal(parsed.agentId, "agent-abcd");
  assert.equal(parsed.serverId, "srv_remote");
  assert.equal(parsed.dispatchId, "disp-42");
  assert.equal(parsed.body, "第一行结果\n\n请确认是否继续部署？");
  assert.equal(WatchForwardTimelineDataSchema.safeParse(clone(parsed)).success, true);

  const legacyForward = parseWatchForwardMessage(
    [
      "[值班回传 · 你之前派发的目标对话有新进展]",
      "来源：本机 / 旧会话（agentId=agent-legacy）",
      "状态：回合完成",
      "",
      "旧格式正文",
      "",
      "请简明向用户转达结果；不要在未经用户明确指示的情况下自行再次派活。",
    ].join("\n"),
  );
  assert.ok(legacyForward);
  assert.equal(legacyForward.agentTitle, "旧会话");
  assert.equal(legacyForward.body, "旧格式正文");
});

test("parseWatchPatrolMessage formats and parses scheduled patrol wakeups", () => {
  const formatted = formatWatchPatrolMessage({
    reason: "复查 remote-host 构建结果",
    setAt: "2026-12-05T08:00:00.000Z",
    dueAt: "2026-12-05T08:15:00.000Z",
  });
  const parsed = parseWatchPatrolMessage(formatted);
  assert.ok(parsed);
  assert.equal(parsed.reason, "复查 remote-host 构建结果");
  assert.equal(parsed.setAt, "2026-12-05T08:00:00.000Z");
  assert.equal(parsed.dueAt, "2026-12-05T08:15:00.000Z");
  assert.equal(parsed.body.includes("watch_list_attention"), true);
  assert.equal(WatchPatrolTimelineDataSchema.safeParse(clone(parsed)).success, true);
  assert.equal(parseWatchPatrolMessage("普通聊天消息"), null);
});

test("parseWatchHandoffMessage and dispatch status schema validate cleanly", () => {
  const handoff = parseWatchHandoffMessage(
    "[处理事件：remote-host / 代码评审 | agentId=agent-77 | serverId=srv_2 | eventId=ev-9]\n帮我批准这个权限并继续",
  );
  assert.ok(handoff);
  assert.equal(handoff.hostLabel, "remote-host");
  assert.equal(handoff.agentTitle, "代码评审");
  assert.equal(handoff.agentId, "agent-77");
  assert.equal(handoff.serverId, "srv_2");
  assert.equal(handoff.eventId, "ev-9");
  assert.equal(handoff.userText, "帮我批准这个权限并继续");
  assert.equal(WatchHandoffTimelineDataSchema.safeParse(clone(handoff)).success, true);

  const statusPayload = {
    actionKind: "dispatch",
    phase: "running",
    serverId: "srv_1",
    hostLabel: "本机",
    agentId: "agent-88",
    agentTitle: "前端卡片",
    dispatchId: "disp-88",
    summary: "running",
    elapsedSec: 3.4,
  };
  assert.equal(WatchDispatchStatusTimelineDataSchema.safeParse(clone(statusPayload)).success, true);

  const restoredPayload = {
    previousBotId: "bot-old-1",
    reason: "切换模型重建",
    turnCount: 4,
    activeDispatchCount: 1,
    recentDispatchCount: 3,
    memoryCount: 5,
    summary: "近期正在跟进 remote-host 的测试回归，并等待一个派发结果回传。",
  };
  assert.equal(
    WatchContextRestoredTimelineDataSchema.safeParse(clone(restoredPayload)).success,
    true,
  );

  const memoryNoticePayload = {
    operation: "created",
    key: "host.remote-host",
    category: "host",
    scope: "remote-host",
    content: "对侧主机工作区默认从 /srv/work 下查找项目",
  };
  assert.equal(
    WatchMemoryNoticeTimelineDataSchema.safeParse(clone(memoryNoticePayload)).success,
    true,
  );
});
