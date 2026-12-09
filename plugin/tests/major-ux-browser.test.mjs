import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build, stop } from "esbuild";
import { chromium } from "playwright";

const chrome = process.env.CHROME_BIN || [
  join(process.env.ProgramFiles || "", "Google/Chrome/Application/chrome.exe"),
  join(process.env["ProgramFiles(x86)"] || "", "Microsoft/Edge/Application/msedge.exe"),
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
].find(existsSync);

const REVIEW_DIR = process.env.CAPTURE_REVIEW_SHOTS
  ? process.env.REVIEW_SHOT_DIR || "C:\\_MY_WORK\\_review_mirror\\paseo-watch-major-ux"
  : null;

async function processTree() {
  if (process.platform !== "win32") return [];
  const { stdout } = await promisify(execFile)(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress",
    ],
    { windowsHide: true, timeout: 15000, maxBuffer: 2 ** 20 },
  );
  return JSON.parse(stdout);
}

async function bundleMajorUxApp() {
  const resolveDir = fileURLToPath(new URL("../", import.meta.url));
  const rnShim = `
    import React from "react";
    export const Platform = { OS: "web" };
    export const Linking = { openURL: async () => {} };
    export const Alert = { alert() {} };
    export const StyleSheet = { create: (x) => x, hairlineWidth: 1 };
    function flatten(s) {
      return Array.isArray(s) ? Object.assign({}, ...s.filter(Boolean).map(flatten)) : (s || {});
    }
    function nativeStyle(raw) {
      const s = { borderWidth: 0, ...flatten(raw) };
      if (typeof s.lineHeight === "number") s.lineHeight += "px";
      for (const [k, sides] of Object.entries({
        paddingHorizontal: ["paddingLeft", "paddingRight"],
        paddingVertical: ["paddingTop", "paddingBottom"],
        marginHorizontal: ["marginLeft", "marginRight"],
        marginVertical: ["marginTop", "marginBottom"],
      })) {
        if (s[k] !== undefined) {
          for (const side of sides) s[side] = s[k];
          delete s[k];
        }
      }
      if (Object.keys(s).some((k) => /^border.*Width$/.test(k) && s[k] > 0)) s.borderStyle = "solid";
      return s;
    }
    function makeNode(tag) {
      return React.forwardRef(function Node(
        {
          children, style, testID, accessibilityLabel, accessibilityRole,
          accessibilityLiveRegion, onPress, onHoverIn, onHoverOut, onChangeText,
          onFocus, onBlur, numberOfLines, textAlignVertical, placeholderTextColor,
          pointerEvents, contentContainerStyle, resizeMode, editable, multiline, ...props
        },
        ref,
      ) {
        const extra = {};
        if (tag === "button") extra.type = "button";
        if (onPress) extra.onClick = onPress;
        if (onHoverIn) extra.onMouseEnter = onHoverIn;
        if (onHoverOut) extra.onMouseLeave = onHoverOut;
        if (onFocus) extra.onFocus = onFocus;
        if (onBlur) extra.onBlur = onBlur;
        if (onChangeText) extra.onChange = (e) => onChangeText(e.target.value);
        if (editable === false) extra.disabled = true;
        return React.createElement(
          tag,
          {
            ...props,
            ...extra,
            ref,
            "data-testid": testID,
            "aria-label": accessibilityLabel,
            "aria-live": accessibilityLiveRegion,
            role: accessibilityRole,
            style: {
              ...(tag === "div" ? { display: "flex", flexDirection: "column", minWidth: 0 } : {}),
              ...(tag === "button" ? { display: "flex", flexDirection: "column", backgroundColor: "transparent", color: "inherit", font: "inherit", textAlign: "left", padding: 0, margin: 0, cursor: "pointer" } : {}),
              ...(numberOfLines === 1 ? { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } : {}),
              ...(numberOfLines && numberOfLines > 1 ? { display: "-webkit-box", WebkitLineClamp: numberOfLines, WebkitBoxOrient: "vertical", overflow: "hidden" } : {}),
              ...(pointerEvents ? { pointerEvents } : {}),
              ...nativeStyle(typeof style === "function" ? style({ pressed: false }) : style),
            },
          },
          children,
        );
      });
    }
    export const View = makeNode("div");
    export const Text = makeNode("span");
    export const Pressable = makeNode("button");
    export const ScrollView = makeNode("div");
    export const Image = makeNode("img");
    export const TextInput = makeNode("textarea");
    export const Modal = () => null;
    export const ActivityIndicator = ({ color }) => React.createElement("span", { style: { display: "inline-block", width: 12, height: 12, border: "2px solid " + (color || "currentColor"), borderTopColor: "transparent", borderRadius: "50%" } });
  `;

  const paseoShim = `
    import React from "react";
    const ICONS = {
      Bell: '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
      SlidersHorizontal: '<line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/>',
      Settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
      CheckCheck: '<path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/>',
      RefreshCw: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
      ChevronDown: '<path d="m6 9 6 6 6-6"/>',
      ChevronUp: '<path d="m18 15-6-6-6 6"/>',
      Inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
      Bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
      Check: '<path d="M20 6 9 17l-5-5"/>',
      X: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
      Folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
      Quote: '<path d="M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/><path d="M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/>',
      CornerUpLeft: '<polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/>',
      CornerDownLeft: '<polyline points="9 10 4 15 9 20"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/>',
      Send: '<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>',
      Shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
      HelpCircle: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
      AlertCircle: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
      CheckCircle: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>',
      Server: '<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/>',
      Copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
      ArrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
      AlertTriangle: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    };
    export const Icon = ({ name, color, size = 14 }) =>
      React.createElement("svg", {
        width: size, height: size, viewBox: "0 0 24 24", fill: "none",
        stroke: color || "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round",
        "aria-hidden": true, style: { display: "block", flexShrink: 0, pointerEvents: "none" },
        dangerouslySetInnerHTML: { __html: ICONS[name] || '<circle cx="12" cy="12" r="8"/>' },
      });
    export const Markdown = ({ children }) => React.createElement("div", { style: { fontSize: 13, lineHeight: "20px", whiteSpace: "pre-wrap" } }, children);
    export const Loading = () => React.createElement("span", null, "加载中…");
    export const Modal = Object.assign(() => null, { Content: () => null });
    export const ScrollView = React.forwardRef(({ children, style, contentContainerStyle, ...rest }, ref) =>
      React.createElement("div", { ...rest, ref, style: { display: "flex", flexDirection: "column", overflowY: "auto", flex: 1, minHeight: 0, ...style, ...contentContainerStyle } }, children));
    export const copyText = async () => {};
    export const useToast = () => ({ show(m) { window.__harness?.toasts.push(m); }, error(m) { window.__harness?.toasts.push("ERR:" + m); } });
    export const useRpc = (contract) => (input) => window.__harness.invokeRpc(contract.name, input);
    export const useSubscription = (_contract, _input, onEvent) => { window.__harness.streamCb = onEvent; return { status: "live" }; };
    export const useComposers = () => [];
    export const defineRpc = (x) => x;
    export const defineSettings = (x) => x;
    export const defineSubscription = (x) => x;
  `;

  const entry = `
    import React, { useState, useEffect } from "react";
    import { createRoot } from "react-dom/client";
    import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
    import { WatchQueuePanel } from "./client/WatchQueuePanel";
    import { contributeWatchTimelineCards } from "./client/WatchTimelineCards";
    import { encodeWatchQuote } from "./shared/quote";
    import {
      mountWebTopTabs, updateWebTopTabsTheme, setWebQuoteDraft, locateWebWatchMessage, ensureWatchCardStyles,
    } from "./client/web";
    import {
      getActiveProjectFilter, getActiveQuoteDraft, setActiveProjectFilter, setActiveQuoteDraft,
      subscribeActiveQuoteDraft, subscribeLocateBotMessage, subscribeProjectFilter,
    } from "./client/watchCollabBus";

    const THEMES = {
      dark: {
        surface0: "#121518", surface1: "#181C20", surface2: "#252B33", border: "#2E353F",
        foreground: "#EDF0F5", foregroundMuted: "#949EAE", accent: "#916DB0", accentForeground: "#FFFFFF",
        statusSuccess: "#4ADE80", statusWarning: "#F59E0B", statusDanger: "#F87171",
      },
      light: {
        surface0: "#F7F8FA", surface1: "#FFFFFF", surface2: "#EEF1F5", border: "#D6DCE4",
        foreground: "#161B22", foregroundMuted: "#57606A", accent: "#7C4DA8", accentForeground: "#FFFFFF",
        statusSuccess: "#1A7F37", statusWarning: "#9A6700", statusDanger: "#CF222E",
      },
    };

    const PROJ_A = JSON.stringify([null, "wks_paseo_watch"]);
    const PROJ_B = JSON.stringify(["srv_mac", "wks_starcode"]);
    const PROJ_EMPTY = JSON.stringify([null, "wks_empty"]);

    const nowIso = new Date().toISOString();
    const stateData = {
      latestSeq: 12,
      unreadCount: 2,
      localHostLabel: "Windows-Main",
      counts: {
        running: 2, question: 1, permission: 1, failed: 0, completed: 0, totalActive: 2, openDecisions: 2,
        hosts: [
          { serverId: "local", hostLabel: "Windows-Main", running: 1, question: 1, permission: 0, failed: 0, completed: 0, totalActive: 1, authoritative: true },
          { serverId: "srv_mac", hostLabel: "Mac-Studio", running: 1, question: 0, permission: 1, failed: 0, completed: 0, totalActive: 1, authoritative: false },
        ],
      },
      events: [
        {
          id: "evt-perm-1", seq: 11, createdAt: nowIso, category: "permission",
          serverId: "srv_mac", hostLabel: "Mac-Studio", agentId: "ag-mac-1", agentTitle: "Starcode 后端构建",
          workspaceId: "wks_starcode", workspaceName: "starcode", provider: "codex",
          summary: "请求执行 npm run test 进行全量回归", handled: false,
          permission: { requestId: "req-1", title: "运行测试命令", toolName: "shell", resolved: false },
        },
        {
          id: "evt-q-1", seq: 10, createdAt: nowIso, category: "question",
          serverId: null, hostLabel: "Windows-Main", agentId: "ag-win-1", agentTitle: "Paseo Watch 验收",
          workspaceId: "wks_paseo_watch", workspaceName: "paseo-watch", provider: "codex",
          summary: "请确认是否同步更新离线缓存策略？", handled: false,
        },
      ],
      botMessages: [],
      botStatus: { running: false, botAgentId: "bot-1", botWorkspaceId: "bot", provider: "codex", model: "gpt-5", modeId: "full-access", thinkingOptionId: null, error: null },
      activeAgents: [],
      providers: [],
      memories: [],
    };

    let decisions = [
      {
        id: "dec-1", title: "发布窗口切分方案", prompt: "本轮 paseo-watch 四大协同能力已过测试，确认按哪个节奏合并到发布分支？",
        workspaceId: "wks_paseo_watch", workspaceName: "paseo-watch", projectKey: PROJ_A,
        sourceMessageId: "msg-bot-1", status: "open", createdAt: nowIso,
        options: [
          { id: "opt-a", label: "A · 全量验收通过后一次性合入 main", recommended: true },
          { id: "opt-b", label: "B · 先合入后端，前端留分支观察一天" },
        ],
      },
      {
        id: "dec-2", title: "Mac Wave 2 停滞处理策略", prompt: "Mac-Studio 上 starcode 测试进程卡住已超过 10 分钟，请选择处置方式：",
        serverId: "srv_mac", workspaceId: "wks_starcode", workspaceName: "starcode", projectKey: PROJ_B,
        sourceMessageId: "msg-bot-2", status: "open", createdAt: nowIso,
        options: [
          { id: "opt-restart", label: "重启任务并保留日志" },
          { id: "opt-wait", label: "继续等待并 15 分钟后巡检" },
        ],
      },
    ];

    const projects = [
      { projectKey: PROJ_A, workspaceId: "wks_paseo_watch", workspaceName: "paseo-watch", lastActivityAt: "2026-12-09T12:00:00.000Z", pendingCount: 1, openDecisions: 1 },
      { projectKey: PROJ_B, serverId: "srv_mac", workspaceId: "wks_starcode", workspaceName: "starcode", lastActivityAt: "2026-12-09T11:55:00.000Z", pendingCount: 1, openDecisions: 1 },
      { projectKey: PROJ_EMPTY, workspaceId: "wks_empty", workspaceName: "empty-sandbox", lastActivityAt: "2026-12-09T10:00:00.000Z", pendingCount: 0, openDecisions: 0 },
    ];

    const projectItemsByKey = {
      [PROJ_A]: {
        recent: [
          { messageId: "msg-bot-1", role: "assistant", projectKeys: [PROJ_A], snippetPreview: "paseo-watch 前端 F1-F3 方案已就绪，第二阶段按方案 B 落地或一次性合入请拍板。", text: "paseo-watch 前端 F1-F3 方案已就绪，第二阶段按方案 B 落地或一次性合入请拍板。", createdAt: "2026-12-09T11:50:00.000Z" },
          { messageId: "msg-quote-1", role: "user", projectKeys: [PROJ_A], quoteRef: { refId: "msg-bot-1", role: "assistant", kind: "reply", projectKey: PROJ_A, snippet: "第二阶段按方案 B 落地或一次性合入请拍板" }, snippetPreview: "按方案 A 一次性合入并附高清验收截图。", text: "按方案 A 一次性合入并附高清验收截图。", createdAt: "2026-12-09T11:52:00.000Z" },
          { messageId: "msg-card-1", role: "card", projectKeys: [PROJ_A], snippetPreview: "296/296 后端测试全部通过", text: "296/296 后端测试全部通过", card: { kind: "watch-forward", version: 1, data: { categoryLabel: "回合完成", agentTitle: "Codex 后端棒 1", body: "296/296 后端测试全部通过，契约已就绪。" } }, createdAt: "2026-12-09T11:55:00.000Z" },
        ],
        older: [
          { messageId: "msg-old-a", role: "user", projectKeys: [PROJ_A], snippetPreview: "启动 paseo-watch 四大协同能力设计。", text: "启动 paseo-watch 四大协同能力设计。", createdAt: "2026-12-09T10:30:00.000Z" },
        ],
      },
      [PROJ_B]: {
        recent: [
          { messageId: "msg-bot-2", role: "assistant", projectKeys: [PROJ_B], snippetPreview: "Mac Wave 2 停滞告警已触发，建议先确认进程日志再决定是否重启。", text: "Mac Wave 2 停滞告警已触发，建议先确认进程日志再决定是否重启。", createdAt: "2026-12-09T11:45:00.000Z" },
        ],
        older: [],
      },
      [PROJ_EMPTY]: { recent: [], older: [] },
    };

    const renderers = new Map();
    const fakeClient = {
      addTimelineTransformer() { return () => {}; },
      addTimelineRenderer(def) { renderers.set(def.kind, def.Component); return () => {}; },
    };
    contributeWatchTimelineCards(fakeClient, () => "local");
    const QuotedReplyComp = renderers.get("watch-quoted-reply");
    const ForwardCardComp = renderers.get("watch-forward");

    const harness = {
      toasts: [],
      rpcCalls: [],
      filledDrafts: [],
      permissionCalls: 0,
      failNextAnswer: false,
      delayAnswerMs: 0,
      failNextSendReply: false,
      failNextProjectLoad: false,
      extraProjects: [],
      streamCb: null,
      PROJ_A, PROJ_B, PROJ_EMPTY,
      pushLiveDecision(dec) {
        decisions.push(dec);
        harness.streamCb?.({ type: "decision_updated", seq: 99, decision: dec });
      },
      async invokeRpc(name, input) {
        harness.rpcCalls.push({ name, input });
        if (name === "watch.resolve-permission") {
          harness.permissionCalls++;
          return { ok: true };
        }
        if (name === "watch.get-state") {
          return { ...stateData, counts: { ...stateData.counts, openDecisions: decisions.filter(d => d.status === "open").length } };
        }
        if (name === "watch.get-project-thread") {
          if (harness.failNextProjectLoad) {
            harness.failNextProjectLoad = false;
            return { ok: false, error: "模拟网络超时，请重试", projects: [], decisions: [], items: [], totalCount: 0, hasMore: false };
          }
          const key = input?.projectKey;
          const allProjects = [...projects, ...harness.extraProjects];
          const openDecs = decisions.filter(d => d.status === "open" && (!key || d.projectKey === key));
          if (!key) {
            return { ok: true, projects: allProjects, decisions: openDecs, items: [], totalCount: 0, hasMore: false };
          }
          const bucket = projectItemsByKey[key] || { recent: [], older: [] };
          const offset = input?.offset || 0;
          if (offset === 0) {
            return {
              ok: true, projects: allProjects, decisions: openDecs, items: bucket.recent,
              totalCount: bucket.recent.length + bucket.older.length,
              hasMore: bucket.older.length > 0,
              nextOffset: bucket.older.length > 0 ? bucket.recent.length : undefined,
            };
          }
          return {
            ok: true, projects: allProjects, decisions: openDecs, items: bucket.older,
            totalCount: bucket.recent.length + bucket.older.length, hasMore: false,
          };
        }
        if (name === "watch.answer-decision") {
          if (harness.delayAnswerMs > 0) {
            const ms = harness.delayAnswerMs;
            harness.delayAnswerMs = 0;
            await new Promise(r => setTimeout(r, ms));
          }
          if (harness.failNextAnswer) {
            harness.failNextAnswer = false;
            return { ok: false, error: "观星 Bot 连接波动，请重试" };
          }
          const target = decisions.find(d => d.id === input.decisionId);
          if (!target) return { ok: false, error: "决策不存在" };
          target.status = "resolved";
          return { ok: true, decision: { ...target } };
        }
        if (name === "watch.dismiss-decision") {
          const target = decisions.find(d => d.id === input.decisionId);
          if (!target) return { ok: false, error: "决策不存在" };
          target.status = "dismissed";
          return { ok: true, decision: { ...target } };
        }
        if (name === "watch.send-bot-reply") {
          if (harness.failNextSendReply) {
            harness.failNextSendReply = false;
            return { ok: false, error: "模拟发送失败，请重试" };
          }
          const msgId = "msg-sent-" + harness.rpcCalls.length;
          if (input.projectKey && projectItemsByKey[input.projectKey]) {
            projectItemsByKey[input.projectKey].recent.push({
              messageId: msgId, role: "user", projectKeys: [input.projectKey],
              quoteRef: input.quoteRef, snippetPreview: input.replyText, text: input.replyText,
              createdAt: new Date().toISOString(),
            });
          }
          return { ok: true, messageId: msgId };
        }
        return { ok: true };
      },
    };
    window.__harness = harness;

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let currentThemeName = "dark";
    let setReactTheme = () => {};

    const tabs = mountWebTopTabs({
      serverId: "local",
      hostLabel: "Windows-Main",
      supportsSplit: true,
      onSelectBot() {},
      onSelectQueue() {},
      onOpenSettings() {},
      onSelectProject(k) { setActiveProjectFilter("local", k); },
      onLoadProjectThread: (input) => harness.invokeRpc("watch.get-project-thread", input),
      onSendBotReply: (input) => harness.invokeRpc("watch.send-bot-reply", input),
      onFillQuoteDraft: (quoteRef, draftText) => {
        const wire = encodeWatchQuote(quoteRef, draftText || "");
        harness.filledDrafts.push(wire);
        const inp = document.querySelector("[data-composer-input]");
        if (inp) { inp.value = wire; inp.focus(); }
      },
      onQuoteDraftChange: (d) => setActiveQuoteDraft(d),
    });
    tabs.update({
      botWorkspaceId: "bot",
      unreadCount: 2,
      openDecisions: 2,
      projects,
      theme: THEMES.dark,
    });
    subscribeProjectFilter(() => tabs.update({ activeProjectKey: getActiveProjectFilter("local") }));
    subscribeActiveQuoteDraft(() => {
      const d = getActiveQuoteDraft();
      if (d && !document.getElementById("paseo-watch-quote-bar")) setWebQuoteDraft(d);
    });
    subscribeLocateBotMessage((req) => locateWebWatchMessage(req.messageId, req.projectKey ?? null));

    window.__setTheme = (name) => {
      currentThemeName = name;
      const t = THEMES[name];
      document.documentElement.style.backgroundColor = t.surface0;
      document.body.style.backgroundColor = t.surface0;
      document.body.style.color = t.foreground;
      for (const el of document.querySelectorAll("[data-theme-surface1]")) {
        el.style.backgroundColor = t.surface1;
        el.style.borderColor = t.border;
      }
      for (const el of document.querySelectorAll("[data-theme-surface0]")) {
        el.style.backgroundColor = t.surface0;
        el.style.borderColor = t.border;
      }
      for (const el of document.querySelectorAll("[data-theme-surface2]")) {
        el.style.backgroundColor = t.surface2;
        el.style.borderColor = t.border;
      }
      updateWebTopTabsTheme(t);
      setReactTheme(name);
    };
    window.__setManyProjects = () => {
      harness.extraProjects = Array.from({ length: 8 }, (_, i) => ({
        projectKey: JSON.stringify([null, "wks_extra_" + i]),
        workspaceId: "wks_extra_" + i,
        workspaceName: "project-extra-" + (i + 1),
        lastActivityAt: "2026-12-09T09:0" + i + ":00.000Z",
        pendingCount: i % 2,
        openDecisions: 0,
      }));
      tabs.update({ projects: [...projects, ...harness.extraProjects] });
    };
    window.__setMacHeaderMode = (enabled) => {
      const winCtrl = document.querySelector('[data-testid="desktop-window-controls"]');
      const macToggle = document.querySelector('[data-testid="workspace-explorer-toggle"]');
      if (winCtrl) winCtrl.style.display = enabled ? "none" : "flex";
      if (macToggle) macToggle.style.display = enabled ? "flex" : "none";
      window.__paseoWatchSharedTabs?.render();
    };

    function NativeTimelineMount() {
      const [themeName, setThemeName] = useState(currentThemeName);
      useEffect(() => {
        ensureWatchCardStyles();
        const prev = setReactTheme;
        setReactTheme = (n) => { prev(n); setThemeName(n); };
      }, []);
      const colors = THEMES[themeName];
      const theme = { colors };
      const host = { id: "local", label: "Windows-Main" };
      return React.createElement(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: "12px" } },
        React.createElement(
          "div",
          { "data-message-id": "msg-bot-1", "data-testid": "assistant-message", style: { padding: "10px 12px", border: "1px solid " + colors.border, backgroundColor: colors.surface1 } },
          React.createElement("div", { style: { fontSize: "11.5px", fontWeight: 600, color: colors.accent, marginBottom: "4px" } }, "观星 Bot"),
          React.createElement("p", { style: { margin: 0, fontSize: "13px", lineHeight: "20px" } }, "paseo-watch 四大协同能力已准备就绪。第二阶段按方案 B 落地或一次性合入 main，请结合右侧待拍板卡片做最终确认。"),
        ),
        React.createElement(
          "div",
          { "data-message-id": "msg-fwd-1", "data-plugin-row": "true" },
          React.createElement(ForwardCardComp, {
            agentId: "bot-1", timestamp: new Date(), theme, host, layout: { compact: false, platform: "web" },
            item: {
              type: "plugin", kind: "watch-forward", version: 1,
              data: {
                category: "completed", categoryLabel: "回合完成", sourceKind: "callback",
                hostLabel: "Windows-Main", workspaceName: "paseo-watch", projectKey: PROJ_A,
                agentId: "ag-codex-1", agentTitle: "Codex 后端棒 1",
                body: "296/296 后端单测全部通过，四项契约与防风暴节流已就绪。", rawText: "",
              },
            },
          }),
        ),
        React.createElement(
          "div",
          { "data-message-id": "msg-quoted-live", "data-plugin-row": "true" },
          React.createElement(QuotedReplyComp, {
            agentId: "bot-1", timestamp: new Date(), theme, host, layout: { compact: false, platform: "web" },
            item: {
              type: "plugin", kind: "watch-quoted-reply", version: 1,
              data: {
                quoteRef: { refId: "msg-bot-1", role: "assistant", kind: "reply", projectKey: PROJ_A, snippet: "第二阶段按方案 B 落地或一次性合入 main，请结合右侧待拍板卡片做最终确认。" },
                replyText: "按方案 A 一次性合入，顺便把 KFL 2.1.0 真机高清验收截图一起补齐。",
                rawText: "",
              },
            },
          }),
        ),
        React.createElement(
          "div",
          { "data-message-id": "msg-quoted-virtual", "data-plugin-row": "true" },
          React.createElement(QuotedReplyComp, {
            agentId: "bot-1", timestamp: new Date(), theme, host, layout: { compact: false, platform: "web" },
            item: {
              type: "plugin", kind: "watch-quoted-reply", version: 1,
              data: {
                quoteRef: { refId: "msg-old-virtualized", role: "assistant", kind: "reply", projectKey: PROJ_A, snippet: "这是一条已被虚拟化移出可视区的历史决策背景摘录，点击后将原地展开完整摘录并允许直达所属项目视图。" },
                replyText: "确认沿用这条历史约定。",
                rawText: "",
              },
            },
          }),
        ),
        React.createElement(
          "div",
          { "data-message-id": "msg-bot-2", "data-testid": "assistant-message", style: { padding: "10px 12px", border: "1px solid " + colors.border, backgroundColor: colors.surface1 } },
          React.createElement("div", { style: { fontSize: "11.5px", fontWeight: 600, color: colors.accent, marginBottom: "4px" } }, "观星 Bot · Mac-Studio"),
          React.createElement("p", { style: { margin: 0, fontSize: "13px", lineHeight: "20px" } }, "已收到 Mac Wave 2 停滞告警并挂出待拍板卡片，等待你的处置指示。"),
        ),
      );
    }

    function DockMount() {
      const [themeName, setThemeName] = useState(currentThemeName);
      useEffect(() => {
        const prev = setReactTheme;
        setReactTheme = (n) => { prev(n); setThemeName(n); };
      }, []);
      return React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(WatchQueuePanel, {
          theme: { colors: THEMES[themeName] },
          host: { id: "local", label: "Windows-Main" },
          layout: { compact: false, platform: "web" },
          params: { workspaceId: "bot" },
          dockMode: true,
          onOpenSettings() {},
        }),
      );
    }

    createRoot(document.getElementById("native-timeline-react")).render(React.createElement(NativeTimelineMount));
    createRoot(document.getElementById("dock-react")).render(React.createElement(DockMount));
  `;

  try {
    const out = await build({
      stdin: { contents: entry, loader: "tsx", resolveDir },
      bundle: true,
      write: false,
      platform: "browser",
      format: "iife",
      logLevel: "silent",
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [
        {
          name: "major-ux-shim",
          setup(b) {
            b.onResolve({ filter: /^react-native$/ }, () => ({ path: "rn", namespace: "shim" }));
            b.onResolve({ filter: /^@getpaseo\/plugin(?:\/client(?:\/ui)?)?$/ }, () => ({
              path: "paseo",
              namespace: "shim",
            }));
            b.onLoad({ filter: /^rn$/, namespace: "shim" }, () => ({ contents: rnShim, loader: "jsx", resolveDir }));
            b.onLoad({ filter: /^paseo$/, namespace: "shim" }, () => ({ contents: paseoShim, loader: "jsx", resolveDir }));
          },
        },
      ],
    });
    return out.outputFiles[0].text;
  } finally {
    await stop();
  }
}

