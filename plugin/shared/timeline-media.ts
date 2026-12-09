import { parseWatchRichContent } from "./richContent";
import { scanRichTokens } from "./rich-tokens";

export function transformWatchMedia(text: string, hasMarkerOwner: (info: string) => boolean = () => false) {
  if (!/(?:watch|fanframe|dsh)-media/i.test(text)) return;
  // A chart compositor can claim mixed rows and mount our fence adapter. Without it, retain the media.
  if (/\[\[fanframe-viz:/i.test(text) && scanRichTokens(text).some(t => t.kind === "marker" && t.info === "fanframe-viz" && hasMarkerOwner(t.info))) return;
  if (!parseWatchRichContent(text, true).hasMedia) return;
  return { items: [{ type: "plugin" as const, kind: "watch-rich-message", version: 1, data: { text } }] };
}
