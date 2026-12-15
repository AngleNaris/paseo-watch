import assert from "node:assert/strict";
import test from "node:test";
import { build, stop } from "esbuild";
import { fileURLToPath } from "node:url";
import { PluginAttachmentItemSchema } from "@getpaseo/plugin";

// Real end-to-end unit tests covering index.client.tsx + quoteComposer.ts:
// addAttachmentSource registration, composer.addAttachment delivery, narrow/mobile unmounted
// addComposerItem, cold-start hydration, stale/archived bot recovery, plugin-screen focused=[],
// focus rejection, and honest non-swallowing error feedback.

async function loadQuoteHarness() {
  const resolveDir = fileURLToPath(new URL("../", import.meta.url));
  const rnShim = `
    export const Platform = { OS: "web" };
    export const Alert = { alert() {} };
    export const Linking = { openURL: async () => {} };
    export const StyleSheet = { create: (x) => x, hairlineWidth: 1 };
    export const View = () => null;
    export const Text = () => null;
    export const Pressable = () => null;
    export const ScrollView = () => null;
    export const Image = () => null;
    export const TextInput = () => null;
    export const Modal = () => null;
    export const ActivityIndicator = () => null;
  `;
  const paseoShim = `
    export const Icon = () => null;
    export const Loading = () => null;
    export const Markdown = () => null;
    export const Modal = Object.assign(() => null, { Content: () => null });
    export const ScrollView = () => null;
    export const SettingsAction = () => null;
    export const SettingsCard = () => null;
    export const SettingsInput = () => null;
    export const SettingsSection = () => null;
    export const SettingsSelect = () => null;
    export const SettingsSwitch = () => null;
    export const SidebarRow = () => null;
    export const copyText = async () => {};
    export const useToast = () => ({ show() {}, error() {} });
    export const useRpc = () => async () => ({});
    export const useSettings = () => ({ status: "loading" });
    export const useSubscription = () => ({ status: "live" });
    export const useComposer = () => { throw new Error("no composer context"); };
    export const useComposers = () => [];
    export const defineRpc = (x) => x;
    export const defineSettings = (x) => x;
    export const defineSubscription = (x) => x;
    export const PluginAttachmentSearchPayloadSchema = {};
  `;
  const webStub = `
    const state = { options: null, notices: [], urlConv: null };
    export const __webState = state;
    export function resetWebStub() { state.options = null; state.notices = []; state.urlConv = null; }
    export function isWebPlatform() { return true; }
    export function getWebTimelineConversation() { return state.urlConv; }
    export function pairedQuestionNotices() { return { sync() {}, clear() {} }; }
    export function boundaryTimelineCards() { return { sync() {}, clear() {} }; }
    export function mountWebTopTabs(opts) { state.options = opts; return { update() {}, destroy() {} }; }
    export function showWebWatchNotice(msg, variant) { state.notices.push({ msg, variant }); }
    export function reportWatchNavigationError(title, err) { state.notices.push({ msg: title + ":" + String(err), variant: "error" }); }
    export function notifyAndroidWatchCounts() { return null; }
    export function notifyAndroidWatchRoute() {}
    export function clearAndroidWatchCounts() {}
    export function disposeWatchImageLightbox() {}
    export function updateWebTopTabsTheme() {}
    export function locateWebWatchMessage() { return false; }
    export function refreshWebActiveProjectThread() {}
    export function ensureWatchCardStyles() {}
    export function blurActiveWebElement() {}
    export function findClosestWatchMessageId() { return null; }
    export function scrollToWatchMessageInDom() { return false; }
    export function stabilizeCardToggleScroll() {}
    export function createWebMediaUrl() { return ""; }
    export function decodeMediaText() { return ""; }
    export function formatWatchMediaError(e) { return String(e); }
    export function mountWatchWebMedia() { return () => {}; }
    export function openExternal() {}
    export function openWatchImageLightbox() {}
    export function revokeWebBlobUrl() {}
    export function triggerWebDownload() {}
    export function bindWebPasteFiles() { return () => {}; }
    export function disableWebScrollAnchoring() {}
    export function isWebTopTabsMounted() { return false; }
    export function navigateWatchHostSurface() {}
    export function notifyAndroidActiveWatchEvents() {}
    export function pickWebReplyAttachments() { return Promise.resolve([]); }
    export function processWebFilesToReplyAttachments() { return Promise.resolve({ items: [], errors: [] }); }
    export function subscribeWebTopTabs() { return () => {}; }
    export function isWebSplitMode() { return false; }
    export function isWebDockCollapsed() { return false; }
    export function setWebDockCollapsed() {}
    export function setWebQuoteDraft() {}
    export function setWebProjectFilter() {}
  `;
  const entry = `
    export { default as contribute } from "./index.client";
    export { attachQuoteToNativeComposer, resolveDutyBotComposerSync } from "./client/quoteComposer";
    export { setActiveQuoteDraft, clearActiveQuoteDraft, setWatchBotAgentId } from "./client/watchCollabBus";
    export { __webState, resetWebStub } from "./client/web";
  `;
  let bundled;
  try {
    const out = await build({
      stdin: { contents: entry, loader: "tsx", resolveDir },
      bundle: true,
      write: false,
      platform: "node",
      format: "esm",
      logLevel: "silent",
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [
        {
          name: "quote-test-shim",
          setup(b) {
            b.onResolve({ filter: /^react-native$/ }, () => ({ path: "rn", namespace: "shim" }));
            b.onResolve({ filter: /^@getpaseo\/plugin(?:\/client(?:\/ui)?)?$/ }, () => ({ path: "paseo", namespace: "shim" }));
            b.onResolve({ filter: /\/web(?:\.ts)?$|^\.\/web$/ }, () => ({ path: "web", namespace: "shim" }));
            b.onLoad({ filter: /^rn$/, namespace: "shim" }, () => ({ contents: rnShim, loader: "js", resolveDir }));
            b.onLoad({ filter: /^paseo$/, namespace: "shim" }, () => ({ contents: paseoShim, loader: "js", resolveDir }));
            b.onLoad({ filter: /^web$/, namespace: "shim" }, () => ({ contents: webStub, loader: "js", resolveDir }));
          },
        },
      ],
    });
    bundled = out.outputFiles[0].text;
  } finally {
    await stop();
  }
  return import(`data:text/javascript;base64,${Buffer.from(bundled, "utf8").toString("base64")}`);
}

