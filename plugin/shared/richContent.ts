import { scanRichTokens } from "./rich-tokens";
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

function shortFileName(raw: string): string {
  const clean = raw.trim().split(/[?#]/)[0] ?? raw;
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? clean;
}

export function parseWatchRichContent(text: string, legacyCacheOnly = false): {
  segments: WatchRichSegment[];
  hasMedia: boolean;
} {
  if (!text) return { segments: [], hasMedia: false };
  const segments: WatchRichSegment[] = [];
  let cursor = 0;
  let hasMedia = false;
  for (const token of scanRichTokens(text)) {
    if (token.kind !== "fence" || !["watch-media", "fanframe-media", "dsh-media"].includes(token.info)) continue;
    const format = token.info;
    const mediaBlockBody = token.body;
    let parsedMedia: WatchRichSegment | null = null;

    if (typeof mediaBlockBody === "string") {
      try {
        const json = JSON.parse(mediaBlockBody.trim()) as { path?: unknown; title?: unknown; serverId?: unknown };
        if (typeof json.path === "string" && /^(?:[a-z]:[\\/]|\/(?!\/))/i.test(json.path.trim())) {
          const src = json.path.trim();
          if (legacyCacheOnly && format !== "watch-media" && !/[\\/]paseo-watch-bot[\\/]media-cache[\\/]/i.test(src)) continue;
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
            isLocal: true,
            ...(typeof json.serverId === "string" ? { serverId: json.serverId } : {}),
          };
        }
      } catch {
        // Keep malformed block as plain markdown.
      }
    }

    if (!parsedMedia) continue;

    const before = text.slice(cursor, token.start).trim();
    if (before) {
      segments.push({ kind: "markdown", text: before });
    }
    segments.push(parsedMedia);
    hasMedia = true;
    cursor = token.end;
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

function stripPreviewMarkdownLine(line: string): string {
  return line
    // Strip leading blockquote markers, ATX headings, and unordered list bullets (keep numbered list prefixes).
    .replace(/^(?:\s*>\s*)+/, "")
    .replace(/^#{1,6}\s+/, "")
    .replace(/^[-*+]\s+(?:\[[ xX]\]\s+)?/, "")
    // Unwrap inline links, inline code, emphasis, and strikethrough without touching normal punctuation or paths.
    .replace(/\[([^\]\r\n]+)\]\([^)\r\n]+\)/g, "$1")
    .replace(/`([^`\r\n]+)`/g, "$1")
    .replace(/\*\*([^*\r\n]+)\*\*/g, "$1")
    .replace(/__([^_\r\n]+)__/g, "$1")
    .replace(/~~([^~\r\n]+)~~/g, "$1")
    .replace(/(^|[\s([{"'“‘（【])\*([^*\s][^*\r\n]*?[^*\s]|[^*\s])\*(?=$|[\s.,!?;:)\]}"'”’）】])/g, "$1$2")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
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
    .replace(/```(?:watch|fanframe|dsh)-media[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*/gi, (_m, body: string) => {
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
    .map((line) => stripPreviewMarkdownLine(line.trim()))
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


export function parseForwardedMarkdownImages(text: string): WatchRichSegment[] {
  const segments: WatchRichSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(/!\[([^\]]*)\]\(([^)\r\n]+)\)/g)) {
    const raw = match[2]!.trim();
    const src = raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1).trim() : raw.replace(/\s+["\x27].*["\x27]$/, "");
    if (!/^https?:\/\//i.test(src)) continue;
    const before = text.slice(cursor, match.index).trim();
    if (before) segments.push({ kind: "markdown", text: before });
    segments.push({ kind: "media", src, title: match[1]?.trim() || shortFileName(src), mediaKind: "image", isLocal: false });
    cursor = match.index! + match[0].length;
  }
  const tail = text.slice(cursor).trim();
  if (tail) segments.push({ kind: "markdown", text: tail });
  return segments;
}
