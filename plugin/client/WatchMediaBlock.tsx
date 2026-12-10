import { registerRichFence, type FenceProps } from "./rich-fence";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type PluginClientContext } from "@getpaseo/plugin/client";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  Image,
  Modal as RNModal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import { fetchMediaRpc, inspectMediaRpc, readMediaChunkRpc, cancelMediaRpc } from "../shared/media";
import { deadline, retryRead } from "../shared/network";
import {
  createWebMediaUrl,
  decodeMediaText,
  formatWatchMediaError,
  mountWatchWebMedia,
  openExternal,
  openWatchImageLightbox,
  revokeWebBlobUrl,
  triggerWebDownload,
} from "./web";

import { parseForwardedMarkdownImages, parseWatchRichContent, type WatchMediaKind } from "../shared/richContent";
export { parseWatchRichContent, buildTailPreview, inferMediaKind } from "../shared/richContent";
export type { WatchMediaKind, WatchRichSegment } from "../shared/richContent";

const NO_OUTLINE_WEB =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0, boxShadow: "none" } as unknown as ViewStyle)
    : undefined;

function shortFileName(raw: string) { return raw.split(/[\\/]/).pop() || raw; }

function getMediaKindLabel(kind: WatchMediaKind): string {
  switch (kind) {
    case "image":
      return "图片";
    case "video":
      return "视频";
    case "audio":
      return "音频";
    case "pdf":
      return "PDF";
    case "text":
      return "文本";
    case "file":
      return "文件";
  }
}

function getMediaKindIcon(kind: WatchMediaKind): string {
  switch (kind) {
    case "video":
      return "Film";
    case "audio":
      return "Volume2";
    case "pdf":
    case "text":
    case "file":
      return "FileText";
    case "image":
      return "Image";
  }
}

function MediaIconAction({
  icon,
  label,
  onPress,
  theme,
}: {
  icon: string;
  label: string;
  onPress: () => void;
  theme: PluginTheme;
}) {
  const [active, setActive] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      onHoverIn={() => setActive(true)}
      onHoverOut={() => setActive(false)}
      onFocus={() => setActive(true)}
      onBlur={() => setActive(false)}
      style={({ pressed }) => [
        styles.mediaOpenBtn,
        NO_OUTLINE_WEB,
        {
          borderColor: active ? theme.colors.border : "transparent",
          backgroundColor: active ? theme.colors.surface1 : "transparent",
          opacity: pressed ? 0.72 : 1,
        },
      ]}
    >
      <Icon
        name={icon}
        size={13}
        color={active ? theme.colors.foreground : theme.colors.foregroundMuted}
      />
    </Pressable>
  );
}

function MediaHeaderDownloadButton({
  onPress,
  theme,
}: {
  onPress: () => void;
  theme: PluginTheme;
}) {
  const [active, setActive] = useState(false);
  return (
    <Pressable
      testID="paseo-watch-media-download"
      accessibilityRole="button"
      accessibilityLabel="下载媒体文件"
      onPress={onPress}
      onHoverIn={() => setActive(true)}
      onHoverOut={() => setActive(false)}
      onFocus={() => setActive(true)}
      onBlur={() => setActive(false)}
      style={({ pressed }) => [
        styles.mediaDownloadBtn,
        NO_OUTLINE_WEB,
        {
          borderColor: active ? theme.colors.accent : theme.colors.border,
          backgroundColor: active ? theme.colors.surface1 : "transparent",
          opacity: pressed ? 0.72 : 1,
        },
      ]}
    >
      <Icon
        name="Download"
        size={12}
        color={active ? theme.colors.accent : theme.colors.foregroundMuted}
      />
      <Text
        style={[
          styles.mediaDownloadText,
          { color: active ? theme.colors.foreground : theme.colors.foregroundMuted },
        ]}
        numberOfLines={1}
      >
        下载
      </Text>
    </Pressable>
  );
}

