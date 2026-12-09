import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const mediaKind = z.enum(["image", "video", "audio", "pdf", "text", "file"]);
export type MediaKind = z.infer<typeof mediaKind>;
export const mediaTarget = z.object({
  transferId: z.string().min(1).max(128).optional(),
  path: z.string().trim().min(1).max(4096),
  agentId: z.string().min(1).max(128).optional(),
  eventId: z.string().min(1).max(128).optional(),
  serverId: z.string().max(128).nullable().optional(),
});
export const mediaInfo = z.object({
  path: z.string(), title: z.string(), kind: mediaKind, mime: z.string(),
  size: z.number().int().nonnegative(), version: z.string(),
  localUrl: z.string().optional(),
});
export const inspectMediaRpc = defineRpc({ name: "watch.media.inspect", input: mediaTarget, output: mediaInfo });
export const fetchMediaRpc = defineRpc({ name: "watch.media.fetch", input: mediaTarget, output: mediaInfo });
export const readMediaChunkRpc = defineRpc({ name: "watch.media.chunk", input: mediaTarget.extend({
  offset: z.number().int().nonnegative(), length: z.number().int().min(1).max(512 * 1024),
  version: z.string(),
}), output: z.instanceof(Uint8Array) });
export const cancelMediaRpc = defineRpc({ name: "watch.media.cancel", input: z.object({ transferId: z.string().min(1).max(128) }), output: z.object({ ok: z.boolean() }) });

export function inferMediaKind(path: string): MediaKind | null {
  const p = path.split(/[?#]/)[0]!.toLowerCase();
  if (/\.(png|jpe?g|webp|gif|bmp|avif)$/.test(p) || /^data:image\//i.test(path)) return "image";
  if (/\.(mp4|webm|mov|m4v)$/.test(p)) return "video";
  if (/\.(mp3|wav|ogg|m4a|flac)$/.test(p)) return "audio";
  if (/\.pdf$/.test(p)) return "pdf";
  if (/\.(txt|md|csv|tsv|json|log|yaml|yml|xml)$/.test(p)) return "text";
  return null;
}

export type MediaReference = { path: string; title: string; serverId?: string; kind?: MediaKind; mimeType?: string };
// Parse data only. Finding a path must never initiate a file read or a fetch.
export function parseMediaReferences(text: string): MediaReference[] {
  const found: MediaReference[] = [];
  for (const match of text.matchAll(/```(?:watch|fanframe|dsh)-media[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*/gi)) {
    try {
      const j = JSON.parse(match[1]!);
      if (!j || typeof j.path !== "string" || !/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(j.path.trim()) || j.path.length > 4096) continue;
      found.push({ path: j.path.trim(), title: typeof j.title === "string" ? j.title.slice(0, 300) : j.path.split(/[\\/]/).pop(),
        ...(typeof j.serverId === "string" ? { serverId: j.serverId } : {}),
        ...(mediaKind.safeParse(j.kind).success ? { kind: j.kind } : {}),
        ...(typeof j.mimeType === "string" ? { mimeType: j.mimeType } : {}) });
    } catch { /* Keep malformed fences as ordinary text. */ }
  }
  return found;
}