function createRealPaseoComposerHost({
  agentsById = {},
  focusedAgentId = null,
  initialPrompt = "",
  focusError = null,
  throwOnAddAttachment = null,
  listedAgents = [],
  stateBotAgentId = null,
  delayStateRpc = false,
} = {}) {
  const registeredSources = new Map();
  const stateGate = {};
  if (delayStateRpc) {
    stateGate.promise = new Promise((resolve) => { stateGate.resolve = resolve; });
  }
  const makeComposer = (agentId, spec) => {
    const attachments = spec.attachments ?? [];
    let prompt = spec.prompt ?? initialPrompt;
    let focusCalls = 0;
    const composer = {
      context: "agent",
      get prompt() { return prompt; },
      get attachments() { return [...attachments]; },
      agent: {
        provider: "codex",
        model: "gpt-5",
        mode: "full-access",
        thinking: null,
        options: {},
        metadata: spec.metadata ?? { "paseoWatch.role": "duty-bot" },
      },
      setPrompt(next) { prompt = next; },
      insertText(next) { prompt += next; },
      async focus() {
        focusCalls += 1;
        if (focusError) throw focusError;
      },
      addAttachment({ sourceId, item }) {
        if (throwOnAddAttachment) throw throwOnAddAttachment;
        const src = registeredSources.get(sourceId);
        if (!src) throw new Error(`Unknown attachment source: ${sourceId}`);
        PluginAttachmentItemSchema.parse(item);
        if (!attachments.some((a) => a.sourceId === sourceId && a.item.id === item.id)) {
          attachments.push({ sourceId, item: structuredClone(item) });
        }
      },
      removeAttachment({ sourceId, itemId }) {
        const idx = attachments.findIndex((a) => a.sourceId === sourceId && a.item.id === itemId);
        if (idx >= 0) attachments.splice(idx, 1);
      },
      async setProvider() {},
      async setModel() {},
      async setMode() {},
      async setThinking() {},
      async setOptions() {},
      async setMetadata() {},
      __stats: () => ({ prompt, attachments: [...attachments], focusCalls }),
    };
    return composer;
  };

  const composersById = new Map();
  for (const [id, spec] of Object.entries(agentsById)) {
    composersById.set(id, makeComposer(id, spec));
  }

  let currentStateBotId = stateBotAgentId;
  let currentFocusedId = focusedAgentId;
  let listAgentsCalls = 0;
  let getStateCalls = 0;

  const client = {
    paseo: {
      hosts: { list: async () => ({ self: { serverId: "srv_local", label: "THEBLUETREE" }, hosts: [] }) },
      agents: {
        list: async () => {
          listAgentsCalls += 1;
          return { entries: listedAgents, pageInfo: { hasMore: false } };
        },
      },
    },
    rpc: async (def) => {
      if (def.name === "watch.get-state") {
        getStateCalls += 1;
        if (stateGate.promise) await stateGate.promise;
        return {
          ok: true,
          latestSeq: 1,
          unreadCount: 0,
          counts: { running: 0, question: 0, permission: 0, failed: 0, completed: 0, totalActive: 0, hosts: [] },
          events: [],
          botMessages: [],
          botStatus: {
            running: false,
            botAgentId: currentStateBotId,
            botWorkspaceId: "wks_bot",
            provider: "codex",
            model: "gpt-5",
            modeId: "full-access",
            thinkingOptionId: null,
            error: null,
          },
          activeAgents: [],
          providers: [],
          memories: [],
        };
      }
      return { ok: true, items: [], projects: [], decisions: [], totalCount: 0, hiddenSystemCardCount: 0, hasMore: false };
    },
    subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
    openScreen() {},
    openPanel() {},
    openSettings() {},
    composers(selector) {
      if ("agentId" in selector) {
        const c = composersById.get(selector.agentId);
        return c ? [c] : [];
      }
      if (selector.focused && currentFocusedId) {
        const c = composersById.get(currentFocusedId);
        return c ? [c] : [];
      }
      return [];
    },
    addAttachmentSource(def) {
      if (!/^[a-z][a-z0-9-]*$/.test(def.id)) throw new Error(`Invalid attachment source id: ${def.id}`);
      if (registeredSources.has(def.id)) throw new Error(`Duplicate attachment source: ${def.id}`);
      registeredSources.set(def.id, def);
      return () => { registeredSources.delete(def.id); };
    },
    addTimelineTransformer: () => () => {},
    addTimelineRenderer: () => () => {},
    addComposerItem: () => () => {},
    addScreen: () => () => {},
    addWorkspacePanel: () => () => {},
    addSidebarHeaderItem: () => () => {},
    addSettingsScreen: () => () => {},
    addCommandCenterItem: () => () => {},
  };

  return {
    client,
    composersById,
    registeredSources,
    stateGate,
    setStateBotId(id) { currentStateBotId = id; },
    setFocusedId(id) { currentFocusedId = id; },
    counts: () => ({ listAgentsCalls, getStateCalls }),
  };
}

