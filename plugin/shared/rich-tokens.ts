export type RichToken = { kind: "fence" | "marker"; start: number; end: number; info: string; body: string };

// Recognize top-level blocks only. A quoted example inside a larger code fence stays code.
export function scanRichTokens(text: string): RichToken[] {
  const tokens: RichToken[] = [];
  let open: { start: number; end: number; delimiter: string; info: string } | undefined;
  for (const match of text.matchAll(/^.*$/gm)) {
    const line = match[0]!.trimEnd();
    const start = match.index!;
    const end = start + match[0]!.length;
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (open) {
      if (fence && fence[1]![0] === open.delimiter[0] && fence[1]!.length >= open.delimiter.length && !fence[2]!.trim()) {
        tokens.push({ kind: "fence", start: open.start, end, info: open.info, body: text.slice(open.end, start).trim() });
        open = undefined;
      }
      continue;
    }
    if (fence) {
      open = { start, end, delimiter: fence[1]!, info: fence[2]!.trim().toLowerCase() };
      continue;
    }
    const marker = /^[ \t]*\[\[([a-z][a-z0-9-]*):([a-z0-9-]+)\]\]$/i.exec(line);
    if (marker) tokens.push({ kind: "marker", start, end, info: marker[1]!.toLowerCase(), body: marker[2]! });
  }
  return tokens;
}
