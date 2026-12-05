import { inferMediaKind, type MediaKind } from "./media";
export { inferMediaKind } from "./media";
export type WatchMediaKind = MediaKind;

export type WatchRichSegment =
  | { kind: "markdown"; text: string }
  | {
      kind: "media";
      src: string;
      title?: string;
      mediaKind: WatchMediaKind;
      isLocal: boolean;
      serverId?: string;
    };

const RICH_BLOCK_RE =
  /```(?:fanframe|dsh)-media[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*|!\[([^\]]*)\]\(([^)\r\n]+)\)/gi;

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
        const json = JSON.parse(mediaBlockBody.trim()) as { path?: unknown; title?: unknown; serverId?: unknown };
        if (typeof json.path === "string" && /^(?:[a-z]:[\\/]|\/(?!\/))/i.test(json.path.trim())) {
          const src = json.path.trim();
          const mediaKind = inferMediaKind(src) ?? "file";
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
            ...(typeof json.serverId === "string" ? { serverId: json.serverId } : {}),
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