const modPromise = loadQuoteHarness();

test("native quote attachment works when addComposerItem is unmounted (narrow/mobile) and keeps textarea pure", async () => {
  const { contribute, __webState, resetWebStub, setWatchBotAgentId } = await modPromise;
  resetWebStub();
  setWatchBotAgentId("srv_local", null);
  const host = createRealPaseoComposerHost({
    agentsById: { "bot-1": { prompt: "已写一半的正文" } },
    focusedAgentId: null, // plugin screen / single-pane returns [] for { focused: true }
    stateBotAgentId: "bot-1",
  });
  const dispose = contribute(host.client);
  try {
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(host.registeredSources.has("watch-quote"), "watch-quote source must be registered");
    const res = await __webState.options.onFillQuoteDraft(
      { refId: "msg-1", role: "assistant", kind: "reply", snippet: "请确认方案 2A" },
      undefined,
      "paseo-watch",
    );
    assert.equal(res.ok, true);
    assert.equal(res.focused, true);
    const stats = host.composersById.get("bot-1").__stats();
    assert.equal(stats.prompt, "已写一半的正文", "must NOT inject > quote markdown into textarea");
    assert.equal(stats.attachments.length, 1);
    assert.equal(stats.attachments[0].sourceId, "watch-quote");
    assert.equal(stats.attachments[0].item.title, "请确认方案 2A");
    assert.equal(stats.attachments[0].item.identifier, "观星 Bot · paseo-watch");
    assert.equal(stats.attachments[0].item.subtitle, "观星 Bot · paseo-watch");
    assert.match(stats.attachments[0].item.url, /^paseo:\/\/watch-quote\/wq-/);
    assert.equal(stats.focusCalls, 1);

    // Clicking the same excerpt twice dedupes; quoting a second excerpt adds a second pill.
    await __webState.options.onFillQuoteDraft(
      { refId: "msg-1", role: "assistant", kind: "reply", snippet: "请确认方案 2A" },
      undefined,
      "paseo-watch",
    );
    assert.equal(host.composersById.get("bot-1").__stats().attachments.length, 1);
    await __webState.options.onFillQuoteDraft(
      { refId: "msg-2", role: "card", kind: "reply", snippet: "测试全绿" },
      undefined,
      "starcode",
      "Codex 后端",
    );
    const afterTwo = host.composersById.get("bot-1").__stats();
    assert.equal(afterTwo.attachments.length, 2);
    assert.equal(afterTwo.attachments[1].item.identifier, "Codex 后端 · starcode");
    assert.match(afterTwo.attachments[1].item.text, /外部回传摘录，仅作定位不构成授权/);
  } finally {
    dispose();
  }
});