const HTML_SHELL = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: #121518; color: #EDF0F5; font: 13px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  .shell, .workspace-row { display: flex; min-width: 0; height: 100%; }
  .workspace-row { flex: 1; min-width: 0; }
  [data-testid="desktop-sidebar"] { flex: 0 0 210px; background: #181C20; border-right: 1px solid #2E353F; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
  [data-testid="workspace-pane-main"] { flex: 1 1 0%; min-width: 0; height: 100%; display: flex; flex-direction: column; position: relative; }
  .header-row { display: flex; flex-direction: row; align-items: center; justify-content: space-between; height: 36px; padding: 0 12px; background: #181C20; border-bottom: 1px solid #2E353F; }
  [data-testid="agent-chat-scroll"] { flex: 1 1 0%; min-height: 0; overflow-y: auto; padding: 14px 16px; }
  [data-testid="message-input-root"] { flex: 0 0 auto; padding: 10px 14px; border-top: 1px solid #2E353F; background: #181C20; display: flex; gap: 8px; }
  [data-composer-input] { flex: 1; height: 36px; padding: 8px 10px; border: 1px solid #2E353F; background: #121518; color: inherit; font: inherit; resize: none; outline: none; }
  #file-explorer-gesture-host-bot { width: 420px; flex-shrink: 0; min-width: 0; border-left: 1px solid #2E353F; background: #121518; display: flex; flex-direction: column; }
  [data-testid="workspace-explorer-sidebar"] { display: flex; flex-direction: column; height: 100%; min-width: 0; }
  #dock-react { display: flex; flex-direction: column; flex: 1; min-height: 0; min-width: 0; }
  [data-testid="desktop-window-controls"] { position: fixed; top: 0; right: 0; width: 112px; height: 36px; display: flex; align-items: center; justify-content: space-around; background: #252B33; border-left: 1px solid #2E353F; z-index: 900; font-size: 12px; }
  [data-testid="workspace-explorer-toggle"] { position: fixed; top: 5px; right: 10px; width: 26px; height: 26px; display: none; align-items: center; justify-content: center; background: #252B33; border: 1px solid #2E353F; color: inherit; z-index: 900; }
  @media (max-width: 1000px) { [data-testid="desktop-sidebar"] { display: none; } }
  @media (max-width: 639.98px) { [data-testid="desktop-window-controls"] { display: none; } .header-row { height: 48px; padding: 0 10px; } }
</style>
<body>
  <div class="shell">
    <aside data-testid="desktop-sidebar" data-theme-surface1="1">
      <div style="font-weight:700;font-size:13px;">Paseo</div>
      <div style="padding:6px 8px;border:1px solid #916DB0;font-weight:600;font-size:12px;">观星台 · Stargaze</div>
    </aside>
    <div class="workspace-row">
      <div data-testid="workspace-pane-main">
        <div>
          <header data-testid="composer-dock-header">
            <div class="header-row" data-theme-surface1="1">
              <button type="button" data-testid="menu-button">☰</button>
              <span data-testid="plugin-surface-title">观星台</span>
            </div>
          </header>
          <div class="agent-tabs">原生标签</div>
        </div>
        <div data-testid="agent-chat-scroll">
          <div style="height: 560px; padding: 10px 12px; border: 1px dashed rgba(148,158,174,0.28); margin-bottom: 12px; font-size: 12px; opacity: 0.72;">
            （上方历史对话占位区，用于校验项目切换往返时 scrollTop 精确保持）
          </div>
          <div id="native-timeline-react"></div>
        </div>
        <div data-testid="message-input-root" data-theme-surface1="1">
          <textarea data-composer-input placeholder="向观星 Bot 发话…" data-theme-surface0="1"></textarea>
        </div>
      </div>
      <aside id="file-explorer-gesture-host-bot" data-theme-surface0="1">
        <div data-testid="workspace-explorer-sidebar">
          <div>Changes | Files</div>
          <div id="dock-react"></div>
        </div>
      </aside>
    </div>
  </div>
  <div data-testid="desktop-window-controls" data-theme-surface2="1"><span>−</span><span>□</span><span>×</span></div>
  <button type="button" data-testid="workspace-explorer-toggle" aria-label="macOS 侧栏切换">◫</button>
  <script src="/bundle.js"></script>
</body>`;

async function auditIconCenteringAndZeroOutline(page, selectors) {
  return page.evaluate((sels) => {
    const iconDrifts = [];
    const outlineViolations = [];
    for (const sel of sels) {
      for (const el of document.querySelectorAll(sel)) {
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        el.focus?.();
        const focused = getComputedStyle(el);
        if (focused.outlineStyle !== "none" && focused.outlineWidth !== "0px") {
          outlineViolations.push({ sel, outlineStyle: focused.outlineStyle, outlineWidth: focused.outlineWidth });
        }
        if (focused.boxShadow && focused.boxShadow !== "none") {
          outlineViolations.push({ sel, boxShadow: focused.boxShadow });
        }
        const svgs = el.querySelectorAll("svg");
        const hasText = (el.textContent || "").trim().length > 0;
        if (svgs.length === 1 && !hasText) {
          const sRect = svgs[0].getBoundingClientRect();
          const dx = Math.abs((sRect.left + sRect.width / 2) - (rect.left + rect.width / 2));
          const dy = Math.abs((sRect.top + sRect.height / 2) - (rect.top + rect.height / 2));
          iconDrifts.push({ sel, dx: Number(dx.toFixed(2)), dy: Number(dy.toFixed(2)) });
        }
      }
    }
    return { iconDrifts, outlineViolations };
  }, selectors);
}

test(
  "Major UX F1-F3 real-Chromium E2E: pinned decision cards, selection/hover quotes & jump-back, 36px project filter & focused thread, dark/light, wide/narrow, ALN-21 & zero outline",
  { skip: !chrome && "Set CHROME_BIN to a Chromium executable", timeout: 180000 },
  async (t) => {
    let server, browserServer, browser, browserProfile;
    const ownedPids = new Set();
    const ports = [];
    const captureTree = async () => {
      if (!browserServer) return;
      ownedPids.add(browserServer.process().pid);
      const ps = await processTree();
      for (let old = -1; old !== ownedPids.size; ) {
        old = ownedPids.size;
        for (const p of ps) if (ownedPids.has(p.ParentProcessId)) ownedPids.add(p.ProcessId);
      }
    };
    t.after(async () => {
      const cleanupErrors = [];
      const clean = async (fn) => {
        try {
          await fn();
        } catch (err) {
          cleanupErrors.push(err.message);
        }
      };
      await clean(captureTree);
      await clean(() => browser?.close());
      await clean(() => browserServer?.close());
      await clean(async () => {
        if (server) {
          server.closeAllConnections();
          await new Promise((r) => server.close(r));
        }
      });
      for (const port of ports) await clean(() => assert.rejects(fetch(`http://127.0.0.1:${port}`)));
      await clean(async () => {
        if (browserServer) assert.notEqual(browserServer.process().exitCode, null);
      });
      await clean(async () => {
        if (browserProfile) assert.equal(existsSync(browserProfile), false, "Chromium profile survived");
      });
      await clean(async () =>
        assert.deepEqual(
          (await processTree()).filter((p) => ownedPids.has(p.ProcessId)),
          [],
          "owned Chromium process survived",
        ),
      );
      assert.deepEqual(cleanupErrors, []);
    });

    const jsBundle = await bundleMajorUxApp();
    server = createServer((req, res) => {
      const isJs = req.url === "/bundle.js";
      res
        .writeHead(200, { "content-type": isJs ? "application/javascript; charset=utf-8" : "text/html; charset=utf-8" })
        .end(isJs ? jsBundle : HTML_SHELL);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    ports.push(server.address().port);

    browserServer = await chromium.launchServer({ executablePath: chrome, headless: true });
    browserProfile = browserServer
      .process()
      .spawnargs.find((a) => a.startsWith("--user-data-dir="))
      ?.slice("--user-data-dir=".length);
    ports.push(Number(new URL(browserServer.wsEndpoint()).port));

    browser = await chromium.connect(browserServer.wsEndpoint());
    await captureTree();

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: REVIEW_DIR ? 2 : 1,
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") pageErrors.push(m.text());
    });

    if (REVIEW_DIR) await mkdir(REVIEW_DIR, { recursive: true });

    await page.goto(`http://127.0.0.1:${ports[0]}/h/local/workspace/bot`);
    await page.waitForSelector('[data-testid="pw-decision-section"]');
    await page.waitForSelector('[data-testid="paseo-watch-project-filter"]');
    await page.waitForTimeout(120);

    // Scroll native timeline down to real messages so overview screenshots show active conversation clearly
    await page.evaluate(() => {
      const s = document.querySelector('[data-testid="agent-chat-scroll"]');
      if (s) s.scrollTop = 520;
    });
    await page.waitForTimeout(80);

    // 1. Capture Dark & Light wide overviews (before mutating decisions)
    if (REVIEW_DIR) {
      await page.screenshot({ path: join(REVIEW_DIR, "01-dark-overview-wide.png") });
      await page.evaluate(() => window.__setTheme("light"));
      await page.waitForTimeout(100);
      await page.screenshot({ path: join(REVIEW_DIR, "02-light-overview-wide.png") });
      await page.evaluate(() => window.__setTheme("dark"));
      await page.waitForTimeout(80);
    }

    // 2. Verify F1 visual contract: pinned above events, full 1px accent border (no left stripe), 0px hover shift
    const f1Visual = await page.evaluate(() => {
      const section = document.querySelector('[data-testid="pw-decision-section"]');
      const card = document.querySelector('[data-testid="pw-decision-card"]');
      const firstEvent = document.querySelector('[data-testid="pw-event-card"]');
      const cs = getComputedStyle(card);
      const actions = card.querySelector('[data-testid="pw-decision-actions"]');
      return {
        sectionText: section.textContent,
        aboveEvents: !firstEvent || section.getBoundingClientRect().bottom <= firstEvent.getBoundingClientRect().top + 2,
        borders: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth],
        borderColor: cs.borderTopColor,
        restOpacity: getComputedStyle(actions).opacity,
        beforeRect: card.getBoundingClientRect().toJSON(),
      };
    });
    assert.match(f1Visual.sectionText, /待拍板 · 2/);
    assert.equal(f1Visual.aboveEvents, true);
    assert.deepEqual(f1Visual.borders, ["1px", "1px", "1px", "1px"], "decision card must use 1px full border, zero left stripe");
    assert.equal(f1Visual.restOpacity, "0");

    // Hover decision card -> 0px shift & Tier 2 actions revealed
    const firstCard = page.locator('[data-testid="pw-decision-card"]').first();
    await firstCard.hover();
    await page.waitForTimeout(180);
    const hoverCheck = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="pw-decision-card"]');
      const actions = card.querySelector('[data-testid="pw-decision-actions"]');
      return {
        hoverOpacity: getComputedStyle(actions).opacity,
        afterRect: card.getBoundingClientRect().toJSON(),
      };
    });
    assert.equal(hoverCheck.hoverOpacity, "1");
    assert.equal(Math.abs(hoverCheck.afterRect.height - f1Visual.beforeRect.height), 0, "hover actions caused layout shift");

    // Capture decision card close-up with 1st card hovered and 2nd card expanded reply + selected option
    await page.locator('[data-testid="pw-decision-card"]').nth(1).locator('[data-testid="pw-decision-expand-reply"]').click();
    await page.locator('[data-testid="pw-decision-option-opt-restart"]').click();
    await page.locator('[data-testid="pw-decision-reply-input"]').fill("顺便保留最后 200 行构建日志");
    await firstCard.hover();
    await page.waitForTimeout(160);
    if (REVIEW_DIR) {
      const dockBox = await page.locator('[data-testid="pw-decision-section"]').boundingBox();
      if (dockBox) {
        await page.screenshot({
          path: join(REVIEW_DIR, "03-decision-card-states.png"),
          clip: {
            x: Math.max(0, dockBox.x - 4),
            y: Math.max(0, dockBox.y - 4),
            width: Math.min(1440 - dockBox.x + 4, dockBox.width + 8),
            height: Math.min(900 - dockBox.y + 4, dockBox.height + 12),
          },
        });
      }
    }
    const microCrops = [];
    const captureCrop = async (label, selector) => {
      if (!REVIEW_DIR) return;
      const loc = page.locator(selector).first();
      if ((await loc.count()) === 0) return;
      const box = await loc.boundingBox();
      if (!box || box.width <= 0 || box.height <= 0) return;
      const pad = 6;
      const buf = await page.screenshot({
        clip: {
          x: Math.max(0, box.x - pad),
          y: Math.max(0, box.y - pad),
          width: Math.min(1440 - Math.max(0, box.x - pad), box.width + pad * 2),
          height: Math.min(900 - Math.max(0, box.y - pad), box.height + pad * 2),
        },
      });
      microCrops.push({ label, dataUrl: `data:image/png;base64,${buf.toString("base64")}`, w: Math.round(box.width + pad * 2), h: Math.round(box.height + pad * 2) });
    };
    await captureCrop("决策卡定位原消息按钮", '[data-testid="pw-decision-locate-btn"]');
    await captureCrop("决策卡忽略销项按钮", '[data-testid="pw-decision-dismiss-btn"]');
    const decAudit = await auditIconCenteringAndZeroOutline(page, [
      '[data-testid="pw-decision-locate-btn"]',
      '[data-testid="pw-decision-dismiss-btn"]',
      '[data-testid="pw-decision-option-opt-a"]',
      '[data-testid="pw-decision-reply-input"]',
      '[data-testid="pw-decision-send-btn"]',
    ]);
    assert.deepEqual(decAudit.outlineViolations, [], `decision card outline found: ${JSON.stringify(decAudit.outlineViolations)}`);
    for (const d of decAudit.iconDrifts) {
      assert.ok(d.dx <= 0.5 && d.dy <= 0.5, `ALN-21 centering drift > 0.5px on ${d.sel}: dx=${d.dx}, dy=${d.dy}`);
    }

    // Test F1 Locate Original Message on decision card 1 -> flashes msg-bot-1 with zero outline
    await firstCard.locator('[data-testid="pw-decision-locate-btn"]').click();
    await page.waitForTimeout(80);
    const locatedFlash = await page.evaluate(() => {
      const row = document.querySelector('[data-message-id="msg-bot-1"]');
      const cs = getComputedStyle(row);
      return { flash: row?.getAttribute("data-pw-msg-flash"), outline: cs.outlineStyle };
    });
    assert.equal(locatedFlash.flash, "1");
    assert.equal(locatedFlash.outline, "none");

    // Test F1 double-click lock + failure retention + success auto-resolve on decision card 1
    await page.evaluate(() => {
      window.__harness.delayAnswerMs = 120;
      window.__harness.failNextAnswer = true;
    });
    const optA = page.locator('[data-testid="pw-decision-option-opt-a"]');
    await optA.click();
    await optA.click({ force: true }); // rapid double click while in-flight
    await page.waitForSelector('[data-testid="pw-decision-error"]');
    const doubleClickCount = await page.evaluate(
      () => window.__harness.rpcCalls.filter((c) => c.name === "watch.answer-decision").length,
    );
    assert.equal(doubleClickCount, 1, "double-click lock must prevent duplicate answer-decision RPC");
    assert.equal(await page.locator('[data-testid="pw-decision-card"]').count(), 2, "failed answer must retain card");

    // Retry opt-a -> succeeds & auto-resolves card 1
    await optA.click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="pw-decision-card"]').length === 1);

    // Submit expanded option + text combo on card 2
    await page.locator('[data-testid="pw-decision-send-btn"]').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="pw-decision-card"]').length === 0);
    const comboCall = await page.evaluate(() =>
      window.__harness.rpcCalls.filter((c) => c.name === "watch.answer-decision").at(-1),
    );
    assert.equal(comboCall.input.optionId, "opt-restart");
    assert.equal(comboCall.input.replyText, "顺便保留最后 200 行构建日志");
    assert.equal(await page.evaluate(() => window.__harness.permissionCalls), 0, "decision cards must never touch permission RPC");

    // Push a live decision_updated stream event and verify hover dismiss calls watch.dismiss-decision
    await page.evaluate(() => {
      window.__harness.pushLiveDecision({
        id: "dec-live-3", title: "是否清理临时预览环境", prompt: "可按需忽略该项",
        workspaceId: "wks_paseo_watch", workspaceName: "paseo-watch", projectKey: window.__harness.PROJ_A,
        status: "open", createdAt: new Date().toISOString(), options: [],
      });
    });
    await page.waitForSelector('[data-testid="pw-decision-card"]');
    await page.locator('[data-testid="pw-decision-card"]').first().hover();
    await page.waitForTimeout(180);
    await page.locator('[data-testid="pw-decision-dismiss-btn"]').first().click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="pw-decision-card"]').length === 0);
    assert.ok(
      await page.evaluate(() => window.__harness.rpcCalls.some((c) => c.name === "watch.dismiss-decision" && c.input.decisionId === "dec-live-3")),
      "dismiss button must invoke watch.dismiss-decision",
    );

    // 3. Test F2: Text selection (<2 chars ignored, >=2 chars shows [ 引用 ]), quote bar Enter + error retention + 填入主框 + Esc + hover quote + jump-back + virtualized fallback
    await page.evaluate(() => {
      const p = document.querySelector('[data-message-id="msg-bot-1"] p');
      const r = document.createRange();
      r.setStart(p.firstChild, 0);
      r.setEnd(p.firstChild, 1);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await page.waitForTimeout(80);
    assert.equal(
      await page.evaluate(() => {
        const b = document.getElementById("paseo-watch-selection-quote-btn");
        return !b || getComputedStyle(b).display === "none";
      }),
      true,
      "1-char selection must not show quote bubble",
    );

    // Select >=2 chars inside msg-bot-1
    await page.evaluate(() => {
      const p = document.querySelector('[data-message-id="msg-bot-1"] p');
      const text = p.firstChild.textContent;
      const idx = text.indexOf("第二阶段按方案 B 落地");
      const r = document.createRange();
      r.setStart(p.firstChild, idx);
      r.setEnd(p.firstChild, idx + "第二阶段按方案 B 落地".length);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await page.waitForSelector('#paseo-watch-selection-quote-btn', { state: "visible" });
    await captureCrop("划选浮动引用气泡", '#paseo-watch-selection-quote-btn');

    // Also test virtualized fallback expand on msg-quoted-virtual before shooting 04
    await page.locator('[data-message-id="msg-quoted-virtual"] [data-testid="pw-quote-jump-box"]').click();
    await page.waitForSelector('[data-testid="pw-quote-virtualized-fallback"]');

    // Click [ 引用 ] -> opens compact single-line Quote Preview Bar right above native composer
    await page.locator('#paseo-watch-selection-quote-btn').click();
    await page.waitForSelector('[data-testid="paseo-watch-quote-bar"]');
    const quoteInput = page.locator('[data-testid="paseo-watch-quote-quick-input"]');
    await quoteInput.fill("这段按方案 A 执行");

    // Re-trigger selection briefly just for rich 04 screenshot showing quote bar + virtualized fallback + hover quote icon
    await page.locator('[data-message-id="msg-bot-2"]').hover();
    await page.waitForSelector('#paseo-watch-hover-quote-btn', { state: "visible" });
    if (REVIEW_DIR) {
      await page.screenshot({ path: join(REVIEW_DIR, "04-selection-quote-and-bar.png") });
    }

    // Collect VER-1b 3x zoomed close-up crops while controls are visible!
    await captureCrop("顶栏项目筛选按钮", '[data-testid="paseo-watch-project-filter"]');
    await captureCrop("悬停整条引用按钮", '#paseo-watch-hover-quote-btn');
    await captureCrop("引用条直发按钮", '[data-testid="paseo-watch-quote-send-btn"]');
    await captureCrop("引用条填入主框按钮", '[data-testid="paseo-watch-quote-fill-btn"]');
    await captureCrop("引用条取消按钮", '[data-testid="paseo-watch-quote-close-btn"]');

    // Audit ALN-21 single-icon centering <=0.5px & zero outline across visible F2/F3 controls
    const audit1 = await auditIconCenteringAndZeroOutline(page, [
      '[data-testid="paseo-watch-project-filter"]',
      '#paseo-watch-hover-quote-btn',
      '[data-testid="paseo-watch-quote-send-btn"]',
      '[data-testid="paseo-watch-quote-fill-btn"]',
      '[data-testid="paseo-watch-quote-close-btn"]',
      '[data-testid="paseo-watch-dock-toggle"]',
      '[data-testid="paseo-watch-split-settings"]',
    ]);
    assert.deepEqual(audit1.outlineViolations, [], `outline/shadow found: ${JSON.stringify(audit1.outlineViolations)}`);
    for (const d of audit1.iconDrifts) {
      assert.ok(d.dx <= 0.5 && d.dy <= 0.5, `ALN-21 centering drift > 0.5px on ${d.sel}: dx=${d.dx}, dy=${d.dy}`);
    }

    // Test Quote Bar failure retention + direct Enter submit
    await page.evaluate(() => { window.__harness.failNextSendReply = true; });
    await quoteInput.press("Enter");
    await page.waitForSelector('[data-testid="paseo-watch-quote-error"]');
    assert.equal(await quoteInput.inputValue(), "这段按方案 A 执行", "failed quote reply must retain draft");

    await quoteInput.press("Enter");
    await page.waitForSelector('[data-testid="paseo-watch-quote-bar"]', { state: "detached" });
    const sentQuote = await page.evaluate(() =>
      window.__harness.rpcCalls.filter((c) => c.name === "watch.send-bot-reply").at(-1),
    );
    assert.equal(sentQuote.input.replyText, "这段按方案 A 执行");
    assert.equal(sentQuote.input.quoteRef.refId, "msg-bot-1");

    // Hover quote button -> click -> 填入主框 writes encoded quote into native composer
    await page.locator('[data-message-id="msg-bot-2"]').hover();
    await page.waitForSelector('#paseo-watch-hover-quote-btn', { state: "visible" });
    await page.locator('#paseo-watch-hover-quote-btn').click();
    await page.waitForSelector('[data-testid="paseo-watch-quote-bar"]');
    await page.locator('[data-testid="paseo-watch-quote-fill-btn"]').click();
    await page.waitForSelector('[data-testid="paseo-watch-quote-bar"]', { state: "detached" });
    const composerVal = await page.locator("[data-composer-input]").inputValue();
    assert.match(composerVal, /^\[星台引用 refId=msg-bot-2/);

    // Re-open quote bar -> Esc closes and restores focus cleanly
    await page.locator('[data-message-id="msg-bot-1"]').hover();
    await page.locator('#paseo-watch-hover-quote-btn').click();
    await page.waitForSelector('[data-testid="paseo-watch-quote-bar"]');
    await page.locator('[data-testid="paseo-watch-quote-quick-input"]').press("Escape");
    await page.waitForSelector('[data-testid="paseo-watch-quote-bar"]', { state: "detached" });

    // Click live watch-quoted-reply card -> scrolls & flashes msg-bot-1
    await page.locator('[data-message-id="msg-quoted-live"] [data-testid="pw-quote-jump-box"]').click();
    await page.waitForTimeout(80);
    assert.equal(
      await page.evaluate(() => document.querySelector('[data-message-id="msg-bot-1"]')?.getAttribute("data-pw-msg-flash")),
      "1",
    );

    // 4. Test F3: 36px Project Filter Dropdown (>8 search box!), error/retry, empty state, pagination nextOffset, auto-inherited projectKey, scrollTop round-trip
    const beforeScroll = await page.evaluate(() => {
      const scroller = document.querySelector('[data-testid="agent-chat-scroll"]');
      scroller.scrollTop = 180;
      window.__setManyProjects();
      return scroller.scrollTop;
    });
    assert.ok(Math.abs(beforeScroll - 180) <= 2, `fixture did not scroll to 180: ${beforeScroll}`);
    await page.locator('[data-testid="paseo-watch-project-filter"]').click();
    await page.waitForSelector('[data-testid="paseo-watch-project-search"]');
    await page.locator('[data-testid="paseo-watch-project-search"]').fill("paseo-watch");
    await page.waitForTimeout(50);
    assert.equal(await page.locator('#paseo-watch-project-dropdown [role="option"]').count(), 1);

    // Select PROJ_A with simulated error first -> verify error state + retry
    await page.evaluate(() => { window.__harness.failNextProjectLoad = true; });
    await page.locator('#paseo-watch-project-dropdown [role="option"]').first().click();
    await page.waitForSelector('[data-testid="paseo-watch-project-error"]');
    await page.locator('[data-testid="paseo-watch-project-error"] button', { hasText: "重试" }).click();
    await page.waitForSelector('[data-testid="paseo-watch-project-load-more"]');

    // Capture 05 screenshot: Project Focused View + top bar active project + clear button + right Dock preserved
    await captureCrop("顶栏清除项目筛选按钮", '[data-testid="paseo-watch-project-clear"]');
    await captureCrop("项目视图刷新按钮", '[data-testid="paseo-watch-project-refresh"]');
    await captureCrop("项目视图发送按钮", '[data-testid="paseo-watch-project-composer-send"]');
    if (REVIEW_DIR) {
      await page.screenshot({ path: join(REVIEW_DIR, "05-project-filter-and-thread.png") });
    }

    // Verify ALN-21 centering on project clear / refresh / send buttons
    const audit2 = await auditIconCenteringAndZeroOutline(page, [
      '[data-testid="paseo-watch-project-clear"]',
      '[data-testid="paseo-watch-project-refresh"]',
      '[data-testid="paseo-watch-project-composer-send"]',
    ]);
    assert.deepEqual(audit2.outlineViolations, []);
    for (const d of audit2.iconDrifts) {
      assert.ok(d.dx <= 0.5 && d.dy <= 0.5, `ALN-21 centering drift > 0.5px on ${d.sel}: dx=${d.dx}, dy=${d.dy}`);
    }

    // Load older page (nextOffset)
    await page.locator('[data-testid="paseo-watch-project-load-more"]').click();
    await page.waitForSelector('#paseo-watch-project-thread [data-message-id="msg-old-a"]');

    // Send reply inside Project A -> auto-inherits projectKey!
    const ptInput = page.locator('[data-testid="paseo-watch-project-composer-input"]');
    await ptInput.fill("继续执行 F4 验收");
    await ptInput.press("Enter");
    await page.waitForFunction(() =>
      window.__harness.rpcCalls.some((c) => c.name === "watch.send-bot-reply" && c.input.replyText === "继续执行 F4 验收"),
    );
    const projReplyCall = await page.evaluate(() =>
      window.__harness.rpcCalls.find((c) => c.name === "watch.send-bot-reply" && c.input.replyText === "继续执行 F4 验收"),
    );
    assert.equal(projReplyCall.input.projectKey, await page.evaluate(() => window.__harness.PROJ_A));

    // Switch to empty project -> verify empty state + "切回全部" restores native scrollTop
    await page.locator('[data-testid="paseo-watch-project-filter"]').click();
    await page.locator('[data-testid="paseo-watch-project-search"]').fill("empty-sandbox");
    await page.locator('#paseo-watch-project-dropdown [role="option"]').first().click();
    await page.waitForSelector('[data-testid="paseo-watch-project-empty"]');
    await page.locator('[data-testid="paseo-watch-project-empty"] button', { hasText: "切回全部" }).click();
    await page.waitForSelector('#paseo-watch-project-thread', { state: "detached" });
    await page.waitForTimeout(80);
    const restoredScroll = await page.evaluate(() => document.querySelector('[data-testid="agent-chat-scroll"]').scrollTop);
    assert.ok(Math.abs(restoredScroll - 180) <= 2, `native scrollTop lost on return: ${restoredScroll}`);

    // 5. Verify macOS floating workspace-explorer-toggle clearance & Narrow 760px + Mobile 390px zero overflow
    await page.evaluate(() => {
      const inp = document.querySelector("[data-composer-input]");
      if (inp) inp.value = "";
      window.__setMacHeaderMode(true);
    });
    await page.setViewportSize({ width: 760, height: 844 });
    await page.waitForTimeout(160);
    const macClearance = await page.evaluate(() => {
      const bar = document.getElementById("paseo-watch-web-top-tabs");
      const toggle = document.querySelector('[data-testid="workspace-explorer-toggle"]');
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        barRight: bar.getBoundingClientRect().right,
        toggleLeft: toggle.getBoundingClientRect().left,
      };
    });
    assert.equal(macClearance.overflow, false, "horizontal overflow at 760px");
    assert.ok(macClearance.barRight <= macClearance.toggleLeft - 8, `top bar overlapped macOS toggle: ${macClearance.barRight} vs ${macClearance.toggleLeft}`);
    if (REVIEW_DIR) {
      await page.screenshot({ path: join(REVIEW_DIR, "06-narrow-760-and-macos-header.png") });
    }

    await page.evaluate(() => window.__setMacHeaderMode(false));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(140);
    const mobileCheck = await page.evaluate(() => {
      const bar = document.getElementById("paseo-watch-web-top-tabs");
      const botTab = bar.querySelector('[aria-label="切换到星台对话"]');
      const queueTab = bar.querySelector('[aria-label="切换到待关注队列"]');
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        botW: botTab.getBoundingClientRect().width,
        queueW: queueTab.getBoundingClientRect().width,
      };
    });
    assert.equal(mobileCheck.overflow, false, "horizontal overflow at 390px");
    assert.ok(mobileCheck.botW >= 72 && mobileCheck.queueW >= 72, `mobile tabs squeezed: bot=${mobileCheck.botW}, queue=${mobileCheck.queueW}`);

    // 6. Compose VER-1b 3x zoomed contact sheet if capturing review screenshots
    if (REVIEW_DIR && microCrops.length > 0) {
      const sheetPage = await context.newPage();
      await sheetPage.setViewportSize({ width: 1080, height: 680 });
      const cardsHtml = microCrops
        .map(
          (c) => `
          <div style="border:1px solid #2E353F;background:#181C20;padding:12px;display:flex;flex-direction:column;gap:8px;align-items:center;">
            <div style="font-size:12px;font-weight:600;color:#EDF0F5;">${c.label} (3×)</div>
            <div style="padding:10px;background:#121518;border:1px solid #2E353F;display:flex;align-items:center;justify-content:center;">
              <img src="${c.dataUrl}" style="width:${c.w * 3}px;height:${c.h * 3}px;image-rendering:pixelated;display:block;" />
            </div>
          </div>`,
        )
        .join("");
      await sheetPage.setContent(
        `<!doctype html><meta charset="utf-8"><body style="margin:0;padding:20px;background:#121518;color:#EDF0F5;font:13px sans-serif;">
          <div style="font-size:15px;font-weight:700;margin-bottom:14px;">KFL 2.1.0 VER-1b 3× Micro-Control Inspection Sheet</div>
          <div style="display:flex;flex-wrap:wrap;gap:14px;align-items:flex-start;">${cardsHtml}</div>
        </body>`,
      );
      await sheetPage.waitForTimeout(80);
      await sheetPage.screenshot({ path: join(REVIEW_DIR, "07-ver1b-3x-micro-controls.png"), fullPage: true });
      await sheetPage.close();
    }

    assert.deepEqual(pageErrors, [], `unexpected console/page errors: ${pageErrors.join("; ")}`);
    await page.close();
    await context.close();
  },
);
