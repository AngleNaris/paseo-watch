import { Linking, Platform } from "react-native";
import type {
  ActiveWatchAlertRef,
  HostWatchCounts,
  WatchCounts,
  WatchEventItem,
} from "../shared/contracts";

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
  style: DomStyle;
  readonly isConnected: boolean;
  parentElement: DomElement | null;
  children?: DomNodeList;
  scrollTop?: number;
  scrollHeight?: number;
  clientHeight?: number;
  setAttribute(name: string, value: string): void;
  getAttribute?(name: string): string | null;
  removeAttribute(name: string): void;
  appendChild(child: DomElement): DomElement;
  remove(): void;
  click?(): void;
  blur?(): void;
  closest?(selector: string): DomElement | null;
  matches?(selector: string): boolean;
  querySelector?(selector: string): DomElement | null;
  contains?(other: DomElement): boolean;
  addEventListener(event: string, listener: (ev: any) => void, options?: any): void;
  removeEventListener(event: string, listener: (ev: any) => void, options?: any): void;
  getBoundingClientRect(): { left: number; right: number; top: number; bottom: number; height: number; width: number };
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
    knownHosts?: WebTopTabsKnownHost[];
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
  knownHosts: WebTopTabsKnownHost[];
  supportsSplit: boolean;
  onSelectBot: () => void;
  onSelectQueue: () => void;
  onOpenSettings?: () => void;
  onSplitModeChange?: (ctx: WebSplitModeContext) => void;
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
  render(): void;
  unregister(key: string): void;
  dispose(): void;
}

export const WATCH_SPLIT_MIN_WIDTH = 900;
const BAR_ID = "paseo-watch-web-top-tabs";
const STYLE_ID = "paseo-watch-web-top-tabs-style";
const CARD_STYLE_ID = "paseo-watch-card-motion-style";
const HOST_MENU_ID = "paseo-watch-host-dropdown";
// Keep version at 12 so older v0.1.5 remote hosts share this manager instead of disposing it; use revision for forward-only upgrades.
const SHARED_MANAGER_VERSION = 12;
const SHARED_MANAGER_REVISION = 21;
const DOCK_COLLAPSED_STORAGE_KEY = "paseo-watch:dock-collapsed";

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

const CARD_STYLE_REV = "4";