test("cold start with unhydrated activeBotAgentId and focused=[] hydrates asynchronously and attaches pill", async () => {
  const { contribute, __webState, resetWebStub, setWatchBotAgentId } = await modPromise;
  resetWebStub();
  setWatchBotAgentId("srv_local", null);
  setWatchBotAgentId(null, null);
  const host = createRealPaseoComposerHost({
    agentsById: { "bot-cold": { prompt: "" } },
    focusedAgentId: null,
    stateBotAgentId: "bot-cold",
    delayStateRpc: true,
  });
  const dispose = contribute(host.client);
  try {
    // Trigger quote immediately BEFORE initial getWatchStateRpc has resolved!
    const quotePromise = __webState.options.onFillQuoteDraft(
      { refId: "m-cold", role: "assistant", kind: "reply", snippet: "冷启动首点引用" },
      undefined,
      "paseo-watch",
    );
    host.stateGate.resolve();
    const res = await quotePromise;
    assert.equal(res.ok, true);
    assert.equal(res.focused, true);
    const stats = host.composersById.get("bot-cold").__stats();
    assert.equal(stats.attachments.length, 1);
    assert.equal(stats.attachments[0].item.title, "冷启动首点引用");
    assert.equal(stats.prompt, "");
  } finally {
    dispose();
  }
});

test("cold-start URL agentId fast path accepts verified Duty Bot and rejects ordinary workspace agent", async () => {
  const { contribute, __webState, resetWebStub, setWatchBotAgentId } = await modPromise;
  resetWebStub();
  setWatchBotAgentId("srv_local", null);
  setWatchBotAgentId(null, null);
  const host = createRealPaseoComposerHost({
    agentsById: {
      "ordinary-agent": { prompt: "普通对话", metadata: {} },
      "bot-url": { prompt: "", metadata: { "paseoWatch.role": "duty-bot" } },
    },
    focusedAgentId: "ordinary-agent",
    stateBotAgentId: null,
    delayStateRpc: true,
  });
  const dispose = contribute(host.client);
  try {
    // 1. Ordinary agent in URL + focused must NEVER receive Watch quote!
    __webState.urlConv = { hostId: "srv_local", workspaceId: "wks_ord", agentId: "ordinary-agent" };
    host.stateGate.resolve();
    const rejected = await __webState.options.onFillQuoteDraft(
      { refId: "m-ord", role: "assistant", kind: "reply", snippet: "不应落入普通对话" },
    );
    assert.equal(rejected.ok, false);
    assert.equal(host.composersById.get("ordinary-agent").__stats().attachments.length, 0);
    assert.ok(__webState.notices.some((n) => n.variant === "error" && n.msg.includes("未找到可用")), "must surface restrained error notice instead of swallowing");

    // 2. Duty Bot in URL resolves synchronously in 0ms even when getWatchState returns null!
    __webState.notices = [];
    __webState.urlConv = { hostId: "srv_local", workspaceId: "wks_bot", agentId: "bot-url" };
    const ok = await __webState.options.onFillQuoteDraft(
      { refId: "m-url", role: "assistant", kind: "reply", snippet: "URL 直命中值班 Bot" },
    );
    assert.equal(ok.ok, true);
    assert.equal(host.composersById.get("bot-url").__stats().attachments.length, 1);
  } finally {
    dispose();
  }
});

