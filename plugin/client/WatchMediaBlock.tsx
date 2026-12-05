import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Image, Modal as RNModal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { readMediaRpc } from "../shared/contracts";
import {
  base64ToWebBlobUrl,
  mountWatchWebMedia,
  openExternal,
  openWatchImageLightbox,
  revokeWebBlobUrl,
  triggerWebDownload,
} from "./web";

export type WatchMediaKind = "image" | "video" | "audio" | "pdf";

export type WatchRichSegment =
  | { kind: "markdown"; text: string }
  | {
      kind: "media";
      src: string;
      title?: string;
      mediaKind: WatchMediaKind;
      isLocal: boolean;
    };

const RICH_BLOCK_RE =
  /```(?:fanframe|dsh)-media[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*|!\[([^\]]*)\]\(([^)\r\n]+)\)/gi;

export function inferMediaKind(rawPath: string): WatchMediaKind | null {
  const trimmed = rawPath.trim();
  if (/^data:image\//i.test(trimmed)) return "image";
  if (/^data:video\//i.test(trimmed)) return "video";
  if (/^data:audio\//i.test(trimmed)) return "audio";
  if (/^data:application\/pdf/i.test(trimmed)) return "pdf";
  const clean = trimmed.split(/[?#]/)[0] ?? "";
  const dot = clean.lastIndexOf(".");
  if (dot < 0) return null;
  const ext = clean.slice(dot).toLowerCase();
  if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg", ".avif"].includes(ext)) {
    return "image";
  }
  if ([".mp4", ".webm", ".mov", ".m4v"].includes(ext)) return "video";
  if ([".mp3", ".wav", ".ogg", ".m4a", ".flac"].includes(ext)) return "audio";
  if (ext === ".pdf") return "pdf";
  return null;
}

function isRemoteOrDataUrl(src: string): boolean {
  return /^(?:https?:|data:|blob:)/i.test(src.trim());
}

function isLocalPath(src: string): boolean {
  const s = src.trim();
  return /^file:\/\//i.test(s) || /^[a-zA-Z]:[\\/]/.test(s) || s.startsWith("/");
}

function cleanMarkdownImageTarget(rawTarget: string): string {
  const trimmed = rawTarget.trim();
  if (trimmed.startsWith("<") && trimmed.endsWith(">")) {
    return trimmed.slice(1, -1).trim();
  }
  // Strip optional markdown title: `url "title"`
  const titleMatch = trimmed.match(/^(\S+)\s+["'][\s\S]*["']$/);
  return titleMatch?.[1] ?? trimmed;
}

function shortFileName(raw: string): string {
  const clean = raw.trim().split(/[?#]/)[0] ?? raw;
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? clean;
}

export function parseWatchRichContent(text: string): {
  segments: WatchRichSegment[];
  hasMedia: boolean;
} {
  if (!text) return { segments: [], hasMedia: false };
  RICH_BLOCK_RE.lastIndex = 0;
  const segments: WatchRichSegment[] = [];
  let cursor = 0;
  let hasMedia = false;
  let match: RegExpExecArray | null;

  while ((match = RICH_BLOCK_RE.exec(text)) !== null) {
    const full = match[0] ?? "";
    const mediaBlockBody = match[1];
    const imgAlt = match[2];
    const imgRawTarget = match[3];
    let parsedMedia: WatchRichSegment | null = null;

    if (typeof mediaBlockBody === "string") {
      try {
        const json = JSON.parse(mediaBlockBody.trim()) as { path?: unknown; title?: unknown };
        if (typeof json.path === "string" && json.path.trim()) {
          const src = json.path.trim();
          const mediaKind = inferMediaKind(src) ?? "image";
          const title =
            typeof json.title === "string" && json.title.trim()
              ? json.title.trim()
              : shortFileName(src);
          parsedMedia = {
            kind: "media",
            src,
            title,
            mediaKind,
            isLocal: !isRemoteOrDataUrl(src),
          };
        }
      } catch {
        // Keep malformed block as plain markdown.
      }
    } else if (typeof imgRawTarget === "string") {
      const src = cleanMarkdownImageTarget(imgRawTarget);
      if (src && (isRemoteOrDataUrl(src) || isLocalPath(src))) {
        const mediaKind = inferMediaKind(src) ?? "image";
        parsedMedia = {
          kind: "media",
          src,
          title: imgAlt?.trim() || shortFileName(src),
          mediaKind,
          isLocal: !isRemoteOrDataUrl(src),
        };
      }
    }

    if (!parsedMedia) continue;

    const before = text.slice(cursor, match.index).trim();
    if (before) {
      segments.push({ kind: "markdown", text: before });
    }
    segments.push(parsedMedia);
    hasMedia = true;
    cursor = match.index + full.length;
  }

  const tail = text.slice(cursor).trim();
  if (tail) {
    segments.push({ kind: "markdown", text: tail });
  }
  if (segments.length === 0 && text.trim()) {
    segments.push({ kind: "markdown", text: text.trim() });
  }
  return { segments, hasMedia };
}

/**
 * Produces a concise tail preview for collapsed event cards so the user immediately sees
 * the final conclusion / question at the bottom of the reply.
 */
export function buildTailPreview(text: string, maxChars = 190): {
  preview: string;
  truncated: boolean;
} {
  if (!text.trim()) return { preview: "", truncated: false };
  const normalized = text
    .replace(/```(?:fanframe|dsh)-media[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*/gi, (_m, body: string) => {
      try {
        const parsed = JSON.parse(body.trim()) as { path?: unknown; title?: unknown };
        const label =
          typeof parsed.title === "string" && parsed.title.trim()
            ? parsed.title.trim()
            : typeof parsed.path === "string"
              ? shortFileName(parsed.path)
              : "媒体";
        return `[媒体：${label}]`;
      } catch {
        return "[媒体]";
      }
    })
    .replace(/!\[([^\]]*)\]\([^)\r\n]+\)/g, (_m, alt: string) =>
      alt.trim() ? `[图片：${alt.trim()}]` : "[图片]",
    )
    .replace(/```[a-zA-Z0-9_-]*\r?\n?/g, "")
    .replace(/\r/g, "");

  const lines = normalized
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) return { preview: "", truncated: false };

  const picked: string[] = [];
  let charTotal = 0;
  let truncated = false;

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!;
    if (picked.length >= 3) {
      truncated = true;
      break;
    }
    if (charTotal + line.length > maxChars && picked.length > 0) {
      truncated = true;
      break;
    }
    picked.unshift(line);
    charTotal += line.length;
  }

  let joined = picked.join("\n");
  if (joined.length > maxChars) {
    joined = joined.slice(joined.length - maxChars).trimStart();
    truncated = true;
  }

  return {
    preview: truncated ? `… ${joined}` : joined,
    truncated,
  };
}

function InlineWatchMedia({
  src,
  title,
  mediaKind,
  isLocal,
  serverId,
  agentId,
  eventId,
  theme,
}: {
  src: string;
  title?: string;
  mediaKind: WatchMediaKind;
  isLocal: boolean;
  serverId?: string | null;
  agentId?: string;
  eventId?: string;
  theme: PluginTheme;
}) {
  const readMedia = useRpc(readMediaRpc);
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(isLocal ? null : src);
  const [resolvedKind, setResolvedKind] = useState<WatchMediaKind>(mediaKind);
  const [resolvedName, setResolvedName] = useState<string>(title || shortFileName(src));
  const [loading, setLoading] = useState<boolean>(isLocal);
  const [error, setError] = useState<string | null>(null);
  const [nativeLightboxOpen, setNativeLightboxOpen] = useState(false);
  const webHostRef = useRef<unknown>(null);

  // Never load unverified remote http(s) URLs inside an inline PDF iframe (mirrors FanFrame blob-only PDF).
  const safeInlinePdf = resolvedKind === "pdf" && Boolean(resolvedUrl && resolvedUrl.startsWith("blob:"));

  const openLightbox = () => {
    if (!resolvedUrl) return;
    if (Platform.OS === "web") {
      openWatchImageLightbox({
        url: resolvedUrl,
        title: resolvedName,
        theme: theme.colors,
      });
    } else {
      setNativeLightboxOpen(true);
    }
  };

  useEffect(() => {
    if (!isLocal) {
      setResolvedUrl(src);
      setResolvedKind(mediaKind);
      setResolvedName(title || shortFileName(src));
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    let createdBlobUrl: string | null = null;
    setLoading(true);
    setError(null);
    setResolvedUrl(null);

    void readMedia({
      path: src,
      serverId: serverId ?? null,
      ...(agentId ? { agentId } : {}),
      ...(eventId ? { eventId } : {}),
    })
      .then((res) => {
        if (cancelled) return;
        if (!res.ok || !res.dataBase64 || !res.mime) {
          setError(res.error ?? "无法加载本地媒体");
          setLoading(false);
          return;
        }
        const nextKind = res.kind ?? mediaKind;
        setResolvedKind(nextKind);
        if (res.name && !title) setResolvedName(res.name);
        if (Platform.OS === "web") {
          createdBlobUrl = base64ToWebBlobUrl(res.dataBase64, res.mime);
          if (createdBlobUrl) {
            setResolvedUrl(createdBlobUrl);
          } else {
            setResolvedUrl(`data:${res.mime};base64,${res.dataBase64}`);
          }
        } else {
          setResolvedUrl(`data:${res.mime};base64,${res.dataBase64}`);
        }
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "读取媒体失败");
        setLoading(false);
      });

    return () => {
      cancelled = true;
      if (createdBlobUrl) {
        revokeWebBlobUrl(createdBlobUrl);
      }
    };
  }, [agentId, eventId, isLocal, mediaKind, readMedia, serverId, src, title]);

  useEffect(() => {
    if (Platform.OS !== "web" || !resolvedUrl) return;
    if (resolvedKind === "pdf" && !safeInlinePdf) return;
    return mountWatchWebMedia(webHostRef.current, {
      kind: resolvedKind,
      url: resolvedUrl,
      title: resolvedName,
      borderColor: theme.colors.border,
      bgColor: theme.colors.surface0,
      textColor: theme.colors.foreground,
      onOpenLightbox: resolvedKind === "image" ? openLightbox : undefined,
    });
  }, [resolvedKind, resolvedName, resolvedUrl, safeInlinePdf, theme.colors.border, theme.colors.foreground, theme.colors.surface0]);

  return (
    <View
      style={[
        styles.mediaCard,
        {
          backgroundColor: theme.colors.surface0,
          borderColor: theme.colors.border,
        },
      ]}
    >
      <View style={[styles.mediaHeader, { borderBottomColor: theme.colors.border }]}>
        <Icon
          name={
            resolvedKind === "video"
              ? "Film"
              : resolvedKind === "audio"
                ? "Volume2"
                : resolvedKind === "pdf"
                  ? "FileText"
                  : "Image"
          }
          size={13}
          color={theme.colors.foregroundMuted}
        />
        <Text
          style={[styles.mediaTitle, { color: theme.colors.foregroundMuted }]}
          numberOfLines={1}
        >
          {resolvedName}
        </Text>
        {resolvedUrl ? (
          <View style={styles.mediaActions}>
            {resolvedKind === "image" ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="放大查看图片"
                onPress={openLightbox}
                style={styles.mediaOpenBtn}
              >
                <Icon name="Maximize2" size={12} color={theme.colors.foregroundMuted} />
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="下载媒体文件"
              onPress={() => {
                if (Platform.OS === "web") {
                  triggerWebDownload(resolvedUrl, resolvedName);
                } else {
                  void openExternal(resolvedUrl);
                }
              }}
              style={styles.mediaOpenBtn}
            >
              <Icon name="Download" size={12} color={theme.colors.foregroundMuted} />
            </Pressable>
          </View>
        ) : null}
      </View>

      {loading ? (
        <View style={[styles.mediaStatus, mediaKind === "image" ? styles.mediaStatusImage : null]}>
          <ActivityIndicator size="small" color={theme.colors.accent} />
          <Text style={[styles.mediaStatusText, { color: theme.colors.foregroundMuted }]}>
            正在加载媒体…
          </Text>
        </View>
      ) : error ? (
        <View style={styles.mediaStatus}>
          <Icon name="AlertCircle" size={14} color={theme.colors.statusWarning} />
          <Text style={[styles.mediaStatusText, { color: theme.colors.foregroundMuted }]}>
            {error}
          </Text>
        </View>
      ) : resolvedUrl ? (
        resolvedKind === "pdf" && !safeInlinePdf ? (
          <View style={styles.mediaStatus}>
            <Icon name="FileText" size={14} color={theme.colors.foregroundMuted} />
            <Text style={[styles.mediaStatusText, { color: theme.colors.foregroundMuted }]}>
              外部 PDF 为避免内嵌网页风险，请点右上角下载或在新窗口打开
            </Text>
          </View>
        ) : Platform.OS === "web" ? (
          <View ref={webHostRef as never} style={styles.webMediaHost} />
        ) : resolvedKind === "image" ? (
          <>
            <Pressable accessibilityRole="button" accessibilityLabel="放大查看图片" onPress={openLightbox}>
              <Image
                source={{ uri: resolvedUrl }}
                resizeMode="contain"
                style={styles.nativeImage}
              />
            </Pressable>
            <RNModal
              transparent
              animationType="fade"
              visible={nativeLightboxOpen}
              onRequestClose={() => setNativeLightboxOpen(false)}
            >
              <Pressable
                style={styles.nativeLightboxBackdrop}
                onPress={() => setNativeLightboxOpen(false)}
              >
                <Image
                  source={{ uri: resolvedUrl }}
                  resizeMode="contain"
                  style={styles.nativeLightboxImg}
                />
              </Pressable>
            </RNModal>
          </>
        ) : (
          <View style={styles.mediaStatus}>
            <Text style={[styles.mediaStatusText, { color: theme.colors.foregroundMuted }]}>
              请点击右上角下载或打开 {resolvedName}
            </Text>
          </View>
        )
      ) : null}
    </View>
  );
}

export function WatchRichContent({
  content,
  serverId,
  agentId,
  eventId,
  theme,
}: {
  content: string;
  serverId?: string | null;
  agentId?: string;
  eventId?: string;
  theme: PluginTheme;
}) {
  const { segments } = useMemo(() => parseWatchRichContent(content), [content]);

  return (
    <View style={styles.richRoot}>
      {segments.map((seg, idx) =>
        seg.kind === "markdown" ? (
          <Markdown key={`md-${idx}`}>{seg.text}</Markdown>
        ) : (
          <InlineWatchMedia
            key={`media-${idx}-${seg.src}`}
            src={seg.src}
            title={seg.title}
            mediaKind={seg.mediaKind}
            isLocal={seg.isLocal}
            serverId={serverId}
            agentId={agentId}
            eventId={eventId}
            theme={theme}
          />
        ),
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  richRoot: {
    gap: 10,
  },
  mediaCard: {
    borderWidth: 1,
    overflow: "hidden",
  },
  mediaHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  mediaTitle: {
    fontSize: 12,
    flex: 1,
    minWidth: 0,
  },
  mediaActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  mediaOpenBtn: {
    padding: 2,
  },
  nativeLightboxBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.92)",
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
  },
  nativeLightboxImg: {
    width: "100%",
    height: "85%",
  },
  mediaStatus: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 12,
  },
  mediaStatusImage: {
    minHeight: 140,
    justifyContent: "center",
  },
  mediaStatusText: {
    fontSize: 12,
    flex: 1,
  },
  webMediaHost: {
    width: "100%",
  },
  nativeImage: {
    width: "100%",
    height: 240,
  },
});
