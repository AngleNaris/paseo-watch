import "./backend-loader.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
const { transformWatchMedia } = await import("../shared/timeline-media.ts");
const { parseWatchRichContent } = await import("../shared/richContent.ts");
const media = "```watch-media\n" + JSON.stringify({ path: "/sandbox/a.png" }) + "\n```";

test("Watch alone takes its own media row and preserves ordinary Markdown", () => {
  const image = "![example](https://example.org/a.png)";
  assert.equal(transformWatchMedia(image), undefined);
  const text = [image, media, "tail"].join("\n\n");
  assert.equal(transformWatchMedia(text).items[0].data.text, text);
  assert.deepEqual(parseWatchRichContent(text).segments.map(s => s.kind), ["markdown", "media", "markdown"]);
  assert.equal(transformWatchMedia(media.replace("watch-media", "fanframe-media")), undefined);
  assert.ok(transformWatchMedia(media.replace("/sandbox/", "/paseo-watch-bot/media-cache/").replace("watch-media", "dsh-media")));
});

test("Watch yields a mixed row to the chart compositor only for a top-level marker", () => {
  const mixed = media + "\n[[fanframe-viz:a-1]]";
  assert.ok(transformWatchMedia(mixed), "Watch-only still plays media if a reply quotes an unavailable chart");
  assert.equal(transformWatchMedia(mixed, info => info === "fanframe-viz"), undefined);
  assert.ok(transformWatchMedia(media + "\n```txt\n[[fanframe-viz:a-1]]\n```"));
  assert.equal(transformWatchMedia("````txt\n" + media + "\n````"), undefined);
});