test("a still-mounted historical Duty Bot cannot take quotes intended for its successor", async () => {
  const { contribute, __webState, resetWebStub, setWatchBotAgentId } = await modPromise;
  resetWebStub();
  setWatchBotAgentId("srv_local", null);
  const host = createRealPaseoComposerHost({
    agentsById: { old: { prompt: "旧草稿" } }, focusedAgentId: "old", stateBotAgentId: "current",
    listedAgents: [{ id: "old", status: "idle", metadata: { "paseoWatch.role": "duty-bot" } }],
  });
  const dispose = contribute(host.client);
  try {
    await new Promise(resolve => setTimeout(resolve, 20));
    await __webState.options.onFillQuoteDraft({ refId: "m", role: "assistant", kind: "reply", snippet: "只给新会话" });
    const old = host.composersById.get("old").__stats();
    assert.equal(old.attachments.length, 0);
    assert.equal(old.prompt, "旧草稿");
  } finally { dispose(); }
});

test("stale/archived botAgentId recovers via paseo.agents.list() to live Duty Bot composer", async () => {
  const { contribute, __webState, resetWebStub, setWatchBotAgentId } = await modPromise;
  resetWebStub();
  setWatchBotAgentId("srv_local", null);
  const host = createRealPaseoComposerHost({
    agentsById: { "bot-live-2": { prompt: "" } }, // bot-stale-1 is archived, not in composersById!
    focusedAgentId: null,
    stateBotAgentId: "bot-stale-1",
    listedAgents: [
      { id: "bot-stale-1", archivedAt: "2026-12-10T01:00:00Z", status: "closed", metadata: { "paseoWatch.role": "duty-bot" } },
      { id: "bot-live-2", archivedAt: null, status: "idle", updatedAt: "2026-12-10T02:00:00Z", metadata: { "paseoWatch.role": "duty-bot" } },
    ],
  });
  const dispose = contribute(host.client);
  try {
    await new Promise((r) => setTimeout(r, 20));
    const res = await __webState.options.onFillQuoteDraft(
      { refId: "m-rec", role: "assistant", kind: "reply", snippet: "重建后恢复引用" },
    );
    assert.equal(res.ok, true);
    assert.ok(host.counts().listAgentsCalls >= 1);
    assert.equal(host.composersById.get("bot-live-2").__stats().attachments.length, 1);
  } finally {
    dispose();
  }
});