function MediaInlineButton({
  icon,
  label,
  accessibilityLabel,
  onPress,
  theme,
}: {
  icon: string;
  label: string;
  accessibilityLabel: string;
  onPress: () => void;
  theme: PluginTheme;
}) {
  const [active, setActive] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      onHoverIn={() => setActive(true)}
      onHoverOut={() => setActive(false)}
      onFocus={() => setActive(true)}
      onBlur={() => setActive(false)}
      style={({ pressed }) => [
        styles.inlineActionBtn,
        NO_OUTLINE_WEB,
        {
          backgroundColor: active ? theme.colors.surface2 : theme.colors.surface1,
          borderColor: active ? theme.colors.accent : theme.colors.border,
          opacity: pressed ? 0.78 : 1,
        },
      ]}
    >
      <Icon
        name={icon}
        size={12}
        color={active ? theme.colors.accent : theme.colors.foregroundMuted}
      />
      <Text
        style={[
          styles.inlineActionText,
          { color: active ? theme.colors.foreground : theme.colors.foreground },
        ]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function getDeferredMediaHint(kind: WatchMediaKind): string {
  switch (kind) {
    case "video":
      return "视频文件 · 点击加载内联预览或下载";
    case "audio":
      return "音频文件 · 点击加载内联播放或下载";
    case "pdf":
      return "PDF 文档 · 点击加载内联预览或下载";
    case "text":
      return "文本文件 · 点击加载内容预览或下载";
    case "file":
      return "附件文件 · 不支持内联预览，可点击下载到本地";
    case "image":
      return "图片文件 · 点击加载内联预览或下载";
  }
}

type InlineWatchMediaProps = {
  requireConsent?: boolean;
  deferNonImage?: boolean;
  src: string;
  title?: string;
  mediaKind: WatchMediaKind;
  isLocal: boolean;
  serverId?: string | null;
  agentId?: string;
  eventId?: string;
  theme: PluginTheme;
};
type MediaRpc = {
  inspectMedia: ReturnType<typeof useRpc<typeof inspectMediaRpc.input, typeof inspectMediaRpc.output>>;
  fetchMedia: ReturnType<typeof useRpc<typeof fetchMediaRpc.input, typeof fetchMediaRpc.output>>;
  readChunk: ReturnType<typeof useRpc<typeof readMediaChunkRpc.input, typeof readMediaChunkRpc.output>>;
  cancelMedia: ReturnType<typeof useRpc<typeof cancelMediaRpc.input, typeof cancelMediaRpc.output>>;
};

function InlineWatchMedia(props: InlineWatchMediaProps) {
  const inspectMedia = useRpc(inspectMediaRpc);
  const fetchMedia = useRpc(fetchMediaRpc);
  const readChunk = useRpc(readMediaChunkRpc);
  const cancelMedia = useRpc(cancelMediaRpc);
  return <BoundWatchMedia {...props} mediaRpc={{ inspectMedia, fetchMedia, readChunk, cancelMedia }} />;
}

export function registerWatchMediaFence(client: PluginClientContext, getHostId: () => string | null) {
  const mediaRpc: MediaRpc = {
    inspectMedia: input => client.rpc(inspectMediaRpc, input),
    fetchMedia: input => client.rpc(fetchMediaRpc, input),
    readChunk: input => client.rpc(readMediaChunkRpc, input),
    cancelMedia: input => client.rpc(cancelMediaRpc, input),
  };
  function MediaFence({ source, agentId, theme }: FenceProps) {
    const seg = parseWatchRichContent(source).segments[0];
    if (seg?.kind !== "media") return <Markdown>{source}</Markdown>;
    return <BoundWatchMedia src={seg.src} title={seg.title} mediaKind={seg.mediaKind} isLocal={seg.isLocal}
      serverId={seg.serverId} agentId={agentId} theme={theme} mediaRpc={mediaRpc} />;
  }
  return registerRichFence("watch-media", async hostId => {
    const ownHost = getHostId() ?? (await deadline(client.paseo.hosts.list(), 3_000)).self.serverId;
    return ownHost === hostId ? MediaFence : null;
  });
}

function BoundWatchMedia({
  src,
  title,
  mediaKind,
  isLocal,
  serverId,
  agentId,
  eventId,
  theme,
  requireConsent = false,
  deferNonImage = false,
  mediaRpc,
}: InlineWatchMediaProps & { mediaRpc: MediaRpc }) {
  const { inspectMedia, fetchMedia, readChunk, cancelMedia } = mediaRpc;
  const deferredByKind = Boolean(!requireConsent && deferNonImage && isLocal && mediaKind !== "image");
  const needsExplicitLoad = requireConsent || deferredByKind;
  const [consented, setConsented] = useState(!needsExplicitLoad);
  const [progress, setProgress] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [textPreview, setTextPreview] = useState<string>();
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(isLocal ? null : src);
  const [resolvedKind, setResolvedKind] = useState<WatchMediaKind>(mediaKind);
  const [resolvedName, setResolvedName] = useState<string>(title || shortFileName(src));
  const [loading, setLoading] = useState<boolean>(isLocal && !needsExplicitLoad);
  const [error, setError] = useState<string | null>(null);
  const [nativeLightboxOpen, setNativeLightboxOpen] = useState(false);
  const webHostRef = useRef<unknown>(null);
  const downloadOnReadyRef = useRef(false);

  // Never load unverified remote http(s) URLs inside an inline PDF iframe (mirrors FanFrame blob-only PDF).
  const safeInlinePdf = resolvedKind === "pdf" && Boolean(resolvedUrl && resolvedUrl.startsWith("blob:"));

  const handleDownload = (url = resolvedUrl, name = resolvedName) => {
    if (!url) return;
    if (Platform.OS === "web") {
      triggerWebDownload(url, name);
    } else {
      void openExternal(url);
    }
  };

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
    if (!consented) return;
    if (!isLocal) {
      const nextName = title || shortFileName(src);
      setResolvedUrl(src);
      setResolvedKind(mediaKind);
      setResolvedName(nextName);
      setLoading(false);
      setError(null);
      if (downloadOnReadyRef.current) {
        downloadOnReadyRef.current = false;
        handleDownload(src, nextName);
      }
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const transferId = `media-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let createdBlobUrl: string | null = null;
    setLoading(true);
    setError(null);
    setResolvedUrl(null);
    setTextPreview(undefined);

    const target = { path: src, transferId, serverId: serverId ?? null, ...(agentId ? { agentId } : {}), ...(eventId ? { eventId } : {}) };
    setProgress(0);
    void (async () => {
      const info = serverId ? await fetchMedia(target) : await retryRead(() => inspectMedia(target), controller.signal);
      if (cancelled) return;
      const readTarget = serverId ? { path: info.path, transferId } : target;
      if (info.size > 128 * 1024 * 1024) throw Error("文件超过预览上限");
      const parts: Uint8Array[] = [];
      for (let offset = 0; offset < info.size; offset += 512 * 1024) {
        if (cancelled) return;
        const length = Math.min(512 * 1024, info.size - offset);
        const bytes = await retryRead(() => readChunk({ ...readTarget, offset, length, version: info.version }), controller.signal);
        if (bytes.length !== length) throw Error("媒体分片不完整，请重试");
        parts.push(bytes);
        if (!cancelled) setProgress(Math.round((offset + bytes.length) / info.size * 100));
      }
      if (cancelled) return;
      setResolvedKind(info.kind);
      if (!title) setResolvedName(info.title);
      if (info.kind === "text") {
        const buffer = new Uint8Array(Math.min(info.size, 64 * 1024));
        let offset = 0;
        for (const part of parts) { const count = Math.min(part.length, buffer.length - offset); buffer.set(part.subarray(0, count), offset); offset += count; if (offset >= buffer.length) break; }
        // Decode as plain text in the web bridge, never interpret HTML/Markdown from files.
        setTextPreview(decodeMediaText(buffer) + (info.size > buffer.length ? "\n… 预览截取前 64 KiB，请下载完整文件" : ""));
      }
      if (Platform.OS === "web") {
        createdBlobUrl = createWebMediaUrl(parts, info.mime);
        if (!createdBlobUrl) throw Error("此客户端不支持媒体 Blob，请使用 Paseo Web 客户端");
        setResolvedUrl(createdBlobUrl);
        if (downloadOnReadyRef.current) {
          downloadOnReadyRef.current = false;
          triggerWebDownload(createdBlobUrl, title || info.title);
        }
      } else {
        downloadOnReadyRef.current = false;
        setError("请在 Paseo 桌面、Web 或观星台 Android WebView 中预览此文件");
      }
      setLoading(false);
    })()
      .catch((err) => {
        if (cancelled) return;
        downloadOnReadyRef.current = false;
        setError(formatWatchMediaError(err));
        setLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
      void cancelMedia({ transferId }).catch(() => {});
      if (createdBlobUrl) {
        revokeWebBlobUrl(createdBlobUrl);
      }
    };
  }, [agentId, eventId, isLocal, mediaKind, inspectMedia, fetchMedia, readChunk, cancelMedia, serverId, src, title, consented, attempt]);

  useEffect(() => {
    if (Platform.OS !== "web" || !resolvedUrl || !consented) return;
    if (resolvedKind === "file" || (resolvedKind === "pdf" && !safeInlinePdf)) return;
    return mountWatchWebMedia(webHostRef.current, {
      kind: resolvedKind,
      url: resolvedUrl,
      title: resolvedName,
      borderColor: theme.colors.border,
      bgColor: theme.colors.surface0,
      textColor: theme.colors.foreground,
      text: textPreview,
      onOpenLightbox: resolvedKind === "image" ? openLightbox : undefined,
    });
  }, [resolvedKind, resolvedName, resolvedUrl, safeInlinePdf, textPreview, consented, theme.colors.border, theme.colors.foreground, theme.colors.surface0]);

  const kindIcon = getMediaKindIcon(resolvedKind);
  const kindLabel = getMediaKindLabel(resolvedKind);
  const clampedProgress = Math.max(0, Math.min(100, progress));

  return (
    <View
      testID="paseo-watch-media-card"
      style={[
        styles.mediaCard,
        {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
        },
      ]}
    >
      <View
        style={[
          styles.mediaHeader,
          {
            backgroundColor: theme.colors.surface2,
            borderBottomColor: theme.colors.border,
          },
        ]}
      >
        <View style={styles.mediaHeaderMain}>
          <Icon name={kindIcon} size={13} color={theme.colors.foregroundMuted} />
          <Text
            style={[styles.mediaTitle, { color: theme.colors.foreground }]}
            numberOfLines={1}
          >
            {resolvedName}
          </Text>
        </View>
        <View style={styles.mediaHeaderRight}>
          <Text
            style={[styles.mediaKindTag, { color: theme.colors.foregroundMuted }]}
            numberOfLines={1}
          >
            {kindLabel}
          </Text>
          {consented && resolvedUrl ? (
            <View style={styles.mediaActions}>
              {resolvedKind === "image" ? (
                <MediaIconAction
                  icon="Maximize2"
                  label="放大查看图片"
                  onPress={openLightbox}
                  theme={theme}
                />
              ) : null}
              <MediaHeaderDownloadButton
                onPress={() => handleDownload()}
                theme={theme}
              />
            </View>
          ) : null}
        </View>
      </View>

      {!consented ? (
        <View
          style={[
            styles.mediaConsentBar,
            { backgroundColor: theme.colors.surface0 },
          ]}
        >
          <Text
            style={[styles.mediaStatusText, { color: theme.colors.foregroundMuted }]}
            numberOfLines={2}
          >
            {deferredByKind ? getDeferredMediaHint(resolvedKind) : "转发内容中的媒体默认不自动拉取"}
          </Text>
          <View style={styles.mediaConsentActions}>
            {!deferredByKind || resolvedKind !== "file" ? (
              <MediaInlineButton
                icon={kindIcon}
                label={deferredByKind ? "加载预览" : "加载此媒体文件"}
                accessibilityLabel={deferredByKind ? "加载媒体预览" : "加载此媒体文件"}
                onPress={() => setConsented(true)}
                theme={theme}
              />
            ) : null}
            <MediaInlineButton
              icon="Download"
              label={deferredByKind && resolvedKind === "file" ? "下载文件" : "下载"}
              accessibilityLabel="加载并下载媒体文件"
              onPress={() => {
                downloadOnReadyRef.current = true;
                setConsented(true);
              }}
              theme={theme}
            />
          </View>
        </View>
      ) : loading ? (
        <View
          style={[
            styles.mediaLoadingBox,
            mediaKind === "image" ? styles.mediaStatusImage : null,
            { backgroundColor: theme.colors.surface0 },
          ]}
        >
          <View style={styles.mediaLoadingTop}>
            <Icon name={kindIcon} size={13} color={theme.colors.foregroundMuted} />
            <Text style={[styles.mediaLoadingText, { color: theme.colors.foregroundMuted }]}>
              {`正在加载媒体… ${clampedProgress}%`}
            </Text>
          </View>
          <View
            style={[
              styles.progressTrack,
              { backgroundColor: theme.colors.surface2 },
            ]}
          >
            <View
              style={[
                styles.progressFill,
                {
                  backgroundColor: theme.colors.accent,
                  width: `${clampedProgress}%` as `${number}%`,
                },
              ]}
            />
          </View>
        </View>
      ) : error ? (
        <View
          style={[
            styles.mediaStatus,
            { backgroundColor: theme.colors.surface0 },
          ]}
        >
          <Icon name="AlertCircle" size={14} color={theme.colors.statusWarning} />
          <Text style={[styles.mediaStatusText, { color: theme.colors.foregroundMuted }]}>
            {error}
          </Text>
          <MediaInlineButton
            icon="RotateCcw"
            label="重试"
            accessibilityLabel="重试加载媒体"
            onPress={() => setAttempt((n) => n + 1)}
            theme={theme}
          />
        </View>
      ) : resolvedUrl ? (
        resolvedKind === "file" ? (
          <View
            style={[
              styles.mediaStatus,
              { backgroundColor: theme.colors.surface0 },
            ]}
          >
            <Icon name="FileText" size={14} color={theme.colors.foregroundMuted} />
            <Text style={[styles.mediaStatusText, { color: theme.colors.foregroundMuted }]}>
              {resolvedName} 支持直接下载到本地保存
            </Text>
            <MediaInlineButton
              icon="Download"
              label="下载文件"
              accessibilityLabel="下载此文件"
              onPress={() => handleDownload()}
              theme={theme}
            />
          </View>
        ) : resolvedKind === "pdf" && !safeInlinePdf ? (
          <View
            style={[
              styles.mediaStatus,
              { backgroundColor: theme.colors.surface0 },
            ]}
          >
            <Icon name="FileText" size={14} color={theme.colors.foregroundMuted} />
            <Text style={[styles.mediaStatusText, { color: theme.colors.foregroundMuted }]}>
              外部 PDF 为避免内嵌网页风险，请直接下载或在新窗口打开
            </Text>
            <MediaInlineButton
              icon="Download"
              label="下载 PDF"
              accessibilityLabel="下载此文件"
              onPress={() => handleDownload()}
              theme={theme}
            />
          </View>
        ) : Platform.OS === "web" ? (
          <View
            ref={webHostRef as never}
            style={[styles.webMediaHost, { backgroundColor: theme.colors.surface0 }]}
          />
        ) : resolvedKind === "image" ? (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="放大查看图片"
              onPress={openLightbox}
              style={NO_OUTLINE_WEB}
            >
              <Image
                source={{ uri: resolvedUrl }}
                resizeMode="contain"
                style={[styles.nativeImage, { backgroundColor: theme.colors.surface0 }]}
              />
            </Pressable>
            <RNModal
              transparent
              animationType="fade"
              visible={nativeLightboxOpen}
              onRequestClose={() => setNativeLightboxOpen(false)}
            >
              <Pressable
                style={[styles.nativeLightboxBackdrop, NO_OUTLINE_WEB]}
                onPress={() => setNativeLightboxOpen(false)}
              >
                <View style={styles.nativeLightboxBar}>
                  <MediaInlineButton
                    icon="Download"
                    label="下载图片"
                    accessibilityLabel="下载图片"
                    onPress={() => handleDownload()}
                    theme={theme}
                  />
                  <MediaInlineButton
                    icon="X"
                    label="关闭"
                    accessibilityLabel="关闭图片预览"
                    onPress={() => setNativeLightboxOpen(false)}
                    theme={theme}
                  />
                </View>
                <Image
                  source={{ uri: resolvedUrl }}
                  resizeMode="contain"
                  style={styles.nativeLightboxImg}
                />
              </Pressable>
            </RNModal>
          </>
        ) : (
          <View
            style={[
              styles.mediaStatus,
              { backgroundColor: theme.colors.surface0 },
            ]}
          >
            <Text style={[styles.mediaStatusText, { color: theme.colors.foregroundMuted }]}>
              {resolvedName}
            </Text>
            <MediaInlineButton
              icon="Download"
              label="下载文件"
              accessibilityLabel="下载此文件"
              onPress={() => handleDownload()}
              theme={theme}
            />
          </View>
        )
      ) : null}
    </View>
  );
}

export const WatchRichContent = memo(function WatchRichContent({
  content,
  requireConsent = false,
  deferNonImage = false,
  serverId,
  agentId,
  eventId,
  theme,
}: {
  content: string;
  requireConsent?: boolean;
  deferNonImage?: boolean;
  serverId?: string | null;
  agentId?: string;
  eventId?: string;
  theme: PluginTheme;
}) {
  const segments = useMemo(() => {
    const parsed = parseWatchRichContent(content).segments;
    return requireConsent ? parsed.flatMap(seg => seg.kind === "markdown" ? parseForwardedMarkdownImages(seg.text) : [seg]) : parsed;
  }, [content, requireConsent]);

  return (
    <View style={styles.richRoot}>
      {segments.map((seg, idx) =>
        seg.kind === "markdown" ? (
          <Markdown key={`md-${idx}`}>{seg.text}</Markdown>
        ) : (
          <InlineWatchMedia
            key={JSON.stringify([idx, seg.src, seg.serverId ?? serverId, agentId, eventId, deferNonImage])}
            src={seg.src}
            title={seg.title}
            mediaKind={seg.mediaKind}
            isLocal={seg.isLocal}
            requireConsent={requireConsent}
            deferNonImage={deferNonImage}
            serverId={seg.serverId ?? serverId}
            agentId={agentId}
            eventId={eventId}
            theme={theme}
          />
        ),
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  richRoot: {
    gap: 10,
    minWidth: 0,
    maxWidth: "100%",
  },
  mediaCard: {
    borderWidth: 1,
    minWidth: 0,
    maxWidth: "100%",
    overflow: "hidden",
  },
  mediaHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minHeight: 34,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  mediaHeaderMain: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  mediaHeaderRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  mediaTitle: {
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 17,
    flex: 1,
    minWidth: 0,
  },
  mediaKindTag: {
    fontSize: 11,
    fontWeight: "500",
    lineHeight: 15,
    flexShrink: 0,
  },
  mediaActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  mediaOpenBtn: {
    display: "flex",
    flexDirection: "row",
    width: 24,
    height: 24,
    padding: 0,
    margin: 0,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    ...(Platform.OS === "web" ? ({ boxSizing: "border-box", lineHeight: 0 } as unknown as ViewStyle) : {}),
  },
  mediaDownloadBtn: {
    height: 24,
    paddingHorizontal: 7,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    flexShrink: 0,
  },
  mediaDownloadText: {
    fontSize: 11,
    fontWeight: "600",
    lineHeight: 14,
  },
  mediaConsentBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  mediaConsentActions: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
  },
  inlineActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
    flexShrink: 0,
  },
  inlineActionText: {
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 16,
  },
  mediaLoadingBox: {
    paddingHorizontal: 12,
    paddingVertical: 14,
    gap: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  mediaLoadingTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  mediaLoadingText: {
    fontSize: 12,
    lineHeight: 17,
    fontVariant: ["tabular-nums"],
  },
  progressTrack: {
    width: "100%",
    maxWidth: 220,
    height: 2,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
  },
  nativeLightboxBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.92)",
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
  },
  nativeLightboxBar: {
    position: "absolute",
    top: 16,
    right: 16,
    zIndex: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  nativeLightboxImg: {
    width: "100%",
    height: "85%",
  },
  mediaStatus: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  mediaStatusImage: {
    minHeight: 140,
  },
  mediaStatusText: {
    fontSize: 12,
    lineHeight: 18,
    flex: 1,
    minWidth: 120,
  },
  webMediaHost: {
    width: "100%",
    minWidth: 0,
  },
  nativeImage: {
    width: "100%",
    height: 240,
  },
});
