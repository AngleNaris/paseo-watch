import { Linking, Platform } from "react-native";
import type {
  ActiveWatchAlertRef,
  HostWatchCounts,
  WatchCounts,
  WatchEventItem,
} from "../shared/contracts";

// Minimal DOM declarations so this plugin typechecks cleanly without the DOM lib.
interface DomStyle {
  [key: string]: string;
}
interface DomElement {
  id: string;
  textContent: string | null;
  innerHTML?: string;
  style: DomStyle;
  parentElement: DomElement | null;
  children?: DomNodeList;
  scrollTop?: number;
  scrollHeight?: number;
  clientHeight?: number;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  appendChild(child: DomElement): DomElement;
  remove(): void;
  click?(): void;
  blur?(): void;
  closest?(selector: string): DomElement | null;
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
}
interface DomWindow {
  open(url: string, target: string, features: string): unknown;
  location: { pathname: string; href: string };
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
    paddingRight?: string;
    overflowY?: string;
    overflow?: string;
  };
  addEventListener(event: string, listener: (ev: any) => void, options?: any): void;
  removeEventListener(event: string, listener: (ev: any) => void, options?: any): void;
  setInterval(fn: () => void, ms: number): number;
  clearInterval(id: number): void;
  __paseoWatchSharedTabs?: SharedWebTopTabsManager;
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

interface HostTabRegistration {
  key: string;
  serverId: string | null;
  hostLabel: string | null;
  botWorkspaceId: string | null;
  unreadCount: number;
  knownHosts: WebTopTabsKnownHost[];
  onSelectBot: () => void;
  onSelectQueue: () => void;
}

interface SharedWebTopTabsManager {
  readonly version: number;
  entries: Map<string, HostTabRegistration>;
  theme: WebTopTabsTheme;
  isMounted(): boolean;
  render(): void;
  unregister(key: string): void;
  dispose(): void;
}

const BAR_ID = "paseo-watch-web-top-tabs";
const STYLE_ID = "paseo-watch-web-top-tabs-style";
const HOST_MENU_ID = "paseo-watch-host-dropdown";
const SHARED_MANAGER_VERSION = 6;
let lastTheme: WebTopTabsTheme = {
  surface0: "#121518",
  surface1: "#181C20",
  surface2: "#252B33",
  border: "#2E353F",
  foreground: "#EDF0F5",
  foregroundMuted: "#949EAE",
  accent: "#916DB0",
};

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

export function triggerWebDownload(url: string, fileName: string): void {
  if (Platform.OS !== "web" || typeof document === "undefined" || !document.body) return;
  try {
    const a = document.createElement("a");
    a.setAttribute("href", url);
    a.setAttribute("download", fileName || "download");
    a.setAttribute("rel", "noopener noreferrer");
    a.style.display = "none";
    document.body.appendChild(a);
    a.click?.();
    a.remove();
  } catch {
    void openExternal(url);
  }
}