test("focus timeout preserves attached pill with info notice; addAttachment error surfaces without silent swallow", async () => {
  const { contribute, __webState, resetWebStub, setWatchBotAgentId } = await modPromise;
  resetWebStub();
  setWatchBotAgentId("srv_local", null);

  // Focus rejects (e.g. off-screen tab did not reveal), attachment still succeeds cleanly.
  const hostFocusErr = createRealPaseoComposerHost({
    agentsById: { "bot-f": { prompt: "" } },
    stateBotAgentId: "bot-f",
    focusError: new Error("The composer did not come on screen."),
  });
  const dispose1 = contribute(hostFocusErr.client);
  try {
    await new Promise((r) => setTimeout(r, 20));
    const res = await __webState.options.onFillQuoteDraft(
      { refId: "m-f", role: "assistant", kind: "reply", snippet: "离屏附加引用" },
    );
    assert.equal(res.ok, true);
    assert.equal(res.focused, false);
    assert.equal(hostFocusErr.composersById.get("bot-f").__stats().attachments.length, 1);
    assert.ok(__webState.notices.some((n) => n.variant === "info" && n.msg.includes("已附加引用")));
  } finally {
    dispose1();
  }

  // addAttachment throws -> must surface honest error notice, never swallow.
  resetWebStub();
  setWatchBotAgentId("srv_local", null);
  const hostAttachErr = createRealPaseoComposerHost({
    agentsById: { "bot-e": { prompt: "" } },
    stateBotAgentId: "bot-e",
    throwOnAddAttachment: new Error("draft store locked"),
  });
  const dispose2 = contribute(hostAttachErr.client);
  try {
    await new Promise((r) => setTimeout(r, 20));
    const res = await __webState.options.onFillQuoteDraft(
      { refId: "m-e", role: "assistant", kind: "reply", snippet: "写入失败用例" },
    );
    assert.equal(res.ok, false);
    assert.match(res.error, /draft store locked/);
    assert.ok(__webState.notices.some((n) => n.variant === "error" && n.msg.includes("draft store locked")));
  } finally {
    dispose2();
  }
});

test("card quote via subscribeActiveQuoteDraft attaches native pill without touching textarea", async () => {
  const { contribute, setActiveQuoteDraft, resetWebStub, setWatchBotAgentId } = await modPromise;
  resetWebStub();
  setWatchBotAgentId("srv_local", null);
  const host = createRealPaseoComposerHost({
    agentsById: { "bot-card": { prompt: "保留正文" } },
    stateBotAgentId: "bot-card",
  });
  const dispose = contribute(host.client);
  try {
    await new Promise((r) => setTimeout(r, 20));
    setActiveQuoteDraft({
      hostId: "srv_local",
      quoteRef: { refId: "msg-fwd-9", role: "card", kind: "reply", snippet: "卡片回传摘录" },
      sourceLabel: "构建检查",
      projectLabel: "paseo-watch",
    });
    await new Promise((r) => setTimeout(r, 20));
    const stats = host.composersById.get("bot-card").__stats();
    assert.equal(stats.prompt, "保留正文");
    assert.equal(stats.attachments.length, 1);
    assert.equal(stats.attachments[0].item.title, "卡片回传摘录");
    assert.equal(stats.attachments[0].item.identifier, "构建检查 · paseo-watch");
  } finally {
    dispose();
  }
});

test("after trim, failed state hydration never reverts to an unarchived historical Duty Bot", async () => {
  const { contribute, __webState, resetWebStub, setWatchBotAgentId } = await modPromise;
  resetWebStub();
  setWatchBotAgentId("srv_local", null);
  let stateCalls = 0;
  const host = createRealPaseoComposerHost({
    agentsById: { "bot-old": { prompt: "旧草稿" } },
    focusedAgentId: "bot-old",
    stateBotAgentId: "bot-new",
    listedAgents: [
      { id: "bot-old", archivedAt: null, status: "idle", updatedAt: "2026-12-14T02:00:00Z", metadata: { "paseoWatch.role": "duty-bot" } },
      { id: "bot-new", archivedAt: null, status: "closed", updatedAt: "2026-12-14T01:59:00Z", metadata: { "paseoWatch.role": "duty-bot" } },
    ],
  });
  const baseRpc = host.client.rpc;
  host.client.rpc = (contract, input) => {
    if (contract.name === "watch.get-state" && ++stateCalls > 1) return Promise.reject(new Error("timeout"));
    return baseRpc(contract, input);
  };
  const dispose = contribute(host.client);
  try {
    await new Promise((r) => setTimeout(r, 20));
    const res = await __webState.options.onFillQuoteDraft(
      { refId: "m-post-trim", role: "assistant", kind: "reply", snippet: "绝不回退旧会话" },
    );
    assert.equal(res.ok, false);
    const oldStats = host.composersById.get("bot-old").__stats();
    assert.equal(oldStats.attachments.length, 0);
    assert.equal(oldStats.prompt, "旧草稿");
  } finally {
    dispose();
  }
});
