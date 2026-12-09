import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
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

const RN_SHIM = `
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

const PASEO_SHIM = `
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
      "data-icon": name,
      "aria-hidden": true, style: { display: "block", flexShrink: 0, pointerEvents: "none" },
      dangerouslySetInnerHTML: { __html: ICONS[name] || '<circle cx="12" cy="12" r="8"/>' },
    });
  export const Markdown = ({ children }) => React.createElement("div", { style: { fontSize: 13, lineHeight: "20px", whiteSpace: "pre-wrap" } }, children);
  export const Loading = () => React.createElement("span", { "data-testid": "paseo-loading" }, "加载中…");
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

async function bundleEntry(entry) {
  const resolveDir = fileURLToPath(new URL("../", import.meta.url));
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
            b.onLoad({ filter: /^rn$/, namespace: "shim" }, () => ({ contents: RN_SHIM, loader: "jsx", resolveDir }));
            b.onLoad({ filter: /^paseo$/, namespace: "shim" }, () => ({ contents: PASEO_SHIM, loader: "jsx", resolveDir }));
          },
        },
      ],
    });
    return out.outputFiles[0].text;
  } finally {
    await stop();
  }
}

async function bundleMajorUxApp() {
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
      setWatchBotAgentId, subscribeActiveQuoteDraft, subscribeLocateBotMessage, subscribeProjectFilter,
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

    setWatchBotAgentId("local", "bot-1");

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

    const longFillerItems = Array.from({ length: 16 }, (_, idx) => ({
      messageId: "msg-fill-" + (idx + 1),
      watchBotId: "bot-1",
      role: idx % 2 === 0 ? "assistant" : "user",
      projectKeys: [PROJ_A],
      snippetPreview: "项目历史记录 #" + (idx + 1) + "：验证长列表跨项目回跳定位后保持居中且不被拉回底部。",
      text: "项目历史记录 **#" + (idx + 1) + "**：验证长列表跨项目回跳定位后保持居中且不被拉回底部。",
      createdAt: "2026-12-09T11:" + String(20 + idx).padStart(2, "0") + ":00.000Z",
    }));

    const projectItemsByKey = {
      [PROJ_A]: {
        recent: [
          {
            messageId: "msg-old-virtualized", watchBotId: "bot-1", role: "assistant", projectKeys: [PROJ_A],
            snippetPreview: "这是一条已被虚拟化移出可视区的历史决策背景摘录，点击后将原地展开完整摘录并允许直达所属项目视图。",
            text: "## 历史决策背景\\n这是一条已被虚拟化移出可视区的历史决策背景摘录，使用 \`nextBeforeMessageId\` 锚点分页。\\n- 规则 1：**保持定位位置**\\n- 规则 2：[查看规范](https://example.com/kfl)\\n- 安全校验：[恶意脚本](javascript:alert(1)) <script>window.__xssFired=true</script>",
            createdAt: "2026-12-09T11:05:00.000Z",
          },
          ...longFillerItems,
          {
            messageId: "msg-bot-1", watchBotId: "bot-1", role: "assistant", projectKeys: [PROJ_A],
            snippetPreview: "paseo-watch 前端 F1-F3 方案已就绪，第二阶段按方案 B 落地或一次性合入请拍板。",
            text: "### 验收摘要\\npaseo-watch 前端 **F1-F3** 方案已就绪，\`nextBeforeMessageId\` 与 \`isWatchBotQuoteSource\` 均已接入。\\n\`\`\`ts\\nconst ok = true;\\n\`\`\`\\n- 第二阶段按方案 B 落地或一次性合入请拍板。",
            createdAt: "2026-12-09T11:50:00.000Z",
          },
          {
            messageId: "msg-quote-1", watchBotId: "bot-1", role: "user", projectKeys: [PROJ_A],
            quoteRef: { refId: "msg-bot-1", role: "assistant", kind: "reply", projectKey: PROJ_A, snippet: "第二阶段按方案 B 落地或一次性合入请拍板" },
            snippetPreview: "按方案 A 一次性合入并附高清验收截图。",
            text: "按 **方案 A** 一次性合入并附高清验收截图。",
            createdAt: "2026-12-09T11:52:00.000Z",
          },
          {
            messageId: "msg-card-1", watchBotId: "bot-1", role: "card", projectKeys: [PROJ_A],
            snippetPreview: "302/302 后端与边界测试全部通过",
            text: "302/302 后端与边界测试全部通过",
            card: {
              kind: "watch-forward", version: 1,
              data: {
                category: "completed", categoryLabel: "回合完成", agentTitle: "Codex 后端棒 1",
                body: "**302/302** 测试全部通过，契约 \`nextBeforeMessageId\` 与 \`resolving\` 锁定态已就绪。\\n- 支持安全 Markdown 渲染\\n- 局部 DOM 展开不丢划选",
              },
            },
            createdAt: "2026-12-09T11:55:00.000Z",
          },
        ],
        older: [
          {
            messageId: "msg-old-a", watchBotId: "bot-1", role: "user", projectKeys: [PROJ_A],
            snippetPreview: "启动 paseo-watch 四大协同能力设计。",
            text: "启动 **paseo-watch** 四大协同能力设计。",
            createdAt: "2026-12-09T10:30:00.000Z",
          },
        ],
      },
      [PROJ_B]: {
        recent: [
          {
            messageId: "msg-bot-2", watchBotId: "bot-1", role: "assistant", projectKeys: [PROJ_B],
            snippetPreview: "Mac Wave 2 停滞告警已触发，建议先确认进程日志再决定是否重启。",
            text: "Mac Wave 2 停滞告警已触发，建议先确认进程日志再决定是否重启。",
            createdAt: "2026-12-09T11:45:00.000Z",
          },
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
    contributeWatchTimelineCards(fakeClient, () => "local", () => "bot-1");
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
      partialNextProjectLoad: false,
      extraProjects: [],
      streamCb: null,
      PROJ_A, PROJ_B, PROJ_EMPTY,
      pushLiveDecision(dec) {
        const idx = decisions.findIndex(d => d.id === dec.id);
        if (idx >= 0) decisions[idx] = dec;
        else decisions.push(dec);
        harness.streamCb?.({ type: "decision_updated", seq: 99 + harness.rpcCalls.length, decision: dec });
      },
      resetDecisionsForLightShot() {
        const d1 = {
          id: "dec-light-1", title: "浅色模式决策校验", prompt: "确认浅色主题下展开回复、选项边界与主发按钮层次清晰。",
          workspaceId: "wks_paseo_watch", workspaceName: "paseo-watch", projectKey: PROJ_A,
          sourceMessageId: "msg-bot-1", status: "open", createdAt: new Date().toISOString(),
          options: [
            { id: "opt-l1", label: "确认通过并进入下一轮", recommended: true },
            { id: "opt-l2", label: "继续微调浅色对比" },
          ],
        };
        harness.pushLiveDecision(d1);
      },
      async invokeRpc(name, input) {
        harness.rpcCalls.push({ name, input });
        if (name === "watch.resolve-permission") {
          harness.permissionCalls++;
          return { ok: true };
        }
        if (name === "watch.get-state") {
          return {
            ...stateData,
            counts: {
              ...stateData.counts,
              openDecisions: decisions.filter(d => d.status === "open" || d.status === "resolving").length,
            },
          };
        }
        if (name === "watch.get-project-thread") {
          if (harness.failNextProjectLoad) {
            harness.failNextProjectLoad = false;
            return { ok: false, error: "模拟网络超时，请重试", projects: [], decisions: [], items: [], totalCount: 0, hasMore: false };
          }
          const key = input?.projectKey;
          const allProjects = [...projects, ...harness.extraProjects];
          const openDecs = decisions.filter(d => (d.status === "open" || d.status === "resolving") && (!key || d.projectKey === key));
          if (!key) {
            return { ok: true, watchBotId: "bot-1", projects: allProjects, decisions: openDecs, items: [], totalCount: 0, hasMore: false };
          }
          const bucket = projectItemsByKey[key] || { recent: [], older: [] };
          const partial = harness.partialNextProjectLoad;
          if (partial) harness.partialNextProjectLoad = false;
          if (input?.beforeMessageId) {
            return {
              ok: true, watchBotId: "bot-1", projects: allProjects, decisions: openDecs, items: bucket.older,
              totalCount: bucket.recent.length + bucket.older.length, hasMore: false,
            };
          }
          return {
            ok: true, watchBotId: "bot-1", projects: allProjects, decisions: openDecs, items: bucket.recent,
            totalCount: bucket.recent.length + bucket.older.length,
            hasMore: bucket.older.length > 0,
            nextBeforeMessageId: bucket.older.length > 0 ? bucket.recent[0]?.messageId : undefined,
            ...(partial ? { partial: true, partialReason: "观星 Bot 历史暂不完整，请刷新后重试" } : {}),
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
          if (target.status === "resolving") return { ok: false, error: "用户回复正在送达" };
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
              messageId: msgId, watchBotId: "bot-1", role: "user", projectKeys: [input.projectKey],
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
                body: "302/302 后端单测全部通过，四项契约与防风暴节流已就绪。", rawText: "",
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
                rawText: "[星台引用 refId=msg-bot-1 | role=assistant | snippet=第二阶段 | kind=reply]\\n按方案 A 一次性合入",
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
                rawText: "[星台引用 refId=msg-old-virtualized | role=assistant | snippet=历史摘录 | kind=reply]\\n确认沿用这条历史约定。",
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
  return bundleEntry(entry);
}

async function bundleRaceAndBoundaryApp() {
  const entry = `
    import React, { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { contributeWatchTimelineCards } from "./client/WatchTimelineCards";
    import { WatchProjectThread } from "./client/WatchProjectThread";
    import { mountWebTopTabs, ensureWatchCardStyles } from "./client/web";
    import { setWatchBotAgentId } from "./client/watchCollabBus";

    const DARK = {
      surface0: "#121518", surface1: "#181C20", surface2: "#252B33", border: "#2E353F",
      foreground: "#EDF0F5", foregroundMuted: "#949EAE", accent: "#916DB0", accentForeground: "#FFFFFF",
      statusSuccess: "#4ADE80", statusWarning: "#F59E0B", statusDanger: "#F87171",
    };

    setWatchBotAgentId("local", "bot-1");
    ensureWatchCardStyles();

    const renderers = new Map();
    const transforms = new Map();
    const signedId = "watch-reply-v1." + "a".repeat(32) + "." + "b".repeat(64);
    const forgedId = "watch-reply-v1." + "a".repeat(32) + "." + "c".repeat(64);
    const rawQuote = "[星台引用 refId=msg-1 | role=assistant | snippet=普通工作区摘录 | kind=reply]\\n粘贴进普通工作区的正文";
    contributeWatchTimelineCards(
      {
        async rpc(def, { candidates }) {
          if (def.name !== "watch.verify-timeline-replies") throw new Error("Unexpected timeline RPC");
          return { botId: "bot-1", verified: candidates.flatMap(({ messageId, text }, index) =>
            messageId === signedId && text === rawQuote ? [index] : []) };
        },
        addTimelineTransformer(def) { transforms.set(def.query.itemType, def.transform); return () => {}; },
        addTimelineRenderer(def) { renderers.set(def.kind, def.Component); return () => {}; },
      },
      () => "local",
      () => "bot-1",
    );
    const QuotedReplyComp = renderers.get("watch-quoted-reply");
    const ProjectReplyComp = renderers.get("watch-project-reply");

    const PROJ_A = JSON.stringify([null, "wks_alpha"]);
    const PROJ_B = JSON.stringify([null, "wks_beta"]);
    const deferredLoads = new Map();
    const deferredSends = new Map();
    const rnRpcCalls = [];
    const webRpcCalls = [];

    window.__race = {
      PROJ_A, PROJ_B, rnRpcCalls, webRpcCalls,
      resolveLoad(tag, value) { deferredLoads.get(tag)?.resolve(value); },
      resolveSend(tag, value) { deferredSends.get(tag)?.resolve(value); },
      switchRnProject: () => {},
    };

    window.__harness = {
      toasts: [],
      async invokeRpc(name, input) {
        rnRpcCalls.push({ name, input });
        if (name === "watch.get-project-thread") {
          const key = input?.projectKey || "__all__";
          if (key === PROJ_A && !input?.beforeMessageId) {
            return new Promise((resolve) => { deferredLoads.set("rn-load-A", { resolve }); });
          }
          if (key === PROJ_B && !input?.beforeMessageId) {
            return {
              ok: true, watchBotId: "bot-1",
              projects: [
                { projectKey: PROJ_A, workspaceName: "alpha", lastActivityAt: "2026-12-09T10:00:00.000Z", pendingCount: 0, openDecisions: 0 },
                { projectKey: PROJ_B, workspaceName: "beta", lastActivityAt: "2026-12-09T11:00:00.000Z", pendingCount: 0, openDecisions: 0 },
              ],
              decisions: [],
              items: [{ messageId: "rn-b-1", watchBotId: "bot-1", role: "assistant", projectKeys: [PROJ_B], snippetPreview: "Beta 最新消息", text: "Beta 最新消息", createdAt: "2026-12-09T11:00:00.000Z" }],
              totalCount: 2, hasMore: true, nextBeforeMessageId: "rn-b-1",
              partial: true, partialReason: "部分历史读取受限，请稍后刷新",
            };
          }
          if (input?.beforeMessageId === "rn-b-1") {
            return {
              ok: true, watchBotId: "bot-1", projects: [], decisions: [],
              items: [{ messageId: "rn-b-old", watchBotId: "bot-1", role: "user", projectKeys: [PROJ_B], snippetPreview: "Beta 较早消息", text: "Beta 较早消息", createdAt: "2026-12-09T10:00:00.000Z" }],
              totalCount: 2, hasMore: false,
            };
          }
        }
        return { ok: true };
      },
    };

    // Mount two hosts on WebTopTabs to test cross-project + cross-host race & isolation
    const hostA = mountWebTopTabs({
      serverId: "local",
      hostLabel: "Host-A",
      supportsSplit: false,
      onSelectBot() {},
      onSelectQueue() {},
      onLoadProjectThread: (input) => {
        webRpcCalls.push({ host: "local", name: "load", input });
        if (input.projectKey === PROJ_A) {
          return new Promise((resolve) => { deferredLoads.set("web-load-A", { resolve }); });
        }
        return Promise.resolve({
          ok: true, watchBotId: "bot-1",
          projects: [
            { projectKey: PROJ_A, workspaceName: "alpha", lastActivityAt: "2026-12-09T10:00:00.000Z", pendingCount: 0, openDecisions: 0 },
            { projectKey: PROJ_B, workspaceName: "beta", lastActivityAt: "2026-12-09T11:00:00.000Z", pendingCount: 0, openDecisions: 0 },
          ],
          decisions: [],
          items: [{ messageId: "web-b-1", role: "assistant", projectKeys: [PROJ_B], snippetPreview: "Web Host-A Beta", text: "Web Host-A Beta", createdAt: "2026-12-09T11:00:00.000Z" }],
          totalCount: 1, hasMore: false,
        });
      },
      onSendBotReply: (input) => {
        webRpcCalls.push({ host: "local", name: "send", input });
        if (input.projectKey === PROJ_A) {
          return new Promise((resolve) => { deferredSends.set("web-send-A", { resolve }); });
        }
        return Promise.resolve({ ok: true, messageId: "sent-b" });
      },
    });
    hostA.update({
      botWorkspaceId: "bot-a",
      projects: [
        { projectKey: PROJ_A, workspaceName: "alpha", lastActivityAt: "2026-12-09T10:00:00.000Z", pendingCount: 0, openDecisions: 0 },
        { projectKey: PROJ_B, workspaceName: "beta", lastActivityAt: "2026-12-09T11:00:00.000Z", pendingCount: 0, openDecisions: 0 },
      ],
      theme: DARK,
    });

    const hostB = mountWebTopTabs({
      serverId: "remote-mac",
      hostLabel: "Host-B",
      supportsSplit: false,
      onSelectBot() {},
      onSelectQueue() {},
      onLoadProjectThread: (input) => {
        webRpcCalls.push({ host: "remote-mac", name: "load", input });
        return Promise.resolve({
          ok: true, watchBotId: "bot-mac",
          projects: [{ projectKey: PROJ_B, workspaceName: "beta-remote", lastActivityAt: "2026-12-09T12:00:00.000Z", pendingCount: 0, openDecisions: 0 }],
          decisions: [],
          items: [{ messageId: "remote-b-1", role: "assistant", projectKeys: [PROJ_B], snippetPreview: "Remote Host-B Beta", text: "Remote Host-B Beta", createdAt: "2026-12-09T12:00:00.000Z" }],
          totalCount: 1, hasMore: false,
        });
      },
    });
    hostB.update({
      botWorkspaceId: "bot-b",
      projects: [{ projectKey: PROJ_B, workspaceName: "beta-remote", lastActivityAt: "2026-12-09T12:00:00.000Z", pendingCount: 0, openDecisions: 0 }],
      activeProjectKey: PROJ_B,
      theme: DARK,
    });

    function ProbeMount() {
      const [rnProj, setRnProj] = useState(PROJ_A);
      window.__race.switchRnProject = (k) => setRnProj(k);
      const theme = { colors: DARK };
      const host = { id: "local", label: "Host-A" };
      const rawProj = '[星台项目 "[null,\\"wks_alpha\\"]"]\\n普通工作区粘贴的项目前缀文本';
      const transform = (text, clientMessageId) => transforms.get("user_message")({
        item: { type: "user_message", text, clientMessageId }, phase: "complete",
      });
      window.__race.transformAuth = () => ({
        signed: transform(rawQuote, signedId)?.items[0]?.kind,
        forgedNative: transform(rawQuote, forgedId) === undefined,
        changedNative: transform(rawQuote + " ", signedId) === undefined,
        ordinaryNative: transform(rawQuote, "native-message") === undefined,
        botManualNative: transform(rawQuote, "bot-manual-message") === undefined,
        projectNative: transform(rawProj, "native-project-message") === undefined,
      });
      return React.createElement(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: "12px", padding: "10px" } },
        React.createElement(
          "div",
          { id: "ordinary-quote-box" },
          React.createElement(QuotedReplyComp, {
            agentId: "ordinary-agent-99", timestamp: new Date(), theme, host, layout: { compact: false, platform: "web" },
            item: {
              type: "plugin", kind: "watch-quoted-reply", version: 1,
              data: { quoteRef: { refId: "msg-1", role: "assistant", kind: "reply", snippet: "普通工作区摘录" }, replyText: "粘贴进普通工作区的正文", rawText: rawQuote },
            },
          }),
        ),
        React.createElement(
          "div",
          { id: "ordinary-project-box" },
          React.createElement(ProjectReplyComp, {
            agentId: "ordinary-agent-99", timestamp: new Date(), theme, host, layout: { compact: false, platform: "web" },
            item: {
              type: "plugin", kind: "watch-project-reply", version: 1,
              data: { projectKey: PROJ_A, text: "普通工作区粘贴的项目前缀文本", rawText: rawProj },
            },
          }),
        ),
        React.createElement(
          "div",
          { id: "bot-quote-box" },
          React.createElement(QuotedReplyComp, {
            agentId: "bot-1", timestamp: new Date(), theme, host, layout: { compact: false, platform: "web" },
            item: {
              type: "plugin", kind: "watch-quoted-reply", version: 1,
              data: { quoteRef: { refId: "msg-1", role: "assistant", kind: "reply", snippet: "Bot 会话摘录" }, replyText: "Bot 正常引用卡", rawText: rawQuote },
            },
          }),
        ),
        React.createElement(
          "div",
          { id: "rn-thread-box", style: { height: "340px", border: "1px solid #2E353F" } },
          React.createElement(WatchProjectThread, {
            theme, host, layout: { compact: false, platform: "web" }, params: {}, projectKey: rnProj,
          }),
        ),
      );
    }

    createRoot(document.getElementById("probe-react")).render(React.createElement(ProbeMount));
  `;
  return bundleEntry(entry);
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

const RACE_HTML_SHELL = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: #121518; color: #EDF0F5; font: 13px sans-serif; display: flex; }
  [data-testid="workspace-pane-main"] { flex: 1; min-width: 0; height: 100%; display: flex; flex-direction: column; }
  .header-row { display: flex; align-items: center; height: 36px; padding: 0 12px; background: #181C20; border-bottom: 1px solid #2E353F; }
  [data-testid="agent-chat-scroll"] { flex: 1; overflow-y: auto; padding: 10px; }
  [data-testid="message-input-root"] { padding: 8px 12px; border-top: 1px solid #2E353F; }
  #probe-react { width: 460px; border-left: 1px solid #2E353F; overflow-y: auto; }
</style>
<body>
  <div data-testid="workspace-pane-main">
    <div>
      <header data-testid="composer-dock-header">
        <div class="header-row"><button type="button" data-testid="menu-button">☰</button><span data-testid="plugin-surface-title">观星台</span></div>
      </header>
    </div>
    <div data-testid="agent-chat-scroll"><div data-message-id="native-1">原生消息</div></div>
    <div data-testid="message-input-root"><textarea data-composer-input></textarea></div>
  </div>
  <div id="probe-react"></div>
  <script src="/race-bundle.js"></script>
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
  "Major UX F1-F3 real-Chromium E2E: KFL 2.1.0 P0/P1/P2 remediation, resolving lock, long-list jump-back, safe Markdown, multiline grow, dark/light, wide/narrow, ALN-21 & focus-visible",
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

    if (REVIEW_DIR) {
      await mkdir(REVIEW_DIR, { recursive: true });
      for (const f of await readdir(REVIEW_DIR)) {
        if (f.endsWith(".png")) await rm(join(REVIEW_DIR, f), { force: true });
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
      const vw = page.viewportSize().width;
      const vh = page.viewportSize().height;
      const x = Math.max(0, box.x - pad);
      const y = Math.max(0, box.y - pad);
      const buf = await page.screenshot({
        clip: {
          x,
          y,
          width: Math.min(vw - x, box.width + pad * 2),
          height: Math.min(vh - y, box.height + pad * 2),
        },
      });
      microCrops.push({
        label,
        dataUrl: `data:image/png;base64,${buf.toString("base64")}`,
        w: Math.round(Math.min(vw - x, box.width + pad * 2)),
        h: Math.round(Math.min(vh - y, box.height + pad * 2)),
      });
    };

    await page.goto(`http://127.0.0.1:${ports[0]}/h/local/workspace/bot`);
    await page.waitForSelector('[data-testid="pw-decision-section"]');
    await page.waitForSelector('[data-testid="paseo-watch-project-filter"]');
    await page.waitForTimeout(140);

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

    // 2. Verify P1-1 unified counts + P1-2 right-flush timestamps + P2-1 downgraded border & icons
    const f1Visual = await page.evaluate(() => {
      const section = document.querySelector('[data-testid="pw-decision-section"]');
      const card = document.querySelector('[data-testid="pw-decision-card"]');
      const card2 = document.querySelectorAll('[data-testid="pw-decision-card"]')[1];
      const firstEvent = document.querySelector('[data-testid="pw-event-card"]');
      const statusBtn = document.querySelector('[data-testid="pw-queue-status-filter"]');
      const dockHeader = document.querySelector('[data-testid="paseo-watch-dock-header"]');
      const cs = getComputedStyle(card);
      const actions = card.querySelector('[data-testid="pw-decision-actions"]');
      const timeEl = card.querySelector('[data-testid="pw-decision-time"]');
      const cardRect = card.getBoundingClientRect();
      const timeRect = timeEl.getBoundingClientRect();
      const padRight = parseFloat(cs.paddingRight) || 0;
      const fwdCard = document.querySelector('[data-testid="paseo-watch-forward-card"]');
      const fwdChevron = fwdCard.querySelector('[data-testid="pw-chevron-closed"]');
      const fwdRect = fwdCard.getBoundingClientRect();
      const fwdChevRect = fwdChevron.getBoundingClientRect();
      return {
        dockHeaderText: dockHeader.textContent,
        statusBtnText: statusBtn.textContent,
        sectionText: section.textContent,
        hasDupBadge: card.textContent.includes("Bot 待拍板"),
        hasServerIconOnCard2: Boolean(card2.querySelector('svg[data-icon="Server"]')),
        hasFolderIconOnCard2: Boolean(card2.querySelector('svg[data-icon="Folder"]')),
        aboveEvents: !firstEvent || section.getBoundingClientRect().bottom <= firstEvent.getBoundingClientRect().top + 2,
        borders: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth],
        borderColor: cs.borderTopColor,
        restOpacity: getComputedStyle(actions).opacity,
        restPointerEvents: getComputedStyle(actions).pointerEvents,
        timeRightGap: Math.abs((cardRect.right - padRight - 1) - timeRect.right),
        fwdChevronRightGap: Math.abs((fwdRect.right - 12) - fwdChevRect.right),
        beforeRect: cardRect.toJSON(),
      };
    });
    assert.match(f1Visual.dockHeaderText, /待关注\s*4/);
    assert.match(f1Visual.statusBtnText, /待处理 4/, "P1-1: right filter count must include openDecisions (2 events + 2 decisions = 4)");
    assert.match(f1Visual.sectionText, /待拍板 · 2/);
    assert.equal(f1Visual.hasDupBadge, false, "P2-1: remove duplicated 'Bot 待拍板' label inside decision card");
    assert.equal(f1Visual.hasServerIconOnCard2, true, "P2-1: host must use Server icon");
    assert.equal(f1Visual.hasFolderIconOnCard2, true, "P2-1: project must use Folder icon");
    assert.equal(f1Visual.aboveEvents, true);
    assert.deepEqual(f1Visual.borders, ["1px", "1px", "1px", "1px"]);
    assert.equal(f1Visual.borderColor, "rgb(46, 53, 63)", "P2-1: decision card outer border must use theme border (#2E353F), not accent");
    assert.equal(f1Visual.restOpacity, "0");
    assert.equal(f1Visual.restPointerEvents, "none");
    assert.ok(f1Visual.timeRightGap <= 2, `P1-2: resting decision time must align flush right, gap=${f1Visual.timeRightGap}`);
    assert.ok(f1Visual.fwdChevronRightGap <= 2, `P1-2: resting collapsible strip chevron must align flush right, gap=${f1Visual.fwdChevronRightGap}`);

    // Hover collapsible forward card -> verify Tier 2 quote button revealed & capture 3x VER-1b crop (P0-5, P1-2)
    const fwdCard = page.locator('[data-testid="paseo-watch-forward-card"]').first();
    await fwdCard.hover();
    await page.waitForTimeout(180);
    const fwdHover = await page.evaluate(() => {
      const c = document.querySelector('[data-testid="paseo-watch-forward-card"]');
      const acts = c.querySelector('[data-testid="pw-card-quote-actions"]');
      const timeSlot = c.querySelector('[data-testid="pw-strip-time-slot"]');
      return {
        actOpacity: getComputedStyle(acts).opacity,
        timeOpacity: getComputedStyle(timeSlot).opacity,
      };
    });
    assert.equal(fwdHover.actOpacity, "1");
    assert.equal(fwdHover.timeOpacity, "0");
    await captureCrop("折叠卡引用按钮(pw-card-quote-btn)", '[data-testid="pw-card-quote-btn"]');

    // Hover decision card -> 0px shift, actions fade in, time fades out; hover collapsed option -> shows "拍板" (P1-2, P2-1)
    const firstCard = page.locator('[data-testid="pw-decision-card"]').first();
    await firstCard.hover();
    await page.waitForTimeout(180);
    const hoverCheck = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="pw-decision-card"]');
      const actions = card.querySelector('[data-testid="pw-decision-actions"]');
      const timeEl = card.querySelector('[data-testid="pw-decision-time"]');
      return {
        hoverOpacity: getComputedStyle(actions).opacity,
        timeHoverOpacity: getComputedStyle(timeEl).opacity,
        afterRect: card.getBoundingClientRect().toJSON(),
      };
    });
    assert.equal(hoverCheck.hoverOpacity, "1");
    assert.equal(hoverCheck.timeHoverOpacity, "0");
    assert.equal(Math.abs(hoverCheck.afterRect.height - f1Visual.beforeRect.height), 0, "hover actions caused layout shift");

    await page.locator('[data-testid="pw-decision-option-opt-b"]').hover();
    await page.waitForTimeout(60);
    assert.match(await page.locator('[data-testid="pw-decision-option-opt-b"]').innerText(), /拍板/);

    // Push a resolving decision (A-P1-1) so 03-decision-card-states.png captures open-hover + expanded + resolving locked!
    await page.evaluate(() => {
      window.__harness.pushLiveDecision({
        id: "dec-resolving", title: "灰度放量比例锁定", prompt: "正在向观星 Bot 确认最终选定的灰度策略：",
        workspaceId: "wks_paseo_watch", workspaceName: "paseo-watch", projectKey: window.__harness.PROJ_A,
        sourceMessageId: "msg-bot-1", status: "resolving", createdAt: new Date(Date.now() - 30_000).toISOString(),
        answerIntent: {
          botId: "bot-1", messageId: "m-intent-1", optionId: "opt-20",
          replyText: "先观察 30 分钟错误率", text: "选择 20% 灰度",
          quoteRef: { refId: "msg-bot-1", role: "assistant", kind: "decision", decisionId: "dec-resolving", snippet: "灰度放量比例锁定" },
        },
        options: [
          { id: "opt-20", label: "20% 灰度放量", recommended: true },
          { id: "opt-100", label: "全量直接发布" },
        ],
      });
    });
    await page.waitForSelector('[data-testid="pw-decision-resolving-badge"]');
    assert.match(await page.locator('[data-testid="pw-decision-resolving-badge"]').innerText(), /确认中/);
    // Clicking the other option on a resolving card must be disabled & send 0 RPCs
    assert.equal(await page.locator('[data-testid="pw-decision-option-opt-100"]').isDisabled(), true);
    await page.locator('[data-testid="pw-decision-option-opt-100"]').click({ force: true });
    assert.equal(
      await page.evaluate(() => window.__harness.rpcCalls.filter(c => c.name === "watch.answer-decision").length),
      0,
      "A-P1-1: resolving decision must block voting for another option",
    );

    // Expand card 2 reply + select option + fill draft, hover card 1 -> capture 03-decision-card-states.png
    const dec2Card = page.locator('[data-testid="pw-decision-card"]').filter({ hasText: "Mac Wave 2" });
    await dec2Card.locator('[data-testid="pw-decision-expand-reply"]').click();
    await page.locator('[data-testid="pw-decision-option-opt-restart"]').click();
    await page.locator('[data-testid="pw-decision-reply-input"]').fill("顺便保留最后 200 行构建日志");
    await firstCard.hover();
    await page.waitForTimeout(160);

    // Verify P0-3: DecisionCard send button keeps purple accent bg on focus & changes border to foreground
    const decSendBefore = await page.evaluate(() =>
      getComputedStyle(document.querySelector('[data-testid="pw-decision-send-btn"]')).borderTopColor,
    );
    await page.locator('[data-testid="pw-decision-send-btn"]').focus();
    await page.waitForTimeout(40);
    const decSendFocus = await page.evaluate((beforeBorder) => {
      const btn = document.querySelector('[data-testid="pw-decision-send-btn"]');
      const after = getComputedStyle(btn);
      return {
        beforeBorder,
        afterBorder: after.borderTopColor,
        afterBg: after.backgroundColor,
        outline: after.outlineStyle,
      };
    }, decSendBefore);
    assert.equal(decSendFocus.afterBg, "rgb(145, 109, 176)", "Decision send button must keep purple accent bg on focus");
    assert.notEqual(decSendFocus.afterBorder, decSendFocus.beforeBorder, "Decision send button must show visible border cue on focus");
    assert.equal(decSendFocus.outline, "none");

    await firstCard.hover();
    await page.waitForTimeout(120);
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
    await captureCrop("决策卡定位原消息按钮", '[data-testid="pw-decision-locate-btn"]');
    await captureCrop("决策卡忽略销项按钮", '[data-testid="pw-decision-dismiss-btn"]');

    // Resolve dec-resolving cleanly via stream update before testing live open cards
    await page.evaluate(() => {
      window.__harness.pushLiveDecision({
        id: "dec-resolving", title: "灰度放量比例锁定", prompt: "done",
        status: "resolved", createdAt: new Date().toISOString(), options: [],
      });
    });
    await page.waitForSelector('[data-testid="pw-decision-resolving-badge"]', { state: "detached" });

    const decAudit = await auditIconCenteringAndZeroOutline(page, [
      '[data-testid="pw-decision-locate-btn"]',
      '[data-testid="pw-decision-dismiss-btn"]',
      '[data-testid="pw-decision-option-opt-a"]',
      '[data-testid="pw-decision-reply-input"]',
      '[data-testid="pw-decision-send-btn"]',
      '[data-testid="pw-decision-collapse-reply"]',
    ]);
    assert.deepEqual(decAudit.outlineViolations, []);
    for (const d of decAudit.iconDrifts) {
      assert.ok(d.dx <= 0.5 && d.dy <= 0.5, `ALN-21 drift > 0.5px on ${d.sel}: dx=${d.dx}, dy=${d.dy}`);
    }

    // Test F1 Locate Original Message -> flashes msg-bot-1 with ZERO outline AND ZERO 2px layout shift (P2-3)
    const msg1BeforeFlash = await page.locator('[data-message-id="msg-bot-1"]').boundingBox();
    await firstCard.hover();
    await firstCard.locator('[data-testid="pw-decision-locate-btn"]').click();
    await page.waitForTimeout(80);
    const locatedFlash = await page.evaluate(() => {
      const row = document.querySelector('[data-message-id="msg-bot-1"]');
      const cs = getComputedStyle(row);
      return { flash: row?.getAttribute("data-pw-msg-flash"), outline: cs.outlineStyle, rect: row.getBoundingClientRect().toJSON() };
    });
    assert.equal(locatedFlash.flash, "1");
    assert.equal(locatedFlash.outline, "none");
    assert.equal(Math.abs(locatedFlash.rect.height - msg1BeforeFlash.height), 0, "P2-3: flash must not cause layout shift");

    // Double-click lock + failure retention + success auto-resolve on decision card 1 & 2
    await page.evaluate(() => {
      window.__harness.delayAnswerMs = 120;
      window.__harness.failNextAnswer = true;
    });
    const optA = page.locator('[data-testid="pw-decision-option-opt-a"]');
    await optA.click();
    await optA.click({ force: true });
    await page.waitForSelector('[data-testid="pw-decision-error"]');
    assert.equal(
      await page.evaluate(() => window.__harness.rpcCalls.filter((c) => c.name === "watch.answer-decision").length),
      1,
    );
    await optA.click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="pw-decision-card"]').length === 1);
    await page.locator('[data-testid="pw-decision-send-btn"]').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="pw-decision-card"]').length === 0);
    assert.equal(await page.evaluate(() => window.__harness.permissionCalls), 0);

    // 3. Test F2: P0-1 hover quote placement & exclusion, P1-7 selection bubble contrast & scroll hide, P2-2 unified virtualized fallback, P1-3 quote bar fixes
    // Hover WatchQuotedReplyCard -> #paseo-watch-hover-quote-btn must NOT appear; inline pw-quoted-reply-quote-btn appears without overlapping jump cue!
    await page.locator('[data-message-id="msg-quoted-live"]').hover();
    await page.waitForTimeout(160);
    const quotedCardHover = await page.evaluate(() => {
      const floating = document.getElementById("paseo-watch-hover-quote-btn");
      const floatingVis = Boolean(floating && getComputedStyle(floating).display !== "none");
      const card = document.querySelector('[data-message-id="msg-quoted-live"]');
      const inlineBtn = card.querySelector('[data-testid="pw-quoted-reply-quote-btn"]');
      const jumpBox = card.querySelector('[data-testid="pw-quote-jump-box"]');
      const btnRect = inlineBtn.getBoundingClientRect();
      const jumpRect = jumpBox.getBoundingClientRect();
      const overlaps =
        btnRect.left < jumpRect.right && btnRect.right > jumpRect.left &&
        btnRect.top < jumpRect.bottom && btnRect.bottom > jumpRect.top;
      return {
        floatingVis,
        inlineOpacity: getComputedStyle(card.querySelector('[data-testid="pw-quoted-reply-actions"]')).opacity,
        overlaps,
      };
    });
    assert.equal(quotedCardHover.floatingVis, false, "P0-1: WatchQuotedReplyCard must not trigger floating hover quote button");
    assert.equal(quotedCardHover.inlineOpacity, "1");
    assert.equal(quotedCardHover.overlaps, false, "P0-1: inline quote button must not overlap ↩ 定位");
    await captureCrop("引用卡行内引用按钮(pw-quoted-reply-quote-btn)", '[data-message-id="msg-quoted-live"] [data-testid="pw-quoted-reply-quote-btn"]');

    // Hover plain native row msg-bot-2 -> floating button anchored at top outer edge (zero overlap with <p> text!)
    await page.locator('[data-message-id="msg-bot-2"]').hover();
    await page.waitForSelector('#paseo-watch-hover-quote-btn', { state: "visible" });
    const nativeHoverPos = await page.evaluate(() => {
      const btn = document.getElementById("paseo-watch-hover-quote-btn");
      const row = document.querySelector('[data-message-id="msg-bot-2"]');
      const p = row.querySelector("p");
      const bRect = btn.getBoundingClientRect();
      const rRect = row.getBoundingClientRect();
      const pRect = p.getBoundingClientRect();
      return {
        btnBottom: bRect.bottom,
        rowTop: rRect.top,
        overlapsParagraph: bRect.bottom > pRect.top && bRect.top < pRect.bottom && bRect.right > pRect.left && bRect.left < pRect.right,
      };
    });
    assert.ok(nativeHoverPos.btnBottom <= nativeHoverPos.rowTop + 4, `P0-1: hover quote must anchor at top outer edge (${nativeHoverPos.btnBottom} vs ${nativeHoverPos.rowTop})`);
    assert.equal(nativeHoverPos.overlapsParagraph, false, "P0-1: hover quote must never cover message text");

    // Window blur / resize must auto-hide floating hover quote button (P0-1)
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await page.waitForTimeout(40);
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.getElementById("paseo-watch-hover-quote-btn")).display),
      "none",
      "P0-1: window blur must hide floating hover quote button",
    );

    // Virtualized fallback expand on msg-quoted-virtual -> verify P2-2 single unified outer border & "定位" -> "收起"
    await page.locator('[data-message-id="msg-quoted-virtual"] [data-testid="pw-quote-jump-box"]').click();
    await page.waitForSelector('[data-testid="pw-quote-virtualized-fallback"]');
    const fallbackGeom = await page.evaluate(() => {
      const outer = document.querySelector('[data-message-id="msg-quoted-virtual"] [data-testid="pw-quote-outer-box"]');
      const jump = outer.querySelector('[data-testid="pw-quote-jump-box"]');
      const bar = outer.querySelector('[data-testid="pw-quote-virtualized-fallback"]');
      const barCs = getComputedStyle(bar);
      return {
        gap: Math.abs(bar.getBoundingClientRect().top - jump.getBoundingClientRect().bottom),
        borderTop: barCs.borderTopWidth,
        borderLeft: barCs.borderLeftWidth,
        jumpText: jump.textContent,
      };
    });
    assert.ok(fallbackGeom.gap <= 1, `P2-2: virtualized fallback must merge seamlessly into quote outer box, gap=${fallbackGeom.gap}`);
    assert.equal(fallbackGeom.borderTop, "1px");
    assert.equal(fallbackGeom.borderLeft, "0px");
    assert.match(fallbackGeom.jumpText, /收起/, "P2-2: jump cue must switch from 定位 to 收起 when expanded");

    // Test 1-char selection ignored & >=2-char selection shows surface2 + accent border floating bubble (P1-7)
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
    await page.waitForTimeout(70);
    assert.equal(
      await page.evaluate(() => {
        const b = document.getElementById("paseo-watch-selection-quote-btn");
        return !b || getComputedStyle(b).display === "none";
      }),
      true,
    );

    const selectPhraseInMsg1 = async () => {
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
    };
    await selectPhraseInMsg1();
    const selStyle = await page.evaluate(() => {
      const b = document.getElementById("paseo-watch-selection-quote-btn");
      const cs = getComputedStyle(b);
      return { bg: cs.backgroundColor, border: cs.borderTopColor };
    });
    assert.equal(selStyle.bg, "rgb(37, 43, 51)", "P1-7: selection quote bubble must use surface2 bg");
    assert.equal(selStyle.border, "rgb(145, 109, 176)", "P1-7: selection quote bubble must use accent border");
    await captureCrop("划选浮动引用气泡", '#paseo-watch-selection-quote-btn');

    // Scroll chat scroller -> selection bubble must immediately hide (P1-7)
    await page.evaluate(() => {
      const s = document.querySelector('[data-testid="agent-chat-scroll"]');
      s.scrollTop = 532;
      s.dispatchEvent(new Event("scroll"));
    });
    await page.waitForTimeout(50);
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.getElementById("paseo-watch-selection-quote-btn")).display),
      "none",
      "P1-7: scrolling must hide selection quote bubble",
    );

    // Re-select phrase & click [ 引用 ] -> open Quote Preview Bar
    await selectPhraseInMsg1();
    await page.locator('#paseo-watch-selection-quote-btn').click();
    await page.waitForSelector('[data-testid="paseo-watch-quote-bar"]');

    // Check P1-3 native quote bar contract: initial disabled sendBtn, single border-top, 26px buttons, compact preview, "填入主框" label
    const qbCheck = await page.evaluate(() => {
      const bar = document.getElementById("paseo-watch-quote-bar");
      const cs = getComputedStyle(bar);
      const preview = bar.querySelector(".pw-qb-preview");
      const input = bar.querySelector('[data-testid="paseo-watch-quote-quick-input"]');
      const sendBtn = bar.querySelector('[data-testid="paseo-watch-quote-send-btn"]');
      const fillBtn = bar.querySelector('[data-testid="paseo-watch-quote-fill-btn"]');
      const closeBtn = bar.querySelector('[data-testid="paseo-watch-quote-close-btn"]');
      return {
        mode: bar.getAttribute("data-mode"),
        borderTop: cs.borderTopWidth,
        borderBottom: cs.borderBottomWidth,
        padLeft: cs.paddingLeft,
        sendDisabledInit: sendBtn.disabled,
        fillText: fillBtn.textContent.trim(),
        inputH: Math.round(input.getBoundingClientRect().height),
        sendH: Math.round(sendBtn.getBoundingClientRect().height),
        fillH: Math.round(fillBtn.getBoundingClientRect().height),
        closeH: Math.round(closeBtn.getBoundingClientRect().height),
        previewW: Math.round(preview.getBoundingClientRect().width),
        rowW: Math.round(bar.querySelector(".pw-qb-row").getBoundingClientRect().width),
      };
    });
    assert.equal(qbCheck.mode, "native");
    assert.equal(qbCheck.borderTop, "1px");
    assert.equal(qbCheck.borderBottom, "0px", "P1-3: native quote bar must not double bottom border");
    assert.equal(qbCheck.padLeft, "14px");
    assert.equal(qbCheck.sendDisabledInit, true, "P1-3: sendBtn must start disabled");
    assert.equal(qbCheck.fillText, "填入主框", "P1-3: fill button must display icon + '填入主框' text");
    assert.equal(qbCheck.sendH, 26);
    assert.equal(qbCheck.fillH, 26);
    assert.equal(qbCheck.closeH, 26);
    assert.equal(qbCheck.inputH, 26);
    assert.ok(qbCheck.previewW < qbCheck.rowW * 0.38, `P1-3: short quote preview should shrink cleanly, got ${qbCheck.previewW}/${qbCheck.rowW}`);

    // Fill quick input -> Tab to send button (real :focus-visible!) -> verify P0-3 purple [data-ready="1"] focus keeps purple accent bg + brightened border!
    const quoteInput = page.locator('[data-testid="paseo-watch-quote-quick-input"]');
    await quoteInput.fill("这段按方案 A 执行");
    await page.keyboard.press("Tab");
    await page.waitForTimeout(180);
    const qbSendFocus = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="paseo-watch-quote-send-btn"]');
      const cs = getComputedStyle(b);
      return {
        isActive: document.activeElement === b,
        ready: b.getAttribute("data-ready"),
        bg: cs.backgroundColor,
        border: cs.borderTopColor,
        outline: cs.outlineStyle,
      };
    });
    assert.equal(qbSendFocus.isActive, true);
    assert.equal(qbSendFocus.ready, "1");
    assert.equal(qbSendFocus.bg, "rgb(145, 109, 176)", "P0-3: quote bar purple send button must stay purple on :focus-visible");
    assert.equal(qbSendFocus.border, "rgb(237, 240, 245)", "P0-3: quote bar purple send button must show brightened border on :focus-visible");
    assert.equal(qbSendFocus.outline, "none");

    // Re-trigger REAL VISIBLE [ 引用 ] selection bubble + hover quote button for 04-selection-quote-and-bar.png (P0-5)!
    // Hover msg-bot-2 FIRST (in case Playwright scrolls), THEN trigger selection bubble so both stay simultaneously visible.
    await page.locator('[data-message-id="msg-bot-2"]').hover();
    await page.waitForSelector('#paseo-watch-hover-quote-btn', { state: "visible" });
    await selectPhraseInMsg1();
    await page.waitForTimeout(80);
    const bothFloatingVisible = await page.evaluate(() => ({
      sel: getComputedStyle(document.getElementById("paseo-watch-selection-quote-btn")).display,
      hover: getComputedStyle(document.getElementById("paseo-watch-hover-quote-btn")).display,
    }));
    assert.equal(bothFloatingVisible.sel, "flex", "04 shot must capture real visible [ 引用 ] selection bubble");
    assert.equal(bothFloatingVisible.hover, "flex", "04 shot must capture real visible top-edge hover quote button");
    if (REVIEW_DIR) {
      await page.screenshot({ path: join(REVIEW_DIR, "04-selection-quote-and-bar.png") });
    }
    await captureCrop("顶栏项目筛选按钮", '[data-testid="paseo-watch-project-filter"]');
    await captureCrop("悬停整条引用按钮", '#paseo-watch-hover-quote-btn');
    await captureCrop("引用条直发按钮", '[data-testid="paseo-watch-quote-send-btn"]');
    await captureCrop("引用条取消按钮", '[data-testid="paseo-watch-quote-close-btn"]');

    const audit1 = await auditIconCenteringAndZeroOutline(page, [
      '[data-testid="paseo-watch-project-filter"]',
      '#paseo-watch-hover-quote-btn',
      '#paseo-watch-selection-quote-btn',
      '[data-testid="paseo-watch-quote-send-btn"]',
      '[data-testid="paseo-watch-quote-fill-btn"]',
      '[data-testid="paseo-watch-quote-close-btn"]',
      '[data-testid="paseo-watch-dock-toggle"]',
      '[data-testid="paseo-watch-split-settings"]',
    ]);
    assert.deepEqual(audit1.outlineViolations, []);
    for (const d of audit1.iconDrifts) {
      assert.ok(d.dx <= 0.5 && d.dy <= 0.5, `ALN-21 drift > 0.5px on ${d.sel}: dx=${d.dx}, dy=${d.dy}`);
    }

    // Test Quote Bar error retention + switching quote clears stale error (P1-3)
    await page.evaluate(() => { window.__harness.failNextSendReply = true; });
    await quoteInput.focus();
    await quoteInput.press("Enter");
    await page.waitForSelector('[data-testid="paseo-watch-quote-error"]');
    assert.equal(await quoteInput.inputValue(), "这段按方案 A 执行");

    // Hover msg-bot-2 and switch quote -> old error clears cleanly!
    await page.locator('[data-message-id="msg-bot-2"]').hover();
    await page.waitForSelector('#paseo-watch-hover-quote-btn', { state: "visible" });
    await page.locator('#paseo-watch-hover-quote-btn').click();
    await page.waitForTimeout(40);
    assert.equal(
      await page.evaluate(() => document.querySelector('[data-testid="paseo-watch-quote-error"]')?.hasAttribute("hidden")),
      true,
      "P1-3: switching quote must clear previous error",
    );

    // Submit via Enter
    await quoteInput.focus();
    await quoteInput.press("Enter");
    await page.waitForSelector('[data-testid="paseo-watch-quote-bar"]', { state: "detached" });

    // Light theme shot with expanded decision card + native quote bar (P0-5)
    await page.evaluate(() => {
      window.__setTheme("light");
      window.__harness.resetDecisionsForLightShot();
    });
    await page.waitForSelector('[data-testid="pw-decision-card"]');
    await page.locator('[data-testid="pw-decision-expand-reply"]').first().click();
    await page.locator('[data-testid="pw-decision-option-opt-l1"]').click();
    await page.locator('[data-testid="pw-decision-reply-input"]').fill("浅色模式排版验收通过");
    await page.locator('[data-message-id="msg-bot-2"]').hover();
    await page.waitForSelector('#paseo-watch-hover-quote-btn', { state: "visible" });
    await page.locator('#paseo-watch-hover-quote-btn').click();
    await page.waitForSelector('[data-testid="paseo-watch-quote-bar"]');
    await page.locator('[data-testid="paseo-watch-quote-quick-input"]').fill("浅色下引用预览条校验");
    await page.waitForTimeout(100);
    if (REVIEW_DIR) {
      await page.screenshot({ path: join(REVIEW_DIR, "09-light-decision-and-quote.png") });
    }
    await page.locator('[data-testid="paseo-watch-quote-close-btn"]').click();
    await page.evaluate(() => {
      window.__setTheme("dark");
      window.__harness.pushLiveDecision({
        id: "dec-light-1", title: "浅色模式决策校验", prompt: "done", status: "resolved",
        createdAt: new Date().toISOString(), options: [],
      });
    });
    await page.waitForTimeout(80);

    // 4. Test P0-2: Long-list virtualized cross-project jump-back lands on msg-old-virtualized and is NOT yanked to bottom!
    const beforeScroll = await page.evaluate(() => {
      const scroller = document.querySelector('[data-testid="agent-chat-scroll"]');
      scroller.scrollTop = 180;
      window.__setManyProjects();
      return scroller.scrollTop;
    });
    assert.ok(Math.abs(beforeScroll - 180) <= 2);

    // Capture 05-project-filter-dropdown.png (>8 projects with search box) & check anchor right-edge stability (P1-5)
    await page.locator('[data-testid="paseo-watch-project-filter"]').click();
    await page.waitForSelector('[data-testid="paseo-watch-project-search"]');
    await page.locator('#paseo-watch-project-dropdown [role="option"]').nth(1).hover();
    await page.waitForTimeout(60);
    const dropdownRightWithoutClear = await page.evaluate(() =>
      Math.round(document.getElementById("paseo-watch-project-dropdown").getBoundingClientRect().right),
    );
    if (REVIEW_DIR) {
      await page.screenshot({ path: join(REVIEW_DIR, "05-project-filter-dropdown.png") });
    }
    await page.keyboard.press("Escape");
    await page.waitForSelector('#paseo-watch-project-dropdown', { state: "detached" });

    // Trigger cross-project jump from virtualized fallback button into PROJ_A (with partial: true to verify B-P1-4 banner!)
    await page.evaluate(() => { window.__harness.partialNextProjectLoad = true; });
    await page.locator('[data-message-id="msg-quoted-virtual"] [data-testid="pw-quote-open-project-btn"]').click();
    await page.waitForSelector('#paseo-watch-project-thread [data-message-id="msg-old-virtualized"]');
    await page.waitForTimeout(180);

    const longJumpCheck = await page.evaluate(() => {
      const scrollEl = document.querySelector('#paseo-watch-project-thread .pw-pt-scroll');
      const target = scrollEl.querySelector('[data-message-id="msg-old-virtualized"]');
      const sRect = scrollEl.getBoundingClientRect();
      const tRect = target.getBoundingClientRect();
      const ptBar = document.querySelector('#paseo-watch-project-thread .pw-pt-bar');
      const dockBar = document.querySelector('[data-testid="pw-queue-status-filter"]').parentElement.parentElement;
      const partial = document.querySelector('[data-testid="paseo-watch-project-partial"]');
      return {
        scrollHeight: scrollEl.scrollHeight,
        clientHeight: scrollEl.clientHeight,
        scrollTop: scrollEl.scrollTop,
        maxScroll: scrollEl.scrollHeight - scrollEl.clientHeight,
        targetVisible: tRect.bottom > sRect.top && tRect.top < sRect.bottom,
        flashed: target.getAttribute("data-pw-msg-flash"),
        ptBarH: Math.round(ptBar.getBoundingClientRect().height),
        barBottomDiff: Math.abs(ptBar.getBoundingClientRect().bottom - dockBar.getBoundingClientRect().bottom),
        hasDupBackBtn: Boolean(ptBar.querySelector('[data-testid="paseo-watch-project-back-all"]')),
        hasDupName: Boolean(ptBar.querySelector(".pw-pt-name")),
        partialText: partial?.textContent || "",
      };
    });
    assert.ok(longJumpCheck.maxScroll > 350, `expected real long-list scroll overflow, got ${longJumpCheck.maxScroll}`);
    assert.equal(longJumpCheck.targetVisible, true, "P0-2: located message must be visible in viewport");
    assert.ok(longJumpCheck.scrollTop < longJumpCheck.maxScroll - 100, `P0-2: scrollTop was yanked to bottom (${longJumpCheck.scrollTop}/${longJumpCheck.maxScroll})`);
    assert.equal(longJumpCheck.flashed, "1");
    assert.equal(longJumpCheck.ptBarH, 38, "P1-4: .pw-pt-bar must be 38px");
    assert.ok(longJumpCheck.barBottomDiff <= 1, `P1-4: .pw-pt-bar bottom must align flush with right dock filter bar (diff=${longJumpCheck.barBottomDiff})`);
    assert.equal(longJumpCheck.hasDupBackBtn, false, "P1-4: remove duplicated back button in .pw-pt-bar");
    assert.equal(longJumpCheck.hasDupName, false, "P1-4: remove duplicated project name in .pw-pt-bar");
    assert.match(longJumpCheck.partialText, /历史暂不完整/, "B-P1-4: partialReason banner must show while preserving items");

    // Verify P1-5 dropdown anchor stability WITH [×] visible
    await page.locator('[data-testid="paseo-watch-project-filter"]').click();
    await page.waitForSelector('#paseo-watch-project-dropdown');
    const dropdownRightWithClear = await page.evaluate(() =>
      Math.round(document.getElementById("paseo-watch-project-dropdown").getBoundingClientRect().right),
    );
    assert.ok(
      Math.abs(dropdownRightWithClear - dropdownRightWithoutClear) <= 1,
      `P1-5: project dropdown shifted when [x] appeared (${dropdownRightWithoutClear} -> ${dropdownRightWithClear})`,
    );
    await page.keyboard.press("Escape");

    // Verify P0-4 Safe Markdown rendering & XSS immunity
    const mdCheck = await page.evaluate(() => {
      const target = document.querySelector('#paseo-watch-project-thread [data-message-id="msg-old-virtualized"] .pw-pt-body');
      const bot1 = document.querySelector('#paseo-watch-project-thread [data-message-id="msg-bot-1"] .pw-pt-body');
      const links = [...target.querySelectorAll("a")];
      return {
        xssFired: Boolean(window.__xssFired),
        hasHeading: Boolean(target.querySelector(".pw-md-h")),
        hasStrong: Boolean(target.querySelector("strong")),
        hasInlineCode: Boolean(target.querySelector("code.pw-md-code")),
        hasList: Boolean(target.querySelector("ul.pw-md-list li")),
        hasPreCode: Boolean(bot1.querySelector("pre.pw-md-pre code")),
        safeLinks: links.map((a) => a.getAttribute("href")),
        hasRawStars: target.textContent.includes("**保持定位位置**"),
      };
    });
    assert.equal(mdCheck.xssFired, false, "P0-4: XSS script must never execute");
    assert.equal(mdCheck.hasHeading, true);
    assert.equal(mdCheck.hasStrong, true);
    assert.equal(mdCheck.hasInlineCode, true);
    assert.equal(mdCheck.hasList, true);
    assert.equal(mdCheck.hasPreCode, true);
    assert.deepEqual(mdCheck.safeLinks, ["https://example.com/kfl"], "P0-4: javascript: link must be neutralized");
    assert.equal(mdCheck.hasRawStars, false, "P0-4: raw markdown syntax must be rendered, not dumped verbatim");

    // Scroll to bottom of PROJ_A to inspect rich Markdown + card strip + local DOM toggle + inline quote + multiline grow
    await page.evaluate(() => {
      const scrollEl = document.querySelector('#paseo-watch-project-thread .pw-pt-scroll');
      scrollEl.scrollTop = scrollEl.scrollHeight;
    });
    await page.waitForTimeout(80);

    // P0-4 Local DOM expand: select text in msg-bot-1, store node ref, click card strip -> node & selection preserved!
    const localToggleCheck = await page.evaluate(() => {
      const botRow = document.querySelector('#paseo-watch-project-thread [data-message-id="msg-bot-1"]');
      window.__savedBotRowRef = botRow;
      const p = botRow.querySelector("p");
      const r = document.createRange();
      r.selectNodeContents(p);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      return sel.toString().length;
    });
    assert.ok(localToggleCheck > 5);
    await page.locator('#paseo-watch-project-thread [data-message-id="msg-card-1"] .pw-pt-card-strip').click();
    await page.waitForTimeout(80);
    const afterCardExpand = await page.evaluate(() => {
      const botRow = document.querySelector('#paseo-watch-project-thread [data-message-id="msg-bot-1"]');
      const cardRow = document.querySelector('#paseo-watch-project-thread [data-message-id="msg-card-1"]');
      const cardBody = cardRow.querySelector(".pw-pt-card-body");
      return {
        sameNode: botRow === window.__savedBotRowRef,
        selectionSurvived: (window.getSelection()?.toString() || "").length > 5,
        expandedAttr: cardRow.getAttribute("data-expanded"),
        cardHasStrong: Boolean(cardBody.querySelector("strong")),
        cardHasList: Boolean(cardBody.querySelector("li")),
        cardHasStatusIcon: Boolean(cardRow.querySelector(".pw-pt-card-icon svg")),
        cardHasChevron: Boolean(cardRow.querySelector(".pw-pt-card-chevron svg")),
      };
    });
    assert.equal(afterCardExpand.sameNode, true, "P0-4: expanding card must use local DOM toggle, not rebuild scrollEl");
    assert.equal(afterCardExpand.selectionSurvived, true, "P0-4: expanding card must preserve text selection");
    assert.equal(afterCardExpand.expandedAttr, "1");
    assert.equal(afterCardExpand.cardHasStrong, true);
    assert.equal(afterCardExpand.cardHasList, true);
    assert.equal(afterCardExpand.cardHasStatusIcon, true);
    assert.equal(afterCardExpand.cardHasChevron, true);

    // P0-1 + P1-3: Hover .pw-pt-row -> inline quote button appears (no floating hover quote), click -> pure quote preview strip (no dual inputs!)
    await page.locator('#paseo-watch-project-thread [data-message-id="msg-bot-1"]').hover();
    await page.waitForTimeout(160);
    await captureCrop("项目视图行内引用按钮(pw-pt-row-quote-btn)", '#paseo-watch-project-thread [data-message-id="msg-bot-1"] [data-testid="pw-pt-row-quote-btn"]');
    const ptHoverCheck = await page.evaluate(() => {
      const floating = document.getElementById("paseo-watch-hover-quote-btn");
      return Boolean(floating && getComputedStyle(floating).display !== "none");
    });
    assert.equal(ptHoverCheck, false, "P0-1: .pw-pt-row must use inline quote button, never floating hover quote");
    await page.locator('#paseo-watch-project-thread [data-message-id="msg-bot-1"] [data-testid="pw-pt-row-quote-btn"]').click();
    await page.waitForSelector('[data-testid="paseo-watch-quote-bar"]');
    const projectQuoteBar = await page.evaluate(() => {
      const bar = document.getElementById("paseo-watch-quote-bar");
      const qInp = bar.querySelector('[data-testid="paseo-watch-quote-quick-input"]');
      const qSend = bar.querySelector('[data-testid="paseo-watch-quote-send-btn"]');
      const qFill = bar.querySelector('[data-testid="paseo-watch-quote-fill-btn"]');
      return {
        mode: bar.getAttribute("data-mode"),
        inputHidden: getComputedStyle(qInp).display === "none",
        sendHidden: getComputedStyle(qSend).display === "none",
        fillHidden: getComputedStyle(qFill).display === "none",
      };
    });
    assert.equal(projectQuoteBar.mode, "project");
    assert.equal(projectQuoteBar.inputHidden, true, "P1-3: project view quote bar must hide quick input (no dual inputs)");
    assert.equal(projectQuoteBar.sendHidden, true, "P1-3: project view quote bar must hide quick send (no dual send)");
    assert.equal(projectQuoteBar.fillHidden, true);

    // P0-4 Multiline auto-grow textarea + P0-3 purple send focus + P2-4 15px icon
    const ptInput = page.locator('[data-testid="paseo-watch-project-composer-input"]');
    await ptInput.focus();
    await page.keyboard.type("第一行验收说明");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("第二行多行增高校验");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("第三行准备发送");
    await page.keyboard.press("Tab");
    await page.waitForTimeout(180);

    const ptComposerCheck = await page.evaluate(() => {
      const ta = document.querySelector('[data-testid="paseo-watch-project-composer-input"]');
      const send = document.querySelector('[data-testid="paseo-watch-project-composer-send"]');
      const svg = send.querySelector("svg");
      const sendCs = getComputedStyle(send);
      return {
        isActive: document.activeElement === send,
        taH: Math.round(ta.getBoundingClientRect().height),
        sendBg: sendCs.backgroundColor,
        sendBorder: sendCs.borderTopColor,
        sendOutline: sendCs.outlineStyle,
        iconW: Math.round(svg.getBoundingClientRect().width),
      };
    });
    assert.equal(ptComposerCheck.isActive, true);
    assert.ok(ptComposerCheck.taH >= 54 && ptComposerCheck.taH <= 120, `P0-4: multiline input must auto-grow, got ${ptComposerCheck.taH}px`);
    assert.equal(ptComposerCheck.sendBg, "rgb(145, 109, 176)", "P0-3: project send button must keep purple bg on :focus-visible");
    assert.equal(ptComposerCheck.sendBorder, "rgb(237, 240, 245)", "P0-3: project send button must show brightened border on :focus-visible");
    assert.equal(ptComposerCheck.sendOutline, "none");
    assert.equal(ptComposerCheck.iconW, 15, "P2-4: 36x36 send icon must be 15px");

    await captureCrop("顶栏清除项目筛选按钮", '[data-testid="paseo-watch-project-clear"]');
    await captureCrop("项目视图刷新按钮", '[data-testid="paseo-watch-project-refresh"]');
    await captureCrop("项目视图发送按钮", '[data-testid="paseo-watch-project-composer-send"]');
    // Scroll to bottom so expanded card strip (msg-card-1), Markdown (msg-bot-1), quote row (msg-quote-1),
    // fixed partial banner, pure quote preview strip, and multiline composer are ALL visible together!
    await page.evaluate(() => {
      const s = document.querySelector('#paseo-watch-project-thread .pw-pt-scroll');
      if (s) s.scrollTop = s.scrollHeight;
    });
    await page.locator('#paseo-watch-project-thread [data-message-id="msg-bot-1"]').hover();
    await page.waitForTimeout(160);
    if (REVIEW_DIR) {
      await page.screenshot({ path: join(REVIEW_DIR, "06-project-focused-thread.png") });
      await page.evaluate(() => window.__setTheme("light"));
      await page.waitForTimeout(100);
      await page.screenshot({ path: join(REVIEW_DIR, "10-light-project-thread.png") });
      await page.evaluate(() => window.__setTheme("dark"));
      await page.waitForTimeout(80);
    }

    const audit2 = await auditIconCenteringAndZeroOutline(page, [
      '[data-testid="paseo-watch-project-clear"]',
      '[data-testid="paseo-watch-project-refresh"]',
      '[data-testid="paseo-watch-project-composer-send"]',
    ]);
    assert.deepEqual(audit2.outlineViolations, []);
    for (const d of audit2.iconDrifts) {
      assert.ok(d.dx <= 0.5 && d.dy <= 0.5, `ALN-21 drift > 0.5px on ${d.sel}: dx=${d.dx}, dy=${d.dy}`);
    }

    // Submit multiline message via Enter -> resets textarea back to 36px & clears pure quote strip
    await ptInput.focus();
    await ptInput.press("Enter");
    await page.waitForFunction(() =>
      window.__harness.rpcCalls.some((c) => c.name === "watch.send-bot-reply" && c.input.replyText.includes("第一行验收说明")),
    );
    await page.waitForTimeout(80);
    const resetTaH = await page.evaluate(() =>
      Math.round(document.querySelector('[data-testid="paseo-watch-project-composer-input"]').getBoundingClientRect().height),
    );
    assert.equal(resetTaH, 36, "P0-4: textarea height must reset to 36px after send");

    // B-P1-4 Anchor pagination: load older page using nextBeforeMessageId
    await page.evaluate(() => {
      document.querySelector('#paseo-watch-project-thread .pw-pt-scroll').scrollTop = 0;
    });
    await page.locator('[data-testid="paseo-watch-project-load-more"]').click();
    await page.waitForSelector('#paseo-watch-project-thread [data-message-id="msg-old-a"]');
    const loadOlderCall = await page.evaluate(() =>
      window.__harness.rpcCalls.filter((c) => c.name === "watch.get-project-thread" && c.input.beforeMessageId).at(-1),
    );
    assert.equal(loadOlderCall?.input.beforeMessageId, "msg-old-virtualized", "B-P1-4: load more must pass nextBeforeMessageId");

    // Capture 07-project-empty-state.png & 08-project-error-state.png (P0-5)
    await page.locator('[data-testid="paseo-watch-project-filter"]').click();
    await page.locator('[data-testid="paseo-watch-project-search"]').fill("empty-sandbox");
    await page.locator('#paseo-watch-project-dropdown [role="option"]').first().click();
    await page.waitForSelector('[data-testid="paseo-watch-project-empty"]');
    if (REVIEW_DIR) {
      await page.screenshot({ path: join(REVIEW_DIR, "07-project-empty-state.png") });
    }

    await page.evaluate(() => { window.__harness.failNextProjectLoad = true; });
    await page.locator('[data-testid="paseo-watch-project-filter"]').click();
    await page.locator('[data-testid="paseo-watch-project-search"]').fill("starcode");
    await page.locator('#paseo-watch-project-dropdown [role="option"]').first().click();
    await page.waitForSelector('[data-testid="paseo-watch-project-error"]');
    if (REVIEW_DIR) {
      await page.screenshot({ path: join(REVIEW_DIR, "08-project-error-state.png") });
    }

    // Return to all -> restores native scrollTop!
    await page.locator('[data-testid="paseo-watch-project-error"] button', { hasText: "切回全部" }).click();
    await page.waitForSelector('#paseo-watch-project-thread', { state: "detached" });
    await page.waitForTimeout(80);
    const restoredScroll = await page.evaluate(() => document.querySelector('[data-testid="agent-chat-scroll"]').scrollTop);
    assert.ok(Math.abs(restoredScroll - 180) <= 2, `native scrollTop lost on return: ${restoredScroll}`);

    // 5. Narrow 760px macOS + 640px breakpoint + 390px mobile (P0-1 resize hide, P1-5 tightened widths & hidden clear btn)
    await page.locator('[data-message-id="msg-bot-2"]').hover();
    await page.waitForSelector('#paseo-watch-hover-quote-btn', { state: "visible" });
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
      const hoverBtn = document.getElementById("paseo-watch-hover-quote-btn");
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        barRight: bar.getBoundingClientRect().right,
        toggleLeft: toggle.getBoundingClientRect().left,
        hoverHiddenOnResize: !hoverBtn || getComputedStyle(hoverBtn).display === "none",
        projMaxW: getComputedStyle(bar).getPropertyValue("--pw-project-width").trim(),
        hostMaxW: getComputedStyle(bar).getPropertyValue("--pw-host-width").trim(),
      };
    });
    assert.equal(macClearance.overflow, false, "horizontal overflow at 760px");
    assert.equal(macClearance.hoverHiddenOnResize, true, "P0-1: hover quote must auto-hide on resize");
    assert.equal(macClearance.projMaxW, "112px", "P1-5: 640-899px project width must be 112px");
    assert.equal(macClearance.hostMaxW, "96px", "P1-5: 640-899px host width must be 96px");
    assert.ok(macClearance.barRight <= macClearance.toggleLeft - 8);
    if (REVIEW_DIR) {
      await page.screenshot({ path: join(REVIEW_DIR, "11-narrow-760-and-macos-header.png") });
    }

    // 640px check
    await page.setViewportSize({ width: 640, height: 844 });
    await page.waitForTimeout(120);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, "overflow at 640px");

    // 390px mobile check with active project filter -> projectClearBtn hidden & max-width 72px!
    await page.evaluate(() => window.__setMacHeaderMode(false));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(140);
    const mobileCheck = await page.evaluate(() => {
      const bar = document.getElementById("paseo-watch-web-top-tabs");
      const botTab = bar.querySelector('[aria-label="切换到星台对话"]');
      const queueTab = bar.querySelector('[aria-label="切换到待关注队列"]');
      const clearBtn = bar.querySelector('[data-testid="paseo-watch-project-clear"]');
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        botW: botTab.getBoundingClientRect().width,
        queueW: queueTab.getBoundingClientRect().width,
        projMaxW: getComputedStyle(bar).getPropertyValue("--pw-project-width").trim(),
        clearHidden: getComputedStyle(clearBtn).display === "none",
      };
    });
    assert.equal(mobileCheck.overflow, false, "horizontal overflow at 390px");
    assert.ok(mobileCheck.botW >= 72 && mobileCheck.queueW >= 72);
    assert.equal(mobileCheck.projMaxW, "72px", "P1-5: <640px project width must be 72px");
    assert.equal(mobileCheck.clearHidden, true, "P1-5: <640px projectClearBtn must be hidden");

    // 6. Compose complete VER-1b 3x zoomed contact sheet (P0-5)
    if (REVIEW_DIR && microCrops.length > 0) {
      const sheetPage = await context.newPage();
      await sheetPage.setViewportSize({ width: 1120, height: 760 });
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
          <div style="font-size:15px;font-weight:700;margin-bottom:14px;">KFL 2.1.0 VER-1b 3× Micro-Control Inspection Sheet (${microCrops.length} controls)</div>
          <div style="display:flex;flex-wrap:wrap;gap:14px;align-items:flex-start;">${cardsHtml}</div>
        </body>`,
      );
      await sheetPage.waitForTimeout(80);
      await sheetPage.screenshot({ path: join(REVIEW_DIR, "12-ver1b-3x-micro-controls.png"), fullPage: true });
      await sheetPage.close();
    }

    assert.deepEqual(pageErrors, [], `unexpected console/page errors: ${pageErrors.join("; ")}`);
    await page.close();
    await context.close();
  },
);

test(
  "Codex B contracts & races: ordinary workspace ignores pasted quote wire, cross-project & cross-host async races blocked in Web & RN WatchProjectThread",
  { skip: !chrome && "Set CHROME_BIN to a Chromium executable", timeout: 120000 },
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
        try { await fn(); } catch (err) { cleanupErrors.push(err.message); }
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
        if (browserProfile) assert.equal(existsSync(browserProfile), false);
      });
      await clean(async () =>
        assert.deepEqual((await processTree()).filter((p) => ownedPids.has(p.ProcessId)), []),
      );
      assert.deepEqual(cleanupErrors, []);
    });

    const jsBundle = await bundleRaceAndBoundaryApp();
    server = createServer((req, res) => {
      const isJs = req.url === "/race-bundle.js";
      res
        .writeHead(200, { "content-type": isJs ? "application/javascript; charset=utf-8" : "text/html; charset=utf-8" })
        .end(isJs ? jsBundle : RACE_HTML_SHELL);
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

    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error") pageErrors.push(m.text()); });

    await page.goto(`http://127.0.0.1:${ports[0]}/h/local/workspace/bot-a`);
    await page.waitForSelector("#ordinary-quote-box");
    await page.waitForFunction(() => window.__race.transformAuth()?.signed === "watch-quoted-reply");
    assert.deepEqual(await page.evaluate(() => window.__race.transformAuth()), {
      signed: "watch-quoted-reply", forgedNative: true, changedNative: true,
      ordinaryNative: true, botManualNative: true, projectNative: true,
    });

    // 1. B-P1-1: Ordinary workspace never renders Stargaze quote/project card chrome; Duty Bot does!
    const quoteAuth = await page.evaluate(() => ({
      ordHasCard: Boolean(document.querySelector('#ordinary-quote-box [data-testid="paseo-watch-quoted-reply-card"]')),
      ordHasFallback: Boolean(document.querySelector('#ordinary-quote-box [data-testid="paseo-watch-plain-quote-fallback"]')),
      ordText: document.getElementById("ordinary-quote-box").textContent,
      ordProjHasCard: Boolean(document.querySelector('#ordinary-project-box [data-testid="paseo-watch-project-reply-card"]')),
      ordProjText: document.getElementById("ordinary-project-box").textContent,
      botHasCard: Boolean(document.querySelector('#bot-quote-box [data-testid="paseo-watch-quoted-reply-card"]')),
    }));
    assert.equal(quoteAuth.ordHasCard, false, "B-P1-1: ordinary workspace must not render quote card");
    assert.equal(quoteAuth.ordHasFallback, true);
    assert.match(quoteAuth.ordText, /\[星台引用/);
    assert.equal(quoteAuth.ordProjHasCard, false, "B-P1-1: ordinary workspace must not render project reply card");
    assert.match(quoteAuth.ordProjText, /\[星台项目/);
    assert.equal(quoteAuth.botHasCard, true, "Duty Bot conversation must render quote card");

    // 2. B-P1-3 + B-P1-4 + P1-6: RN WatchProjectThread async load race (A slow -> switch to B -> A resolves late)
    await page.waitForSelector('#rn-thread-box [data-testid="paseo-loading"]');
    await page.evaluate(() => window.__race.switchRnProject(window.__race.PROJ_B));
    await page.waitForSelector('#rn-thread-box [data-testid="pw-project-partial-banner"]');
    // Resolve stale A load LATE -> must NOT overwrite B's message or partial banner!
    await page.evaluate(() => {
      window.__race.resolveLoad("rn-load-A", {
        ok: true, watchBotId: "bot-1", projects: [], decisions: [],
        items: [{ messageId: "stale-a", role: "assistant", projectKeys: [window.__race.PROJ_A], snippetPreview: "迟到的 A", text: "迟到的 A", createdAt: new Date().toISOString() }],
        totalCount: 1, hasMore: false,
      });
    });
    await page.waitForTimeout(80);
    const rnRaceCheck = await page.evaluate(() => {
      const box = document.getElementById("rn-thread-box");
      const row = box.querySelector('[data-testid="pw-rn-pt-row"]');
      const acts = row.querySelector('[data-testid="pw-rn-pt-row-actions"]');
      return {
        text: box.textContent,
        restOpacity: getComputedStyle(acts).opacity,
      };
    });
    assert.match(rnRaceCheck.text, /Beta 最新消息/);
    assert.doesNotMatch(rnRaceCheck.text, /迟到的 A/, "B-P1-3: stale RN Project A load overwrote Project B");
    assert.equal(rnRaceCheck.restOpacity, "0", "P1-6: RN WatchProjectThread row quote button must hide at rest");

    // Hover RN row -> reveals inline quote button
    await page.locator('#rn-thread-box [data-testid="pw-rn-pt-row"]').first().hover();
    await page.waitForTimeout(160);
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.querySelector('#rn-thread-box [data-testid="pw-rn-pt-row-actions"]')).opacity),
      "1",
    );

    // RN anchor pagination using nextBeforeMessageId
    await page.locator('#rn-thread-box [data-testid="pw-project-load-more"]').click();
    await page.waitForFunction(() => document.getElementById("rn-thread-box").textContent.includes("Beta 较早消息"));

    // 3. B-P1-3: Web Project Thread async load race & send race & cross-host isolation!
    await page.evaluate(() => {
      window.__paseoWatchSharedTabs.setProjectFilter(window.__race.PROJ_A);
    });
    await page.waitForSelector('#paseo-watch-project-thread [data-testid="paseo-watch-project-loading"]');
    // Type & fire slow send in Project A, then switch immediately to Project B!
    await page.locator('[data-testid="paseo-watch-project-composer-input"]').fill("发给 A 的慢消息");
    await page.locator('[data-testid="paseo-watch-project-composer-input"]').press("Enter");
    await page.evaluate(() => {
      window.__paseoWatchSharedTabs.setProjectFilter(window.__race.PROJ_B);
    });
    await page.waitForSelector('#paseo-watch-project-thread [data-message-id="web-b-1"]');

    // Type draft in Project B & attach a quote in Project B
    await page.locator('[data-testid="paseo-watch-project-composer-input"]').fill("B 的珍贵草稿");
    await page.locator('#paseo-watch-project-thread [data-message-id="web-b-1"]').hover();
    await page.locator('#paseo-watch-project-thread [data-message-id="web-b-1"] [data-testid="pw-pt-row-quote-btn"]').click();
    await page.waitForSelector('[data-testid="paseo-watch-quote-bar"]');

    // Now resolve BOTH stale load A and stale send A!
    await page.evaluate(() => {
      window.__race.resolveLoad("web-load-A", {
        ok: true, watchBotId: "bot-1", projects: [], decisions: [],
        items: [{ messageId: "stale-web-a", role: "assistant", projectKeys: [window.__race.PROJ_A], snippetPreview: "迟到 Web A", text: "迟到 Web A", createdAt: new Date().toISOString() }],
        totalCount: 1, hasMore: false,
      });
      window.__race.resolveSend("web-send-A", { ok: true, messageId: "late-sent-a" });
    });
    await page.waitForTimeout(100);
    const webRaceAfter = await page.evaluate(() => ({
      hasWebB: Boolean(document.querySelector('#paseo-watch-project-thread [data-message-id="web-b-1"]')),
      hasStaleA: Boolean(document.querySelector('#paseo-watch-project-thread [data-message-id="stale-web-a"]')),
      draftVal: document.querySelector('[data-testid="paseo-watch-project-composer-input"]').value,
      quoteBarAlive: Boolean(document.getElementById("paseo-watch-quote-bar")),
    }));
    assert.equal(webRaceAfter.hasWebB, true);
    assert.equal(webRaceAfter.hasStaleA, false, "B-P1-3: stale Web Project A load overwrote Project B");
    assert.equal(webRaceAfter.draftVal, "B 的珍贵草稿", "B-P1-3: stale Web Project A send cleared Project B draft");
    assert.equal(webRaceAfter.quoteBarAlive, true, "B-P1-3: stale Web Project A send closed Project B quote bar");

    // Switch host route to remote-mac with IDENTICAL projectKey (PROJ_B) -> must isolate via (entry, projectKey) and load remote-b-1!
    await page.evaluate(() => {
      history.pushState({}, "", "/h/remote-mac/workspace/bot-b");
    });
    await page.waitForSelector('#paseo-watch-project-thread [data-message-id="remote-b-1"]');
    assert.equal(
      await page.evaluate(() => Boolean(document.querySelector('#paseo-watch-project-thread [data-message-id="web-b-1"]'))),
      false,
      "B-P1-3: switching host with same projectKey must isolate thread scope",
    );

    assert.deepEqual(pageErrors, [], `unexpected console/page errors: ${pageErrors.join("; ")}`);
    await page.close();
  },
);