export function ensureWatchCardStyles(): void {
  if (Platform.OS !== "web" || typeof document === "undefined") return;
  const existing = document.getElementById(CARD_STYLE_ID);
  if (existing && existing.getAttribute?.("data-rev") === CARD_STYLE_REV) return;
  const host = document.head ?? document.body;
  if (!host) return;
  const el = existing ?? document.createElement("style");
  el.id = CARD_STYLE_ID;
  el.setAttribute("data-rev", CARD_STYLE_REV);
  el.textContent = [
    `@keyframes pwCollapseFadeIn { from { opacity: 0; } to { opacity: 1; } }`,
    `[data-testid="pw-collapse-closed"] { display: none !important; }`,
    `[data-testid="pw-collapse-open"] { display: flex !important; flex-direction: column; min-width: 0; max-width: 100%; animation: pwCollapseFadeIn 120ms ease; }`,
    `[data-testid="pw-collapse-inner"] { overflow: hidden; min-height: 0; min-width: 0; max-width: 100%; overflow-wrap: anywhere; word-break: break-word; }`,
    `[data-testid="pw-chevron-closed"], [data-testid="pw-chevron-open"] { display: inline-flex !important; align-items: center; justify-content: center; transition: transform 150ms cubic-bezier(0.22, 1, 0.36, 1); transform: rotate(0deg); }`,
    `[data-testid="pw-chevron-open"] { transform: rotate(180deg); }`,
    `@media (prefers-reduced-motion: reduce) { [data-testid="pw-collapse-open"] { animation: none !important; } [data-testid="pw-chevron-closed"], [data-testid="pw-chevron-open"] { transition: none !important; } }`,
    `[data-testid="paseo-watch-forward-card"], [data-testid="paseo-watch-receipt-card"], [data-testid="paseo-watch-dispatch-status-bar"], [data-testid="paseo-watch-handoff-card"], [data-testid="paseo-watch-context-restored-card"], [data-testid="paseo-watch-memory-notice-bar"], [data-testid="paseo-watch-patrol-card"], [data-testid="paseo-watch-queue-dock"], [data-testid="paseo-watch-queue-root"] { min-width: 0; max-width: 100%; overflow-wrap: anywhere; word-break: break-word; }`,
    `[data-testid="pw-timeline-strip-toggle"], [data-testid="paseo-watch-forward-card"] button, [data-testid="paseo-watch-receipt-card"] button, [data-testid="paseo-watch-dispatch-status-bar"] button, [data-testid="paseo-watch-handoff-card"] button, [data-testid="paseo-watch-context-restored-card"] button, [data-testid="paseo-watch-memory-notice-bar"] button, [data-testid="paseo-watch-patrol-card"] button { outline: none !important; box-shadow: none !important; }`,
    `[data-testid="paseo-watch-forward-card"] p, [data-testid="paseo-watch-forward-card"] li, [data-testid="paseo-watch-forward-card"] code, [data-testid="paseo-watch-forward-card"] pre, [data-testid="paseo-watch-handoff-card"] p, [data-testid="paseo-watch-handoff-card"] code, [data-testid="paseo-watch-handoff-card"] pre, [data-testid="paseo-watch-receipt-card"] span, [data-testid="paseo-watch-context-restored-card"] span, [data-testid="paseo-watch-queue-dock"] p, [data-testid="paseo-watch-queue-dock"] li, [data-testid="paseo-watch-queue-dock"] code, [data-testid="paseo-watch-queue-dock"] pre, [data-testid="paseo-watch-queue-root"] p, [data-testid="paseo-watch-queue-root"] li, [data-testid="paseo-watch-queue-root"] code, [data-testid="paseo-watch-queue-root"] pre { overflow-wrap: anywhere; word-break: break-word; max-width: 100%; }`,
    `[data-testid="paseo-watch-forward-card"] pre, [data-testid="paseo-watch-handoff-card"] pre, [data-testid="paseo-watch-queue-dock"] pre, [data-testid="paseo-watch-queue-root"] pre { white-space: pre-wrap; overflow-x: auto; }`,
    `[data-testid="pw-mem-card"] [data-testid="pw-mem-actions"] { opacity: 0; transition: opacity 140ms ease; }`,
    `[data-testid="pw-mem-card"]:hover [data-testid="pw-mem-actions"], [data-testid="pw-mem-card"]:focus-within [data-testid="pw-mem-actions"], [data-testid="pw-mem-card-editing"] [data-testid="pw-mem-actions"] { opacity: 1; }`,
    `@media (pointer: coarse) { [data-testid="pw-mem-card"] [data-testid="pw-mem-actions"] { opacity: 1; } }`,
    `@media (prefers-reduced-motion: reduce) { [data-testid="pw-mem-card"] [data-testid="pw-mem-actions"] { transition: none !important; } }`,
    `[data-testid="pw-settings-root"] textarea, [data-testid="pw-settings-root"] input, [data-testid="pw-settings-root"] button, [data-testid="pw-settings-root"] [role="button"], [data-testid="pw-mem-root"] textarea, [data-testid="pw-mem-root"] input, [data-testid="pw-mem-root"] button, [data-testid="pw-mem-root"] [role="button"], [data-testid="pw-dispatch-pool"] button, [data-testid="pw-dispatch-pool"] [role="button"] { outline: none !important; box-shadow: none !important; }`,
    `[data-testid="pw-settings-root"] textarea, [data-testid="pw-mem-root"] textarea { resize: vertical; scrollbar-width: thin; }`,
  ].join("\n");
  if (!existing) host.appendChild(el);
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

export function navigateWatchHostSurface(
  serverId: string,
  surface: "watchtower" | "watch-queue",
): void {
  if (Platform.OS !== "web" || !serverId.trim()) return;
  const targetId = serverId.trim();
  const mgr = window.__paseoWatchSharedTabs;
  if (mgr) {
    for (const entry of mgr.entries.values()) {
      if (entry.serverId === targetId) {
        if (surface === "watch-queue") {
          entry.onSelectQueue();
        } else {
          entry.onSelectBot();
        }
        return;
      }
    }
  }
  const targetPath = `/h/${encodeURIComponent(targetId)}/plugin/paseo-watch/surface/${surface}`;
  try {
    window.location.href = targetPath;
  } catch {
    // Ignore navigation error outside browser.
  }
}

function isSameWebTopTabsTheme(a: WebTopTabsTheme, b: WebTopTabsTheme): boolean {
  return (
    a.surface0 === b.surface0 &&
    a.surface1 === b.surface1 &&
    a.surface2 === b.surface2 &&
    a.border === b.border &&
    a.foreground === b.foreground &&
    a.foregroundMuted === b.foregroundMuted &&
    a.accent === b.accent
  );
}

export function updateWebTopTabsTheme(theme: WebTopTabsTheme): void {
  if (Platform.OS !== "web") return;
  const changed = !isSameWebTopTabsTheme(lastTheme, theme);
  lastTheme = theme;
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
  theme?: { surface1: string; surface2: string; border: string; foreground: string; foregroundMuted: string };
}): void {
  if (Platform.OS !== "web" || typeof document === "undefined" || !document.body) return;

  // Dispose any existing lightbox cleanly so its window keydown listener never leaks.
  window.__paseoWatchLightboxDispose?.();
  document.getElementById(LIGHTBOX_ID)?.remove();

  const colors = options.theme ?? lastTheme;
  const overlay = document.createElement("div");
  overlay.id = LIGHTBOX_ID;
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", options.title ? `预览图片 ${options.title}` : "图片预览");
  Object.assign(overlay.style, {
    position: "fixed",
    inset: "0",
    zIndex: "99999",
    backgroundColor: "rgba(0, 0, 0, 0.92)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    touchAction: "none",
    userSelect: "none",
  });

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
    const svg = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svgPath}</svg>`;
    btn.innerHTML = textLabel ? `${svg}<span>${textLabel}</span>` : svg;
    btn.addEventListener("click", (e) => {
      e.stopPropagation?.();
      onClick();
    });
    return btn;
  };

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener("keydown", onKeyDown);
    overlay.remove();
    if (window.__paseoWatchLightboxDispose === close) {
      delete window.__paseoWatchLightboxDispose;
    }
  };
  window.__paseoWatchLightboxDispose = close;

  const onKeyDown = (e: { key?: string }) => {
    if (e.key === "Escape") close();
    else if (e.key === "+" || e.key === "=") setZoom(scale * 1.25);
    else if (e.key === "-") setZoom(scale * 0.8);
    else if (e.key === "0") setZoom(1);
  };
  window.addEventListener("keydown", onKeyDown);

  toolbar.appendChild(
    makeToolBtn("放大", '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/>', () => setZoom(scale * 1.35)),
  );
  toolbar.appendChild(
    makeToolBtn("缩小", '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="8" y1="11" x2="14" y2="11"/>', () => setZoom(scale / 1.35)),
  );
  toolbar.appendChild(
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
    makeToolBtn("关闭预览", '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>', close),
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
}

export function createWebMediaUrl(parts: Uint8Array[], mime: string): string | null {
  if (Platform.OS !== "web" || typeof window === "undefined" || !window.URL || !window.Blob) return null;
  return window.URL.createObjectURL(new window.Blob(parts, { type: mime }));
}

export function decodeMediaText(bytes: Uint8Array): string {
  const Decoder = (globalThis as unknown as { TextDecoder: new () => { decode(bytes: Uint8Array): string } }).TextDecoder;
  return new Decoder().decode(bytes);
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
    onOpenLightbox?: () => void;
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
        options.onOpenLightbox();
      } else {
        openWatchImageLightbox({ url: options.url, title: options.title });
      }
    };
    img.addEventListener("click", onOpen);
    container.appendChild(img);
    return () => {
      img.removeEventListener("click", onOpen);
      img.remove();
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
const ATTR_COMPACT_ROOT = "data-paseo-watch-compact-root";
const ATTR_COMPACT_SHELL = "data-paseo-watch-compact-shell";
const ATTR_HIDDEN_WS = "data-paseo-watch-hidden-ws";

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
        rect.height <= 96 &&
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

function findVisibleHeaderRow(mode: "bot" | "queue"): DomElement | null {
  const vw = window.innerWidth || 1024;

  // 1. Desktop ScreenHeader (both workspace & plugin screen) roots at [data-testid="composer-dock-header"].
  const headers = document.querySelectorAll('[data-testid="composer-dock-header"]');
  for (let i = headers.length - 1; i >= 0; i -= 1) {
    const shell = headers[i];
    if (!shell || isInsideInactiveRoute(shell) || !isVisibleOnScreen(shell)) continue;
    const row = findRowInsideHeaderShell(shell);
    if (row) return row;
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
      if (row) return row;
    }
    return null;
  };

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

const BOT_PROJECT_NAME = "paseo-watch-bot";

function hasExactLeafText(root: DomElement, target: string): boolean {
  if (root.textContent?.trim() === target) return true;
  const queryAll = (root as unknown as { querySelectorAll?: (s: string) => DomNodeList }).querySelectorAll;
  if (!queryAll) return false;
  const descendants = queryAll.call(root, "*");
  for (let i = 0; i < descendants.length; i += 1) {
    const el = descendants[i];
    if (!el) continue;
    if ((!el.children || el.children.length === 0) && el.textContent?.trim() === target) {
      return true;
    }
  }
  return false;
}

function isBotProjectRow(row: DomElement): boolean {
  // Real Paseo 0.19+ wraps each project block in <View role="group" aria-label={displayName}>.
  // The row itself contains ProjectLeadingVisual (initial letter "P") + title text + optional shortcut badge,
  // so row.textContent is e.g. "Ppaseo-watch-bot" rather than exact "paseo-watch-bot".
  const group = row.closest?.('[role="group"][aria-label]');
  if (group) {
    const label = group.getAttribute?.("aria-label")?.trim();
    if (label === BOT_PROJECT_NAME) return true;
    if (label) return false;
  }
  return hasExactLeafText(row, BOT_PROJECT_NAME);
}

function isSingleProjectBotGroup(group: DomElement, projectTestId: string): boolean {
  if (group.getAttribute?.("aria-label")?.trim() !== BOT_PROJECT_NAME) return false;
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
  if (children[0] !== row) return false;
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

function hideBotWorkspacesFromSidebar(workspaceKeys: Set<string>): void {
  const hidden = new Set<DomElement>();
  const projects = new Set<string>();
  const projectPrefix = "sidebar-project-row-";
  const listPrefix = "sidebar-workspace-list-";
  const rowPrefix = "sidebar-workspace-row-";
  const showMorePrefix = "sidebar-project-show-more-";
  for (const row of Array.from(document.querySelectorAll('[data-testid^="sidebar-project-row-"]'))) {
    if (isBotProjectRow(row)) {
      const testId = row.getAttribute?.("data-testid") ?? "";
      projects.add(testId.slice(projectPrefix.length));
      hidden.add(row);
      const group = row.closest?.('[role="group"][aria-label]');
      if (group && isSingleProjectBotGroup(group, testId)) {
        hidden.add(group);
      } else if (row.parentElement && isSingleProjectContainer(row.parentElement, row)) {
        hidden.add(row.parentElement);
      }
    }
  }
  for (const row of Array.from(
    document.querySelectorAll('[data-testid^="sidebar-workspace-"],[data-testid^="sidebar-project-show-more-"]'),
  )) {
    const id = row.getAttribute?.("data-testid") ?? "";
    if (
      (id.startsWith(listPrefix) && projects.has(id.slice(listPrefix.length))) ||
      (id.startsWith(showMorePrefix) && projects.has(id.slice(showMorePrefix.length))) ||
      (id.startsWith(rowPrefix) &&
        (workspaceKeys.has(id.slice(rowPrefix.length)) || hasExactLeafText(row, BOT_PROJECT_NAME)))
    ) {
      hidden.add(row);
    }
  }
  for (const node of Array.from(document.querySelectorAll(`[${ATTR_HIDDEN_WS}]`))) {
    if (!hidden.has(node)) node.removeAttribute(ATTR_HIDDEN_WS);
  }
  for (const node of hidden) setAttrIfChanged(node, ATTR_HIDDEN_WS, "1");
}

function visibleWindowControls(): DomElement | null {
  const ctrls = document.querySelectorAll('[data-testid="desktop-window-controls"]');
  for (let i = 0; i < ctrls.length; i += 1) {
    const c = ctrls[i];
    if (c && isVisibleOnScreen(c)) return c;
  }
  return null;
}

function findVisibleDockHeader(): DomElement | null {
  const headers = document.querySelectorAll('[data-testid="paseo-watch-dock-header"]');
  for (let i = headers.length - 1; i >= 0; i -= 1) {
    const el = headers[i];
    if (el && !isInsideInactiveRoute(el) && isVisibleOnScreen(el)) return el;
  }
  return null;
}

function calcDesktopWindowControlsClearance(headerRow: DomElement, controls: DomElement | null): number {
  if (!controls) return 0;
  const ctrlRect = controls.getBoundingClientRect();
  const headerRect = headerRow.getBoundingClientRect();
  const overlapsVert = ctrlRect.bottom > headerRect.top + 1 && ctrlRect.top < headerRect.bottom - 1;
  const overlapsHoriz = ctrlRect.left < headerRect.right - 1 && ctrlRect.right > headerRect.left + 1;
  if (!overlapsVert || !overlapsHoriz) return 0;
  const currentPadRight = Number.parseFloat(window.getComputedStyle(headerRow).paddingRight || "0") || 0;
  const desiredRightSpace = Math.max(0, Math.ceil(headerRect.right - ctrlRect.left) + 10);
  return Math.max(0, desiredRightSpace - Math.ceil(currentPadRight));
}

function calcPaddingRightForControls(
  el: DomElement,
  controls: DomElement | null,
  basePadPx: number,
): number {
  if (!controls) return basePadPx;
  const ctrlRect = controls.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  const overlapsVert = ctrlRect.bottom > elRect.top + 1 && ctrlRect.top < elRect.bottom - 1;
  const overlapsHoriz = ctrlRect.left < elRect.right - 1 && ctrlRect.right > elRect.left + 1;
  if (!overlapsVert || !overlapsHoriz) return basePadPx;
  return Math.max(basePadPx, Math.ceil(elRect.right - ctrlRect.left) + 10);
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
        for (const [k, v] of existing.entries.entries()) migratedEntries.push([k, v]);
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
    }
  }

  document.getElementById(BAR_ID)?.remove();
  document.getElementById(STYLE_ID)?.remove();
  document.getElementById(HOST_MENU_ID)?.remove();

  const styleEl = document.createElement("style");
  styleEl.id = STYLE_ID;
  styleEl.textContent = [
    `#${BAR_ID}, #${BAR_ID} *, #${HOST_MENU_ID}, #${HOST_MENU_ID} * { box-sizing: border-box; font-family: inherit; }`,
    `#${BAR_ID} button, #${HOST_MENU_ID} button { border: none; outline: none; cursor: pointer; transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease; }`,
    `#${BAR_ID} button:focus, #${BAR_ID} button:focus-visible, #${HOST_MENU_ID} button:focus, #${HOST_MENU_ID} button:focus-visible { outline: none !important; box-shadow: none !important; }`,
    `html[${ATTR_MODE}] [role="button"]:focus, html[${ATTR_MODE}] [role="button"]:focus-visible, html[${ATTR_MODE}] textarea:focus, html[${ATTR_MODE}] textarea:focus-visible, html[${ATTR_MODE}] input:focus, html[${ATTR_MODE}] input:focus-visible { outline: none !important; box-shadow: none !important; }`,
    `#${BAR_ID} button:focus-visible, #${HOST_MENU_ID} button:focus-visible { color: var(--pw-fg, inherit) !important; background-color: var(--pw-focus-bg, transparent) !important; border-color: var(--pw-accent, currentColor) !important; }`,
    // Hide the internal Duty Bot workspace & paseo-watch-bot project rows from Paseo's left sidebar list.
    `[${ATTR_HIDDEN_WS}="1"] { display: none !important; }`,
    // Replace the entire headerRow content uniformly on BOTH Duty Bot & Watch Queue pages so switching tabs causes zero visual shift.
    `html[${ATTR_MODE}] [${ATTR_HEADER}="1"] > :not(#${BAR_ID}) { display: none !important; }`,
    `html[${ATTR_MODE}] [${ATTR_HEADER}="1"] { background-color: var(--pw-surface) !important; min-width: 0; position: relative; -webkit-app-region: drag; app-region: drag; }`,
    `html[${ATTR_MODE}] #${BAR_ID}, html[${ATTR_MODE}] [data-testid="paseo-watch-dock-header"] { position: relative; -webkit-app-region: drag; app-region: drag; user-select: none; }`,
    `html[${ATTR_MODE}] [${ATTR_HEADER}="1"]::before, html[${ATTR_MODE}] [data-testid="paseo-watch-dock-header"]::before { content: ""; position: absolute; top: 0; left: 0; right: 0; height: 4px; -webkit-app-region: no-drag; app-region: no-drag; pointer-events: none; }`,
    `html[${ATTR_MODE}] [${ATTR_HEADER}="1"] button, html[${ATTR_MODE}] [${ATTR_HEADER}="1"] [role="button"], html[${ATTR_MODE}] [${ATTR_HEADER}="1"] [role="tablist"], html[${ATTR_MODE}] [${ATTR_HEADER}="1"] [role="tab"], html[${ATTR_MODE}] [${ATTR_HEADER}="1"] input, html[${ATTR_MODE}] [${ATTR_HEADER}="1"] a, html[${ATTR_MODE}] #${BAR_ID} button, html[${ATTR_MODE}] #${BAR_ID} [role="tablist"], html[${ATTR_MODE}] #${BAR_ID} [role="tab"], html[${ATTR_MODE}] #${BAR_ID} [role="button"], html[${ATTR_MODE}] [data-testid="paseo-watch-dock-header"] button, html[${ATTR_MODE}] [data-testid="paseo-watch-dock-header"] [role="button"], html[${ATTR_MODE}] [data-testid="paseo-watch-dock-header"] a, html[${ATTR_MODE}] [data-testid="paseo-watch-dock-header"] input, html[${ATTR_MODE}] [data-testid="paseo-watch-dock-actions"], html[${ATTR_MODE}] [data-testid="paseo-watch-dock-actions"] *, html[${ATTR_MODE}] [data-testid="desktop-window-controls"], html[${ATTR_MODE}] [data-testid="desktop-window-controls"] *, #${HOST_MENU_ID}, #${HOST_MENU_ID} * { -webkit-app-region: no-drag; app-region: no-drag; }`,
    `html[${ATTR_MODE}="bot"] [data-testid="workspace-pane-main"] p, html[${ATTR_MODE}="bot"] [data-testid="workspace-pane-main"] li, html[${ATTR_MODE}="bot"] [data-testid="workspace-pane-main"] code, html[${ATTR_MODE}="bot"] [data-testid="workspace-pane-main"] pre { overflow-wrap: anywhere; word-break: break-word; max-width: 100%; }`,
    `html[${ATTR_MODE}="bot"] [data-testid="workspace-pane-main"] pre { white-space: pre-wrap; overflow-x: auto; }`,
    `#${BAR_ID} { --pw-control-height: 26px; --pw-tab-height: 20px; --pw-host-width: 150px; }`,
    `@media (max-width: 639.98px) { #${BAR_ID} { --pw-control-height: 32px; --pw-tab-height: 26px; --pw-host-width: 108px; } }`,
    `#${BAR_ID} > button:first-child { width: var(--pw-control-height) !important; height: var(--pw-control-height) !important; color: var(--pw-muted); }`,
    `#${BAR_ID} [role="tablist"], #${BAR_ID} [aria-haspopup="menu"] { height: var(--pw-control-height) !important; background-color: var(--pw-surface); border-color: var(--pw-border); }`,
    `#${BAR_ID} [role="tab"] { height: var(--pw-tab-height) !important; line-height: var(--pw-tab-height) !important; background: transparent; color: var(--pw-muted); font-weight: 400; }`,
    `#${BAR_ID} [aria-selected="true"] { background: var(--pw-focus-bg) !important; color: var(--pw-fg); font-weight: 600; }`,
    `#${BAR_ID} [aria-haspopup="menu"] { display: flex !important; max-width: var(--pw-host-width) !important; color: var(--pw-fg); }`,
    `#${BAR_ID} [aria-haspopup="menu"][hidden] { display: none !important; }`,
    // Ensure WatchSidebarItem keeps room for its unread badge inside FanFrame's 3-column nav grid.
    `[data-ff-sidebar-nav-cell="true"] [data-ff-sidebar-nav-row="true"]:has([data-testid^="plugin-sidebar-item-watchtower-nav"]) [data-ff-sidebar-nav-btn="true"] { width: auto !important; flex: 1 1 0% !important; min-width: 0 !important; }`,
    // In wide layout (split expanded OR dock collapsed by user), hide top view-switcher tabs cleanly while preserving title + dock toggle + settings button; restore tabs automatically when narrow.
    `html[${ATTR_WIDE}="1"] #${BAR_ID} [role="tablist"] { display: none !important; }`,
    `#${BAR_ID} [data-testid="paseo-watch-split-title"] { flex: 1 1 0%; min-width: 0; font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }`,
    `#${BAR_ID} [data-testid="paseo-watch-dock-toggle"] { flex: 0 0 auto; min-width: var(--pw-control-height); height: var(--pw-control-height) !important; display: none; align-items: center; justify-content: center; gap: 4px; border-width: 1px; border-style: solid; padding: 0 6px; margin: 0; background-color: var(--pw-surface); border-color: var(--pw-border); color: var(--pw-muted); font-size: 11.5px; font-weight: 600; line-height: 1; white-space: nowrap; }`,
    `#${BAR_ID} [data-testid="paseo-watch-dock-toggle"]:hover { color: var(--pw-fg, inherit) !important; background-color: var(--pw-focus-bg, transparent) !important; }`,
    `#${BAR_ID} [data-testid="paseo-watch-dock-toggle"][data-collapsed="1"] { color: var(--pw-fg); border-color: var(--pw-border); }`,
    `#${BAR_ID} [data-testid="paseo-watch-dock-toggle"] [data-testid="paseo-watch-dock-toggle-badge"] { font-size: 11px; font-weight: 600; color: var(--pw-accent); }`,
    `#${BAR_ID} [data-testid="paseo-watch-dock-toggle"] [data-testid="paseo-watch-dock-toggle-badge"][hidden] { display: none !important; }`,
    `#${BAR_ID} [data-testid="paseo-watch-split-settings"] { flex: 0 0 auto; width: var(--pw-control-height); height: var(--pw-control-height); display: none; align-items: center; justify-content: center; border-width: 1px; border-style: solid; padding: 0; margin: 0; }`,
    `#${BAR_ID} [data-testid="paseo-watch-split-settings"]:hover { color: var(--pw-fg, inherit) !important; background-color: var(--pw-focus-bg, transparent) !important; }`,
    `#${BAR_ID} [data-testid="paseo-watch-split-title"] { color: var(--pw-fg); }`,
    `html[${ATTR_WIDE}="1"] #${BAR_ID} [data-testid="paseo-watch-split-title"] { display: block !important; }`,
    `html[${ATTR_WIDE}="1"] #${BAR_ID} [data-testid="paseo-watch-dock-toggle"]:not([hidden]) { display: flex !important; }`,
    `#${BAR_ID} [data-testid="paseo-watch-split-settings"] { width: var(--pw-control-height) !important; height: var(--pw-control-height) !important; background-color: var(--pw-surface); border-color: var(--pw-border); color: var(--pw-muted); }`,
    `html[${ATTR_WIDE}="1"] #${BAR_ID} [data-testid="paseo-watch-split-settings"]:not([hidden]) { display: flex !important; }`,
    `html[${ATTR_MODE}] [data-testid="paseo-watch-dock-header"] { padding-right: var(--pw-dock-padding-right, 12px) !important; }`,
    // Unify desktop (>=640px) left header (both ScreenHeader and narrowed CompactWorkspaceHeader) and right dock header
    // to Paseo's 36px desktop titlebar rail so top edges, bottom dividers and backgrounds align flush with zero floating gap.
    `@media (min-width: 640px) {`,
    `  html[${ATTR_MODE}] { --pw-desktop-header-height: 36px; }`,
    `  html[${ATTR_MODE}] [${ATTR_COMPACT_SHELL}="1"] { height: var(--pw-desktop-header-height, 36px) !important; min-height: var(--pw-desktop-header-height, 36px) !important; padding-top: 0 !important; padding-bottom: 0 !important; background-color: var(--pw-surface) !important; border-bottom: 1px solid var(--pw-border) !important; box-sizing: border-box !important; position: relative; -webkit-app-region: drag; app-region: drag; }`,
    `  html[${ATTR_MODE}] [${ATTR_COMPACT_ROOT}="1"] { height: var(--pw-desktop-header-height, 36px) !important; min-height: var(--pw-desktop-header-height, 36px) !important; padding: 0 !important; margin: 0 !important; background-color: var(--pw-surface) !important; border-bottom: 1px solid var(--pw-border) !important; box-sizing: border-box !important; }`,
    `  html[${ATTR_MODE}] [${ATTR_COMPACT_SHELL}="1"] > [${ATTR_COMPACT_ROOT}="1"] { height: 100% !important; min-height: 0 !important; border-bottom: none !important; background-color: transparent !important; }`,
    `  html[${ATTR_MODE}] [${ATTR_COMPACT_ROOT}="1"] > [${ATTR_HEADER}="1"] { height: 100% !important; min-height: 0 !important; padding-top: 0 !important; padding-bottom: 0 !important; padding-left: 12px !important; padding-right: 12px !important; border-bottom: none !important; background-color: transparent !important; box-sizing: border-box !important; }`,
    `  html[${ATTR_MODE}] [data-testid="composer-dock-header"] [${ATTR_HEADER}="1"] { height: var(--pw-desktop-header-height, 36px) !important; min-height: var(--pw-desktop-header-height, 36px) !important; border-bottom: 1px solid var(--pw-border) !important; box-sizing: border-box !important; }`,
    `  html[${ATTR_MODE}] [data-testid="paseo-watch-dock-header"] { height: var(--pw-desktop-header-height, 36px) !important; min-height: var(--pw-desktop-header-height, 36px) !important; box-sizing: border-box !important; }`,
    `}`,
    // On Duty Bot page: hide redundant desktop agent tab row without hiding CompactWorkspaceHeader on narrow windows, and hide right explorer pane unless split mode is active & hosting watch-queue-dock.
    `html[${ATTR_MODE}="bot"] [data-testid="workspace-pane-main"] > div:first-child > :not([data-testid="composer-dock-header"]):not(:has(#${BAR_ID})):not(:has([data-testid="menu-button"])):not(:has([data-testid="workspace-header-title"])) { display: none !important; }`,
    `html[${ATTR_MODE}="bot"]:not([${ATTR_SPLIT}="1"]) [data-testid="workspace-explorer-sidebar"],`,
    `html[${ATTR_MODE}="bot"]:not([${ATTR_SPLIT}="1"]) [data-testid="file-explorer-backdrop"],`,
    `html[${ATTR_MODE}="bot"]:not([${ATTR_SPLIT}="1"]) [id^="file-explorer-gesture-host-"],`,
    `html[${ATTR_MODE}="bot"][${ATTR_SPLIT}="1"] [id^="file-explorer-gesture-host-"]:not(:has([data-testid="paseo-watch-queue-dock"])),`,
    `html[${ATTR_MODE}="bot"][${ATTR_SPLIT}="1"] [data-testid="workspace-explorer-sidebar"]:not(:has([data-testid="paseo-watch-queue-dock"])),`,
    `html[${ATTR_MODE}="bot"][${ATTR_SPLIT}="1"] [data-testid="file-explorer-backdrop"] { display: none !important; }`,
    `html[${ATTR_MODE}="bot"][${ATTR_SPLIT}="1"] [data-testid="workspace-explorer-sidebar"]:has([data-testid="paseo-watch-queue-dock"]) > div:first-child:not(:has([data-testid="paseo-watch-queue-dock"])) { display: none !important; }`,
    `html[${ATTR_MODE}="bot"][${ATTR_SPLIT}="1"] [data-testid="workspace-pane-main"] { min-width: 420px !important; }`,
    `html[${ATTR_MODE}="bot"][${ATTR_SPLIT}="1"] [id^="file-explorer-gesture-host-"]:has([data-testid="paseo-watch-queue-dock"]) { min-width: clamp(400px, 38%, 520px) !important; max-width: 52% !important; }`,
  ].join("\n");
  (document.head ?? document.body)!.appendChild(styleEl);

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
  hostSwitchBtn.setAttribute("aria-expanded", "false");
  hostSwitchBtn.setAttribute("aria-label", "切换 Bot 主机");
  hostSwitchBtn.setAttribute("title", "切换观星 Bot 所在主机");
  Object.assign(hostSwitchBtn.style, {
    flex: "0 1 auto",
    minWidth: "0",
    maxWidth: "150px",
    height: "26px",
    padding: "0 7px",
    display: "none",
    alignItems: "center",
    justifyContent: "center",
    gap: "4px",
    borderWidth: "1px",
    borderStyle: "solid",
    outline: "none",
    margin: "0",
    fontSize: "11.5px",
    cursor: "pointer",
    whiteSpace: "nowrap",
  });
  const hostSwitchLabel = document.createElement("span");
  Object.assign(hostSwitchLabel.style, {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: "0",
  });
  const hostSwitchChevron = document.createElement("span");
  Object.assign(hostSwitchChevron.style, {
    flex: "0 0 auto",
    display: "inline-flex",
    alignItems: "center",
  });
  hostSwitchChevron.innerHTML =
    '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';
  hostSwitchBtn.appendChild(hostSwitchLabel);
  hostSwitchBtn.appendChild(hostSwitchChevron);

  const splitTitleEl = document.createElement("div");
  splitTitleEl.setAttribute("data-testid", "paseo-watch-split-title");
  splitTitleEl.textContent = "观星台";
  Object.assign(splitTitleEl.style, {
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

  group.appendChild(botBtn);
  group.appendChild(queueBtn);
  bar.appendChild(menuBtn);
  bar.appendChild(splitTitleEl);
  bar.appendChild(group);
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
  let taggedCompactRoot: DomElement | null = null;
  let taggedCompactShell: DomElement | null = null;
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

  const restoreHeaderSiblings = () => {
    removeAttrIfPresent(taggedHeaderRow, ATTR_HEADER);
    removeAttrIfPresent(taggedCompactRoot, ATTR_COMPACT_ROOT);
    removeAttrIfPresent(taggedCompactShell, ATTR_COMPACT_SHELL);
    taggedHeaderRow = null;
    taggedCompactRoot = null;
    taggedCompactShell = null;
  };

  const syncHeaderSiblings = (headerRow: DomElement | null) => {
    if (taggedHeaderRow && taggedHeaderRow !== headerRow) {
      restoreHeaderSiblings();
    }
    if (!headerRow) return;
    setAttrIfChanged(headerRow, ATTR_HEADER, "1");
    taggedHeaderRow = headerRow;

    const isInlineCompactHeader =
      !headerRow.closest?.('[data-testid="composer-dock-header"]') &&
      !headerRow.closest?.('[data-testid="floating-header"]');
    let nextRoot: DomElement | null = null;
    let nextShell: DomElement | null = null;
    if (isInlineCompactHeader) {
      const p1 = headerRow.parentElement;
      if (
        p1 &&
        p1 !== document.body &&
        p1 !== document.documentElement &&
        p1.getBoundingClientRect().height <= 120
      ) {
        nextRoot = p1;
        const p2 = p1.parentElement;
        if (
          p2 &&
          p2 !== document.body &&
          p2 !== document.documentElement &&
          p2.getBoundingClientRect().height <= 120
        ) {
          nextShell = p2;
        }
      }
    }
    if (taggedCompactRoot && taggedCompactRoot !== nextRoot) {
      removeAttrIfPresent(taggedCompactRoot, ATTR_COMPACT_ROOT);
    }
    if (taggedCompactShell && taggedCompactShell !== nextShell) {
      removeAttrIfPresent(taggedCompactShell, ATTR_COMPACT_SHELL);
    }
    if (nextRoot) setAttrIfChanged(nextRoot, ATTR_COMPACT_ROOT, "1");
    if (nextShell) setAttrIfChanged(nextShell, ATTR_COMPACT_SHELL, "1");
    taggedCompactRoot = nextRoot;
    taggedCompactShell = nextShell;
  };

  const closeHostMenu = () => {
    if (hostMenuEl) {
      hostMenuEl.remove();
      hostMenuEl = null;
    }
    setAttrIfChanged(hostSwitchBtn, "aria-expanded", "false");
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
        navigateWatchHostSurface(h.serverId, activeMode === "queue" ? "watch-queue" : "watchtower");
      });
      menu.appendChild(item);
    }
  };

  const openHostMenu = () => {
    closeHostMenu();
    if (!document.body) return;
    const hosts = collectAvailableHosts();
    if (hosts.length <= 1) return;

    const currentTheme = manager.theme;
    const rect = hostSwitchBtn.getBoundingClientRect();
    const vw = window.innerWidth || 1024;

    const menu = document.createElement("div");
    menu.id = HOST_MENU_ID;
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "切换 Bot 主机");
    const menuWidth = Math.min(232, Math.max(188, vw - 24));
    const rightOffset = Math.max(8, Math.round(vw - rect.right));
    const topOffset = Math.max(40, Math.round(rect.bottom + 4));
    Object.assign(menu.style, {
      position: "fixed",
      top: `${topOffset}px`,
      right: `${rightOffset}px`,
      width: `${menuWidth}px`,
      zIndex: "99990",
      backgroundColor: currentTheme.surface1,
      borderWidth: "1px",
      borderStyle: "solid",
      borderColor: currentTheme.border,
      boxShadow: "0 8px 24px rgba(0,0,0,0.32)",
      userSelect: "none",
    });

    lastMenuSignature = "";
    populateHostMenu(menu, hosts);
    document.body.appendChild(menu);
    hostMenuEl = menu;
    hostSwitchBtn.setAttribute("aria-expanded", "true");
  };

  const handleDocumentPointerDown = (ev: { target?: DomElement | null }) => {
    if (!hostMenuEl) return;
    const target = ev.target;
    if (target?.closest?.(`#${HOST_MENU_ID}`) || target === hostSwitchBtn || target?.closest?.('[aria-label="切换 Bot 主机"]')) {
      return;
    }
    closeHostMenu();
  };
  const handleWindowKeyDown = (ev: { key?: string }) => {
    if (ev.key === "Escape" && hostMenuEl) closeHostMenu();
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
    activeEntry.onSelectBot();
  };
  const handleQueueClick = () => {
    closeHostMenu();
    if (!activeEntry) return;
    activeEntry.onSelectQueue();
  };
  const handleHostSwitchClick = (ev: { stopPropagation?: () => void }) => {
    ev.stopPropagation?.();
    if (hostMenuEl) {
      closeHostMenu();
    } else {
      openHostMenu();
    }
  };
  const handleSettingsClick = () => {
    closeHostMenu();
    activeEntry?.onOpenSettings?.();
  };
  menuBtn.addEventListener("click", handleMenuClick);
  botBtn.addEventListener("click", handleBotClick);
  queueBtn.addEventListener("click", handleQueueClick);
  hostSwitchBtn.addEventListener("click", handleHostSwitchClick);
  dockToggleBtn.addEventListener("click", handleDockToggleClick);
  settingsBtn.addEventListener("click", handleSettingsClick);
  window.addEventListener("pointerdown", handleDocumentPointerDown);
  window.addEventListener("keydown", handleWindowKeyDown);

  const resolveActiveEntry = (pathname: string): { entry: HostTabRegistration; mode: "bot" | "queue" } | null => {
    const pathServerId = parsePathServerId(pathname);
    const onQueue = pathname.includes("/plugin/paseo-watch/surface/watch-queue");
    const onWatchtower = pathname.includes("/plugin/paseo-watch/surface/watchtower");

    // 1. Exact host match by serverId in URL (/h/<serverId>/...); never fall back to another host when URL specifies one.
    if (pathServerId) {
      for (const entry of entries.values()) {
        if (entry.serverId === pathServerId) {
          if (onQueue) return { entry, mode: "queue" };
          if (onWatchtower || (entry.botWorkspaceId && pathname.includes(`/workspace/${entry.botWorkspaceId}`))) {
            return { entry, mode: "bot" };
          }
          return null;
        }
      }
      return null;
    }

    // 2. Fallback: match by exact botWorkspaceId when URL has no /h/<serverId>/ segment
    for (const entry of entries.values()) {
      if (entry.botWorkspaceId && pathname.includes(`/workspace/${entry.botWorkspaceId}`)) {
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
  let observedControls: DomElement | null = null;
  let observedSplitContainer: DomElement | null = null;
  let observedDockHeader: DomElement | null = null;
  let lastNotifiedSplitKey = "";
  let lastRedirectedQueuePath = "";
  let lastDockEnsureAt = 0;

  const observeLayout = (
    row: DomElement | null,
    controls: DomElement | null,
    splitContainer: DomElement | null,
    dockHeader: DomElement | null,
  ) => {
    if (
      !resizeObserver ||
      (row === observedResizeHeader &&
        controls === observedControls &&
        splitContainer === observedSplitContainer &&
        dockHeader === observedDockHeader)
    ) {
      return;
    }
    resizeObserver.disconnect();
    if (document.documentElement) resizeObserver.observe(document.documentElement);
    if (row) resizeObserver.observe(row);
    if (controls) resizeObserver.observe(controls);
    if (splitContainer) resizeObserver.observe(splitContainer);
    if (dockHeader) resizeObserver.observe(dockHeader);
    observedResizeHeader = row;
    observedControls = controls;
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
    disposeWatchImageLightbox();
    closeHostMenu();
    observer?.disconnect();
    resizeObserver?.disconnect();
    observedResizeHeader = null;
    observedControls = null;
    observedSplitContainer = null;
    observedDockHeader = null;
    window.clearInterval(pollId);
    window.removeEventListener("popstate", onRouteOrResize);
    window.removeEventListener("resize", onRouteOrResize);
    window.removeEventListener("paseo-watch-nav", onRouteOrResize);
    window.removeEventListener("pointerdown", handleDocumentPointerDown);
    window.removeEventListener("keydown", handleWindowKeyDown);
    menuBtn.removeEventListener("click", handleMenuClick);
    botBtn.removeEventListener("click", handleBotClick);
    queueBtn.removeEventListener("click", handleQueueClick);
    hostSwitchBtn.removeEventListener("click", handleHostSwitchClick);
    dockToggleBtn.removeEventListener("click", handleDockToggleClick);
    settingsBtn.removeEventListener("click", handleSettingsClick);
    removeAttrIfPresent(document.documentElement, ATTR_MODE);
    removeAttrIfPresent(document.documentElement, ATTR_SPLIT);
    removeAttrIfPresent(document.documentElement, ATTR_WIDE);
    removeAttrIfPresent(document.documentElement, ATTR_DOCK_HIDDEN);
    const rootStyle = document.documentElement?.style;
    for (const name of ["surface", "focus-bg", "border", "fg", "muted", "accent", "dock-padding-right"]) {
      if (rootStyle?.getPropertyValue?.(`--pw-${name}`)) rootStyle.removeProperty?.(`--pw-${name}`);
    }
    restoreHeaderSiblings();
    mountedRow = null;
    bar.remove();
    for (const row of Array.from(document.querySelectorAll(`[${ATTR_HIDDEN_WS}]`))) row.removeAttribute(ATTR_HIDDEN_WS);
    styleEl.remove();
    publishMounted();
    if (window.__paseoWatchSharedTabs === manager) {
      delete window.__paseoWatchSharedTabs;
    }
  };

  const renderNow = () => {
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
        closeHostMenu();
        removeAttrIfPresent(rootEl, ATTR_MODE);
        removeAttrIfPresent(rootEl, ATTR_SPLIT);
        removeAttrIfPresent(rootEl, ATTR_WIDE);
        removeAttrIfPresent(rootEl, ATTR_DOCK_HIDDEN);
        restoreHeaderSiblings();
        mountedRow = null;
        observeLayout(null, null, null, null);
        if (bar.parentElement) {
          bar.remove();
        }
        return;
      }

      const { entry, mode } = matched;
      activeEntry = entry;
      activeMode = mode;
      const onBot = mode === "bot";
      const onQueue = mode === "queue";
      if (rootEl) setAttrIfChanged(rootEl, ATTR_MODE, mode);

      const headerRow =
        samePath &&
        !headerNeedsLookup &&
        mountedRow?.isConnected &&
        bar.parentElement === mountedRow &&
        isVisibleOnScreen(mountedRow)
          ? mountedRow
          : findVisibleHeaderRow(mode);
      headerNeedsLookup = false;
      mountedRow = headerRow;
      // Resolve window controls & visible dock header independently of headerRow so non-maximized
      // windows (e.g. when AdaptiveWorkspaceChrome switches to CompactWorkspaceHeader) never lose
      // right-edge clearance on paseo-watch-dock-header.
      const controls = visibleWindowControls();
      const splitInfo = measureSplitContainer();
      const hasDockMounted = document.querySelectorAll('[data-testid="paseo-watch-queue-dock"]').length > 0;

      const splitCapable =
        Boolean(entry.supportsSplit && entry.botWorkspaceId) &&
        splitInfo.width >= WATCH_SPLIT_MIN_WIDTH;
      const splitActive = splitCapable && !dockCollapsed;
      const dockHiddenInWide = splitCapable && dockCollapsed;
      activeSplit = splitActive;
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

      if (headerRow) {
        clearHeaderRecovery();
        if (bar.parentElement !== headerRow) {
          headerRow.appendChild(bar);
        }
        syncHeaderSiblings(headerRow);
        // ScreenHeader already pads its safe area. Only reserve uncovered pixels on our own flex item.
        const margin = `${calcDesktopWindowControlsClearance(headerRow, controls)}px`;
        if (bar.style.marginRight !== margin) bar.style.marginRight = margin;
      } else {
        restoreHeaderSiblings();
        if (bar.parentElement) {
          bar.remove();
        }
        // Mobile FloatingHeaderLayout can detach & remount CompactHeader while layout/opacity settles; retry boundedly until mounted.
        scheduleHeaderRecovery();
      }

      const liveDockHeader = findVisibleDockHeader();
      observeLayout(headerRow, controls, splitInfo.containerEl, liveDockHeader);
      if (rootEl) {
        const dockPadRight = liveDockHeader
          ? calcPaddingRightForControls(liveDockHeader, controls, 12)
          : 12;
        setCssVariableIfChanged(rootEl, "--pw-dock-padding-right", `${dockPadRight}px`);
      }

      const currentTheme = manager.theme;
      const hostName = entry.hostLabel?.trim() || "";
      const availableHosts = collectAvailableHosts();
      const multiHost = availableHosts.length > 1;

      if (rootEl && (!appliedTheme || !isSameWebTopTabsTheme(appliedTheme, currentTheme))) {
        setCssVariableIfChanged(rootEl, "--pw-surface", currentTheme.surface1);
        setCssVariableIfChanged(rootEl, "--pw-focus-bg", currentTheme.surface2);
        setCssVariableIfChanged(rootEl, "--pw-border", currentTheme.border);
        setCssVariableIfChanged(rootEl, "--pw-fg", currentTheme.foreground);
        setCssVariableIfChanged(rootEl, "--pw-muted", currentTheme.foregroundMuted);
        setCssVariableIfChanged(rootEl, "--pw-accent", currentTheme.accent);
        appliedTheme = { ...currentTheme };
      }
      const titleText = !multiHost && hostName ? `观星台 · ${hostName}` : "观星台";
      if (splitTitleEl.textContent !== titleText) splitTitleEl.textContent = titleText;
      if (entry.onOpenSettings) removeAttrIfPresent(settingsBtn, "hidden");
      else setAttrIfChanged(settingsBtn, "hidden", "");

      const botLabel = !multiHost && hostName ? `星台对话 · ${hostName}` : "星台对话";
      if (botBtn.textContent !== botLabel) botBtn.textContent = botLabel;
      setAttrIfChanged(botBtn, "title", hostName ? `星台对话（运行于主机 ${hostName}）` : "星台对话");
      setAttrIfChanged(botBtn, "aria-selected", onBot ? "true" : "false");

      const badgeText = entry.unreadCount > 99 ? "99+" : String(entry.unreadCount);
      const queueLabel = entry.unreadCount > 0 ? `待关注 ${badgeText}` : "待关注";
      if (queueBtn.textContent !== queueLabel) queueBtn.textContent = queueLabel;
      setAttrIfChanged(queueBtn, "aria-selected", onQueue ? "true" : "false");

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
        if (dockCollapsed && entry.unreadCount > 0) {
          removeAttrIfPresent(dockToggleBadge, "hidden");
          if (dockToggleBadge.textContent !== badgeText) dockToggleBadge.textContent = badgeText;
        } else {
          setAttrIfChanged(dockToggleBadge, "hidden", "");
          if (dockToggleBadge.textContent) dockToggleBadge.textContent = "";
        }
      } else {
        setAttrIfChanged(dockToggleBtn, "hidden", "");
      }

      if (multiHost) {
        removeAttrIfPresent(hostSwitchBtn, "hidden");
        const switchText = hostName || entry.serverId || `${availableHosts.length}主机`;
        if (hostSwitchLabel.textContent !== switchText) hostSwitchLabel.textContent = switchText;
        if (hostMenuEl) {
          populateHostMenu(hostMenuEl, availableHosts);
        }
      } else {
        setAttrIfChanged(hostSwitchBtn, "hidden", "");
        closeHostMenu();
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

  const scheduleRender = () => {
    if (disposedManager) return;
    if (!window.requestAnimationFrame) {
      renderNow();
      return;
    }
    if (scheduledRafId) return;
    scheduledRafId = window.requestAnimationFrame(() => {
      scheduledRafId = 0;
      renderNow();
    });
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
    headerNeedsLookup = true;
    scheduleRender();
  };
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
  const headerAnchors = '[data-testid="composer-dock-header"],[data-testid="floating-header"],[data-testid="plugin-surface-title"],[data-testid="workspace-header-title"],[data-testid="header-back-button"],[data-testid="menu-button"],[data-testid="desktop-window-controls"],[data-testid="left-sidebar-resize-handle"],[data-testid="workspace-pane-main"],[data-testid="paseo-watch-queue-dock"],[data-testid="paseo-watch-dock-header"]';
  const chromeAttrTargets = '[data-testid="desktop-window-controls"],[data-testid="desktop-sidebar"],[data-testid="left-sidebar-resize-handle"],[id^="agent-list-gesture-host-"],[data-testid="composer-dock-header"],[data-testid="floating-header"],[data-testid="workspace-explorer-sidebar"],[id^="file-explorer-gesture-host-"],[data-testid="paseo-watch-dock-header"]';
  const sidebarRows = '[data-testid^="sidebar-project-row-"],[data-testid^="sidebar-workspace-"],[data-testid^="sidebar-project-show-more-"]';
  const anchors = `${headerAnchors},${sidebarRows}`;
  const LEAF_CONTENT_TAGS = new Set(["SPAN", "P", "A", "CODE", "PRE", "LI", "SVG", "PATH", "IMG", "TEXTAREA", "INPUT", "BUTTON", "LABEL", "BR", "HR"]);
  const containsAnchor = (node: DomElement) => {
    if (!node || (typeof node.nodeType === "number" && node.nodeType !== 1)) return false;
    if (node.matches?.(anchors)) return true;
    if (node.tagName && LEAF_CONTENT_TAGS.has(node.tagName)) return false;
    return Boolean(node.querySelector?.(anchors));
  };

  let observer: { observe: (t: DomElement, o: { childList?: boolean; subtree?: boolean }) => void; disconnect: () => void } | null = null;
  if (window.MutationObserver && document.body) {
    observer = new window.MutationObserver((records?: DomMutationRecord[]) => {
      if (!styleEl.isConnected) {
        renderNow();
        return;
      }
      const path = window.location.pathname || "";
      if (path !== lastWatchedPath || ((mountedRow || activeEntry) && !bar.isConnected)) {
        headerNeedsLookup = true;
        renderNow();
        return;
      }
      let relevant = false;
      if (records) {
        for (let i = 0; i < records.length; i += 1) {
          const { target, type, attributeName, addedNodes, removedNodes } = records[i]!;
          if (!target || target.closest?.(`#${BAR_ID},#${HOST_MENU_ID}`)) continue;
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
              target === mountedRow ||
              target === observedSplitContainer ||
              target === observedDockHeader ||
              target.matches?.(chromeAttrTargets)
            ) {
              relevant = true;
              break;
            }
            // Only re-check bar visibility when a visibility/inert attribute changes on an ancestor,
            // or inline style hides an ancestor — never force getBoundingClientRect/querySelector on
            // routine class/style churn across workspace-pane-main or chat items!
            if (target.contains?.(bar)) {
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
      if (activeEntry && (!bar.isConnected || !mountedRow || !isVisibleOnScreen(mountedRow))) renderNow();
      else scheduleRender();
    });
    const options = { childList: true, subtree: true, attributes: true, attributeFilter: ["data-testid", "aria-label", "aria-hidden", "inert", "hidden", "style", "class"] };
    observer.observe(document.body, options);
    if (document.head) observer.observe(document.head, { childList: true });
  }
  // Modern web hosts already provide navigation events and structural observation.
  // Poll only as a fallback for older WebViews that cannot supply those signals.
  const pollId = observer && window.history ? 0 : window.setInterval(() => {
    const path = window.location.pathname || "";
    const matched = resolveActiveEntry(path);
    if (path !== lastWatchedPath || (!observer && Boolean(matched) !== bar.isConnected)) {
      scheduleRender();
    }
  }, 1200);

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
  onSelectBot: () => void;
  onSelectQueue: () => void;
  onOpenSettings?: () => void;
  onSplitModeChange?: (ctx: WebSplitModeContext) => void;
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
    knownHosts: [],
    supportsSplit: Boolean(options.supportsSplit ?? (options.onSplitModeChange || options.onOpenSettings)),
    onSelectBot: options.onSelectBot,
    onSelectQueue: options.onSelectQueue,
    onOpenSettings: options.onOpenSettings,
    onSplitModeChange: options.onSplitModeChange,
  };
  initialManager.entries.set(key, entry);
  initialManager.render();

  return {
    update(patch) {
      const live = window.__paseoWatchSharedTabs ?? initialManager;
      let changed = false;
      for (const field of ["serverId", "hostLabel", "botWorkspaceId", "unreadCount"] as const) {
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
