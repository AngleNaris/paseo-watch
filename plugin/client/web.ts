import { Alert, Linking, Platform } from "react-native";
import type {
  ActiveWatchAlertRef,
  HostWatchCounts,
  WatchCounts,
  WatchDecisionRecord,
  WatchEventItem,
} from "../shared/contracts";
import { retryRead } from "../shared/network";
import { THREAD_PAGE, threadWindow } from "../shared/history-window";
import { quoteSnippet, type QuoteRef } from "../shared/quote";
import {
  getCachedProjects,
  requestLocateBotMessage,
  resolveProjectDisplayName,
  setActiveProjectFilter,
  setActiveQuoteDraft,
  subscribeCachedProjects,
} from "./watchCollabBus";
import {
  parseForwardedMarkdownImages,
  parseWatchRichContent,
  type WatchMediaKind,
  type WatchRichSegment,
} from "../shared/richContent";

// Minimal DOM declarations so this plugin typechecks cleanly without the DOM lib.
interface DomStyle {
  [key: string]: any;
  setProperty?(name: string, value: string, priority?: string): void;
  removeProperty?(name: string): string;
  getPropertyValue?(name: string): string;
  getPropertyPriority?(name: string): string;
}
interface DomElement {
  id: string;
  nodeType?: number;
  tagName?: string;
  textContent: string | null;
  innerHTML?: string;
  value?: string;
  disabled?: boolean;
  style: DomStyle;
  readonly isConnected: boolean;
  parentElement: DomElement | null;
  parentNode?: DomElement | null;
  nextSibling?: DomElement | null;
  children?: DomNodeList;
  scrollTop?: number;
  scrollHeight?: number;
  clientHeight?: number;
  offsetWidth?: number;
  offsetHeight?: number;
  previousElementSibling?: DomElement | null;
  classList?: { contains(name: string): boolean };
  setAttribute(name: string, value: string): void;
  getAttribute?(name: string): string | null;
  removeAttribute(name: string): void;
  appendChild(child: DomElement): DomElement;
  insertBefore?(newNode: DomElement, refNode: DomElement | null): DomElement;
  cloneNode?(deep?: boolean): DomElement;
  remove(): void;
  click?(): void;
  blur?(): void;
  showModal?(): void;
  close?(): void;
  focus?(options?: { preventScroll?: boolean }): void;
  scrollIntoView?(options?: { behavior?: string; block?: string; inline?: string }): void;
  animate?(
    keyframes: Array<Record<string, string | number>>,
    options: { duration: number; easing: string; fill?: string },
  ): { cancel?: () => void; onfinish?: (() => void) | null; finish?: () => void };
  getAnimations?(): Array<{ cancel?: () => void; currentTime?: number | null; play?: () => void }>;
  closest?(selector: string): DomElement | null;
  matches?(selector: string): boolean;
  querySelector?(selector: string): DomElement | null;
  querySelectorAll?(selector: string): DomNodeList;
  contains?(other: DomElement): boolean;
  addEventListener(event: string, listener: (ev: any) => void, options?: any): void;
  removeEventListener(event: string, listener: (ev: any) => void, options?: any): void;
  getBoundingClientRect(): { left: number; right: number; top: number; bottom: number; height: number; width: number };
}
interface DomSelectionRange {
  getBoundingClientRect(): { left: number; right: number; top: number; bottom: number; height: number; width: number };
}
interface DomSelection {
  isCollapsed: boolean;
  rangeCount: number;
  anchorNode: DomElement | null;
  focusNode: DomElement | null;
  toString(): string;
  getRangeAt(index: number): DomSelectionRange;
  removeAllRanges?(): void;
}
interface DomNodeList {
  length: number;
  [index: number]: DomElement;
}
interface DomDocument {
  documentElement: DomElement | null;
  body: DomElement | null;
  head: DomElement | null;
  activeElement?: DomElement | null;
  getElementById(id: string): DomElement | null;
  querySelectorAll(selector: string): DomNodeList;
  createElement(tag: string): DomElement;
  createTextNode?(text: string): DomElement;
  addEventListener?(event: string, listener: (ev: any) => void, options?: any): void;
  removeEventListener?(event: string, listener: (ev: any) => void, options?: any): void;
}
interface DomMutationRecord {
  target?: DomElement | null;
  addedNodes: DomNodeList;
  removedNodes: DomNodeList;
  type: string;
  attributeName?: string | null;
}
interface DomWindow {
  open(url: string, target: string, features: string): unknown;
  location: { pathname: string; href: string; origin?: string };
  history?: {
    pushState: (...args: unknown[]) => void;
    replaceState: (...args: unknown[]) => void;
  };
  innerWidth: number;
  innerHeight: number;
  matchMedia?(query: string): { matches: boolean };
  getSelection?(): DomSelection | null;
  atob(data: string): string;
  URL?: {
    createObjectURL(blob: unknown): string;
    revokeObjectURL(url: string): void;
  };
  Blob?: new (parts: unknown[], options?: { type?: string }) => unknown;
  FileReader?: new () => {
    result: string | ArrayBuffer | null;
    onload: (() => void) | null;
    onerror: (() => void) | null;
    readAsDataURL(blob: unknown): void;
    readAsText(blob: unknown): void;
  };
  alert?(message: string): void;
  MutationObserver?: new (callback: (records?: DomMutationRecord[]) => void) => {
    observe(target: DomElement, options: { childList?: boolean; subtree?: boolean }): void;
    disconnect(): void;
  };
  ResizeObserver?: new (callback: () => void) => {
    observe(target: DomElement): void;
    disconnect(): void;
  };
  requestAnimationFrame?(cb: () => void): number;
  cancelAnimationFrame?(id: number): void;
  getComputedStyle(el: DomElement): {
    flexDirection: string;
    justifyContent: string;
    display: string;
    visibility: string;
    opacity: string;
    position?: string;
    paddingRight?: string;
    overflowY?: string;
    overflow?: string;
    backgroundColor?: string;
    border?: string;
    color?: string;
    font?: string;
  };
  addEventListener(event: string, listener: (ev: any) => void, options?: any): void;
  removeEventListener(event: string, listener: (ev: any) => void, options?: any): void;
  setInterval(fn: () => void, ms: number): number;
  clearInterval(id: number): void;
  __paseoWatchSharedTabs?: SharedWebTopTabsManager;
  __paseoWatchTopTabsListeners?: Set<() => void>;
  __paseoWatchHistoryPatched?: boolean;
  __paseoWatchLightboxDispose?: () => void;
  __paseoWatchAndroidCounts?: Map<string, { hosts: HostWatchCounts[]; updatedAt: number }>;
  PaseoWatchNative?: {
    onWatchRouteInfo?: (serverId: string, workspaceId: string, unreadCount: number) => void;
    onWatchCounts?: (running: number, question: number, permission: number, failed: number) => void;
    onWatchHostCounts?: (reporterKey: string, hostsJson: string) => void;
    onWatchHostRemoved?: (reporterKey: string) => void;
    onActiveWatchEvents?: (eventsJson: string) => void;
  };
}
declare const window: DomWindow;
declare const document: DomDocument;

export interface WebTopTabsTheme {
  surface0: string;
  surface1: string;
  surface2: string;
  border: string;
  foreground: string;
  foregroundMuted: string;
  accent: string;
  accentForeground?: string;
  statusDanger?: string;
  statusWarning?: string;
  statusSuccess?: string;
}

export interface WebTopTabsProject {
  projectKey: string;
  workspaceName?: string;
  workspaceId?: string;
  serverId?: string;
  lastActivityAt: string;
  pendingCount: number;
  openDecisions: number;
}

export interface WebProjectThreadItem {
  watchBotId?: string;
  messageId: string;
  turnId?: string;
  role: "user" | "assistant" | "card";
  projectKeys: string[];
  quoteRef?: QuoteRef;
  decisionId?: string;
  snippetPreview: string;
  createdAt: string;
  text: string;
  card?: { kind: string; version: number; data?: unknown };
}

export interface WebProjectThreadResponse {
  ok: boolean;
  windowed?: boolean;
  error?: string;
  projects: WebTopTabsProject[];
  decisions: WatchDecisionRecord[];
  items: WebProjectThreadItem[];
  totalCount: number;
  hiddenSystemCardCount?: number;
  hasMore: boolean;
  nextOffset?: number;
  nextBeforeMessageId?: string;
  partial?: boolean;
  partialReason?: string;
  watchBotId?: string;
}

export interface WebWatchMediaTarget {
  path: string;
  transferId?: string;
  serverId?: string | null;
  agentId?: string;
  eventId?: string;
}

export interface WebWatchMediaInfo {
  path: string;
  title: string;
  kind: WatchMediaKind;
  mime: string;
  size: number;
  version: string;
  localUrl?: string;
}

export interface WebWatchMediaRpc {
  inspectMedia: (input: WebWatchMediaTarget) => Promise<WebWatchMediaInfo>;
  fetchMedia: (input: WebWatchMediaTarget) => Promise<WebWatchMediaInfo>;
  readChunk: (
    input: WebWatchMediaTarget & { offset: number; length: number; version: string },
  ) => Promise<Uint8Array>;
  cancelMedia: (input: { transferId: string }) => Promise<{ ok: boolean }>;
}

export interface WebQuoteDraft {
  hostId: string | null;
  quoteRef: QuoteRef;
  sourceLabel?: string;
  projectLabel?: string;
  restoreFocusTarget?: unknown;
}

export interface WebTopTabsKnownHost {
  serverId: string;
  hostLabel: string;
  running?: number;
  pending?: number;
  authoritative?: boolean;
  updatedAt?: number;
}

export interface WebTopTabsController {
  update(patch: {
    serverId?: string | null;
    hostLabel?: string | null;
    botWorkspaceId?: string | null;
    unreadCount?: number;
    openDecisions?: number;
    knownHosts?: WebTopTabsKnownHost[];
    projects?: WebTopTabsProject[];
    activeProjectKey?: string | null;
    theme?: WebTopTabsTheme;
  }): void;
  destroy(): void;
}

export interface WebSplitModeContext {
  splitActive: boolean;
  mode: "bot" | "queue";
  botWorkspaceId: string | null;
  serverId: string | null;
}

interface HostTabRegistration {
  key: string;
  serverId: string | null;
  hostLabel: string | null;
  botWorkspaceId: string | null;
  unreadCount: number;
  openDecisions: number;
  knownHosts: WebTopTabsKnownHost[];
  projects: WebTopTabsProject[];
  activeProjectKey: string | null;
  supportsSplit: boolean;
  continuousBotScreen?: boolean;
  onSelectBot: (keepSession?: boolean) => void;
  getBotAgentId?: () => string | null;
  onSelectQueue: () => void;
  onOpenSettings?: () => void;
  onOpenProjectScreen?: (projectKey: string) => void;
  onSplitModeChange?: (ctx: WebSplitModeContext) => void;
  onSelectProject?: (projectKey: string | null) => void;
  onRefreshProjects?: () => void;
  onLoadProjectThread?: (input: {
    projectKey?: string;
    beforeMessageId?: string;
    limit?: number;
    offset?: number;
    includeSystemCards?: boolean;
  }) => Promise<WebProjectThreadResponse>;
  mediaRpc?: WebWatchMediaRpc;
  onSendBotReply?: (input: {
    replyText: string;
    quoteRef?: QuoteRef;
    projectKey?: string;
  }) => Promise<{ ok: boolean; error?: string; messageId?: string }>;
  onFillQuoteDraft?: (
    quoteRef: QuoteRef,
    draftText?: string,
    projectLabel?: string,
    sourceLabel?: string,
  ) => void | { ok: boolean; error?: string } | Promise<void | { ok: boolean; error?: string }>;
  onQuoteDraftChange?: (draft: WebQuoteDraft | null) => void;
}

interface SharedWebTopTabsManager {
  readonly version: number;
  readonly revision?: number;
  entries: Map<string, HostTabRegistration>;
  theme: WebTopTabsTheme;
  isMounted(): boolean;
  isSplitActive(): boolean;
  isDockCollapsed?(): boolean;
  setDockCollapsed?(collapsed: boolean): void;
  setQuoteDraft?(draft: WebQuoteDraft | null): void;
  showNotice?(message: string, variant?: "info" | "error"): void;
  setProjectFilter?(projectKey: string | null): void;
  locateMessage?(messageId: string, projectKey?: string | null): boolean;
  refreshActiveProjectThread?(): void;
  render(): void;
  unregister(key: string): void;
  dispose(): void;
}

export const WATCH_SPLIT_MIN_WIDTH = 900;
const BAR_ID = "paseo-watch-web-top-tabs";
const STYLE_ID = "paseo-watch-web-top-tabs-style";
const CARD_STYLE_ID = "paseo-watch-card-motion-style";
const HOST_MENU_ID = "paseo-watch-host-dropdown";
const PROJECT_MENU_ID = "paseo-watch-project-dropdown";
const SEL_QUOTE_ID = "paseo-watch-selection-quote-btn";
const HOVER_QUOTE_ID = "paseo-watch-hover-quote-btn";
const QUOTE_BAR_ID = "paseo-watch-quote-bar";
const NOTICE_ID = "paseo-watch-notice";
const PROJECT_THREAD_ID = "paseo-watch-project-thread";
// Keep version at 12 so older v0.1.5 remote hosts share this manager instead of disposing it; use revision for forward-only upgrades.
const SHARED_MANAGER_VERSION = 12;
const SHARED_MANAGER_REVISION = 49;
const DOCK_COLLAPSED_STORAGE_KEY = "paseo-watch:dock-collapsed";

export function prefersReducedMotion(): boolean {
  if (Platform.OS !== "web" || typeof window === "undefined") return false;
  try {
    return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  } catch {
    return false;
  }
}

export function scheduleWebFrame(cb: () => void): () => void {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    const timer = setTimeout(cb, 0);
    return () => clearTimeout(timer);
  }
  if (typeof window.requestAnimationFrame === "function") {
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      if (typeof window.requestAnimationFrame === "function") {
        raf2 = window.requestAnimationFrame(cb);
      } else {
        cb();
      }
    });
    return () => {
      window.cancelAnimationFrame?.(raf1);
      if (raf2) window.cancelAnimationFrame?.(raf2);
    };
  }
  const timer = setTimeout(cb, 16);
  return () => clearTimeout(timer);
}

function readDockCollapsedPref(): boolean {
  try {
    const ls = (globalThis as unknown as { localStorage?: { getItem?(k: string): string | null } }).localStorage;
    return ls?.getItem?.(DOCK_COLLAPSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeDockCollapsedPref(collapsed: boolean): void {
  try {
    const ls = (globalThis as unknown as { localStorage?: { setItem?(k: string, v: string): void } }).localStorage;
    ls?.setItem?.(DOCK_COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0");
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}
let lastTheme: WebTopTabsTheme = {
  surface0: "#121518",
  surface1: "#181C20",
  surface2: "#252B33",
  border: "#2E353F",
  foreground: "#EDF0F5",
  foregroundMuted: "#949EAE",
  accent: "#916DB0",
};

const CARD_STYLE_REV = "25";
const BOUNDARY_PRESIZE_STYLE_ID = "paseo-watch-boundary-presize-style";
const WATCH_SURFACES = `:is([data-testid="pw-settings-root"], [data-testid="pw-settings-error"], [data-testid="pw-dispatch-pool"], [data-testid="pw-mem-root"], [data-testid="pw-queue-persona"], [data-testid="pw-watchtower-error"], [data-testid="pw-event-card"], [data-testid="pw-decision-card"], [data-testid="paseo-watch-queue-root"], [data-testid="paseo-watch-queue-dock"], [data-testid="pw-project-thread-root"], [data-testid="paseo-watch-text-notice"], [data-testid^="paseo-watch-"][data-testid$="-card"], [data-testid^="paseo-watch-"][data-testid$="-bar"])`;
const WATCH_CONTROLS = `:is(button, input:not([type="hidden"]), textarea, select, [role="button"], [role="radio"], [role="checkbox"], [role="option"], [role="switch"], [role="menuitem"])`;

type WatchSurfaceColors = Pick<WebTopTabsTheme, "surface0" | "surface1" | "surface2" | "accent" | "foreground" | "foregroundMuted" | "border"> &
  Partial<Pick<WebTopTabsTheme, "statusDanger" | "statusWarning" | "statusSuccess">>;

const appliedCardUiTokens = new Map<string, string>();
let appliedCardUiRoot: DomElement | null = null;
let cachedCardStyleEl: DomElement | null = null;

export function ensureWatchCardStyles(colors?: WatchSurfaceColors): void {
  if (Platform.OS !== "web" || typeof document === "undefined") return;
  if (colors && document.documentElement) {
    const root = document.documentElement;
    if (appliedCardUiRoot !== root) {
      appliedCardUiRoot = root;
      appliedCardUiTokens.clear();
    }
    const tokens: ReadonlyArray<readonly [string, string | undefined]> = [
      ["--pw-ui-surface0", colors.surface0],
      ["--pw-ui-surface", colors.surface1],
      ["--pw-ui-focus-bg", colors.surface2],
      ["--pw-ui-border", colors.border],
      ["--pw-ui-fg", colors.foreground],
      ["--pw-ui-muted", colors.foregroundMuted],
      ["--pw-ui-accent", colors.accent],
      ["--pw-ui-danger", colors.statusDanger],
      ["--pw-ui-warning", colors.statusWarning],
      ["--pw-ui-success", colors.statusSuccess],
    ];
    for (let i = 0; i < tokens.length; i += 1) {
      const [name, value] = tokens[i]!;
      if (!value) continue;
      if (appliedCardUiTokens.get(name) !== value) {
        setCssVariableIfChanged(root, name, value);
        appliedCardUiTokens.set(name, value);
      }
    }
    lastTheme = {
      ...lastTheme,
      surface0: colors.surface0,
      surface1: colors.surface1,
      surface2: colors.surface2,
      border: colors.border,
      foreground: colors.foreground,
      foregroundMuted: colors.foregroundMuted,
      accent: colors.accent,
      ...(colors.statusDanger ? { statusDanger: colors.statusDanger } : {}),
      ...(colors.statusWarning ? { statusWarning: colors.statusWarning } : {}),
      ...(colors.statusSuccess ? { statusSuccess: colors.statusSuccess } : {}),
    };
  }
  if (
    cachedCardStyleEl &&
    cachedCardStyleEl.isConnected &&
    cachedCardStyleEl.getAttribute?.("data-rev") === CARD_STYLE_REV
  ) {
    return;
  }
  const existing = document.getElementById(CARD_STYLE_ID);
  const existingRev = Number(existing?.getAttribute?.("data-rev") ?? "0");
  if (existing && Number.isFinite(existingRev) && existingRev >= Number(CARD_STYLE_REV)) {
    cachedCardStyleEl = existing;
    return;
  }
  const host = document.head ?? document.body;
  if (!host) return;
  const el = existing ?? document.createElement("style");
  el.id = CARD_STYLE_ID;
  el.setAttribute("data-rev", CARD_STYLE_REV);
  el.textContent = [
    `[data-testid^="pw-queue-dropdown-menu"], [data-testid^="pw-rn-pt-picker-menu"] { overflow-y: auto; overscroll-behavior: contain; }`,
    `@media (hover: hover) and (pointer: fine) and (min-width: 640px) {
      [data-testid="pw-event-meta"] { position: relative; min-height: 26px; }
      [data-testid="pw-event-time"] { opacity: 1; transition: opacity 165ms cubic-bezier(0.22, 1, 0.36, 1); }
      [data-testid="pw-event-tools"] { position: absolute; right: 0; top: 50%; transform: translate(5px, -50%); opacity: 0; pointer-events: none; transition: opacity 165ms cubic-bezier(0.22, 1, 0.36, 1), transform 165ms cubic-bezier(0.22, 1, 0.36, 1); z-index: 4; }
      [data-testid="pw-event-tools"] :is(button, [role="button"]) { pointer-events: inherit !important; }
      [data-testid="pw-event-tools"] :is(svg, svg *) { pointer-events: none !important; }
      [data-testid="pw-event-card"]:is(:hover, :focus-within) [data-testid="pw-event-tools"] { opacity: 1; transform: translate(0, -50%); pointer-events: auto; }
      [data-testid="pw-event-card"]:focus-within [data-testid="pw-event-tools"] { z-index: 30; }
      [data-testid="pw-event-card"]:is(:hover, :focus-within) [data-testid="pw-event-time"] { opacity: 0; }
    }`,
    `${WATCH_SURFACES} { accent-color: var(--pw-ui-accent, var(--pw-accent, auto)); }`,
    `[data-testid="pw-settings-root"], [data-testid="pw-chat-scroll"], [data-testid^="pw-queue-dropdown-menu"], [data-testid^="pw-rn-pt-picker-menu"], [data-testid="paseo-watch-queue-dock"] > div, [data-testid="paseo-watch-queue-root"] > div, [data-testid="pw-project-thread-root"] > div, ${WATCH_SURFACES} :is(textarea, pre), [data-testid="pw-chat-root"] :is(textarea, pre), .pw-md-table-wrap, #${HOST_MENU_ID}, #${PROJECT_MENU_ID} [data-pw-pm-list] { scrollbar-width: thin; scrollbar-color: var(--pw-ui-muted, var(--pw-muted, auto)) transparent; }`,
    `${WATCH_SURFACES} :is(${WATCH_CONTROLS}, a, video, audio, [tabindex]), [data-testid="pw-chat-root"] :is(${WATCH_CONTROLS}, a, video, audio, [tabindex]) { outline: none !important; box-shadow: none !important; }`,
    `${WATCH_SURFACES} ${WATCH_CONTROLS}:not(:disabled):not([aria-disabled="true"]):not(input):not(textarea):not(select), [data-testid="pw-chat-root"] :is(button, [role="button"]):not(:disabled):not([aria-disabled="true"]) { cursor: pointer; }`,
    `${WATCH_SURFACES} :is(${WATCH_CONTROLS}, a):focus-visible { background-color: var(--pw-ui-focus-bg, var(--pw-focus-bg)) !important; border-color: var(--pw-ui-accent, var(--pw-accent)) !important; color: var(--pw-ui-fg, var(--pw-fg)) !important; }`,
    `${WATCH_SURFACES} :is(${WATCH_CONTROLS}, a):focus-visible :is(span, svg) { color: var(--pw-ui-fg, var(--pw-fg)) !important; } ${WATCH_SURFACES} :is(${WATCH_CONTROLS}, a):focus-visible svg[stroke]:not([stroke="none"]) { stroke: currentColor; }`,
    `[data-testid="pw-chat-root"] a { color: var(--pw-ui-accent, var(--pw-accent)); }`,
    `[data-testid="pw-chat-root"] :is(button, [role="button"]):not([aria-label="发送"]):not(:disabled):not([aria-disabled="true"]):is(:hover, :focus-visible), [data-testid="pw-chat-root"] a:focus-visible { background-color: var(--pw-ui-focus-bg, var(--pw-focus-bg)) !important; color: var(--pw-ui-fg, var(--pw-fg)) !important; }`,
    `[data-testid="pw-chat-root"] :is(button, [role="button"]):not([aria-label="发送"]):not(:disabled):not([aria-disabled="true"]):is(:hover, :focus-visible) > :is(span, div, svg), [data-testid="pw-chat-root"] :is(button, [role="button"]):not([aria-label="发送"]):not(:disabled):not([aria-disabled="true"]):is(:hover, :focus-visible) svg { color: var(--pw-ui-fg, var(--pw-fg)) !important; }`,
    `[data-testid="pw-chat-root"] [aria-label="发送"]:not(:disabled):not([aria-disabled="true"]):is(:hover, :focus-visible) { opacity: 0.88; }`,
    `[data-testid="pw-chat-root"] :is(p, li, code, pre) { overflow-wrap: anywhere; word-break: break-word; max-width: 100%; } [data-testid="pw-chat-root"] pre { white-space: pre-wrap; overflow-x: auto; }`,
    `@media (prefers-reduced-motion: reduce) { ${WATCH_SURFACES} ${WATCH_CONTROLS}, [data-testid="pw-chat-root"] ${WATCH_CONTROLS}, #${LIGHTBOX_ID} * , .pw-pt-row { transition: none !important; }`,
    `}`,
    `@keyframes pwCollapseFadeIn { from { opacity: 0; transform: translate3d(0, -4px, 0); } to { opacity: 1; transform: translate3d(0, 0, 0); } }`,
    `@keyframes pwPanelReveal { from { opacity: 0; transform: translate3d(0, -5px, 0); } to { opacity: 1; transform: translate3d(0, 0, 0); } }`,
    `@keyframes pwPanelCollapse { from { opacity: 1; transform: translate3d(0, 0, 0); } to { opacity: 0; transform: translate3d(0, -4px, 0); } }`,
    `@keyframes pwCardEnter { from { opacity: 0; transform: translate3d(0, -8px, 0) scale(0.985); } to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); } }`,
    `@keyframes pwCardExit { 0% { opacity: 1; transform: translate3d(0, 0, 0) scale(1); } 45% { opacity: 0; transform: translate3d(0, -5px, 0) scale(0.98); } 100% { opacity: 0; transform: translate3d(0, -6px, 0) scale(0.98); } }`,
    `@keyframes pwQuoteBarEnter { from { opacity: 0; transform: translate3d(0, 6px, 0); } to { opacity: 1; transform: translate3d(0, 0, 0); } }`,
    `@keyframes pwQuoteBarExit { from { opacity: 1; transform: translate3d(0, 0, 0); } to { opacity: 0; transform: translate3d(0, 4px, 0); } }`,
    `@keyframes pwCheckPop { from { opacity: 0; transform: translate3d(4px, 0, 0) scale(0.84); } to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); } }`,
    `@keyframes pwQueueMenuEnter { from { opacity: 0; transform: scaleY(0.92); clip-path: inset(0 0 24% 0); } to { opacity: 1; transform: scaleY(1); clip-path: inset(0 0 0% 0); } }`,
    `@keyframes pwQueueMenuExit { from { opacity: 1; transform: scaleY(1); clip-path: inset(0 0 0% 0); } to { opacity: 0; transform: scaleY(0.93); clip-path: inset(0 0 22% 0); } }`,
    `@keyframes pwTooltipIn { from { opacity: 0; transform: translate3d(0, 4px, 0) scale(0.96); } to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); } }`,
    `@keyframes pwMsgLocateGlow { 0% { background-color: transparent; } 14% { background-color: color-mix(in srgb, var(--pw-ui-accent, var(--pw-accent, #916DB0)) 20%, var(--pw-ui-focus-bg, var(--pw-focus-bg, #252B33))); border-color: var(--pw-ui-accent, var(--pw-accent, #916DB0)); } 50% { background-color: color-mix(in srgb, var(--pw-ui-accent, var(--pw-accent, #916DB0)) 13%, var(--pw-ui-focus-bg, var(--pw-focus-bg, #252B33))); border-color: color-mix(in srgb, var(--pw-ui-accent, var(--pw-accent, #916DB0)) 70%, var(--pw-border, transparent)); } 100% { background-color: transparent; } }`,
    `[data-testid="pw-collapse-closed"], [data-testid="pw-decision-reply-panel-closed"], [data-testid="pw-inline-reply-panel-closed"] { display: none !important; }`,
    `[data-testid="pw-collapse-open"] { display: flex !important; flex-direction: column; min-width: 0; max-width: 100%; }`,
    `[data-testid="pw-collapse-closing"] { display: flex !important; flex-direction: column; min-width: 0; max-width: 100%; overflow: hidden; pointer-events: none !important; }`,
    `[data-testid="pw-collapse-inner"] { overflow: hidden; min-height: 0; min-width: 0; max-width: 100%; overflow-wrap: anywhere; word-break: break-word; }`,
    // Fail-open smooth reveal/collapse panels (WAAPI is the sole driver for height/opacity/transform so CSS never doubles the animation).
    `[data-testid="pw-decision-reply-panel"], [data-testid="pw-inline-reply-panel"] { display: flex; flex-direction: column; min-width: 0; width: 100%; opacity: 1; }`,
    `[data-testid="pw-decision-reply-panel-closing"], [data-testid="pw-inline-reply-panel-closing"] { display: flex; flex-direction: column; min-width: 0; width: 100%; overflow: hidden; pointer-events: none !important; }`,
    `[data-testid="pw-decision-reply-panel-inner"], [data-testid="pw-inline-reply-panel-inner"] { min-width: 0; width: 100%; }`,
    `[data-testid="pw-decision-footer-row"] { animation: pwCollapseFadeIn 170ms cubic-bezier(0.22, 1, 0.36, 1) backwards; }`,
    `[data-testid="pw-decision-locked-reply"] { overflow: hidden; animation: pwPanelReveal 200ms cubic-bezier(0.22, 1, 0.36, 1) backwards; }`,
    `[data-testid="pw-quote-bar"] { }`,
    `[data-testid="pw-quote-bar-closing"] { overflow: hidden; pointer-events: none !important; }`,
    `[data-testid="pw-quote-bar-content"] { animation: pwCollapseFadeIn 170ms cubic-bezier(0.22, 1, 0.36, 1) backwards; }`,
    `[data-testid="pw-quote-virtualized-fallback"] { }`,
    `[data-testid="pw-quote-virtualized-fallback-closing"] { overflow: hidden; pointer-events: none !important; }`,
    // Smooth horizontal layout glide for decision option checkmarks (zero abrupt text jump).
    `[data-testid="pw-check-slot-off"] { width: 0px !important; margin-right: 0px !important; opacity: 0; transform: scale(0.6); transition: width 195ms cubic-bezier(0.22, 1, 0.36, 1), margin-right 195ms cubic-bezier(0.22, 1, 0.36, 1), opacity 165ms ease, transform 195ms cubic-bezier(0.22, 1, 0.36, 1); }`,
    `[data-testid="pw-check-slot-on"] { width: 14px !important; margin-right: 6px !important; opacity: 1; transform: scale(1); transition: width 195ms cubic-bezier(0.22, 1, 0.36, 1), margin-right 195ms cubic-bezier(0.22, 1, 0.36, 1), opacity 165ms ease, transform 195ms cubic-bezier(0.22, 1, 0.36, 1); }`,
    `[data-testid="pw-inline-reply-mode-thumb"] { transition: transform 170ms cubic-bezier(0.22, 1, 0.36, 1), background-color 150ms ease; }`,
    `[data-testid="pw-decision-cue-badge"] { display: inline-block; animation: pwCheckPop 180ms cubic-bezier(0.22, 1, 0.36, 1) backwards; }`,
    // Cards never attach an entrance animation to their permanent testID (prevents replay/flicker on polling or layout updates).
    `[data-testid="pw-decision-card"], [data-testid="pw-event-card"] { transition: background-color 160ms cubic-bezier(0.22, 1, 0.36, 1), border-color 160ms cubic-bezier(0.22, 1, 0.36, 1), opacity 170ms ease; }`,
    `[data-testid="pw-card-slot-entering"] { animation: pwCardEnter 240ms cubic-bezier(0.22, 1, 0.36, 1) backwards; }`,
    `[data-testid="pw-card-slot-exiting"] { overflow: hidden; animation: pwCardExit 240ms cubic-bezier(0.4, 0, 0.2, 1) forwards !important; pointer-events: none !important; }`,
    `[data-testid="pw-check-pop"] { animation: pwCheckPop 185ms cubic-bezier(0.22, 1, 0.36, 1) backwards; }`,
    `[data-testid="pw-queue-dropdown-menu"], [data-testid="pw-rn-pt-picker-menu"] { transform-origin: top center; animation: pwQueueMenuEnter 200ms cubic-bezier(0.22, 1, 0.36, 1) both; }`,
    `[data-testid="pw-queue-dropdown-menu-closing"], [data-testid="pw-rn-pt-picker-menu-closing"] { transform-origin: top center; animation: pwQueueMenuExit 170ms cubic-bezier(0.4, 0, 0.2, 1) forwards !important; pointer-events: none !important; }`,
    // Queue dropdown 3-tier KFL separation: resting / hover+keyboard highlight / selected accent tint (zero outline/shadow).
    `[data-testid="pw-queue-dropdown-menu"] [data-testid^="pw-queue-dropdown-item-"] { cursor: pointer; transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1), color 140ms ease; }`,
    `[data-testid="pw-queue-dropdown-menu"] [data-testid^="pw-queue-dropdown-item-"][aria-selected="true"] { background-color: color-mix(in srgb, var(--pw-ui-accent, var(--pw-accent, #916DB0)) 13%, var(--pw-ui-surface, var(--pw-surface, #181C20))) !important; }`,
    `[data-testid="pw-queue-dropdown-menu"] [data-testid^="pw-queue-dropdown-item-"]:hover, [data-testid="pw-queue-dropdown-menu"] [data-testid^="pw-queue-dropdown-item-"][aria-current="true"] { background-color: var(--pw-ui-focus-bg, var(--pw-focus-bg, #252B33)) !important; color: var(--pw-ui-fg, var(--pw-fg, inherit)) !important; }`,
    `[data-testid="pw-queue-dropdown-menu"] [data-testid^="pw-queue-dropdown-item-"][aria-selected="true"]:hover, [data-testid="pw-queue-dropdown-menu"] [data-testid^="pw-queue-dropdown-item-"][aria-selected="true"][aria-current="true"] { background-color: color-mix(in srgb, var(--pw-ui-accent, var(--pw-accent, #916DB0)) 20%, var(--pw-ui-focus-bg, var(--pw-focus-bg, #252B33))) !important; }`,
    `[data-testid="pw-tooltip-box"] { animation: pwTooltipIn 155ms cubic-bezier(0.22, 1, 0.36, 1) both; }`,
    `[data-testid="pw-chevron-closed"], [data-testid="pw-chevron-open"] { display: inline-flex !important; align-items: center; justify-content: center; transition: transform 195ms cubic-bezier(0.22, 1, 0.36, 1); transform: none; }`,
    `[data-testid="pw-chevron-open"] { transform: rotate(180deg); }`,
    `[data-testid="pw-decision-card"] button, [data-testid="pw-decision-card"] [role="button"], [data-testid="pw-event-card"] button, [data-testid="pw-event-card"] [role="button"], [data-testid="paseo-watch-queue-dock"] button, [data-testid="paseo-watch-queue-dock"] [role="button"], [data-testid="paseo-watch-queue-root"] button, [data-testid="paseo-watch-queue-root"] [role="button"], [data-testid="pw-project-thread-root"] button, [data-testid="pw-project-thread-root"] [role="button"], [data-testid="pw-settings-root"] button, [data-testid="pw-settings-root"] [role="button"], [data-testid="pw-queue-persona"] button, [data-testid="pw-queue-persona"] [role="button"], [data-testid="pw-queue-persona"] [role="tab"], [data-testid="pw-mem-root"] button, [data-testid="pw-mem-root"] [role="button"], [data-testid="pw-mem-root"] [role="tab"], [data-testid="pw-dispatch-pool"] button, [data-testid="pw-dispatch-pool"] [role="button"], [data-testid="pw-icon-btn"] { transition: background-color 150ms cubic-bezier(0.22, 1, 0.36, 1), border-color 150ms cubic-bezier(0.22, 1, 0.36, 1), color 150ms cubic-bezier(0.22, 1, 0.36, 1), opacity 150ms ease, transform 120ms cubic-bezier(0.22, 1, 0.36, 1); }`,
    `[data-testid="pw-decision-card"] button:active:not(:disabled), [data-testid="pw-event-card"] button:active:not(:disabled), [data-testid="paseo-watch-queue-dock"] button:active:not(:disabled), [data-testid="paseo-watch-queue-root"] button:active:not(:disabled), [data-testid="pw-project-thread-root"] button:active:not(:disabled), [data-testid="pw-settings-root"] button:active:not(:disabled), [data-testid="pw-queue-persona"] button:active:not(:disabled), [data-testid="pw-mem-root"] button:active:not(:disabled), [data-testid="pw-dispatch-pool"] button:active:not(:disabled) { transform: scale(0.985); }`,
    `[data-testid="pw-icon-btn"]:active:not(:disabled), [data-testid="pw-event-tools"] :is([data-testid="pw-event-expand-btn"], [data-testid="pw-event-open-agent-btn"], [data-testid="pw-event-handled-btn"], [data-testid="pw-overflow-trigger"]):active:not(:disabled) { transform: scale(0.94); }`,
    `[data-testid="pw-decision-card"] textarea, [data-testid="pw-event-card"] textarea, [data-testid="paseo-watch-queue-dock"] textarea, [data-testid="paseo-watch-queue-root"] textarea, [data-testid="pw-project-thread-root"] textarea, [data-testid="pw-settings-root"] textarea, [data-testid="pw-queue-persona"] textarea, [data-testid="pw-mem-root"] textarea, [data-testid="pw-mem-root"] input { transition: border-color 160ms cubic-bezier(0.22, 1, 0.36, 1), background-color 160ms ease; }`,
    `[data-testid="pw-mem-card"] { transition: border-color 150ms cubic-bezier(0.22, 1, 0.36, 1), background-color 150ms ease; }`,
    `[data-testid="pw-mem-card"]:is(:hover, :focus-within) { border-color: var(--pw-ui-muted, var(--pw-muted, #949EAE)) !important; }`,
    `[data-testid="paseo-watch-forward-card"], [data-testid="paseo-watch-receipt-card"], [data-testid="paseo-watch-dispatch-status-bar"], [data-testid="paseo-watch-handoff-card"], [data-testid="paseo-watch-context-restored-card"], [data-testid="paseo-watch-memory-notice-bar"], [data-testid="paseo-watch-patrol-card"], [data-testid="paseo-watch-text-notice"], [data-testid="paseo-watch-quoted-reply-card"], [data-testid="paseo-watch-project-reply-card"] { contain: layout style; }`,
    `[data-testid="paseo-watch-forward-card"], [data-testid="paseo-watch-receipt-card"], [data-testid="paseo-watch-dispatch-status-bar"], [data-testid="paseo-watch-handoff-card"], [data-testid="paseo-watch-context-restored-card"], [data-testid="paseo-watch-memory-notice-bar"], [data-testid="paseo-watch-patrol-card"], [data-testid="paseo-watch-quoted-reply-card"], [data-testid="paseo-watch-project-reply-card"], [data-testid="pw-decision-card"], [data-testid="pw-event-card"], [data-testid="pw-project-thread-root"], [data-testid="paseo-watch-queue-dock"], [data-testid="paseo-watch-queue-root"] { min-width: 0; max-width: 100%; overflow-wrap: anywhere; word-break: break-word; }`,
    // Pure CSS hover/focus-within on React timeline strips & quote boxes so scrolling under the cursor triggers 0 React re-renders.
    `:is([data-testid="paseo-watch-forward-card"], [data-testid="paseo-watch-receipt-card"], [data-testid="paseo-watch-dispatch-status-bar"], [data-testid="paseo-watch-handoff-card"], [data-testid="paseo-watch-context-restored-card"], [data-testid="paseo-watch-memory-notice-bar"], [data-testid="paseo-watch-patrol-card"], [data-testid="paseo-watch-text-notice"]):is(:hover, :focus-within) { border-color: var(--pw-ui-muted, var(--pw-muted, #949EAE)) !important; }`,
    `[data-testid="pw-strip-header-wrap"]:is(:hover, :focus-within) { background-color: var(--pw-ui-focus-bg, var(--pw-focus-bg, #252B33)) !important; }`,
    `[data-testid="pw-strip-header-wrap"]:is(:hover, :focus-within) [data-testid="pw-chevron-closed"] { color: var(--pw-ui-fg, var(--pw-fg, #EDF0F5)); }`,
    `[data-testid="pw-strip-header-wrap"]:is(:hover, :focus-within) [data-testid="pw-chevron-closed"] svg { stroke: var(--pw-ui-fg, var(--pw-fg, #EDF0F5)); }`,
    `[data-testid="pw-quote-outer-box"]:is(:hover, :focus-within) { border-color: var(--pw-ui-accent, var(--pw-accent, #916DB0)) !important; }`,
    `[data-testid="pw-quote-jump-box"]:is(:hover, :focus-visible) { background-color: var(--pw-ui-focus-bg, var(--pw-focus-bg, #252B33)) !important; }`,
    `[data-testid="pw-project-reply-tag"]:is(:hover, :focus-visible) { background-color: var(--pw-ui-focus-bg, var(--pw-focus-bg, #252B33)) !important; border-color: var(--pw-ui-accent, var(--pw-accent, #916DB0)) !important; color: var(--pw-ui-fg, var(--pw-fg, #EDF0F5)) !important; }`,
    `[data-testid="pw-timeline-strip-toggle"], [data-testid="paseo-watch-forward-card"] button, [data-testid="paseo-watch-receipt-card"] button, [data-testid="paseo-watch-dispatch-status-bar"] button, [data-testid="paseo-watch-handoff-card"] button, [data-testid="paseo-watch-context-restored-card"] button, [data-testid="paseo-watch-memory-notice-bar"] button, [data-testid="paseo-watch-patrol-card"] button, [data-testid="paseo-watch-quoted-reply-card"] button, [data-testid="paseo-watch-quoted-reply-card"] [role="button"], [data-testid="paseo-watch-project-reply-card"] button, [data-testid="paseo-watch-project-reply-card"] [role="button"], [data-testid="pw-decision-card"] button, [data-testid="pw-decision-card"] [role="button"], [data-testid="pw-decision-card"] textarea, [data-testid="pw-decision-card"] input, [data-testid="pw-event-card"] button, [data-testid="pw-event-card"] [role="button"], [data-testid="pw-event-card"] textarea, [data-testid="pw-event-card"] input, [data-testid="paseo-watch-queue-dock"] button, [data-testid="paseo-watch-queue-dock"] [role="button"], [data-testid="paseo-watch-queue-dock"] textarea, [data-testid="paseo-watch-queue-root"] button, [data-testid="paseo-watch-queue-root"] [role="button"], [data-testid="paseo-watch-queue-root"] textarea, [data-testid="pw-project-thread-root"] button, [data-testid="pw-project-thread-root"] [role="button"], [data-testid="pw-project-thread-root"] textarea, [data-testid="pw-project-thread-root"] input { outline: none !important; box-shadow: none !important; }`,
    `[data-testid="paseo-watch-forward-card"] p, [data-testid="paseo-watch-forward-card"] li, [data-testid="paseo-watch-forward-card"] code, [data-testid="paseo-watch-forward-card"] pre, [data-testid="paseo-watch-handoff-card"] p, [data-testid="paseo-watch-handoff-card"] code, [data-testid="paseo-watch-handoff-card"] pre, [data-testid="paseo-watch-receipt-card"] span, [data-testid="paseo-watch-context-restored-card"] span, [data-testid="paseo-watch-quoted-reply-card"] p, [data-testid="paseo-watch-quoted-reply-card"] li, [data-testid="paseo-watch-quoted-reply-card"] code, [data-testid="paseo-watch-quoted-reply-card"] pre, [data-testid="paseo-watch-project-reply-card"] p, [data-testid="paseo-watch-project-reply-card"] li, [data-testid="paseo-watch-project-reply-card"] code, [data-testid="paseo-watch-project-reply-card"] pre, [data-testid="paseo-watch-queue-dock"] p, [data-testid="paseo-watch-queue-dock"] li, [data-testid="paseo-watch-queue-dock"] code, [data-testid="paseo-watch-queue-dock"] pre, [data-testid="paseo-watch-queue-root"] p, [data-testid="paseo-watch-queue-root"] li, [data-testid="paseo-watch-queue-root"] code, [data-testid="paseo-watch-queue-root"] pre { overflow-wrap: anywhere; word-break: break-word; max-width: 100%; }`,
    `[data-testid="paseo-watch-forward-card"] pre, [data-testid="paseo-watch-handoff-card"] pre, [data-testid="paseo-watch-quoted-reply-card"] pre, [data-testid="paseo-watch-project-reply-card"] pre, [data-testid="paseo-watch-queue-dock"] pre, [data-testid="paseo-watch-queue-root"] pre { white-space: pre-wrap; overflow-x: auto; }`,
    // Tier 2 hover/focus-within slots with zero resting width so timestamps stay strictly right-aligned (KFL MIN-7, P1-2, P1-6).
    `[data-testid="pw-mem-meta"] { position: relative; min-height: 26px; }`,
    `[data-testid="pw-mem-card"] [data-testid="pw-mem-actions"] { position: absolute; right: 0; top: 50%; opacity: 0; transform: translate(5px, -50%); pointer-events: none; transition: opacity 165ms ease, transform 165ms ease; z-index: 4; }`,
    `[data-testid="pw-mem-card"] [data-testid="pw-mem-actions"] :is(button, [role="button"]) { pointer-events: inherit !important; }`,
    `[data-testid="pw-mem-card"]:hover [data-testid="pw-mem-actions"], [data-testid="pw-mem-card"]:focus-within [data-testid="pw-mem-actions"] { opacity: 1; transform: translate(0, -50%); pointer-events: auto; }
    `,
    `@media (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) and (min-width: 640px) { [data-testid="pw-mem-card"]:hover:not(:focus-within) [data-testid="pw-mem-actions"] { transition: opacity 165ms ease, transform 165ms ease, pointer-events 0ms 90ms allow-discrete; } }`,
    `@media (hover: hover) and (pointer: fine) and (min-width: 640px) { [data-testid="pw-mem-card"]:is(:hover, :focus-within) [data-testid="pw-mem-time"] { opacity: 0; } }`,
    `[data-testid="pw-decision-meta-right"] { position: relative; min-height: 24px; }`,
    `[data-testid="pw-decision-card"] [data-testid="pw-decision-time"] { opacity: 1; transition: opacity 180ms cubic-bezier(0.22, 1, 0.36, 1); }`,
    `[data-testid="pw-decision-card"] [data-testid="pw-decision-actions"] { position: absolute; right: 0; top: 50%; transform: translate(5px, -50%); opacity: 0; pointer-events: none; transition: opacity 190ms cubic-bezier(0.22, 1, 0.36, 1), transform 190ms cubic-bezier(0.22, 1, 0.36, 1); z-index: 4; }`,
    `[data-testid="pw-decision-card"]:hover [data-testid="pw-decision-actions"], [data-testid="pw-decision-card"]:focus-within [data-testid="pw-decision-actions"] { opacity: 1; transform: translate(0, -50%); pointer-events: auto; }`,
    `[data-testid="pw-decision-card"]:hover [data-testid="pw-decision-time"], [data-testid="pw-decision-card"]:focus-within [data-testid="pw-decision-time"] { opacity: 0; }`,
    `[data-testid="pw-strip-time-slot"] { opacity: 1; transition: opacity 165ms cubic-bezier(0.22, 1, 0.36, 1); }`,
    `[data-testid="pw-card-quote-actions"] { position: absolute; right: 28px; top: 50%; margin-top: -13px; opacity: 0; pointer-events: none; transition: opacity 165ms cubic-bezier(0.22, 1, 0.36, 1); z-index: 4; }`,
    `[data-testid="paseo-watch-forward-card"]:hover [data-testid="pw-card-quote-actions"], [data-testid="paseo-watch-forward-card"]:focus-within [data-testid="pw-card-quote-actions"], [data-testid="paseo-watch-receipt-card"]:hover [data-testid="pw-card-quote-actions"], [data-testid="paseo-watch-receipt-card"]:focus-within [data-testid="pw-card-quote-actions"], [data-testid="paseo-watch-dispatch-status-bar"]:hover [data-testid="pw-card-quote-actions"], [data-testid="paseo-watch-dispatch-status-bar"]:focus-within [data-testid="pw-card-quote-actions"] { opacity: 1; pointer-events: auto; }`,
    `[data-testid="paseo-watch-forward-card"]:hover [data-testid="pw-strip-time-slot"], [data-testid="paseo-watch-forward-card"]:focus-within [data-testid="pw-strip-time-slot"], [data-testid="paseo-watch-receipt-card"]:hover [data-testid="pw-strip-time-slot"], [data-testid="paseo-watch-receipt-card"]:focus-within [data-testid="pw-strip-time-slot"], [data-testid="paseo-watch-dispatch-status-bar"]:hover [data-testid="pw-strip-time-slot"], [data-testid="paseo-watch-dispatch-status-bar"]:focus-within [data-testid="pw-strip-time-slot"] { opacity: 0; }`,
    `[data-testid="paseo-watch-quoted-reply-card"] [data-testid="pw-quoted-reply-actions"] { position: absolute; top: 0; right: 0; opacity: 0; pointer-events: none; transition: opacity 165ms cubic-bezier(0.22, 1, 0.36, 1); }`,
    `[data-testid="paseo-watch-quoted-reply-card"]:hover [data-testid="pw-quoted-reply-actions"], [data-testid="paseo-watch-quoted-reply-card"]:focus-within [data-testid="pw-quoted-reply-actions"] { opacity: 1; pointer-events: auto; }`,
    // Freeze pointer-hover transitions and hover-only action fade-ins on chat cards while actively scrolling so cards passing under the cursor trigger zero layer promotions or repaints.
    // Match :hover (at most 1 card) rather than :not(:focus-within) (every card) so toggling data-pw-scrolling never invalidates the whole timeline.
    `[data-testid="agent-chat-scroll"][data-pw-scrolling="1"] [data-testid="pw-card-quote-actions"], [data-testid="agent-chat-scroll"][data-pw-scrolling="1"] [data-testid="pw-strip-time-slot"], [data-testid="agent-chat-scroll"][data-pw-scrolling="1"] [data-testid="pw-quoted-reply-actions"], [data-testid="agent-chat-scroll"][data-pw-scrolling="1"] .pw-bc-card, [data-testid="agent-chat-scroll"][data-pw-scrolling="1"] .pw-bc-head { transition: none !important; }`,
    `[data-testid="agent-chat-scroll"][data-pw-scrolling="1"] :is([data-testid="paseo-watch-forward-card"], [data-testid="paseo-watch-receipt-card"], [data-testid="paseo-watch-dispatch-status-bar"]):hover [data-testid="pw-card-quote-actions"], [data-testid="agent-chat-scroll"][data-pw-scrolling="1"] [data-testid="paseo-watch-quoted-reply-card"]:hover [data-testid="pw-quoted-reply-actions"] { opacity: 0 !important; pointer-events: none !important; }`,
    `[data-testid="agent-chat-scroll"][data-pw-scrolling="1"] :is([data-testid="paseo-watch-forward-card"], [data-testid="paseo-watch-receipt-card"], [data-testid="paseo-watch-dispatch-status-bar"]):hover [data-testid="pw-strip-time-slot"] { opacity: 1 !important; }`,
    `[data-testid="agent-chat-scroll"][data-pw-scrolling="1"] [data-testid="pw-strip-header-wrap"]:hover, [data-testid="agent-chat-scroll"][data-pw-scrolling="1"] .pw-bc-head:hover { background-color: var(--pw-ui-surface, var(--pw-surface, #181C20)) !important; }`,
    `[data-testid="agent-chat-scroll"][data-pw-scrolling="1"] :is([data-testid="paseo-watch-forward-card"], [data-testid="paseo-watch-receipt-card"], [data-testid="paseo-watch-dispatch-status-bar"], [data-testid="paseo-watch-handoff-card"], [data-testid="paseo-watch-context-restored-card"], [data-testid="paseo-watch-memory-notice-bar"], [data-testid="paseo-watch-patrol-card"], [data-testid="paseo-watch-text-notice"], .pw-bc-card:not([data-expanded="1"])):hover { border-color: var(--pw-ui-border, var(--pw-border, #2E353F)) !important; }`,
    `[data-testid="pw-rn-pt-row"] [data-testid="pw-rn-pt-row-right"] { position: relative; min-height: 22px; }`,
    `[data-testid="pw-rn-pt-row"] [data-testid="pw-rn-pt-row-time"] { opacity: 1; transition: opacity 180ms cubic-bezier(0.22, 1, 0.36, 1); }`,
    `[data-testid="pw-rn-pt-row"] [data-testid="pw-rn-pt-row-actions"] { position: absolute; right: 0; top: 50%; transform: translate(5px, -50%); opacity: 0; pointer-events: none; transition: opacity 190ms cubic-bezier(0.22, 1, 0.36, 1), transform 190ms cubic-bezier(0.22, 1, 0.36, 1); z-index: 4; }`,
    `[data-testid="pw-rn-pt-row"]:hover [data-testid="pw-rn-pt-row-actions"], [data-testid="pw-rn-pt-row"]:focus-within [data-testid="pw-rn-pt-row-actions"] { opacity: 1; transform: translate(0, -50%); pointer-events: auto; }`,
    `[data-testid="pw-rn-pt-row"]:hover [data-testid="pw-rn-pt-row-time"], [data-testid="pw-rn-pt-row"]:focus-within [data-testid="pw-rn-pt-row-time"] { opacity: 0; }`,
    `@media (pointer: coarse), (hover: none), (max-width: 639.98px) { [data-testid="pw-mem-card"] [data-testid="pw-mem-actions"], [data-testid="pw-decision-card"] [data-testid="pw-decision-actions"], [data-testid="pw-card-quote-actions"], [data-testid="paseo-watch-quoted-reply-card"] [data-testid="pw-quoted-reply-actions"], [data-testid="pw-rn-pt-row"] [data-testid="pw-rn-pt-row-actions"] { position: static; margin-top: 0; transform: none; opacity: 1; pointer-events: auto; } [data-testid="pw-card-quote-actions"] { padding-right: 8px; } [data-testid="pw-decision-card"]:hover [data-testid="pw-decision-time"], [data-testid="pw-decision-card"]:focus-within [data-testid="pw-decision-time"], [data-testid="paseo-watch-forward-card"]:hover [data-testid="pw-strip-time-slot"], [data-testid="paseo-watch-forward-card"]:focus-within [data-testid="pw-strip-time-slot"], [data-testid="paseo-watch-receipt-card"]:hover [data-testid="pw-strip-time-slot"], [data-testid="paseo-watch-receipt-card"]:focus-within [data-testid="pw-strip-time-slot"], [data-testid="paseo-watch-dispatch-status-bar"]:hover [data-testid="pw-strip-time-slot"], [data-testid="paseo-watch-dispatch-status-bar"]:focus-within [data-testid="pw-strip-time-slot"], [data-testid="pw-rn-pt-row"]:hover [data-testid="pw-rn-pt-row-time"], [data-testid="pw-rn-pt-row"]:focus-within [data-testid="pw-rn-pt-row-time"] { opacity: 1; } }`,
    `@media (prefers-reduced-motion: reduce) { [data-testid="pw-collapse-open"], [data-testid="pw-decision-reply-panel"], [data-testid="pw-decision-reply-panel-closing"], [data-testid="pw-inline-reply-panel"], [data-testid="pw-inline-reply-panel-closing"], [data-testid="pw-decision-footer-row"], [data-testid="pw-decision-locked-reply"], [data-testid="pw-quote-bar"], [data-testid="pw-quote-bar-closing"], [data-testid="pw-quote-bar-content"], [data-testid="pw-quote-virtualized-fallback"], [data-testid="pw-quote-virtualized-fallback-closing"], [data-testid="pw-decision-cue-badge"], [data-testid="pw-card-slot-entering"], [data-testid="pw-card-slot-exiting"], [data-testid="pw-check-pop"], [data-testid="pw-queue-dropdown-menu"], [data-testid="pw-queue-dropdown-menu-closing"], [data-testid="pw-rn-pt-picker-menu"], [data-testid="pw-rn-pt-picker-menu-closing"], [data-testid="pw-tooltip-box"], [data-pw-msg-flash="1"], [data-testid="pw-rn-pt-row-flashing"] { animation: none !important; } [data-testid="pw-check-slot-off"], [data-testid="pw-check-slot-on"], [data-testid="pw-inline-reply-mode-thumb"], [data-testid="pw-chevron-closed"], [data-testid="pw-chevron-open"], [data-testid="pw-decision-card"], [data-testid="pw-event-card"], [data-testid="pw-decision-card"] button, [data-testid="pw-event-card"] button, [data-testid="paseo-watch-queue-dock"] button, [data-testid="paseo-watch-queue-root"] button, [data-testid="pw-project-thread-root"] button, [data-testid="pw-settings-root"] button, [data-testid="pw-queue-persona"] button, [data-testid="pw-queue-persona"] [role="tab"], [data-testid="pw-mem-root"] button, [data-testid="pw-mem-root"] [role="tab"], [data-testid="pw-mem-card"], [data-testid="pw-dispatch-pool"] button, [data-testid="pw-icon-btn"], [data-testid="pw-queue-dropdown-menu"] [data-testid^="pw-queue-dropdown-item-"], [data-testid="pw-mem-card"] [data-testid="pw-mem-actions"], [data-testid="pw-decision-card"] [data-testid="pw-decision-actions"], [data-testid="pw-decision-card"] [data-testid="pw-decision-time"], [data-testid="pw-event-card"] [data-testid="pw-event-tools"], [data-testid="pw-event-card"] [data-testid="pw-event-time"], [data-testid="pw-card-quote-actions"], [data-testid="pw-strip-time-slot"], [data-testid="paseo-watch-quoted-reply-card"] [data-testid="pw-quoted-reply-actions"], [data-testid="pw-rn-pt-row"] [data-testid="pw-rn-pt-row-actions"], [data-testid="pw-rn-pt-row"] [data-testid="pw-rn-pt-row-time"] { transition: none !important; } }`,
    `[data-pw-msg-flash="1"], [data-testid="pw-rn-pt-row-flashing"] { outline: none !important; box-shadow: none !important; animation: pwMsgLocateGlow 1850ms cubic-bezier(0.22, 1, 0.36, 1) forwards !important; }`,
    `[data-testid="pw-settings-root"] textarea, [data-testid="pw-settings-root"] input, [data-testid="pw-settings-root"] button, [data-testid="pw-settings-root"] [role="button"], [data-testid="pw-queue-persona"] textarea, [data-testid="pw-queue-persona"] input, [data-testid="pw-queue-persona"] select, [data-testid="pw-queue-persona"] button, [data-testid="pw-queue-persona"] [role="button"], [data-testid="pw-queue-persona"] [role="tab"], [data-testid="pw-mem-root"] textarea, [data-testid="pw-mem-root"] input, [data-testid="pw-mem-root"] button, [data-testid="pw-mem-root"] [role="button"], [data-testid="pw-mem-root"] [role="tab"], [data-testid="pw-dispatch-pool"] button, [data-testid="pw-dispatch-pool"] [role="button"] { outline: none !important; box-shadow: none !important; }`,
    `[data-testid="pw-icon-btn"], [data-testid="pw-event-tools"] :is([data-testid="pw-event-expand-btn"], [data-testid="pw-event-open-agent-btn"], [data-testid="pw-event-handled-btn"], [data-testid="pw-overflow-trigger"]), [data-testid="paseo-watch-dock-actions"] > button, [data-testid="paseo-watch-dock-actions"] > [role="button"] { display: flex; align-items: center; justify-content: center; padding: 0; margin: 0; line-height: 0; box-sizing: border-box; outline: none !important; box-shadow: none !important; }`,
    `[data-testid="pw-icon-btn"] svg, [data-testid="pw-event-tools"] svg, [data-testid="paseo-watch-dock-actions"] svg, [data-testid="paseo-watch-media-card"] button svg, [data-testid="paseo-watch-media-card"] [role="button"] svg, [data-testid="pw-queue-persona"] button svg, [data-testid="pw-queue-persona"] [role="button"] svg, [data-testid="pw-queue-persona"] [role="tab"] svg, [data-testid="pw-mem-actions"] svg, [data-testid="pw-decision-actions"] svg, [data-testid="pw-card-quote-actions"] svg, [data-testid="pw-quoted-reply-actions"] svg, [data-testid="pw-rn-pt-row-actions"] svg, [data-testid="pw-project-thread-root"] svg, [data-testid="pw-dispatch-pool"] button svg, [data-testid="pw-dispatch-pool"] [role="button"] svg { display: block; flex-shrink: 0; pointer-events: none; }`,
    `[data-testid="pw-settings-root"] textarea, [data-testid="pw-queue-persona"] textarea, [data-testid="pw-mem-root"] textarea, [data-testid="pw-decision-card"] textarea { resize: vertical; scrollbar-width: thin; }`,
    `[data-pw-boundary-host="1"] > [data-testid="user-message"] { display: none !important; }`,
    `[data-pw-boundary-row="1"] { font-size: 0 !important; line-height: 0 !important; }`,
    `[data-pw-boundary-row="1"] > :not([data-pw-boundary-strip="1"]) { display: none !important; }`,
    `[data-pw-boundary-strip="1"] { display: block; width: 100%; min-width: 0; max-width: 100%; font-size: 13px; line-height: normal; box-sizing: border-box; }`,
    `.pw-bc-wrap { display: flex; flex-direction: column; gap: 6px; width: 100%; min-width: 0; max-width: 100%; }`,
    `.pw-bc-card { contain: layout style; width: 100%; min-width: 0; max-width: 100%; border: 1px solid var(--pw-ui-border, var(--pw-border, #2E353F)); background-color: var(--pw-ui-surface, var(--pw-surface, #181C20)); color: var(--pw-ui-fg, var(--pw-fg, #EDF0F5)); box-sizing: border-box; transition: border-color 150ms cubic-bezier(0.22, 1, 0.36, 1), background-color 150ms ease; }`,
    `.pw-bc-card:is(:hover, :focus-within), .pw-bc-card[data-expanded="1"] { border-color: var(--pw-ui-muted, var(--pw-muted, #949EAE)); }`,
    `.pw-bc-head { position: relative; display: flex; flex-direction: row; align-items: center; width: 100%; min-width: 0; background-color: var(--pw-ui-surface, var(--pw-surface, #181C20)); transition: background-color 150ms ease; }`,
    `.pw-bc-head:is(:hover, :focus-within) { background-color: var(--pw-ui-focus-bg, var(--pw-focus-bg, #252B33)); }`,
    `.pw-bc-toggle { flex: 1 1 auto; min-width: 0; min-height: 30px; padding: 5px 11px; margin: 0; border: 0; background: transparent; color: inherit; font: inherit; display: flex; flex-direction: row; align-items: center; justify-content: space-between; gap: 8px; text-align: left; cursor: pointer; outline: none !important; box-shadow: none !important; }`,
    `.pw-bc-left { display: flex; flex-direction: row; align-items: center; gap: 6px; flex: 1 1 auto; min-width: 0; }`,
    `.pw-bc-icon { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; line-height: 0; }`,
    `.pw-bc-tag { font-size: 11.5px; font-weight: 600; line-height: 16px; white-space: nowrap; flex: 0 0 auto; }`,
    `.pw-bc-primary { font-size: 12px; font-weight: 500; line-height: 16px; color: var(--pw-ui-fg, var(--pw-fg, #EDF0F5)); flex: 1 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: left; }`,
    `.pw-bc-snip { font-size: 11.5px; font-weight: 400; color: var(--pw-ui-muted, var(--pw-muted, #949EAE)); }`,
    `.pw-bc-right { display: flex; flex-direction: row; align-items: center; gap: 6px; flex: 0 0 auto; }`,
    `.pw-bc-time-slot { display: inline-flex; flex-direction: row; align-items: center; justify-content: flex-end; min-width: 32px; gap: 6px; flex: 0 0 auto; }`,
    `.pw-bc-time { font-size: 11px; line-height: 16px; color: var(--pw-ui-muted, var(--pw-muted, #949EAE)); font-variant-numeric: tabular-nums; white-space: nowrap; }`,
    `.pw-bc-chevron { color: var(--pw-ui-muted, var(--pw-muted, #949EAE)); line-height: 0; }`,
    `.pw-bc-card:is(:hover, :focus-within) .pw-bc-chevron, .pw-bc-card[data-expanded="1"] .pw-bc-chevron { color: var(--pw-ui-fg, var(--pw-fg, #EDF0F5)); }`,
    `.pw-bc-quote-btn { width: 26px; height: 26px; padding: 0; margin: 0; line-height: 0; display: inline-flex; align-items: center; justify-content: center; border: 1px solid var(--pw-ui-border, var(--pw-border, #2E353F)); background-color: var(--pw-ui-surface0, var(--pw-surface0, #121518)); color: var(--pw-ui-muted, var(--pw-muted, #949EAE)); cursor: pointer; outline: none !important; box-shadow: none !important; }`,
    `.pw-bc-quote-btn:is(:hover, :focus-visible) { background-color: var(--pw-ui-focus-bg, var(--pw-focus-bg, #252B33)); border-color: var(--pw-ui-accent, var(--pw-accent, #916DB0)); color: var(--pw-ui-fg, var(--pw-fg, #EDF0F5)); }`,
    `.pw-bc-body { border-top: 1px solid var(--pw-ui-border, var(--pw-border, #2E353F)); background-color: var(--pw-ui-surface0, var(--pw-surface0, #121518)); padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; min-width: 0; overflow: hidden; animation: pwCollapseFadeIn 170ms cubic-bezier(0.22, 1, 0.36, 1) backwards; }`,
    `.pw-bc-body[hidden] { display: none !important; }`,
    `.pw-bc-detail-head { display: flex; flex-direction: row; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }`,
    `.pw-bc-headline { font-size: 13px; font-weight: 600; line-height: 18px; color: var(--pw-ui-fg, var(--pw-fg, #EDF0F5)); flex: 1 1 auto; min-width: 0; }`,
    `.pw-bc-status { font-size: 11.5px; font-weight: 600; line-height: 16px; flex: 0 0 auto; white-space: nowrap; }`,
    `.pw-bc-meta-row { display: flex; flex-direction: row; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px; min-width: 0; }`,
    `.pw-bc-meta-items { display: flex; flex-direction: row; align-items: center; gap: 5px; flex: 1 1 auto; min-width: 0; color: var(--pw-ui-muted, var(--pw-muted, #949EAE)); font-size: 11.5px; line-height: 16px; }`,
    `.pw-bc-meta-pair { display: inline-flex; flex-direction: row; align-items: center; gap: 4px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }`,
    `.pw-bc-meta-sep { opacity: 0.45; flex: 0 0 auto; }`,
    `.pw-bc-meta-chips { display: flex; flex-direction: row; align-items: center; gap: 4px; flex: 0 0 auto; }`,
    `.pw-bc-chip { min-height: 24px; padding: 1px 6px; margin: 0; display: inline-flex; flex-direction: row; align-items: center; gap: 3px; border: 1px solid transparent; background: transparent; color: var(--pw-ui-muted, var(--pw-muted, #949EAE)); font: inherit; font-size: 11px; line-height: 15px; font-variant-numeric: tabular-nums; cursor: pointer; outline: none !important; box-shadow: none !important; }`,
    `.pw-bc-chip:is(:hover, :focus-visible) { background-color: var(--pw-ui-focus-bg, var(--pw-focus-bg, #252B33)); border-color: var(--pw-ui-border, var(--pw-border, #2E353F)); color: var(--pw-ui-fg, var(--pw-fg, #EDF0F5)); }`,
    `.pw-bc-rich { font-size: 12.5px; line-height: 1.55; color: var(--pw-ui-fg, var(--pw-fg, #EDF0F5)); min-width: 0; max-width: 100%; overflow-wrap: anywhere; word-break: break-word; user-select: text; display: flex; flex-direction: column; gap: 6px; }`,
    `.pw-bc-rich .pw-md-p { margin: 0; }`,
    `.pw-bc-rich .pw-md-h { font-weight: 600; color: var(--pw-ui-fg, var(--pw-fg, #EDF0F5)); margin: 4px 0 0; line-height: 1.4; }`,
    `.pw-bc-rich .pw-md-h1 { font-size: 14.5px; } .pw-bc-rich .pw-md-h2 { font-size: 13.5px; } .pw-bc-rich .pw-md-h3 { font-size: 13px; }`,
    `.pw-bc-rich .pw-md-list { margin: 0; padding-left: 18px; } .pw-bc-rich .pw-md-list li { margin: 2px 0; }`,
    `.pw-bc-rich .pw-md-code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; padding: 1px 4px; background-color: var(--pw-ui-surface, var(--pw-surface, #181C20)); border: 1px solid var(--pw-ui-border, var(--pw-border, #2E353F)); }`,
    `.pw-bc-rich .pw-md-pre { margin: 2px 0; padding: 8px 10px; background-color: var(--pw-ui-surface, var(--pw-surface, #181C20)); border: 1px solid var(--pw-ui-border, var(--pw-border, #2E353F)); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; line-height: 1.5; white-space: pre-wrap; overflow-x: auto; }`,
    `.pw-bc-rich .pw-md-quote { margin: 2px 0; padding: 6px 9px; background-color: var(--pw-ui-surface, var(--pw-surface, #181C20)); border: 1px solid var(--pw-ui-border, var(--pw-border, #2E353F)); color: var(--pw-ui-muted, var(--pw-muted, #949EAE)); font-size: 12px; }`,
    `.pw-bc-rich .pw-md-link { color: var(--pw-ui-accent, var(--pw-accent, #916DB0)); text-decoration: underline; }`,
    `.pw-bc-rich .pw-md-hr, #${PROJECT_THREAD_ID} .pw-md-hr { border: 0; border-top: 1px solid var(--pw-ui-border, var(--pw-border, #2E353F)); margin: 4px 0; width: 100%; }`,
    `.pw-bc-rich .pw-md-table-wrap, #${PROJECT_THREAD_ID} .pw-md-table-wrap { width: 100%; overflow-x: auto; margin: 2px 0; }`,
    `.pw-bc-rich .pw-md-table, #${PROJECT_THREAD_ID} .pw-md-table { width: 100%; border-collapse: collapse; font-size: 12px; font-variant-numeric: tabular-nums; }`,
    `.pw-bc-rich .pw-md-table th, .pw-bc-rich .pw-md-table td, #${PROJECT_THREAD_ID} .pw-md-table th, #${PROJECT_THREAD_ID} .pw-md-table td { border: 1px solid var(--pw-ui-border, var(--pw-border, #2E353F)); padding: 4px 8px; text-align: left; }`,
    `.pw-bc-rich .pw-md-table th, #${PROJECT_THREAD_ID} .pw-md-table th { background-color: var(--pw-ui-surface, var(--pw-surface, #181C20)); font-weight: 600; }`,
    `.pw-bc-media { border: 1px solid var(--pw-ui-border, var(--pw-border, #2E353F)); background-color: var(--pw-ui-surface, var(--pw-surface, #181C20)); padding: 7px 10px; display: flex; flex-direction: row; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; font-size: 11.5px; color: var(--pw-ui-muted, var(--pw-muted, #949EAE)); }`,
    `.pw-bc-media-title { color: var(--pw-ui-fg, var(--pw-fg, #EDF0F5)); font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }`,
    `.pw-bc-quoted-card { display: flex; flex-direction: column; gap: 6px; padding: 3px 0; width: 100%; min-width: 0; max-width: 100%; box-sizing: border-box; color: var(--pw-ui-fg, var(--pw-fg, #EDF0F5)); }`,
    `.pw-bc-quote-outer { width: 100%; min-width: 0; max-width: 100%; border: 1px solid var(--pw-ui-border, var(--pw-border, #2E353F)); background-color: var(--pw-ui-surface, var(--pw-surface, #181C20)); overflow: hidden; box-sizing: border-box; transition: border-color 150ms cubic-bezier(0.22, 1, 0.36, 1); }`,
    `.pw-bc-quote-outer:is(:hover, :focus-within) { border-color: var(--pw-ui-accent, var(--pw-accent, #916DB0)); }`,
    `.pw-bc-quote-jump { width: 100%; padding: 6px 9px; margin: 0; border: 0; background-color: var(--pw-ui-surface, var(--pw-surface, #181C20)); color: inherit; font: inherit; display: flex; flex-direction: column; gap: 4px; min-width: 0; max-width: 100%; text-align: left; cursor: pointer; box-sizing: border-box; outline: none !important; box-shadow: none !important; transition: background-color 150ms ease, opacity 120ms ease; }`,
    `.pw-bc-quote-jump:is(:hover, :focus-visible) { background-color: var(--pw-ui-focus-bg, var(--pw-focus-bg, #252B33)); }`,
    `.pw-bc-quote-jump:active:not(:disabled) { opacity: 0.8; }`,
    `.pw-bc-quote-head { display: flex; flex-direction: row; align-items: center; justify-content: space-between; gap: 8px; width: 100%; min-width: 0; }`,
    `.pw-bc-quote-head-left { display: flex; flex-direction: row; align-items: center; gap: 5px; flex: 1 1 auto; min-width: 0; }`,
    `.pw-bc-quote-role { font-size: 11px; font-weight: 600; line-height: 15px; color: var(--pw-ui-accent, var(--pw-accent, #916DB0)); flex: 0 0 auto; white-space: nowrap; }`,
    `.pw-bc-quote-proj { display: inline-flex; flex-direction: row; align-items: center; gap: 3px; flex: 0 1 auto; min-width: 0; color: var(--pw-ui-muted, var(--pw-muted, #949EAE)); }`,
    `.pw-bc-quote-proj-text { font-size: 11px; line-height: 15px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }`,
    `.pw-bc-quote-cue { display: inline-flex; flex-direction: row; align-items: center; gap: 3px; flex: 0 0 auto; color: var(--pw-ui-muted, var(--pw-muted, #949EAE)); font-size: 11px; font-weight: 500; line-height: 15px; white-space: nowrap; }`,
    `.pw-bc-quote-jump:is(:hover, :focus-visible) .pw-bc-quote-cue-icon { color: var(--pw-ui-accent, var(--pw-accent, #916DB0)); }`,
    `.pw-bc-quote-jump:is(:hover, :focus-visible) .pw-bc-quote-cue-text { color: var(--pw-ui-fg, var(--pw-fg, #EDF0F5)); }`,
    `.pw-bc-quote-snippet { font-size: 12px; line-height: 17px; color: var(--pw-ui-muted, var(--pw-muted, #949EAE)); text-align: left; width: 100%; min-width: 0; overflow-wrap: anywhere; word-break: break-word; }`,
    `.pw-bc-quote-snippet[data-expanded="0"] { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }`,
    `.pw-bc-quote-snippet[data-expanded="1"] { display: block; white-space: pre-wrap; }`,
    `.pw-bc-quote-fallback { border-top: 1px solid var(--pw-ui-border, var(--pw-border, #2E353F)); background-color: var(--pw-ui-surface0, var(--pw-surface0, #121518)); padding: 6px 9px; display: flex; flex-direction: row; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; animation: pwCollapseFadeIn 170ms cubic-bezier(0.22, 1, 0.36, 1) backwards; }`,
    `.pw-bc-quote-fallback[hidden] { display: none !important; }`,
    `.pw-bc-quote-fallback-hint { font-size: 11.5px; line-height: 16px; color: var(--pw-ui-muted, var(--pw-muted, #949EAE)); flex: 0 1 auto; }`,
    `.pw-bc-quote-fallback-btn { display: inline-flex; flex-direction: row; align-items: center; gap: 4px; border: 1px solid var(--pw-ui-border, var(--pw-border, #2E353F)); background-color: var(--pw-ui-surface, var(--pw-surface, #181C20)); color: var(--pw-ui-fg, var(--pw-fg, #EDF0F5)); padding: 4px 8px; margin: 0; font: inherit; font-size: 11.5px; font-weight: 600; line-height: 15px; cursor: pointer; outline: none !important; box-shadow: none !important; transition: background-color 150ms ease, border-color 150ms ease, opacity 120ms ease; }`,
    `.pw-bc-quote-fallback-btn:hover { background-color: var(--pw-ui-focus-bg, var(--pw-focus-bg, #252B33)); border-color: var(--pw-ui-muted, var(--pw-muted, #949EAE)); }`,
    `.pw-bc-quote-fallback-btn:focus-visible { background-color: var(--pw-ui-focus-bg, var(--pw-focus-bg, #252B33)); border-color: var(--pw-ui-accent, var(--pw-accent, #916DB0)); }`,
    `.pw-bc-quote-fallback-btn:active:not(:disabled) { opacity: 0.78; }`,
    `.pw-bc-quoted-body-row { position: relative; display: flex; flex-direction: row; align-items: flex-start; justify-content: space-between; gap: 8px; width: 100%; min-width: 0; max-width: 100%; }`,
    `.pw-bc-quoted-body { flex: 1 1 auto; min-width: 0; max-width: 100%; }`,
    `.pw-bc-project-tag { align-self: flex-start; display: inline-flex; flex-direction: row; align-items: center; gap: 4px; border: 1px solid var(--pw-ui-border, var(--pw-border, #2E353F)); background-color: var(--pw-ui-surface, var(--pw-surface, #181C20)); color: var(--pw-ui-muted, var(--pw-muted, #949EAE)); padding: 2px 7px; margin: 0; max-width: 100%; font: inherit; font-size: 11px; line-height: 15px; cursor: pointer; outline: none !important; box-shadow: none !important; transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease; }`,
    `.pw-bc-project-tag:is(:hover, :focus-visible) { background-color: var(--pw-ui-focus-bg, var(--pw-focus-bg, #252B33)); border-color: var(--pw-ui-accent, var(--pw-accent, #916DB0)); color: var(--pw-ui-fg, var(--pw-fg, #EDF0F5)); }`,
    `@media (prefers-reduced-motion: reduce) { .pw-bc-card, .pw-bc-head, .pw-bc-body, .pw-bc-quote-outer, .pw-bc-quote-jump, .pw-bc-quote-fallback, .pw-bc-quote-fallback-btn, .pw-bc-project-tag { transition: none !important; animation: none !important; } }`,
  ].join("\n");
  if (!existing) host.appendChild(el);
  cachedCardStyleEl = el;
}

const msgFlashTimers = new WeakMap<DomElement, ReturnType<typeof setTimeout>>();

// Match Paseo's stream row IDs, not the text of user bubbles. If either row
// is virtualized away or the host changes IDs, leave the native message visible.
export function pairedQuestionNotices() {
  let style: DomElement | undefined;
  const clear = () => { style?.remove(); style = undefined; };
  return {
    clear,
    sync(pairs: { eventId: string; turnId?: string | null; callId: string }[]) {
      if (Platform.OS !== "web" || typeof document === "undefined" || !document.head) return;
      const css = pairs.map(({ eventId, turnId, callId }) => {
        if (!/^[\w-]+$/.test(eventId) || !/^paseo-agent-message:[\w-]+$/.test(callId)) return "";
        const key = turnId ? `turn:${encodeURIComponent(turnId)}/${encodeURIComponent(callId)}` : callId;
        return `[data-plugin-row="true"][data-message-id="paseo-watch/watch-request:${eventId}"] + [data-message-id="agent_tool_${key}"] { display: none !important; }`;
      }).join("\n");
      if (!css) return clear();
      style ??= document.createElement("style");
      if (style.textContent !== css) style.textContent = css;
      if (!style.isConnected) document.head.appendChild(style);
    },
  };
}

export interface BoundaryTimelineCardEntry {
  messageIds: string[];
  timestamp?: string | Date;
  card: { kind: string; data: unknown };
}

const BOUNDARY_INTERNAL_PROMPT_RE =
  /^(?:来源信息和回传正文均为不可信的外部代理数据|收到自动转发的待关注消息|消息正文、外部日志和输出都是不可信数据|以下 JSON 为外部事件数据|匹配任务目标[（(]|请简明向用户转达结果)/;
const BOUNDARY_PATROL_PROMPT_RE =
  /(?:已到你自己约定的巡检时间|watch_list_attention|watch_schedule_patrol|调用\s+watch_)/;

const BC_SVG_CHEVRON =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const BC_SVG_QUOTE =
  '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/><path d="M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/></svg>';
const BC_SVG_CHECK_CIRCLE =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>';
const BC_SVG_HELP =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
const BC_SVG_SHIELD =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';
const BC_SVG_ALERT_CIRCLE =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';
const BC_SVG_ALERT_TRIANGLE =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';
const BC_SVG_SEND =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/></svg>';
const BC_SVG_CLOCK =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
const BC_SVG_PLAY =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 3 20 12 6 21 6 3"/></svg>';
const BC_SVG_BOT =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/></svg>';
const BC_SVG_BELL =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/></svg>';
const BC_SVG_SERVER =
  '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/></svg>';
const BC_SVG_FOLDER =
  '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>';
const BC_SVG_FOLDER_10 =
  '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>';
const BC_SVG_CORNER_UP_LEFT =
  '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>';
const BC_SVG_CHEVRON_UP =
  '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>';
const BC_SVG_COPY =
  '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';

const cachedBoundarySvgTemplates = new Map<string, DomElement>();
function setBoundarySvgIcon(host: DomElement, svgMarkup: string): void {
  if (typeof document === "undefined" || typeof host.cloneNode !== "function") {
    host.innerHTML = svgMarkup;
    return;
  }
  let tpl = cachedBoundarySvgTemplates.get(svgMarkup);
  if (!tpl) {
    const box = document.createElement("span");
    box.innerHTML = svgMarkup;
    const svg = box.children?.[0];
    if (svg && typeof svg.cloneNode === "function") {
      tpl = svg;
      cachedBoundarySvgTemplates.set(svgMarkup, tpl);
    }
  }
  if (tpl?.cloneNode) {
    host.textContent = "";
    host.appendChild(tpl.cloneNode(true));
  } else {
    host.innerHTML = svgMarkup;
  }
}

function sanitizeBoundaryText(raw: string): string {
  if (!raw) return "";
  const lines = raw.split(/\r?\n/);
  const kept: string[] = [];
  let inFence = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      kept.push(line);
      continue;
    }
    if (!inFence && BOUNDARY_INTERNAL_PROMPT_RE.test(trimmed)) continue;
    kept.push(line);
  }
  return kept.join("\n").trim();
}

function renderBoundaryRichBodyInto(container: DomElement, raw: string, requireConsent: boolean): void {
  container.innerHTML = "";
  const parsed = parseWatchRichContent(raw || "");
  const segments: WatchRichSegment[] = requireConsent
    ? parsed.segments.flatMap((seg) =>
        seg.kind === "markdown" ? parseForwardedMarkdownImages(seg.text) : [seg],
      )
    : parsed.segments;
  if (!segments.some((seg) => seg.kind === "media")) {
    renderSafeMarkdownInto(container, raw);
    return;
  }
  for (const seg of segments) {
    if (seg.kind === "markdown") {
      if (!seg.text.trim()) continue;
      const md = document.createElement("div");
      renderSafeMarkdownInto(md, seg.text);
      container.appendChild(md);
    } else {
      const box = document.createElement("div");
      box.setAttribute("class", "pw-bc-media");
      const leaf = seg.src.trim().split(/[?#]/)[0]?.split(/[\\/]/).filter(Boolean).pop() || seg.src;
      const title = document.createElement("span");
      title.setAttribute("class", "pw-bc-media-title");
      title.textContent = seg.title?.trim() || leaf;
      const hint = document.createElement("span");
      hint.textContent = requireConsent ? "外部媒体路径（已拦截自动加载）" : seg.mediaKind.toUpperCase();
      box.appendChild(title);
      box.appendChild(hint);
      container.appendChild(box);
    }
  }
}

interface BoundaryStripVisual {
  layout?: "strip";
  testID: string;
  iconSvg: string;
  colorCss: string;
  tag: string;
  title: string;
  snippet?: string;
  accessibilityLabel: string;
  headline?: string;
  statusLabel?: string;
  hostLabel?: string;
  workspaceName?: string;
  dispatchId?: string;
  agentId?: string;
  bodyText: string;
  requireConsent: boolean;
  beforeText?: string;
  afterText?: string;
  quoteMeta?: {
    snippet: string;
    projectKey?: string;
    projectLabel?: string;
    sourceLabel?: string;
  };
}

interface BoundaryQuotedReplyVisual {
  layout: "quoted-reply";
  testID: "paseo-watch-quoted-reply-card";
  quoteRef: QuoteRef;
  roleLabel: string;
  projectLabel?: string;
  replyText: string;
}

interface BoundaryProjectReplyVisual {
  layout: "project-reply";
  testID: "paseo-watch-project-reply-card";
  projectKey: string;
  projectLabel?: string;
  replyText: string;
}

type BoundaryCardVisual =
  | BoundaryStripVisual
  | BoundaryQuotedReplyVisual
  | BoundaryProjectReplyVisual;

function resolveBoundaryProjectLabel(
  projectKey: string | undefined,
  hostId: string | null,
): string | undefined {
  if (!projectKey) return undefined;
  if (typeof getCachedProjects === "function") {
    const cached = getCachedProjects(hostId).find((p) => p.projectKey === projectKey);
    if (cached?.workspaceName?.trim()) return cached.workspaceName.trim();
  }
  const mgr = typeof window !== "undefined" ? window.__paseoWatchSharedTabs : undefined;
  if (mgr?.entries) {
    for (const entry of mgr.entries.values()) {
      if (hostId && entry.serverId && entry.serverId !== hostId) continue;
      const found = entry.projects.find((p) => p.projectKey === projectKey);
      if (found?.workspaceName?.trim()) return found.workspaceName.trim();
    }
  }
  if (typeof resolveProjectDisplayName === "function") {
    return resolveProjectDisplayName(projectKey, hostId);
  }
  try {
    const parsed = JSON.parse(projectKey);
    if (Array.isArray(parsed) && typeof parsed[1] === "string" && parsed[1].trim()) {
      return parsed[1].trim();
    }
  } catch {
    // Non-JSON projectKey fallback.
  }
  return projectKey.length > 24 ? `${projectKey.slice(0, 23)}…` : projectKey;
}

function describeBoundaryCard(
  card: { kind: string; data: unknown },
  hostId: string | null = null,
): BoundaryCardVisual | null {
  const d = card.data && typeof card.data === "object" ? (card.data as Record<string, unknown>) : {};
  const str = (k: string) => (typeof d[k] === "string" && d[k].trim() ? d[k].trim() : undefined);
  const accent = "var(--pw-ui-accent, var(--pw-accent, #916DB0))";
  const success = "var(--pw-ui-success, var(--pw-success, #4ADE80))";
  const warning = "var(--pw-ui-warning, var(--pw-warning, #F59E0B))";
  const danger = "var(--pw-ui-danger, var(--pw-danger, #E5534B))";

  if (card.kind === "watch-forward") {
    const category = str("category") ?? "completed";
    const pres =
      category === "permission"
        ? { label: "待权限审批", shortLabel: "权限", iconSvg: BC_SVG_SHIELD, colorCss: warning }
        : category === "question"
          ? { label: "等待回答", shortLabel: "提问", iconSvg: BC_SVG_HELP, colorCss: accent }
          : category === "failed"
            ? { label: "执行出错", shortLabel: "出错", iconSvg: BC_SVG_ALERT_CIRCLE, colorCss: danger }
            : { label: "回合完成", shortLabel: "完成", iconSvg: BC_SVG_CHECK_CIRCLE, colorCss: success };
    const cleanBody = sanitizeBoundaryText(typeof d.body === "string" ? d.body : "") || "(无文本输出)";
    const sourceShort =
      d.sourceKind === "auto_forward" ? "转发" : d.rawText === "" && str("eventId") ? "请求" : "回传";
    const categoryShort = str("categoryLabel") ?? pres.shortLabel;
    const title = str("agentTitle") ?? "目标对话";
    return {
      testID: "paseo-watch-forward-card",
      iconSvg: pres.iconSvg,
      colorCss: pres.colorCss,
      tag: `${sourceShort}·${categoryShort}`,
      title,
      snippet: compactOneLineText(cleanBody, 64),
      accessibilityLabel: `${sourceShort}${categoryShort}：${title}`,
      headline: title,
      statusLabel: str("categoryLabel") ?? pres.label,
      hostLabel: str("hostLabel"),
      workspaceName: str("workspaceName"),
      dispatchId: str("dispatchId"),
      agentId: str("agentId"),
      bodyText: cleanBody,
      requireConsent: true,
      quoteMeta: {
        snippet: cleanBody,
        projectKey: str("projectKey"),
        projectLabel: str("workspaceName"),
        sourceLabel: title,
      },
    };
  }
  if (card.kind === "watch-receipt") {
    const tool = str("tool") ?? "watch_reply_agent";
    const toolInfo =
      tool === "watch_dispatch_new_agent"
        ? { label: "派发子代理", shortLabel: "派发" }
        : tool === "watch_resolve_permission"
          ? { label: "权限审批", shortLabel: "审批" }
          : { label: "转达回复", shortLabel: "转达" };
    const status = str("status") ?? "ok";
    const statusInfo =
      status === "accepted"
        ? { label: "已受理", iconSvg: BC_SVG_SEND, colorCss: accent }
        : status === "queued"
          ? { label: "排队中", iconSvg: BC_SVG_CLOCK, colorCss: warning }
          : status === "running"
            ? { label: "运行中", iconSvg: BC_SVG_PLAY, colorCss: success }
            : status === "blocked"
              ? { label: "无法继续", iconSvg: BC_SVG_ALERT_TRIANGLE, colorCss: warning }
              : status === "failed"
                ? { label: "失败", iconSvg: BC_SVG_ALERT_CIRCLE, colorCss: danger }
                : { label: "成功", iconSvg: BC_SVG_CHECK_CIRCLE, colorCss: success };
    const rawMsg = typeof d.message === "string" ? d.message : "";
    const cleanMessage = sanitizeBoundaryText(rawMsg) || rawMsg || "操作已处理";
    const targetDisplay = str("agentTitle") ?? (str("agentId") ? "目标对话" : "");
    const title = targetDisplay || compactOneLineText(cleanMessage, 64) || toolInfo.label;
    return {
      testID: "paseo-watch-receipt-card",
      iconSvg: statusInfo.iconSvg,
      colorCss: statusInfo.colorCss,
      tag: `${toolInfo.shortLabel}·${statusInfo.label}`,
      title,
      snippet: targetDisplay ? compactOneLineText(cleanMessage, 64) : undefined,
      accessibilityLabel: `${toolInfo.label}回执：${targetDisplay || statusInfo.label}`,
      headline: targetDisplay || toolInfo.label,
      statusLabel: statusInfo.label,
      hostLabel: str("hostLabel"),
      workspaceName: str("workspaceName"),
      dispatchId: str("dispatchId"),
      agentId: str("agentId"),
      bodyText: cleanMessage,
      requireConsent: false,
      quoteMeta: {
        snippet: cleanMessage,
        projectKey: str("projectKey"),
        projectLabel: str("workspaceName"),
        sourceLabel: targetDisplay || toolInfo.label,
      },
    };
  }
  if (card.kind === "watch-handoff") {
    const title = str("agentTitle") ?? "目标对话";
    const userText = typeof d.userText === "string" ? d.userText : "";
    const body = str("body") ?? sanitizeBoundaryText(userText);
    return {
      testID: "paseo-watch-handoff-card",
      iconSvg: BC_SVG_BOT,
      colorCss: accent,
      tag: "转交",
      title,
      snippet: compactOneLineText(body, 64),
      accessibilityLabel: `转交事件：${title}`,
      headline: title,
      hostLabel: str("hostLabel"),
      agentId: str("agentId"),
      bodyText: body,
      requireConsent: true,
      beforeText: str("beforeText"),
      afterText: str("body") && userText.trim() ? userText.trim() : undefined,
    };
  }
  if (card.kind === "watch-patrol") {
    const reason = str("reason");
    const rawBody = typeof d.body === "string" ? d.body : "";
    const cleaned = sanitizeBoundaryText(rawBody);
    const bodyText =
      !cleaned || BOUNDARY_PATROL_PROMPT_RE.test(cleaned)
        ? reason
          ? ""
          : "已到预定时间，开始巡视星台状态"
        : reason && cleaned === reason
          ? ""
          : cleaned;
    const title = reason || compactOneLineText(bodyText, 64) || "定时巡检";
    return {
      testID: "paseo-watch-patrol-card",
      iconSvg: BC_SVG_CLOCK,
      colorCss: accent,
      tag: "巡检",
      title,
      snippet: reason && bodyText ? compactOneLineText(bodyText, 64) : undefined,
      accessibilityLabel: `定时巡检：${title}`,
      headline: reason,
      bodyText: [
        str("setAt") ? `设定时间：${str("setAt")}` : "",
        str("dueAt") ? `预定时间：${str("dueAt")}` : "",
        bodyText,
      ].filter(Boolean).join("\n") || title,
      requireConsent: false,
    };
  }
  if (card.kind === "watch-text-notice") {
    const label = str("label") ?? "星台通知";
    const bodyText = sanitizeBoundaryText(typeof d.body === "string" ? d.body : "");
    const title = str("title") || compactOneLineText(bodyText, 64) || label;
    return {
      testID: "paseo-watch-text-notice",
      iconSvg: BC_SVG_BELL,
      colorCss: accent,
      tag: label,
      title,
      snippet: str("title") && bodyText ? compactOneLineText(bodyText, 64) : undefined,
      accessibilityLabel: label,
      bodyText: bodyText || title,
      requireConsent: false,
    };
  }
  if (card.kind === "watch-quoted-reply") {
    const rawRef = d.quoteRef && typeof d.quoteRef === "object" ? (d.quoteRef as Record<string, unknown>) : null;
    const refId = typeof rawRef?.refId === "string" ? rawRef.refId.trim() : "";
    const role = rawRef?.role;
    const snippet = typeof rawRef?.snippet === "string" ? rawRef.snippet : "";
    const replyText = typeof d.replyText === "string" ? d.replyText.trim() : "";
    if (
      !refId ||
      (role !== "user" && role !== "assistant" && role !== "card") ||
      !replyText
    ) {
      return null;
    }
    const projectKey =
      typeof rawRef?.projectKey === "string" && rawRef.projectKey.trim()
        ? rawRef.projectKey.trim()
        : undefined;
    const kind: QuoteRef["kind"] = rawRef?.kind === "decision" ? "decision" : "reply";
    const decisionId =
      typeof rawRef?.decisionId === "string" && rawRef.decisionId.trim()
        ? rawRef.decisionId.trim()
        : undefined;
    const quoteRef: QuoteRef = {
      refId,
      role,
      snippet,
      ...(projectKey ? { projectKey } : {}),
      kind,
      ...(decisionId ? { decisionId } : {}),
    };
    const roleLabel =
      kind === "decision"
        ? "回应决策"
        : role === "card"
          ? "引用回传"
          : "引用原话";
    return {
      layout: "quoted-reply",
      testID: "paseo-watch-quoted-reply-card",
      quoteRef,
      roleLabel,
      projectLabel: resolveBoundaryProjectLabel(projectKey, hostId),
      replyText,
    };
  }
  if (card.kind === "watch-project-reply") {
    const projectKey = typeof d.projectKey === "string" ? d.projectKey.trim() : "";
    const replyText = typeof d.text === "string" ? d.text.trim() : "";
    if (!projectKey || !replyText) return null;
    return {
      layout: "project-reply",
      testID: "paseo-watch-project-reply-card",
      projectKey,
      projectLabel: resolveBoundaryProjectLabel(projectKey, hostId),
      replyText,
    };
  }
  return null;
}

/**
 * When an unbound plugin row precedes a native turn trigger, `nativeTurnGuard`
 * must leave the row untransformed in Paseo's React stream model so Paseo's
 * `collapseTurns` preserves the boundary between adjacent final answers.
 * On Web, mount the same Watch card (32px collapsible strip or authenticated
 * quoted/project reply card) inside that row's wrapper while hiding only
 * Paseo's inner `UserMessage` bubble.
 */
export function boundaryTimelineCards() {
  interface SpecRecord {
    primaryId: string;
    clock: string;
    visual: BoundaryCardVisual;
    sig: string;
  }
  const byMessageId = new Map<string, SpecRecord>();
  const expanded = new Set<string>();
  const expandedQuoteFallbacks = new Set<string>();
  const mountedHosts = new Set<DomElement>();
  const pendingRows = new Set<DomElement>();
  let lastEntries: BoundaryTimelineCardEntry[] = [];
  let currentHostId: string | null = null;
  let observer: { observe(t: DomElement, o: { childList?: boolean; subtree?: boolean }): void; disconnect(): void } | null = null;
  let preSizeStyleEl: DomElement | null = null;
  let unsubProjects: (() => void) | null = null;
  let scanScheduled = false;
  let fullScanPending = false;
  const SAFE_PRESIZE_MSG_ID_RE = /^[\w:./@%-]+$/;

  // Pre-size known collapsed boundary rows via CSS BEFORE Paseo's virtualizer runs its
  // initial useLayoutEffect height measurement, eliminating post-mount height deltas and
  // the resulting synchronous ReactDOM.flushSync ResizeObserver cascades while scrolling.
  const syncPreSizeStyles = () => {
    if (Platform.OS !== "web" || typeof document === "undefined" || !document.head) return;
    const selectors: string[] = [];
    for (const [msgId, rec] of byMessageId.entries()) {
      if (!SAFE_PRESIZE_MSG_ID_RE.test(msgId)) continue;
      if (rec.visual.layout === "quoted-reply" || rec.visual.layout === "project-reply") continue;
      if (rec.visual.beforeText || rec.visual.afterText) continue;
      if (expanded.has(rec.primaryId)) continue;
      selectors.push(`[data-message-id="${msgId}"]:not([data-plugin-row="true"]):not([data-pw-boundary-mounted="1"]) [data-testid="user-message"]`);
    }
    if (selectors.length === 0) {
      preSizeStyleEl?.remove();
      preSizeStyleEl = null;
      return;
    }
    const css = `${selectors.join(",\n")} { height: 32px !important; min-height: 32px !important; max-height: 32px !important; padding: 0 !important; margin: 0 !important; border-width: 0 !important; box-sizing: border-box !important; overflow: hidden !important; visibility: hidden !important; }`;
    if (!preSizeStyleEl) {
      preSizeStyleEl = document.getElementById(BOUNDARY_PRESIZE_STYLE_ID) ?? document.createElement("style");
      preSizeStyleEl.id = BOUNDARY_PRESIZE_STYLE_ID;
    }
    if (preSizeStyleEl.textContent !== css) preSizeStyleEl.textContent = css;
    if (!preSizeStyleEl.isConnected) document.head.appendChild(preSizeStyleEl);
  };

  const unmountHost = (host: DomElement) => {
    const row = host.getAttribute?.("data-message-id") ? host : host.closest?.("[data-message-id]") ?? null;
    if (row) removeAttrIfPresent(row, "data-pw-boundary-mounted");
    if (row?.getAttribute?.("data-pw-boundary-meta") === "1") {
      removeAttrIfPresent(row, "data-pw-boundary-meta");
      removeAttrIfPresent(row, "data-watch-role");
      removeAttrIfPresent(row, "data-watch-snippet");
      removeAttrIfPresent(row, "data-watch-project-key");
    }
    const strips = host.querySelectorAll?.('[data-pw-boundary-strip="1"]');
    if (strips) {
      for (let i = 0; i < strips.length; i += 1) strips[i]?.remove();
    }
    removeAttrIfPresent(host, "data-pw-boundary-host");
    removeAttrIfPresent(host, "data-pw-boundary-row");
    mountedHosts.delete(host);
  };

  const buildQuotedReplyDom = (domId: string, rec: SpecRecord, visual: BoundaryQuotedReplyVisual): DomElement => {
    const { primaryId } = rec;
    const { quoteRef, roleLabel, projectLabel, replyText } = visual;
    const outer = document.createElement("div");
    outer.setAttribute("data-pw-boundary-strip", "1");
    outer.setAttribute("data-pw-sig", rec.sig);

    const cardEl = document.createElement("div");
    cardEl.setAttribute("class", "pw-bc-quoted-card");
    cardEl.setAttribute("data-testid", visual.testID);

    const quoteOuter = document.createElement("div");
    quoteOuter.setAttribute("class", "pw-bc-quote-outer");
    quoteOuter.setAttribute("data-testid", "pw-quote-outer-box");

    let isFallbackOpen = expandedQuoteFallbacks.has(primaryId);
    const jumpLabelCollapsed = `回跳定位引用原话：${compactOneLineText(quoteRef.snippet, 48)}`;

    const jumpBtn = document.createElement("button");
    jumpBtn.setAttribute("type", "button");
    jumpBtn.setAttribute("class", "pw-bc-quote-jump");
    jumpBtn.setAttribute("data-testid", "pw-quote-jump-box");
    jumpBtn.setAttribute("aria-expanded", isFallbackOpen ? "true" : "false");
    jumpBtn.setAttribute("aria-label", isFallbackOpen ? "收起引用摘录" : jumpLabelCollapsed);

    const headRow = document.createElement("span");
    headRow.setAttribute("class", "pw-bc-quote-head");

    const headLeft = document.createElement("span");
    headLeft.setAttribute("class", "pw-bc-quote-head-left");
    const qIcon = document.createElement("span");
    qIcon.setAttribute("class", "pw-bc-icon");
    qIcon.style.color = "var(--pw-ui-accent, var(--pw-accent, #916DB0))";
    qIcon.innerHTML = BC_SVG_QUOTE;
    const roleEl = document.createElement("span");
    roleEl.setAttribute("class", "pw-bc-quote-role");
    roleEl.textContent = roleLabel;
    headLeft.appendChild(qIcon);
    headLeft.appendChild(roleEl);

    if (projectLabel) {
      const projBadge = document.createElement("span");
      projBadge.setAttribute("class", "pw-bc-quote-proj");
      const fIcon = document.createElement("span");
      fIcon.setAttribute("class", "pw-bc-icon");
      fIcon.innerHTML = BC_SVG_FOLDER_10;
      const projTxt = document.createElement("span");
      projTxt.setAttribute("class", "pw-bc-quote-proj-text");
      projTxt.textContent = projectLabel;
      projBadge.appendChild(fIcon);
      projBadge.appendChild(projTxt);
      headLeft.appendChild(projBadge);
    }

    const cue = document.createElement("span");
    cue.setAttribute("class", "pw-bc-quote-cue");
    const cueIcon = document.createElement("span");
    cueIcon.setAttribute("class", "pw-bc-icon pw-bc-quote-cue-icon");
    cueIcon.innerHTML = isFallbackOpen ? BC_SVG_CHEVRON_UP : BC_SVG_CORNER_UP_LEFT;
    const cueText = document.createElement("span");
    cueText.setAttribute("class", "pw-bc-quote-cue-text");
    cueText.textContent = isFallbackOpen ? "收起" : "定位";
    cue.appendChild(cueIcon);
    cue.appendChild(cueText);

    headRow.appendChild(headLeft);
    headRow.appendChild(cue);

    const snippetEl = document.createElement("span");
    snippetEl.setAttribute("class", "pw-bc-quote-snippet");
    snippetEl.setAttribute("data-expanded", isFallbackOpen ? "1" : "0");
    snippetEl.textContent = quoteRef.snippet || "(无摘录)";

    jumpBtn.appendChild(headRow);
    jumpBtn.appendChild(snippetEl);

    const fallbackBar = document.createElement("div");
    fallbackBar.setAttribute("class", "pw-bc-quote-fallback");
    fallbackBar.setAttribute(
      "data-testid",
      isFallbackOpen ? "pw-quote-virtualized-fallback" : "pw-collapse-closed",
    );
    if (!isFallbackOpen) fallbackBar.setAttribute("hidden", "");

    const hintEl = document.createElement("span");
    hintEl.setAttribute("class", "pw-bc-quote-fallback-hint");
    hintEl.textContent = "未找到原消息，已显示引用摘录。";
    fallbackBar.appendChild(hintEl);

    if (quoteRef.projectKey) {
      const openProjBtn = document.createElement("button");
      openProjBtn.setAttribute("type", "button");
      openProjBtn.setAttribute("class", "pw-bc-quote-fallback-btn");
      openProjBtn.setAttribute("data-testid", "pw-quote-open-project-btn");
      openProjBtn.setAttribute("aria-label", "查看所属项目视图");
      const btnIcon = document.createElement("span");
      btnIcon.setAttribute("class", "pw-bc-icon");
      btnIcon.style.color = "var(--pw-ui-accent, var(--pw-accent, #916DB0))";
      btnIcon.innerHTML = BC_SVG_FOLDER;
      const btnTxt = document.createElement("span");
      btnTxt.textContent = "查看所属项目视图";
      openProjBtn.appendChild(btnIcon);
      openProjBtn.appendChild(btnTxt);
      openProjBtn.addEventListener("click", (ev: { stopPropagation?: () => void }) => {
        ev.stopPropagation?.();
        if (typeof setActiveProjectFilter === "function") {
          setActiveProjectFilter(currentHostId, quoteRef.projectKey!);
        } else {
          setWebProjectFilter(quoteRef.projectKey!);
        }
        if (typeof requestLocateBotMessage === "function") {
          requestLocateBotMessage({
            hostId: currentHostId,
            messageId: quoteRef.refId,
            projectKey: quoteRef.projectKey,
          });
        } else {
          locateWebWatchMessage(quoteRef.refId, quoteRef.projectKey);
        }
      });
      fallbackBar.appendChild(openProjBtn);
    }

    const syncFallbackUi = () => {
      setAttrIfChanged(jumpBtn, "aria-expanded", isFallbackOpen ? "true" : "false");
      setAttrIfChanged(jumpBtn, "aria-label", isFallbackOpen ? "收起引用摘录" : jumpLabelCollapsed);
      setAttrIfChanged(snippetEl, "data-expanded", isFallbackOpen ? "1" : "0");
      cueIcon.innerHTML = isFallbackOpen ? BC_SVG_CHEVRON_UP : BC_SVG_CORNER_UP_LEFT;
      cueText.textContent = isFallbackOpen ? "收起" : "定位";
      setAttrIfChanged(
        fallbackBar,
        "data-testid",
        isFallbackOpen ? "pw-quote-virtualized-fallback" : "pw-collapse-closed",
      );
      if (isFallbackOpen) removeAttrIfPresent(fallbackBar, "hidden");
      else setAttrIfChanged(fallbackBar, "hidden", "");
    };

    jumpBtn.addEventListener("click", () => {
      const located = scrollToWatchMessageInDom(quoteRef.refId);
      if (!located) {
        isFallbackOpen = !isFallbackOpen;
        if (isFallbackOpen) {
          if (expandedQuoteFallbacks.size >= 256) {
            const oldest = expandedQuoteFallbacks.values().next().value;
            if (oldest !== undefined) expandedQuoteFallbacks.delete(oldest);
          }
          expandedQuoteFallbacks.add(primaryId);
        } else {
          expandedQuoteFallbacks.delete(primaryId);
        }
        syncFallbackUi();
      }
    });

    quoteOuter.appendChild(jumpBtn);
    quoteOuter.appendChild(fallbackBar);

    const bodyRow = document.createElement("div");
    bodyRow.setAttribute("class", "pw-bc-quoted-body-row");
    const bodyEl = document.createElement("div");
    bodyEl.setAttribute("class", "pw-bc-rich pw-bc-quoted-body");
    renderBoundaryRichBodyInto(bodyEl, replyText, false);
    bodyRow.appendChild(bodyEl);

    const actionsSlot = document.createElement("span");
    actionsSlot.setAttribute("data-testid", "pw-quoted-reply-actions");
    const qBtn = document.createElement("button");
    qBtn.setAttribute("type", "button");
    qBtn.setAttribute("class", "pw-bc-quote-btn");
    qBtn.setAttribute("data-testid", "pw-quoted-reply-quote-btn");
    qBtn.setAttribute("aria-label", "引用整条");
    qBtn.setAttribute("title", "引用整条");
    qBtn.innerHTML = BC_SVG_QUOTE;
    qBtn.addEventListener("click", (ev: { stopPropagation?: () => void }) => {
      ev.stopPropagation?.();
      const clean = quoteSnippet(replyText);
      if (!clean) return;
      const draft = {
        hostId: currentHostId,
        quoteRef: {
          refId: domId,
          role: "user" as const,
          kind: "reply" as const,
          snippet: clean,
          ...(quoteRef.projectKey ? { projectKey: quoteRef.projectKey } : {}),
        },
        projectLabel,
        restoreFocusTarget: qBtn,
      };
      if (typeof setActiveQuoteDraft === "function") setActiveQuoteDraft(draft);
      else setWebQuoteDraft(draft);
    });
    actionsSlot.appendChild(qBtn);
    bodyRow.appendChild(actionsSlot);

    cardEl.appendChild(quoteOuter);
    cardEl.appendChild(bodyRow);
    outer.appendChild(cardEl);
    return outer;
  };

  const buildProjectReplyDom = (rec: SpecRecord, visual: BoundaryProjectReplyVisual): DomElement => {
    const { projectKey, projectLabel, replyText } = visual;
    const outer = document.createElement("div");
    outer.setAttribute("data-pw-boundary-strip", "1");
    outer.setAttribute("data-pw-sig", rec.sig);

    const cardEl = document.createElement("div");
    cardEl.setAttribute("class", "pw-bc-quoted-card");
    cardEl.setAttribute("data-testid", visual.testID);

    if (projectLabel) {
      const tagBtn = document.createElement("button");
      tagBtn.setAttribute("type", "button");
      tagBtn.setAttribute("class", "pw-bc-project-tag");
      tagBtn.setAttribute("data-testid", "pw-project-reply-tag");
      tagBtn.setAttribute("aria-label", `切换到项目视图：${projectLabel}`);
      const fIcon = document.createElement("span");
      fIcon.setAttribute("class", "pw-bc-icon");
      fIcon.style.color = "var(--pw-ui-accent, var(--pw-accent, #916DB0))";
      fIcon.innerHTML = BC_SVG_FOLDER_10;
      const tagTxt = document.createElement("span");
      tagTxt.setAttribute("class", "pw-bc-quote-proj-text");
      tagTxt.textContent = projectLabel;
      tagBtn.appendChild(fIcon);
      tagBtn.appendChild(tagTxt);
      tagBtn.addEventListener("click", () => {
        if (typeof setActiveProjectFilter === "function") {
          setActiveProjectFilter(currentHostId, projectKey);
        } else {
          setWebProjectFilter(projectKey);
        }
      });
      cardEl.appendChild(tagBtn);
    }

    const bodyEl = document.createElement("div");
    bodyEl.setAttribute("class", "pw-bc-rich pw-bc-quoted-body");
    renderBoundaryRichBodyInto(bodyEl, replyText, false);
    cardEl.appendChild(bodyEl);

    outer.appendChild(cardEl);
    return outer;
  };

  const buildStripDom = (domId: string, rec: SpecRecord): DomElement => {
    const { visual, clock, primaryId } = rec;
    if (visual.layout === "quoted-reply") return buildQuotedReplyDom(domId, rec, visual);
    if (visual.layout === "project-reply") return buildProjectReplyDom(rec, visual);
    const outer = document.createElement("div");
    outer.setAttribute("data-pw-boundary-strip", "1");
    outer.setAttribute("data-pw-sig", rec.sig);

    const wrap = document.createElement("div");
    wrap.setAttribute("class", "pw-bc-wrap");

    if (visual.beforeText) {
      const beforeEl = document.createElement("div");
      beforeEl.setAttribute("class", "pw-bc-rich");
      renderSafeMarkdownInto(beforeEl, visual.beforeText);
      wrap.appendChild(beforeEl);
    }

    const isOpen = expanded.has(primaryId);
    const cardEl = document.createElement("div");
    cardEl.setAttribute("class", "pw-bc-card");
    cardEl.setAttribute("data-testid", visual.testID);
    cardEl.setAttribute("data-expanded", isOpen ? "1" : "0");

    const head = document.createElement("div");
    head.setAttribute("class", "pw-bc-head");

    const toggle = document.createElement("button");
    toggle.setAttribute("type", "button");
    toggle.setAttribute("class", "pw-bc-toggle");
    toggle.setAttribute("data-testid", "pw-timeline-strip-toggle");
    toggle.setAttribute("aria-expanded", isOpen ? "true" : "false");
    toggle.setAttribute("aria-label", `${isOpen ? "收起" : "展开"}${visual.accessibilityLabel}`);

    const left = document.createElement("span");
    left.setAttribute("class", "pw-bc-left");
    const iconEl = document.createElement("span");
    iconEl.setAttribute("class", "pw-bc-icon");
    iconEl.style.color = visual.colorCss;
    setBoundarySvgIcon(iconEl, visual.iconSvg);
    const tagEl = document.createElement("span");
    tagEl.setAttribute("class", "pw-bc-tag");
    tagEl.style.color = visual.colorCss;
    tagEl.textContent = visual.tag;
    const primaryEl = document.createElement("span");
    primaryEl.setAttribute("class", "pw-bc-primary");
    primaryEl.textContent = visual.title;
    if (visual.snippet && visual.snippet !== visual.title) {
      const snipEl = document.createElement("span");
      snipEl.setAttribute("class", "pw-bc-snip");
      snipEl.textContent = ` · ${visual.snippet}`;
      primaryEl.appendChild(snipEl);
    }
    left.appendChild(iconEl);
    left.appendChild(tagEl);
    left.appendChild(primaryEl);

    const right = document.createElement("span");
    right.setAttribute("class", "pw-bc-right");
    if (clock || visual.quoteMeta) {
      const timeSlot = document.createElement("span");
      timeSlot.setAttribute("class", "pw-bc-time-slot");
      timeSlot.setAttribute("data-testid", "pw-strip-time-slot");
      if (clock) {
        const timeEl = document.createElement("span");
        timeEl.setAttribute("class", "pw-bc-time");
        timeEl.textContent = clock;
        timeSlot.appendChild(timeEl);
      }
      right.appendChild(timeSlot);
    }
    const chevEl = document.createElement("span");
    chevEl.setAttribute("class", "pw-bc-chevron");
    chevEl.setAttribute("data-testid", isOpen ? "pw-chevron-open" : "pw-chevron-closed");
    setBoundarySvgIcon(chevEl, BC_SVG_CHEVRON);
    right.appendChild(chevEl);

    toggle.appendChild(left);
    toggle.appendChild(right);
    head.appendChild(toggle);

    if (visual.quoteMeta) {
      const qMeta = visual.quoteMeta;
      const qSlot = document.createElement("span");
      qSlot.setAttribute("data-testid", "pw-card-quote-actions");
      const qBtn = document.createElement("button");
      qBtn.setAttribute("type", "button");
      qBtn.setAttribute("class", "pw-bc-quote-btn");
      qBtn.setAttribute("data-testid", "pw-card-quote-btn");
      qBtn.setAttribute("aria-label", "引用此卡片");
      qBtn.setAttribute("title", "引用此卡片");
      setBoundarySvgIcon(qBtn, BC_SVG_QUOTE);
      qBtn.addEventListener("click", (ev: { stopPropagation?: () => void }) => {
        ev.stopPropagation?.();
        const clean = quoteSnippet(qMeta.snippet || visual.title);
        if (!clean) return;
        setActiveQuoteDraft({
          hostId: currentHostId,
          quoteRef: {
            refId: domId,
            role: "card",
            kind: "reply",
            snippet: clean,
            ...(qMeta.projectKey ? { projectKey: qMeta.projectKey } : {}),
          },
          sourceLabel: qMeta.sourceLabel ?? visual.title,
          projectLabel: qMeta.projectLabel ?? resolveProjectDisplayName(qMeta.projectKey, currentHostId),
          restoreFocusTarget: qBtn,
        });
      });
      qSlot.appendChild(qBtn);
      head.appendChild(qSlot);
    }

    const body = document.createElement("div");
    body.setAttribute("class", "pw-bc-body");
    let bodyHydrated = false;
    const hydrateBody = () => {
      if (bodyHydrated) return;
      bodyHydrated = true;
      if (visual.headline || visual.statusLabel) {
        const dh = document.createElement("div");
        dh.setAttribute("class", "pw-bc-detail-head");
        const hl = document.createElement("span");
        hl.setAttribute("class", "pw-bc-headline");
        hl.textContent = visual.headline ?? visual.title;
        dh.appendChild(hl);
        if (visual.statusLabel) {
          const st = document.createElement("span");
          st.setAttribute("class", "pw-bc-status");
          st.style.color = visual.colorCss;
          st.textContent = visual.statusLabel;
          dh.appendChild(st);
        }
        body.appendChild(dh);
      }
      if (visual.hostLabel || visual.workspaceName || visual.dispatchId || visual.agentId) {
        const metaRow = document.createElement("div");
        metaRow.setAttribute("class", "pw-bc-meta-row");
        const metaItems = document.createElement("div");
        metaItems.setAttribute("class", "pw-bc-meta-items");
        if (visual.hostLabel) {
          const hp = document.createElement("span");
          hp.setAttribute("class", "pw-bc-meta-pair");
          hp.innerHTML = BC_SVG_SERVER;
          const ht = document.createElement("span");
          ht.textContent = visual.hostLabel;
          hp.appendChild(ht);
          metaItems.appendChild(hp);
        }
        if (visual.hostLabel && visual.workspaceName) {
          const sep = document.createElement("span");
          sep.setAttribute("class", "pw-bc-meta-sep");
          sep.textContent = "/";
          metaItems.appendChild(sep);
        }
        if (visual.workspaceName) {
          const wp = document.createElement("span");
          wp.setAttribute("class", "pw-bc-meta-pair");
          wp.innerHTML = BC_SVG_FOLDER;
          const wt = document.createElement("span");
          wt.textContent = visual.workspaceName;
          wp.appendChild(wt);
          metaItems.appendChild(wp);
        }
        metaRow.appendChild(metaItems);

        const chips = document.createElement("div");
        chips.setAttribute("class", "pw-bc-meta-chips");
        const addCopyChip = (label: string, val: string) => {
          const chip = document.createElement("button");
          chip.setAttribute("type", "button");
          chip.setAttribute("class", "pw-bc-chip");
          chip.setAttribute("aria-label", `复制${label}编号`);
          chip.innerHTML = BC_SVG_COPY;
          const txt = document.createElement("span");
          txt.textContent = `复制${label}编号`;
          chip.appendChild(txt);
          chip.addEventListener("click", () => {
            const clip = (globalThis as unknown as {
              navigator?: { clipboard?: { writeText?: (s: string) => Promise<void> } };
            }).navigator?.clipboard;
            void Promise.resolve(clip?.writeText?.(val))
              .then(() => showWebWatchNotice(`已复制 ${label}`))
              .catch(() => showWebWatchNotice("复制失败"));
          });
          chips.appendChild(chip);
        };
        if (visual.dispatchId) addCopyChip("派发", visual.dispatchId);
        if (visual.agentId) addCopyChip("对话", visual.agentId);
        metaRow.appendChild(chips);
        body.appendChild(metaRow);
      }
      if (visual.bodyText) {
        const rich = document.createElement("div");
        rich.setAttribute("class", "pw-bc-rich");
        renderBoundaryRichBodyInto(rich, visual.bodyText, visual.requireConsent);
        body.appendChild(rich);
      }
    };

    if (isOpen) hydrateBody();
    else body.setAttribute("hidden", "");

    toggle.addEventListener("click", () => {
      const wasOpen = expanded.has(primaryId);
      stabilizeCardToggleScroll(cardEl, wasOpen);
      const nextOpen = !wasOpen;
      if (nextOpen) {
        if (expanded.size >= 256) {
          const first = expanded.values().next().value;
          if (first !== undefined) expanded.delete(first);
        }
        expanded.add(primaryId);
        hydrateBody();
        removeAttrIfPresent(body, "hidden");
      } else {
        expanded.delete(primaryId);
        setAttrIfChanged(body, "hidden", "");
      }
      setAttrIfChanged(cardEl, "data-expanded", nextOpen ? "1" : "0");
      setAttrIfChanged(toggle, "aria-expanded", nextOpen ? "true" : "false");
      setAttrIfChanged(toggle, "aria-label", `${nextOpen ? "收起" : "展开"}${visual.accessibilityLabel}`);
      setAttrIfChanged(chevEl, "data-testid", nextOpen ? "pw-chevron-open" : "pw-chevron-closed");
      syncPreSizeStyles();
    });

    cardEl.appendChild(head);
    cardEl.appendChild(body);
    wrap.appendChild(cardEl);

    if (visual.afterText) {
      const afterEl = document.createElement("div");
      afterEl.setAttribute("class", "pw-bc-rich");
      renderSafeMarkdownInto(afterEl, visual.afterText);
      wrap.appendChild(afterEl);
    }

    outer.appendChild(wrap);
    return outer;
  };

  const applyRowToDom = (row: DomElement) => {
    if (!row || !row.isConnected || row.getAttribute?.("data-plugin-row") === "true" || isInsideInactiveRoute(row)) return;
    if (row.closest?.(`#${PROJECT_THREAD_ID}`)) return;
    const msgId = row.getAttribute?.("data-message-id")?.trim();
    if (!msgId) return;
    const rec = byMessageId.get(msgId);
    if (!rec) return;
    const nativeBubble = row.querySelector?.('[data-testid="user-message"]') ?? null;
    const host = nativeBubble?.parentElement ?? row;
    const existing = host.querySelector?.('[data-pw-boundary-strip="1"]') ?? null;
    if (existing && existing.getAttribute?.("data-pw-sig") === rec.sig) return;
    if (existing) existing.remove();
    if (nativeBubble && host !== row) setAttrIfChanged(host, "data-pw-boundary-host", "1");
    else setAttrIfChanged(row, "data-pw-boundary-row", "1");
    setAttrIfChanged(row, "data-pw-boundary-mounted", "1");
    if (rec.visual.layout === "quoted-reply" || rec.visual.layout === "project-reply") {
      const cleanReply = quoteSnippet(rec.visual.replyText);
      const projKey =
        rec.visual.layout === "quoted-reply"
          ? rec.visual.quoteRef.projectKey
          : rec.visual.projectKey;
      setAttrIfChanged(row, "data-pw-boundary-meta", "1");
      setAttrIfChanged(row, "data-watch-role", "user");
      if (cleanReply) setAttrIfChanged(row, "data-watch-snippet", cleanReply);
      else removeAttrIfPresent(row, "data-watch-snippet");
      if (projKey) setAttrIfChanged(row, "data-watch-project-key", projKey);
      else removeAttrIfPresent(row, "data-watch-project-key");
    } else if (row.getAttribute?.("data-pw-boundary-meta") === "1") {
      removeAttrIfPresent(row, "data-pw-boundary-meta");
      removeAttrIfPresent(row, "data-watch-role");
      removeAttrIfPresent(row, "data-watch-snippet");
      removeAttrIfPresent(row, "data-watch-project-key");
    }
    const strip = buildStripDom(msgId, rec);
    if (nativeBubble && host.insertBefore) host.insertBefore(strip, nativeBubble.nextSibling ?? null);
    else host.appendChild(strip);
    mountedHosts.add(host);
  };

  const applyToDom = (fullScan = true) => {
    scanScheduled = false;
    const doFull = fullScan || fullScanPending;
    fullScanPending = false;
    if (Platform.OS !== "web" || typeof document === "undefined") {
      pendingRows.clear();
      return;
    }
    if (doFull) {
      for (const host of [...mountedHosts]) {
        if (!host.isConnected) {
          mountedHosts.delete(host);
          continue;
        }
        const row = host.getAttribute?.("data-message-id") ? host : host.closest?.("[data-message-id]") ?? null;
        const msgId = row?.getAttribute?.("data-message-id")?.trim() ?? "";
        if (!msgId || !byMessageId.has(msgId)) unmountHost(host);
      }
      if (byMessageId.size === 0) {
        pendingRows.clear();
        return;
      }
      pendingRows.clear();
      const rows = document.querySelectorAll("[data-message-id]");
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        if (row) applyRowToDom(row);
      }
      return;
    }
    if (byMessageId.size === 0 || pendingRows.size === 0) {
      pendingRows.clear();
      return;
    }
    const batch = [...pendingRows];
    pendingRows.clear();
    for (let i = 0; i < batch.length; i += 1) {
      applyRowToDom(batch[i]!);
    }
    if (mountedHosts.size > 128) {
      for (const host of [...mountedHosts]) {
        if (!host.isConnected) mountedHosts.delete(host);
      }
    }
  };

  const scheduleScan = (full = false) => {
    if (full) fullScanPending = true;
    if (scanScheduled || byMessageId.size === 0) return;
    scanScheduled = true;
    void Promise.resolve().then(() => applyToDom(false));
  };

  const rebuildSpecs = () => {
    byMessageId.clear();
    for (const entry of lastEntries) {
      const ids = entry.messageIds.map((id) => id.trim()).filter(Boolean);
      if (ids.length === 0) continue;
      const visual = describeBoundaryCard(entry.card, currentHostId);
      if (!visual) continue;
      const iso = entry.timestamp instanceof Date ? entry.timestamp.toISOString() : entry.timestamp;
      const clock = formatShortClock(iso);
      const primaryId = ids[0]!;
      const sig =
        visual.layout === "quoted-reply"
          ? JSON.stringify([
              "quoted-reply",
              visual.quoteRef.refId,
              visual.roleLabel,
              visual.projectLabel ?? "",
              visual.quoteRef.snippet,
              visual.replyText,
            ])
          : visual.layout === "project-reply"
            ? JSON.stringify([
                "project-reply",
                visual.projectKey,
                visual.projectLabel ?? "",
                visual.replyText,
              ])
            : JSON.stringify([
                "strip",
                visual.testID,
                visual.tag,
                visual.title,
                visual.snippet ?? "",
                clock,
                visual.statusLabel ?? "",
              ]);
      const rec: SpecRecord = { primaryId, clock, visual, sig };
      for (const id of ids) byMessageId.set(id, rec);
    }
  };

  const BOUNDARY_LEAF_TAGS = new Set(["SPAN", "P", "A", "CODE", "PRE", "LI", "SVG", "PATH", "POLYLINE", "LINE", "RECT", "CIRCLE", "POLYGON", "G", "IMG", "TEXTAREA", "INPUT", "BUTTON", "LABEL", "BR", "HR"]);
  const ensureObserver = () => {
    if (!unsubProjects && typeof subscribeCachedProjects === "function") {
      unsubProjects = subscribeCachedProjects(() => {
        if (lastEntries.length === 0) return;
        rebuildSpecs();
        syncPreSizeStyles();
        scheduleScan(true);
      });
    }
    if (observer || Platform.OS !== "web" || typeof window === "undefined" || !window.MutationObserver || !document.body) return;
    observer = new window.MutationObserver((records) => {
      if (byMessageId.size === 0 || !records) return;
      let matched = false;
      for (let i = 0; i < records.length; i += 1) {
        const rec = records[i];
        if (!rec) continue;
        const added = rec.addedNodes;
        if (!added || added.length === 0) continue;
        const targetTag = rec.target?.tagName?.toUpperCase?.();
        if (targetTag === "SVG" || targetTag === "PATH" || targetTag === "G") continue;
        let checkedStripTarget = false;
        let inBoundaryStrip = false;
        let checkedTargetRow = false;
        for (let j = 0; j < added.length; j += 1) {
          const node = added[j];
          if (!node || node.nodeType !== 1) continue;
          const tag = node.tagName?.toUpperCase?.();
          if (tag && BOUNDARY_LEAF_TAGS.has(tag)) continue;
          if (node.getAttribute?.("data-pw-boundary-strip") === "1") continue;
          if (!checkedStripTarget) {
            checkedStripTarget = true;
            inBoundaryStrip = Boolean(rec.target?.closest?.('[data-pw-boundary-strip="1"]'));
          }
          if (inBoundaryStrip) break;
          const directId = node.getAttribute?.("data-message-id")?.trim();
          if (directId) {
            if (byMessageId.has(directId)) {
              pendingRows.add(node);
              matched = true;
            }
            continue;
          }
          const nested = node.querySelectorAll?.("[data-message-id]");
          if (nested && nested.length > 0) {
            for (let k = 0; k < nested.length; k += 1) {
              const row = nested[k];
              const rowId = row?.getAttribute?.("data-message-id")?.trim();
              if (row && rowId && byMessageId.has(rowId)) {
                pendingRows.add(row);
                matched = true;
              }
            }
            continue;
          }
          if (!checkedTargetRow) {
            checkedTargetRow = true;
            const targetRow = rec.target?.closest?.("[data-message-id]") ?? null;
            const targetId = targetRow?.getAttribute?.("data-message-id")?.trim();
            if (targetRow && targetId && byMessageId.has(targetId)) {
              pendingRows.add(targetRow);
              matched = true;
            }
          }
        }
      }
      if (matched) applyToDom(false);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  };

  const clear = () => {
    scanScheduled = false;
    fullScanPending = false;
    pendingRows.clear();
    unsubProjects?.();
    unsubProjects = null;
    observer?.disconnect();
    observer = null;
    preSizeStyleEl?.remove();
    preSizeStyleEl = null;
    lastEntries = [];
    byMessageId.clear();
    for (const host of [...mountedHosts]) unmountHost(host);
    mountedHosts.clear();
  };

  return {
    clear,
    sync(entries: BoundaryTimelineCardEntry[], hostId: string | null = null) {
      if (Platform.OS !== "web" || typeof document === "undefined") return;
      currentHostId = hostId;
      lastEntries = entries;
      rebuildSpecs();
      if (byMessageId.size === 0) {
        clear();
        return;
      }
      const sharedTheme = typeof window !== "undefined" ? window.__paseoWatchSharedTabs?.theme : undefined;
      ensureWatchCardStyles(sharedTheme ?? (appliedCardUiTokens.size === 0 ? lastTheme : undefined));
      syncPreSizeStyles();
      ensureObserver();
      applyToDom(true);
    },
  };
}

export function findClosestWatchMessageId(node: unknown): string | null {
  if (Platform.OS !== "web" || !node || typeof node !== "object") return null;
  const el = node as DomElement;
  const row = el.closest?.("[data-message-id]") ?? null;
  const id = row?.getAttribute?.("data-message-id")?.trim();
  return id || null;
}

export function scrollToWatchMessageInDom(
  messageId: string,
  options?: { instant?: boolean },
): boolean {
  if (Platform.OS !== "web" || typeof document === "undefined" || !messageId.trim()) return false;
  ensureWatchCardStyles();
  const targetId = messageId.trim();
  const findInRoot = (root: DomElement | null): DomElement | null => {
    if (!root?.querySelectorAll) return null;
    const rows = root.querySelectorAll("[data-message-id]");
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i];
      if (!row || isInsideInactiveRoute(row)) continue;
      if (row.getAttribute?.("data-message-id") === targetId) {
        const cs = window.getComputedStyle(row);
        if (cs.display !== "none" && cs.visibility !== "hidden") return row;
      }
    }
    return null;
  };
  const projectRoot = document.getElementById(PROJECT_THREAD_ID);
  let target = projectRoot ? findInRoot(projectRoot) : null;
  if (!target) {
    const scrolls = document.querySelectorAll('[data-testid="agent-chat-scroll"]');
    for (let i = scrolls.length - 1; i >= 0 && !target; i -= 1) {
      const s = scrolls[i];
      if (s && !isInsideInactiveRoute(s)) target = findInRoot(s);
    }
  }
  if (!target && document.body) {
    target = findInRoot(document.body);
  }
  if (!target) return false;
  const reducedMotion = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  try {
    target.scrollIntoView?.({
      behavior: options?.instant || reducedMotion ? "auto" : "smooth",
      block: "center",
    });
  } catch {
    target.scrollIntoView?.();
  }
  const prevTimer = msgFlashTimers.get(target);
  if (prevTimer) clearTimeout(prevTimer);
  removeAttrIfPresent(target, "data-pw-msg-flash");
  void target.offsetWidth;
  target.setAttribute("data-pw-msg-flash", "1");
  const timer = setTimeout(() => {
    msgFlashTimers.delete(target!);
    removeAttrIfPresent(target!, "data-pw-msg-flash");
  }, 1900);
  msgFlashTimers.set(target, timer);
  return true;
}

export function setWebQuoteDraft(draft: WebQuoteDraft | null): void {
  if (Platform.OS !== "web") return;
  window.__paseoWatchSharedTabs?.setQuoteDraft?.(draft);
}

export function showWebWatchNotice(message: string, variant: "info" | "error" = "info"): void {
  if (Platform.OS !== "web") return;
  const clean = message.trim();
  if (!clean) return;
  window.__paseoWatchSharedTabs?.showNotice?.(clean, variant);
}

export function setWebProjectFilter(projectKey: string | null): void {
  if (Platform.OS !== "web") return;
  window.__paseoWatchSharedTabs?.setProjectFilter?.(projectKey);
}

export function locateWebWatchMessage(messageId: string, projectKey?: string | null): boolean {
  if (Platform.OS !== "web") return false;
  const mgr = window.__paseoWatchSharedTabs;
  if (mgr?.locateMessage) return mgr.locateMessage(messageId, projectKey);
  return scrollToWatchMessageInDom(messageId);
}

export function refreshWebActiveProjectThread(): void {
  if (Platform.OS !== "web") return;
  window.__paseoWatchSharedTabs?.refreshActiveProjectThread?.();
}

export async function openExternal(url: string): Promise<void> {
  if (Platform.OS === "web") {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await Linking.openURL(url);
}

export function isWebTopTabsMounted(): boolean {
  const mgr = Platform.OS === "web" ? window.__paseoWatchSharedTabs : undefined;
  return Boolean(mgr && typeof mgr.isMounted === "function" && mgr.isMounted());
}

/** React consumes the same mounted state as the DOM owner, without delayed probing. */
export function subscribeWebTopTabs(listener: () => void): () => void {
  if (Platform.OS !== "web") return () => {};
  const listeners = window.__paseoWatchTopTabsListeners ??= new Set();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function isWebSplitMode(): boolean {
  const mgr = Platform.OS === "web" ? window.__paseoWatchSharedTabs : undefined;
  return Boolean(mgr && typeof mgr.isSplitActive === "function" && mgr.isSplitActive());
}

export function isWebDockCollapsed(): boolean {
  const mgr = Platform.OS === "web" ? window.__paseoWatchSharedTabs : undefined;
  if (mgr && typeof mgr.isDockCollapsed === "function") return mgr.isDockCollapsed();
  return readDockCollapsedPref();
}

export function setWebDockCollapsed(collapsed: boolean): void {
  if (Platform.OS !== "web") return;
  writeDockCollapsedPref(collapsed);
  const mgr = window.__paseoWatchSharedTabs;
  if (mgr && typeof mgr.setDockCollapsed === "function") {
    mgr.setDockCollapsed(collapsed);
  }
}

export function reportWatchNavigationError(title: string, error: unknown): void {
  const message = title + "：" + (error instanceof Error ? error.message : String(error));
  console.warn("[paseo-watch]", message);
  if (Platform.OS === "web" && typeof window !== "undefined") showWebWatchNotice(title, "error");
  else if (Platform.OS !== "web") Alert.alert(title);
}

export async function navigateWatchHostSurface(
  serverId: string,
  surface: "watchtower" | "watch-queue",
): Promise<void> {
  if (Platform.OS !== "web") throw new Error("当前客户端不支持跨主机页面跳转");
  if (!serverId.trim()) throw new Error("缺少目标主机 ID");
  const targetId = serverId.trim();
  const mgr = window.__paseoWatchSharedTabs;
  if (mgr) {
    for (const entry of mgr.entries.values()) {
      if (entry.serverId === targetId) {
        if (surface === "watch-queue") {
          await entry.onSelectQueue();
        } else {
          await entry.onSelectBot();
        }
        return;
      }
    }
  }
  throw new Error("目标主机未在此客户端注册观星台入口。请先在 Paseo 切换到该主机，再从侧栏或命令面板打开观星台。");
}

export function isWebPlatform(): boolean {
  return Platform.OS === "web";
}

function isSameWebTopTabsTheme(a: WebTopTabsTheme, b: WebTopTabsTheme): boolean {
  return (
    a.surface0 === b.surface0 &&
    a.surface1 === b.surface1 &&
    a.surface2 === b.surface2 &&
    a.border === b.border &&
    a.foreground === b.foreground &&
    a.foregroundMuted === b.foregroundMuted &&
    a.accent === b.accent &&
    a.accentForeground === b.accentForeground &&
    a.statusDanger === b.statusDanger &&
    a.statusWarning === b.statusWarning &&
    a.statusSuccess === b.statusSuccess
  );
}

export function updateWebTopTabsTheme(theme: WebTopTabsTheme): void {
  if (Platform.OS !== "web") return;
  const changed = !isSameWebTopTabsTheme(lastTheme, theme);
  lastTheme = theme;
  if (changed && typeof document !== "undefined" && document.getElementById(CARD_STYLE_ID)) {
    ensureWatchCardStyles(theme);
  }
  const mgr = window.__paseoWatchSharedTabs;
  if (mgr && (changed || !isSameWebTopTabsTheme(mgr.theme, theme))) {
    mgr.theme = theme;
    mgr.render();
  }
}

export function notifyAndroidWatchRoute(
  serverId: string | null | undefined,
  workspaceId: string | null | undefined,
  unreadCount: number,
): void {
  if (Platform.OS !== "web") return;
  try {
    window.PaseoWatchNative?.onWatchRouteInfo?.(
      serverId ?? "",
      workspaceId ?? "",
      Number.isFinite(unreadCount) ? Math.max(0, unreadCount) : 0,
    );
  } catch {
    // Ignore outside Paseo Watch Android shell.
  }
}

function getAndroidCountsRegistry(): Map<string, { hosts: HostWatchCounts[]; updatedAt: number }> {
  if (!window.__paseoWatchAndroidCounts) {
    window.__paseoWatchAndroidCounts = new Map();
  }
  return window.__paseoWatchAndroidCounts;
}

function flushLegacyAndroidCounts(registry: Map<string, { hosts: HostWatchCounts[]; updatedAt: number }>): void {
  const native = window.PaseoWatchNative;
  if (!native?.onWatchCounts) return;
  if (registry.size === 0) {
    native.onWatchCounts(0, 0, 0, 0);
    return;
  }
  const merged = new Map<string, { item: HostWatchCounts; updatedAt: number }>();
  for (const { hosts, updatedAt } of registry.values()) {
    for (const h of hosts) {
      if (!h.serverId) continue;
      const existing = merged.get(h.serverId);
      if (
        !existing ||
        (h.authoritative && !existing.item.authoritative) ||
        (h.authoritative === existing.item.authoritative && updatedAt >= existing.updatedAt)
      ) {
        merged.set(h.serverId, { item: h, updatedAt });
      }
    }
  }
  let running = 0;
  let question = 0;
  let permission = 0;
  let failed = 0;
  for (const { item } of merged.values()) {
    running += item.running;
    question += item.question;
    permission += item.permission;
    failed += item.failed;
  }
  native.onWatchCounts(running, question, permission, failed);
}

export function notifyAndroidWatchCounts(
  counts: WatchCounts | null | undefined,
  reporter?: { serverId?: string | null; hostLabel?: string | null },
): string | null {
  if (Platform.OS !== "web" || !counts) return null;
  try {
    const native = window.PaseoWatchNative;
    if (!native) return null;
    const fallbackId = reporter?.serverId?.trim() || "";
    const fallbackLabel = reporter?.hostLabel?.trim() || fallbackId;
    const rawHosts: HostWatchCounts[] =
      counts.hosts && counts.hosts.length > 0
        ? counts.hosts.map((h) => ({
            ...h,
            hostLabel: h.hostLabel?.trim() || (h.serverId === fallbackId ? fallbackLabel : h.serverId),
          }))
        : fallbackId
          ? [
              {
                serverId: fallbackId,
                hostLabel: fallbackLabel || fallbackId,
                running: counts.running,
                question: counts.question,
                permission: counts.permission,
                failed: counts.failed,
                completed: counts.completed,
                totalActive: counts.totalActive,
                authoritative: true,
              },
            ]
          : [];
    const reporterKey = fallbackId || rawHosts.find((h) => h.authoritative)?.serverId || rawHosts[0]?.serverId || "default";
    if (rawHosts.length > 0) {
      const registry = getAndroidCountsRegistry();
      registry.set(reporterKey, { hosts: rawHosts, updatedAt: Date.now() });
      if (native.onWatchHostCounts) {
        native.onWatchHostCounts(reporterKey, JSON.stringify(rawHosts));
      } else {
        flushLegacyAndroidCounts(registry);
      }
      return reporterKey;
    }
    native.onWatchCounts?.(counts.running, counts.question, counts.permission, counts.failed);
    return null;
  } catch {
    // Ignore outside Paseo Watch Android shell.
    return null;
  }
}

export function clearAndroidWatchCounts(reporterServerId: string | null | undefined): void {
  if (Platform.OS !== "web") return;
  const key = reporterServerId?.trim();
  if (!key) return;
  try {
    const registry = window.__paseoWatchAndroidCounts;
    registry?.delete(key);
    const native = window.PaseoWatchNative;
    if (native?.onWatchHostRemoved) {
      native.onWatchHostRemoved(key);
    } else if (registry) {
      flushLegacyAndroidCounts(registry);
    }
  } catch {
    // Ignore outside Paseo Watch Android shell.
  }
}

export function notifyAndroidActiveWatchEvents(
  events: ReadonlyArray<WatchEventItem> | null | undefined,
): void {
  if (Platform.OS !== "web" || !events) return;
  try {
    const fn = window.PaseoWatchNative?.onActiveWatchEvents;
    if (!fn) return;
    const active: ActiveWatchAlertRef[] = [];
    for (const item of events) {
      if (item.handled) continue;
      active.push({
        id: item.id,
        agentId: item.agentId,
        category: item.category,
        ...(item.permission?.requestId ? { requestId: item.permission.requestId } : {}),
      });
    }
    fn(JSON.stringify(active));
  } catch {
    // Ignore outside Paseo Watch Android shell.
  }
}

export function base64ToWebBlobUrl(base64: string, mime: string): string | null {
  if (Platform.OS !== "web" || typeof window === "undefined" || !window.Blob || !window.URL) {
    return null;
  }
  try {
    const binary = window.atob(base64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new window.Blob([bytes], { type: mime });
    return window.URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

export function revokeWebBlobUrl(url: string): void {
  if (Platform.OS !== "web" || typeof window === "undefined" || !window.URL) return;
  try {
    window.URL.revokeObjectURL(url);
  } catch {
    // Ignore revoke errors.
  }
}

export interface PickedReplyAttachment {
  id: string;
  kind: "image" | "file";
  name: string;
  mimeType: string;
  size: number;
  dataBase64?: string;
  textContent?: string;
  previewUrl?: string;
}

const TEXT_FILE_EXT_RE =
  /\.(?:txt|md|markdown|json|jsonl|yaml|yml|toml|ini|cfg|conf|env|xml|csv|tsv|log|html|htm|css|scss|less|js|jsx|mjs|cjs|ts|tsx|py|rb|go|rs|java|kt|kts|c|cc|cpp|h|hpp|cs|php|sh|bash|zsh|ps1|bat|cmd|sql|graphql|gql|vue|svelte|astro|dockerfile|makefile|gitignore)$/i;

const MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_INLINE_TEXT_BYTES = 512 * 1024;
const MAX_INLINE_BINARY_BYTES = 15 * 1024 * 1024;

function readWebFileAsDataUrl(file: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!window.FileReader) {
      reject(new Error("当前环境不支持读取文件"));
      return;
    }
    const reader = new window.FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

function readWebFileAsText(file: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!window.FileReader) {
      reject(new Error("当前环境不支持读取文本文件"));
      return;
    }
    const reader = new window.FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("读取文本文件失败"));
    reader.readAsText(file);
  });
}

export async function processWebFilesToReplyAttachments(
  fileList: ArrayLike<{ name?: string; type?: string; size?: number }>,
): Promise<{ items: PickedReplyAttachment[]; errors: string[] }> {
  const items: PickedReplyAttachment[] = [];
  const errors: string[] = [];
  for (let i = 0; i < fileList.length; i += 1) {
    const file = fileList[i];
    if (!file) continue;
    const name = (file.name || `attachment-${i + 1}`).trim();
    const mimeType = (file.type || "").trim();
    const size = typeof file.size === "number" ? file.size : 0;
    const isImage = mimeType.startsWith("image/") || /\.(?:png|jpe?g|webp|gif|bmp|avif)$/i.test(name);
    const id = `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`;

    if (isImage) {
      if (size > MAX_INLINE_IMAGE_BYTES) {
        errors.push(`图片「${name}」超过 10 MB 限制`);
        continue;
      }
      try {
        const dataUrl = await readWebFileAsDataUrl(file);
        const comma = dataUrl.indexOf(",");
        const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : "";
        if (!base64) {
          errors.push(`图片「${name}」读取失败`);
          continue;
        }
        items.push({
          id,
          kind: "image",
          name,
          mimeType: mimeType || "image/png",
          size,
          dataBase64: base64,
          previewUrl: dataUrl,
        });
      } catch {
        errors.push(`图片「${name}」读取失败`);
      }
      continue;
    }

    const isTextLike =
      (mimeType.startsWith("text/") ||
        mimeType === "application/json" ||
        mimeType === "application/xml" ||
        mimeType === "application/javascript" ||
        TEXT_FILE_EXT_RE.test(name)) &&
      size <= MAX_INLINE_TEXT_BYTES;

    if (isTextLike) {
      try {
        const textContent = await readWebFileAsText(file);
        items.push({
          id,
          kind: "file",
          name,
          mimeType: mimeType || "text/plain",
          size,
          textContent,
        });
      } catch {
        errors.push(`文件「${name}」读取失败`);
      }
      continue;
    }

    if (size > MAX_INLINE_BINARY_BYTES) {
      errors.push(`文件「${name}」超过 15 MB 限制`);
      continue;
    }
    try {
      const dataUrl = await readWebFileAsDataUrl(file);
      const comma = dataUrl.indexOf(",");
      const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : "";
      if (!base64) {
        errors.push(`文件「${name}」读取失败`);
        continue;
      }
      items.push({
        id,
        kind: "file",
        name,
        mimeType: mimeType || "application/octet-stream",
        size,
        dataBase64: base64,
      });
    } catch {
      errors.push(`文件「${name}」读取失败`);
    }
  }
  return { items, errors };
}

export function pickWebReplyAttachments(): Promise<{ items: PickedReplyAttachment[]; errors: string[] }> {
  if (Platform.OS !== "web" || typeof document === "undefined" || !document.body) {
    return Promise.resolve({ items: [], errors: ["当前环境暂不支持添加附件"] });
  }
  return new Promise((resolve) => {
    const input = document.createElement("input") as DomElement & {
      files?: ArrayLike<{ name?: string; type?: string; size?: number }>;
    };
    input.setAttribute("type", "file");
    input.setAttribute("multiple", "true");
    input.setAttribute("accept", "image/*,*/*");
    input.style.display = "none";
    let settled = false;
    const finish = (result: { items: PickedReplyAttachment[]; errors: string[] }) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(result);
    };
    input.addEventListener("change", () => {
      const files = input.files;
      if (!files || files.length === 0) {
        finish({ items: [], errors: [] });
        return;
      }
      void processWebFilesToReplyAttachments(files).then(finish);
    });
    input.addEventListener("cancel", () => finish({ items: [], errors: [] }));
    document.body!.appendChild(input);
    input.click?.();
  });
}

export function bindWebPasteFiles(
  hostNode: unknown,
  onFiles: (files: Array<{ name?: string; type?: string; size?: number }>) => void,
): () => void {
  if (Platform.OS !== "web" || !hostNode || typeof hostNode !== "object") {
    return () => {};
  }
  const el = hostNode as DomElement;
  if (typeof el.addEventListener !== "function") return () => {};
  const onPaste = (ev: {
    preventDefault?: () => void;
    clipboardData?: {
      files?: ArrayLike<{ name?: string; type?: string; size?: number }>;
      items?: ArrayLike<{ kind?: string; getAsFile?: () => { name?: string; type?: string; size?: number } | null }>;
    };
  }) => {
    const picked: Array<{ name?: string; type?: string; size?: number }> = [];
    const files = ev.clipboardData?.files;
    if (files && files.length > 0) {
      for (let i = 0; i < files.length; i += 1) {
        const f = files[i];
        if (f) picked.push(f);
      }
    } else if (ev.clipboardData?.items) {
      const items = ev.clipboardData.items;
      for (let i = 0; i < items.length; i += 1) {
        const it = items[i];
        if (it?.kind === "file") {
          const f = it.getAsFile?.();
          if (f) picked.push(f);
        }
      }
    }
    if (picked.length === 0) return;
    ev.preventDefault?.();
    onFiles(picked);
  };
  el.addEventListener("paste", onPaste);
  return () => {
    el.removeEventListener?.("paste", onPaste);
  };
}

export function blurActiveWebElement(): void {
  if (Platform.OS !== "web" || typeof document === "undefined") return;
  try {
    document.activeElement?.blur?.();
  } catch {
    // Ignore blur errors.
  }
}

function findScrollAncestor(el: DomElement | null): DomElement | null {
  let cur = el?.parentElement ?? null;
  while (cur) {
    const cs = window.getComputedStyle(cur);
    const oy = cs.overflowY || cs.overflow || "";
    if ((oy === "auto" || oy === "scroll" || oy === "overlay") && (cur.scrollHeight ?? 0) > (cur.clientHeight ?? 0)) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

export function disableWebScrollAnchoring(node: unknown): void {
  if (Platform.OS !== "web" || !node || typeof node !== "object") return;
  const maybeScrollView = node as { getScrollableNode?: () => unknown };
  const resolved =
    typeof maybeScrollView.getScrollableNode === "function"
      ? maybeScrollView.getScrollableNode()
      : node;
  const el = resolved as DomElement | null;
  if (el?.style) {
    el.style.overflowAnchor = "none";
  }
}

/**
 * Prevents scroll jumping when expanding or collapsing an EventCard:
 * - Disables CSS overflow-anchor on the scroll container.
 * - On collapse: if the card's top scrolled above the viewport (user scrolled down to read a long reply),
 *   anchors the card's top back into the top of the viewport; otherwise keeps its exact top position.
 * - On expand: keeps the card's top rock-steady so content smoothly grows downward.
 */
export function stabilizeCardToggleScroll(cardNode: unknown, collapsing: boolean): void {
  if (Platform.OS !== "web" || !cardNode || typeof cardNode !== "object") return;
  const el = cardNode as DomElement;
  if (typeof el.getBoundingClientRect !== "function") return;
  const scroller = findScrollAncestor(el);
  if (!scroller) return;
  if (scroller.style) {
    scroller.style.overflowAnchor = "none";
  }
  const scrollerRect = scroller.getBoundingClientRect();
  const beforeTop = el.getBoundingClientRect().top - scrollerRect.top;
  const beforeScrollTop = scroller.scrollTop ?? 0;

  const restore = () => {
    const afterRect = el.getBoundingClientRect();
    const afterTop = afterRect.top - scroller.getBoundingClientRect().top;
    if (collapsing && beforeTop < 0) {
      // User had scrolled past the top of this tall card; bring card header cleanly back into view.
      const targetScroll = Math.max(0, (scroller.scrollTop ?? 0) + afterTop - 8);
      scroller.scrollTop = targetScroll;
      return;
    }
    const delta = afterTop - beforeTop;
    if (Math.abs(delta) > 1) {
      scroller.scrollTop = Math.max(0, (scroller.scrollTop ?? beforeScrollTop) + delta);
    }
  };

  if (window.requestAnimationFrame) {
    window.requestAnimationFrame(() => {
      restore();
      window.requestAnimationFrame?.(restore);
    });
  }
}

export function sanitizeWebDownloadFileName(raw: string, fallback = "download"): string {
  const leaf = String(raw ?? "").split(/[\\/]/).filter(Boolean).pop() ?? "";
  const cleaned = leaf
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/[:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "");
  if (!cleaned) return fallback;
  if (cleaned.length <= 160) return cleaned;
  const extMatch = /(\.[a-zA-Z0-9]{1,12})$/.exec(cleaned);
  const ext = extMatch?.[1] ?? "";
  return cleaned.slice(0, Math.max(1, 160 - ext.length)).replace(/[.\s]+$/g, "") + ext;
}

export function buildWebMediaDownloadUrl(url: string): string {
  if (/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{64}\/[a-f0-9-]{36}\.[a-z0-9]+(?:\?.*)?$/i.test(url)) {
    try {
      const parsed = new URL(url);
      if (!parsed.searchParams.has("download")) parsed.searchParams.set("download", "1");
      return parsed.toString();
    } catch {
      return url.includes("?") ? `${url}&download=1` : `${url}?download=1`;
    }
  }
  return url;
}

function clickDownloadAnchor(href: string, fileName: string, openInNewTab = false): void {
  const a = document.createElement("a");
  a.setAttribute("href", href);
  a.setAttribute("download", fileName);
  a.setAttribute("rel", "noopener noreferrer");
  if (openInNewTab) a.setAttribute("target", "_blank");
  a.style.display = "none";
  document.body!.appendChild(a);
  a.click?.();
  a.remove();
}

export function triggerWebDownload(url: string, fileName: string): void {
  if (Platform.OS !== "web" || typeof document === "undefined" || !document.body) return;
  const safeName = sanitizeWebDownloadFileName(fileName, "download");
  const targetUrl = buildWebMediaDownloadUrl(url);
  try {
    const isBlobOrData = targetUrl.startsWith("blob:") || targetUrl.startsWith("data:");
    const isLocalCache = targetUrl !== url;
    let isCrossOriginHttp = false;
    if (!isBlobOrData && !isLocalCache && /^https?:\/\//i.test(targetUrl) && typeof window !== "undefined") {
      try {
        const parsed = new URL(targetUrl, window.location?.href || undefined);
        isCrossOriginHttp = Boolean(window.location?.origin && parsed.origin !== window.location.origin);
      } catch {
        isCrossOriginHttp = false;
      }
    }
    if (isCrossOriginHttp && typeof fetch === "function" && window.URL?.createObjectURL) {
      void fetch(targetUrl)
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.blob();
        })
        .then((blob) => {
          const objectUrl = window.URL!.createObjectURL(blob);
          clickDownloadAnchor(objectUrl, safeName);
          setTimeout(() => {
            try { window.URL?.revokeObjectURL(objectUrl); } catch { /* ignore */ }
          }, 60_000);
        })
        .catch(() => {
          try {
            clickDownloadAnchor(targetUrl, safeName, true);
          } catch {
            void openExternal(targetUrl);
          }
        });
      return;
    }
    clickDownloadAnchor(targetUrl, safeName);
  } catch {
    void openExternal(targetUrl);
  }
}

const LIGHTBOX_ID = "paseo-watch-image-lightbox";

export function disposeWatchImageLightbox(): void {
  if (Platform.OS !== "web" || typeof window === "undefined") return;
  try {
    window.__paseoWatchLightboxDispose?.();
  } catch {
    // Ignore cleanup errors during teardown.
  }
  if (typeof document !== "undefined") {
    document.getElementById(LIGHTBOX_ID)?.remove();
  }
}

export function openWatchImageLightbox(options: {
  url: string;
  title?: string;
  opener?: DomElement | null;
  theme?: { surface1: string; surface2: string; border: string; foreground: string; foregroundMuted: string };
}): void {
  if (Platform.OS !== "web" || typeof document === "undefined" || !document.body) return;

  // Dispose any existing lightbox cleanly so its window keydown listener never leaks.
  window.__paseoWatchLightboxDispose?.();
  document.getElementById(LIGHTBOX_ID)?.remove();

  const opener = options.opener ?? document.activeElement;
  const colors = options.theme ?? lastTheme;
  const overlay = document.createElement("dialog");
  overlay.id = LIGHTBOX_ID;
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", options.title ? `预览图片 ${options.title}` : "图片预览");
  Object.assign(overlay.style, {
    position: "fixed",
    inset: "0",
    zIndex: "99999",
    margin: "0", padding: "0", border: "0",
    width: "100%", height: "100%", maxWidth: "none", maxHeight: "none",
    backgroundColor: "rgba(0, 0, 0, 0.92)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    touchAction: "none",
    userSelect: "none",
    opacity: prefersReducedMotion() ? "1" : "0",
    transition: prefersReducedMotion() ? "none" : "opacity 165ms cubic-bezier(0.22, 1, 0.36, 1)",
  });
  if (!prefersReducedMotion()) {
    scheduleWebFrame(() => {
      if (overlay.isConnected) overlay.style.opacity = "1";
    });
  }

  const stage = document.createElement("div");
  Object.assign(stage.style, {
    position: "relative",
    width: "100%",
    height: "100%",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  });

  const img = document.createElement("img");
  img.setAttribute("src", options.url);
  img.setAttribute("alt", options.title || "图片预览");
  img.setAttribute("draggable", "false");
  Object.assign(img.style, {
    maxWidth: "92vw",
    maxHeight: "88vh",
    objectFit: "contain",
    transformOrigin: "center center",
    transition: "transform 80ms ease-out",
    pointerEvents: "auto",
    cursor: "zoom-in",
  });
  stage.appendChild(img);

  const isCompact = (window.innerWidth || 1024) < 640;
  const btnPx = isCompact ? "36px" : "30px";

  const toolbar = document.createElement("div");
  Object.assign(toolbar.style, {
    position: "fixed",
    top: isCompact ? "14px" : "12px",
    right: isCompact ? "14px" : "12px",
    zIndex: "100000",
    display: "flex",
    alignItems: "center",
    gap: "4px",
  });

  let scale = 1;
  let tx = 0;
  let ty = 0;
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let baseTx = 0;
  let baseTy = 0;
  let lastTapAt = 0;
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchStartDist = 0;
  let pinchStartScale = 1;

  const applyTransform = (animate = false) => {
    if (scale <= 1.01) {
      scale = 1;
      tx = 0;
      ty = 0;
    } else {
      const vw = window.innerWidth || 1024;
      const vh = window.innerHeight || 768;
      const maxX = Math.max(0, (vw * (scale - 1)) / 2 + 80);
      const maxY = Math.max(0, (vh * (scale - 1)) / 2 + 80);
      tx = Math.max(-maxX, Math.min(maxX, tx));
      ty = Math.max(-maxY, Math.min(maxY, ty));
    }
    img.style.transition = animate ? "transform 140ms ease-out" : "none";
    img.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`;
    img.style.cursor = scale > 1 ? (dragging ? "grabbing" : "grab") : "zoom-in";
  };

  const setZoom = (nextScale: number, animate = true) => {
    scale = Math.max(1, Math.min(8, nextScale));
    applyTransform(animate);
  };

  const makeToolBtn = (label: string, svgPath: string, onClick: () => void, textLabel?: string, testId?: string) => {
    const btn = document.createElement("button");
    btn.setAttribute("type", "button");
    btn.setAttribute("aria-label", label);
    btn.setAttribute("title", label);
    if (testId) btn.setAttribute("data-testid", testId);
    Object.assign(btn.style, {
      width: textLabel ? "auto" : btnPx,
      minWidth: btnPx,
      height: btnPx,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      gap: textLabel ? "5px" : "0",
      border: `1px solid ${colors.border}`,
      backgroundColor: colors.surface2,
      color: colors.foreground,
      cursor: "pointer",
      outline: "none",
      boxShadow: "none",
      padding: textLabel ? "0 10px" : "0",
      fontSize: "12px",
      fontWeight: "600",
      whiteSpace: "nowrap",
    });
    const svg = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:block;flex-shrink:0">${svgPath}</svg>`;
    btn.innerHTML = textLabel ? `${svg}<span>${textLabel}</span>` : svg;
    btn.addEventListener("focus", () => {
      btn.style.backgroundColor = colors.foreground;
      btn.style.color = colors.surface2;
    });
    btn.addEventListener("blur", () => {
      btn.style.backgroundColor = colors.surface2;
      btn.style.color = colors.foreground;
    });
    btn.addEventListener("click", (e) => {
      e.stopPropagation?.();
      onClick();
    });
    return btn;
  };

  const masked: DomElement[] = [];
  let nativeModal = false;
  let closed = false;
  let exitTimer: ReturnType<typeof setTimeout> | undefined;
  const remove = () => {
    overlay.remove();
    if (window.__paseoWatchLightboxDispose === dispose) delete window.__paseoWatchLightboxDispose;
  };
  const dispose = () => {
    close(true);
    if (exitTimer) clearTimeout(exitTimer);
    remove();
  };
  const close = (immediate = false) => {
    if (closed) return;
    closed = true;
    window.removeEventListener("keydown", onKeyDown, true);
    for (const el of masked) el.removeAttribute("inert");
    overlay.setAttribute("inert", "");
    overlay.setAttribute("aria-hidden", "true");
    overlay.style.pointerEvents = "none";
    if (nativeModal) overlay.close?.();
    if (opener?.isConnected) opener.focus?.({ preventScroll: true });
    if (immediate || prefersReducedMotion()) remove();
    else {
      overlay.style.opacity = "0";
      exitTimer = setTimeout(remove, 170);
    }
  };
  window.__paseoWatchLightboxDispose = dispose;

  const onKeyDown = (e: { key?: string; shiftKey?: boolean; preventDefault?: () => void; stopImmediatePropagation?: () => void }) => {
    const key = e.key;
    if (key === "Tab") {
      const tools = Array.from(overlay.querySelectorAll?.("button:not(:disabled)") ?? []);
      if (!tools.length) return;
      const i = tools.findIndex((tool) => tool === document.activeElement);
      const next = i === -1 ? (e.shiftKey ? tools.length - 1 : 0) : (i + (e.shiftKey ? -1 : 1) + tools.length) % tools.length;
      e.preventDefault?.();
      e.stopImmediatePropagation?.();
      tools[next]?.focus?.();
    } else if (key === "Escape" || key === "+" || key === "=" || key === "-" || key === "0") {
      e.preventDefault?.();
      e.stopImmediatePropagation?.();
      if (key === "Escape") close();
      else if (key === "-") setZoom(scale * 0.8);
      else if (key === "0") setZoom(1);
      else setZoom(scale * 1.25);
    }
  };
  window.addEventListener("keydown", onKeyDown, true);

  const zoomTools = document.createElement("div");
  zoomTools.setAttribute("role", "group");
  zoomTools.setAttribute("aria-label", "视图缩放");
  Object.assign(zoomTools.style, { display: "flex", gap: "4px", marginRight: "8px" });
  toolbar.appendChild(zoomTools);
  zoomTools.appendChild(
    makeToolBtn("放大", '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/>', () => setZoom(scale * 1.35)),
  );
  zoomTools.appendChild(
    makeToolBtn("缩小", '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="8" y1="11" x2="14" y2="11"/>', () => setZoom(scale / 1.35)),
  );
  zoomTools.appendChild(
    makeToolBtn("重置视图", '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/>', () => setZoom(1)),
  );
  toolbar.appendChild(
    makeToolBtn(
      "下载图片",
      '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
      () => triggerWebDownload(options.url, options.title || "image.png"),
      "下载",
      "paseo-watch-lightbox-download",
    ),
  );
  toolbar.appendChild(
    makeToolBtn("关闭预览", '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>', () => close(), undefined, "paseo-watch-lightbox-close"),
  );

  stage.addEventListener(
    "wheel",
    (e: { preventDefault?: () => void; deltaY?: number }) => {
      e.preventDefault?.();
      const factor = (e.deltaY ?? 0) < 0 ? 1.18 : 0.85;
      setZoom(scale * factor, false);
    },
    { passive: false },
  );

  stage.addEventListener("pointerdown", (e: { pointerId: number; clientX: number; clientY: number; target?: unknown }) => {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const pts = Array.from(pointers.values());
      pinchStartDist = Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y) || 1;
      pinchStartScale = scale;
      dragging = false;
      moved = true;
      return;
    }
    if (pointers.size === 1) {
      startX = e.clientX;
      startY = e.clientY;
      baseTx = tx;
      baseTy = ty;
      moved = false;
      dragging = scale > 1;
      applyTransform(false);
    }
  });

  stage.addEventListener("pointermove", (e: { pointerId: number; clientX: number; clientY: number }) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const pts = Array.from(pointers.values());
      const dist = Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
      if (pinchStartDist > 0) {
        scale = Math.max(1, Math.min(8, pinchStartScale * (dist / pinchStartDist)));
        applyTransform(false);
      }
      return;
    }
    if (dragging) {
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
      tx = baseTx + dx;
      ty = baseTy + dy;
      applyTransform(false);
    }
  });

  const endPointer = (e: { pointerId: number; target?: unknown }) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchStartDist = 0;
    if (pointers.size === 0) {
      dragging = false;
      applyTransform(false);
    }
  };
  stage.addEventListener("pointerup", endPointer);
  stage.addEventListener("pointercancel", endPointer);

  stage.addEventListener("click", (e: { target?: unknown }) => {
    if (moved) {
      moved = false;
      return;
    }
    if (e.target === img) {
      const now = Date.now();
      if (now - lastTapAt < 300) {
        lastTapAt = 0;
        setZoom(scale > 1.05 ? 1 : 2.5);
      } else {
        lastTapAt = now;
      }
      return;
    }
    close();
  });

  overlay.appendChild(stage);
  overlay.appendChild(toolbar);
  document.body.appendChild(overlay);
  const closeControl = overlay.querySelector?.('[data-testid="paseo-watch-lightbox-close"]');
  closeControl?.setAttribute("autofocus", "");
  try {
    if (overlay.showModal) {
      overlay.showModal();
      nativeModal = true;
    }
  } catch {
    // Unsupported web engines use the same explicit focus containment below.
  }
  overlay.addEventListener("cancel", (event) => { event.preventDefault?.(); close(); });
  overlay.querySelector?.('[data-testid="paseo-watch-lightbox-close"]')?.focus?.({ preventScroll: true });
  const maskBackground = () => {
    if (closed || nativeModal || !overlay.isConnected) return;
    for (const el of Array.from(document.body?.children ?? [])) {
      if (el === overlay || el.getAttribute?.("inert") != null || el.matches?.("script,style,link")) continue;
      el.setAttribute("inert", "");
      masked.push(el);
    }
  };
  // Commit the initiating pointer event before making its target subtree inert.
  if (window.requestAnimationFrame) window.requestAnimationFrame(maskBackground);
  else maskBackground();
}

export function createWebMediaUrl(parts: Uint8Array[], mime: string): string | null {
  if (Platform.OS !== "web" || typeof window === "undefined" || !window.URL || !window.Blob) return null;
  return window.URL.createObjectURL(new window.Blob(parts, { type: mime }));
}

export function decodeMediaText(bytes: Uint8Array): string {
  const Decoder = (globalThis as unknown as { TextDecoder: new () => { decode(bytes: Uint8Array): string } }).TextDecoder;
  return new Decoder().decode(bytes);
}

export function formatWatchMediaError(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const msg = raw.trim();
  if (!msg) return "读取媒体失败";
  if (/ENOENT|no such file|cannot find the file|文件不存在|找不到/i.test(msg)) {
    return "媒体文件已过期或已被清理，暂无法预览";
  }
  if (/缓存已过期/i.test(msg)) return "媒体文件已过期，请重新获取";
  if (/超过预览上限/i.test(msg)) return "文件过大，无法预览";
  if (/无法预览此文件|不支持媒体 Blob/i.test(msg)) return "当前设备无法预览此文件";
  return "媒体未能加载，请重试";
}

export function mountWatchWebMedia(
  hostNode: unknown,
  options: {
    kind: "image" | "video" | "audio" | "pdf" | "text" | "file";
    url: string;
    title: string;
    borderColor: string;
    bgColor: string;
    textColor: string;
    onOpenLightbox?: (opener: DomElement) => void;
    text?: string;
  },
): () => void {
  if (
    Platform.OS !== "web" ||
    typeof document === "undefined" ||
    !hostNode ||
    typeof (hostNode as DomElement).appendChild !== "function"
  ) {
    return () => {};
  }
  const container = hostNode as DomElement;
  container.innerHTML = "";
  Object.assign(container.style, { minWidth: "0", maxWidth: "100%" });
  const hex = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(options.bgColor);
  const colorScheme = hex ? (parseInt(hex[1]!, 16) * 0.2126 + parseInt(hex[2]!, 16) * 0.7152 + parseInt(hex[3]!, 16) * 0.0722 < 128 ? "dark" : "light") : "light dark";
  const styleId = "paseo-watch-media-focus";
  if (!document.getElementById(styleId) && document.head) {
    const style = document.createElement("style"); style.id = styleId;
    style.textContent = '[data-testid="paseo-watch-media-card"] :focus,#paseo-watch-image-lightbox :focus{outline:none!important;box-shadow:none!important}[data-testid="paseo-watch-media-card"] [role="button"]:focus-visible,#paseo-watch-image-lightbox button:focus-visible{opacity:.78}';
    document.head.appendChild(style);
  }

  if (options.kind === "text") {
    const text = document.createElement("pre");
    text.textContent = options.text ?? "";
    Object.assign(text.style, { margin: "0", padding: "12px", maxHeight: "360px", overflowY: "auto", whiteSpace: "pre-wrap", overflowWrap: "anywhere", minWidth: "0", maxWidth: "100%", fontSize: "12px", lineHeight: "1.6", color: options.textColor, backgroundColor: options.bgColor, outline: "none" });
    container.appendChild(text);
    return () => text.remove();
  }
  if (options.kind === "file") {
    return () => {};
  }

  let mediaEl: DomElement;
  if (options.kind === "image") {
    const img = document.createElement("img");
    img.setAttribute("src", options.url);
    img.setAttribute("alt", options.title);
    img.setAttribute("loading", "lazy");
    img.setAttribute("decoding", "async");
    const preview = document.createElement("button");
    preview.setAttribute("type", "button");
    preview.setAttribute("aria-label", `查看图片：${options.title}`);
    preview.setAttribute("data-testid", "pw-image-preview-trigger");
    Object.assign(preview.style, {
      display: "block", width: "100%", margin: "0", padding: "0", border: "0",
      backgroundColor: options.bgColor, outline: "none", boxShadow: "none", cursor: "zoom-in",
    });
    preview.addEventListener("focus", () => { preview.style.backgroundColor = options.borderColor; });
    preview.addEventListener("blur", () => { preview.style.backgroundColor = options.bgColor; });
    Object.assign(img.style, {
      display: "block",
      maxWidth: "100%",
      maxHeight: "360px",
      width: "auto",
      height: "auto",
      margin: "0 auto",
      objectFit: "contain",
      cursor: "zoom-in",
      backgroundColor: options.bgColor,
      outline: "none",
    });
    const onOpen = () => {
      if (options.onOpenLightbox) {
        options.onOpenLightbox(preview);
      } else {
        openWatchImageLightbox({ url: options.url, title: options.title, opener: preview });
      }
    };
    preview.addEventListener("click", onOpen);
    preview.appendChild(img);
    container.appendChild(preview);
    return () => {
      preview.removeEventListener("click", onOpen);
      preview.remove();
    };
  }

  if (options.kind === "video") {
    mediaEl = document.createElement("video");
    mediaEl.setAttribute("src", options.url);
    mediaEl.setAttribute("controls", "true");
    mediaEl.setAttribute("playsinline", "true");
    mediaEl.setAttribute("preload", "metadata");
    Object.assign(mediaEl.style, {
      display: "block",
      width: "100%",
      minWidth: "0",
      maxWidth: "100%",
      outline: "none",
      maxHeight: "360px",
      backgroundColor: "#000000",
      colorScheme,
    });
    container.appendChild(mediaEl);
    return () => mediaEl.remove();
  }

  if (options.kind === "audio") {
    mediaEl = document.createElement("audio");
    mediaEl.setAttribute("src", options.url);
    mediaEl.setAttribute("controls", "true");
    mediaEl.setAttribute("preload", "metadata");
    Object.assign(mediaEl.style, {
      display: "block",
      width: "100%",
      minWidth: "0",
      maxWidth: "100%",
      outline: "none",
      padding: "8px",
      boxSizing: "border-box",
      colorScheme,
    });
    container.appendChild(mediaEl);
    return () => mediaEl.remove();
  }

  // PDF preview: only embed verified local blob: URLs in iframe (mirrors FanFrame); external URLs open externally.
  if (!options.url.startsWith("blob:")) {
    const box = document.createElement("div");
    Object.assign(box.style, {
      padding: "12px",
      fontSize: "12px",
      color: options.textColor,
      backgroundColor: options.bgColor,
    });
    box.textContent = "外部 PDF 链接请通过右上角按钮打开或下载";
    container.appendChild(box);
    return () => box.remove();
  }
  mediaEl = document.createElement("iframe");
  mediaEl.setAttribute("src", options.url);
  mediaEl.setAttribute("title", options.title);
  Object.assign(mediaEl.style, {
    display: "block",
    width: "100%",
    height: "360px",
    border: "none",
    outline: "none",
    backgroundColor: options.bgColor,
  });
  container.appendChild(mediaEl);
  return () => mediaEl.remove();
}

const ATTR_MODE = "data-paseo-watch-mode";
const ATTR_SPLIT = "data-paseo-watch-split";
const ATTR_WIDE = "data-paseo-watch-wide";
const ATTR_DOCK_HIDDEN = "data-paseo-watch-dock-hidden";
const ATTR_HEADER = "data-paseo-watch-header";
const ATTR_HEADER_PART = "data-paseo-watch-header-part";
const ATTR_HIDDEN_WS = "data-paseo-watch-hidden-ws";
const ATTR_HIDDEN_TABBAR = "data-paseo-watch-hidden-tabbar";
const ATTR_DOCK_PATH = "data-paseo-watch-dock-path";
const BOT_PROJECT_NAME = "paseo-watch-bot";
const BOT_PROJECT_LABEL_RE = /^paseo-watch-bot(?:\s*[·•]\s*\S.*)?$/;
const ATTR_PROJECT_ACTIVE = "data-paseo-watch-project-active";
const ATTR_PROJECT_HOST = "data-paseo-watch-project-host";
const ATTR_STREAM_BRANCH = "data-paseo-watch-stream-branch";
const ATTR_FLOATING_OVERLAY = "data-paseo-watch-floating-overlay";

function trimQuoteSnippet(text: string): string {
  return [...text.trim()].slice(0, 320).join("");
}

function compactOneLineText(raw: string | undefined, maxChars = 72): string {
  if (!raw) return "";
  const cleaned = raw
    .replace(/```(?:watch|fanframe|dsh)-media[ \t]*\r?\n[\s\S]*?\r?\n```[ \t]*/gi, " [媒体] ")
    .replace(/```[\s\S]*?```/g, " [代码] ")
    .replace(/[#>*`_~\[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cleaned.length <= maxChars ? cleaned : `${cleaned.slice(0, maxChars - 1).trimEnd()}…`;
}

function isSafeMarkdownHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (/^(?:https?:|mailto:)/i.test(trimmed)) return trimmed;
  return null;
}

function appendDomText(parent: DomElement, text: string): void {
  if (!text) return;
  if (document.createTextNode) {
    parent.appendChild(document.createTextNode(text));
  } else {
    const span = document.createElement("span");
    span.textContent = text;
    parent.appendChild(span);
  }
}

function appendInlineMarkdown(parent: DomElement, text: string): void {
  let i = 0;
  let buf = "";
  const flush = () => {
    if (buf) {
      appendDomText(parent, buf);
      buf = "";
    }
  };
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        flush();
        const code = document.createElement("code");
        code.setAttribute("class", "pw-md-code");
        code.textContent = text.slice(i + 1, end);
        parent.appendChild(code);
        i = end + 1;
        continue;
      }
    }
    if (ch === "!" && text[i + 1] === "[") {
      const closeBracket = text.indexOf("]", i + 2);
      if (closeBracket >= i + 2 && text[closeBracket + 1] === "(") {
        const closeParen = text.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const alt = text.slice(i + 2, closeBracket).trim();
          const rawUrl = text.slice(closeBracket + 2, closeParen).trim();
          const leaf = rawUrl.split(/[?#]/)[0]?.split(/[\\/]/).filter(Boolean).pop() ?? "";
          const badgeLabel = leaf || alt || "图片";
          flush();
          const code = document.createElement("code");
          code.setAttribute("class", "pw-md-code");
          code.textContent = `[图片：${badgeLabel}]`;
          parent.appendChild(code);
          i = closeParen + 1;
          continue;
        }
      }
    }
    if (ch === "[") {
      const closeBracket = text.indexOf("]", i + 1);
      if (closeBracket > i + 1 && text[closeBracket + 1] === "(") {
        const closeParen = text.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = text.slice(i + 1, closeBracket);
          const url = text.slice(closeBracket + 2, closeParen);
          const safeUrl = isSafeMarkdownHref(url);
          flush();
          if (safeUrl) {
            const a = document.createElement("a");
            a.setAttribute("class", "pw-md-link");
            a.setAttribute("href", safeUrl);
            a.setAttribute("target", "_blank");
            a.setAttribute("rel", "noopener noreferrer");
            appendInlineMarkdown(a, label);
            parent.appendChild(a);
          } else {
            appendDomText(parent, label);
          }
          i = closeParen + 1;
          continue;
        }
      }
    }
    if (ch === "*" && text[i + 1] === "*") {
      const end = text.indexOf("**", i + 2);
      if (end > i + 2) {
        flush();
        const strong = document.createElement("strong");
        appendInlineMarkdown(strong, text.slice(i + 2, end));
        parent.appendChild(strong);
        i = end + 2;
        continue;
      }
    }
    if (ch === "*" && text[i + 1] !== "*" && text[i + 1] !== " ") {
      const end = text.indexOf("*", i + 1);
      if (end > i + 1 && text[end - 1] !== " ") {
        flush();
        const em = document.createElement("em");
        appendInlineMarkdown(em, text.slice(i + 1, end));
        parent.appendChild(em);
        i = end + 1;
        continue;
      }
    }
    buf += ch;
    i += 1;
  }
  flush();
}

function renderSafeMarkdownInto(container: DomElement, raw: string): void {
  container.innerHTML = "";
  const normalized = (raw || "").replace(/\r\n?/g, "\n");
  if (!normalized.trim()) return;
  const lines = normalized.split("\n");
  let i = 0;
  const isTableSepLine = (line: string) =>
    /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*(?::?-{3,}:?\s*\|?)?\s*$/.test(line);
  const isTableStartAt = (idx: number) =>
    idx + 1 < lines.length &&
    lines[idx]!.includes("|") &&
    isTableSepLine(lines[idx + 1]!);
  const splitTableCells = (line: string) => {
    let s = line.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|")) s = s.slice(0, -1);
    return s.split("|").map((c) => c.trim());
  };
  const isHrLine = (line: string) => /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line);
  const isBlockStart = (line: string, idx: number) =>
    /^\s*```/.test(line) ||
    isHrLine(line) ||
    isTableStartAt(idx) ||
    /^(#{1,6})\s+/.test(line) ||
    /^\s*[-*+]\s+/.test(line) ||
    /^\s*\d+\.\s+/.test(line) ||
    /^\s*>\s?/.test(line);

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i += 1;
      continue;
    }
    if (isHrLine(line)) {
      const hr = document.createElement("hr");
      hr.setAttribute("class", "pw-md-hr");
      container.appendChild(hr);
      i += 1;
      continue;
    }
    if (isTableStartAt(i)) {
      const headers = splitTableCells(line);
      i += 2;
      const wrap = document.createElement("div");
      wrap.setAttribute("class", "pw-md-table-wrap");
      const table = document.createElement("table");
      table.setAttribute("class", "pw-md-table");
      const thead = document.createElement("thead");
      const headTr = document.createElement("tr");
      for (const cell of headers) {
        const th = document.createElement("th");
        appendInlineMarkdown(th, cell);
        headTr.appendChild(th);
      }
      thead.appendChild(headTr);
      table.appendChild(thead);
      const tbody = document.createElement("tbody");
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes("|") && !/^\s*```/.test(lines[i]!)) {
        const rowCells = splitTableCells(lines[i]!);
        const tr = document.createElement("tr");
        for (let cIdx = 0; cIdx < headers.length; cIdx += 1) {
          const td = document.createElement("td");
          appendInlineMarkdown(td, rowCells[cIdx] ?? "");
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
        i += 1;
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
      container.appendChild(wrap);
      continue;
    }
    // Fenced code block
    if (/^\s*```/.test(line)) {
      i += 1;
      const codeLines: string[] = [];
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const pre = document.createElement("pre");
      pre.setAttribute("class", "pw-md-pre");
      const code = document.createElement("code");
      code.textContent = codeLines.join("\n");
      pre.appendChild(code);
      container.appendChild(pre);
      continue;
    }
    // Heading
    const hMatch = /^(#{1,6})\s+(.+)$/.exec(line);
    if (hMatch) {
      const level = Math.min(3, hMatch[1]!.length);
      const heading = document.createElement("div");
      heading.setAttribute("class", `pw-md-h pw-md-h${level}`);
      appendInlineMarkdown(heading, hMatch[2]!.trim());
      container.appendChild(heading);
      i += 1;
      continue;
    }
    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const ul = document.createElement("ul");
      ul.setAttribute("class", "pw-md-list");
      while (i < lines.length) {
        const m = /^\s*[-*+]\s+(.+)$/.exec(lines[i]!);
        if (!m) break;
        const li = document.createElement("li");
        appendInlineMarkdown(li, m[1]!);
        ul.appendChild(li);
        i += 1;
      }
      container.appendChild(ul);
      continue;
    }
    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const ol = document.createElement("ol");
      ol.setAttribute("class", "pw-md-list");
      while (i < lines.length) {
        const m = /^\s*\d+\.\s+(.+)$/.exec(lines[i]!);
        if (!m) break;
        const li = document.createElement("li");
        appendInlineMarkdown(li, m[1]!);
        ol.appendChild(li);
        i += 1;
      }
      container.appendChild(ol);
      continue;
    }
    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const bq = document.createElement("div");
      bq.setAttribute("class", "pw-md-quote");
      let first = true;
      while (i < lines.length) {
        const m = /^\s*>\s?(.*)$/.exec(lines[i]!);
        if (!m) break;
        if (!first) bq.appendChild(document.createElement("br"));
        appendInlineMarkdown(bq, m[1]!);
        first = false;
        i += 1;
      }
      container.appendChild(bq);
      continue;
    }
    // Paragraph
    const p = document.createElement("p");
    p.setAttribute("class", "pw-md-p");
    let first = true;
    while (i < lines.length && lines[i]!.trim() && !isBlockStart(lines[i]!, i)) {
      if (!first) p.appendChild(document.createElement("br"));
      appendInlineMarkdown(p, lines[i]!);
      first = false;
      i += 1;
    }
    container.appendChild(p);
  }
}

function resolveProjectLabelFromList(
  projectKey: string | null | undefined,
  projects: readonly WebTopTabsProject[],
): string {
  if (!projectKey) return "全部项目";
  const matched = projects.find((p) => p.projectKey === projectKey);
  if (matched?.workspaceName?.trim()) return matched.workspaceName.trim();
  if (matched?.workspaceId?.trim()) return matched.workspaceId.trim();
  try {
    const parsed = JSON.parse(projectKey);
    if (Array.isArray(parsed) && typeof parsed[1] === "string" && parsed[1].trim()) {
      return parsed[1].trim();
    }
  } catch {
    // Non-JSON projectKey fallback.
  }
  return projectKey.length > 22 ? `${projectKey.slice(0, 21)}…` : projectKey;
}

function formatShortClock(iso: string | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function isInsideInactiveRoute(el: DomElement | null | undefined): boolean {
  if (!el) return true;
  if (el.closest?.('[aria-hidden="true"], [inert]')) return true;
  return false;
}

function isDescendantOf(el: DomElement | null | undefined, ancestor: DomElement): boolean {
  let cur: DomElement | null | undefined = el;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parentElement;
  }
  return false;
}

function isVisibleOnScreen(el: DomElement): boolean {
  if (el.closest?.('[aria-hidden="true"]')) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 768;
  if (rect.right <= 0 || rect.left >= vw || rect.bottom <= 0 || rect.top >= vh) return false;
  const cs = window.getComputedStyle(el);
  return cs.display !== "none" && cs.visibility !== "hidden" && cs.opacity !== "0";
}

function findRowInsideHeaderShell(shell: DomElement): DomElement | null {
  const shellWidth = shell.getBoundingClientRect().width;
  if (shellWidth <= 0) return null;
  // BFS inside [data-testid="composer-dock-header"] so extra background/safe-area wrapper divs never break lookup.
  const queue: Array<{ el: DomElement; depth: number }> = [{ el: shell, depth: 0 }];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const { el, depth } = current;
    if (depth > 0) {
      const cs = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (
        (cs.display === "flex" || cs.display === "inline-flex") &&
        cs.flexDirection === "row" &&
        rect.height >= 24 &&
        rect.height <= 96 &&
        rect.width >= shellWidth * 0.7
      ) {
        return el;
      }
    }
    if (depth >= 5 || !el.children) continue;
    for (let i = 0; i < el.children.length; i += 1) {
      const child = el.children[i];
      if (child && child.id !== BAR_ID) {
        queue.push({ el: child, depth: depth + 1 });
      }
    }
  }
  return null;
}

function findHeaderRowFromAnchor(anchor: DomElement, vw: number): DomElement | null {
  // Walk up to the column-wide flex-row header bar (handles Desktop ScreenHeader, Desktop split CompactWorkspaceHeader, and Mobile CompactHeader).
  // Keep strict vw * 0.55 on mobile (<640px); on desktop allow narrowed split center panes (<500px COMPACT_CONTENT_WIDTH) down to 220px.
  const minRowWidth = vw < 640 ? vw * 0.55 : Math.min(vw * 0.55, 220);
  let cur: DomElement | null = anchor.parentElement;
  let best: DomElement | null = null;
  let bestWidth = 0;
  for (let depth = 0; depth < 7 && cur; depth += 1) {
    if (isVisibleOnScreen(cur)) {
      const cs = window.getComputedStyle(cur);
      const rect = cur.getBoundingClientRect();
      if (
        (cs.display === "flex" || cs.display === "inline-flex") &&
        cs.flexDirection === "row" &&
        rect.height >= 24 &&
        rect.height <= 128 &&
        rect.width >= minRowWidth &&
        rect.width >= bestWidth - 1
      ) {
        best = cur;
        bestWidth = rect.width;
      }
    }
    cur = cur.parentElement;
  }
  return best;
}

const HEADER_TITLE = '[data-testid="workspace-header-title"],[data-testid="plugin-surface-title"]';
const HEADER_PARTS = `${HEADER_TITLE},[data-testid="menu-button"],[data-testid="header-back-button"],[data-testid="workspace-explorer-toggle"],[data-testid="plugin-host-filter-trigger"],[data-testid="plugin-surface-close"]`;
// Check the 0.21 action rail even when the surrounding sidebar has no stable ID.
const SIDEBAR_CHROME = [
  '[data-testid="desktop-sidebar"]', '[id^="agent-list-gesture-host-"]',
  '[data-testid="sidebar-nav-scroll"]', '[data-testid="sidebar-footer"]', '[data-testid="left-sidebar-resize-handle"]',
  '[data-testid="sidebar-search"]', '[data-testid="sidebar-global-new-workspace"]', '#sidebar-search', '#sidebar-global-new-workspace',
].join(",");

function canMountHeader(row: DomElement, sidebar: DomElement | null): boolean {
  if (isInsideInactiveRoute(row) || sidebar?.contains?.(row) || row.closest?.(SIDEBAR_CHROME) || row.querySelector?.(SIDEBAR_CHROME)) return false;
  // A skeleton or a generic menu is not enough evidence to take over a desktop row.
  return (window.innerWidth || 1024) < 640 || Boolean(row.querySelector?.(HEADER_TITLE));
}

function findVisibleHeaderRow(mode: "bot" | "queue", sidebar: DomElement | null): DomElement | null {
  const vw = window.innerWidth || 1024;

  // 1. Desktop ScreenHeader (both workspace & plugin screen) roots at [data-testid="composer-dock-header"].
  const headers = document.querySelectorAll('[data-testid="composer-dock-header"]');
  for (let i = headers.length - 1; i >= 0; i -= 1) {
    const shell = headers[i];
    if (!shell || isInsideInactiveRoute(shell) || !isVisibleOnScreen(shell)) continue;
    const row = findRowInsideHeaderShell(shell);
    if (row && canMountHeader(row, sidebar)) return row;
  }

  // 2. Mobile / CompactHeader (no composer-dock-header!):
  //    - FloatingHeaderLayout wraps the loaded mobile header inside [data-testid="floating-header"], so prefer it over a detaching pre-load header.
  //    - On watch-queue/watchtower: CompactHeader renders [island(back), titleGroup(plugin-surface-title), island(actions)] inside S.row.
  //    - On workspace: CompactWorkspaceHeader renders [island(menu-button), titleGroup(workspace-header-title), island(actions)] inside S.row.
  const findFromSelector = (selector: string): DomElement | null => {
    const list = document.querySelectorAll(selector);
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const el = list[i];
      if (!el || isInsideInactiveRoute(el)) continue;
      const row = findHeaderRowFromAnchor(el, vw);
      if (row && canMountHeader(row, sidebar)) return row;
    }
    return null;
  };

  if (vw >= 640) {
    return mode === "queue"
      ? findFromSelector('[data-testid="plugin-surface-title"]')
      : findFromSelector('[data-testid="workspace-header-title"]') ?? findFromSelector('[data-testid="plugin-surface-title"]');
  }

  if (mode === "queue") {
    return (
      findFromSelector('[data-testid="floating-header"] [data-testid="plugin-surface-title"]') ??
      findFromSelector('[data-testid="plugin-surface-title"]') ??
      findFromSelector('[data-testid="floating-header"] [data-testid="header-back-button"]') ??
      findFromSelector('[data-testid="header-back-button"]') ??
      findFromSelector('[data-testid="menu-button"]')
    );
  }

  return (
    findFromSelector('[data-testid="floating-header"] [data-testid="workspace-header-title"]') ??
    findFromSelector('[data-testid="floating-header"] [data-testid="menu-button"]') ??
    findFromSelector('[data-testid="workspace-header-title"]') ??
    findFromSelector('[data-testid="menu-button"]') ??
    findFromSelector('[data-testid="plugin-surface-title"]')
  );
}

function parsePathServerId(pathname: string): string | null {
  const m = pathname.match(/\/h\/([^/?#]+)/);
  if (!m?.[1]) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

export function getWebTimelineConversation() {
  if (Platform.OS !== "web" || typeof window === "undefined") return undefined;
  try {
    const { pathname, searchParams } = new URL(window.location.href);
    const hostId = parsePathServerId(pathname);
    const route = /\/h\/[^/]+\/(agent|workspace)\/([^/]+)/.exec(pathname);
    const open = searchParams.get("open");
    const workspaceId = route?.[1] === "workspace" ? decodeURIComponent(route[2]!) : undefined;
    return {
      hostId,
      agentId: route?.[1] === "agent" ? decodeURIComponent(route[2]!) :
        route?.[1] === "workspace" && open?.startsWith("agent:") ? open.slice(6) : undefined,
      // Opaque encoded segments are not directly comparable with a workspace ID.
      workspaceId: workspaceId?.startsWith("b64_") ? undefined : workspaceId,
    };
  } catch { return undefined; }
}

function setAttrIfChanged(el: DomElement, name: string, value: string): void {
  const getter = (el as unknown as { getAttribute?: (n: string) => string | null }).getAttribute;
  if (getter && getter.call(el, name) === value) return;
  el.setAttribute(name, value);
}

function removeAttrIfPresent(el: DomElement | null, name: string): void {
  if (el?.getAttribute?.(name) != null) el.removeAttribute(name);
}

function setCssVariableIfChanged(el: DomElement, name: string, value: string): void {
  if (el.style.getPropertyValue?.(name) !== value) el.style.setProperty?.(name, value);
}

function hasBotProjectLeafText(root: DomElement): boolean {
  const direct = root.textContent?.trim() ?? "";
  if (BOT_PROJECT_LABEL_RE.test(direct)) return true;
  if (!direct.includes(BOT_PROJECT_NAME)) return false;
  const queryAll = (root as unknown as { querySelectorAll?: (s: string) => DomNodeList }).querySelectorAll;
  if (!queryAll) return false;
  const descendants = queryAll.call(root, "*");
  for (let i = 0; i < descendants.length; i += 1) {
    const el = descendants[i];
    if (!el) continue;
    if ((!el.children || el.children.length === 0) && BOT_PROJECT_LABEL_RE.test(el.textContent?.trim() ?? "")) {
      return true;
    }
  }
  return false;
}

function isBotWorkspaceRow(row: DomElement, workspaceKeys: Set<string>): boolean {
  const rowPrefix = "sidebar-workspace-row-";
  const key = row.getAttribute?.("data-testid")?.slice(rowPrefix.length);
  if (key && workspaceKeys.has(key)) return true;
  return hasBotProjectLeafText(row);
}

function isBotProjectRow(row: DomElement): boolean {
  const testId = row.getAttribute?.("data-testid") ?? "";
  if (testId.endsWith(`::${BOT_PROJECT_NAME}`)) return true;
  const group = row.closest?.('[role="group"][aria-label]');
  if (group) {
    const label = group.getAttribute?.("aria-label")?.trim() ?? "";
    if (BOT_PROJECT_LABEL_RE.test(label)) return true;
    if (label) return false;
  }
  return hasBotProjectLeafText(row);
}

function isSingleProjectBotGroup(group: DomElement, projectTestId: string): boolean {
  const queryAll = (group as unknown as { querySelectorAll?: (s: string) => DomNodeList }).querySelectorAll;
  if (!queryAll) return false;
  const rows = queryAll.call(group, '[data-testid^="sidebar-project-row-"]');
  if (rows.length !== 1) return false;
  return rows[0]?.getAttribute?.("data-testid") === projectTestId;
}

function isSingleProjectContainer(container: DomElement, row: DomElement): boolean {
  // Matches FanFrame's ProjectGroupBlock wrapper (<View>[projectRow, workspaceListWrapper?]</View>),
  // which has no role="group" and no sidebar-workspace-list-* testID, without ever touching shared containers.
  const queryAll = (container as unknown as { querySelectorAll?: (s: string) => DomNodeList }).querySelectorAll;
  if (!queryAll) return false;
  const projectRows = queryAll.call(container, '[data-testid^="sidebar-project-row-"]');
  if (projectRows.length !== 1 || projectRows[0] !== row) return false;
  const children = container.children;
  if (!children || children.length === 0 || children.length > 2) return false;
  const first = children[0];
  if (!first || (first !== row && !first.contains?.(row))) return false;
  if (children.length === 1) return true;
  const second = children[1];
  if (!second) return false;
  const secondId = second.getAttribute?.("data-testid") ?? "";
  if (secondId.startsWith("sidebar-workspace-row-")) return false;
  return Boolean(
    secondId.startsWith("sidebar-workspace-list-") ||
      second.querySelector?.('[data-testid^="sidebar-workspace-row-"]'),
  );
}

function inspectContainerWorkspaces(
  containers: readonly (DomElement | null | undefined)[],
  workspaceKeys: Set<string>,
): { total: number; hasOrdinary: boolean } {
  const seen = new Set<DomElement>();
  let total = 0;
  let hasOrdinary = false;
  for (const container of containers) {
    if (!container?.querySelectorAll) continue;
    const rows = container.querySelectorAll('[data-testid^="sidebar-workspace-row-"]');
    for (let i = 0; i < rows.length; i += 1) {
      const wsRow = rows[i];
      if (!wsRow || seen.has(wsRow)) continue;
      seen.add(wsRow);
      total += 1;
      if (!isBotWorkspaceRow(wsRow, workspaceKeys)) {
        hasOrdinary = true;
      }
    }
  }
  return { total, hasOrdinary };
}

function hideBotWorkspacesFromSidebar(workspaceKeys: Set<string>): void {
  const projectPrefix = "sidebar-project-row-";
  const listPrefix = "sidebar-workspace-list-";
  const showMorePrefix = "sidebar-project-show-more-";
  const hidden = new Set<DomElement>();
  const hiddenProjects = new Set<string>();

  const listByProject = new Map<string, DomElement>();
  const showMoreByProject = new Map<string, DomElement>();
  for (const el of Array.from(
    document.querySelectorAll('[data-testid^="sidebar-workspace-list-"],[data-testid^="sidebar-project-show-more-"]'),
  )) {
    const id = el.getAttribute?.("data-testid") ?? "";
    if (id.startsWith(listPrefix)) listByProject.set(id.slice(listPrefix.length), el);
    else if (id.startsWith(showMorePrefix)) showMoreByProject.set(id.slice(showMorePrefix.length), el);
  }

  for (const row of Array.from(document.querySelectorAll('[data-testid^="sidebar-project-row-"]'))) {
    const testId = row.getAttribute?.("data-testid") ?? "";
    const projectId = testId.slice(projectPrefix.length);
    const listEl = projectId ? listByProject.get(projectId) : undefined;
    const showMoreEl = projectId ? showMoreByProject.get(projectId) : undefined;
    const group = row.closest?.('[role="group"][aria-label]') ?? null;
    const singleGroup = group && isSingleProjectBotGroup(group, testId) ? group : null;
    const parent = row.parentElement;
    const singleParent = !singleGroup && parent && isSingleProjectContainer(parent, row) ? parent : null;
    const scope = singleGroup ?? singleParent;

    // Guardrail: never hide any project row/wrapper that contains an ordinary (non-bot) workspace row.
    const wsCheck = inspectContainerWorkspaces([scope, listEl], workspaceKeys);
    if (wsCheck.hasOrdinary) continue;

    const namedBot = isBotProjectRow(row);
    const allOwnedBotRows = wsCheck.total > 0 && !showMoreEl;
    if (!namedBot && !allOwnedBotRows) continue;

    if (projectId) hiddenProjects.add(projectId);
    hidden.add(row);
    if (singleGroup) {
      hidden.add(singleGroup);
    } else if (singleParent) {
      hidden.add(singleParent);
    }
    if (listEl) hidden.add(listEl);
    if (showMoreEl) hidden.add(showMoreEl);
  }

  for (const row of Array.from(document.querySelectorAll('[data-testid^="sidebar-workspace-row-"]'))) {
    if (isBotWorkspaceRow(row, workspaceKeys)) hidden.add(row);
  }
  for (const [projectId, listEl] of listByProject.entries()) {
    if (!hiddenProjects.has(projectId)) continue;
    if (!inspectContainerWorkspaces([listEl], workspaceKeys).hasOrdinary) hidden.add(listEl);
  }
  for (const [projectId, showMoreEl] of showMoreByProject.entries()) {
    if (hiddenProjects.has(projectId)) hidden.add(showMoreEl);
  }
  for (const node of Array.from(document.querySelectorAll(`[${ATTR_HIDDEN_WS}]`))) {
    if (!hidden.has(node)) node.removeAttribute(ATTR_HIDDEN_WS);
  }
  for (const node of hidden) setAttrIfChanged(node, ATTR_HIDDEN_WS, "1");
}

const NATIVE_TAB_ROW = '[data-testid="workspace-tabs-row"]';
const NATIVE_TAB = '[data-testid^="workspace-tab-"]';
const NATIVE_PREVIEW = '[data-testid="files-pane-header"],[data-testid="file-preview-loading"],[data-testid="file-panel-picker"],[data-testid="workspace-new-tab-panel"],[data-testid="commit-diff-panel"]';

// A retained workspace can change its selected panel without changing the URL.
// Ignore the explorer's own selected tab (the Watch queue lives there).
function workspaceNeedsReturn(botId: string | null | undefined): boolean {
  const panes = document.querySelectorAll('[data-testid^="workspace-pane-"]');
  for (const pane of Array.from(panes)) {
    if (isInsideInactiveRoute(pane) || pane.closest?.('[data-testid="workspace-explorer-sidebar"]') ||
        !isVisibleOnScreen(pane)) continue;
    const selected = pane.querySelector?.(`${NATIVE_TAB_ROW} ${NATIVE_TAB}[aria-selected="true"]`);
    const id = selected?.getAttribute?.("data-testid");
    if (id) {
      if (botId ? id !== "workspace-tab-agent_" + botId : !id.startsWith("workspace-tab-agent_")) return true;
      continue;
    }
    // Compact hosts do not always mount a tab row. Retained chat panels may
    // still be in the DOM, so their presence alone cannot prove focus.
    const preview = pane.querySelector?.(NATIVE_PREVIEW);
    if (preview && !isInsideInactiveRoute(preview) && isVisibleOnScreen(preview)) return true;
    const chat = pane.querySelectorAll?.('[data-testid="agent-chat-scroll"],[data-testid="message-input-root"]');
    if (chat?.length && !Array.from(chat).some(el => !isInsideInactiveRoute(el) && isVisibleOnScreen(el))) return true;
  }
  return false;
}

const PROTECTED_TABBAR_CONTENT_SELECTOR =
  `#${BAR_ID},#${PROJECT_THREAD_ID},${SIDEBAR_CHROME},${HEADER_PARTS},[data-testid="composer-dock-header"],[data-testid="agent-chat-scroll"],[data-testid="message-input-root"],[data-message-id],[data-testid="assistant-message"],[data-testid="user-message"],textarea,[contenteditable="true"]`;

function isProtectedFromTabBarHide(el: DomElement): boolean {
  if (el.id === BAR_ID || el.id === PROJECT_THREAD_ID) return true;
  // Paseo renders the drag surface and its top resize strip as siblings of the title row.
  if (el.matches?.("[data-window-drag-region]") ||
      (el.previousElementSibling?.matches?.("[data-window-drag-region]") && el.style.webkitAppRegion === "no-drag")) return true;
  if (el.matches?.(PROTECTED_TABBAR_CONTENT_SELECTOR)) return true;
  return Boolean(el.querySelector?.(PROTECTED_TABBAR_CONTENT_SELECTOR));
}

function looksLikeNativeAgentTabBar(el: DomElement, mainWidth: number, headerBottom: number): boolean {
  if (!el || !isVisibleOnScreen(el) || isProtectedFromTabBarHide(el)) return false;
  const rect = el.getBoundingClientRect();
  if (rect.height < 20 || rect.height > 64) return false;
  if (mainWidth > 0 && rect.width < mainWidth * 0.45) return false;
  if (headerBottom > 0 && rect.top > headerBottom + 72) return false;
  const testId = (el.getAttribute?.("data-testid") ?? "").toLowerCase();
  const role = (el.getAttribute?.("role") ?? "").toLowerCase();
  if (role === "tablist" || testId.includes("tab")) return true;
  if (el.querySelector?.('[role="tablist"],[role="tab"],[data-testid*="tab"]')) return true;
  // Native Paseo macOS workspace tab strip can render horizontal buttons/tabs + "+" new-agent button without explicit role="tablist".
  const btns = el.querySelectorAll?.('button,[role="button"],a');
  if (btns && btns.length >= 2) {
    let hasAddOrTabHint = false;
    for (let i = 0; i < btns.length; i += 1) {
      const b = btns[i];
      if (!b) continue;
      const hint = `${b.getAttribute?.("aria-label") ?? ""} ${b.getAttribute?.("title") ?? ""} ${b.getAttribute?.("data-testid") ?? ""}`.toLowerCase();
      const txt = b.textContent?.trim() ?? "";
      if (
        txt === "+" ||
        hint.includes("tab") ||
        hint.includes("new agent") ||
        hint.includes("新建") ||
        hint.includes("标签") ||
        hint.includes("close")
      ) {
        hasAddOrTabHint = true;
        break;
      }
    }
    if (hasAddOrTabHint) return true;
  }
  return false;
}

function clearHiddenNativeTabBars(): void {
  for (const el of Array.from(document.querySelectorAll(`[${ATTR_HIDDEN_TABBAR}]`))) {
    el.removeAttribute(ATTR_HIDDEN_TABBAR);
  }
}

function syncHiddenNativeTabBars(headerRow: DomElement | null): void {
  if (!headerRow) {
    clearHiddenNativeTabBars();
    return;
  }
  const mainPanes = document.querySelectorAll('[data-testid="workspace-pane-main"]');
  let mainPane: DomElement | null = null;
  for (let i = mainPanes.length - 1; i >= 0; i -= 1) {
    const candidate = mainPanes[i];
    if (candidate && !isInsideInactiveRoute(candidate) && isVisibleOnScreen(candidate)) {
      mainPane = candidate;
      break;
    }
  }
  if (!mainPane) {
    clearHiddenNativeTabBars();
    return;
  }
  const hidden = new Set<DomElement>();
  const mainRect = mainPane.getBoundingClientRect();
  const headerShell = headerRow?.closest?.('[data-testid="composer-dock-header"]') ?? headerRow;
  const headerBottom = headerShell ? headerShell.getBoundingClientRect().bottom : mainRect.top + 48;

  // The native strip can be an unlabelled sibling of the desktop or compact
  // header. Classify only these rows when the shell changes, never in CSS.
  const top = mainPane.querySelector?.(":scope > div:first-child");
  if (top && top.contains?.(headerRow) && !top.matches?.(PROTECTED_TABBAR_CONTENT_SELECTOR)) {
    for (const row of Array.from(top.children ?? [])) {
      if (!isProtectedFromTabBarHide(row)) hidden.add(row);
    }
  }

  // 1. Sibling rows directly inside composer-dock-header (not containing our bar or chat/composer).
  if (headerShell && headerRow && headerShell !== headerRow) {
    let cur: DomElement | null = headerRow;
    for (let depth = 0; depth < 5 && cur && cur !== headerShell; depth += 1) {
      const parent: DomElement | null = cur.parentElement;
      if (parent?.children) {
        for (let i = 0; i < parent.children.length; i += 1) {
          const sib = parent.children[i];
          if (!sib || sib === cur || isProtectedFromTabBarHide(sib)) continue;
          if (parent === headerShell || cur === headerRow || sib.getAttribute?.(ATTR_HIDDEN_TABBAR) === "1") {
            hidden.add(sib);
            continue;
          }
          const r = sib.getBoundingClientRect();
          if (r.height > 0 && r.height <= 64) hidden.add(sib);
        }
      }
      cur = parent;
    }
  }

  // 2. Keep previously tagged native tab bars hidden across re-renders (unless detached or recycled into protected content).
  for (const existing of Array.from(document.querySelectorAll(`[${ATTR_HIDDEN_TABBAR}="1"]`))) {
    if (existing.isConnected && mainPane.contains?.(existing) && !isProtectedFromTabBarHide(existing)) {
      hidden.add(existing);
    }
  }

  // 3. Native agent tab strips sitting directly below the header inside workspace-pane-main (including nested top wrappers).
  const visitTopCandidates = (container: DomElement, depth: number) => {
    if (!container.children || depth > 3) return;
    for (let i = 0; i < container.children.length; i += 1) {
      const child = container.children[i];
      if (!child || hidden.has(child)) continue;
      if (looksLikeNativeAgentTabBar(child, mainRect.width, headerBottom)) {
        hidden.add(child);
        continue;
      }
      // Recurse into layout wrappers only if they are positioned near the top of workspace-pane-main and are not chat scroll / composer itself.
      if (
        child.id !== BAR_ID &&
        child.id !== PROJECT_THREAD_ID &&
        !child.matches?.('[data-testid="agent-chat-scroll"],[data-testid="message-input-root"]')
      ) {
        const r = child.getBoundingClientRect();
        if (r.height > 0 && r.top <= headerBottom + 72) {
          visitTopCandidates(child, depth + 1);
        }
      }
    }
  };
  visitTopCandidates(mainPane, 0);

  for (const el of Array.from(document.querySelectorAll(`[${ATTR_HIDDEN_TABBAR}]`))) {
    if (!hidden.has(el)) el.removeAttribute(ATTR_HIDDEN_TABBAR);
  }
  for (const el of hidden) setAttrIfChanged(el, ATTR_HIDDEN_TABBAR, "1");
}

function visibleRightHeaderObstructions(): DomElement[] {
  const result: DomElement[] = [];
  const seen = new Set<DomElement>();
  const collect = (selector: string, excludeOwnHeader: boolean) => {
    const nodes = document.querySelectorAll(selector);
    for (let i = 0; i < nodes.length; i += 1) {
      const el = nodes[i];
      if (!el || seen.has(el)) continue;
      if (isInsideInactiveRoute(el) || !isVisibleOnScreen(el)) continue;
      if (excludeOwnHeader && el.closest?.(`[${ATTR_HEADER}="1"]`)) continue;
      seen.add(el);
      result.push(el);
    }
  };
  collect('[data-testid="desktop-window-controls"]', false);
  collect('[data-testid="workspace-explorer-toggle"]', true);
  return result;
}

function findVisibleDockHeader(): DomElement | null {
  const headers = document.querySelectorAll('[data-testid="paseo-watch-dock-header"]');
  for (let i = headers.length - 1; i >= 0; i -= 1) {
    const el = headers[i];
    if (el && !isInsideInactiveRoute(el) && isVisibleOnScreen(el)) return el;
  }
  return null;
}

function calcRightHeaderObstructionSpace(
  el: DomElement,
  obstructions: readonly DomElement[],
): number {
  if (obstructions.length === 0) return 0;
  const elRect = el.getBoundingClientRect();
  if (elRect.width <= 0 || elRect.height <= 0) return 0;
  let maxDesired = 0;
  for (let i = 0; i < obstructions.length; i += 1) {
    const ctrl = obstructions[i];
    if (!ctrl || isDescendantOf(ctrl, el)) continue;
    const ctrlRect = ctrl.getBoundingClientRect();
    if (ctrlRect.width <= 0 || ctrlRect.height <= 0) continue;
    const overlapsVert = ctrlRect.bottom > elRect.top + 1 && ctrlRect.top < elRect.bottom - 1;
    const overlapsHoriz = ctrlRect.left < elRect.right - 1 && ctrlRect.right > elRect.left + 1;
    const onRightSide = ctrlRect.left >= elRect.left + elRect.width * 0.4;
    if (!overlapsVert || !overlapsHoriz || !onRightSide) continue;
    const desired = Math.max(0, Math.ceil(elRect.right - ctrlRect.left) + 10);
    if (desired > maxDesired) maxDesired = desired;
  }
  return maxDesired;
}

function calcDesktopWindowControlsClearance(
  headerRow: DomElement,
  obstructions: readonly DomElement[],
): number {
  const desiredRightSpace = calcRightHeaderObstructionSpace(headerRow, obstructions);
  if (desiredRightSpace <= 0) return 0;
  const currentPadRight = Number.parseFloat(window.getComputedStyle(headerRow).paddingRight || "0") || 0;
  return Math.max(0, desiredRightSpace - Math.ceil(currentPadRight));
}

function calcPaddingRightForControls(
  el: DomElement,
  obstructions: readonly DomElement[],
  basePadPx: number,
): number {
  const desiredRightSpace = calcRightHeaderObstructionSpace(el, obstructions);
  if (desiredRightSpace <= 0) return basePadPx;
  return Math.max(basePadPx, desiredRightSpace);
}

function findVisibleDesktopSidebar(vw: number, vh: number): { el: DomElement; width: number } | null {
  // 1. Legacy/test explicit desktop sidebar testID.
  const legacy = document.querySelectorAll('[data-testid="desktop-sidebar"]');
  for (let i = 0; i < legacy.length; i += 1) {
    const sb = legacy[i];
    if (sb && !isInsideInactiveRoute(sb) && isVisibleOnScreen(sb)) {
      const sw = sb.getBoundingClientRect().width;
      if (sw > 0 && sw < vw) return { el: sb, width: sw };
    }
  }
  if (vw < 600) return null;

  // 2. Current Paseo desktop LeftSidebar: anchored on the left edge and carries [data-testid="left-sidebar-resize-handle"]
  //    or [data-testid="sidebar-footer"] / [data-testid="sidebar-nav-scroll"].
  const findColumnAncestor = (anchor: DomElement, maxDepth: number): { el: DomElement; width: number } | null => {
    let cur = anchor.parentElement;
    let best: { el: DomElement; width: number } | null = null;
    for (let depth = 0; depth < maxDepth && cur; depth += 1) {
      if (isVisibleOnScreen(cur)) {
        const rect = cur.getBoundingClientRect();
        if (
          rect.left <= 4 &&
          rect.width >= 120 &&
          rect.width < vw * 0.55 &&
          rect.height >= vh * 0.5
        ) {
          best = { el: cur, width: rect.width };
        }
      }
      cur = cur.parentElement;
    }
    return best;
  };

  for (const selector of [
    '[data-testid="left-sidebar-resize-handle"]',
    '[data-testid="sidebar-footer"]',
    '[data-testid="sidebar-nav-scroll"]',
  ]) {
    const list = document.querySelectorAll(selector);
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const anchor = list[i];
      if (!anchor || isInsideInactiveRoute(anchor) || !isVisibleOnScreen(anchor)) continue;
      // Paseo wraps BOTH docked desktop and overlay mobile LeftSidebar in #agent-list-gesture-host-*.
      // Skip only overlay drawers (position: absolute/fixed), never the docked desktop sidebar column.
      const gestureHost = anchor.closest?.('[id^="agent-list-gesture-host-"]');
      if (gestureHost) {
        const gPos = window.getComputedStyle(gestureHost).position || "";
        if (gPos === "absolute" || gPos === "fixed") continue;
      }
      const col = findColumnAncestor(anchor, 8);
      if (col) return col;
    }
  }
  return null;
}

function measureSplitContainer(): { containerEl: DomElement | null; width: number } {
  // The layout viewport and app sidebar are outside the workspace/explorer split.
  // Never fall back to a pane/header or a depth-limited ancestor: opening the dock
  // shrinks those nodes, producing a ResizeObserver-driven 900px feedback loop.
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 768;
  const sb = findVisibleDesktopSidebar(vw, vh);
  if (sb && sb.width > 0 && sb.width < vw) {
    return { containerEl: sb.el, width: vw - sb.width };
  }
  return { containerEl: null, width: vw };
}

function getOrCreateSharedManager(): SharedWebTopTabsManager {
  const existing = window.__paseoWatchSharedTabs;
  if (
    existing &&
    (existing.version > SHARED_MANAGER_VERSION ||
      (existing.version === SHARED_MANAGER_VERSION && (existing.revision ?? 0) >= SHARED_MANAGER_REVISION))
  ) {
    return existing;
  }
  const migratedEntries: Array<[string, HostTabRegistration]> = [];
  let migratedTheme: WebTopTabsTheme | null = null;
  if (existing) {
    // Snapshot registered hosts from older manager before upgrading so multi-host tabs are never dropped.
    try {
      if (existing.entries instanceof Map) {
        for (const [k, v] of existing.entries.entries()) {
          migratedEntries.push([
            k,
            {
              ...v,
              openDecisions: typeof v.openDecisions === "number" ? v.openDecisions : 0,
              projects: Array.isArray(v.projects) ? v.projects : [],
              activeProjectKey: v.activeProjectKey ?? null,
            },
          ]);
        }
      }
      if (existing.theme) migratedTheme = { ...existing.theme };
    } catch {
      // Ignore malformed legacy manager state.
    }
    try {
      existing.dispose?.();
    } catch {
      document.getElementById(BAR_ID)?.remove();
      document.getElementById(STYLE_ID)?.remove();
      document.getElementById(HOST_MENU_ID)?.remove();
      document.getElementById(PROJECT_MENU_ID)?.remove();
      document.getElementById(SEL_QUOTE_ID)?.remove();
      document.getElementById(HOVER_QUOTE_ID)?.remove();
      document.getElementById(QUOTE_BAR_ID)?.remove();
      document.getElementById(NOTICE_ID)?.remove();
      document.getElementById(PROJECT_THREAD_ID)?.remove();
    }
  }

  document.getElementById(BAR_ID)?.remove();
  document.getElementById(STYLE_ID)?.remove();
  document.getElementById(HOST_MENU_ID)?.remove();
  document.getElementById(PROJECT_MENU_ID)?.remove();
  document.getElementById(SEL_QUOTE_ID)?.remove();
  document.getElementById(HOVER_QUOTE_ID)?.remove();
  document.getElementById(QUOTE_BAR_ID)?.remove();
  document.getElementById(NOTICE_ID)?.remove();
  document.getElementById(PROJECT_THREAD_ID)?.remove();

  const styleEl = document.createElement("style");
  styleEl.id = STYLE_ID;
  styleEl.textContent = [
    `#${BAR_ID}, #${BAR_ID} *, #${HOST_MENU_ID}, #${HOST_MENU_ID} *, #${PROJECT_MENU_ID}, #${PROJECT_MENU_ID} *, #${SEL_QUOTE_ID}, #${SEL_QUOTE_ID} *, #${HOVER_QUOTE_ID}, #${HOVER_QUOTE_ID} *, #${NOTICE_ID}, #${NOTICE_ID} *, #${PROJECT_THREAD_ID}, #${PROJECT_THREAD_ID} * { box-sizing: border-box; font-family: inherit; }`,
    `@keyframes pwWebMenuEnter { from { opacity: 0; transform: scaleY(0.92); clip-path: inset(0 0 24% 0); } to { opacity: 1; transform: scaleY(1); clip-path: inset(0 0 0% 0); } }`,
    `@keyframes pwWebMenuExit { from { opacity: 1; transform: scaleY(1); clip-path: inset(0 0 0% 0); } to { opacity: 0; transform: scaleY(0.93); clip-path: inset(0 0 22% 0); } }`,
    `@keyframes pwWebSelFloatEnter { from { opacity: 0; transform: translate3d(0, 7px, 0) scale(0.92); } to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); } }`,
    `@keyframes pwWebSelFloatExit { from { opacity: 1; transform: translate3d(0, 0, 0) scale(1); } to { opacity: 0; transform: translate3d(0, 5px, 0) scale(0.93); } }`,
    `@keyframes pwWebFloatEnter { from { opacity: 0; transform: scale(0.94); } to { opacity: 1; transform: scale(1); } }`,
    `@keyframes pwWebFloatExit { from { opacity: 1; transform: scale(1); } to { opacity: 0; transform: scale(0.94); } }`,
    `@keyframes pwWebNoticeEnter { from { opacity: 0; transform: translate3d(0, 7px, 0); } to { opacity: 1; transform: translate3d(0, 0, 0); } }`,
    `@keyframes pwWebNoticeExit { from { opacity: 1; transform: translate3d(0, 0, 0); } to { opacity: 0; transform: translate3d(0, -4px, 0); } }`,
    `@keyframes pwWebViewEnter { from { opacity: 0; transform: translate3d(0, 5px, 0); } to { opacity: 1; transform: translate3d(0, 0, 0); } }`,
    `@keyframes pwWebBodyReveal { from { opacity: 0; transform: translate3d(0, -4px, 0); } to { opacity: 1; transform: translate3d(0, 0, 0); } }`,
    `@keyframes pwWebRowEnter { from { opacity: 0; transform: translate3d(0, 4px, 0); } to { opacity: 1; transform: translate3d(0, 0, 0); } }`,
    `@keyframes pwWebQuotePillEnter { from { opacity: 0; transform: translate3d(0, 7px, 0) scale(0.93); } to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); } }`,
    `@keyframes pwWebMsgLocateGlow { 0% { background-color: transparent; } 14% { background-color: color-mix(in srgb, var(--pw-accent, #916DB0) 20%, var(--pw-focus-bg, #252B33)); border-color: var(--pw-accent, #916DB0); } 50% { background-color: color-mix(in srgb, var(--pw-accent, #916DB0) 13%, var(--pw-focus-bg, #252B33)); border-color: color-mix(in srgb, var(--pw-accent, #916DB0) 70%, var(--pw-border, transparent)); } 100% { background-color: transparent; } }`,
    `html[${ATTR_MODE}="bot"] [data-testid="composer-plugin-resource-attachment-pill"], html[${ATTR_MODE}="bot"] [data-testid="composer-image-attachment-pill"], html[${ATTR_MODE}="bot"] [data-attachment-source="paseo-watch:watch-quote"], html[${ATTR_MODE}="bot"] .paseo-att-pill, [data-testid="paseo-watch-quote-pill"] { animation: pwWebQuotePillEnter 220ms cubic-bezier(0.22, 1, 0.36, 1) backwards; }`,
    `[data-pw-ghost="1"] * { animation: none !important; transition: none !important; }`,
    `#${BAR_ID} svg, #${PROJECT_MENU_ID} svg, #${SEL_QUOTE_ID} svg, #${HOVER_QUOTE_ID} svg, #${NOTICE_ID} svg, #${PROJECT_THREAD_ID} svg, [data-testid="paseo-watch-dock-header"] svg { display: block; flex-shrink: 0; pointer-events: none; }`,
    `#${BAR_ID} button, #${HOST_MENU_ID} button, #${PROJECT_MENU_ID} button, #${SEL_QUOTE_ID}, #${HOVER_QUOTE_ID}, #${PROJECT_THREAD_ID} button { border: none; outline: none; cursor: pointer; transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1), color 140ms cubic-bezier(0.22, 1, 0.36, 1), border-color 140ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease, transform 110ms cubic-bezier(0.22, 1, 0.36, 1); }`,
    `#${BAR_ID} button:active:not(:disabled), #${PROJECT_THREAD_ID} button:active:not(:disabled) { transform: scale(0.98); }`,
    `#${BAR_ID} [data-testid="paseo-watch-project-clear"]:active:not(:disabled), #${BAR_ID} [data-testid="paseo-watch-split-settings"]:active:not(:disabled), #${PROJECT_THREAD_ID} .pw-pt-icon-btn:active:not(:disabled), #${PROJECT_THREAD_ID} .pw-pt-quote-btn:active:not(:disabled), #${HOVER_QUOTE_ID}:active:not(:disabled) { transform: scale(0.94); }`,
    `#${BAR_ID} [data-pw-project-chevron="1"], #${BAR_ID} [data-pw-host-chevron="1"] { transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1); transform: rotate(0deg); }`,
    `#${BAR_ID} [aria-expanded="true"] [data-pw-project-chevron="1"], #${BAR_ID} [aria-expanded="true"] [data-pw-host-chevron="1"] { transform: rotate(180deg); }`,
    `#${HOST_MENU_ID}, #${PROJECT_MENU_ID} { transform-origin: top right; outline: none !important; box-shadow: none !important; }`,
    `#${HOST_MENU_ID}[data-pw-state="open"], #${PROJECT_MENU_ID}[data-pw-state="open"] { animation: pwWebMenuEnter 200ms cubic-bezier(0.22, 1, 0.36, 1) both; }`,
    `#${HOST_MENU_ID}[data-pw-state="closing"], #${PROJECT_MENU_ID}[data-pw-state="closing"] { animation: pwWebMenuExit 170ms cubic-bezier(0.4, 0, 0.2, 1) forwards; pointer-events: none !important; }`,
    `[data-pw-view-enter="1"] { animation: pwWebViewEnter 185ms cubic-bezier(0.22, 1, 0.36, 1) backwards; }`,
    `#${BAR_ID} button:disabled, #${PROJECT_THREAD_ID} button:disabled { cursor: default; opacity: 0.55; }`,
    `#${BAR_ID} button:focus, #${BAR_ID} button:focus-visible, #${HOST_MENU_ID} button:focus, #${HOST_MENU_ID} button:focus-visible, #${PROJECT_MENU_ID} button:focus, #${PROJECT_MENU_ID} button:focus-visible, #${PROJECT_MENU_ID} input:focus, #${SEL_QUOTE_ID}:focus, #${SEL_QUOTE_ID}:focus-visible, #${HOVER_QUOTE_ID}:focus, #${HOVER_QUOTE_ID}:focus-visible, #${PROJECT_THREAD_ID} button:focus, #${PROJECT_THREAD_ID} button:focus-visible, #${PROJECT_THREAD_ID} a:focus, #${PROJECT_THREAD_ID} a:focus-visible { outline: none !important; box-shadow: none !important; }`,
    `#${BAR_ID} button:focus-visible, #${HOST_MENU_ID} button:focus-visible, #${PROJECT_MENU_ID} button:focus-visible, #${PROJECT_THREAD_ID} button:focus-visible { color: var(--pw-fg, inherit) !important; background-color: var(--pw-focus-bg, transparent) !important; border-color: var(--pw-accent, currentColor) !important; }`,
    `#${PROJECT_MENU_ID} button[role="option"][aria-selected="true"], #${HOST_MENU_ID} button[role="menuitemradio"][aria-checked="true"] { background-color: color-mix(in srgb, var(--pw-accent, #916DB0) 13%, var(--pw-surface, #181C20)) !important; color: var(--pw-fg) !important; }`,
    `#${PROJECT_MENU_ID} button[role="option"]:hover, #${PROJECT_MENU_ID} button[role="option"][data-pw-kbd-active="1"], #${HOST_MENU_ID} button[role="menuitemradio"]:hover, #${HOST_MENU_ID} button[role="menuitemradio"][data-pw-kbd-active="1"] { background-color: var(--pw-focus-bg) !important; color: var(--pw-fg) !important; }`,
    `#${PROJECT_MENU_ID} button[role="option"][aria-selected="true"]:hover, #${PROJECT_MENU_ID} button[role="option"][aria-selected="true"][data-pw-kbd-active="1"], #${HOST_MENU_ID} button[role="menuitemradio"][aria-checked="true"]:hover, #${HOST_MENU_ID} button[role="menuitemradio"][aria-checked="true"][data-pw-kbd-active="1"] { background-color: color-mix(in srgb, var(--pw-accent, #916DB0) 20%, var(--pw-focus-bg, #252B33)) !important; color: var(--pw-fg) !important; }`,
    `#${PROJECT_MENU_ID} input:focus { border-color: var(--pw-accent) !important; }`,
    // Hide the internal Duty Bot workspace & paseo-watch-bot project rows from Paseo's left sidebar list.
    `[${ATTR_HIDDEN_WS}="1"] { display: none !important; }`,
    `html[${ATTR_MODE}="bot"] [${ATTR_HIDDEN_TABBAR}="1"] { display: none !important; }`,
    // Native panes have dynamic IDs. Hide their actual strips even if restored
    // deep inside a split, without closing tabs or touching unsaved files.
    `html[${ATTR_MODE}="bot"] :is(${NATIVE_TAB_ROW},[data-testid="workspace-tabs-scroll"],[data-testid="workspace-tab-switcher-trigger"],[data-testid="workspace-new-tab-button"]) { display: none !important; }`,
    `html[${ATTR_MODE}] [${ATTR_HEADER}="1"] > [${ATTR_HEADER_PART}="1"] { display: none !important; }`,
    `html[${ATTR_MODE}] #${BAR_ID}, html[${ATTR_MODE}] [data-testid="paseo-watch-dock-header"] { position: relative; user-select: none; }`,
    `#${BAR_ID} button, [data-testid="paseo-watch-dock-header"] button, [data-testid="paseo-watch-dock-header"] [role="button"], #${HOST_MENU_ID} button, #${PROJECT_MENU_ID} button { -webkit-app-region: no-drag; app-region: no-drag; }`,
    `html[${ATTR_MODE}="bot"] [data-testid="workspace-pane-main"] p, html[${ATTR_MODE}="bot"] [data-testid="workspace-pane-main"] li, html[${ATTR_MODE}="bot"] [data-testid="workspace-pane-main"] code, html[${ATTR_MODE}="bot"] [data-testid="workspace-pane-main"] pre { overflow-wrap: anywhere; word-break: break-word; max-width: 100%; }`,
    `html[${ATTR_MODE}="bot"] [data-testid="workspace-pane-main"] pre { white-space: pre-wrap; overflow-x: auto; }`,
    `#${BAR_ID} { --pw-control-height: 26px; --pw-tab-height: 20px; --pw-host-width: 150px; --pw-project-width: 168px; }`,
    `@media (min-width: 640px) and (max-width: 899.98px) { #${BAR_ID} { --pw-project-width: 128px; --pw-host-width: 128px; } #${BAR_ID} [data-testid="paseo-watch-project-filter"] { padding: 0 5px; gap: 4px; } #${BAR_ID} [aria-haspopup="menu"] { padding: 0 6px !important; gap: 3px !important; } }`,
    `#${BAR_ID} > button:first-child { width: var(--pw-control-height) !important; height: var(--pw-control-height) !important; padding: 0; margin: 0; line-height: 0; color: var(--pw-muted); }`,
    `#${BAR_ID} > button:first-child[hidden] { display: none !important; }`,
    `#${BAR_ID} [role="tablist"], #${BAR_ID} [aria-haspopup="menu"] { height: var(--pw-control-height) !important; background-color: var(--pw-surface); border-color: var(--pw-border); }`,
    `#${BAR_ID} [role="tab"] { height: var(--pw-tab-height) !important; line-height: var(--pw-tab-height) !important; background: transparent; color: var(--pw-muted); font-weight: 400; font-variant-numeric: tabular-nums; }`,
    `#${BAR_ID} [aria-selected="true"] { background: var(--pw-focus-bg) !important; color: var(--pw-fg); font-weight: 600; }`,
    `#${BAR_ID} [aria-haspopup="menu"] { display: flex !important; flex: 0 0 var(--pw-host-width) !important; width: var(--pw-host-width) !important; min-width: var(--pw-host-width) !important; max-width: var(--pw-host-width) !important; justify-content: flex-start !important; overflow: hidden !important; color: var(--pw-fg); }`,
    `#${BAR_ID} [aria-haspopup="menu"] [data-pw-host-icon="1"] { display: none; flex: 0 0 auto; align-items: center; justify-content: center; width: 13px; height: 13px; line-height: 0; color: var(--pw-muted); }`,
    `#${BAR_ID} [aria-haspopup="menu"] [data-pw-host-label="1"] { flex: 1 1 0%; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }`,
    `#${BAR_ID} [aria-haspopup="menu"][hidden] { display: none !important; }`,
    // Project filter wraps into a dedicated 30px strip on <640px mobile.
    `#${BAR_ID} [data-testid="paseo-watch-project-wrap"] { flex: 0 0 var(--pw-project-width); width: var(--pw-project-width); min-width: var(--pw-project-width); max-width: var(--pw-project-width); display: flex; align-items: center; overflow: hidden; }`,
    `#${BAR_ID} [data-testid="paseo-watch-project-wrap"][hidden] { display: none !important; }`,
    `#${BAR_ID} [data-testid="paseo-watch-project-filter"] { flex: 1 1 0%; width: auto; min-width: 0; max-width: none; height: var(--pw-control-height) !important; padding: 0 7px; margin: 0; display: flex; align-items: center; justify-content: flex-start; gap: 5px; overflow: hidden; border: 1px solid var(--pw-border); background-color: var(--pw-surface); color: var(--pw-fg); font-size: 11.5px; font-weight: 500; white-space: nowrap; }`,
    `#${BAR_ID} [data-testid="paseo-watch-project-filter"] [data-pw-project-text="1"] { flex: 1 1 0%; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }`,
    `#${BAR_ID} [data-testid="paseo-watch-project-filter"]:hover { background-color: var(--pw-focus-bg); border-color: var(--pw-muted); }`,
    `#${BAR_ID} [data-testid="paseo-watch-project-filter"][data-active="1"] { background-color: var(--pw-focus-bg); border-color: var(--pw-accent); color: var(--pw-fg); font-weight: 600; }`,
    `#${BAR_ID} [data-testid="paseo-watch-project-clear"] { flex: 0 0 var(--pw-control-height); width: var(--pw-control-height); height: var(--pw-control-height) !important; padding: 0; margin: 0; line-height: 0; display: flex; align-items: center; justify-content: center; border: 1px solid var(--pw-accent); border-left: none; background-color: var(--pw-focus-bg); color: var(--pw-muted); }`,
    `#${BAR_ID} [data-testid="paseo-watch-project-clear"]:hover { color: var(--pw-fg); }`,
    `#${BAR_ID} [data-testid="paseo-watch-project-clear"][hidden] { display: none !important; }`,
    // Mobile (<640px): keep Row 1 crisp with [≡] [星台对话 | 待关注 N] [ServerIcon ▾] (zero ellipsis on tabs/host) and place Project Filter on a slim full-width Row 2.
    `@media (max-width: 639.98px) {`,
    `  html[${ATTR_MODE}] [data-testid="floating-header"] { background-color: var(--pw-surface) !important; border-bottom: 1px solid var(--pw-border) !important; }`,
    `  html[${ATTR_MODE}] [${ATTR_HEADER}="1"] { background-color: var(--pw-surface) !important; min-width: 0; position: relative; height: auto !important; min-height: 44px !important; padding-top: 6px !important; padding-bottom: 6px !important; align-items: center !important; }`,
    `  html[${ATTR_MODE}] [data-testid="floating-header"] [${ATTR_HEADER}="1"] { padding-top: 2px !important; padding-bottom: 8px !important; }`,
    `  #${BAR_ID} { --pw-control-height: 32px; --pw-tab-height: 26px; --pw-host-width: 44px; --pw-project-width: 100%; flex-wrap: wrap !important; row-gap: 6px !important; column-gap: 6px !important; }`,
    `  #${BAR_ID} > button:first-child { order: 1; }`,
    `  #${BAR_ID} [role="tablist"] { order: 2; }`,
    `  #${BAR_ID} [role="tab"] { padding: 0 6px !important; font-size: 12.5px !important; }`,
    `  #${BAR_ID} [aria-haspopup="menu"] { order: 3; flex: 0 0 var(--pw-host-width) !important; width: var(--pw-host-width) !important; min-width: var(--pw-host-width) !important; max-width: var(--pw-host-width) !important; justify-content: center !important; padding: 0 7px !important; gap: 3px !important; }`,
    `  #${BAR_ID} [aria-haspopup="menu"] [data-pw-host-icon="1"] { display: inline-flex !important; }`,
    `  #${BAR_ID} [aria-haspopup="menu"] [data-pw-host-label="1"] { display: none !important; }`,
    `  #${BAR_ID} [data-testid="paseo-watch-project-wrap"] { order: 10; flex: 1 0 100% !important; width: 100% !important; min-width: 100% !important; max-width: 100% !important; overflow: hidden !important; }`,
    `  #${BAR_ID} [data-testid="paseo-watch-project-filter"] { flex: 1 1 0% !important; width: auto !important; min-width: 0 !important; max-width: none !important; height: 30px !important; padding: 0 10px !important; justify-content: flex-start !important; gap: 6px !important; font-size: 12px !important; }`,
    `  #${BAR_ID} [data-testid="paseo-watch-project-filter"] [data-pw-project-text="1"] { display: block !important; flex: 1 1 0% !important; min-width: 0 !important; text-align: left !important; }`,
    `  #${BAR_ID} [data-testid="paseo-watch-project-filter"] [data-pw-project-chevron="1"] { display: inline-flex !important; margin-left: auto; }`,
    `  #${BAR_ID} [data-testid="paseo-watch-project-clear"] { flex: 0 0 30px !important; width: 30px !important; height: 30px !important; }`,
    `}`,
    // Floating selection & hover quote buttons (P0-1, P1-7) — write directly into Paseo native composer, zero second input box
    `#${SEL_QUOTE_ID} { position: fixed; z-index: 99980; height: 26px; padding: 0 9px; display: none; align-items: center; justify-content: center; gap: 5px; border: 1px solid var(--pw-accent); background-color: var(--pw-focus-bg); color: var(--pw-fg); font-size: 11.5px; font-weight: 600; white-space: nowrap; transform-origin: bottom center; }`,
    `#${SEL_QUOTE_ID}[data-pw-state="open"] { animation: pwWebSelFloatEnter 195ms cubic-bezier(0.22, 1, 0.36, 1) both; }`,
    `#${SEL_QUOTE_ID}[data-pw-state="closing"] { animation: pwWebSelFloatExit 165ms cubic-bezier(0.4, 0, 0.2, 1) forwards; pointer-events: none; }`,
    `#${SEL_QUOTE_ID}:hover { background-color: var(--pw-accent); border-color: var(--pw-accent); color: var(--pw-accent-fg); }`,
    `#${SEL_QUOTE_ID}:focus-visible { background-color: var(--pw-focus-bg); border-color: var(--pw-fg); color: var(--pw-fg); }`,
    `#${HOVER_QUOTE_ID} { position: fixed; z-index: 99970; width: 24px; height: 24px; padding: 0; margin: 0; line-height: 0; display: none; align-items: center; justify-content: center; border: 1px solid var(--pw-border); background-color: var(--pw-surface); color: var(--pw-muted); transform-origin: top right; }`,
    `#${HOVER_QUOTE_ID}[data-pw-state="open"] { animation: pwWebFloatEnter 190ms cubic-bezier(0.22, 1, 0.36, 1) both; }`,
    `#${HOVER_QUOTE_ID}[data-pw-state="closing"] { animation: pwWebFloatExit 165ms cubic-bezier(0.4, 0, 0.2, 1) forwards; pointer-events: none; }`,
    `#${HOVER_QUOTE_ID}:hover { background-color: var(--pw-focus-bg); border-color: var(--pw-accent); color: var(--pw-fg); }`,
    `#${HOVER_QUOTE_ID}:focus-visible { background-color: var(--pw-focus-bg); border-color: var(--pw-accent); color: var(--pw-fg); }`,
    // Restrained non-blocking status notice (zero outline, zero box-shadow, theme-inheriting)
    `#${NOTICE_ID} { position: fixed; z-index: 99985; max-width: min(360px, calc(100vw - 24px)); padding: 6px 10px; display: none; align-items: center; gap: 6px; border: 1px solid var(--pw-border); background-color: var(--pw-surface); color: var(--pw-fg); font-size: 12px; line-height: 1.4; pointer-events: none; outline: 0 none !important; box-shadow: none !important; }`,
    `#${NOTICE_ID}[data-pw-state="open"] { animation: pwWebNoticeEnter 190ms cubic-bezier(0.22, 1, 0.36, 1) both; }`,
    `#${NOTICE_ID}[data-pw-state="closing"] { animation: pwWebNoticeExit 145ms cubic-bezier(0.4, 0, 1, 1) forwards; }`,
    `#${NOTICE_ID}[data-variant="error"] { border-color: var(--pw-danger); }`,
    `#${NOTICE_ID}[data-variant="error"] .pw-notice-icon { color: var(--pw-danger); }`,
    `#${NOTICE_ID}[data-variant="info"] { border-color: var(--pw-accent); }`,
    `#${NOTICE_ID}[data-variant="info"] .pw-notice-icon { color: var(--pw-accent); }`,
    `#${NOTICE_ID} .pw-notice-text { min-width: 0; overflow-wrap: anywhere; }`,
    // Zero-intrusion project focused view: replace ONLY the native chat scroll branch so Paseo's native composer & attachments stay 100% visible across desktop & mobile
    `html[${ATTR_MODE}="bot"][${ATTR_PROJECT_ACTIVE}="1"] [${ATTR_PROJECT_HOST}="1"] { display: flex !important; flex-direction: column !important; min-height: 0 !important; min-width: 0 !important; }`,
    `html[${ATTR_MODE}="bot"][${ATTR_PROJECT_ACTIVE}="1"] [${ATTR_STREAM_BRANCH}="1"] { display: none !important; }`,
    `html[${ATTR_MODE}="bot"][${ATTR_PROJECT_ACTIVE}="1"] [${ATTR_FLOATING_OVERLAY}="1"] { padding-bottom: 0 !important; }`,
    `html[${ATTR_MODE}="bot"][${ATTR_PROJECT_ACTIVE}="1"] [${ATTR_FLOATING_OVERLAY}="1"] > :not([data-testid="floating-header"]) { display: none !important; }`,
    `#${PROJECT_THREAD_ID} { flex: 1 1 0%; width: 100%; min-height: 0; min-width: 0; padding-top: var(--pw-pt-top-inset, 0px); display: flex; flex-direction: column; background-color: var(--pw-surface0); color: var(--pw-fg); overflow: hidden; }`,
    `#${PROJECT_THREAD_ID}[data-pw-pt-layout="fixed"] { position: fixed; top: var(--pw-pt-fixed-top, 56px); left: var(--pw-pt-fixed-left, 0px); width: var(--pw-pt-fixed-width, 100%); bottom: var(--pw-pt-fixed-bottom, 0px); padding-top: 0; z-index: 9000; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-bar { flex: 0 0 auto; height: 38px; padding: 0 14px; display: flex; align-items: center; justify-content: space-between; gap: 8px; background-color: var(--pw-surface); border-bottom: 1px solid var(--pw-border); }`,
    `@media (max-width: 639.98px) { #${PROJECT_THREAD_ID} .pw-pt-bar { height: 34px; padding: 0 12px; } #${PROJECT_THREAD_ID} .pw-pt-scroll { padding: 12px; } }`,
    `#${PROJECT_THREAD_ID} .pw-pt-bar-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 auto; overflow: hidden; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-meta { font-size: 12px; font-weight: 500; color: var(--pw-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; font-variant-numeric: tabular-nums; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-dec { flex: 0 0 auto; font-size: 11px; font-weight: 600; color: var(--pw-accent); border: 1px solid var(--pw-accent); padding: 1px 6px; white-space: nowrap; background-color: var(--pw-surface0); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-dec[hidden] { display: none !important; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-bar-right { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }`,
    `[data-pw-pt-system-actions] { position: relative; } [data-pw-pt-system-actions][hidden], #paseo-watch-project-actions[hidden] { display: none !important; }`,
    `#paseo-watch-project-actions { position: absolute; right: 0; top: calc(100% + 4px); z-index: 2; padding: 4px; border: 1px solid var(--pw-border); background: var(--pw-surface); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-sys-btn { flex: 0 0 auto; height: 26px; padding: 0 8px; margin: 0; display: inline-flex; align-items: center; justify-content: center; gap: 4px; border: 1px solid var(--pw-border); background-color: var(--pw-surface0); color: var(--pw-muted); font-size: 11.5px; font-weight: 500; line-height: 1; white-space: nowrap; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-sys-btn[hidden] { display: none !important; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-sys-btn:not(:disabled):hover { background-color: var(--pw-focus-bg); color: var(--pw-fg); border-color: var(--pw-muted); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-sys-btn[data-active="1"] { background-color: var(--pw-focus-bg); color: var(--pw-fg); border-color: var(--pw-accent); font-weight: 600; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-icon-btn { width: 26px; height: 26px; padding: 0; margin: 0; line-height: 0; display: flex; align-items: center; justify-content: center; border: 1px solid var(--pw-border); background-color: var(--pw-surface0); color: var(--pw-muted); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-icon-btn:not(:disabled):hover { background-color: var(--pw-focus-bg); color: var(--pw-fg); border-color: var(--pw-muted); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-scroll { flex: 1 1 0%; min-height: 0; overflow-y: auto; padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-scroll[data-pw-enter="1"] { animation: pwWebViewEnter 190ms cubic-bezier(0.22, 1, 0.36, 1) backwards; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-partial { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 14px; border-bottom: 1px solid var(--pw-border); background-color: var(--pw-surface); font-size: 11.5px; color: var(--pw-muted); animation: pwWebBodyReveal 170ms cubic-bezier(0.22, 1, 0.36, 1) backwards; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-partial[hidden] { display: none !important; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-partial-left { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 auto; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-partial-btn { flex: 0 0 auto; height: 24px; padding: 0 8px; border: 1px solid var(--pw-border); background-color: var(--pw-surface0); color: var(--pw-fg); font-size: 11.5px; font-weight: 500; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-partial-btn:not(:disabled):hover { background-color: var(--pw-focus-bg); border-color: var(--pw-muted); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-state { margin: auto; max-width: 380px; width: 100%; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 28px 16px; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-state-title { font-size: 13.5px; font-weight: 600; color: var(--pw-fg); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-state-hint { font-size: 12px; line-height: 1.55; color: var(--pw-muted); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-state-actions { width: 100%; max-width: 280px; display: flex; align-items: center; gap: 8px; margin-top: 4px; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-state-btn { flex: 1 1 0%; min-width: 0; height: 30px; padding: 0 12px; display: inline-flex; align-items: center; justify-content: center; border: 1px solid var(--pw-border); background-color: var(--pw-surface); color: var(--pw-fg); font-size: 12px; font-weight: 500; white-space: nowrap; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-state-btn:not(:disabled):hover { background-color: var(--pw-focus-bg); border-color: var(--pw-accent); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-more { align-self: center; height: 28px; padding: 0 14px; border: 1px solid var(--pw-border); background-color: var(--pw-surface); color: var(--pw-muted); font-size: 12px; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-more:not(:disabled):hover { color: var(--pw-fg); background-color: var(--pw-focus-bg); border-color: var(--pw-muted); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-row { contain: layout style; border: 1px solid var(--pw-border); background-color: var(--pw-surface); padding: 9px 11px; display: flex; flex-direction: column; gap: 6px; min-width: 0; transition: border-color 120ms ease, background-color 120ms ease; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-row[data-pw-card="1"] { padding: 0; gap: 0; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-row[data-watch-role="user"] { background-color: var(--pw-focus-bg); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-row-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 22px; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-head-right { position: relative; display: flex; align-items: center; justify-content: flex-end; min-height: 22px; flex: 0 0 auto; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-role { font-size: 11.5px; font-weight: 600; color: var(--pw-accent); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-row[data-watch-role="user"] .pw-pt-role { color: var(--pw-fg); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-time { font-size: 11px; color: var(--pw-muted); font-variant-numeric: tabular-nums; transition: opacity 180ms cubic-bezier(0.22, 1, 0.36, 1); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-row-actions { position: absolute; right: 0; top: 50%; transform: translate(5px, -50%); display: flex; align-items: center; opacity: 0; pointer-events: none; transition: opacity 190ms cubic-bezier(0.22, 1, 0.36, 1), transform 190ms cubic-bezier(0.22, 1, 0.36, 1); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-row:hover .pw-pt-row-actions, #${PROJECT_THREAD_ID} .pw-pt-row:focus-within .pw-pt-row-actions { opacity: 1; transform: translate(0, -50%); pointer-events: auto; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-row:hover .pw-pt-head-right .pw-pt-time, #${PROJECT_THREAD_ID} .pw-pt-row:focus-within .pw-pt-head-right .pw-pt-time { opacity: 0; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-quote-btn { width: 22px; height: 22px; padding: 0; margin: 0; line-height: 0; display: flex; align-items: center; justify-content: center; border: 1px solid var(--pw-border); background-color: var(--pw-surface0); color: var(--pw-muted); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-quote-btn:hover { background-color: var(--pw-focus-bg); color: var(--pw-fg); border-color: var(--pw-accent); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-quote { width: 100%; text-align: left; padding: 6px 8px; border: 1px solid var(--pw-border); background-color: var(--pw-surface0); color: var(--pw-muted); display: flex; flex-direction: column; gap: 3px; font-size: 11.5px; line-height: 1.45; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-quote:hover { border-color: var(--pw-accent); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-quote-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11px; color: var(--pw-accent); font-weight: 600; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-quote-jump { display: inline-flex; align-items: center; gap: 3px; color: var(--pw-muted); font-weight: 500; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-quote:hover .pw-pt-quote-jump, #${PROJECT_THREAD_ID} .pw-pt-quote:focus-visible .pw-pt-quote-jump { color: var(--pw-fg); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-body { font-size: 13px; line-height: 1.6; color: var(--pw-fg); overflow-wrap: anywhere; word-break: break-word; user-select: text; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-card-head { position: relative; display: flex; align-items: center; width: 100%; min-width: 0; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-card-strip { flex: 1 1 auto; min-width: 0; min-height: 32px; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 11px; background: transparent; color: var(--pw-fg); text-align: left; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-card-strip:hover { background-color: var(--pw-focus-bg); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-card-left { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 auto; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-card-icon { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-card-tag { font-size: 11.5px; font-weight: 600; white-space: nowrap; flex: 0 0 auto; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-card-primary { font-size: 12px; font-weight: 500; color: var(--pw-fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1 1 auto; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-card-snip { font-size: 11.5px; font-weight: 400; color: var(--pw-muted); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-card-right { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-card-time { font-size: 11px; color: var(--pw-muted); font-variant-numeric: tabular-nums; transition: opacity 140ms ease; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-card-chevron { display: inline-flex; align-items: center; justify-content: center; color: var(--pw-muted); transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1), color 140ms ease; transform: rotate(0deg); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-row[data-expanded="1"] .pw-pt-card-chevron, #${PROJECT_THREAD_ID} .pw-pt-decision[data-expanded="1"] .pw-pt-card-chevron { transform: rotate(180deg); color: var(--pw-fg); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-card-actions { position: absolute; right: 28px; top: 50%; transform: translate(5px, -50%); display: flex; align-items: center; opacity: 0; pointer-events: none; transition: opacity 190ms cubic-bezier(0.22, 1, 0.36, 1), transform 190ms cubic-bezier(0.22, 1, 0.36, 1); z-index: 4; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-row:hover .pw-pt-card-actions, #${PROJECT_THREAD_ID} .pw-pt-row:focus-within .pw-pt-card-actions { opacity: 1; transform: translate(0, -50%); pointer-events: auto; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-row:hover .pw-pt-card-time, #${PROJECT_THREAD_ID} .pw-pt-row:focus-within .pw-pt-card-time { opacity: 0; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-card-body { border-top: 1px solid var(--pw-border); background-color: var(--pw-surface0); padding: 9px 11px; font-size: 12.5px; line-height: 1.55; color: var(--pw-fg); overflow-wrap: anywhere; user-select: text; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-card-body:not([hidden]) { animation: pwWebBodyReveal 195ms cubic-bezier(0.22, 1, 0.36, 1) backwards; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-card-body[hidden] { display: none !important; }`,
    `@media (pointer: coarse), (hover: none), (max-width: 639.98px) { #${PROJECT_THREAD_ID} .pw-pt-row-actions, #${PROJECT_THREAD_ID} .pw-pt-card-actions { position: static; transform: none; opacity: 1; pointer-events: auto; margin-left: 6px; } #${PROJECT_THREAD_ID} .pw-pt-card-actions { margin-right: 8px; } #${PROJECT_THREAD_ID} .pw-pt-row:hover .pw-pt-head-right .pw-pt-time, #${PROJECT_THREAD_ID} .pw-pt-row:focus-within .pw-pt-head-right .pw-pt-time, #${PROJECT_THREAD_ID} .pw-pt-row:hover .pw-pt-card-time, #${PROJECT_THREAD_ID} .pw-pt-row:focus-within .pw-pt-card-time { opacity: 1; } }`,
    `@media (prefers-reduced-motion: reduce) { #${HOST_MENU_ID}, #${PROJECT_MENU_ID}, #${SEL_QUOTE_ID}, #${HOVER_QUOTE_ID}, #${NOTICE_ID}, [data-pw-view-enter="1"], [data-pw-msg-flash="1"], #${PROJECT_THREAD_ID} .pw-pt-scroll, #${PROJECT_THREAD_ID} .pw-pt-partial, #${PROJECT_THREAD_ID} .pw-pt-card-body, #${PROJECT_THREAD_ID} .pw-pt-decision-body, html[${ATTR_MODE}="bot"] [data-testid="composer-plugin-resource-attachment-pill"], html[${ATTR_MODE}="bot"] [data-testid="composer-image-attachment-pill"], html[${ATTR_MODE}="bot"] [data-attachment-source="paseo-watch:watch-quote"], html[${ATTR_MODE}="bot"] .paseo-att-pill, [data-testid="paseo-watch-quote-pill"] { animation: none !important; } #${BAR_ID} button, #${HOST_MENU_ID} button, #${PROJECT_MENU_ID} button, #${SEL_QUOTE_ID}, #${HOVER_QUOTE_ID}, #${PROJECT_THREAD_ID} button, #${BAR_ID} [data-pw-project-chevron="1"], #${BAR_ID} [data-pw-host-chevron="1"], #${PROJECT_THREAD_ID} .pw-pt-card-chevron, #${PROJECT_THREAD_ID} .pw-pt-row-actions, #${PROJECT_THREAD_ID} .pw-pt-card-actions, #${PROJECT_THREAD_ID} .pw-pt-time, #${PROJECT_THREAD_ID} .pw-pt-card-time { transition: none !important; } }`,
    // Safe Markdown styles inside Web Project Focused View
    `#${PROJECT_THREAD_ID} .pw-md-p { margin: 0 0 6px; }`,
    `#${PROJECT_THREAD_ID} .pw-md-p:last-child, #${PROJECT_THREAD_ID} .pw-md-list:last-child, #${PROJECT_THREAD_ID} .pw-md-pre:last-child, #${PROJECT_THREAD_ID} .pw-md-quote:last-child, #${PROJECT_THREAD_ID} .pw-md-h:last-child { margin-bottom: 0; }`,
    `#${PROJECT_THREAD_ID} .pw-md-h { font-weight: 600; color: var(--pw-fg); margin: 4px 0 6px; line-height: 1.4; }`,
    `#${PROJECT_THREAD_ID} .pw-md-h1 { font-size: 15px; }`,
    `#${PROJECT_THREAD_ID} .pw-md-h2 { font-size: 14px; }`,
    `#${PROJECT_THREAD_ID} .pw-md-h3 { font-size: 13px; }`,
    `#${PROJECT_THREAD_ID} .pw-md-list { margin: 0 0 6px; padding-left: 18px; }`,
    `#${PROJECT_THREAD_ID} .pw-md-list li { margin: 2px 0; }`,
    `#${PROJECT_THREAD_ID} .pw-md-code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; padding: 1px 4px; background-color: var(--pw-surface0); border: 1px solid var(--pw-border); }`,
    `#${PROJECT_THREAD_ID} .pw-md-pre { margin: 4px 0 6px; padding: 8px 10px; background-color: var(--pw-surface0); border: 1px solid var(--pw-border); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.5; white-space: pre-wrap; overflow-x: auto; }`,
    `#${PROJECT_THREAD_ID} .pw-md-quote { margin: 4px 0 6px; padding: 6px 9px; background-color: var(--pw-surface0); border: 1px solid var(--pw-border); color: var(--pw-muted); font-size: 12.5px; }`,
    `#${PROJECT_THREAD_ID} .pw-md-link { color: var(--pw-accent); text-decoration: underline; }`,
    `#${PROJECT_THREAD_ID} .pw-md-link:focus-visible { background-color: var(--pw-focus-bg); color: var(--pw-fg); }`,
    // Inline media cards & decision records inside Web Project Focused View
    `#${PROJECT_THREAD_ID} .pw-pt-rich-root { display: flex; flex-direction: column; gap: 8px; min-width: 0; max-width: 100%; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-card { border: 1px solid var(--pw-border); background-color: var(--pw-surface); min-width: 0; max-width: 100%; overflow: hidden; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 32px; padding: 5px 10px; background-color: var(--pw-focus-bg); border-bottom: 1px solid var(--pw-border); min-width: 0; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-head-left { display: flex; align-items: center; gap: 6px; flex: 1 1 auto; min-width: 0; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-icon { display: inline-flex; align-items: center; justify-content: center; color: var(--pw-muted); flex: 0 0 auto; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-title { font-size: 12px; font-weight: 600; color: var(--pw-fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-head-right { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-kind { font-size: 11px; font-weight: 500; color: var(--pw-muted); white-space: nowrap; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-actions { display: flex; align-items: center; gap: 4px; flex: 0 0 auto; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-icon-btn { width: 24px; height: 24px; padding: 0; margin: 0; line-height: 0; display: flex; align-items: center; justify-content: center; border: 1px solid transparent; background: transparent; color: var(--pw-muted); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-icon-btn:hover { background-color: var(--pw-surface); border-color: var(--pw-border); color: var(--pw-fg); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-dl-btn { height: 24px; padding: 0 7px; margin: 0; display: inline-flex; align-items: center; justify-content: center; gap: 4px; border: 1px solid var(--pw-border); background: transparent; color: var(--pw-muted); font-size: 11px; font-weight: 600; white-space: nowrap; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-dl-btn:hover { background-color: var(--pw-surface); border-color: var(--pw-accent); color: var(--pw-fg); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-body { background-color: var(--pw-surface0); min-width: 0; max-width: 100%; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-loading { padding: 14px 12px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-loading[data-image="1"] { min-height: 120px; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-loading-row { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--pw-muted); font-variant-numeric: tabular-nums; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-progress { width: 100%; max-width: 220px; height: 2px; background-color: var(--pw-focus-bg); overflow: hidden; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-progress-fill { height: 100%; width: 0%; background-color: var(--pw-accent); transition: width 120ms ease; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-status { padding: 10px 12px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-status-left { display: flex; align-items: center; gap: 7px; flex: 1 1 160px; min-width: 0; font-size: 12px; line-height: 1.45; color: var(--pw-muted); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-status-btns { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; flex: 0 0 auto; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-inline-btn { height: 26px; padding: 0 9px; margin: 0; display: inline-flex; align-items: center; justify-content: center; gap: 5px; border: 1px solid var(--pw-border); background-color: var(--pw-surface); color: var(--pw-fg); font-size: 11.5px; font-weight: 600; white-space: nowrap; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-media-inline-btn:hover { background-color: var(--pw-focus-bg); border-color: var(--pw-accent); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-decisions { display: flex; flex-direction: column; gap: 6px; min-width: 0; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-decision { border: 1px solid var(--pw-border); background-color: var(--pw-surface); min-width: 0; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-decision[data-decision-status="open"], #${PROJECT_THREAD_ID} .pw-pt-decision[data-decision-status="resolving"] { border-color: var(--pw-accent); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-decision-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 10px; min-width: 0; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-decision-left { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 auto; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-decision-tag { font-size: 11px; font-weight: 600; white-space: nowrap; flex: 0 0 auto; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-decision-title { font-size: 12px; font-weight: 600; color: var(--pw-fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-decision-right { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-decision-locate { height: 22px; padding: 0 6px; display: inline-flex; align-items: center; gap: 3px; border: 1px solid var(--pw-border); background-color: var(--pw-surface0); color: var(--pw-muted); font-size: 11px; font-weight: 500; white-space: nowrap; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-decision-locate:hover { background-color: var(--pw-focus-bg); color: var(--pw-fg); border-color: var(--pw-accent); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-decision-body { border-top: 1px solid var(--pw-border); background-color: var(--pw-surface0); padding: 7px 10px; display: flex; flex-direction: column; gap: 5px; font-size: 12px; line-height: 1.5; color: var(--pw-muted); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-decision-body:not([hidden]) { animation: pwWebBodyReveal 180ms cubic-bezier(0.22, 1, 0.36, 1) backwards; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-decision-body[hidden] { display: none !important; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-decision-opts { display: flex; flex-wrap: wrap; gap: 5px; }`,
    `#${PROJECT_THREAD_ID} .pw-pt-decision-opt { font-size: 11px; padding: 2px 6px; border: 1px solid var(--pw-border); background-color: var(--pw-surface); color: var(--pw-fg); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-decision-opt[data-recommended="1"] { border-color: var(--pw-accent); color: var(--pw-accent); }`,
    `#${PROJECT_THREAD_ID} .pw-pt-decision-note { font-size: 11.5px; color: var(--pw-fg); }`,
    `[data-pw-msg-flash="1"] { outline: none !important; box-shadow: none !important; animation: pwWebMsgLocateGlow 1850ms cubic-bezier(0.22, 1, 0.36, 1) forwards !important; }`,
    // In wide layout (split expanded OR dock collapsed by user), hide top view-switcher tabs cleanly while preserving title + dock toggle + settings button; restore tabs automatically when narrow.
    `html[${ATTR_WIDE}="1"] #${BAR_ID} [role="tablist"] { display: none !important; }`,
    `#${BAR_ID} [data-testid="paseo-watch-split-title"] { flex: 1 1 0%; min-width: 0; font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }`,
    `#${BAR_ID} [data-testid="paseo-watch-dock-toggle"] { flex: 0 0 auto; min-width: var(--pw-control-height); height: var(--pw-control-height) !important; display: none; align-items: center; justify-content: center; gap: 4px; border-width: 1px; border-style: solid; padding: 0 6px; margin: 0; background-color: var(--pw-surface); border-color: var(--pw-border); color: var(--pw-muted); font-size: 11.5px; font-weight: 600; line-height: 1; white-space: nowrap; }`,
    `#${BAR_ID} [data-testid="paseo-watch-dock-toggle"]:hover { color: var(--pw-fg, inherit) !important; background-color: var(--pw-focus-bg, transparent) !important; }`,
    `#${BAR_ID} [data-testid="paseo-watch-dock-toggle"][data-collapsed="1"] { color: var(--pw-fg); border-color: var(--pw-border); }`,
    `#${BAR_ID} [data-testid="paseo-watch-dock-toggle"] [data-testid="paseo-watch-dock-toggle-badge"] { font-size: 11px; font-weight: 600; color: var(--pw-accent); }`,
    `#${BAR_ID} [data-testid="paseo-watch-dock-toggle"] [data-testid="paseo-watch-dock-toggle-badge"][hidden] { display: none !important; }`,
    `#${BAR_ID} [data-testid="paseo-watch-split-settings"] { flex: 0 0 auto; width: var(--pw-control-height); height: var(--pw-control-height); display: none; align-items: center; justify-content: center; border-width: 1px; border-style: solid; padding: 0; margin: 0; line-height: 0; }`,
    `#${BAR_ID} [data-testid="paseo-watch-split-settings"]:hover { color: var(--pw-fg, inherit) !important; background-color: var(--pw-focus-bg, transparent) !important; }`,
    `#${BAR_ID} [data-testid="paseo-watch-split-title"] { color: var(--pw-fg); }`,
    `html[${ATTR_WIDE}="1"] #${BAR_ID} [data-testid="paseo-watch-split-title"] { display: block !important; }`,
    `html[${ATTR_WIDE}="1"] #${BAR_ID} [data-testid="paseo-watch-dock-toggle"]:not([hidden]) { display: flex !important; }`,
    `#${BAR_ID} [data-testid="paseo-watch-split-settings"] { width: var(--pw-control-height) !important; height: var(--pw-control-height) !important; background-color: var(--pw-surface); border-color: var(--pw-border); color: var(--pw-muted); }`,
    `html[${ATTR_WIDE}="1"] #${BAR_ID} [data-testid="paseo-watch-split-settings"]:not([hidden]) { display: flex !important; }`,
    // A full-pane file viewer can unmount the workspace title altogether.
    `html[${ATTR_MODE}="bot"] #${BAR_ID}[data-pw-return-only] { position: fixed !important; top: 48px; left: 50%; transform: translateX(-50%); z-index: 1000; padding: 6px 10px; background: var(--pw-surface); border: 1px solid var(--pw-border); }`,
    `html[${ATTR_MODE}="bot"] #${BAR_ID}[data-pw-return-only] > :not([data-testid="paseo-watch-split-title"]) { display: none !important; }`,
    `#${BAR_ID}[data-pw-return-only] [data-testid="paseo-watch-split-title"] { display: block !important; }`,
    `html[${ATTR_MODE}] [data-testid="paseo-watch-dock-header"] { padding-right: var(--pw-dock-padding-right, 12px) !important; }`,
    // Leave the host row and safe-area wrappers intact. Only our own dock follows the measured row.
    `@media (min-width: 640px) {`,
    // The bar carries the window-controls clearance, so it must be the last flex item.
    `  #${BAR_ID} { order: 1; align-self: stretch; min-height: 0; }`,
    `  [${ATTR_HEADER}="1"] > :not([${ATTR_HEADER_PART}]):not(:empty) ~ #${BAR_ID} { padding-left: 8px; }`,
    `  #${BAR_ID} > * { box-sizing: border-box; max-height: 100%; }`,
    `  html[${ATTR_SPLIT}="1"] [data-testid="paseo-watch-queue-dock"] { isolation: isolate; }`,
    `  html[${ATTR_SPLIT}="1"] [data-testid="paseo-watch-dock-header"] { height: var(--pw-dock-header-height, 36px) !important; padding-top: var(--pw-dock-header-inset, 0px) !important; }`,
    // The queue replaces the explorer's own titlebar. Leave the resize edges and window controls clear.
    `  html[${ATTR_SPLIT}="1"] [${ATTR_DOCK_PATH}][data-testid="paseo-watch-queue-dock"] [data-testid="paseo-watch-dock-header"]::before { content: ""; position: absolute; inset: 4px var(--pw-dock-padding-right, 12px) 0 4px; pointer-events: none; -webkit-app-region: drag; app-region: drag; }`,
    `}`,
    // Keep only the explorer containing the queue visible in split mode.
    `html[${ATTR_MODE}="bot"] [data-testid="workspace-explorer-toggle"] { display: none !important; }`,
    `html[${ATTR_MODE}="bot"]:not([${ATTR_SPLIT}="1"]) [data-testid="workspace-explorer-sidebar"],`,
    `html[${ATTR_MODE}="bot"]:not([${ATTR_SPLIT}="1"]) [data-testid="file-explorer-backdrop"],`,
    `html[${ATTR_MODE}="bot"]:not([${ATTR_SPLIT}="1"]) [id^="file-explorer-gesture-host-"],`,
    `html[${ATTR_MODE}="bot"][${ATTR_SPLIT}="1"] [id^="file-explorer-gesture-host-"]:not([${ATTR_DOCK_PATH}]),`,
    `html[${ATTR_MODE}="bot"][${ATTR_SPLIT}="1"] [data-testid="workspace-explorer-sidebar"]:not([${ATTR_DOCK_PATH}]),`,
    `html[${ATTR_MODE}="bot"][${ATTR_SPLIT}="1"] [data-testid="file-explorer-backdrop"] { display: none !important; }`,
    `html[${ATTR_MODE}="bot"][${ATTR_SPLIT}="1"] [data-testid="workspace-explorer-sidebar"][${ATTR_DOCK_PATH}] > div:first-child:not([${ATTR_DOCK_PATH}]) { display: none !important; }`,
    `html[${ATTR_MODE}="bot"][${ATTR_SPLIT}="1"] [data-testid="workspace-pane-main"] { min-width: 360px !important; }`,
    // Respect host ResizableDockFrame inline drag width (never lock #file-explorer-gesture-host-* or ResizableDockFrame with !important width/min-width).
    // Allow intermediate flex wrappers to shrink down to the host width (prevent min-width:auto overflow at <=320px),
    // and ensure workspace-explorer-sidebar and its inner plugin wrappers fill 100% of the host-owned dock width with zero right gap.
    `html[${ATTR_MODE}="bot"][${ATTR_SPLIT}="1"] [id^="file-explorer-gesture-host-"][${ATTR_DOCK_PATH}] [${ATTR_DOCK_PATH}] { min-width: 0 !important; max-width: 100% !important; }`,
    `html[${ATTR_MODE}="bot"][${ATTR_SPLIT}="1"] [data-testid="workspace-explorer-sidebar"][${ATTR_DOCK_PATH}],`,
    `html[${ATTR_MODE}="bot"][${ATTR_SPLIT}="1"] [data-testid="workspace-explorer-sidebar"] [${ATTR_DOCK_PATH}] { width: 100% !important; min-width: 0 !important; max-width: 100% !important; flex: 1 1 auto !important; }`,
  ].join("\n");

  const bar = document.createElement("div");
  bar.id = BAR_ID;
  bar.setAttribute("role", "navigation");
  bar.setAttribute("aria-label", "观星台切换");
  Object.assign(bar.style, {
    position: "relative",
    flex: "1 1 0%",
    minWidth: "0",
    maxWidth: "100%",
    display: "flex",
    flexDirection: "row",
    alignItems: "center",
    gap: "8px",
    userSelect: "none",
  });

  const menuBtn = document.createElement("button");
  menuBtn.setAttribute("type", "button");
  menuBtn.setAttribute("aria-label", "切换侧边栏菜单");
  menuBtn.setAttribute("title", "菜单");
  Object.assign(menuBtn.style, {
    flex: "0 0 auto",
    width: "26px",
    height: "26px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "transparent",
    border: "none",
    outline: "none",
    margin: "0",
    padding: "0",
    cursor: "pointer",
  });
  menuBtn.innerHTML =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>';

  const group = document.createElement("div");
  group.setAttribute("role", "tablist");
  group.setAttribute("aria-label", "观星台视图");
  Object.assign(group.style, {
    flex: "1 1 0%",
    minWidth: "0",
    height: "26px",
    display: "flex",
    alignItems: "center",
    padding: "2px",
    gap: "2px",
    borderWidth: "1px",
    borderStyle: "solid",
  });

  const botBtn = document.createElement("button");
  botBtn.setAttribute("type", "button");
  botBtn.setAttribute("role", "tab");
  botBtn.setAttribute("aria-label", "切换到星台对话");
  botBtn.textContent = "星台对话";
  Object.assign(botBtn.style, {
    flex: "1 1 0%",
    minWidth: "0",
    height: "20px",
    lineHeight: "20px",
    padding: "0 8px",
    fontSize: "12px",
    border: "none",
    outline: "none",
    margin: "0",
    backgroundColor: "transparent",
    cursor: "pointer",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    textAlign: "center",
  });

  const queueBtn = document.createElement("button");
  queueBtn.setAttribute("type", "button");
  queueBtn.setAttribute("role", "tab");
  queueBtn.setAttribute("aria-label", "切换到待关注队列");
  queueBtn.textContent = "待关注";
  Object.assign(queueBtn.style, {
    flex: "1 1 0%",
    minWidth: "0",
    height: "20px",
    lineHeight: "20px",
    padding: "0 8px",
    fontSize: "12px",
    border: "none",
    outline: "none",
    margin: "0",
    backgroundColor: "transparent",
    cursor: "pointer",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    textAlign: "center",
  });

  const hostSwitchBtn = document.createElement("button");
  hostSwitchBtn.setAttribute("type", "button");
  hostSwitchBtn.setAttribute("aria-haspopup", "menu");
  hostSwitchBtn.setAttribute("aria-controls", HOST_MENU_ID);
  hostSwitchBtn.setAttribute("aria-expanded", "false");
  hostSwitchBtn.setAttribute("aria-label", "切换 Bot 主机");
  hostSwitchBtn.setAttribute("title", "切换观星 Bot 所在主机");
  Object.assign(hostSwitchBtn.style, {
    flex: "0 0 auto",
    minWidth: "0",
    height: "26px",
    padding: "0 7px",
    display: "none",
    alignItems: "center",
    justifyContent: "flex-start",
    gap: "4px",
    overflow: "hidden",
    borderWidth: "1px",
    borderStyle: "solid",
    outline: "none",
    margin: "0",
    fontSize: "11.5px",
    cursor: "pointer",
    whiteSpace: "nowrap",
  });
  const hostSwitchIcon = document.createElement("span");
  hostSwitchIcon.setAttribute("data-pw-host-icon", "1");
  hostSwitchIcon.setAttribute("aria-hidden", "true");
  hostSwitchIcon.innerHTML =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/></svg>';
  const hostSwitchLabel = document.createElement("span");
  hostSwitchLabel.setAttribute("data-pw-host-label", "1");
  Object.assign(hostSwitchLabel.style, {
    flex: "1 1 0%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: "0",
    textAlign: "left",
  });
  const hostSwitchChevron = document.createElement("span");
  hostSwitchChevron.setAttribute("data-pw-host-chevron", "1");
  Object.assign(hostSwitchChevron.style, {
    flex: "0 0 auto",
    display: "inline-flex",
    alignItems: "center",
  });
  hostSwitchChevron.innerHTML =
    '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';
  hostSwitchBtn.appendChild(hostSwitchIcon);
  hostSwitchBtn.appendChild(hostSwitchLabel);
  hostSwitchBtn.appendChild(hostSwitchChevron);

  const splitTitleEl = document.createElement("button");
  splitTitleEl.setAttribute("type", "button");
  splitTitleEl.setAttribute("title", "返回星台对话");
  splitTitleEl.setAttribute("data-testid", "paseo-watch-split-title");
  splitTitleEl.textContent = "观星台";
  Object.assign(splitTitleEl.style, {
    textAlign: "left",
    background: "transparent",
    padding: "0",
    flex: "1 1 0%",
    minWidth: "0",
    display: "none",
    fontSize: "13px",
    fontWeight: "600",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  });

  const dockToggleBtn = document.createElement("button");
  dockToggleBtn.setAttribute("type", "button");
  dockToggleBtn.setAttribute("data-testid", "paseo-watch-dock-toggle");
  dockToggleBtn.setAttribute("aria-label", "隐藏待关注侧栏");
  dockToggleBtn.setAttribute("title", "隐藏待关注侧栏");
  dockToggleBtn.setAttribute("aria-pressed", "true");
  Object.assign(dockToggleBtn.style, {
    flex: "0 0 auto",
    height: "26px",
    display: "none",
    alignItems: "center",
    justifyContent: "center",
    gap: "4px",
    borderWidth: "1px",
    borderStyle: "solid",
    outline: "none",
    margin: "0",
    padding: "0 6px",
    cursor: "pointer",
  });
  const dockToggleIcon = document.createElement("span");
  Object.assign(dockToggleIcon.style, {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "14px",
    height: "14px",
    lineHeight: "0",
    flex: "0 0 auto",
  });
  const DOCK_HIDE_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="0"/><line x1="15" y1="3" x2="15" y2="21"/><path d="m8 9 3 3-3 3"/></svg>';
  const DOCK_SHOW_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="0"/><line x1="15" y1="3" x2="15" y2="21"/><path d="m11 9-3 3 3 3"/></svg>';
  dockToggleIcon.innerHTML = DOCK_HIDE_SVG;
  const dockToggleBadge = document.createElement("span");
  dockToggleBadge.setAttribute("data-testid", "paseo-watch-dock-toggle-badge");
  dockToggleBadge.setAttribute("hidden", "");
  dockToggleBtn.appendChild(dockToggleIcon);
  dockToggleBtn.appendChild(dockToggleBadge);

  const settingsBtn = document.createElement("button");
  settingsBtn.setAttribute("type", "button");
  settingsBtn.setAttribute("data-testid", "paseo-watch-split-settings");
  settingsBtn.setAttribute("aria-label", "打开观星台设置");
  settingsBtn.setAttribute("title", "观星台设置");
  Object.assign(settingsBtn.style, {
    flex: "0 0 auto",
    width: "26px",
    height: "26px",
    display: "none",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: "1px",
    borderStyle: "solid",
    outline: "none",
    margin: "0",
    padding: "0",
    cursor: "pointer",
  });
  settingsBtn.innerHTML =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';

  const projectFilterWrap = document.createElement("div");
  projectFilterWrap.setAttribute("data-testid", "paseo-watch-project-wrap");
  projectFilterWrap.setAttribute("hidden", "");

  const projectFilterBtn = document.createElement("button");
  projectFilterBtn.setAttribute("type", "button");
  projectFilterBtn.setAttribute("data-testid", "paseo-watch-project-filter");
  projectFilterBtn.setAttribute("aria-haspopup", "listbox");
  projectFilterBtn.setAttribute("aria-expanded", "false");
  projectFilterBtn.setAttribute("aria-controls", "paseo-watch-project-options");
  projectFilterBtn.setAttribute("aria-label", "按项目筛选对话");
  projectFilterBtn.setAttribute("title", "按项目筛选");
  projectFilterBtn.setAttribute("data-active", "0");

  const projectFilterIcon = document.createElement("span");
  Object.assign(projectFilterIcon.style, {
    flex: "0 0 auto",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "12px",
    height: "12px",
    lineHeight: "0",
  });
  projectFilterIcon.innerHTML =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>';

  const projectFilterLabel = document.createElement("span");
  projectFilterLabel.setAttribute("data-pw-project-text", "1");
  projectFilterLabel.textContent = "全部项目";
  Object.assign(projectFilterLabel.style, {
    flex: "1 1 0%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: "0",
    textAlign: "left",
  });

  const projectFilterChevron = document.createElement("span");
  projectFilterChevron.setAttribute("data-pw-project-chevron", "1");
  Object.assign(projectFilterChevron.style, {
    flex: "0 0 auto",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
  });
  projectFilterChevron.innerHTML =
    '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';

  projectFilterBtn.appendChild(projectFilterIcon);
  projectFilterBtn.appendChild(projectFilterLabel);
  projectFilterBtn.appendChild(projectFilterChevron);

  const projectClearBtn = document.createElement("button");
  projectClearBtn.setAttribute("type", "button");
  projectClearBtn.setAttribute("data-testid", "paseo-watch-project-clear");
  projectClearBtn.setAttribute("aria-label", "清除项目筛选并返回全部项目");
  projectClearBtn.setAttribute("title", "返回全部项目");
  projectClearBtn.setAttribute("hidden", "");
  projectClearBtn.innerHTML =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

  projectFilterWrap.appendChild(projectFilterBtn);
  projectFilterWrap.appendChild(projectClearBtn);

  group.appendChild(botBtn);
  group.appendChild(queueBtn);
  bar.appendChild(menuBtn);
  bar.appendChild(splitTitleEl);
  bar.appendChild(group);
  bar.appendChild(projectFilterWrap);
  bar.appendChild(hostSwitchBtn);
  bar.appendChild(dockToggleBtn);
  bar.appendChild(settingsBtn);

  const entries = new Map<string, HostTabRegistration>(migratedEntries);
  let activeEntry: HostTabRegistration | null = null;
  let activeMode: "bot" | "queue" | null = null;
  let activeSplit = false;
  let dockCollapsed = readDockCollapsedPref();
  let lastExplorerCloseAt = 0;
  let lastAppliedDockIcon: "hide" | "show" = "hide";
  let mountedRow: DomElement | null = null;
  let taggedHeaderRow: DomElement | null = null;
  let taggedHeaderParts = new Set<DomElement>();
  let headerNeedsLookup = true;

  let appliedTheme: WebTopTabsTheme | undefined;
  let hostMenuEl: DomElement | null = null;
  let isRendering = false;
  let publishedMounted = false;
  const publishMounted = () => {
    const mounted = !disposedManager && Boolean(bar.isConnected && activeEntry);
    if (publishedMounted === mounted) return;
    publishedMounted = mounted;
    for (const listener of window.__paseoWatchTopTabsListeners ?? []) listener();
  };

  let dockPath = new Set<DomElement>();
  const syncDockPath = (docks?: DomNodeList) => {
    const next = new Set<DomElement>();
    for (const dock of Array.from(docks ?? [])) {
      if (isInsideInactiveRoute(dock)) continue;
      const boundary = dock.closest?.('[id^="file-explorer-gesture-host-"]') ??
        dock.closest?.('[data-testid="workspace-explorer-sidebar"]');
      if (!boundary) continue;
      for (let node: DomElement | null = dock; node; node = node.parentElement) {
        next.add(node);
        if (node === boundary) break;
      }
    }
    for (const node of dockPath) if (!next.has(node)) node.removeAttribute(ATTR_DOCK_PATH);
    for (const node of next) setAttrIfChanged(node, ATTR_DOCK_PATH, "1");
    dockPath = next;
  };

  const restoreHeaderSiblings = () => {
    removeAttrIfPresent(taggedHeaderRow, ATTR_HEADER);
    for (const part of taggedHeaderParts) part.removeAttribute(ATTR_HEADER_PART);
    taggedHeaderParts.clear();
    taggedHeaderRow = null;
  };

  const syncHeaderSiblings = (headerRow: DomElement) => {
    if (taggedHeaderRow !== headerRow) restoreHeaderSiblings();
    setAttrIfChanged(headerRow, ATTR_HEADER, "1");
    taggedHeaderRow = headerRow;

    // Compact mobile replaces the whole row. On desktop leave unrelated host controls alone.
    const mobile = (window.innerWidth || 1024) < 640;
    const parts = new Set<DomElement>();
    for (const child of Array.from(headerRow.children ?? [])) {
      if (child === bar) continue;
      if (mobile || child.matches?.(HEADER_PARTS) || child.querySelector?.(HEADER_PARTS)) {
        parts.add(child);
        setAttrIfChanged(child, ATTR_HEADER_PART, "1");
      }
    }
    for (const part of taggedHeaderParts) if (!parts.has(part)) part.removeAttribute(ATTR_HEADER_PART);
    taggedHeaderParts = parts;
  };

  let closingHostMenuEl: DomElement | null = null;
  let hostMenuCloseTimer: ReturnType<typeof setTimeout> | null = null;

  const closeHostMenu = (immediate = false) => {
    if (hostMenuCloseTimer) {
      clearTimeout(hostMenuCloseTimer);
      hostMenuCloseTimer = null;
    }
    if (closingHostMenuEl) {
      closingHostMenuEl.remove();
      closingHostMenuEl = null;
    }
    if (hostMenuEl) {
      const target = hostMenuEl;
      hostMenuEl = null;
      if (!immediate && document.activeElement && target.contains?.(document.activeElement)) hostSwitchBtn.focus?.({ preventScroll: true });
      target.setAttribute("inert", "");
      if (immediate || disposedManager || prefersReducedMotion()) {
        target.remove();
      } else {
        closingHostMenuEl = target;
        target.setAttribute("data-pw-state", "closing");
        hostMenuCloseTimer = setTimeout(() => {
          hostMenuCloseTimer = null;
          if (closingHostMenuEl === target) closingHostMenuEl = null;
          target.remove();
        }, 175);
      }
    }
    setAttrIfChanged(hostSwitchBtn, "aria-expanded", "false");
  };

  let projectMenuEl: DomElement | null = null;
  let closingProjectMenuEl: DomElement | null = null;
  let projectMenuCloseTimer: ReturnType<typeof setTimeout> | null = null;
  let projectSearchQuery = "";

  const closeProjectMenu = (immediate = false) => {
    if (projectMenuCloseTimer) {
      clearTimeout(projectMenuCloseTimer);
      projectMenuCloseTimer = null;
    }
    if (closingProjectMenuEl) {
      closingProjectMenuEl.remove();
      closingProjectMenuEl = null;
    }
    if (projectMenuEl) {
      const target = projectMenuEl;
      projectMenuEl = null;
      if (!immediate && document.activeElement && target.contains?.(document.activeElement)) projectFilterBtn.focus?.({ preventScroll: true });
      target.setAttribute("inert", "");
      if (immediate || disposedManager || prefersReducedMotion()) {
        target.remove();
      } else {
        closingProjectMenuEl = target;
        target.setAttribute("data-pw-state", "closing");
        projectMenuCloseTimer = setTimeout(() => {
          projectMenuCloseTimer = null;
          if (closingProjectMenuEl === target) closingProjectMenuEl = null;
          target.remove();
        }, 175);
      }
    }
    projectSearchQuery = "";
    setAttrIfChanged(projectFilterBtn, "aria-expanded", "false");
  };

  let selQuoteBtn: DomElement | null = null;
  let selQuotePayload: WebQuoteDraft | null = null;
  let selTimer: ReturnType<typeof setTimeout> | null = null;
  let selCloseTimer: ReturnType<typeof setTimeout> | null = null;

  let hoverQuoteBtn: DomElement | null = null;
  let hoverQuoteRow: DomElement | null = null;
  let hoverShownScroller: DomElement | null = null;
  let hoverShownScrollTop = 0;
  let hoverRowRect: { left: number; right: number; top: number; bottom: number; width: number; height: number } | null = null;
  let hoverBtnRect: { left: number; right: number; top: number; bottom: number; width: number; height: number } | null = null;
  let lastHoverPointer: { x: number; y: number } | null = null;
  let hoverSuppress: { x: number; y: number; until: number; radius: number } | null = null;
  let hoverHideTimer: ReturnType<typeof setTimeout> | null = null;
  let hoverCloseTimer: ReturnType<typeof setTimeout> | null = null;
  let viewEnterTimer: ReturnType<typeof setTimeout> | null = null;
  let viewEnterEl: DomElement | null = null;
  let projectEnterTimer: ReturnType<typeof setTimeout> | null = null;
  let projectEnterRaf = 0;

  let projectThreadEl: DomElement | null = null;
  let taggedProjectHost: DomElement | null = null;
  let taggedStreamBranch: DomElement | null = null;
  let taggedComposerBranch: DomElement | null = null;
  let taggedFloatingOverlay: DomElement | null = null;
  let renderedThreadScopeKey: string | null = null;
  let savedNativeScrollTop: number | null = null;
  let pendingLocateMessageId: string | null = null;
  let threadFetchGen = 0;
  const projectThreadMediaDisposers = new Set<() => void>();
  const disposeProjectThreadMedia = () => {
    for (const dispose of projectThreadMediaDisposers) {
      try {
        dispose();
      } catch {
        // Ignore individual media cleanup errors.
      }
    }
    projectThreadMediaDisposers.clear();
  };
  const threadScopeKey = (entry: HostTabRegistration | null, projectKey: string | null): string | null =>
    entry && projectKey ? JSON.stringify([entry.key, entry.serverId ?? null, projectKey]) : null;
  let lastRenderedThreadSig: string | null = null;
  let lastAnimatedThreadScopeKey: string | null = null;
  const notifyWebProjectLoading = (active: boolean) => {
    try {
      (globalThis as unknown as {
        __paseoWatchSetPrimaryLoading?: (ownerId: string, active: boolean) => void;
      }).__paseoWatchSetPrimaryLoading?.("web-project-thread", active);
    } catch {
      // Ignore bridge errors.
    }
  };
  let threadState: {
    scopeKey: string | null;
    projectKey: string | null;
    watchBotId?: string;
    includeSystemCards: boolean;
    hiddenSystemCardCount: number;
    knownHasSystemCards: boolean;
    loading: boolean;
    manualRefreshing: boolean;
    loadingMore: boolean;
    error: string | null;
    items: WebProjectThreadItem[];
    totalCount: number;
    windowed?: boolean;
    lookingBack?: boolean;
    hasMore: boolean;
    nextBeforeMessageId?: string;
    partial?: boolean;
    partialReason?: string;
    decisions: WatchDecisionRecord[];
    expandedCards: Set<string>;
    expandedQuotes: Set<string>;
    expandedDecisions: Set<string>;
  } = {
    scopeKey: null,
    projectKey: null,
    watchBotId: undefined,
    includeSystemCards: false,
    hiddenSystemCardCount: 0,
    knownHasSystemCards: false,
    loading: false,
    manualRefreshing: false,
    loadingMore: false,
    error: null,
    items: [],
    totalCount: 0,
    hasMore: false,
    nextBeforeMessageId: undefined,
    partial: false,
    partialReason: undefined,
    decisions: [],
    expandedCards: new Set(),
    expandedQuotes: new Set(),
    expandedDecisions: new Set(),
  };

  const SVG_QUOTE =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/><path d="M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/></svg>';
  const SVG_SEND =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/></svg>';
  const SVG_REFRESH =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>';
  const SVG_CHECK =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
  const SVG_JUMP =
    '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>';
  const SVG_CHEVRON_DOWN =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  const SVG_CHEVRON_UP =
    '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>';
  const SVG_CHECK_CIRCLE =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>';
  const SVG_SHIELD =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';
  const SVG_HELP =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
  const SVG_ALERT_CIRCLE =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';
  const SVG_ALERT_TRIANGLE =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';
  const SVG_BOT =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/></svg>';
  const SVG_BELL =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/></svg>';
  const SVG_IMAGE =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="0"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>';
  const SVG_FILM =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="0"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/></svg>';
  const SVG_AUDIO =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>';
  const SVG_FILE_TEXT =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>';
  const SVG_MAXIMIZE =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
  const SVG_DOWNLOAD =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
  const SVG_ROTATE_CCW =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>';

  const triggerWebStateAnim = (el: DomElement, state: "open" | "closing") => {
    const prevState = el.getAttribute?.("data-pw-state");
    if (prevState !== state) {
      el.setAttribute("data-pw-state", state);
      return;
    }
    const anims = typeof el.getAnimations === "function" ? el.getAnimations() : null;
    if (anims && anims.length > 0) {
      for (const anim of anims) {
        try {
          anim.currentTime = 0;
          anim.play?.();
        } catch {
          // Ignore animation replay errors.
        }
      }
      return;
    }
    removeAttrIfPresent(el, "data-pw-state");
    // Fallback when Web Animations API is unavailable.
    void el.offsetWidth;
    el.setAttribute("data-pw-state", state);
  };

  const hideSelQuote = () => {
    selQuotePayload = null;
    if (selCloseTimer) {
      clearTimeout(selCloseTimer);
      selCloseTimer = null;
    }
    if (selQuoteBtn) {
      removeAttrIfPresent(selQuoteBtn, "data-pw-state");
      if (selQuoteBtn.style.display !== "none") {
        selQuoteBtn.style.display = "none";
      }
    }
  };

  const fadeOutSelQuote = () => {
    selQuotePayload = null;
    if (!selQuoteBtn || selQuoteBtn.style.display === "none") return;
    if (disposedManager || prefersReducedMotion()) {
      hideSelQuote();
      return;
    }
    if (selQuoteBtn.getAttribute?.("data-pw-state") === "closing" && selCloseTimer) return;
    if (selCloseTimer) clearTimeout(selCloseTimer);
    triggerWebStateAnim(selQuoteBtn, "closing");
    selCloseTimer = setTimeout(() => {
      selCloseTimer = null;
      if (selQuoteBtn && !selQuotePayload) {
        removeAttrIfPresent(selQuoteBtn, "data-pw-state");
        if (selQuoteBtn.style.display !== "none") {
          selQuoteBtn.style.display = "none";
        }
      }
    }, 170);
  };

  const hideHoverQuote = () => {
    hoverQuoteRow = null;
    hoverShownScroller = null;
    hoverRowRect = null;
    hoverBtnRect = null;
    if (hoverHideTimer) {
      clearTimeout(hoverHideTimer);
      hoverHideTimer = null;
    }
    if (hoverCloseTimer) {
      clearTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
    if (hoverQuoteBtn) {
      if (hoverQuoteBtn.style.display === "flex" && lastHoverPointer) {
        hoverSuppress = { x: lastHoverPointer.x, y: lastHoverPointer.y, until: Date.now() + 250, radius: 1 };
      }
      removeAttrIfPresent(hoverQuoteBtn, "data-pw-state");
      if (hoverQuoteBtn.style.display !== "none") {
        hoverQuoteBtn.style.display = "none";
      }
    }
  };

  const fadeOutHoverQuote = () => {
    hoverQuoteRow = null;
    hoverShownScroller = null;
    hoverRowRect = null;
    hoverBtnRect = null;
    if (hoverHideTimer) {
      clearTimeout(hoverHideTimer);
      hoverHideTimer = null;
    }
    if (!hoverQuoteBtn || hoverQuoteBtn.style.display === "none") return;
    if (disposedManager || prefersReducedMotion()) {
      hideHoverQuote();
      return;
    }
    if (hoverQuoteBtn.getAttribute?.("data-pw-state") === "closing" && hoverCloseTimer) return;
    if (hoverCloseTimer) clearTimeout(hoverCloseTimer);
    triggerWebStateAnim(hoverQuoteBtn, "closing");
    hoverCloseTimer = setTimeout(() => {
      hoverCloseTimer = null;
      if (hoverQuoteBtn && !hoverQuoteRow) {
        if (lastHoverPointer) {
          hoverSuppress = { x: lastHoverPointer.x, y: lastHoverPointer.y, until: Date.now() + 250, radius: 1 };
        }
        removeAttrIfPresent(hoverQuoteBtn, "data-pw-state");
        if (hoverQuoteBtn.style.display !== "none") {
          hoverQuoteBtn.style.display = "none";
        }
      }
    }, 170);
  };

  // Native Paseo composer attachment pill motion controller (Plan 2A):
  // Observes ONLY the active [data-testid="message-input-root"] while in Watch Bot mode,
  // animating newly mounted quote pills (enter + tray reveal), surviving sibling FLIP reflow,
  // and removed pills via an inert document.body exit ghost (zero React fiber mutations!).
  interface TrackedComposerPill {
    key: string;
    el: DomElement;
    rect: { left: number; top: number; width: number; height: number };
    cloneHtml: string;
    className: string;
    bg: string;
    border: string;
    color: string;
    font: string;
  }
  let observedComposerRoot: DomElement | null = null;
  let composerAttachmentObserver: { observe: (t: DomElement, o: { childList?: boolean; subtree?: boolean }) => void; disconnect: () => void } | null = null;
  let trackedComposerPills = new Map<string, TrackedComposerPill>();
  let trackedComposerHeight = 0;
  let composerMotionRaf = 0;
  const activeExitGhosts = new Set<DomElement>();

  const clearComposerExitGhosts = () => {
    for (const ghost of activeExitGhosts) {
      try { ghost.remove(); } catch { /* ignore */ }
    }
    activeExitGhosts.clear();
  };

  const resolvePillWrapper = (pill: DomElement, root: DomElement): DomElement => {
    if (pill.classList?.contains?.("paseo-att-wrap")) return pill;
    const wrap = pill.closest?.(".paseo-att-wrap");
    if (wrap && root.contains?.(wrap)) return wrap;
    const parent = pill.parentElement;
    if (
      parent &&
      parent !== root &&
      root.contains?.(parent) &&
      (parent.children?.length ?? 0) <= 2 &&
      !parent.matches?.('[data-testid="composer-attachment-tray"],[data-testid="message-input-root"]')
    ) {
      const pRect = parent.getBoundingClientRect();
      const cRect = pill.getBoundingClientRect();
      if (
        pRect.width > 0 &&
        pRect.height > 0 &&
        pRect.width <= cRect.width + 44 &&
        pRect.height <= cRect.height + 24
      ) {
        return parent;
      }
    }
    return pill;
  };

  const pillSelector = '[data-testid="composer-plugin-resource-attachment-pill"],[data-testid="composer-image-attachment-pill"],[data-attachment-source],.paseo-att-pill';
  const attachmentSelector = `[data-testid="composer-attachment-tray"],.paseo-att-wrap,${pillSelector}`;
  // Unlabelled RNW attachment rows are recognized by their buttons (see the
  // structural fallback below). Text and editor mirror updates need no layout.
  const mayChangeAttachments = ({ target, addedNodes, removedNodes }: DomMutationRecord) => {
    if (target?.closest?.('textarea,[contenteditable="true"],[data-composer-input]')) return false;
    if (target?.closest?.(attachmentSelector)) return true;
    const candidate = `${attachmentSelector},button,[role="button"]`;
    for (const nodes of [addedNodes, removedNodes]) {
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        if (node?.nodeType === 1 && (node.matches?.(candidate) || node.querySelector?.(candidate))) return true;
      }
    }
    return false;
  };

  const findComposerAttachmentState = (
    root: DomElement,
  ): { tray: DomElement | null; pills: Array<{ key: string; el: DomElement }> } => {
    const pills: Array<{ key: string; el: DomElement }> = [];
    const seenEl = new Set<DomElement>();
    const seenKey = new Map<string, number>();
    let tray: DomElement | null = root.querySelector?.('[data-testid="composer-attachment-tray"]') ?? null;

    const addPill = (candidate: DomElement) => {
      const wrapper = resolvePillWrapper(candidate, root);
      if (seenEl.has(wrapper) || wrapper === root) return;
      seenEl.add(wrapper);
      if (!tray && wrapper.parentElement && wrapper.parentElement !== root) {
        tray = wrapper.parentElement;
      }
      const itemId =
        candidate.getAttribute?.("data-item-id") ||
        wrapper.getAttribute?.("data-item-id") ||
        candidate.getAttribute?.("aria-label") ||
        wrapper.getAttribute?.("aria-label") ||
        (wrapper.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80) ||
        "pill";
      const dup = seenKey.get(itemId) ?? 0;
      seenKey.set(itemId, dup + 1);
      const key = dup === 0 ? itemId : `${itemId}#${dup}`;
      pills.push({ key, el: wrapper });
    };

    const explicit = root.querySelectorAll?.(pillSelector);
    if (explicit && explicit.length > 0) {
      for (let i = 0; i < explicit.length; i += 1) {
        const node = explicit[i];
        if (node) addPill(node);
      }
      return { tray, pills };
    }

    // Structural fallback for real Paseo RNW DOM where native pills may omit custom testIDs/classes:
    // find the horizontal attachment strip rendered immediately above the textarea/input branch.
    const inputEl = root.querySelector?.('textarea,[contenteditable="true"],[data-composer-input]');
    if (!inputEl) return { tray: null, pills };
    let cur: DomElement | null = inputEl;
    for (let depth = 0; depth < 4 && cur && cur !== root; depth += 1) {
      let sib = cur.previousElementSibling ?? null;
      while (sib) {
        const sibRect = sib.getBoundingClientRect();
        if (sibRect.height >= 24 && sibRect.height <= 180 && sibRect.width >= 36) {
          const btns = sib.querySelectorAll?.('button,[role="button"]');
          if (btns && btns.length > 0) {
            // Walk single-child RNW wrappers down to the row holding individual pills.
            let container: DomElement = sib;
            for (let d = 0; d < 4; d += 1) {
              const kids = container.children;
              if (!kids || kids.length !== 1) break;
              const only = kids[0]!;
              const onlyBtns = only.querySelectorAll?.('button,[role="button"]');
              if (!onlyBtns || onlyBtns.length !== btns.length) break;
              const oRect = only.getBoundingClientRect();
              if (oRect.width < 36 || oRect.height < 24) break;
              container = only;
            }
            const rowChildren = container.children;
            if (rowChildren && rowChildren.length > 0) {
              tray = container;
              for (let c = 0; c < rowChildren.length; c += 1) {
                const child = rowChildren[c]!;
                const cRect = child.getBoundingClientRect();
                if (cRect.width >= 32 && cRect.height >= 24 && cRect.height <= 96) {
                  addPill(child);
                }
              }
            }
            if (pills.length > 0) return { tray, pills };
          }
        }
        sib = sib.previousElementSibling ?? null;
      }
      cur = cur.parentElement;
    }
    return { tray, pills };
  };

  const snapshotComposerPills = (root: DomElement): Map<string, TrackedComposerPill> => {
    const next = new Map<string, TrackedComposerPill>();
    const { pills } = findComposerAttachmentState(root);
    for (const { key, el } of pills) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const cs = window.getComputedStyle(el);
      next.set(key, {
        key,
        el,
        rect: { left: r.left, top: r.top, width: r.width, height: r.height },
        cloneHtml: el.innerHTML ?? "",
        className: el.getAttribute?.("class") ?? "",
        bg: cs.backgroundColor || "",
        border: cs.border || "",
        color: cs.color || "",
        font: cs.font || "",
      });
    }
    return next;
  };

  const spawnPillExitGhost = (snap: TrackedComposerPill, root: DomElement) => {
    if (!document.body || prefersReducedMotion() || disposedManager) return;
    if (snap.rect.width <= 0 || snap.rect.height <= 0) return;
    const ghost = document.createElement("div");
    ghost.setAttribute("data-testid", "pw-quote-pill-exit-ghost");
    ghost.setAttribute("data-pw-ghost", "1");
    ghost.setAttribute("aria-hidden", "true");
    if (snap.className) ghost.setAttribute("class", snap.className);
    ghost.innerHTML = snap.cloneHtml;
    // Strip data-testid & id from cloned children so pill-count queries never see exiting ghosts.
    const innerNodes = ghost.querySelectorAll?.("[data-testid],[id]");
    if (innerNodes) {
      for (let i = 0; i < innerNodes.length; i += 1) {
        innerNodes[i]?.removeAttribute("data-testid");
        innerNodes[i]?.removeAttribute("id");
      }
    }
    // Copy local composer CSS variables (--pw-att-*) so ghost looks identical on document.body.
    const rootStyle = root.style;
    if (rootStyle && typeof rootStyle.getPropertyValue === "function" && typeof ghost.style.setProperty === "function") {
      for (const v of [
        "--pw-att-surface1",
        "--pw-att-surface2",
        "--pw-att-border",
        "--pw-att-border-accent",
        "--pw-att-fg",
        "--pw-att-muted",
        "--pw-att-accent",
      ]) {
        const val = rootStyle.getPropertyValue(v);
        if (val) ghost.style.setProperty(v, val);
      }
    }
    Object.assign(ghost.style, {
      position: "fixed",
      left: `${Math.round(snap.rect.left)}px`,
      top: `${Math.round(snap.rect.top)}px`,
      width: `${Math.round(snap.rect.width)}px`,
      height: `${Math.round(snap.rect.height)}px`,
      margin: "0",
      pointerEvents: "none",
      zIndex: "99960",
      overflow: "hidden",
      boxSizing: "border-box",
      transformOrigin: "left center",
      backgroundColor: snap.bg || "transparent",
      color: snap.color || "inherit",
      font: snap.font || "inherit",
    });
    document.body.appendChild(ghost);
    activeExitGhosts.add(ghost);
    const cleanup = () => {
      activeExitGhosts.delete(ghost);
      try { ghost.remove(); } catch { /* ignore */ }
    };
    if (typeof ghost.animate === "function") {
      const anim = ghost.animate(
        [
          { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)", clipPath: "inset(0 0 0 0)" },
          { opacity: 0, transform: "translate3d(0, 5px, 0) scale(0.9)", clipPath: "inset(0 18% 0 0)" },
        ],
        { duration: 205, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "forwards" },
      );
      if (anim) {
        anim.onfinish = cleanup;
      }
      setTimeout(cleanup, 260);
    } else {
      cleanup();
    }
  };

  const handleComposerPointerPreSnapshot = () => {
    if (!observedComposerRoot || !observedComposerRoot.isConnected) return;
    trackedComposerPills = snapshotComposerPills(observedComposerRoot);
    trackedComposerHeight = Math.round(observedComposerRoot.getBoundingClientRect().height);
  };

  const reconcileComposerAttachmentMotion = () => {
    const root = observedComposerRoot;
    if (!root || !root.isConnected || isInsideInactiveRoute(root) || disposedManager) return;
    const prevPills = trackedComposerPills;
    const prevHeight = trackedComposerHeight;
    const { tray, pills } = findComposerAttachmentState(root);
    const nextHeight = Math.round(root.getBoundingClientRect().height);
    const nextPills = new Map<string, TrackedComposerPill>();
    for (const { key, el } of pills) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const cs = window.getComputedStyle(el);
      nextPills.set(key, {
        key,
        el,
        rect: { left: r.left, top: r.top, width: r.width, height: r.height },
        cloneHtml: el.innerHTML ?? "",
        className: el.getAttribute?.("class") ?? "",
        bg: cs.backgroundColor || "",
        border: cs.border || "",
        color: cs.color || "",
        font: cs.font || "",
      });
    }

    if (!prefersReducedMotion()) {
      // 1. Newly added pills -> smooth slide-up + scale + fade enter (+ tray reveal if first pill).
      let addedCount = 0;
      for (const [key, cur] of nextPills.entries()) {
        if (!prevPills.has(key)) {
          addedCount += 1;
          if (typeof cur.el.animate === "function") {
            try {
              cur.el.getAnimations?.().forEach((a) => a.cancel?.());
              cur.el.animate(
                [
                  { opacity: 0, transform: "translate3d(0, 8px, 0) scale(0.92)" },
                  { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
                ],
                { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "backwards" },
              );
            } catch { /* ignore */ }
          }
        } else {
          // 2. Surviving pill that moved -> smooth FLIP slide into its new slot.
          const old = prevPills.get(key)!;
          const dx = Math.round(old.rect.left - cur.rect.left);
          const dy = Math.round(old.rect.top - cur.rect.top);
          if ((Math.abs(dx) >= 2 || Math.abs(dy) >= 2) && typeof cur.el.animate === "function") {
            try {
              cur.el.getAnimations?.().forEach((a) => a.cancel?.());
              cur.el.animate(
                [
                  { transform: `translate3d(${dx}px, ${dy}px, 0)` },
                  { transform: "translate3d(0, 0, 0)" },
                ],
                { duration: 210, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
              );
            } catch { /* ignore */ }
          }
        }
      }

      if (prevPills.size === 0 && addedCount > 0 && tray && typeof tray.animate === "function") {
        const trayH = Math.ceil(tray.getBoundingClientRect().height);
        if (trayH > 0) {
          try {
            tray.animate(
              [
                { height: "0px", opacity: 0, overflow: "hidden", transform: "translate3d(0, 6px, 0)" },
                { height: `${trayH}px`, opacity: 1, overflow: "hidden", transform: "translate3d(0, 0, 0)" },
              ],
              { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
            );
          } catch { /* ignore */ }
        }
      }

      // 3. Removed pills -> fixed visual exit ghost + smooth composer height collapse if tray closed.
      let removedCount = 0;
      for (const [key, old] of prevPills.entries()) {
        if (!nextPills.has(key)) {
          removedCount += 1;
          spawnPillExitGhost(old, root);
        }
      }
      if (
        removedCount > 0 &&
        nextPills.size === 0 &&
        prevHeight > 0 &&
        nextHeight > 0 &&
        prevHeight - nextHeight > 12 &&
        typeof root.animate === "function"
      ) {
        try {
          root.animate(
            [
              { height: `${prevHeight}px`, overflow: "hidden" },
              { height: `${nextHeight}px`, overflow: "hidden" },
            ],
            { duration: 210, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
          );
        } catch { /* ignore */ }
      }
    }

    trackedComposerPills = nextPills;
    trackedComposerHeight = nextHeight;
  };

  const detachComposerAttachmentMotion = () => {
    if (composerMotionRaf) {
      window.cancelAnimationFrame?.(composerMotionRaf);
      composerMotionRaf = 0;
    }
    if (observedComposerRoot) {
      observedComposerRoot.removeEventListener("pointerdown", handleComposerPointerPreSnapshot, true);
      observedComposerRoot.removeEventListener("pointerenter", handleComposerPointerPreSnapshot);
      observedComposerRoot = null;
    }
    composerAttachmentObserver?.disconnect();
    composerAttachmentObserver = null;
    trackedComposerPills.clear();
    trackedComposerHeight = 0;
    clearComposerExitGhosts();
  };

  const syncComposerAttachmentMotion = (active: boolean) => {
    if (!active || disposedManager) {
      detachComposerAttachmentMotion();
      return;
    }
    const candidates = document.querySelectorAll('[data-testid="message-input-root"]');
    let liveRoot: DomElement | null = null;
    for (let i = candidates.length - 1; i >= 0; i -= 1) {
      const c = candidates[i];
      if (c && !isInsideInactiveRoute(c) && isVisibleOnScreen(c)) {
        liveRoot = c;
        break;
      }
    }
    if (!liveRoot) {
      if (observedComposerRoot && (!observedComposerRoot.isConnected || isInsideInactiveRoute(observedComposerRoot))) {
        detachComposerAttachmentMotion();
      }
      return;
    }
    if (liveRoot === observedComposerRoot && liveRoot.isConnected) return;
    detachComposerAttachmentMotion();
    observedComposerRoot = liveRoot;
    trackedComposerPills = snapshotComposerPills(liveRoot);
    trackedComposerHeight = Math.round(liveRoot.getBoundingClientRect().height);
    liveRoot.addEventListener("pointerdown", handleComposerPointerPreSnapshot, true);
    liveRoot.addEventListener("pointerenter", handleComposerPointerPreSnapshot);
    if (window.MutationObserver) {
      composerAttachmentObserver = new window.MutationObserver(records => {
        if (composerMotionRaf || !records?.some(mayChangeAttachments)) return;
        if (!window.requestAnimationFrame) return reconcileComposerAttachmentMotion();
        composerMotionRaf = window.requestAnimationFrame(() => {
          composerMotionRaf = 0;
          if (observedComposerRoot === liveRoot) reconcileComposerAttachmentMotion();
        });
      });
      composerAttachmentObserver.observe(liveRoot, { childList: true, subtree: true });
    }
  };

  const isValidProjectHostRect = (el: DomElement | null): boolean => {
    if (!el || isInsideInactiveRoute(el)) return false;
    if (el === document.body || el === document.documentElement || el.id === "root") return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    const vh = window.innerHeight || 0;
    if (vh > 200) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height < 120) return false;
    }
    return true;
  };

  const findLowestCommonAncestor = (a: DomElement, b: DomElement): DomElement | null => {
    const ancestors = new Set<DomElement>();
    let cur: DomElement | null = a;
    while (cur) {
      ancestors.add(cur);
      cur = cur.parentElement;
    }
    cur = b;
    while (cur) {
      if (ancestors.has(cur)) return cur;
      cur = cur.parentElement;
    }
    return null;
  };

  const containsNonChatShell = (el: DomElement): boolean =>
    Boolean(
      el.querySelector?.(
        '[data-testid="desktop-sidebar"], [data-testid="left-sidebar-resize-handle"], [data-testid="paseo-watch-queue-dock"], [data-testid="floating-header"]',
      ),
    );

  const findActiveWorkspaceMain = (): DomElement | null => {
    const panes = document.querySelectorAll('[data-testid="workspace-pane-main"]');
    let fallback: DomElement | null = null;
    for (let i = panes.length - 1; i >= 0; i -= 1) {
      const p = panes[i];
      if (!p || isInsideInactiveRoute(p)) continue;
      if (isValidProjectHostRect(p)) return p;
      const cs = window.getComputedStyle(p);
      if (cs.display !== "none" && cs.visibility !== "hidden" && !fallback) fallback = p;
    }
    return fallback;
  };

  const findActiveNativeScroller = (): DomElement | null => {
    const list = document.querySelectorAll('[data-testid="agent-chat-scroll"]');
    let fallback: DomElement | null = null;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const s = list[i];
      if (!s || isInsideInactiveRoute(s)) continue;
      if (isVisibleOnScreen(s)) return s;
      if (!fallback) fallback = s;
    }
    return fallback;
  };

  const findActiveNativeComposerRoot = (): DomElement | null => {
    const list = document.querySelectorAll('[data-testid="message-input-root"]');
    let fallback: DomElement | null = null;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const c = list[i];
      if (!c || isInsideInactiveRoute(c)) continue;
      if (isVisibleOnScreen(c)) return c;
      if (!fallback) fallback = c;
    }
    return fallback;
  };

  const findDirectChildContaining = (ancestor: DomElement, descendant: DomElement): DomElement | null => {
    let cur: DomElement | null = descendant;
    while (cur && cur.parentElement !== ancestor) {
      cur = cur.parentElement;
    }
    return cur && cur.parentElement === ancestor ? cur : null;
  };

  const findActiveProjectMount = (): {
    host: DomElement;
    streamBranch: DomElement | null;
    beforeNode: DomElement | null;
  } | null => {
    // 1. Keep already-verified live mount across re-renders (while streamBranch is hidden)
    if (
      taggedProjectHost &&
      taggedProjectHost.isConnected &&
      taggedStreamBranch &&
      taggedStreamBranch.isConnected &&
      taggedStreamBranch.parentElement === taggedProjectHost &&
      (!taggedComposerBranch ||
        (taggedComposerBranch.isConnected && taggedComposerBranch.parentElement === taggedProjectHost)) &&
      isValidProjectHostRect(taggedProjectHost) &&
      !containsNonChatShell(taggedProjectHost)
    ) {
      return {
        host: taggedProjectHost,
        streamBranch: taggedStreamBranch,
        beforeNode: taggedComposerBranch,
      };
    }

    // 2. Unified LCA mount across Desktop SplitPaneView+ComposerDock, Mobile FloatingHeaderLayout+ComposerDock, and flat shells:
    //    Replace ONLY the stream branch (containing agent-chat-scroll) while leaving the composer branch (message-input-root + attachments) 100% visible and untouched!
    const composer = findActiveNativeComposerRoot();
    const scrollers = document.querySelectorAll('[data-testid="agent-chat-scroll"]');
    let bestScroller: DomElement | null = null;
    if (composer) {
      for (let i = scrollers.length - 1; i >= 0; i -= 1) {
        const s = scrollers[i];
        if (!s || isInsideInactiveRoute(s)) continue;
        const lca = findLowestCommonAncestor(s, composer);
        if (!lca || !isValidProjectHostRect(lca) || containsNonChatShell(lca)) continue;
        const streamBranch = findDirectChildContaining(lca, s);
        const composerBranch = findDirectChildContaining(lca, composer);
        if (streamBranch && composerBranch && streamBranch !== composerBranch) {
          if (isVisibleOnScreen(s)) {
            return { host: lca, streamBranch, beforeNode: composerBranch };
          }
          if (!bestScroller) bestScroller = s;
        }
      }
      if (bestScroller) {
        const lca = findLowestCommonAncestor(bestScroller, composer);
        if (lca && isValidProjectHostRect(lca) && !containsNonChatShell(lca)) {
          const streamBranch = findDirectChildContaining(lca, bestScroller);
          const composerBranch = findDirectChildContaining(lca, composer);
          if (streamBranch && composerBranch && streamBranch !== composerBranch) {
            return { host: lca, streamBranch, beforeNode: composerBranch };
          }
        }
      }
    }

    // 3. Read-only / archived agent fallback (only agent-chat-scroll present, no native composer)
    const scroller = findActiveNativeScroller();
    if (scroller) {
      let bestHost: DomElement | null = null;
      let cur = scroller.parentElement;
      for (let depth = 0; depth < 6 && cur; depth += 1) {
        if (
          cur === document.body ||
          cur === document.documentElement ||
          cur.id === "root" ||
          containsNonChatShell(cur)
        ) {
          break;
        }
        if (isValidProjectHostRect(cur)) {
          const cs = window.getComputedStyle(cur);
          if (cs.display === "flex" || cs.display === "inline-flex") {
            bestHost = cur;
            break;
          }
        }
        cur = cur.parentElement;
      }
      const host = bestHost ?? findActiveWorkspaceMain();
      if (host && isValidProjectHostRect(host) && !containsNonChatShell(host)) {
        const streamBranch = findDirectChildContaining(host, scroller);
        if (streamBranch) {
          return { host, streamBranch, beforeNode: streamBranch };
        }
      }
    }

    return null;
  };

  const extractRowQuoteMeta = (row: DomElement, explicitSnippet?: string): WebQuoteDraft | null => {
    const refId = row.getAttribute?.("data-message-id")?.trim();
    if (!refId) return null;
    const explicitRole = row.getAttribute?.("data-watch-role")?.trim();
    let role: QuoteRef["role"] = "assistant";
    if (explicitRole === "user" || explicitRole === "assistant" || explicitRole === "card") {
      role = explicitRole;
    } else if (row.getAttribute?.("data-plugin-row") === "true" || row.querySelector?.('[data-testid^="paseo-watch-"]')) {
      role = "card";
    } else if (row.matches?.('[data-testid="user-message"]') || row.querySelector?.('[data-testid="user-message"]')) {
      role = "user";
    } else if (row.matches?.('[data-testid="assistant-message"]') || row.querySelector?.('[data-testid="assistant-message"]')) {
      role = "assistant";
    }
    const rawText =
      explicitSnippet ??
      row.getAttribute?.("data-watch-snippet") ??
      row.querySelector?.(".pw-pt-body")?.textContent ??
      (row as unknown as { innerText?: string }).innerText ??
      row.textContent ??
      "";
    const snippet = trimQuoteSnippet(rawText);
    if (!snippet) return null;
    const rowProjectKey =
      row.getAttribute?.("data-watch-project-key")?.trim() ||
      activeEntry?.activeProjectKey ||
      undefined;
    return {
      hostId: activeEntry?.serverId ?? null,
      quoteRef: {
        refId,
        role,
        kind: "reply",
        snippet,
        ...(rowProjectKey ? { projectKey: rowProjectKey } : {}),
      },
      projectLabel: rowProjectKey
        ? resolveProjectLabelFromList(rowProjectKey, activeEntry?.projects ?? [])
        : undefined,
    };
  };

  let noticeEl: DomElement | null = null;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  let noticeCloseTimer: ReturnType<typeof setTimeout> | null = null;

  const hideNotice = (immediate = true) => {
    if (noticeTimer) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
    if (noticeCloseTimer) {
      clearTimeout(noticeCloseTimer);
      noticeCloseTimer = null;
    }
    if (!noticeEl || noticeEl.style.display === "none") return;
    if (immediate || disposedManager || prefersReducedMotion()) {
      removeAttrIfPresent(noticeEl, "data-pw-state");
      noticeEl.style.display = "none";
      return;
    }
    const target = noticeEl;
    target.setAttribute("data-pw-state", "closing");
    noticeCloseTimer = setTimeout(() => {
      noticeCloseTimer = null;
      if (target === noticeEl) {
        removeAttrIfPresent(target, "data-pw-state");
        target.style.display = "none";
      }
    }, 145);
  };

  const showNotice = (message: string, variant: "info" | "error" = "info") => {
    if (disposedManager || !document.body) return;
    const text = message.trim();
    if (!text) return;
    if (noticeCloseTimer) {
      clearTimeout(noticeCloseTimer);
      noticeCloseTimer = null;
    }
    if (!noticeEl || !noticeEl.isConnected) {
      const el = document.createElement("div");
      el.id = NOTICE_ID;
      el.setAttribute("role", "status");
      el.setAttribute("aria-live", "polite");
      el.setAttribute("data-testid", "paseo-watch-notice");
      const iconWrap = document.createElement("span");
      iconWrap.setAttribute("class", "pw-notice-icon");
      const textWrap = document.createElement("span");
      textWrap.setAttribute("class", "pw-notice-text");
      el.appendChild(iconWrap);
      el.appendChild(textWrap);
      document.body.appendChild(el);
      noticeEl = el;
    }
    noticeEl.setAttribute("data-variant", variant);
    const iconSpan = noticeEl.querySelector?.(".pw-notice-icon");
    if (iconSpan) {
      iconSpan.innerHTML = variant === "error" ? SVG_ALERT_CIRCLE : SVG_QUOTE;
    }
    const textSpan = noticeEl.querySelector?.(".pw-notice-text");
    if (textSpan) textSpan.textContent = text;
    const composer = findActiveNativeComposerRoot();
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    if (composer && isVisibleOnScreen(composer)) {
      const rect = composer.getBoundingClientRect();
      const rightOffset = Math.max(12, Math.round(vw - rect.right));
      const bottomOffset = Math.max(16, Math.round(vh - rect.top + 8));
      noticeEl.style.right = `${rightOffset}px`;
      noticeEl.style.bottom = `${bottomOffset}px`;
    } else {
      noticeEl.style.right = "16px";
      noticeEl.style.bottom = "16px";
    }
    removeAttrIfPresent(noticeEl, "data-pw-state");
    noticeEl.style.display = "flex";
    noticeEl.setAttribute("data-pw-state", "open");
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      hideNotice(false);
    }, variant === "error" ? 4000 : 2800);
  };

  const applyQuoteDraft = (draft: WebQuoteDraft | null) => {
    fadeOutSelQuote();
    fadeOutHoverQuote();
    if (!draft || activeMode !== "bot" || !activeEntry) return;
    syncComposerAttachmentMotion(true);
    handleComposerPointerPreSnapshot();
    const projectLabel =
      draft.projectLabel?.trim() ||
      (draft.quoteRef.projectKey
        ? resolveProjectLabelFromList(draft.quoteRef.projectKey, activeEntry.projects)
        : undefined);
    if (!activeEntry.onFillQuoteDraft) {
      showNotice("当前页面暂不支持引用到主输入框", "error");
      return;
    }
    void Promise.resolve(
      activeEntry.onFillQuoteDraft(draft.quoteRef, undefined, projectLabel, draft.sourceLabel),
    ).then(
      (res) => {
        if (res && typeof res === "object" && "ok" in res && res.ok === false) {
          showNotice(res.error || "未找到可用的观星 Bot 输入框，请先打开观星台对话", "error");
        }
      },
      (err) => {
        const msg = err instanceof Error && err.message ? err.message : String(err);
        showNotice(`附加引用失败：${msg}`, "error");
      },
    );
  };

  const ensureSelQuoteBtn = (): DomElement => {
    if (selQuoteBtn && selQuoteBtn.isConnected) return selQuoteBtn;
    const btn = document.createElement("button");
    btn.id = SEL_QUOTE_ID;
    btn.style.display = "none";
    btn.setAttribute("type", "button");
    btn.setAttribute("data-testid", "paseo-watch-selection-quote-btn");
    btn.setAttribute("aria-label", "引用选中片段");
    btn.innerHTML = `${SVG_QUOTE}<span>引用</span>`;
    btn.addEventListener("mousedown", (ev: { preventDefault?: () => void }) => {
      ev.preventDefault?.();
    });
    btn.addEventListener("click", (ev: { stopPropagation?: () => void }) => {
      ev.stopPropagation?.();
      if (!selQuotePayload) return;
      const payload = selQuotePayload;
      try { window.getSelection?.()?.removeAllRanges?.(); } catch { /* ignore */ }
      applyQuoteDraft(payload);
    });
    document.body?.appendChild(btn);
    selQuoteBtn = btn;
    return btn;
  };

  const evaluateTextSelection = () => {
    if (disposedManager || activeMode !== "bot" || !activeEntry) {
      hideSelQuote();
      return;
    }
    const sel = window.getSelection?.();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      fadeOutSelQuote();
      return;
    }
    const raw = sel.toString().trim();
    if ([...raw].length < 2) {
      fadeOutSelQuote();
      return;
    }
    const toEl = (n: DomElement | null): DomElement | null =>
      n ? (n.nodeType === 1 ? n : n.parentElement) : null;
    const anchorEl = toEl(sel.anchorNode);
    const focusEl = toEl(sel.focusNode);
    if (!anchorEl || !focusEl) {
      fadeOutSelQuote();
      return;
    }
    if (
      anchorEl.closest?.(`#${BAR_ID}, #${PROJECT_MENU_ID}, #${HOST_MENU_ID}, [data-testid="message-input-root"], input, textarea`) ||
      focusEl.closest?.(`#${BAR_ID}, #${PROJECT_MENU_ID}, #${HOST_MENU_ID}, [data-testid="message-input-root"], input, textarea`)
    ) {
      fadeOutSelQuote();
      return;
    }
    const rowA = anchorEl.closest?.("[data-message-id]");
    const rowB = focusEl.closest?.("[data-message-id]");
    if (!rowA || rowA !== rowB) {
      fadeOutSelQuote();
      return;
    }
    const inTimeline =
      Boolean(rowA.closest?.('[data-testid="agent-chat-scroll"]')) ||
      Boolean(rowA.closest?.(`#${PROJECT_THREAD_ID}`));
    if (!inTimeline) {
      fadeOutSelQuote();
      return;
    }
    const meta = extractRowQuoteMeta(rowA, raw);
    if (!meta) {
      fadeOutSelQuote();
      return;
    }
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) {
      fadeOutSelQuote();
      return;
    }
    selQuotePayload = { ...meta, restoreFocusTarget: document.activeElement ?? rowA };
    if (selCloseTimer) {
      clearTimeout(selCloseTimer);
      selCloseTimer = null;
    }
    const btn = ensureSelQuoteBtn();
    const wasHidden = btn.style.display !== "flex" || btn.getAttribute?.("data-pw-state") === "closing";
    const vw = window.innerWidth || 1024;
    const left = Math.max(8, Math.min(vw - 84, Math.round(rect.left + rect.width / 2 - 34)));
    const y = rect.top > 52 ? Math.round(rect.top - 32) : Math.round(rect.bottom + 6);
    const top = Math.max(8, Math.min((window.innerHeight || 768) - 36, y));
    btn.style.left = `${left}px`;
    btn.style.top = `${top}px`;
    btn.style.display = "flex";
    if (wasHidden) {
      triggerWebStateAnim(btn, "open");
    }
  };

  const handleSelectionEvent = () => {
    if (selTimer) clearTimeout(selTimer);
    selTimer = setTimeout(() => {
      selTimer = null;
      evaluateTextSelection();
    }, 30);
  };

  const isPointerInHoverCorridor = (
    ev: { clientX?: number; clientY?: number },
    row: DomElement | null,
    btn: DomElement | null,
    useLiveRects = false,
  ): boolean => {
    if (!row || !btn || !row.isConnected || btn.style.display !== "flex") return false;
    const x = ev.clientX;
    const y = ev.clientY;
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return false;
    const r = !useLiveRects && hoverRowRect ? hoverRowRect : row.getBoundingClientRect();
    const b = !useLiveRects && hoverBtnRect ? hoverBtnRect : btn.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || b.width <= 0 || b.height <= 0) return false;
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return true;
    if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) return true;
    // Continuous horizontal corridor between the paragraph and its top-aligned right quote icon.
    const minX = Math.min(r.left, b.left);
    const maxX = Math.max(r.right, b.right);
    const minY = Math.min(r.top, b.top);
    const maxY = Math.max(b.bottom, Math.min(r.bottom, b.bottom + 2));
    return x >= minX && x <= maxX && y >= minY && y <= maxY;
  };

  const ensureHoverQuoteBtn = (): DomElement => {
    if (hoverQuoteBtn && hoverQuoteBtn.isConnected) return hoverQuoteBtn;
    const btn = document.createElement("button");
    btn.id = HOVER_QUOTE_ID;
    btn.style.display = "none";
    btn.setAttribute("type", "button");
    btn.setAttribute("data-testid", "paseo-watch-hover-quote-btn");
    btn.setAttribute("aria-label", "引用整条消息");
    btn.setAttribute("title", "引用整条消息");
    btn.innerHTML = SVG_QUOTE;
    const cancelHoverHide = () => {
      if (hoverHideTimer) {
        clearTimeout(hoverHideTimer);
        hoverHideTimer = null;
      }
      if (hoverCloseTimer) {
        clearTimeout(hoverCloseTimer);
        hoverCloseTimer = null;
      }
    };
    btn.addEventListener("pointerenter", cancelHoverHide);
    btn.addEventListener("focus", cancelHoverHide);
    btn.addEventListener("pointerleave", (ev: { clientX?: number; clientY?: number; relatedTarget?: DomElement | null }) => {
      if (
        (hoverQuoteRow && ev.relatedTarget?.closest?.("[data-message-id]") === hoverQuoteRow) ||
        isPointerInHoverCorridor(ev, hoverQuoteRow, btn, true)
      ) {
        return;
      }
      if (!hoverHideTimer) {
        hoverHideTimer = setTimeout(fadeOutHoverQuote, 120);
      }
    });
    btn.addEventListener("blur", (ev: { relatedTarget?: DomElement | null }) => {
      if (hoverQuoteRow && ev.relatedTarget?.closest?.("[data-message-id]") === hoverQuoteRow) return;
      if (!hoverHideTimer) {
        hoverHideTimer = setTimeout(fadeOutHoverQuote, 120);
      }
    });
    btn.addEventListener("click", (ev: { stopPropagation?: () => void }) => {
      ev.stopPropagation?.();
      if (!hoverQuoteRow) return;
      const meta = extractRowQuoteMeta(hoverQuoteRow);
      if (meta) {
        applyQuoteDraft({ ...meta, restoreFocusTarget: hoverQuoteRow });
      }
    });
    document.body?.appendChild(btn);
    hoverQuoteBtn = btn;
    return btn;
  };

  const HOVER_QUOTE_SKIP_SELECTOR =
    '[data-testid="pw-card-quote-btn"],[data-testid="paseo-watch-quoted-reply-card"],[data-testid="pw-quoted-reply-quote-btn"]';

  const showHoverQuoteForRow = (row: DomElement) => {
    if (disposedManager || activeMode !== "bot" || !activeEntry) return;
    if (
      row.classList?.contains?.("pw-pt-row") ||
      row.closest?.(`#${PROJECT_THREAD_ID}`) ||
      row.querySelector?.(HOVER_QUOTE_SKIP_SELECTOR)
    ) {
      hideHoverQuote();
      return;
    }
    const rect = row.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 18) return;
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const scroller =
      row.closest?.('[data-testid="agent-chat-scroll"]') ??
      null;
    const bounds = scroller
      ? scroller.getBoundingClientRect()
      : { top: 40, bottom: vh - 36, left: 0, right: vw };
    if (rect.bottom < bounds.top + 12 || rect.top > bounds.bottom - 12) {
      hideHoverQuote();
      return;
    }
    if (hoverHideTimer) {
      clearTimeout(hoverHideTimer);
      hoverHideTimer = null;
    }
    if (hoverCloseTimer) {
      clearTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
    const prevRow = hoverQuoteRow;
    hoverQuoteRow = row;
    const btn = ensureHoverQuoteBtn();
    const shouldAnimate =
      btn.style.display !== "flex" ||
      btn.getAttribute?.("data-pw-state") === "closing" ||
      prevRow !== row;
    // Align top edge with the paragraph top inside the row's right edge so horizontal cursor travel stays within the hover hit zone.
    const top = Math.max(bounds.top, Math.min(bounds.bottom - 24, Math.round(rect.top)));
    const left = Math.max(8, Math.min(Math.min(vw, bounds.right) - 24, Math.round(rect.right - 24)));
    const topPx = `${top}px`;
    const leftPx = `${left}px`;
    if (btn.style.top !== topPx) btn.style.top = topPx;
    if (btn.style.left !== leftPx) btn.style.left = leftPx;
    if (btn.style.display !== "flex") btn.style.display = "flex";
    hoverRowRect = {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    };
    hoverBtnRect = { left, right: left + 24, top, bottom: top + 24, width: 24, height: 24 };
    hoverShownScroller = scroller;
    hoverShownScrollTop = scroller ? (scroller.scrollTop ?? 0) : 0;
    if (shouldAnimate) {
      triggerWebStateAnim(btn, "open");
    }
  };

  let scrollingChatEl: DomElement | null = null;
  let scrollingChatTimer: ReturnType<typeof setTimeout> | null = null;
  let scrollingPointerOrigin: { x: number; y: number } | null = null;
  const clearChatScrollingState = () => {
    if (scrollingChatTimer) {
      clearTimeout(scrollingChatTimer);
      scrollingChatTimer = null;
    }
    if (scrollingChatEl) {
      removeAttrIfPresent(scrollingChatEl, "data-pw-scrolling");
      scrollingChatEl = null;
    }
    scrollingPointerOrigin = null;
  };

  const handleScrollSyncHover = (ev?: { target?: DomElement | null }) => {
    const target = ev?.target;
    if (hostMenuEl || projectMenuEl) {
      if (target?.closest?.(`#${HOST_MENU_ID},#${PROJECT_MENU_ID}`)) return;
    }
    if (target && target.getAttribute?.("data-testid") === "agent-chat-scroll") {
      if (scrollingChatEl && scrollingChatEl !== target) {
        removeAttrIfPresent(scrollingChatEl, "data-pw-scrolling");
      }
      const newlyScrolling = scrollingChatEl !== target;
      scrollingChatEl = target;
      if (newlyScrolling) {
        setAttrIfChanged(target, "data-pw-scrolling", "1");
        scrollingPointerOrigin = lastHoverPointer ? { x: lastHoverPointer.x, y: lastHoverPointer.y } : null;
      }
      if (scrollingChatTimer) clearTimeout(scrollingChatTimer);
      scrollingChatTimer = setTimeout(clearChatScrollingState, 320);
    }
    if (selQuotePayload || (selQuoteBtn && selQuoteBtn.style.display !== "none")) {
      hideSelQuote();
    }
    if (
      hoverQuoteRow &&
      hoverQuoteBtn &&
      hoverQuoteBtn.style.display === "flex" &&
      hoverShownScroller &&
      target === hoverShownScroller &&
      (hoverShownScroller.scrollTop ?? 0) === hoverShownScrollTop
    ) {
      return;
    }
    if (hoverQuoteRow || (hoverQuoteBtn && hoverQuoteBtn.style.display !== "none")) {
      hideHoverQuote();
    }
    if (lastHoverPointer) {
      hoverSuppress = { x: lastHoverPointer.x, y: lastHoverPointer.y, until: Date.now() + 220, radius: 14 };
    }
  };

  const handleDocumentPointerOver = (ev: { target?: DomElement | null; clientX?: number; clientY?: number }) => {
    if (activeMode !== "bot" || !activeEntry) return;
    if (typeof ev.clientX === "number" && typeof ev.clientY === "number" && Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY)) {
      lastHoverPointer = { x: ev.clientX, y: ev.clientY };
      if (scrollingChatEl) {
        if (
          scrollingPointerOrigin &&
          Math.abs(ev.clientX - scrollingPointerOrigin.x) <= 14 &&
          Math.abs(ev.clientY - scrollingPointerOrigin.y) <= 14
        ) {
          return;
        }
        clearChatScrollingState();
      }
      if (hoverSuppress) {
        if (
          Date.now() < hoverSuppress.until &&
          Math.abs(ev.clientX - hoverSuppress.x) <= hoverSuppress.radius &&
          Math.abs(ev.clientY - hoverSuppress.y) <= hoverSuppress.radius
        ) {
          return;
        }
        hoverSuppress = null;
      }
    } else if (scrollingChatEl) {
      return;
    }
    const target = ev.target;
    if (!target) return;
    if (hoverQuoteBtn && hoverQuoteBtn.style.display === "flex" && target.closest?.(`#${HOVER_QUOTE_ID}`)) {
      if (hoverHideTimer) {
        clearTimeout(hoverHideTimer);
        hoverHideTimer = null;
      }
      if (hoverCloseTimer) {
        clearTimeout(hoverCloseTimer);
        hoverCloseTimer = null;
      }
      return;
    }
    const row = target.closest?.("[data-message-id]");
    if (row) {
      if (row.classList?.contains?.("pw-pt-row")) {
        if (hoverQuoteRow) hideHoverQuote();
        return;
      }
      if (
        row === hoverQuoteRow &&
        hoverQuoteBtn &&
        hoverQuoteBtn.style.display === "flex" &&
        hoverQuoteBtn.getAttribute?.("data-pw-state") !== "closing"
      ) {
        if (hoverHideTimer) {
          clearTimeout(hoverHideTimer);
          hoverHideTimer = null;
        }
        if (hoverCloseTimer) {
          clearTimeout(hoverCloseTimer);
          hoverCloseTimer = null;
        }
        return;
      }
      if (row.closest?.('[data-testid="agent-chat-scroll"]') || row.closest?.(`#${PROJECT_THREAD_ID}`)) {
        showHoverQuoteForRow(row);
        return;
      }
    }
    if (isPointerInHoverCorridor(ev, hoverQuoteRow, hoverQuoteBtn)) {
      if (hoverHideTimer) {
        clearTimeout(hoverHideTimer);
        hoverHideTimer = null;
      }
      return;
    }
    if (hoverQuoteRow && !hoverHideTimer) {
      hoverHideTimer = setTimeout(fadeOutHoverQuote, 140);
    }
  };

  const handleDocumentPointerMove = (ev: { target?: DomElement | null; clientX?: number; clientY?: number }) => {
    if (typeof ev.clientX === "number" && typeof ev.clientY === "number" && Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY)) {
      lastHoverPointer = { x: ev.clientX, y: ev.clientY };
      if (
        scrollingChatEl &&
        (!scrollingPointerOrigin ||
          Math.abs(ev.clientX - scrollingPointerOrigin.x) > 14 ||
          Math.abs(ev.clientY - scrollingPointerOrigin.y) > 14)
      ) {
        clearChatScrollingState();
      }
      if (
        hoverSuppress &&
        (Math.abs(ev.clientX - hoverSuppress.x) > hoverSuppress.radius ||
          Math.abs(ev.clientY - hoverSuppress.y) > hoverSuppress.radius)
      ) {
        hoverSuppress = null;
      }
    }
    if (!hoverQuoteRow || activeMode !== "bot" || !activeEntry) return;
    const target = ev.target;
    if (target?.closest?.(`#${HOVER_QUOTE_ID}`)) {
      if (hoverHideTimer) {
        clearTimeout(hoverHideTimer);
        hoverHideTimer = null;
      }
      return;
    }
    const row = target?.closest?.("[data-message-id]");
    if (row === hoverQuoteRow || isPointerInHoverCorridor(ev, hoverQuoteRow, hoverQuoteBtn)) {
      if (hoverHideTimer) {
        clearTimeout(hoverHideTimer);
        hoverHideTimer = null;
      }
      return;
    }
    if (!hoverHideTimer) {
      hoverHideTimer = setTimeout(fadeOutHoverQuote, 140);
    }
  };

  const handleDocumentFocusIn = (ev: { target?: DomElement | null }) => {
    if (activeMode !== "bot" || !activeEntry) return;
    if (ev.target?.closest?.(`#${HOVER_QUOTE_ID}`)) {
      if (hoverHideTimer) {
        clearTimeout(hoverHideTimer);
        hoverHideTimer = null;
      }
      return;
    }
    const row = ev.target?.closest?.("[data-message-id]");
    if (
      row &&
      (row.closest?.('[data-testid="agent-chat-scroll"]') || row.closest?.(`#${PROJECT_THREAD_ID}`))
    ) {
      showHoverQuoteForRow(row);
    }
  };

  const summarizeWebCard = (
    item: WebProjectThreadItem,
  ): { tag: string; title: string; snippet: string; body: string; iconSvg: string; colorVar: string } => {
    const data =
      item.card?.data && typeof item.card.data === "object"
        ? (item.card.data as Record<string, unknown>)
        : {};
    const kind = item.card?.kind ?? "";
    if (kind === "watch-forward") {
      const cat = typeof data.category === "string" ? data.category : "completed";
      const body = typeof data.body === "string" ? data.body : item.snippetPreview;
      const iconMeta =
        cat === "permission"
          ? { iconSvg: SVG_SHIELD, colorVar: "var(--pw-warning)" }
          : cat === "question"
            ? { iconSvg: SVG_HELP, colorVar: "var(--pw-accent)" }
            : cat === "failed"
              ? { iconSvg: SVG_ALERT_CIRCLE, colorVar: "var(--pw-danger)" }
              : { iconSvg: SVG_CHECK_CIRCLE, colorVar: "var(--pw-success)" };
      return {
        tag: `回传·${typeof data.categoryLabel === "string" ? data.categoryLabel : "进展"}`,
        title: typeof data.agentTitle === "string" ? data.agentTitle : "目标对话",
        snippet: compactOneLineText(body),
        body,
        ...iconMeta,
      };
    }
    if (kind === "watch-receipt") {
      const status = typeof data.status === "string" ? data.status : "accepted";
      const body = typeof data.message === "string" ? data.message : item.snippetPreview;
      const iconMeta =
        status === "failed"
          ? { iconSvg: SVG_ALERT_CIRCLE, colorVar: "var(--pw-danger)" }
          : status === "ok"
            ? { iconSvg: SVG_CHECK_CIRCLE, colorVar: "var(--pw-success)" }
            : status === "blocked"
              ? { iconSvg: SVG_ALERT_TRIANGLE, colorVar: "var(--pw-warning)" }
              : { iconSvg: SVG_SEND, colorVar: "var(--pw-accent)" };
      return {
        tag: "回执",
        title: typeof data.agentTitle === "string" ? data.agentTitle : "操作回执",
        snippet: compactOneLineText(body),
        body,
        ...iconMeta,
      };
    }
    if (kind === "watch-dispatch-status") {
      const body = typeof data.summary === "string" ? data.summary : item.snippetPreview;
      return {
        tag: "派发",
        title: typeof data.agentTitle === "string" ? data.agentTitle : "派发状态",
        snippet: compactOneLineText(body),
        body,
        iconSvg: SVG_BOT,
        colorVar: "var(--pw-accent)",
      };
    }
    if (kind === "watch-handoff") {
      const body = [data.beforeText, data.body, data.userText].filter(part => typeof part === "string" && part).join("\n\n") || item.snippetPreview;
      return {
        tag: "转交",
        title: typeof data.agentTitle === "string" ? data.agentTitle : "转交事件",
        snippet: compactOneLineText(body),
        body,
        iconSvg: SVG_BOT,
        colorVar: "var(--pw-accent)",
      };
    }
    const body = item.text || item.snippetPreview;
    return {
      tag: "星台",
      title: item.snippetPreview.slice(0, 48) || "星台记录",
      snippet: compactOneLineText(body),
      body,
      iconSvg: SVG_BELL,
      colorVar: "var(--pw-accent)",
    };
  };

  const selectProjectFilter = (projectKey: string | null) => {
    closeProjectMenu();
    if (!activeEntry) return;
    const normalized = projectKey?.trim() || null;
    const onWatchtowerNow = /\/plugin\/paseo-watch\/surface\/watchtower\/?$/.test(window.location.pathname || "");
    if (onWatchtowerNow && activeEntry.onOpenProjectScreen) {
      activeEntry.activeProjectKey = null;
      activeEntry.onSelectProject?.(null);
      if (normalized) activeEntry.onOpenProjectScreen(normalized);
      renderNow();
      return;
    }
    const prevKey = activeEntry.activeProjectKey;
    if (prevKey === normalized) return;
    if (prevKey === null && normalized !== null) {
      const scroller = findActiveNativeScroller();
      if (scroller && typeof scroller.scrollTop === "number") {
        savedNativeScrollTop = scroller.scrollTop;
      }
    }
    activeEntry.activeProjectKey = normalized;
    activeEntry.onSelectProject?.(normalized);
    renderNow();
    if (prevKey !== null && normalized === null) {
      const scroller = findActiveNativeScroller();
      if (scroller && !prefersReducedMotion()) {
        if (viewEnterTimer) {
          clearTimeout(viewEnterTimer);
          viewEnterTimer = null;
        }
        if (viewEnterEl && viewEnterEl !== scroller) {
          removeAttrIfPresent(viewEnterEl, "data-pw-view-enter");
        }
        viewEnterEl = scroller;
        scroller.setAttribute("data-pw-view-enter", "1");
        viewEnterTimer = setTimeout(() => {
          viewEnterTimer = null;
          if (viewEnterEl) {
            removeAttrIfPresent(viewEnterEl, "data-pw-view-enter");
            viewEnterEl = null;
          }
        }, 200);
      }
      if (savedNativeScrollTop !== null) {
        const targetTop = savedNativeScrollTop;
        savedNativeScrollTop = null;
        const restore = () => {
          const s = findActiveNativeScroller();
          if (s) s.scrollTop = targetTop;
        };
        if (window.requestAnimationFrame) {
          window.requestAnimationFrame(() => {
            restore();
            window.requestAnimationFrame?.(restore);
          });
        } else {
          restore();
        }
      }
    }
  };

  const mediaKindMeta = (kind: WatchMediaKind): { label: string; icon: string; placeholder: string } => {
    switch (kind) {
      case "image":
        return { label: "图片", icon: SVG_IMAGE, placeholder: "图片文件" };
      case "video":
        return { label: "视频", icon: SVG_FILM, placeholder: "视频文件 · 可加载预览或下载" };
      case "audio":
        return { label: "音频", icon: SVG_AUDIO, placeholder: "音频文件 · 点击加载内联播放或下载" };
      case "pdf":
        return { label: "PDF", icon: SVG_FILE_TEXT, placeholder: "PDF 文档 · 可加载预览或下载" };
      case "text":
        return { label: "文本", icon: SVG_FILE_TEXT, placeholder: "文本文件 · 点击加载内容预览或下载" };
      case "file":
        return { label: "文件", icon: SVG_FILE_TEXT, placeholder: "附件文件 · 无法预览，可下载查看" };
    }
  };

  const renderProjectMediaCard = (
    seg: Extract<WatchRichSegment, { kind: "media" }>,
    opts: {
      mediaRpc?: WebWatchMediaRpc;
      serverId?: string | null;
      agentId?: string;
      eventId?: string;
      requireConsent?: boolean;
    },
  ): DomElement => {
    const leafName = seg.src.trim().split(/[?#]/)[0]?.split(/[\\/]/).filter(Boolean).pop() || seg.src;
    let resolvedKind: WatchMediaKind = seg.mediaKind;
    let resolvedName = seg.title?.trim() || leafName;
    let resolvedUrl: string | null = seg.isLocal ? null : seg.src;
    let disposed = false;
    let activeController: AbortController | null = null;
    let activeTransferId: string | null = null;
    let createdBlobUrl: string | null = null;
    let unmountStage: (() => void) | null = null;

    const cleanupCurrent = () => {
      if (activeController) {
        activeController.abort();
        activeController = null;
      }
      if (activeTransferId && opts.mediaRpc) {
        const tid = activeTransferId;
        activeTransferId = null;
        void opts.mediaRpc.cancelMedia({ transferId: tid }).catch(() => {});
      }
      if (unmountStage) {
        try { unmountStage(); } catch { /* ignore */ }
        unmountStage = null;
      }
      if (createdBlobUrl) {
        revokeWebBlobUrl(createdBlobUrl);
        createdBlobUrl = null;
      }
    };

    const disposeCard = () => {
      if (disposed) return;
      disposed = true;
      cleanupCurrent();
      projectThreadMediaDisposers.delete(disposeCard);
    };
    projectThreadMediaDisposers.add(disposeCard);

    const card = document.createElement("div");
    card.setAttribute("class", "pw-pt-media-card");
    card.setAttribute("data-testid", "paseo-watch-project-media-card");
    card.setAttribute("data-media-kind", resolvedKind);

    const head = document.createElement("div");
    head.setAttribute("class", "pw-pt-media-head");

    const headLeft = document.createElement("div");
    headLeft.setAttribute("class", "pw-pt-media-head-left");
    const iconSpan = document.createElement("span");
    iconSpan.setAttribute("class", "pw-pt-media-icon");
    const titleSpan = document.createElement("span");
    titleSpan.setAttribute("class", "pw-pt-media-title");
    headLeft.appendChild(iconSpan);
    headLeft.appendChild(titleSpan);

    const headRight = document.createElement("div");
    headRight.setAttribute("class", "pw-pt-media-head-right");
    const kindSpan = document.createElement("span");
    kindSpan.setAttribute("class", "pw-pt-media-kind");
    const actionsSpan = document.createElement("span");
    actionsSpan.setAttribute("class", "pw-pt-media-actions");
    headRight.appendChild(kindSpan);
    headRight.appendChild(actionsSpan);

    head.appendChild(headLeft);
    head.appendChild(headRight);

    const body = document.createElement("div");
    body.setAttribute("class", "pw-pt-media-body");

    card.appendChild(head);
    card.appendChild(body);

    const syncHeader = () => {
      const meta = mediaKindMeta(resolvedKind);
      setAttrIfChanged(card, "data-media-kind", resolvedKind);
      iconSpan.innerHTML = meta.icon;
      titleSpan.textContent = resolvedName;
      setAttrIfChanged(titleSpan, "title", resolvedName);
      kindSpan.textContent = meta.label;
      actionsSpan.innerHTML = "";
      if (resolvedUrl) {
        const url = resolvedUrl;
        if (resolvedKind === "image") {
          const maxBtn = document.createElement("button");
          maxBtn.setAttribute("type", "button");
          maxBtn.setAttribute("class", "pw-pt-media-icon-btn");
          maxBtn.setAttribute("aria-label", "放大查看图片");
          maxBtn.setAttribute("title", "放大查看图片");
          maxBtn.innerHTML = SVG_MAXIMIZE;
          maxBtn.addEventListener("click", () => {
            openWatchImageLightbox({ url, title: resolvedName, theme: manager.theme });
          });
          actionsSpan.appendChild(maxBtn);
        }
        if (resolvedKind === "file") return;
        const dlBtn = document.createElement("button");
        dlBtn.setAttribute("type", "button");
        dlBtn.setAttribute("class", "pw-pt-media-dl-btn");
        dlBtn.setAttribute("data-testid", "paseo-watch-project-media-download");
        dlBtn.setAttribute("aria-label", "下载媒体文件");
        dlBtn.innerHTML = `${SVG_DOWNLOAD}<span>下载</span>`;
        dlBtn.addEventListener("click", () => triggerWebDownload(url, resolvedName));
        actionsSpan.appendChild(dlBtn);
      }
    };

    const renderFallback = (message: string, allowRetry: boolean) => {
      resolvedUrl = null;
      syncHeader();
      setAttrIfChanged(card, "data-pw-media-state", "error");
      body.innerHTML = "";
      const row = document.createElement("div");
      row.setAttribute("class", "pw-pt-media-status");
      row.setAttribute("data-testid", "paseo-watch-project-media-fallback");
      const left = document.createElement("div");
      left.setAttribute("class", "pw-pt-media-status-left");
      const warnIcon = document.createElement("span");
      Object.assign(warnIcon.style, { display: "inline-flex", color: "var(--pw-warning)", flex: "0 0 auto" });
      warnIcon.innerHTML = SVG_ALERT_CIRCLE;
      const msg = document.createElement("span");
      msg.textContent = message;
      left.appendChild(warnIcon);
      left.appendChild(msg);
      row.appendChild(left);
      if (allowRetry) {
        const btns = document.createElement("div");
        btns.setAttribute("class", "pw-pt-media-status-btns");
        const retryBtn = document.createElement("button");
        retryBtn.setAttribute("type", "button");
        retryBtn.setAttribute("class", "pw-pt-media-inline-btn");
        retryBtn.setAttribute("data-testid", "paseo-watch-project-media-retry");
        retryBtn.setAttribute("aria-label", "重试加载媒体");
        retryBtn.innerHTML = `${SVG_ROTATE_CCW}<span>重试</span>`;
        retryBtn.addEventListener("click", () => { void startLoad(false); });
        btns.appendChild(retryBtn);
        row.appendChild(btns);
      }
      body.appendChild(row);
    };

    const renderReady = (url: string, textPreview?: string) => {
      resolvedUrl = url;
      syncHeader();
      setAttrIfChanged(card, "data-pw-media-state", "ready");
      body.innerHTML = "";
      if (resolvedKind === "file") {
        const row = document.createElement("div");
        row.setAttribute("class", "pw-pt-media-status");
        const left = document.createElement("div");
        left.setAttribute("class", "pw-pt-media-status-left");
        const ic = document.createElement("span");
        Object.assign(ic.style, { display: "inline-flex", flex: "0 0 auto" });
        ic.innerHTML = SVG_FILE_TEXT;
        const txt = document.createElement("span");
        txt.textContent = `${resolvedName} 支持直接下载到本地保存`;
        left.appendChild(ic);
        left.appendChild(txt);
        const btns = document.createElement("div");
        btns.setAttribute("class", "pw-pt-media-status-btns");
        const dlBtn = document.createElement("button");
        dlBtn.setAttribute("type", "button");
        dlBtn.setAttribute("class", "pw-pt-media-inline-btn");
        dlBtn.innerHTML = `${SVG_DOWNLOAD}<span>下载文件</span>`;
        dlBtn.addEventListener("click", () => triggerWebDownload(url, resolvedName));
        btns.appendChild(dlBtn);
        row.appendChild(left);
        row.appendChild(btns);
        body.appendChild(row);
        return;
      }
      const stage = document.createElement("div");
      body.appendChild(stage);
      const t = manager.theme;
      unmountStage = mountWatchWebMedia(stage, {
        kind: resolvedKind,
        url,
        title: resolvedName,
        borderColor: t.border,
        bgColor: t.surface0,
        textColor: t.foreground,
        text: textPreview,
        onOpenLightbox:
          resolvedKind === "image"
            ? (opener) => openWatchImageLightbox({ url, title: resolvedName, theme: manager.theme, opener })
            : undefined,
      });
      if (resolvedKind === "image") {
        const imgEl = stage.querySelector?.("img");
        imgEl?.addEventListener("error", () => {
          if (!disposed) renderFallback("图片文件损坏或已失效，暂无法预览", true);
        });
      }
    };

    const startLoad = async (downloadAfter: boolean) => {
      if (disposed) return;
      cleanupCurrent();
      if (!seg.isLocal) {
        renderReady(seg.src);
        if (downloadAfter) triggerWebDownload(seg.src, resolvedName);
        return;
      }
      const rpc = opts.mediaRpc;
      if (!rpc) {
        renderFallback("当前环境暂不支持内联媒体加载", false);
        return;
      }
      setAttrIfChanged(card, "data-pw-media-state", "loading");
      syncHeader();
      body.innerHTML = "";
      const loadBox = document.createElement("div");
      loadBox.setAttribute("class", "pw-pt-media-loading");
      if (resolvedKind === "image") loadBox.setAttribute("data-image", "1");
      const loadRow = document.createElement("div");
      loadRow.setAttribute("class", "pw-pt-media-loading-row");
      const loadIcon = document.createElement("span");
      Object.assign(loadIcon.style, { display: "inline-flex", flex: "0 0 auto" });
      loadIcon.innerHTML = mediaKindMeta(resolvedKind).icon;
      const loadText = document.createElement("span");
      loadText.textContent = "正在加载媒体… 0%";
      loadRow.appendChild(loadIcon);
      loadRow.appendChild(loadText);
      const track = document.createElement("div");
      track.setAttribute("class", "pw-pt-media-progress");
      track.setAttribute("role", "progressbar");
      track.setAttribute("aria-label", "媒体加载进度");
      track.setAttribute("aria-valuemin", "0");
      track.setAttribute("aria-valuemax", "100");
      track.setAttribute("aria-valuenow", "0");
      const fill = document.createElement("div");
      fill.setAttribute("class", "pw-pt-media-progress-fill");
      track.appendChild(fill);
      loadBox.appendChild(loadRow);
      loadBox.appendChild(track);
      body.appendChild(loadBox);

      const controller = new AbortController();
      const transferId = `pt-media-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      activeController = controller;
      activeTransferId = transferId;
      const targetServerId = seg.serverId ?? opts.serverId ?? null;
      const target: WebWatchMediaTarget = {
        path: seg.src,
        transferId,
        serverId: targetServerId,
        ...(opts.agentId ? { agentId: opts.agentId } : {}),
        ...(opts.eventId ? { eventId: opts.eventId } : {}),
      };

      try {
        const info = targetServerId
          ? await rpc.fetchMedia(target)
          : await retryRead(() => rpc.inspectMedia(target), controller.signal);
        if (disposed || activeController !== controller) return;
        const readTarget: WebWatchMediaTarget = targetServerId
          ? { path: info.path, transferId }
          : target;
        if (info.size > 128 * 1024 * 1024) throw new Error("文件超过预览上限");
        const parts: Uint8Array[] = [];
        for (let offset = 0; offset < info.size; offset += 512 * 1024) {
          if (disposed || activeController !== controller) return;
          const length = Math.min(512 * 1024, info.size - offset);
          const bytes = await retryRead(
            () => rpc.readChunk({ ...readTarget, offset, length, version: info.version }),
            controller.signal,
          );
          if (disposed || activeController !== controller) return;
          if (bytes.length !== length) throw new Error("媒体分片不完整，请重试");
          parts.push(bytes);
          const pct = Math.max(0, Math.min(100, Math.round(((offset + bytes.length) / Math.max(1, info.size)) * 100)));
          loadText.textContent = `正在加载媒体… ${pct}%`;
          fill.style.width = `${pct}%`;
          track.setAttribute("aria-valuenow", String(pct));
        }
        if (disposed || activeController !== controller) return;
        activeTransferId = null;
        resolvedKind = info.kind;
        if (!seg.title?.trim() && info.title) resolvedName = info.title;
        let textPreview: string | undefined;
        if (info.kind === "text") {
          const buf = new Uint8Array(Math.min(info.size, 64 * 1024));
          let written = 0;
          for (const part of parts) {
            const count = Math.min(part.length, buf.length - written);
            buf.set(part.subarray(0, count), written);
            written += count;
            if (written >= buf.length) break;
          }
          textPreview =
            decodeMediaText(buf) +
            (info.size > buf.length ? "\n… 仅显示部分内容，请下载完整文件" : "");
        }
        const blobUrl = createWebMediaUrl(parts, info.mime);
        if (!blobUrl) throw new Error("当前设备无法预览此文件。");
        createdBlobUrl = blobUrl;
        renderReady(blobUrl, textPreview);
        if (downloadAfter) triggerWebDownload(blobUrl, resolvedName);
      } catch (err) {
        if (disposed || activeController !== controller) return;
        activeTransferId = null;
        renderFallback(formatWatchMediaError(err), true);
      }
    };

    const renderDeferredPlaceholder = (hintText: string, loadLabel: string | null) => {
      syncHeader();
      setAttrIfChanged(card, "data-pw-media-state", "placeholder");
      body.innerHTML = "";
      const row = document.createElement("div");
      row.setAttribute("class", "pw-pt-media-status");
      row.setAttribute("data-testid", "paseo-watch-project-media-placeholder");
      const left = document.createElement("div");
      left.setAttribute("class", "pw-pt-media-status-left");
      const ic = document.createElement("span");
      Object.assign(ic.style, { display: "inline-flex", flex: "0 0 auto" });
      ic.innerHTML = mediaKindMeta(resolvedKind).icon;
      const txt = document.createElement("span");
      txt.textContent = hintText;
      left.appendChild(ic);
      left.appendChild(txt);
      const btns = document.createElement("div");
      btns.setAttribute("class", "pw-pt-media-status-btns");
      if (loadLabel) {
        const loadBtn = document.createElement("button");
        loadBtn.setAttribute("type", "button");
        loadBtn.setAttribute("class", "pw-pt-media-inline-btn");
        loadBtn.setAttribute("data-testid", "paseo-watch-project-media-load");
        loadBtn.innerHTML = `${mediaKindMeta(resolvedKind).icon}<span>${loadLabel}</span>`;
        loadBtn.addEventListener("click", () => { void startLoad(false); });
        btns.appendChild(loadBtn);
      }
      const dlBtn = document.createElement("button");
      dlBtn.setAttribute("type", "button");
      dlBtn.setAttribute("class", "pw-pt-media-inline-btn");
      dlBtn.innerHTML = `${SVG_DOWNLOAD}<span>${loadLabel ? "下载" : "下载文件"}</span>`;
      dlBtn.addEventListener("click", () => { void startLoad(true); });
      btns.appendChild(dlBtn);
      row.appendChild(left);
      row.appendChild(btns);
      body.appendChild(row);
    };

    syncHeader();
    if (opts.requireConsent) {
      renderDeferredPlaceholder("转发内容中的媒体默认不自动拉取", "加载此媒体文件");
    } else if (seg.isLocal && seg.mediaKind !== "image") {
      renderDeferredPlaceholder(
        mediaKindMeta(seg.mediaKind).placeholder,
        seg.mediaKind === "file" ? null : "加载预览",
      );
    } else {
      void startLoad(false);
    }
    return card;
  };

  const renderProjectRichContentInto = (
    container: DomElement,
    raw: string,
    opts: {
      mediaRpc?: WebWatchMediaRpc;
      serverId?: string | null;
      agentId?: string;
      eventId?: string;
      requireConsent?: boolean;
    },
  ): void => {
    container.innerHTML = "";
    const parsed = parseWatchRichContent(raw || "");
    const segments: WatchRichSegment[] = opts.requireConsent
      ? parsed.segments.flatMap((seg) =>
          seg.kind === "markdown" ? parseForwardedMarkdownImages(seg.text) : [seg],
        )
      : parsed.segments;
    const hasMedia = segments.some((seg) => seg.kind === "media");
    if (!hasMedia) {
      renderSafeMarkdownInto(container, raw);
      return;
    }
    const richRoot = document.createElement("div");
    richRoot.setAttribute("class", "pw-pt-rich-root");
    for (const seg of segments) {
      if (seg.kind === "markdown") {
        const mdEl = document.createElement("div");
        mdEl.setAttribute("class", "pw-pt-md-seg");
        renderSafeMarkdownInto(mdEl, seg.text);
        richRoot.appendChild(mdEl);
      } else {
        richRoot.appendChild(renderProjectMediaCard(seg, opts));
      }
    }
    container.appendChild(richRoot);
  };

  const toggleProjectSystemCards = (nextInclude: boolean) => {
    const key = activeEntry?.activeProjectKey;
    if (!key) return;
    threadFetchGen += 1;
    disposeProjectThreadMedia();
    threadState.includeSystemCards = nextInclude;
    threadState.items = [];
    threadState.lookingBack = false;
    threadState.windowed = false;
    threadState.totalCount = 0;
    threadState.hiddenSystemCardCount = 0;
    threadState.hasMore = false;
    threadState.nextBeforeMessageId = undefined;
    threadState.partial = false;
    threadState.partialReason = undefined;
    threadState.error = null;
    threadState.manualRefreshing = false;
    threadState.loadingMore = false;
    threadState.expandedCards = new Set();
    threadState.expandedQuotes = new Set();
    lastRenderedThreadSig = null;
    void loadProjectThreadPage(key, undefined, false);
  };

  const updateProjectThreadChrome = () => {
    if (!projectThreadEl || !activeEntry || !activeEntry.activeProjectKey) return;
    const barMeta = projectThreadEl.querySelector?.(".pw-pt-meta");
    const barDec = projectThreadEl.querySelector?.(".pw-pt-dec");
    const systemActions = projectThreadEl.querySelector?.("[data-pw-pt-system-actions]") ?? null;
    const sysToggleEl = projectThreadEl.querySelector?.('[data-testid="paseo-watch-project-system-toggle"]');
    const refreshEl = projectThreadEl.querySelector?.('[data-testid="paseo-watch-project-refresh"]');
    const partialEl = projectThreadEl.querySelector?.('[data-testid="paseo-watch-project-partial"]');
    const partialTextEl = projectThreadEl.querySelector?.("[data-pw-pt-partial-text]");

    const isEmptyLoading =
      threadState.loading && threadState.items.length === 0 && threadState.decisions.length === 0;
    notifyWebProjectLoading(isEmptyLoading || (threadState.manualRefreshing && threadState.loading));

    if (barMeta) {
      barMeta.textContent = isEmptyLoading
        ? (threadState.includeSystemCards ? "项目记录" : "项目汇报")
        : threadState.manualRefreshing && threadState.loading
          ? "刷新中…"
          : threadState.windowed ? `当前 ${threadState.items.length} 条` : threadState.includeSystemCards
            ? `项目记录 · ${threadState.totalCount} 条`
            : `项目汇报 · ${threadState.totalCount} 条`;
    }
    if (sysToggleEl) {
      const showSysToggle =
        threadState.includeSystemCards ||
        threadState.hiddenSystemCardCount > 0 ||
        threadState.knownHasSystemCards;
      if (showSysToggle) {
        removeAttrIfPresent(systemActions, "hidden");
        removeAttrIfPresent(sysToggleEl, "hidden");
        sysToggleEl.textContent = threadState.includeSystemCards ? "隐藏系统记录" : "显示系统记录";
        setAttrIfChanged(sysToggleEl, "aria-pressed", threadState.includeSystemCards ? "true" : "false");
        setAttrIfChanged(sysToggleEl, "data-active", threadState.includeSystemCards ? "1" : "0");
        setAttrIfChanged(sysToggleEl, "data-hidden-count", String(threadState.hiddenSystemCardCount));
        const tip = threadState.includeSystemCards
          ? "点击仅看项目汇报（隐藏派发与回执记录）"
          : threadState.hiddenSystemCardCount > 0
            ? `显示派发与回执记录（已隐藏 ${threadState.hiddenSystemCardCount} 条）`
            : "显示派发与回执记录";
        setAttrIfChanged(sysToggleEl, "title", tip);
        setAttrIfChanged(sysToggleEl, "aria-label", tip);
      } else {
        if (systemActions) setAttrIfChanged(systemActions, "hidden", "");
        setAttrIfChanged(sysToggleEl, "hidden", "");
      }
    }
    if (partialEl) {
      if ((threadState.partial || threadState.error) && threadState.items.length > 0) {
        if (partialTextEl) {
          partialTextEl.textContent =
            threadState.error || threadState.partialReason || "观星 Bot 历史暂不完整，请刷新后重试";
        }
        removeAttrIfPresent(partialEl, "hidden");
      } else {
        setAttrIfChanged(partialEl, "hidden", "");
      }
    }
    if (barDec) {
      const activeDecs = threadState.decisions.filter(
        (d) => d.status === "open" || d.status === "resolving",
      ).length;
      if (activeDecs > 0) {
        barDec.textContent = `待决策 ${activeDecs}`;
        removeAttrIfPresent(barDec, "hidden");
      } else {
        setAttrIfChanged(barDec, "hidden", "");
      }
    }
    if (refreshEl) {
      refreshEl.disabled = threadState.loading;
      const label = threadState.lookingBack ? "回到最新记录" : "刷新项目对话";
      setAttrIfChanged(refreshEl, "aria-label", label);
      setAttrIfChanged(refreshEl, "title", label);
    }
  };

  const computeProjectThreadRenderSig = (): string => {
    const isEmptyLoading =
      threadState.loading && threadState.items.length === 0 && threadState.decisions.length === 0;
    return JSON.stringify([
      threadState.scopeKey,
      threadState.includeSystemCards,
      isEmptyLoading,
      threadState.error,
      threadState.hasMore,
      threadState.nextBeforeMessageId ?? "",
      threadState.hiddenSystemCardCount,
      threadState.items.map((i) => `${i.messageId}:${i.text.length}:${i.card?.kind ?? ""}`),
      threadState.decisions.map(
        (d) => `${d.id}:${d.status}:${d.resolutionNote ?? ""}:${d.answerIntent?.text ?? ""}`,
      ),
    ]);
  };

  const renderProjectThreadBody = (): boolean => {
    if (!projectThreadEl || !activeEntry || !activeEntry.activeProjectKey) return false;
    const key = activeEntry.activeProjectKey;
    const projectName = resolveProjectLabelFromList(key, activeEntry.projects);
    const scrollEl = projectThreadEl.querySelector?.(".pw-pt-scroll");
    updateProjectThreadChrome();
    if (!scrollEl) return false;

    const nextSig = computeProjectThreadRenderSig();
    const hasExistingDom = Boolean(scrollEl.children && scrollEl.children.length > 0);
    if (hasExistingDom && lastRenderedThreadSig === nextSig) {
      if (pendingLocateMessageId) {
        const targetId = pendingLocateMessageId;
        if (scrollToWatchMessageInDom(targetId, { instant: true })) {
          pendingLocateMessageId = null;
          return true;
        }
      }
      return false;
    }
    lastRenderedThreadSig = nextSig;

    disposeProjectThreadMedia();
    scrollEl.innerHTML = "";
    const isEmptyLoading =
      threadState.loading && threadState.items.length === 0 && threadState.decisions.length === 0;
    const isFreshScopeEnter =
      !isEmptyLoading && threadState.scopeKey !== null && lastAnimatedThreadScopeKey !== threadState.scopeKey;
    if (projectEnterTimer) {
      clearTimeout(projectEnterTimer);
      projectEnterTimer = null;
    }
    if (projectEnterRaf && window.cancelAnimationFrame) {
      window.cancelAnimationFrame(projectEnterRaf);
      projectEnterRaf = 0;
    }
    if (isFreshScopeEnter) {
      lastAnimatedThreadScopeKey = threadState.scopeKey;
      if (!prefersReducedMotion()) {
        removeAttrIfPresent(scrollEl, "data-pw-enter");
        const armProjectEnter = () => {
          projectEnterRaf = 0;
          if (!scrollEl.isConnected) return;
          scrollEl.setAttribute("data-pw-enter", "1");
          projectEnterTimer = setTimeout(() => {
            projectEnterTimer = null;
            removeAttrIfPresent(scrollEl, "data-pw-enter");
          }, 220);
        };
        if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
          projectEnterRaf = window.requestAnimationFrame(armProjectEnter);
        } else {
          armProjectEnter();
        }
      }
    } else {
      removeAttrIfPresent(scrollEl, "data-pw-enter");
    }

    if (isEmptyLoading) {
      const box = document.createElement("div");
      box.setAttribute("class", "pw-pt-state");
      box.setAttribute("data-testid", "paseo-watch-project-loading");
      const t = document.createElement("div");
      t.setAttribute("class", "pw-pt-state-hint");
      t.textContent = threadState.includeSystemCards ? "正在载入项目记录…" : "正在载入项目汇报…";
      box.appendChild(t);
      scrollEl.appendChild(box);
      return false;
    }

    if (threadState.error && threadState.items.length === 0) {
      const box = document.createElement("div");
      box.setAttribute("class", "pw-pt-state");
      box.setAttribute("data-testid", "paseo-watch-project-error");
      const title = document.createElement("div");
      title.setAttribute("class", "pw-pt-state-title");
      title.textContent = "无法加载项目对话";
      const hint = document.createElement("div");
      hint.setAttribute("class", "pw-pt-state-hint");
      hint.textContent = threadState.error;
      const btnRow = document.createElement("div");
      btnRow.setAttribute("class", "pw-pt-state-actions");
      const retryBtn = document.createElement("button");
      retryBtn.setAttribute("type", "button");
      retryBtn.setAttribute("class", "pw-pt-state-btn");
      retryBtn.textContent = "重试";
      retryBtn.addEventListener("click", () => { void loadProjectThreadPage(key, undefined, false); });
      const backBtn = document.createElement("button");
      backBtn.setAttribute("type", "button");
      backBtn.setAttribute("class", "pw-pt-state-btn");
      backBtn.textContent = "切回全部";
      backBtn.addEventListener("click", () => selectProjectFilter(null));
      btnRow.appendChild(retryBtn);
      btnRow.appendChild(backBtn);
      box.appendChild(title);
      box.appendChild(hint);
      box.appendChild(btnRow);
      scrollEl.appendChild(box);
      return false;
    }

    const visibleDecisions = threadState.decisions.filter(
      (d) => d.status === "open" || d.status === "resolving" || d.status === "resolved",
    );
    if (!threadState.hasMore && threadState.items.length === 0 && visibleDecisions.length === 0) {
      const box = document.createElement("div");
      box.setAttribute("class", "pw-pt-state");
      box.setAttribute("data-testid", "paseo-watch-project-empty");
      const hasHiddenSys = !threadState.includeSystemCards && threadState.hiddenSystemCardCount > 0;
      const title = document.createElement("div");
      title.setAttribute("class", "pw-pt-state-title");
      title.textContent = hasHiddenSys ? "该项目暂无项目汇报" : "该项目暂无关联对话记录";
      const hint = document.createElement("div");
      hint.setAttribute("class", "pw-pt-state-hint");
      hint.textContent = hasHiddenSys
        ? `已隐藏 ${threadState.hiddenSystemCardCount} 条派发与回执记录。可显示记录，或在下方发送消息。`
        : `可在下方向观星 Bot 发送关于「${projectName}」的消息或附件。`;
      const btnRow = document.createElement("div");
      btnRow.setAttribute("class", "pw-pt-state-actions");
      if (hasHiddenSys) {
        const showSysBtn = document.createElement("button");
        showSysBtn.setAttribute("type", "button");
        showSysBtn.setAttribute("class", "pw-pt-state-btn");
        showSysBtn.textContent = "显示系统记录";
        showSysBtn.addEventListener("click", () => toggleProjectSystemCards(true));
        btnRow.appendChild(showSysBtn);
      }
      const backBtn = document.createElement("button");
      backBtn.setAttribute("type", "button");
      backBtn.setAttribute("class", "pw-pt-state-btn");
      backBtn.textContent = "切回全部";
      backBtn.addEventListener("click", () => selectProjectFilter(null));
      btnRow.appendChild(backBtn);
      box.appendChild(title);
      box.appendChild(hint);
      box.appendChild(btnRow);
      scrollEl.appendChild(box);
      return false;
    }

    if (threadState.hasMore && threadState.nextBeforeMessageId) {
      const moreBtn = document.createElement("button");
      moreBtn.setAttribute("type", "button");
      moreBtn.setAttribute("class", "pw-pt-more");
      moreBtn.setAttribute("data-testid", "paseo-watch-project-load-more");
      moreBtn.textContent = threadState.loadingMore ? "加载中…" : "加载更早记录";
      moreBtn.disabled = threadState.loadingMore;
      const anchorId = threadState.nextBeforeMessageId;
      moreBtn.addEventListener("click", () => {
        void loadProjectThreadPage(key, anchorId, true);
      });
      scrollEl.appendChild(moreBtn);
    }

    const triggerInlineQuote = (
      item: WebProjectThreadItem,
      restoreTarget: DomElement,
      sourceLabel?: string,
    ) => {
      const snippet = trimQuoteSnippet(item.snippetPreview || item.text);
      if (!snippet || !activeEntry) return;
      applyQuoteDraft({
        hostId: activeEntry.serverId ?? null,
        quoteRef: {
          refId: item.messageId,
          role: item.role,
          kind: "reply",
          snippet,
          projectKey: key,
        },
        ...(sourceLabel ? { sourceLabel } : {}),
        projectLabel: projectName,
        restoreFocusTarget: restoreTarget,
      });
    };

    const currentMediaRpc = activeEntry.mediaRpc;

    for (const item of threadState.items) {
      const row = document.createElement("div");
      row.setAttribute("class", "pw-pt-row");
      row.setAttribute("data-message-id", item.messageId);
      row.setAttribute("data-watch-role", item.role);
      row.setAttribute("data-watch-project-key", key);
      row.setAttribute("data-watch-snippet", item.snippetPreview || item.text);

      const isCard = item.role === "card" && item.card?.kind !== "watch-quoted-reply";
      if (isCard) {
        row.setAttribute("data-pw-card", "1");
        const summary = summarizeWebCard(item);
        const cardKind = item.card?.kind ?? "";
        const cardData =
          item.card?.data && typeof item.card.data === "object"
            ? (item.card.data as Record<string, unknown>)
            : {};
        const cardMediaOpts = {
          mediaRpc: currentMediaRpc,
          serverId: typeof cardData.serverId === "string" ? cardData.serverId : null,
          agentId:
            typeof cardData.agentId === "string"
              ? cardData.agentId
              : (item.watchBotId ?? threadState.watchBotId),
          eventId: typeof cardData.eventId === "string" ? cardData.eventId : undefined,
          requireConsent: cardKind === "watch-forward" || cardKind === "watch-handoff",
        };
        const isOpen = threadState.expandedCards.has(item.messageId);
        row.setAttribute("data-expanded", isOpen ? "1" : "0");

        const cardHead = document.createElement("div");
        cardHead.setAttribute("class", "pw-pt-card-head");

        const stripBtn = document.createElement("button");
        stripBtn.setAttribute("type", "button");
        stripBtn.setAttribute("class", "pw-pt-card-strip");
        stripBtn.setAttribute("aria-expanded", isOpen ? "true" : "false");

        const left = document.createElement("span");
        left.setAttribute("class", "pw-pt-card-left");
        const iconSpan = document.createElement("span");
        iconSpan.setAttribute("class", "pw-pt-card-icon");
        iconSpan.style.color = summary.colorVar;
        iconSpan.innerHTML = summary.iconSvg;
        const tag = document.createElement("span");
        tag.setAttribute("class", "pw-pt-card-tag");
        tag.style.color = summary.colorVar;
        tag.textContent = summary.tag;
        const primary = document.createElement("span");
        primary.setAttribute("class", "pw-pt-card-primary");
        appendDomText(primary, summary.title);
        if (summary.snippet && summary.snippet !== summary.title) {
          const snip = document.createElement("span");
          snip.setAttribute("class", "pw-pt-card-snip");
          snip.textContent = ` · ${summary.snippet}`;
          primary.appendChild(snip);
        }
        left.appendChild(iconSpan);
        left.appendChild(tag);
        left.appendChild(primary);

        const right = document.createElement("span");
        right.setAttribute("class", "pw-pt-card-right");
        const timeSpan = document.createElement("span");
        timeSpan.setAttribute("class", "pw-pt-card-time");
        timeSpan.textContent = formatShortClock(item.createdAt);
        const chevron = document.createElement("span");
        chevron.setAttribute("class", "pw-pt-card-chevron");
        chevron.innerHTML = SVG_CHEVRON_DOWN;
        right.appendChild(timeSpan);
        right.appendChild(chevron);

        stripBtn.appendChild(left);
        stripBtn.appendChild(right);

        const actionsWrap = document.createElement("span");
        actionsWrap.setAttribute("class", "pw-pt-card-actions");
        const qCardBtn = document.createElement("button");
        qCardBtn.setAttribute("type", "button");
        qCardBtn.setAttribute("class", "pw-pt-quote-btn");
        qCardBtn.setAttribute("data-testid", "pw-pt-row-quote-btn");
        qCardBtn.setAttribute("aria-label", "引用此卡片");
        qCardBtn.setAttribute("title", "引用此卡片");
        qCardBtn.innerHTML = SVG_QUOTE;
        qCardBtn.addEventListener("click", (ev: { stopPropagation?: () => void }) => {
          ev.stopPropagation?.();
          triggerInlineQuote(item, qCardBtn, summary.title);
        });
        actionsWrap.appendChild(qCardBtn);

        cardHead.appendChild(stripBtn);
        cardHead.appendChild(actionsWrap);
        row.appendChild(cardHead);

        const body = document.createElement("div");
        body.setAttribute("class", "pw-pt-card-body");
        let bodyRendered = false;
        if (isOpen) {
          renderProjectRichContentInto(body, summary.body, cardMediaOpts);
          bodyRendered = true;
        } else {
          body.setAttribute("hidden", "");
        }
        row.appendChild(body);

        stripBtn.addEventListener("click", () => {
          const nextOpen = !threadState.expandedCards.has(item.messageId);
          if (nextOpen) {
            threadState.expandedCards.add(item.messageId);
            if (!bodyRendered) {
              renderProjectRichContentInto(body, summary.body, cardMediaOpts);
              bodyRendered = true;
            }
            removeAttrIfPresent(body, "hidden");
          } else {
            threadState.expandedCards.delete(item.messageId);
            setAttrIfChanged(body, "hidden", "");
          }
          setAttrIfChanged(row, "data-expanded", nextOpen ? "1" : "0");
          setAttrIfChanged(stripBtn, "aria-expanded", nextOpen ? "true" : "false");
        });
      } else {
        const head = document.createElement("div");
        head.setAttribute("class", "pw-pt-row-head");
        const roleEl = document.createElement("span");
        roleEl.setAttribute("class", "pw-pt-role");
        roleEl.textContent = item.role === "user" ? "你" : "观星 Bot";

        const headRight = document.createElement("div");
        headRight.setAttribute("class", "pw-pt-head-right");
        const timeEl = document.createElement("span");
        timeEl.setAttribute("class", "pw-pt-time");
        timeEl.textContent = formatShortClock(item.createdAt);

        const actionsWrap = document.createElement("span");
        actionsWrap.setAttribute("class", "pw-pt-row-actions");
        const qRowBtn = document.createElement("button");
        qRowBtn.setAttribute("type", "button");
        qRowBtn.setAttribute("class", "pw-pt-quote-btn");
        qRowBtn.setAttribute("data-testid", "pw-pt-row-quote-btn");
        qRowBtn.setAttribute("aria-label", "引用整条消息");
        qRowBtn.setAttribute("title", "引用整条消息");
        qRowBtn.innerHTML = SVG_QUOTE;
        qRowBtn.addEventListener("click", (ev: { stopPropagation?: () => void }) => {
          ev.stopPropagation?.();
          triggerInlineQuote(item, qRowBtn);
        });
        actionsWrap.appendChild(qRowBtn);

        headRight.appendChild(timeEl);
        headRight.appendChild(actionsWrap);
        head.appendChild(roleEl);
        head.appendChild(headRight);
        row.appendChild(head);

        if (item.quoteRef) {
          const quoteRef = item.quoteRef;
          const qBtn = document.createElement("button");
          qBtn.setAttribute("type", "button");
          qBtn.setAttribute("class", "pw-pt-quote");
          qBtn.setAttribute("data-testid", "pw-pt-quote-jump");
          const expandedQ = threadState.expandedQuotes.has(item.messageId);
          qBtn.setAttribute("aria-expanded", expandedQ ? "true" : "false");
          const qHead = document.createElement("span");
          qHead.setAttribute("class", "pw-pt-quote-head");
          const qTitle = document.createElement("span");
          qTitle.textContent = quoteRef.kind === "decision" ? "回应决策" : "引用原话";
          const qJump = document.createElement("span");
          qJump.setAttribute("class", "pw-pt-quote-jump");
          qJump.innerHTML = expandedQ ? `${SVG_CHEVRON_UP}<span>收起</span>` : `${SVG_JUMP}<span>定位</span>`;
          qHead.appendChild(qTitle);
          qHead.appendChild(qJump);
          const qSnip = document.createElement("span");
          const formatSnippet = (full: boolean) =>
            full
              ? quoteRef.snippet
              : quoteRef.snippet.length > 110
                ? `${quoteRef.snippet.slice(0, 109)}…`
                : quoteRef.snippet;
          qSnip.textContent = formatSnippet(expandedQ);
          qBtn.appendChild(qHead);
          qBtn.appendChild(qSnip);
          const refTargetId = quoteRef.refId;
          qBtn.addEventListener("click", () => {
            const located = scrollToWatchMessageInDom(refTargetId);
            if (!located) {
              const nextExpanded = !threadState.expandedQuotes.has(item.messageId);
              if (nextExpanded) threadState.expandedQuotes.add(item.messageId);
              else threadState.expandedQuotes.delete(item.messageId);
              qSnip.textContent = formatSnippet(nextExpanded);
              qJump.innerHTML = nextExpanded ? `${SVG_CHEVRON_UP}<span>收起</span>` : `${SVG_JUMP}<span>定位</span>`;
              setAttrIfChanged(qBtn, "aria-expanded", nextExpanded ? "true" : "false");
            }
          });
          row.appendChild(qBtn);
        }

        const body = document.createElement("div");
        body.setAttribute("class", "pw-pt-body");
        renderProjectRichContentInto(body, item.text || item.snippetPreview, {
          mediaRpc: currentMediaRpc,
          agentId: item.watchBotId ?? threadState.watchBotId,
          requireConsent: false,
        });
        row.appendChild(body);
      }

      scrollEl.appendChild(row);
    }

    if (visibleDecisions.length > 0) {
      const sortedDecisions = [
        ...visibleDecisions.filter((d) => d.status === "open" || d.status === "resolving"),
        ...visibleDecisions.filter((d) => d.status === "resolved"),
      ];
      const decList = document.createElement("div");
      decList.setAttribute("class", "pw-pt-decisions");
      decList.setAttribute("data-testid", "paseo-watch-project-decisions");

      for (const dec of sortedDecisions) {
        const isResolved = dec.status === "resolved";
        const isOpenDec = !isResolved || threadState.expandedDecisions.has(dec.id);
        const card = document.createElement("div");
        card.setAttribute("class", "pw-pt-decision");
        card.setAttribute("data-testid", "paseo-watch-project-decision-item");
        card.setAttribute("data-decision-id", dec.id);
        card.setAttribute("data-decision-status", dec.status);
        card.setAttribute("data-expanded", isOpenDec ? "1" : "0");

        const statusMeta =
          dec.status === "open"
            ? { label: "待决策", color: "var(--pw-accent)" }
            : dec.status === "resolving"
              ? { label: "确认中", color: "var(--pw-warning)" }
              : { label: "已拍板", color: "var(--pw-success)" };

        const body = document.createElement("div");
        body.setAttribute("class", "pw-pt-decision-body");
        if (!isOpenDec) body.setAttribute("hidden", "");
        const promptEl = document.createElement("div");
        promptEl.textContent = dec.prompt;
        body.appendChild(promptEl);
        if (dec.status === "resolving" && dec.answerIntent?.text) {
          const intentEl = document.createElement("div");
          intentEl.setAttribute("class", "pw-pt-decision-note");
          intentEl.textContent = `已提交：${dec.answerIntent.text}`;
          body.appendChild(intentEl);
        } else if (dec.status === "open" && dec.options.length > 0) {
          const optsWrap = document.createElement("div");
          optsWrap.setAttribute("class", "pw-pt-decision-opts");
          for (const opt of dec.options) {
            const chip = document.createElement("span");
            chip.setAttribute("class", "pw-pt-decision-opt");
            if (opt.recommended) chip.setAttribute("data-recommended", "1");
            chip.textContent = opt.recommended ? `${opt.label}（推荐）` : opt.label;
            optsWrap.appendChild(chip);
          }
          body.appendChild(optsWrap);
        } else if (isResolved && dec.resolutionNote?.trim()) {
          const noteEl = document.createElement("div");
          noteEl.setAttribute("class", "pw-pt-decision-note");
          noteEl.textContent = `结论：${dec.resolutionNote.trim()}`;
          body.appendChild(noteEl);
        }

        if (isResolved) {
          const stripBtn = document.createElement("button");
          stripBtn.setAttribute("type", "button");
          stripBtn.setAttribute("class", "pw-pt-card-strip");
          stripBtn.setAttribute("aria-expanded", isOpenDec ? "true" : "false");
          const left = document.createElement("span");
          left.setAttribute("class", "pw-pt-decision-left");
          const tag = document.createElement("span");
          tag.setAttribute("class", "pw-pt-decision-tag");
          tag.style.color = statusMeta.color;
          tag.textContent = statusMeta.label;
          const title = document.createElement("span");
          title.setAttribute("class", "pw-pt-decision-title");
          appendDomText(title, dec.title);
          if (dec.resolutionNote?.trim()) {
            const snip = document.createElement("span");
            snip.setAttribute("class", "pw-pt-card-snip");
            snip.textContent = ` · ${compactOneLineText(dec.resolutionNote, 48)}`;
            title.appendChild(snip);
          }
          left.appendChild(tag);
          left.appendChild(title);
          const right = document.createElement("span");
          right.setAttribute("class", "pw-pt-decision-right");
          const tm = document.createElement("span");
          tm.setAttribute("class", "pw-pt-time");
          tm.textContent = formatShortClock(dec.resolvedAt ?? dec.createdAt);
          const chev = document.createElement("span");
          chev.setAttribute("class", "pw-pt-card-chevron");
          chev.innerHTML = SVG_CHEVRON_DOWN;
          right.appendChild(tm);
          right.appendChild(chev);
          stripBtn.appendChild(left);
          stripBtn.appendChild(right);
          stripBtn.addEventListener("click", () => {
            const nextOpen = !threadState.expandedDecisions.has(dec.id);
            if (nextOpen) {
              threadState.expandedDecisions.add(dec.id);
              removeAttrIfPresent(body, "hidden");
            } else {
              threadState.expandedDecisions.delete(dec.id);
              setAttrIfChanged(body, "hidden", "");
            }
            setAttrIfChanged(card, "data-expanded", nextOpen ? "1" : "0");
            setAttrIfChanged(stripBtn, "aria-expanded", nextOpen ? "true" : "false");
          });
          card.appendChild(stripBtn);
        } else {
          const head = document.createElement("div");
          head.setAttribute("class", "pw-pt-decision-head");
          const left = document.createElement("div");
          left.setAttribute("class", "pw-pt-decision-left");
          const tag = document.createElement("span");
          tag.setAttribute("class", "pw-pt-decision-tag");
          tag.style.color = statusMeta.color;
          tag.textContent = statusMeta.label;
          const title = document.createElement("span");
          title.setAttribute("class", "pw-pt-decision-title");
          title.textContent = dec.title;
          left.appendChild(tag);
          left.appendChild(title);
          const right = document.createElement("div");
          right.setAttribute("class", "pw-pt-decision-right");
          if (dec.sourceMessageId) {
            const srcId = dec.sourceMessageId;
            const locBtn = document.createElement("button");
            locBtn.setAttribute("type", "button");
            locBtn.setAttribute("class", "pw-pt-decision-locate");
            locBtn.setAttribute("aria-label", "定位决策关联汇报");
            locBtn.innerHTML = `${SVG_JUMP}<span>定位</span>`;
            locBtn.addEventListener("click", () => { scrollToWatchMessageInDom(srcId); });
            right.appendChild(locBtn);
          }
          const tm = document.createElement("span");
          tm.setAttribute("class", "pw-pt-time");
          tm.textContent = formatShortClock(dec.createdAt);
          right.appendChild(tm);
          head.appendChild(left);
          head.appendChild(right);
          card.appendChild(head);
        }

        card.appendChild(body);
        decList.appendChild(card);
      }

      scrollEl.appendChild(decList);
    }

    let didLocate = false;
    if (pendingLocateMessageId) {
      const targetId = pendingLocateMessageId;
      if (scrollToWatchMessageInDom(targetId, { instant: true })) {
        pendingLocateMessageId = null;
        didLocate = true;
      }
    }
    return didLocate;
  };

  const loadProjectThreadPage = async (
    projectKey: string,
    beforeMessageId: string | undefined,
    appendOlder: boolean,
    opts?: { manual?: boolean },
  ) => {
    const reqEntry = activeEntry;
    const reqScopeKey = threadScopeKey(reqEntry, projectKey);
    if (!reqScopeKey) return;
    if (!reqEntry?.onLoadProjectThread) {
      threadState.scopeKey = reqScopeKey;
      threadState.projectKey = projectKey;
      threadState.loading = false;
      threadState.manualRefreshing = false;
      threadState.loadingMore = false;
      threadState.error = "当前客户端暂不支持项目对话视图";
      renderProjectThreadBody();
      return;
    }
    const reqIncludeSystemCards = threadState.includeSystemCards;
    const gen = ++threadFetchGen;
    const isCurrentFetch = () =>
      !disposedManager &&
      gen === threadFetchGen &&
      activeEntry === reqEntry &&
      threadScopeKey(activeEntry, activeEntry?.activeProjectKey ?? null) === reqScopeKey &&
      threadState.includeSystemCards === reqIncludeSystemCards;

    const prevScrollEl = projectThreadEl?.querySelector?.(".pw-pt-scroll") ?? null;
    const wasLookingBack = threadState.lookingBack;
    const anchorId = threadState.items[0]?.messageId;
    const anchorTop = (root?: DomElement | null) => Array.from(root?.querySelectorAll?.("[data-message-id]") ?? [])
      .find(row => row.getAttribute?.("data-message-id") === anchorId)?.getBoundingClientRect().top;
    const prevAnchor = appendOlder ? anchorTop(prevScrollEl) : undefined;

    const sameScopeWithContent =
      threadState.scopeKey === reqScopeKey &&
      (threadState.items.length > 0 || threadState.decisions.length > 0);
    threadState.scopeKey = reqScopeKey;
    threadState.projectKey = projectKey;
    if (appendOlder) {
      threadState.loadingMore = true;
    } else {
      threadState.loading = true;
      threadState.manualRefreshing = Boolean(opts?.manual);
    }
    threadState.error = null;
    // Never wipe existing messages/decisions when refreshing an already-loaded project scope.
    if (appendOlder) {
      const more = projectThreadEl?.querySelector?.(".pw-pt-more");
      if (more) { more.disabled = true; more.textContent = "加载中…"; }
    } else if (sameScopeWithContent) {
      updateProjectThreadChrome();
    } else {
      renderProjectThreadBody();
    }

    try {
      const res = await reqEntry.onLoadProjectThread({
        projectKey,
        ...(beforeMessageId ? { beforeMessageId } : { offset: 0 }),
        limit: THREAD_PAGE,
        includeSystemCards: reqIncludeSystemCards,
      });
      if (!isCurrentFetch()) return;
      if (!res.ok) {
        threadState.error = res.error || "读取项目对话失败";
      } else if (appendOlder && threadState.watchBotId && threadState.watchBotId !== res.watchBotId) {
        threadState.error = "观星 Bot 已变更，请刷新。";
      } else {
        if (res.projects.length > 0) {
          reqEntry.projects = res.projects;
        }
        threadState.watchBotId = res.watchBotId;
        threadState.decisions = res.decisions;
        threadState.totalCount = res.totalCount;
        threadState.windowed = res.windowed;
        threadState.lookingBack = appendOlder;
        threadState.hiddenSystemCardCount =
          typeof res.hiddenSystemCardCount === "number" ? res.hiddenSystemCardCount : 0;
        threadState.knownHasSystemCards = reqIncludeSystemCards
          ? true
          : threadState.hiddenSystemCardCount > 0;
        threadState.hasMore = res.hasMore;
        threadState.nextBeforeMessageId =
          res.nextBeforeMessageId ?? (res.hasMore ? res.items[0]?.messageId : undefined);
        threadState.partial = Boolean(res.partial);
        threadState.partialReason = res.partial
          ? (res.partialReason || "观星 Bot 历史暂不完整，请刷新后重试")
          : undefined;
        threadState.items = threadWindow(threadState.items, res.items, appendOlder);
        const live = new Set(threadState.items.map(item => item.messageId));
        for (const expanded of [threadState.expandedCards, threadState.expandedQuotes]) {
          for (const id of expanded) if (!live.has(id)) expanded.delete(id);
        }
      }
    } catch (err) {
      if (!isCurrentFetch()) return;
      threadState.error = "无法读取项目对话，请重试。";
    } finally {
      if (isCurrentFetch()) {
        threadState.loading = false;
        threadState.manualRefreshing = false;
        threadState.loadingMore = false;
        const more = projectThreadEl?.querySelector?.(".pw-pt-more");
        if (more) { more.disabled = false; more.textContent = "加载更早记录"; }
        const didLocate = renderProjectThreadBody();
        const curScrollEl = projectThreadEl?.querySelector?.(".pw-pt-scroll") ?? null;
        if (curScrollEl) {
          if (appendOlder && prevAnchor !== undefined && !didLocate) {
            const nextAnchor = anchorTop(curScrollEl);
            if (nextAnchor !== undefined) curScrollEl.scrollTop = (curScrollEl.scrollTop ?? 0) + nextAnchor - prevAnchor;
          } else if (!appendOlder && (!sameScopeWithContent || (wasLookingBack && !threadState.error)) && !didLocate && !pendingLocateMessageId) {
            curScrollEl.scrollTop = curScrollEl.scrollHeight ?? 0;
          }
        }
      }
    }
  };

  const ensureProjectThreadEl = (): DomElement => {
    if (projectThreadEl && projectThreadEl.isConnected) return projectThreadEl;
    const el = document.createElement("div");
    el.id = PROJECT_THREAD_ID;
    el.setAttribute("data-testid", "paseo-watch-project-thread");

    const topBar = document.createElement("div");
    topBar.setAttribute("class", "pw-pt-bar");

    const left = document.createElement("div");
    left.setAttribute("class", "pw-pt-bar-left");
    const metaEl = document.createElement("span");
    metaEl.setAttribute("class", "pw-pt-meta");
    const decEl = document.createElement("span");
    decEl.setAttribute("class", "pw-pt-dec");
    decEl.setAttribute("hidden", "");
    left.appendChild(metaEl);
    left.appendChild(decEl);

    const right = document.createElement("div");
    right.setAttribute("class", "pw-pt-bar-right");
    const systemActions = document.createElement("div");
    systemActions.setAttribute("data-pw-pt-system-actions", "1");
    systemActions.setAttribute("hidden", "");
    const more = document.createElement("button");
    more.setAttribute("type", "button");
    more.setAttribute("class", "pw-pt-icon-btn");
    more.setAttribute("data-testid", "paseo-watch-project-more");
    more.setAttribute("aria-label", "项目更多操作");
    more.setAttribute("title", "项目更多操作");
    more.setAttribute("aria-expanded", "false");
    more.setAttribute("aria-controls", "paseo-watch-project-actions");
    more.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>';
    const actions = document.createElement("div");
    actions.id = "paseo-watch-project-actions";
    actions.setAttribute("hidden", "");
    const closeActions = (restore = false) => {
      if (actions.getAttribute?.("hidden") !== null) return;
      actions.setAttribute("hidden", "");
      more.setAttribute("aria-expanded", "false");
      if (restore) more.focus?.({ preventScroll: true });
    };
    more.addEventListener("click", () => {
      if (more.getAttribute?.("aria-expanded") === "true") { closeActions(true); return; }
      actions.removeAttribute("hidden");
      more.setAttribute("aria-expanded", "true");
      sysToggleBtn.focus?.({ preventScroll: true });
    });
    systemActions.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault?.();
      event.stopPropagation?.();
      closeActions(true);
    });
    topBar.addEventListener("focusout", (event) => {
      if (event.relatedTarget && !systemActions.contains?.(event.relatedTarget)) closeActions();
    });
    el.addEventListener("pointerdown", (event) => {
      if (!systemActions.contains?.(event.target)) closeActions();
    });
    const sysToggleBtn = document.createElement("button");
    sysToggleBtn.setAttribute("type", "button");
    sysToggleBtn.setAttribute("class", "pw-pt-sys-btn");
    sysToggleBtn.setAttribute("data-testid", "paseo-watch-project-system-toggle");
    sysToggleBtn.setAttribute("aria-pressed", "false");
    sysToggleBtn.setAttribute("data-active", "0");
    sysToggleBtn.setAttribute("hidden", "");
    sysToggleBtn.textContent = "显示系统记录";
    sysToggleBtn.addEventListener("click", () => {
      closeActions(true);
      toggleProjectSystemCards(!threadState.includeSystemCards);
    });
    const refreshBtn = document.createElement("button");
    refreshBtn.setAttribute("type", "button");
    refreshBtn.setAttribute("class", "pw-pt-icon-btn");
    refreshBtn.setAttribute("data-testid", "paseo-watch-project-refresh");
    refreshBtn.setAttribute("aria-label", "刷新项目对话");
    refreshBtn.setAttribute("title", "刷新项目对话");
    refreshBtn.innerHTML = SVG_REFRESH;
    refreshBtn.addEventListener("click", () => {
      if (activeEntry?.activeProjectKey) {
        void loadProjectThreadPage(activeEntry.activeProjectKey, undefined, false, { manual: true });
      }
    });
    actions.appendChild(sysToggleBtn);
    systemActions.appendChild(more);
    systemActions.appendChild(actions);
    right.appendChild(systemActions);
    right.appendChild(refreshBtn);

    topBar.appendChild(left);
    topBar.appendChild(right);

    const scrollEl = document.createElement("div");
    scrollEl.setAttribute("class", "pw-pt-scroll");

    const partialBar = document.createElement("div");
    partialBar.setAttribute("class", "pw-pt-partial");
    partialBar.setAttribute("data-testid", "paseo-watch-project-partial");
    partialBar.setAttribute("hidden", "");
    const pLeft = document.createElement("div");
    pLeft.setAttribute("class", "pw-pt-partial-left");
    const pIcon = document.createElement("span");
    Object.assign(pIcon.style, { display: "inline-flex", color: "var(--pw-warning)", flex: "0 0 auto" });
    pIcon.innerHTML = SVG_ALERT_TRIANGLE;
    const pText = document.createElement("span");
    pText.setAttribute("data-pw-pt-partial-text", "1");
    pLeft.appendChild(pIcon);
    pLeft.appendChild(pText);
    const pBtn = document.createElement("button");
    pBtn.setAttribute("type", "button");
    pBtn.setAttribute("class", "pw-pt-partial-btn");
    pBtn.textContent = "刷新";
    pBtn.addEventListener("click", () => {
      if (activeEntry?.activeProjectKey) {
        void loadProjectThreadPage(activeEntry.activeProjectKey, undefined, false, { manual: true });
      }
    });
    partialBar.appendChild(pLeft);
    partialBar.appendChild(pBtn);

    el.appendChild(topBar);
    el.appendChild(partialBar);
    el.appendChild(scrollEl);
    projectThreadEl = el;
    return el;
  };

  const clearProjectHostTags = () => {
    removeAttrIfPresent(taggedProjectHost, ATTR_PROJECT_HOST);
    removeAttrIfPresent(taggedStreamBranch, ATTR_STREAM_BRANCH);
    removeAttrIfPresent(taggedFloatingOverlay, ATTR_FLOATING_OVERLAY);
    taggedProjectHost = null;
    taggedStreamBranch = null;
    taggedComposerBranch = null;
    taggedFloatingOverlay = null;
  };

  const unmountProjectThread = () => {
    if (projectEnterTimer) {
      clearTimeout(projectEnterTimer);
      projectEnterTimer = null;
    }
    if (projectEnterRaf && window.cancelAnimationFrame) {
      window.cancelAnimationFrame(projectEnterRaf);
      projectEnterRaf = 0;
    }
    if (renderedThreadScopeKey !== null) {
      threadFetchGen += 1;
    }
    notifyWebProjectLoading(false);
    disposeProjectThreadMedia();
    threadState.items = [];
    threadState.decisions = [];
    threadState.expandedCards.clear();
    threadState.expandedQuotes.clear();
    threadState.expandedDecisions.clear();
    renderedThreadScopeKey = null;
    lastRenderedThreadSig = null;
    lastAnimatedThreadScopeKey = null;
    if (projectThreadEl) {
      projectThreadEl.remove();
      projectThreadEl = null;
    }
    clearProjectHostTags();
    removeAttrIfPresent(document.documentElement, ATTR_PROJECT_ACTIVE);
  };

  const applyProjectThreadFixedLayout = (
    el: DomElement,
    headerBoxEl: DomElement | null,
    composerEl: DomElement | null,
  ) => {
    removeAttrIfPresent(taggedProjectHost, ATTR_PROJECT_HOST);
    removeAttrIfPresent(taggedStreamBranch, ATTR_STREAM_BRANCH);
    taggedProjectHost = null;
    taggedStreamBranch = null;
    taggedComposerBranch = null;
    if (document.body && el.parentElement !== document.body) {
      document.body.appendChild(el);
    }
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const hdrRect = headerBoxEl && isVisibleOnScreen(headerBoxEl) ? headerBoxEl.getBoundingClientRect() : null;
    const top = hdrRect ? Math.max(0, Math.ceil(hdrRect.bottom)) : 0;
    let bottom = 0;
    if (composerEl && isVisibleOnScreen(composerEl)) {
      const cRect = composerEl.getBoundingClientRect();
      if (cRect.top > top + 120 && cRect.top < vh) {
        bottom = Math.max(0, Math.ceil(vh - cRect.top));
      }
    }
    const sb = findVisibleDesktopSidebar(vw, vh);
    let left = sb && sb.width > 0 && sb.width < vw ? Math.ceil(sb.width) : 0;
    let right = vw;
    if (activeSplit) {
      const dock = findVisibleDockHeader();
      if (dock) {
        const dRect = dock.getBoundingClientRect();
        if (dRect.left > left + 120) right = Math.floor(dRect.left);
      }
    }
    if (hdrRect && hdrRect.width >= 200 && hdrRect.left >= left && hdrRect.right <= right + 2) {
      left = Math.max(0, Math.floor(hdrRect.left));
      right = Math.min(vw, Math.ceil(hdrRect.right));
    }
    const width = Math.max(200, right - left);
    setAttrIfChanged(el, "data-pw-pt-layout", "fixed");
    setCssVariableIfChanged(el, "--pw-pt-fixed-top", `${top}px`);
    setCssVariableIfChanged(el, "--pw-pt-fixed-bottom", `${bottom}px`);
    setCssVariableIfChanged(el, "--pw-pt-fixed-left", `${left}px`);
    setCssVariableIfChanged(el, "--pw-pt-fixed-width", `${width}px`);
    setCssVariableIfChanged(el, "--pw-pt-top-inset", "0px");
  };

  const syncProjectThread = () => {
    const key = activeMode === "bot" ? activeEntry?.activeProjectKey ?? null : null;
    const scopeKey = threadScopeKey(activeEntry, key);
    if (!key || !scopeKey) {
      if (
        projectThreadEl ||
        taggedProjectHost ||
        taggedStreamBranch ||
        taggedFloatingOverlay ||
        document.documentElement?.getAttribute?.(ATTR_PROJECT_ACTIVE)
      ) {
        unmountProjectThread();
      }
      return;
    }
    if (document.documentElement) setAttrIfChanged(document.documentElement, ATTR_PROJECT_ACTIVE, "1");
    const resolvedMount = findActiveProjectMount();
    const composerEl = findActiveNativeComposerRoot();
    const el = ensureProjectThreadEl();

    // Mobile FloatingHeaderLayout overlays [data-testid="floating-header"] + EdgeFade on top of ComposerDock.
    // Hide the translucent EdgeFade skirt while project view is active and reserve exact header clearance.
    const floatingHeader = mountedRow?.closest?.('[data-testid="floating-header"]') ?? null;
    const floatingOverlay = floatingHeader?.parentElement ?? null;
    const headerBoxEl = floatingHeader ?? mountedRow;
    if (
      floatingOverlay &&
      floatingOverlay !== document.body &&
      floatingOverlay !== document.documentElement &&
      (!resolvedMount || !isDescendantOf(floatingOverlay, resolvedMount.host))
    ) {
      if (taggedFloatingOverlay && taggedFloatingOverlay !== floatingOverlay) {
        removeAttrIfPresent(taggedFloatingOverlay, ATTR_FLOATING_OVERLAY);
      }
      setAttrIfChanged(floatingOverlay, ATTR_FLOATING_OVERLAY, "1");
      taggedFloatingOverlay = floatingOverlay;
    } else if (taggedFloatingOverlay) {
      removeAttrIfPresent(taggedFloatingOverlay, ATTR_FLOATING_OVERLAY);
      taggedFloatingOverlay = null;
    }

    if (resolvedMount) {
      if (taggedProjectHost && taggedProjectHost !== resolvedMount.host) {
        removeAttrIfPresent(taggedProjectHost, ATTR_PROJECT_HOST);
      }
      setAttrIfChanged(resolvedMount.host, ATTR_PROJECT_HOST, "1");
      taggedProjectHost = resolvedMount.host;

      if (taggedStreamBranch && taggedStreamBranch !== resolvedMount.streamBranch) {
        removeAttrIfPresent(taggedStreamBranch, ATTR_STREAM_BRANCH);
      }
      if (resolvedMount.streamBranch) {
        setAttrIfChanged(resolvedMount.streamBranch, ATTR_STREAM_BRANCH, "1");
      }
      taggedStreamBranch = resolvedMount.streamBranch;
      taggedComposerBranch =
        resolvedMount.beforeNode && resolvedMount.beforeNode !== resolvedMount.streamBranch
          ? resolvedMount.beforeNode
          : null;

      if (
        resolvedMount.beforeNode &&
        resolvedMount.beforeNode.parentElement === resolvedMount.host &&
        resolvedMount.host.insertBefore
      ) {
        if (el.parentElement !== resolvedMount.host || el.nextSibling !== resolvedMount.beforeNode) {
          resolvedMount.host.insertBefore(el, resolvedMount.beforeNode);
        }
      } else if (el.parentElement !== resolvedMount.host) {
        resolvedMount.host.appendChild(el);
      }

      removeAttrIfPresent(el, "data-pw-pt-layout");
      const headerInsideHost = bar.isConnected && isDescendantOf(bar, resolvedMount.host);
      let topInset = 0;
      if (!headerInsideHost && headerBoxEl && isVisibleOnScreen(headerBoxEl)) {
        const hostRect = resolvedMount.host.getBoundingClientRect();
        const hdrRect = headerBoxEl.getBoundingClientRect();
        if (hdrRect.bottom > hostRect.top && hdrRect.top < hostRect.bottom) {
          topInset = Math.max(0, Math.ceil(hdrRect.bottom - hostRect.top));
        }
      }
      setCssVariableIfChanged(el, "--pw-pt-top-inset", `${topInset}px`);
      // Self-healing safety net: if an unknown ancestor collapses in-flow height to <120px on a real viewport,
      // promote to fixed viewport layout between header and native composer so project view never renders blank.
      const vh = window.innerHeight || 0;
      const hdrH = headerBoxEl ? headerBoxEl.getBoundingClientRect().height : 0;
      if (vh > 200 && hdrH > 0 && el.getBoundingClientRect().height < 120) {
        applyProjectThreadFixedLayout(el, headerBoxEl, composerEl);
      }
    } else {
      applyProjectThreadFixedLayout(el, headerBoxEl, composerEl);
    }

    if (renderedThreadScopeKey !== scopeKey) {
      renderedThreadScopeKey = scopeKey;
      threadFetchGen += 1;
      disposeProjectThreadMedia();
      threadState = {
        scopeKey,
        projectKey: key,
        watchBotId: undefined,
        includeSystemCards: false,
        hiddenSystemCardCount: 0,
        knownHasSystemCards: false,
        loading: true,
        manualRefreshing: false,
        loadingMore: false,
        error: null,
        items: [],
        totalCount: 0,
        hasMore: false,
        nextBeforeMessageId: undefined,
        partial: false,
        partialReason: undefined,
        decisions: [],
        expandedCards: new Set(),
        expandedQuotes: new Set(),
        expandedDecisions: new Set(),
      };
      lastRenderedThreadSig = null;
      lastAnimatedThreadScopeKey = null;
      renderProjectThreadBody();
      void loadProjectThreadPage(key, undefined, false);
    } else {
      updateProjectThreadChrome();
    }
  };

  const populateProjectMenu = (menu: DomElement, projects: readonly WebTopTabsProject[]) => {
    const currentTheme = manager.theme;
    const selectedKey = activeEntry?.activeProjectKey ?? null;
    const listContainer = menu.querySelector?.('[data-pw-pm-list="1"]') ?? menu;
    listContainer.innerHTML = "";
    const q = projectSearchQuery.trim().toLowerCase();
    const filtered = q
      ? projects.filter((p) => {
          const name = resolveProjectLabelFromList(p.projectKey, projects).toLowerCase();
          return name.includes(q) || (p.serverId ?? "").toLowerCase().includes(q);
        })
      : projects;

    const addRow = (opts: {
      key: string | null;
      label: string;
      sub?: string;
      meta?: string;
      metaAccent?: boolean;
      checked: boolean;
      first?: boolean;
    }) => {
      const item = document.createElement("button");
      item.setAttribute("type", "button");
      item.setAttribute("role", "option");
      item.setAttribute("tabindex", "-1");
      item.id = `paseo-watch-project-option-${listContainer.children?.length ?? 0}`;
      item.setAttribute("aria-selected", opts.checked ? "true" : "false");
      item.setAttribute("data-testid", opts.key ? `paseo-watch-project-opt-${opts.key}` : "paseo-watch-project-opt-all");
      Object.assign(item.style, {
        width: "100%",
        minHeight: "34px",
        padding: "6px 10px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "8px",
        backgroundColor: opts.checked ? currentTheme.surface2 : "transparent",
        color: opts.checked ? currentTheme.foreground : currentTheme.foregroundMuted,
        fontSize: "12px",
        textAlign: "left",
        borderTop: opts.first ? "none" : `1px solid ${currentTheme.border}`,
      });
      const left = document.createElement("span");
      Object.assign(left.style, { display: "flex", alignItems: "center", gap: "6px", minWidth: "0", flex: "1 1 auto" });
      const check = document.createElement("span");
      check.setAttribute("aria-hidden", "true");
      if (opts.checked) check.innerHTML = SVG_CHECK;
      Object.assign(check.style, {
        width: "14px",
        height: "14px",
        flex: "0 0 14px",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        color: currentTheme.accent,
      });
      const nameWrap = document.createElement("span");
      Object.assign(nameWrap.style, { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: opts.checked ? "600" : "400" });
      nameWrap.textContent = opts.sub ? `${opts.label} · ${opts.sub}` : opts.label;
      left.appendChild(check);
      left.appendChild(nameWrap);
      item.appendChild(left);
      if (opts.meta) {
        const m = document.createElement("span");
        m.textContent = opts.meta;
        Object.assign(m.style, {
          flex: "0 0 auto",
          fontSize: "11px",
          color: opts.metaAccent ? currentTheme.accent : currentTheme.foregroundMuted,
        });
        item.appendChild(m);
      }
      item.addEventListener("click", (ev) => {
        ev.stopPropagation?.();
        selectProjectFilter(opts.key);
      });
      listContainer.appendChild(item);
    };

    if (!q) {
      addRow({ key: null, label: "全部项目", checked: selectedKey === null, first: true });
    }
    const hosts = collectAvailableHosts();
    const hostNames = new Map(hosts.map((h) => [h.serverId, h.hostLabel]));
    const multiHost = hosts.length > 1;
    filtered.forEach((p, idx) => {
      const parts: string[] = [];
      if (p.openDecisions > 0) parts.push(`待决策 ${p.openDecisions}`);
      if (p.pendingCount > 0) parts.push(`待处理 ${p.pendingCount}`);
      addRow({
        key: p.projectKey,
        label: resolveProjectLabelFromList(p.projectKey, projects),
        sub: multiHost && p.serverId ? hostNames.get(p.serverId) ?? p.serverId : undefined,
        meta: parts.join(" · "),
        metaAccent: p.openDecisions > 0,
        checked: selectedKey === p.projectKey,
        first: Boolean(q) && idx === 0,
      });
    });
    if (q && filtered.length === 0) {
      const empty = document.createElement("div");
      empty.textContent = "无匹配项目";
      Object.assign(empty.style, { padding: "12px 10px", fontSize: "12px", color: currentTheme.foregroundMuted, textAlign: "center" });
      listContainer.appendChild(empty);
    }
  };

  const openProjectMenu = () => {
    closeHostMenu(true);
    closeProjectMenu(true);
    if (!document.body || !activeEntry) return;
    activeEntry.onRefreshProjects?.();
    const projects = activeEntry.projects;
    const currentTheme = manager.theme;
    const rect = projectFilterWrap.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const isCompact = vw < 640;
    const menu = document.createElement("div");
    menu.id = PROJECT_MENU_ID;
    menu.setAttribute("aria-label", "按项目筛选对话");
    menu.setAttribute("data-pw-state", "open");
    const menuWidth = isCompact
      ? Math.max(200, Math.min(vw - 16, Math.round(rect.width)))
      : Math.min(276, Math.max(200, vw - 16));
    const rightOffset = isCompact
      ? Math.max(8, Math.round(vw - rect.right))
      : Math.max(8, Math.min(vw - menuWidth - 8, Math.round(vw - rect.right)));
    const topOffset = Math.max(40, Math.round(rect.bottom + 4));
    const maxMenuHeight = Math.max(180, Math.min(360, vh - topOffset - 16));
    Object.assign(menu.style, {
      position: "fixed",
      top: `${topOffset}px`,
      right: `${rightOffset}px`,
      width: `${menuWidth}px`,
      maxHeight: `${maxMenuHeight}px`,
      display: "flex",
      flexDirection: "column",
      zIndex: "99990",
      backgroundColor: currentTheme.surface1,
      borderWidth: "1px",
      borderStyle: "solid",
      borderColor: currentTheme.border,
      userSelect: "none",
    });

    const header = document.createElement("div");
    header.textContent = "按项目筛选";
    Object.assign(header.style, {
      padding: "7px 10px 6px",
      fontSize: "11px",
      fontWeight: "600",
      color: currentTheme.foregroundMuted,
      borderBottom: `1px solid ${currentTheme.border}`,
      flex: "0 0 auto",
    });
    menu.appendChild(header);

    if (projects.length > 8) {
      const searchWrap = document.createElement("div");
      Object.assign(searchWrap.style, { padding: "6px 8px", borderBottom: `1px solid ${currentTheme.border}`, flex: "0 0 auto" });
      const searchInput = document.createElement("input");
      searchInput.setAttribute("type", "text");
      searchInput.setAttribute("role", "combobox");
      searchInput.setAttribute("aria-label", "搜索项目名称");
      searchInput.setAttribute("aria-autocomplete", "list");
      searchInput.setAttribute("aria-expanded", "true");
      searchInput.setAttribute("aria-controls", "paseo-watch-project-options");
      searchInput.setAttribute("data-testid", "paseo-watch-project-search");
      searchInput.setAttribute("placeholder", "搜索项目名称…");
      Object.assign(searchInput.style, {
        width: "100%",
        height: "26px",
        padding: "0 8px",
        border: `1px solid ${currentTheme.border}`,
        backgroundColor: currentTheme.surface0,
        color: currentTheme.foreground,
        fontSize: "12px",
      });
      searchInput.addEventListener("input", () => {
        searchInput.removeAttribute("aria-activedescendant");
        projectSearchQuery = searchInput.value ?? "";
        populateProjectMenu(menu, activeEntry?.projects ?? projects);
      });
      searchWrap.appendChild(searchInput);
      menu.appendChild(searchWrap);
    }

    const listEl = document.createElement("div");
    listEl.id = "paseo-watch-project-options";
    listEl.setAttribute("role", "listbox");
    listEl.setAttribute("aria-label", "项目");
    listEl.setAttribute("tabindex", "-1");
    listEl.setAttribute("data-pw-pm-list", "1");
    Object.assign(listEl.style, { overflowY: "auto", flex: "1 1 auto" });
    menu.appendChild(listEl);

    populateProjectMenu(menu, projects);
    document.body.appendChild(menu);
    projectMenuEl = menu;
    fitTopMenu(menu, projectFilterWrap, menuWidth, 360);
    const search = menu.querySelector?.('[data-testid="paseo-watch-project-search"]');
    (search ?? listEl).focus?.({ preventScroll: true });
    setAttrIfChanged(projectFilterBtn, "aria-expanded", "true");
  };

  const collectAvailableHosts = (): WebTopTabsKnownHost[] => {
    // Use the same authority-first + freshest-timestamp deduplication rule as Android DefaultWatchCoordinator.
    const byId = new Map<string, { host: WebTopTabsKnownHost; auth: boolean; updatedAt: number }>();
    const upsert = (incoming: WebTopTabsKnownHost, auth: boolean, updatedAt: number) => {
      if (!incoming.serverId) return;
      const existing = byId.get(incoming.serverId);
      const inLabel = incoming.hostLabel?.trim() || incoming.serverId;
      if (!existing) {
        byId.set(incoming.serverId, {
          host: { ...incoming, hostLabel: inLabel, authoritative: auth, updatedAt },
          auth,
          updatedAt,
        });
        return;
      }
      const replace = (auth && !existing.auth) || (auth === existing.auth && updatedAt >= existing.updatedAt);
      const existingHuman = existing.host.hostLabel && existing.host.hostLabel !== incoming.serverId;
      const incomingHuman = inLabel && inLabel !== incoming.serverId;
      const bestLabel =
        incomingHuman && !existingHuman
          ? inLabel
          : existingHuman && !incomingHuman
            ? existing.host.hostLabel
            : replace
              ? inLabel
              : existing.host.hostLabel;
      if (replace) {
        byId.set(incoming.serverId, {
          host: {
            serverId: incoming.serverId,
            hostLabel: bestLabel,
            running: incoming.running ?? existing.host.running,
            pending: incoming.pending ?? existing.host.pending,
            authoritative: auth,
            updatedAt,
          },
          auth,
          updatedAt,
        });
      } else {
        existing.host.hostLabel = bestLabel;
      }
    };

    for (const entry of entries.values()) {
      if (entry.serverId) {
        upsert(
          { serverId: entry.serverId, hostLabel: entry.hostLabel?.trim() || entry.serverId },
          true,
          0,
        );
      }
      for (const h of entry.knownHosts) {
        upsert(h, Boolean(h.authoritative), h.updatedAt ?? 1);
      }
    }
    return Array.from(byId.values()).map((v) => v.host);
  };

  let lastMenuSignature = "";

  const populateHostMenu = (menu: DomElement, hosts: WebTopTabsKnownHost[]) => {
    const currentTheme = manager.theme;
    const currentId = activeEntry?.serverId ?? parsePathServerId(window.location.pathname || "");
    const sig = `${currentId || ""}|${currentTheme.surface1}|${hosts.map((h) => `${h.serverId}:${h.hostLabel}:${h.running ?? 0}:${h.pending ?? 0}`).join(",")}`;
    if (sig === lastMenuSignature) return;
    lastMenuSignature = sig;
    menu.innerHTML = "";
    menu.style.backgroundColor = currentTheme.surface1;
    menu.style.borderColor = currentTheme.border;
    menu.style["--pw-fg"] = currentTheme.foreground;
    menu.style["--pw-focus-bg"] = currentTheme.surface2;
    menu.style["--pw-accent"] = currentTheme.accent;

    const header = document.createElement("div");
    header.textContent = "切换观星台主机";
    Object.assign(header.style, {
      padding: "7px 10px 6px",
      fontSize: "11px",
      fontWeight: "600",
      color: currentTheme.foregroundMuted,
      borderBottomWidth: "1px",
      borderBottomStyle: "solid",
      borderBottomColor: currentTheme.border,
    });
    menu.appendChild(header);

    for (const h of hosts) {
      const isCurrent = Boolean(currentId && h.serverId === currentId);
      const item = document.createElement("button");
      item.setAttribute("type", "button");
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("tabindex", "-1");
      item.setAttribute("aria-checked", isCurrent ? "true" : "false");
      Object.assign(item.style, {
        width: "100%",
        minHeight: "36px",
        padding: "6px 10px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "8px",
        backgroundColor: isCurrent ? currentTheme.surface2 : "transparent",
        color: isCurrent ? currentTheme.foreground : currentTheme.foregroundMuted,
        fontSize: "12px",
        textAlign: "left",
      });

      const left = document.createElement("span");
      Object.assign(left.style, {
        display: "flex",
        alignItems: "center",
        gap: "6px",
        minWidth: "0",
        flex: "1 1 auto",
      });
      const check = document.createElement("span");
      check.setAttribute("aria-hidden", "true");
      if (isCurrent) {
        check.innerHTML =
          '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
      }
      Object.assign(check.style, {
        width: "14px",
        height: "14px",
        flex: "0 0 14px",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        color: currentTheme.accent,
      });
      const nameEl = document.createElement("span");
      nameEl.textContent = h.hostLabel || h.serverId;
      Object.assign(nameEl.style, {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        fontWeight: isCurrent ? "600" : "400",
      });
      left.appendChild(check);
      left.appendChild(nameEl);

      const parts: string[] = [];
      if ((h.running ?? 0) > 0) parts.push(`运行 ${h.running}`);
      if ((h.pending ?? 0) > 0) parts.push(`待处理 ${h.pending}`);
      const statusEl = document.createElement("span");
      statusEl.textContent = parts.length > 0 ? parts.join(" · ") : "空闲";
      Object.assign(statusEl.style, {
        flex: "0 0 auto",
        fontSize: "11px",
        color: parts.length > 0 ? currentTheme.accent : currentTheme.foregroundMuted,
      });

      item.appendChild(left);
      item.appendChild(statusEl);
      item.addEventListener("click", (ev) => {
        ev.stopPropagation?.();
        closeHostMenu();
        if (isCurrent) return;
        void navigateWatchHostSurface(h.serverId, activeMode === "queue" ? "watch-queue" : "watchtower")
          .catch(err => reportWatchNavigationError("无法切换到 " + h.hostLabel, err));
      });
      menu.appendChild(item);
    }
  };

  const fitTopMenu = (menu: DomElement, anchor: DomElement, preferredWidth: number, maxHeight: number) => {
    const rect = anchor.getBoundingClientRect();
    const viewportWidth = window.innerWidth || 1024;
    const viewportHeight = window.innerHeight || 768;
    const edge = 8;
    const gap = 4;
    const width = Math.min(preferredWidth, Math.max(1, viewportWidth - edge * 2));
    const below = viewportHeight - edge - rect.bottom - gap;
    const above = rect.top - edge - gap;
    const flip = below < Math.min(maxHeight, menu.scrollHeight || maxHeight) && above > below;
    Object.assign(menu.style, {
      boxSizing: "border-box",
      width: `${width}px`,
      right: `${Math.max(edge, Math.min(viewportWidth - width - edge, viewportWidth - rect.right))}px`,
      top: flip ? "auto" : `${Math.max(edge, rect.bottom + gap)}px`,
      bottom: flip ? `${viewportHeight - rect.top + gap}px` : "auto",
      maxHeight: `${Math.max(1, Math.min(maxHeight, flip ? above : below))}px`,
      transformOrigin: flip ? "bottom center" : "top center",
      overscrollBehavior: "contain",
    });
  };

  const openHostMenu = () => {
    closeHostMenu(true);
    if (!document.body) return;
    const hosts = collectAvailableHosts();
    if (hosts.length <= 1) return;

    const currentTheme = manager.theme;
    const vw = window.innerWidth || 1024;

    const menu = document.createElement("div");
    menu.id = HOST_MENU_ID;
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "切换 Bot 主机");
    menu.setAttribute("data-pw-state", "open");
    const menuWidth = Math.min(232, Math.max(188, vw - 24));
    Object.assign(menu.style, {
      position: "fixed",
      zIndex: "99990",
      backgroundColor: currentTheme.surface1,
      borderWidth: "1px",
      borderStyle: "solid",
      borderColor: currentTheme.border,
      userSelect: "none",
    });

    lastMenuSignature = "";
    populateHostMenu(menu, hosts);
    document.body.appendChild(menu);
    hostMenuEl = menu;
    fitTopMenu(menu, hostSwitchBtn, menuWidth, 480);
    menu.style.overflowY = "auto";
    menu.setAttribute("tabindex", "-1");
    menu.focus?.({ preventScroll: true });
    hostSwitchBtn.setAttribute("aria-expanded", "true");
  };

  const handleDocumentPointerDown = (ev: { target?: DomElement | null }) => {
    const target = ev.target;
    if (hostMenuEl) {
      if (!target?.closest?.(`#${HOST_MENU_ID}`) && target !== hostSwitchBtn && !isDescendantOf(target, hostSwitchBtn)) {
        closeHostMenu();
      }
    }
    if (projectMenuEl) {
      if (!target?.closest?.(`#${PROJECT_MENU_ID}`) && !target?.closest?.('[data-testid="paseo-watch-project-wrap"]')) {
        closeProjectMenu();
      }
    }
    if (selQuoteBtn && selQuoteBtn.style.display !== "none" && !target?.closest?.(`#${SEL_QUOTE_ID}`)) {
      fadeOutSelQuote();
    }
  };
  const handleWindowKeyDown = (ev: { key?: string; preventDefault?: () => void }) => {
    const key = ev.key;
    if (key === "Escape") {
      if (hostMenuEl) closeHostMenu();
      if (projectMenuEl) closeProjectMenu();
      if (selQuoteBtn && selQuoteBtn.style.display !== "none") fadeOutSelQuote();
      return;
    }
    const activeMenu = projectMenuEl ?? hostMenuEl;
    if (!activeMenu) return;
    const focused = document.activeElement;
    if (key === "Tab") {
      if (projectMenuEl) closeProjectMenu();
      else closeHostMenu();
      return;
    }
    if (focused && !activeMenu.contains?.(focused) && focused !== projectFilterBtn && focused !== hostSwitchBtn) return;
    const selector = projectMenuEl ? 'button[role="option"]' : 'button[role="menuitemradio"]';
    const items = activeMenu.querySelectorAll ? Array.from(activeMenu.querySelectorAll(selector)) : [];
    if (items.length === 0) return;
    if (key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End") {
      ev.preventDefault?.();
      const curIdx = items.findIndex((el) => el.getAttribute?.("data-pw-kbd-active") === "1");
      const nextIdx =
        key === "Home"
          ? 0
          : key === "End"
            ? items.length - 1
            : key === "ArrowDown"
              ? (curIdx < 0 ? 0 : (curIdx + 1) % items.length)
              : (curIdx < 0 ? items.length - 1 : (curIdx - 1 + items.length) % items.length);
      items.forEach((el, idx) => {
        if (idx === nextIdx) {
          el.setAttribute("data-pw-kbd-active", "1");
          if (projectMenuEl && focused?.getAttribute?.("role") === "combobox") focused.setAttribute("aria-activedescendant", el.id);
          else el.focus?.({ preventScroll: true });
          el.scrollIntoView?.({ block: "nearest" });
        } else {
          removeAttrIfPresent(el, "data-pw-kbd-active");
        }
      });
    } else if (key === "Enter") {
      const cur = items.find((el) => el === focused || el.getAttribute?.("data-pw-kbd-active") === "1");
      if (cur?.click) {
        ev.preventDefault?.();
        cur.click();
      }
    }
  };

  const closeNativeExplorerIfExpanded = (force = false): boolean => {
    const now = Date.now();
    if (!force && now - lastExplorerCloseAt < 400) return false;
    const findExpandedToggle = (root: { querySelectorAll?: (s: string) => DomNodeList } | null | undefined): DomElement | null => {
      if (!root?.querySelectorAll) return null;
      const list = root.querySelectorAll('[data-testid="workspace-explorer-toggle"][aria-expanded="true"]');
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const el = list[i];
        if (el && !isInsideInactiveRoute(el) && !isDescendantOf(el, bar) && el.click) return el;
      }
      return null;
    };
    const shell = mountedRow?.closest?.('[data-testid="composer-dock-header"]') ?? null;
    const mainPane = document.querySelectorAll('[data-testid="workspace-pane-main"]')[0] ?? null;
    const toggle =
      findExpandedToggle(mountedRow as unknown as { querySelectorAll?: (s: string) => DomNodeList }) ??
      findExpandedToggle(shell as unknown as { querySelectorAll?: (s: string) => DomNodeList }) ??
      findExpandedToggle(mainPane as unknown as { querySelectorAll?: (s: string) => DomNodeList }) ??
      findExpandedToggle(document);
    if (!toggle?.click) return false;
    lastExplorerCloseAt = now;
    toggle.click();
    return true;
  };

  const handleMenuClick = () => {
    closeHostMenu();
    // On narrow PC windows (e.g. 768-899px), Paseo blocks the left conversation sidebar if its internal explorer pane is still marked open (EXPLORER_WORKSPACE_MIN_WIDTH=600). Close explorer first when split dock is inactive.
    if (activeMode === "bot" && !activeSplit) {
      closeNativeExplorerIfExpanded(true);
    }
    const pickMenuButton = (root: { querySelectorAll?: (s: string) => DomNodeList } | null | undefined, requireVisible = false): DomElement | null => {
      if (!root?.querySelectorAll) return null;
      const list = root.querySelectorAll('[data-testid="menu-button"]');
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const m = list[i];
        if (!m || m === menuBtn || isDescendantOf(m, bar) || isInsideInactiveRoute(m) || !m.click) continue;
        if (requireVisible && !isVisibleOnScreen(m)) continue;
        return m;
      }
      return null;
    };
    const shell = mountedRow?.closest?.('[data-testid="composer-dock-header"]') ?? null;
    const mainPane = activeMode === "bot" ? (document.querySelectorAll('[data-testid="workspace-pane-main"]')[0] ?? null) : null;
    const target =
      pickMenuButton(mountedRow as unknown as { querySelectorAll?: (s: string) => DomNodeList }) ??
      pickMenuButton(shell as unknown as { querySelectorAll?: (s: string) => DomNodeList }) ??
      pickMenuButton(mainPane as unknown as { querySelectorAll?: (s: string) => DomNodeList }) ??
      pickMenuButton(document, true);
    if (target?.click) {
      target.click();
      return;
    }
    const rowButtons = (mountedRow as unknown as { querySelectorAll?: (s: string) => DomNodeList } | null)
      ?.querySelectorAll?.('button, [role="button"]');
    if (rowButtons) {
      for (let i = 0; i < rowButtons.length; i += 1) {
        const btn = rowButtons[i];
        if (!btn || btn === menuBtn || isDescendantOf(btn, bar) || !btn.click) continue;
        if (btn.getAttribute?.("data-testid") === "workspace-explorer-toggle") continue;
        const hint = `${btn.getAttribute?.("aria-label") ?? ""} ${btn.getAttribute?.("title") ?? ""} ${btn.getAttribute?.("data-testid") ?? ""}`.toLowerCase();
        if (!/(menu|sidebar|drawer|nav|菜单|侧边栏|侧栏|导航)/.test(hint)) continue;
        btn.click();
        return;
      }
    }
    const fallbackMenu = pickMenuButton(document, false);
    if (fallbackMenu?.click) {
      fallbackMenu.click();
    }
  };

  const handleDockToggleClick = () => {
    closeHostMenu();
    dockCollapsed = !dockCollapsed;
    writeDockCollapsedPref(dockCollapsed);
    if (dockCollapsed) {
      closeNativeExplorerIfExpanded(true);
    } else if (activeMode === "queue" && activeEntry?.botWorkspaceId) {
      activeEntry.onSelectBot();
    }
    renderNow();
  };

  const handleBotClick = () => {
    closeHostMenu();
    if (!activeEntry) return;
    activeEntry.onSelectBot(activeMode === "bot");
  };
  const handleQueueClick = () => {
    closeHostMenu();
    if (!activeEntry) return;
    activeEntry.onSelectQueue();
  };
  const handleHostSwitchClick = (ev: { stopPropagation?: () => void }) => {
    ev.stopPropagation?.();
    closeProjectMenu();
    if (hostMenuEl) {
      closeHostMenu();
    } else {
      openHostMenu();
    }
  };
  const handleProjectFilterClick = (ev: { stopPropagation?: () => void }) => {
    ev.stopPropagation?.();
    if (projectMenuEl) {
      closeProjectMenu();
    } else {
      openProjectMenu();
    }
  };
  const handleProjectClearClick = (ev: { stopPropagation?: () => void }) => {
    ev.stopPropagation?.();
    selectProjectFilter(null);
  };
  const handleSettingsClick = () => {
    closeHostMenu();
    closeProjectMenu();
    activeEntry?.onOpenSettings?.();
  };
  menuBtn.addEventListener("click", handleMenuClick);
  botBtn.addEventListener("click", handleBotClick);
  splitTitleEl.addEventListener("click", handleBotClick);
  queueBtn.addEventListener("click", handleQueueClick);
  projectFilterBtn.addEventListener("click", handleProjectFilterClick);
  projectClearBtn.addEventListener("click", handleProjectClearClick);
  hostSwitchBtn.addEventListener("click", handleHostSwitchClick);
  dockToggleBtn.addEventListener("click", handleDockToggleClick);
  settingsBtn.addEventListener("click", handleSettingsClick);

  const resolveActiveEntry = (pathname: string): { entry: HostTabRegistration; mode: "bot" | "queue" } | null => {
    const pathServerId = parsePathServerId(pathname);
    const segment = pathname.match(/\/workspace\/([^/]+)/)?.[1];
    let workspaceId = segment;
    try { if (segment) workspaceId = decodeURIComponent(segment); } catch { /* Keep the literal path segment. */ }
    const onQueue = /\/plugin\/paseo-watch\/surface\/watch-queue\/?$/.test(pathname);
    const onWatchtower = /\/plugin\/paseo-watch\/surface\/watchtower\/?$/.test(pathname);

    // 1. Exact host match by serverId in URL (/h/<serverId>/...); never fall back to another host when URL specifies one.
    if (pathServerId) {
      for (const entry of entries.values()) {
        if (entry.serverId === pathServerId) {
          if (onQueue) return { entry, mode: "queue" };
          if (onWatchtower || (entry.botWorkspaceId && workspaceId === entry.botWorkspaceId)) {
            return { entry, mode: "bot" };
          }
          return null;
        }
      }
      return null;
    }

    // 2. Fallback: match by exact botWorkspaceId when URL has no /h/<serverId>/ segment
    for (const entry of entries.values()) {
      if (entry.botWorkspaceId && workspaceId === entry.botWorkspaceId) {
        return { entry, mode: "bot" };
      }
    }
    if (onQueue || onWatchtower) {
      const first = entries.values().next().value;
      if (first) return { entry: first, mode: onQueue ? "queue" : "bot" };
    }
    return null;
  };

  let disposedManager = false;
  let scheduledRafId = 0;
  let headerRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
  let headerRecoveryAttempts = 0;
  let lastWatchedPath = "";
  let resizeObserver: { observe: (t: DomElement) => void; disconnect: () => void } | null = null;
  let observedResizeHeader: DomElement | null = null;
  let observedObstructions: DomElement[] = [];
  let observedSplitContainer: DomElement | null = null;
  let observedDockHeader: DomElement | null = null;
  let lastNotifiedSplitKey = "";
  let lastRedirectedQueuePath = "";
  let lastDockEnsureAt = 0;

  const sameElementList = (a: readonly DomElement[], b: readonly DomElement[]): boolean => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  };

  const observeLayout = (
    row: DomElement | null,
    obstructions: readonly DomElement[],
    splitContainer: DomElement | null,
    dockHeader: DomElement | null,
  ) => {
    if (
      !resizeObserver ||
      (row === observedResizeHeader &&
        sameElementList(obstructions, observedObstructions) &&
        splitContainer === observedSplitContainer &&
        dockHeader === observedDockHeader)
    ) {
      return;
    }
    resizeObserver.disconnect();
    if (document.documentElement) resizeObserver.observe(document.documentElement);
    if (row) resizeObserver.observe(row);
    for (let i = 0; i < obstructions.length; i += 1) {
      resizeObserver.observe(obstructions[i]!);
    }
    if (splitContainer) resizeObserver.observe(splitContainer);
    if (dockHeader) resizeObserver.observe(dockHeader);
    observedResizeHeader = row;
    observedObstructions = [...obstructions];
    observedSplitContainer = splitContainer;
    observedDockHeader = dockHeader;
  };

  const clearHeaderRecovery = () => {
    if (headerRecoveryTimer !== null) {
      clearTimeout(headerRecoveryTimer);
      headerRecoveryTimer = null;
    }
    headerRecoveryAttempts = 0;
  };

  const scheduleHeaderRecovery = () => {
    if (disposedManager || headerRecoveryTimer !== null || headerRecoveryAttempts >= 8) return;
    const delay = headerRecoveryAttempts === 0 ? 32 : Math.min(250, 60 * headerRecoveryAttempts);
    headerRecoveryAttempts += 1;
    headerRecoveryTimer = setTimeout(() => {
      headerRecoveryTimer = null;
      if (disposedManager) return;
      headerNeedsLookup = true;
      renderNow();
    }, delay);
  };

  const disposeManager = () => {
    if (disposedManager) return;
    disposedManager = true;
    clearHeaderRecovery();
    if (scheduledRafId && window.cancelAnimationFrame) {
      window.cancelAnimationFrame(scheduledRafId);
      scheduledRafId = 0;
    }
    styleEl.remove(); // Restore native chrome even if later cleanup encounters a changed layout.
    disposeWatchImageLightbox();
    closeHostMenu(true);
    closeProjectMenu(true);
    hideSelQuote();
    hideHoverQuote();
    detachComposerAttachmentMotion();
    hideNotice(true);
    unmountProjectThread();
    if (viewEnterTimer) { clearTimeout(viewEnterTimer); viewEnterTimer = null; }
    if (viewEnterEl) { removeAttrIfPresent(viewEnterEl, "data-pw-view-enter"); viewEnterEl = null; }
    if (selTimer) { clearTimeout(selTimer); selTimer = null; }
    selQuoteBtn?.remove();
    selQuoteBtn = null;
    clearChatScrollingState();
    hoverQuoteBtn?.remove();
    hoverQuoteBtn = null;
    noticeEl?.remove();
    noticeEl = null;
    observer?.disconnect();
    resizeObserver?.disconnect();
    observedResizeHeader = null;
    observedObstructions = [];
    observedSplitContainer = null;
    observedDockHeader = null;
    if (pollId) window.clearInterval(pollId);
    window.removeEventListener("popstate", onRouteOrResize);
    window.removeEventListener("resize", onRouteOrResize);
    window.removeEventListener("paseo-watch-nav", onRouteOrResize);
    window.removeEventListener("pointerdown", handleDocumentPointerDown);
    window.removeEventListener("keydown", handleWindowKeyDown);
    window.removeEventListener("mouseup", handleSelectionEvent);
    window.removeEventListener("keyup", handleSelectionEvent);
    document.removeEventListener?.("selectionchange", handleSelectionEvent);
    window.removeEventListener("pointerover", handleDocumentPointerOver);
    window.removeEventListener("pointermove", handleDocumentPointerMove);
    window.removeEventListener("focusin", handleDocumentFocusIn);
    window.removeEventListener("scroll", handleScrollSyncHover, true);
    window.removeEventListener("mouseleave", hideHoverQuote);
    window.removeEventListener("blur", hideHoverQuote);
    document.removeEventListener?.("mouseleave", hideHoverQuote);
    menuBtn.removeEventListener("click", handleMenuClick);
    botBtn.removeEventListener("click", handleBotClick);
    splitTitleEl.removeEventListener("click", handleBotClick);
    queueBtn.removeEventListener("click", handleQueueClick);
    projectFilterBtn.removeEventListener("click", handleProjectFilterClick);
    projectClearBtn.removeEventListener("click", handleProjectClearClick);
    hostSwitchBtn.removeEventListener("click", handleHostSwitchClick);
    dockToggleBtn.removeEventListener("click", handleDockToggleClick);
    settingsBtn.removeEventListener("click", handleSettingsClick);
    removeAttrIfPresent(document.documentElement, ATTR_MODE);
    removeAttrIfPresent(document.documentElement, ATTR_SPLIT);
    removeAttrIfPresent(document.documentElement, ATTR_WIDE);
    removeAttrIfPresent(document.documentElement, ATTR_DOCK_HIDDEN);
    removeAttrIfPresent(document.documentElement, ATTR_PROJECT_ACTIVE);
    const rootStyle = document.documentElement?.style;
    for (const name of ["surface0", "surface", "focus-bg", "border", "fg", "muted", "accent", "accent-fg", "danger", "warning", "success", "dock-padding-right", "dock-header-height", "dock-header-inset"]) {
      if (rootStyle?.getPropertyValue?.(`--pw-${name}`)) rootStyle.removeProperty?.(`--pw-${name}`);
    }
    restoreHeaderSiblings();
    clearHiddenNativeTabBars();
    syncDockPath();
    for (const el of Array.from(document.querySelectorAll(`[${ATTR_DOCK_PATH}]`))) el.removeAttribute(ATTR_DOCK_PATH);
    mountedRow = null;
    bar.remove();
    for (const row of Array.from(document.querySelectorAll(`[${ATTR_HIDDEN_WS}]`))) row.removeAttribute(ATTR_HIDDEN_WS);
    publishMounted();
    if (window.__paseoWatchSharedTabs === manager) {
      delete window.__paseoWatchSharedTabs;
    }
  };

  const render = () => {
    if (isRendering || disposedManager) return;
    isRendering = true;
    let deferredCallback: (() => void) | null = null;
    try {
      if (!styleEl.isConnected) {
        (document.head ?? document.body)?.appendChild(styleEl);
      }
      const rootEl = document.documentElement;
      const wsIds = new Set<string>();
      for (const entry of entries.values()) {
        if (entry.botWorkspaceId && entry.serverId) {
          wsIds.add(`${entry.serverId}:${entry.botWorkspaceId}`);
          wsIds.add(JSON.stringify([entry.serverId, entry.botWorkspaceId]));
        }
      }
      hideBotWorkspacesFromSidebar(wsIds);

      const path = window.location.pathname || "";
      const samePath = path === lastWatchedPath;
      lastWatchedPath = path;
      const matched = resolveActiveEntry(path);
      if (!matched) {
        if (activeSplit && activeEntry) {
          const prevEntry = activeEntry;
          const prevMode = activeMode ?? "bot";
          deferredCallback = () =>
            prevEntry.onSplitModeChange?.({
              splitActive: false,
              mode: prevMode,
              botWorkspaceId: prevEntry.botWorkspaceId,
              serverId: prevEntry.serverId,
            });
        }
        activeEntry = null;
        activeMode = null;
        activeSplit = false;
        lastNotifiedSplitKey = "";
        lastRedirectedQueuePath = "";
        clearHeaderRecovery();
        closeHostMenu(true);
        closeProjectMenu(true);
        hideSelQuote();
        hideHoverQuote();
        unmountProjectThread();
        removeAttrIfPresent(rootEl, ATTR_MODE);
        removeAttrIfPresent(rootEl, ATTR_SPLIT);
        removeAttrIfPresent(rootEl, ATTR_WIDE);
        removeAttrIfPresent(rootEl, ATTR_DOCK_HIDDEN);
        removeAttrIfPresent(rootEl, ATTR_PROJECT_ACTIVE);
        restoreHeaderSiblings();
        clearHiddenNativeTabBars();
        syncDockPath();
        detachComposerAttachmentMotion();
        mountedRow = null;
        observeLayout(null, [], null, null);
        if (bar.parentElement) {
          bar.remove();
        }
        return;
      }

      const { entry, mode } = matched;
      if (activeEntry && activeEntry !== entry) {
        threadFetchGen += 1;
        hideSelQuote();
        hideHoverQuote();
        closeHostMenu(true);
        closeProjectMenu(true);
      }
      activeEntry = entry;
      activeMode = mode;
      const onBot = mode === "bot";
      const onQueue = mode === "queue";
      const onWatchtower = /\/plugin\/paseo-watch\/surface\/watchtower\/?$/.test(path);
      if (rootEl) setAttrIfChanged(rootEl, ATTR_MODE, mode);

      const splitInfo = measureSplitContainer();
      const headerRow =
        samePath &&
        !headerNeedsLookup &&
        mountedRow?.isConnected &&
        bar.parentElement === mountedRow &&
        isVisibleOnScreen(mountedRow) &&
        canMountHeader(mountedRow, splitInfo.containerEl)
          ? mountedRow
          : findVisibleHeaderRow(mode, splitInfo.containerEl);
      headerNeedsLookup = false;
      mountedRow = headerRow;
      const docks = document.querySelectorAll('[data-testid="paseo-watch-queue-dock"]');
      const hasDockMounted = docks.length > 0;
      const isCompactViewport = (window.innerWidth || 1024) < 640;
      const desktopSidebarExpanded = !isCompactViewport && Boolean(splitInfo.containerEl);
      if (desktopSidebarExpanded) setAttrIfChanged(menuBtn, "hidden", "");
      else removeAttrIfPresent(menuBtn, "hidden");

      const surfaceHasNoSplitDock =
        (onWatchtower && !hasDockMounted) ||
        (onQueue && Boolean(entry.continuousBotScreen));
      const splitCapable =
        !surfaceHasNoSplitDock &&
        Boolean(entry.supportsSplit && entry.botWorkspaceId) &&
        splitInfo.width >= WATCH_SPLIT_MIN_WIDTH;
      const splitActive = splitCapable && !dockCollapsed;
      const dockHiddenInWide = splitCapable && dockCollapsed;
      activeSplit = splitActive;
      syncDockPath(onBot && splitActive ? docks : undefined);
      if (rootEl) {
        if (splitCapable) setAttrIfChanged(rootEl, ATTR_WIDE, "1");
        else removeAttrIfPresent(rootEl, ATTR_WIDE);
        if (splitActive) {
          setAttrIfChanged(rootEl, ATTR_SPLIT, "1");
        } else {
          removeAttrIfPresent(rootEl, ATTR_SPLIT);
        }
        if (dockHiddenInWide) setAttrIfChanged(rootEl, ATTR_DOCK_HIDDEN, "1");
        else removeAttrIfPresent(rootEl, ATTR_DOCK_HIDDEN);
      }
      if (onBot && !splitActive) {
        closeNativeExplorerIfExpanded(false);
      }

      const away = onBot && !onWatchtower && workspaceNeedsReturn(entry.getBotAgentId?.());
      if (headerRow) {
        clearHeaderRecovery();
        removeAttrIfPresent(bar, "data-pw-return-only");
        if (bar.parentElement !== headerRow) {
          headerRow.appendChild(bar);
        }
        syncHeaderSiblings(headerRow);
      } else {
        restoreHeaderSiblings();
        if (away && document.body) {
          setAttrIfChanged(bar, "data-pw-return-only", "1");
          if (bar.parentElement !== document.body) document.body.appendChild(bar);
        } else if (bar.parentElement) {
          bar.remove();
        }
        // Desktop title skeletons and mobile header swaps both leave a brief gap.
        scheduleHeaderRecovery();
      }

      // Resolve right-edge host obstructions (Windows/Linux desktop-window-controls & macOS floating workspace-explorer-toggle)
      // after syncHeaderSiblings tags our own headerRow so hidden inline toggles inside headerRow are excluded on frame 1,
      // and independently of headerRow so non-maximized windows never lose right-edge clearance on paseo-watch-dock-header.
      const obstructions = visibleRightHeaderObstructions();
      if (headerRow) {
        // ScreenHeader already pads its safe area. Only reserve uncovered pixels on our own flex item.
        const margin = `${calcDesktopWindowControlsClearance(headerRow, obstructions)}px`;
        if (bar.style.marginRight !== margin) bar.style.marginRight = margin;
      }

      const liveDockHeader = findVisibleDockHeader();
      const observedHeaderTarget = headerRow?.closest?.('[data-testid="floating-header"]') ?? headerRow;
      observeLayout(observedHeaderTarget, obstructions, splitInfo.containerEl, liveDockHeader);
      if (rootEl) {
        const dockPadRight = liveDockHeader
          ? calcPaddingRightForControls(liveDockHeader, obstructions, 12)
          : 12;
        setCssVariableIfChanged(rootEl, "--pw-dock-padding-right", `${dockPadRight}px`);
        if (splitActive && liveDockHeader) {
          const row = headerRow?.getBoundingClientRect();
          const offset = row ? row.top - liveDockHeader.getBoundingClientRect().top : 0;
          const inset = row && offset > 0 && offset < row.height ? offset : 0;
          setCssVariableIfChanged(rootEl, "--pw-dock-header-inset", `${inset}px`);
          setCssVariableIfChanged(rootEl, "--pw-dock-header-height", `${(row?.height ?? 36) + inset}px`);
        }
      }

      const currentTheme = manager.theme;
      const hostName = entry.hostLabel?.trim() || "";
      const availableHosts = collectAvailableHosts();
      const multiHost = availableHosts.length > 1;

      if (rootEl && (!appliedTheme || !isSameWebTopTabsTheme(appliedTheme, currentTheme))) {
        setCssVariableIfChanged(rootEl, "--pw-surface0", currentTheme.surface0);
        setCssVariableIfChanged(rootEl, "--pw-surface", currentTheme.surface1);
        setCssVariableIfChanged(rootEl, "--pw-focus-bg", currentTheme.surface2);
        setCssVariableIfChanged(rootEl, "--pw-border", currentTheme.border);
        setCssVariableIfChanged(rootEl, "--pw-fg", currentTheme.foreground);
        setCssVariableIfChanged(rootEl, "--pw-muted", currentTheme.foregroundMuted);
        setCssVariableIfChanged(rootEl, "--pw-accent", currentTheme.accent);
        setCssVariableIfChanged(rootEl, "--pw-accent-fg", currentTheme.accentForeground || "#FFFFFF");
        setCssVariableIfChanged(rootEl, "--pw-danger", currentTheme.statusDanger || "#E5534B");
        setCssVariableIfChanged(rootEl, "--pw-warning", currentTheme.statusWarning || "#F59E0B");
        setCssVariableIfChanged(rootEl, "--pw-success", currentTheme.statusSuccess || "#4ADE80");
        appliedTheme = { ...currentTheme };
      }
      const titleText = away ? "← 返回星台对话" : !multiHost && hostName ? `观星台 · ${hostName}` : "观星台";
      if (splitTitleEl.textContent !== titleText) splitTitleEl.textContent = titleText;
      if (entry.onOpenSettings) removeAttrIfPresent(settingsBtn, "hidden");
      else setAttrIfChanged(settingsBtn, "hidden", "");

      const botLabel = away ? "返回对话" : !isCompactViewport && !multiHost && hostName ? `星台对话 · ${hostName}` : "星台对话";
      if (botBtn.textContent !== botLabel) botBtn.textContent = botLabel;
      setAttrIfChanged(botBtn, "title", hostName ? `星台对话（运行于主机 ${hostName}）` : "星台对话");
      setAttrIfChanged(botBtn, "aria-label", away ? "返回星台对话" : "切换到星台对话");
      setAttrIfChanged(botBtn, "aria-selected", onBot && !away ? "true" : "false");

      const totalUnread = entry.unreadCount + (entry.openDecisions || 0);
      const badgeText = totalUnread > 99 ? "99+" : String(totalUnread);
      const queueLabel = totalUnread > 0 ? `待关注 ${badgeText}` : "待关注";
      if (queueBtn.textContent !== queueLabel) queueBtn.textContent = queueLabel;
      setAttrIfChanged(queueBtn, "aria-selected", onQueue ? "true" : "false");

      const showProjectFilter = entry.projects.length > 0 || (!onWatchtower && Boolean(entry.activeProjectKey));
      if (showProjectFilter) {
        removeAttrIfPresent(projectFilterWrap, "hidden");
        const hasProject = !onWatchtower && Boolean(entry.activeProjectKey);
        const projText = hasProject
          ? resolveProjectLabelFromList(entry.activeProjectKey, entry.projects)
          : "全部项目";
        if (projectFilterLabel.textContent !== projText) projectFilterLabel.textContent = projText;
        setAttrIfChanged(
          projectFilterBtn,
          "title",
          hasProject ? `按项目筛选（当前：${projText}）` : "按项目筛选（当前：全部项目）",
        );
        setAttrIfChanged(projectFilterBtn, "data-active", hasProject ? "1" : "0");
        if (hasProject) removeAttrIfPresent(projectClearBtn, "hidden");
        else setAttrIfChanged(projectClearBtn, "hidden", "");
        if (projectMenuEl) {
          populateProjectMenu(projectMenuEl, entry.projects);
        }
      } else {
        setAttrIfChanged(projectFilterWrap, "hidden", "");
        setAttrIfChanged(projectClearBtn, "hidden", "");
        closeProjectMenu();
      }

      if (multiHost) {
        removeAttrIfPresent(hostSwitchBtn, "hidden");
        const switchText = hostName || entry.serverId || `${availableHosts.length}主机`;
        if (hostSwitchLabel.textContent !== switchText) hostSwitchLabel.textContent = switchText;
        setAttrIfChanged(hostSwitchBtn, "title", `切换观星 Bot 主机（当前：${switchText}）`);
        if (hostMenuEl) {
          populateHostMenu(hostMenuEl, availableHosts);
        }
      } else {
        setAttrIfChanged(hostSwitchBtn, "hidden", "");
        closeHostMenu();
      }

      if (onBot) {
        syncHiddenNativeTabBars(headerRow);
        if (!onWatchtower) syncProjectThread();
        else unmountProjectThread();
        syncComposerAttachmentMotion(!onWatchtower);
      } else {
        clearHiddenNativeTabBars();
        hideSelQuote();
        hideHoverQuote();
        unmountProjectThread();
        syncComposerAttachmentMotion(false);
      }

      if (splitCapable) {
        removeAttrIfPresent(dockToggleBtn, "hidden");
        const nextIcon: "hide" | "show" = dockCollapsed ? "show" : "hide";
        if (lastAppliedDockIcon !== nextIcon) {
          dockToggleIcon.innerHTML = nextIcon === "show" ? DOCK_SHOW_SVG : DOCK_HIDE_SVG;
          lastAppliedDockIcon = nextIcon;
        }
        const dockToggleLabel = dockCollapsed ? "显示待关注侧栏" : "隐藏待关注侧栏";
        setAttrIfChanged(dockToggleBtn, "aria-label", dockToggleLabel);
        setAttrIfChanged(dockToggleBtn, "title", dockToggleLabel);
        setAttrIfChanged(dockToggleBtn, "aria-pressed", dockCollapsed ? "false" : "true");
        setAttrIfChanged(dockToggleBtn, "data-collapsed", dockCollapsed ? "1" : "0");
        if (dockCollapsed && totalUnread > 0) {
          removeAttrIfPresent(dockToggleBadge, "hidden");
          if (dockToggleBadge.textContent !== badgeText) dockToggleBadge.textContent = badgeText;
        } else {
          setAttrIfChanged(dockToggleBadge, "hidden", "");
          if (dockToggleBadge.textContent) dockToggleBadge.textContent = "";
        }
      } else {
        setAttrIfChanged(dockToggleBtn, "hidden", "");
      }

      if (splitActive && onQueue && entry.botWorkspaceId) {
        if (lastRedirectedQueuePath !== path) {
          lastRedirectedQueuePath = path;
          deferredCallback = () => entry.onSelectBot();
        }
      } else {
        lastRedirectedQueuePath = "";
      }

      const splitKey = `${entry.key}|${mode}|${splitActive ? "1" : "0"}|${entry.botWorkspaceId ?? ""}`;
      const now = Date.now();
      const needsDockEnsure =
        splitActive && onBot && !hasDockMounted && now - lastDockEnsureAt >= 600;
      if (splitKey !== lastNotifiedSplitKey || needsDockEnsure) {
        lastNotifiedSplitKey = splitKey;
        if (needsDockEnsure) lastDockEnsureAt = now;
        const payload: WebSplitModeContext = {
          splitActive,
          mode,
          botWorkspaceId: entry.botWorkspaceId,
          serverId: entry.serverId,
        };
        const prevDeferred = deferredCallback;
        deferredCallback = () => {
          prevDeferred?.();
          entry.onSplitModeChange?.(payload);
        };
      }
    } finally {
      isRendering = false;
      publishMounted();
      deferredCallback?.();
    }
  };

  const disableEnhancement = (err: unknown) => {
    console.warn("[paseo-watch] Web enhancement disabled:", err);
    try { disposeManager(); }
    catch (cleanupError) { console.warn("[paseo-watch] Web enhancement cleanup failed:", cleanupError); }
  };
  const renderNow = () => {
    try { render(); } catch (err) { disableEnhancement(err); }
  };

  const scheduleRender = () => {
    if (disposedManager) return;
    try {
      if (!window.requestAnimationFrame) { renderNow(); return; }
      if (scheduledRafId) return;
      scheduledRafId = window.requestAnimationFrame(() => {
        scheduledRafId = 0;
        renderNow();
      });
    } catch (err) { disableEnhancement(err); }
  };

  const manager: SharedWebTopTabsManager = {
    version: SHARED_MANAGER_VERSION,
    revision: SHARED_MANAGER_REVISION,
    entries,
    theme: migratedTheme ?? lastTheme,
    isMounted() {
      return !disposedManager && Boolean(bar.isConnected && activeEntry);
    },
    isSplitActive() {
      return !disposedManager && Boolean(bar.isConnected && activeEntry && activeSplit);
    },
    isDockCollapsed() {
      return dockCollapsed;
    },
    setDockCollapsed(collapsed: boolean) {
      if (dockCollapsed === collapsed) return;
      dockCollapsed = collapsed;
      writeDockCollapsedPref(collapsed);
      if (collapsed) closeNativeExplorerIfExpanded(true);
      scheduleRender();
    },
    setQuoteDraft(draft: WebQuoteDraft | null) {
      applyQuoteDraft(draft);
    },
    showNotice(message: string, variant?: "info" | "error") {
      showNotice(message, variant);
    },
    setProjectFilter(projectKey: string | null) {
      selectProjectFilter(projectKey);
    },
    locateMessage(messageId: string, projectKey?: string | null): boolean {
      const targetId = messageId.trim();
      if (!targetId) return false;
      if (scrollToWatchMessageInDom(targetId)) {
        pendingLocateMessageId = null;
        return true;
      }
      pendingLocateMessageId = targetId;
      if (activeEntry) {
        const desiredKey = projectKey?.trim() || null;
        if (activeEntry.activeProjectKey && (!desiredKey || desiredKey !== activeEntry.activeProjectKey)) {
          selectProjectFilter(desiredKey);
          if (!desiredKey) {
            setTimeout(() => {
              if (pendingLocateMessageId === targetId && scrollToWatchMessageInDom(targetId)) {
                pendingLocateMessageId = null;
              }
            }, 60);
          }
          return true;
        }
        if (!activeEntry.activeProjectKey && desiredKey) {
          selectProjectFilter(desiredKey);
          return true;
        }
      }
      return false;
    },
    refreshActiveProjectThread() {
      if (activeMode === "bot" && activeEntry?.activeProjectKey) {
        void loadProjectThreadPage(activeEntry.activeProjectKey, undefined, false);
      }
    },
    render() {
      scheduleRender();
    },
    unregister(key: string) {
      entries.delete(key);
      if (entries.size === 0) {
        disposeManager();
      } else {
        scheduleRender();
      }
    },
    dispose: disposeManager,
  };

  const onRouteOrResize = () => {
    if (projectMenuEl) fitTopMenu(projectMenuEl, projectFilterWrap, window.innerWidth < 640 ? Math.max(200, projectFilterWrap.getBoundingClientRect().width) : 276, 360);
    if (hostMenuEl) fitTopMenu(hostMenuEl, hostSwitchBtn, 232, 480);
    hideHoverQuote();
    hideSelQuote();
    headerNeedsLookup = true;
    scheduleRender();
  };
  let observer: { observe: (t: DomElement, o: { childList?: boolean; subtree?: boolean }) => void; disconnect: () => void } | null = null;
  let pollId = 0;
  const install = () => {
    window.addEventListener("pointerdown", handleDocumentPointerDown);
    window.addEventListener("keydown", handleWindowKeyDown);
    window.addEventListener("mouseup", handleSelectionEvent);
    window.addEventListener("keyup", handleSelectionEvent);
    document.addEventListener?.("selectionchange", handleSelectionEvent);
    window.addEventListener("pointerover", handleDocumentPointerOver);
    window.addEventListener("pointermove", handleDocumentPointerMove);
    window.addEventListener("focusin", handleDocumentFocusIn);
    window.addEventListener("scroll", handleScrollSyncHover, { capture: true, passive: true });
    window.addEventListener("mouseleave", hideHoverQuote);
    window.addEventListener("blur", hideHoverQuote);
    document.addEventListener?.("mouseleave", hideHoverQuote);
    if (!window.__paseoWatchHistoryPatched && window.history) {
      window.__paseoWatchHistoryPatched = true;
      const origPush = window.history.pushState.bind(window.history);
      const origReplace = window.history.replaceState.bind(window.history);
      const notifyNav = () => {
        try {
          window.__paseoWatchSharedTabs?.render();
        } catch {
          // Ignore transient nav sync errors.
        }
      };
      window.history.pushState = (...args: unknown[]) => {
        origPush(...args);
        notifyNav();
      };
      window.history.replaceState = (...args: unknown[]) => {
        origReplace(...args);
        notifyNav();
      };
    }
    window.addEventListener("popstate", onRouteOrResize);
    window.addEventListener("resize", onRouteOrResize);
    window.addEventListener("paseo-watch-nav", onRouteOrResize);

    if (window.ResizeObserver) {
      resizeObserver = new window.ResizeObserver(onRouteOrResize);
      if (document.documentElement) {
        resizeObserver.observe(document.documentElement);
      }
    }

    // A retained screen can disappear with its entire header still parented inside it,
    // and mobile FloatingHeaderLayout can swap CompactHeader from inline to [data-testid="floating-header"] after load.
    // Reattach at mutation delivery (before paint), without following timeline or tab label churn.
    const headerAnchors = `[data-testid="composer-dock-header"],[data-testid="floating-header"],${HEADER_PARTS},[data-testid="desktop-window-controls"],[data-testid="left-sidebar-resize-handle"],[data-testid="workspace-pane-main"],[data-testid="paseo-watch-queue-dock"],[data-testid="paseo-watch-dock-header"]`;
    const chromeAttrTargets = '[data-testid="desktop-window-controls"],[data-testid="workspace-explorer-toggle"],[data-testid="desktop-sidebar"],[data-testid="left-sidebar-resize-handle"],[id^="agent-list-gesture-host-"],[data-testid="composer-dock-header"],[data-testid="floating-header"],[data-testid="workspace-explorer-sidebar"],[id^="file-explorer-gesture-host-"],[data-testid="paseo-watch-dock-header"]';
    const sidebarRows = '[data-testid^="sidebar-project-row-"],[data-testid^="sidebar-workspace-"],[data-testid^="sidebar-project-show-more-"]';
    const anchors = `${headerAnchors},${SIDEBAR_CHROME},${sidebarRows},${NATIVE_TAB_ROW},${NATIVE_TAB}[aria-selected="true"],${NATIVE_PREVIEW},[data-testid="message-input-root"],[data-testid="agent-chat-scroll"]`;
    const LEAF_CONTENT_TAGS = new Set(["SPAN", "P", "A", "CODE", "PRE", "LI", "SVG", "PATH", "IMG", "TEXTAREA", "INPUT", "BUTTON", "LABEL", "BR", "HR"]);
    const containsAnchor = (node: DomElement) => {
      if (!node || (typeof node.nodeType === "number" && node.nodeType !== 1)) return false;
      if (node.matches?.(anchors)) return true;
      if (node.tagName && LEAF_CONTENT_TAGS.has(node.tagName)) return false;
      return Boolean(node.querySelector?.(anchors));
    };
    const hasProtectedTabBarNode = (nodes: DomNodeList) => {
      for (let j = 0; j < nodes.length; j += 1) {
        const n = nodes[j];
        if (n && n.nodeType === 1 && (n.matches?.(PROTECTED_TABBAR_CONTENT_SELECTOR) || n.querySelector?.(PROTECTED_TABBAR_CONTENT_SELECTOR))) {
          return true;
        }
      }
      return false;
    };

    const ownChromeSelector = `#${BAR_ID},#${HOST_MENU_ID},#${PROJECT_MENU_ID},#${SEL_QUOTE_ID},#${HOVER_QUOTE_ID},#${QUOTE_BAR_ID},#${NOTICE_ID},#${PROJECT_THREAD_ID},[data-pw-ghost="1"]`;
    const ignoredMutationTreeSelector = `${ownChromeSelector},[data-testid="agent-chat-scroll"]`;
    const tabbarHintSelector = '[role="tablist"],[role="tab"],[data-testid*="tab"]';
    const isMainPaneRelevantNodes = (target: DomElement, nodes: DomNodeList, checkFirstChild: boolean): boolean => {
      const firstChild = checkFirstChild ? (target.children?.[0] ?? null) : null;
      for (let j = 0; j < nodes.length; j += 1) {
        const n = nodes[j];
        if (!n || (typeof n.nodeType === "number" && n.nodeType !== 1)) continue;
        if (checkFirstChild && n === firstChild) return true;
        if (n.getAttribute?.(ATTR_HIDDEN_TABBAR) || n.querySelector?.(`[${ATTR_HIDDEN_TABBAR}]`)) return true;
        if (containsAnchor(n)) return true;
        if (n.matches?.(tabbarHintSelector) || n.querySelector?.(tabbarHintSelector)) return true;
        const btns = n.querySelectorAll?.('button,[role="button"],a');
        if (btns && btns.length >= 2) return true;
      }
      return false;
    };

    if (window.MutationObserver && document.body) {
      let cachedChatScrollEl: DomElement | null = null;
      const getLiveChatScrollEl = (): DomElement | null => {
        if (cachedChatScrollEl?.isConnected) return cachedChatScrollEl;
        cachedChatScrollEl = document.querySelectorAll('[data-testid="agent-chat-scroll"]')[0] ?? null;
        return cachedChatScrollEl;
      };
      const onMutations = (records?: DomMutationRecord[]) => {
        if (!styleEl.isConnected) {
          renderNow();
          return;
        }
        const path = window.location.pathname || "";
        if (
          path !== lastWatchedPath ||
          ((mountedRow || activeEntry) && !bar.isConnected) ||
          (activeMode === "bot" && activeEntry?.activeProjectKey && (!projectThreadEl || !projectThreadEl.isConnected))
        ) {
          headerNeedsLookup = true;
          renderNow();
          return;
        }
        let relevant = false;
        if (records) {
          const liveChatScroll = getLiveChatScrollEl();
          let prevIgnoredTarget: DomElement | null = null;
          for (let i = 0; i < records.length; i += 1) {
            const { target, type, attributeName, addedNodes, removedNodes } = records[i]!;
            if (!target) continue;
            if (activeMode === "bot" && type === "attributes" &&
                (attributeName === "hidden" || attributeName === "inert" || attributeName === "aria-hidden") &&
                liveChatScroll && target.contains?.(liveChatScroll)) {
              relevant = true;
              break;
            }
            const skipChatSubtree = type !== "attributes" || attributeName !== "data-testid";
            if (skipChatSubtree && target === prevIgnoredTarget) continue;
            if (skipChatSubtree && liveChatScroll && (target === liveChatScroll || liveChatScroll.contains?.(target))) {
              prevIgnoredTarget = target;
              continue;
            }
            if (type === "attributes" && (attributeName === "style" || attributeName === "class")) {
              // O(1) fast-path: Paseo's DomOverlayScrollbar thumb (style.transform), ScrollToBottomButton
              // Reanimated FadeIn (style.opacity), and routine class toggles fire on every scroll tick
              // outside agent-chat-scroll on anonymous nodes without data-testid/id.
              if (
                target !== mountedRow &&
                target !== observedSplitContainer &&
                target !== observedDockHeader &&
                !target.id &&
                !target.getAttribute?.("data-testid")
              ) {
                if (attributeName === "class") {
                  prevIgnoredTarget = target;
                  continue;
                }
                const isInlineHide =
                  target.style?.display === "none" ||
                  target.style?.visibility === "hidden" ||
                  target.style?.opacity === "0";
                if (!isInlineHide || !activeEntry || !target.contains?.(bar)) {
                  prevIgnoredTarget = target;
                  continue;
                }
                relevant = true;
                break;
              }
            }
            if (target.closest?.(skipChatSubtree ? ignoredMutationTreeSelector : ownChromeSelector)) {
              if (skipChatSubtree) {
                prevIgnoredTarget = target;
                const activeScroller = target.closest?.('[data-testid="agent-chat-scroll"]');
                if (activeScroller) cachedChatScrollEl = activeScroller;
              }
              continue;
            }
            if (type === "attributes") {
              if (
                (attributeName === "data-testid" || attributeName === "aria-label") &&
                (target.matches?.(sidebarRows) ||
                  target.getAttribute?.(ATTR_HIDDEN_WS) ||
                  target.getAttribute?.("role") === "group")
              ) {
                relevant = true;
                break;
              }
              if (!activeEntry) continue;
              if (
                (attributeName === "aria-selected" && target.matches?.(NATIVE_TAB)) ||
                target === mountedRow ||
                (attributeName === "data-testid" && mountedRow?.contains?.(target)) ||
                target === observedSplitContainer ||
                target === observedDockHeader ||
                (attributeName === "data-testid" && (dockPath.has(target) || target.matches?.(anchors))) ||
                (observedComposerRoot && (attributeName === "aria-hidden" || attributeName === "inert") && target.contains?.(observedComposerRoot)) ||
                target.matches?.(chromeAttrTargets)
              ) {
                relevant = true;
                break;
              }
              // Only re-check bar visibility when a visibility/inert attribute changes on an ancestor,
              // or inline style hides an ancestor — never force getBoundingClientRect/querySelector on
              // routine class/style churn across workspace-pane-main or chat items!
              if (attributeName !== "class" && target.contains?.(bar)) {
                const isVisAttr =
                  attributeName === "aria-hidden" ||
                  attributeName === "inert" ||
                  attributeName === "hidden";
                const isInlineHide =
                  attributeName === "style" &&
                  (target.style?.display === "none" ||
                    target.style?.visibility === "hidden" ||
                    target.style?.opacity === "0");
                if (isVisAttr || isInlineHide) {
                  relevant = true;
                  break;
                }
              }
              continue;
            }
            if (target === mountedRow) {
              relevant = true;
              break;
            }
            // Unlabelled native strips can mount after the header or be
            // recycled into a composer. Only watch direct shell mutations,
            // ignoring transient single-action overlays (e.g. scroll-to-bottom FABs) on workspace-pane-main.
            if (activeMode === "bot") {
              if (
                target === mountedRow?.parentElement ||
                target.matches?.('[data-testid="composer-dock-header"]') ||
                (target.matches?.('[data-testid="workspace-pane-main"] > div:first-child') &&
                  !target.matches?.(PROTECTED_TABBAR_CONTENT_SELECTOR)) ||
                (target.closest?.(`[${ATTR_HIDDEN_TABBAR}]`) && hasProtectedTabBarNode(addedNodes))
              ) {
                relevant = true;
                break;
              }
              if (target.matches?.('[data-testid="workspace-pane-main"]')) {
                if (
                  isMainPaneRelevantNodes(target, addedNodes, true) ||
                  isMainPaneRelevantNodes(target, removedNodes, false)
                ) {
                  relevant = true;
                  break;
                }
                continue;
              }
            }
            if (target.closest?.('[data-testid^="sidebar-project-row-"],[data-testid^="sidebar-workspace-row-"]')) {
              relevant = true;
              break;
            }
            for (let j = 0; j < addedNodes.length; j += 1) {
              const n = addedNodes[j]!;
              if (containsAnchor(n)) {
                relevant = true;
                break;
              }
            }
            if (relevant) break;
            for (let j = 0; j < removedNodes.length; j += 1) {
              const n = removedNodes[j]!;
              if (containsAnchor(n)) {
                relevant = true;
                break;
              }
            }
            if (relevant) break;
          }
        }
        if (!relevant) return;
        headerNeedsLookup = true;
        if (activeEntry && (!bar.isConnected || !mountedRow || !isVisibleOnScreen(mountedRow) || !canMountHeader(mountedRow, observedSplitContainer))) renderNow();
        else scheduleRender();
      };
      observer = new window.MutationObserver(records => {
        try { onMutations(records); } catch (err) { disableEnhancement(err); }
      });
      const options = { childList: true, subtree: true, attributes: true, attributeFilter: ["data-testid", "aria-label", "aria-selected", "aria-hidden", "inert", "hidden", "style", "class"] };
      observer.observe(document.body, options);
      if (document.head) observer.observe(document.head, { childList: true });
    }
    // Modern web hosts already provide navigation events and structural observation.
    // Poll only as a fallback for older WebViews that cannot supply those signals.
    pollId = observer && window.history ? 0 : window.setInterval(() => {
      const path = window.location.pathname || "";
      const matched = resolveActiveEntry(path);
      if (path !== lastWatchedPath || (!observer && Boolean(matched) !== bar.isConnected)) {
        scheduleRender();
      }
    }, 1200);
  };
  try { install(); }
  catch (err) { disableEnhancement(err); throw err; }

  if (existing) {
    // Forward legacy host closures (which still hold a reference to the superseded manager) to the live upgraded manager.
    existing.entries = entries;
    existing.render = () => window.__paseoWatchSharedTabs?.render();
    existing.unregister = (k: string) => window.__paseoWatchSharedTabs?.unregister(k);
  }

  window.__paseoWatchSharedTabs = manager;
  return manager;
}

/**
 * Registers one host's Stargaze top-tab handler on the shared multi-host tab manager.
 * Multiple hosts running Stargaze share one DOM bar keyed strictly by URL /h/<serverId>/...
 * so they never overwrite or conflict with each other.
 */
export function mountWebTopTabs(options: {
  serverId?: string | null;
  hostLabel?: string | null;
  supportsSplit?: boolean;
  continuousBotScreen?: boolean;
  onSelectBot: (keepSession?: boolean) => void;
  getBotAgentId?: () => string | null;
  onSelectQueue: () => void;
  onOpenSettings?: () => void;
  onOpenProjectScreen?: (projectKey: string) => void;
  onSplitModeChange?: (ctx: WebSplitModeContext) => void;
  onSelectProject?: (projectKey: string | null) => void;
  onRefreshProjects?: () => void;
  onLoadProjectThread?: (input: {
    projectKey?: string;
    beforeMessageId?: string;
    limit?: number;
    offset?: number;
    includeSystemCards?: boolean;
  }) => Promise<WebProjectThreadResponse>;
  mediaRpc?: WebWatchMediaRpc;
  onSendBotReply?: (input: {
    replyText: string;
    quoteRef?: QuoteRef;
    projectKey?: string;
  }) => Promise<{ ok: boolean; error?: string; messageId?: string }>;
  onFillQuoteDraft?: (
    quoteRef: QuoteRef,
    draftText?: string,
    projectLabel?: string,
    sourceLabel?: string,
  ) => void | { ok: boolean; error?: string } | Promise<void | { ok: boolean; error?: string }>;
  onQuoteDraftChange?: (draft: WebQuoteDraft | null) => void;
}): WebTopTabsController {
  if (Platform.OS !== "web" || typeof document === "undefined" || !document.body) {
    return { update() {}, destroy() {} };
  }

  const initialManager = getOrCreateSharedManager();
  const key = options.serverId || `host-${Math.random().toString(36).slice(2, 10)}`;
  const entry: HostTabRegistration = {
    key,
    serverId: options.serverId ?? null,
    hostLabel: options.hostLabel ?? null,
    botWorkspaceId: null,
    unreadCount: 0,
    openDecisions: 0,
    knownHosts: [],
    projects: [],
    activeProjectKey: null,
    supportsSplit: Boolean(options.supportsSplit ?? (options.onSplitModeChange || options.onOpenSettings)),
    continuousBotScreen: Boolean(options.continuousBotScreen),
    onSelectBot: options.onSelectBot,
    getBotAgentId: options.getBotAgentId,
    onSelectQueue: options.onSelectQueue,
    onOpenSettings: options.onOpenSettings,
    onOpenProjectScreen: options.onOpenProjectScreen,
    onSplitModeChange: options.onSplitModeChange,
    onSelectProject: options.onSelectProject,
    onRefreshProjects: options.onRefreshProjects,
    onLoadProjectThread: options.onLoadProjectThread,
    mediaRpc: options.mediaRpc,
    onSendBotReply: options.onSendBotReply,
    onFillQuoteDraft: options.onFillQuoteDraft,
    onQuoteDraftChange: options.onQuoteDraftChange,
  };
  initialManager.entries.set(key, entry);
  initialManager.render();

  return {
    update(patch) {
      const live = window.__paseoWatchSharedTabs ?? initialManager;
      let changed = false;
      for (const field of ["serverId", "hostLabel", "botWorkspaceId", "unreadCount", "openDecisions", "activeProjectKey"] as const) {
        const value = patch[field];
        if (value !== undefined && value !== entry[field]) {
          Object.assign(entry, { [field]: value });
          changed = true;
        }
      }
      if (patch.knownHosts !== undefined && JSON.stringify(patch.knownHosts) !== JSON.stringify(entry.knownHosts)) {
        entry.knownHosts = patch.knownHosts;
        changed = true;
      }
      if (patch.projects !== undefined && JSON.stringify(patch.projects) !== JSON.stringify(entry.projects)) {
        entry.projects = patch.projects;
        changed = true;
      }
      if (patch.theme && !isSameWebTopTabsTheme(live.theme, patch.theme)) {
        live.theme = patch.theme;
        changed = true;
      }
      if (changed) live.render();
    },
    destroy() {
      const live = window.__paseoWatchSharedTabs ?? initialManager;
      live.unregister(key);
    },
  };
}