const LIGHTBOX_ID = "paseo-watch-image-lightbox";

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

  const makeToolBtn = (label: string, svgPath: string, onClick: () => void) => {
    const btn = document.createElement("button");
    btn.setAttribute("type", "button");
    btn.setAttribute("aria-label", label);
    btn.setAttribute("title", label);
    Object.assign(btn.style, {
      width: btnPx,
      height: btnPx,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      border: `1px solid ${colors.border}`,
      backgroundColor: colors.surface2,
      color: colors.foreground,
      cursor: "pointer",
      outline: "none",
      padding: "0",
    });
    btn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${svgPath}</svg>`;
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
    makeToolBtn("保存图片", '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>', () => triggerWebDownload(options.url, options.title || "image.png")),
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

export function mountWatchWebMedia(
  hostNode: unknown,
  options: {
    kind: "image" | "video" | "audio" | "pdf";
    url: string;
    title: string;
    borderColor: string;
    bgColor: string;
    textColor: string;
    onOpenLightbox?: () => void;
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

  let mediaEl: DomElement;
  if (options.kind === "image") {
    const img = document.createElement("img");
    img.setAttribute("src", options.url);
    img.setAttribute("alt", options.title);
    img.setAttribute("loading", "lazy");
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
      maxHeight: "360px",
      backgroundColor: "#000000",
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
      padding: "8px",
      boxSizing: "border-box",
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
    backgroundColor: options.bgColor,
  });
  container.appendChild(mediaEl);
  return () => mediaEl.remove();
}

const ATTR_MODE = "data-paseo-watch-mode";
const ATTR_HEADER = "data-paseo-watch-header";
const ATTR_EXPLORER_COL = "data-paseo-watch-explorer-col";
const ATTR_HIDDEN_WS = "data-paseo-watch-hidden-ws";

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
  // Walk up to the full-width flex-row header bar (handles both Desktop ScreenHeader and Mobile CompactHeader).
  let cur: DomElement | null = anchor.parentElement;
  let best: DomElement | null = null;
  for (let depth = 0; depth < 7 && cur; depth += 1) {
    if (isVisibleOnScreen(cur)) {
      const cs = window.getComputedStyle(cur);
      const rect = cur.getBoundingClientRect();
      if (
        (cs.display === "flex" || cs.display === "inline-flex") &&
        cs.flexDirection === "row" &&
        rect.height >= 24 &&
        rect.height <= 96 &&
        rect.width >= vw * 0.55
      ) {
        best = cur;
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
    if (!shell || !isVisibleOnScreen(shell)) continue;
    const row = findRowInsideHeaderShell(shell);
    if (row) return row;
  }

  // 2. Mobile CompactHeader (no composer-dock-header!):
  //    - On watch-queue/watchtower: CompactHeader renders [island(back), titleGroup(plugin-surface-title), island(actions)] inside S.row.
  //    - On workspace: CompactHeader renders [island(menu-button), titleGroup, island(actions)] inside S.row.
  const titles = document.querySelectorAll('[data-testid="plugin-surface-title"]');
  if (mode === "queue") {
    for (let i = titles.length - 1; i >= 0; i -= 1) {
      const titleEl = titles[i];
      if (!titleEl) continue;
      const row = findHeaderRowFromAnchor(titleEl, vw);
      if (row) return row;
    }
  }

  const menus = document.querySelectorAll('[data-testid="menu-button"]');
  for (let i = menus.length - 1; i >= 0; i -= 1) {
    const menuEl = menus[i];
    if (!menuEl) continue;
    const row = findHeaderRowFromAnchor(menuEl, vw);
    if (row) return row;
  }

  if (mode === "bot") {
    for (let i = titles.length - 1; i >= 0; i -= 1) {
      const titleEl = titles[i];
      if (!titleEl) continue;
      const row = findHeaderRowFromAnchor(titleEl, vw);
      if (row) return row;
    }
  }
  return null;
}

function findVisibleExplorerColumn(): DomElement | null {
  const nodes = document.querySelectorAll('[data-testid="workspace-explorer-sidebar"]');
  for (let i = 0; i < nodes.length; i += 1) {
    const candidate = nodes[i];
    if (!candidate) continue;
    // Walk up past workspace-explorer-sidebar (which CSS may already hide) to its split column.
    let cur: DomElement | null = candidate.parentElement;
    for (let depth = 0; depth < 8 && cur; depth += 1) {
      const parent: DomElement | null = cur.parentElement;
      if (!parent) break;
      const pStyle = window.getComputedStyle(parent);
      const rect = cur.getBoundingClientRect();
      if (pStyle.flexDirection === "row" && rect.width > 0 && rect.width <= 640) {
        return cur;
      }
      cur = parent;
    }
  }
  return null;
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

function setStyleIfChanged(el: DomElement, prop: string, value: string): void {
  if (el.style[prop] === value) return;
  el.style[prop] = value;
}

function hideBotWorkspacesFromSidebar(botWorkspaceIds: Set<string>): void {
  // Hide dedicated Duty Bot workspace rows and their "paseo-watch-bot" project headers in Paseo's left sidebar.
  const projectRows = document.querySelectorAll('[data-testid^="sidebar-project-row-"]');
  for (let i = 0; i < projectRows.length; i += 1) {
    const row = projectRows[i];
    if (!row) continue;
    const text = row.textContent || "";
    if (!text.includes("paseo-watch-bot")) continue;
    setAttrIfChanged(row, ATTR_HIDDEN_WS, "1");

    // Check enclosing section wrapper (e.g. StatusByProjectSidebarView or 1-child button wrapper in SidebarWorkspaceList).
    const parent = row.parentElement as (DomElement & {
      getAttribute?: (n: string) => string | null;
      querySelectorAll?: (s: string) => DomNodeList;
      nextElementSibling?: DomElement | null;
    }) | null;
    const parentTestId = parent?.getAttribute?.("data-testid") || "";
    const parentIsSingleProjectSection =
      Boolean(parent) &&
      !parentTestId &&
      (parent?.querySelectorAll?.('[data-testid^="sidebar-project-row-"]').length ?? 0) === 1;

    const anchorForSiblings = parentIsSingleProjectSection ? parent! : row;
    if (parentIsSingleProjectSection && parent && !parent.querySelectorAll?.('[data-testid="sidebar-project-list"]').length) {
      // If parent only wraps this single bot project (and optionally its workspace list), hide the whole section to avoid blank margins.
      const kidsCount = parent.children?.length ?? 0;
      const hasWsListInside = Boolean(parent.querySelectorAll?.('[data-testid^="sidebar-workspace-list-"],[data-testid^="sidebar-workspace-row-"]').length);
      if (kidsCount === 1 || hasWsListInside) {
        setAttrIfChanged(parent, ATTR_HIDDEN_WS, "1");
      }
    }

    let sib = (anchorForSiblings as unknown as { nextElementSibling?: DomElement | null }).nextElementSibling ?? null;
    while (sib) {
      const sibAny = sib as unknown as {
        getAttribute?: (n: string) => string | null;
        querySelector?: (s: string) => DomElement | null;
        nextElementSibling?: DomElement | null;
      };
      const sibId = sibAny.getAttribute?.("data-testid") || "";
      const isBotWsList = sibId.startsWith("sidebar-workspace-list-") && sibId.includes("paseo-watch-bot");
      const isDirectWsRow = sibId.startsWith("sidebar-workspace-row-");
      const isWsWrapper =
        !sibId.startsWith("sidebar-project-row-") &&
        Boolean(sibAny.querySelector?.('[data-testid^="sidebar-workspace-row-"]')) &&
        !sibAny.querySelector?.('[data-testid^="sidebar-project-row-"]');
      if (isBotWsList || isDirectWsRow || isWsWrapper) {
        setAttrIfChanged(sib, ATTR_HIDDEN_WS, "1");
        sib = sibAny.nextElementSibling ?? null;
      } else {
        break;
      }
    }
  }
  if (botWorkspaceIds.size === 0) return;
  const wsRows = document.querySelectorAll('[data-testid^="sidebar-workspace-row-"]');
  for (let i = 0; i < wsRows.length; i += 1) {
    const row = wsRows[i];
    if (!row) continue;
    const testId = (row as unknown as { getAttribute?: (n: string) => string | null }).getAttribute?.("data-testid") || "";
    for (const wsId of botWorkspaceIds) {
      if (wsId && testId.includes(wsId)) {
        setAttrIfChanged(row, ATTR_HIDDEN_WS, "1");
        break;
      }
    }
  }
}

function calcDesktopWindowControlsClearance(headerRow: DomElement): number {
  const ctrls = document.querySelectorAll('[data-testid="desktop-window-controls"]');
  let ctrlRect: { left: number; right: number; top: number; bottom: number; width: number; height: number } | null = null;
  for (let i = 0; i < ctrls.length; i += 1) {
    const c = ctrls[i];
    if (c && isVisibleOnScreen(c)) {
      ctrlRect = c.getBoundingClientRect();
      break;
    }
  }
  if (!ctrlRect) return 0;
  const headerRect = headerRow.getBoundingClientRect();
  const overlapsVert = ctrlRect.bottom > headerRect.top + 1 && ctrlRect.top < headerRect.bottom - 1;
  const overlapsHoriz = ctrlRect.left < headerRect.right - 1;
  if (!overlapsVert || !overlapsHoriz) return 0;
  const currentPadRight = Number.parseFloat(window.getComputedStyle(headerRow).paddingRight || "0") || 0;
  const desiredRightSpace = Math.max(0, Math.ceil(headerRect.right - ctrlRect.left) + 10);
  return Math.max(0, desiredRightSpace - Math.ceil(currentPadRight));
}

function getOrCreateSharedManager(): SharedWebTopTabsManager {
  const existing = window.__paseoWatchSharedTabs;
  if (existing && existing.version === SHARED_MANAGER_VERSION) {
    return existing;
  }
  if (existing) {
    // Cleanly tear down older manager version (listeners, observer, interval, DOM) before upgrading.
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
    // Prevent native plugin title or untagged composer-dock header children from flashing during route transitions.
    `html[${ATTR_MODE}] [data-testid="plugin-surface-title"] { display: none !important; }`,
    `html[${ATTR_MODE}] [data-testid="composer-dock-header"]:not(:has(#${BAR_ID})) > * { opacity: 0 !important; }`,
    // Ensure WatchSidebarItem keeps room for its unread badge inside FanFrame's 3-column nav grid.
    `[data-ff-sidebar-nav-cell="true"] [data-ff-sidebar-nav-row="true"]:has([data-testid^="plugin-sidebar-item-watchtower-nav"]) [data-ff-sidebar-nav-btn="true"] { width: auto !important; flex: 1 1 0% !important; min-width: 0 !important; }`,
    // On Duty Bot page, hide redundant Paseo workspace chrome (agent tab row & right explorer pane) so only native chat remains.
    `html[${ATTR_MODE}="bot"] [data-testid="workspace-pane-main"] > div:first-child > :not([data-testid="composer-dock-header"]) { display: none !important; }`,
    `html[${ATTR_MODE}="bot"] [data-testid="workspace-explorer-sidebar"],`,
    `html[${ATTR_MODE}="bot"] [data-testid="file-explorer-backdrop"],`,
    `html[${ATTR_MODE}="bot"] [${ATTR_EXPLORER_COL}="1"] { display: none !important; }`,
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
    width: "28px",
    height: "28px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "transparent",
    padding: "0",
  });
  menuBtn.innerHTML =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>';

  const group = document.createElement("div");
  group.setAttribute("role", "tablist");
  group.setAttribute("aria-label", "观星台视图");
  Object.assign(group.style, {
    flex: "1 1 0%",
    minWidth: "0",
    display: "flex",
    alignItems: "center",
    padding: "2px",
    gap: "2px",
    borderWidth: "1px",
    borderStyle: "solid",
    height: "28px",
  });

  const botBtn = document.createElement("button");
  botBtn.setAttribute("type", "button");
  botBtn.setAttribute("role", "tab");
  botBtn.setAttribute("aria-label", "切换到星台对话");
  botBtn.textContent = "星台对话";
  Object.assign(botBtn.style, {
    flex: "1 1 0%",
    minWidth: "0",
    height: "22px",
    padding: "0 8px",
    fontSize: "12px",
    lineHeight: "22px",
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
    height: "22px",
    padding: "0 8px",
    fontSize: "12px",
    lineHeight: "22px",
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
    maxWidth: "130px",
    height: "26px",
    padding: "0 7px",
    display: "none",
    alignItems: "center",
    justifyContent: "center",
    gap: "4px",
    borderWidth: "1px",
    borderStyle: "solid",
    fontSize: "11.5px",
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
    '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
  hostSwitchBtn.appendChild(hostSwitchLabel);
  hostSwitchBtn.appendChild(hostSwitchChevron);

  group.appendChild(botBtn);
  group.appendChild(queueBtn);
  bar.appendChild(menuBtn);
  bar.appendChild(group);
  bar.appendChild(hostSwitchBtn);

  const entries = new Map<string, HostTabRegistration>();
  let activeEntry: HostTabRegistration | null = null;
  let activeMode: "bot" | "queue" | null = null;
  let taggedHeaderRow: DomElement | null = null;
  let taggedExplorerCol: DomElement | null = null;
  let hostMenuEl: DomElement | null = null;
  let isRendering = false;

  const closeHostMenu = () => {
    if (hostMenuEl) {
      hostMenuEl.remove();
      hostMenuEl = null;
    }
    hostSwitchBtn.setAttribute("aria-expanded", "false");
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
      check.textContent = isCurrent ? "✓" : "";
      Object.assign(check.style, {
        width: "12px",
        flex: "0 0 12px",
        color: currentTheme.accent,
        fontWeight: "700",
        fontSize: "11.5px",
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

  const clearTaggedElements = () => {
    taggedHeaderRow?.removeAttribute(ATTR_HEADER);
    taggedHeaderRow = null;
    taggedExplorerCol?.removeAttribute(ATTR_EXPLORER_COL);
    taggedExplorerCol = null;
  };

  const handleMenuClick = () => {
    closeHostMenu();
    const inHeader = (taggedHeaderRow as unknown as { querySelector?: (s: string) => DomElement | null } | null)
      ?.querySelector?.('[data-testid="menu-button"]');
    if (inHeader?.click) {
      inHeader.click();
      return;
    }
    const allMenus = document.querySelectorAll('[data-testid="menu-button"]');
    for (let i = allMenus.length - 1; i >= 0; i -= 1) {
      const m = allMenus[i];
      if (m && m !== menuBtn && m.click) {
        m.click();
        return;
      }
    }
    const fallbackBtn = (taggedHeaderRow as unknown as { querySelector?: (s: string) => DomElement | null } | null)
      ?.querySelector?.('button:not(#paseo-watch-web-top-tabs button), [role="button"]');
    if (fallbackBtn && fallbackBtn !== menuBtn && fallbackBtn.click) {
      fallbackBtn.click();
    }
  };

  const handleBotClick = () => {
    closeHostMenu();
    if (!activeEntry) return;
    document.documentElement?.setAttribute(ATTR_MODE, "bot");
    activeEntry.onSelectBot();
  };
  const handleQueueClick = () => {
    closeHostMenu();
    if (!activeEntry) return;
    document.documentElement?.setAttribute(ATTR_MODE, "queue");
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
  menuBtn.addEventListener("click", handleMenuClick);
  botBtn.addEventListener("click", handleBotClick);
  queueBtn.addEventListener("click", handleQueueClick);
  hostSwitchBtn.addEventListener("click", handleHostSwitchClick);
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
  let lastWatchedPath = "";
  let resizeObserver: { observe: (t: DomElement) => void; disconnect: () => void } | null = null;
  let observedResizeHeader: DomElement | null = null;

  const disposeManager = () => {
    if (disposedManager) return;
    disposedManager = true;
    if (scheduledRafId && window.cancelAnimationFrame) {
      window.cancelAnimationFrame(scheduledRafId);
      scheduledRafId = 0;
    }
    closeHostMenu();
    observer?.disconnect();
    resizeObserver?.disconnect();
    observedResizeHeader = null;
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
    document.documentElement?.removeAttribute(ATTR_MODE);
    clearTaggedElements();
    bar.remove();
    styleEl.remove();
    if (window.__paseoWatchSharedTabs === manager) {
      delete window.__paseoWatchSharedTabs;
    }
  };

  const renderNow = () => {
    if (isRendering || disposedManager) return;
    isRendering = true;
    try {
      const rootEl = document.documentElement;
      const wsIds = new Set<string>();
      for (const entry of entries.values()) {
        if (entry.botWorkspaceId) wsIds.add(entry.botWorkspaceId);
      }
      hideBotWorkspacesFromSidebar(wsIds);

      const path = window.location.pathname || "";
      lastWatchedPath = path;
      const matched = resolveActiveEntry(path);
      if (!matched) {
        activeEntry = null;
        activeMode = null;
        closeHostMenu();
        rootEl?.removeAttribute(ATTR_MODE);
        clearTaggedElements();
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
        findVisibleHeaderRow(mode) ??
        (taggedHeaderRow && isVisibleOnScreen(taggedHeaderRow) ? taggedHeaderRow : null);
      if (headerRow) {
        if (taggedHeaderRow && taggedHeaderRow !== headerRow) {
          taggedHeaderRow.removeAttribute(ATTR_HEADER);
        }
        setAttrIfChanged(headerRow, ATTR_HEADER, "1");
        taggedHeaderRow = headerRow;
        if (bar.parentElement !== headerRow) {
          headerRow.appendChild(bar);
        }
        if (resizeObserver && observedResizeHeader !== headerRow) {
          resizeObserver.disconnect();
          resizeObserver.observe(headerRow);
          if (document.documentElement) resizeObserver.observe(document.documentElement);
          observedResizeHeader = headerRow;
        }
      }

      let explorerJustHidden = false;
      if (mode === "bot") {
        const expCol = findVisibleExplorerColumn();
        if (expCol && expCol !== taggedExplorerCol) {
          taggedExplorerCol?.removeAttribute(ATTR_EXPLORER_COL);
          setAttrIfChanged(expCol, ATTR_EXPLORER_COL, "1");
          taggedExplorerCol = expCol;
          explorerJustHidden = true;
        }
      } else if (taggedExplorerCol) {
        taggedExplorerCol.removeAttribute(ATTR_EXPLORER_COL);
        taggedExplorerCol = null;
      }

      const clearancePx = headerRow ? calcDesktopWindowControlsClearance(headerRow) : 0;
      setStyleIfChanged(bar, "marginRight", clearancePx > 0 ? `${clearancePx}px` : "0px");
      if (explorerJustHidden) {
        scheduleRender();
      }

      const vw = window.innerWidth || 1024;
      const isNarrow = vw < 640;
      const currentTheme = manager.theme;
      const hostName = entry.hostLabel?.trim() || "";
      const availableHosts = collectAvailableHosts();
      const multiHost = availableHosts.length > 1;

      setStyleIfChanged(bar, "--pw-fg", currentTheme.foreground);
      setStyleIfChanged(bar, "--pw-focus-bg", currentTheme.surface2);
      setStyleIfChanged(bar, "--pw-accent", currentTheme.accent);

      const btnSize = isNarrow ? "32px" : "26px";
      setStyleIfChanged(menuBtn, "width", btnSize);
      setStyleIfChanged(menuBtn, "height", btnSize);
      setStyleIfChanged(menuBtn, "color", currentTheme.foregroundMuted);

      setStyleIfChanged(group, "height", btnSize);
      setStyleIfChanged(group, "backgroundColor", currentTheme.surface1);
      setStyleIfChanged(group, "borderColor", currentTheme.border);

      const btnHeight = isNarrow ? "26px" : "20px";
      const botLabel = !multiHost && hostName ? `星台对话 · ${hostName}` : "星台对话";
      if (botBtn.textContent !== botLabel) botBtn.textContent = botLabel;
      setAttrIfChanged(botBtn, "title", hostName ? `星台对话（运行于主机 ${hostName}）` : "星台对话");
      setStyleIfChanged(botBtn, "flex", "1 1 0%");
      setStyleIfChanged(botBtn, "height", btnHeight);
      setStyleIfChanged(botBtn, "lineHeight", btnHeight);
      setStyleIfChanged(botBtn, "fontSize", "12px");
      setAttrIfChanged(botBtn, "aria-selected", onBot ? "true" : "false");
      setStyleIfChanged(botBtn, "backgroundColor", onBot ? currentTheme.surface2 : "transparent");
      setStyleIfChanged(botBtn, "color", onBot ? currentTheme.foreground : currentTheme.foregroundMuted);
      setStyleIfChanged(botBtn, "fontWeight", onBot ? "600" : "400");

      const badgeText = entry.unreadCount > 99 ? "99+" : String(entry.unreadCount);
      const queueLabel = entry.unreadCount > 0 ? `待关注 ${badgeText}` : "待关注";
      if (queueBtn.textContent !== queueLabel) queueBtn.textContent = queueLabel;
      setStyleIfChanged(queueBtn, "flex", "1 1 0%");
      setStyleIfChanged(queueBtn, "height", btnHeight);
      setStyleIfChanged(queueBtn, "lineHeight", btnHeight);
      setStyleIfChanged(queueBtn, "fontSize", "12px");
      setAttrIfChanged(queueBtn, "aria-selected", onQueue ? "true" : "false");
      setStyleIfChanged(queueBtn, "backgroundColor", onQueue ? currentTheme.surface2 : "transparent");
      setStyleIfChanged(queueBtn, "color", onQueue ? currentTheme.foreground : currentTheme.foregroundMuted);
      setStyleIfChanged(queueBtn, "fontWeight", onQueue ? "600" : "400");

      if (multiHost) {
        setStyleIfChanged(hostSwitchBtn, "display", "flex");
        setStyleIfChanged(hostSwitchBtn, "height", btnSize);
        setStyleIfChanged(hostSwitchBtn, "maxWidth", isNarrow ? "108px" : "150px");
        setStyleIfChanged(hostSwitchBtn, "backgroundColor", currentTheme.surface1);
        setStyleIfChanged(hostSwitchBtn, "borderColor", currentTheme.border);
        setStyleIfChanged(hostSwitchBtn, "color", currentTheme.foreground);
        const switchText = hostName || entry.serverId || `${availableHosts.length}主机`;
        if (hostSwitchLabel.textContent !== switchText) hostSwitchLabel.textContent = switchText;
        if (hostMenuEl) {
          populateHostMenu(hostMenuEl, availableHosts);
        }
      } else {
        setStyleIfChanged(hostSwitchBtn, "display", "none");
        closeHostMenu();
      }
    } finally {
      isRendering = false;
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
    entries,
    theme: lastTheme,
    isMounted() {
      return !disposedManager && Boolean(bar.parentElement && activeEntry);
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

  const onRouteOrResize = () => scheduleRender();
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
    resizeObserver = new window.ResizeObserver(() => {
      scheduleRender();
    });
    if (document.documentElement) {
      resizeObserver.observe(document.documentElement);
    }
  }

  // Coalesce DOM mutations and ignore our own bar/menu subtrees to prevent observer feedback storms.
  let observer: { observe: (t: DomElement, o: { childList?: boolean; subtree?: boolean }) => void; disconnect: () => void } | null = null;
  if (window.MutationObserver && document.body) {
    observer = new window.MutationObserver((records?: DomMutationRecord[]) => {
      if (records && records.length > 0) {
        let relevant = false;
        for (let i = 0; i < records.length; i += 1) {
          const target = records[i]?.target;
          if (!target) {
            relevant = true;
            break;
          }
          const inOwnUi = target.id === BAR_ID || target.id === HOST_MENU_ID || target.id === STYLE_ID || Boolean(target.closest?.(`#${BAR_ID},#${HOST_MENU_ID}`));
          if (!inOwnUi) {
            relevant = true;
            break;
          }
        }
        if (!relevant) return;
      }
      // Attach synchronously if bar fell out while actively viewing a watch route, otherwise coalesce via rAF.
      const matched = resolveActiveEntry(window.location.pathname || "");
      if (matched && !bar.parentElement) {
        renderNow();
      } else {
        scheduleRender();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }
  const pollId = window.setInterval(() => {
    const path = window.location.pathname || "";
    const matched = resolveActiveEntry(path);
    if (path !== lastWatchedPath || (Boolean(matched) && !bar.parentElement) || (!matched && Boolean(bar.parentElement))) {
      scheduleRender();
    }
  }, 1200);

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
  onSelectBot: () => void;
  onSelectQueue: () => void;
}): WebTopTabsController {
  if (Platform.OS !== "web" || typeof document === "undefined" || !document.body) {
    return { update() {}, destroy() {} };
  }

  const manager = getOrCreateSharedManager();
  const key = options.serverId || `host-${Math.random().toString(36).slice(2, 10)}`;
  const entry: HostTabRegistration = {
    key,
    serverId: options.serverId ?? null,
    hostLabel: options.hostLabel ?? null,
    botWorkspaceId: null,
    unreadCount: 0,
    knownHosts: [],
    onSelectBot: options.onSelectBot,
    onSelectQueue: options.onSelectQueue,
  };
  manager.entries.set(key, entry);
  manager.render();

  return {
    update(patch) {
      if (patch.serverId !== undefined) entry.serverId = patch.serverId;
      if (patch.hostLabel !== undefined) entry.hostLabel = patch.hostLabel;
      if (patch.botWorkspaceId !== undefined) entry.botWorkspaceId = patch.botWorkspaceId;
      if (patch.unreadCount !== undefined) entry.unreadCount = patch.unreadCount;
      if (patch.knownHosts !== undefined) entry.knownHosts = patch.knownHosts;
      if (patch.theme) manager.theme = patch.theme;
      manager.render();
    },
    destroy() {
      manager.unregister(key);
    },
  };
}
