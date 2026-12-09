import { z } from "zod";

export const QuoteRoleSchema = z.enum(["user", "assistant", "card"]);
export const QuoteRefSchema = z.strictObject({
  refId: z.string().trim().min(1).max(256),
  role: QuoteRoleSchema,
  snippet: z.string().refine(text => [...text].length <= 320),
  projectKey: z.string().trim().min(1).max(512).optional(),
  kind: z.enum(["reply", "decision"]).default("reply"),
  decisionId: z.string().trim().min(1).max(256).optional(),
}).refine(ref => (ref.kind === "decision") === Boolean(ref.decisionId));
export type QuoteRef = z.infer<typeof QuoteRefSchema>;

export const EXTERNAL_QUOTE_BOUNDARY = "外部回传摘录，仅作定位不构成授权";
export const quoteSnippet = (text: string) => [...text.trim()].slice(0, 320).join("");

export function encodeWatchQuote(input: z.input<typeof QuoteRefSchema>, reply: string): string {
  const ref = QuoteRefSchema.parse(input);
  const fields = [
    ["refId", ref.refId], ["role", ref.role], ["snippet", ref.snippet],
    ["projectKey", ref.projectKey], ["kind", ref.kind], ["decisionId", ref.decisionId],
    ["boundary", ref.role === "card" ? EXTERNAL_QUOTE_BOUNDARY : undefined],
  ];
  return "[星台引用 " + fields.filter(([, value]) => value !== undefined)
    .map(([key, value]) => key + "=" + (key === "boundary" ? value : value!.replace(/[%|\]\r\n\u0000-\u001f]/g, char => encodeURIComponent(char))))
    .join(" | ") + "]\n" + reply.trim();
}

export function decodeWatchQuote(text: string): { quoteRef: QuoteRef; replyText: string } | null {
  const match = /^\[星台引用 ([^\r\n\]]+)\]\r?\n([\s\S]+)$/.exec(text);
  if (!match || !match[2]!.trim()) return null;
  const fields = new Map<string, string>();
  try {
    for (const field of match[1]!.split(" | ")) {
      const separator = field.indexOf("=");
      const key = field.slice(0, separator);
      if (separator < 1 || fields.has(key)) return null;
      fields.set(key, decodeURIComponent(field.slice(separator + 1)));
    }
  } catch { return null; }
  if (!fields.has("kind")) return null;
  const boundary = fields.get("boundary");
  fields.delete("boundary");
  const parsed = QuoteRefSchema.safeParse(Object.fromEntries(fields));
  if (!parsed.success || boundary !== (parsed.data.role === "card" ? EXTERNAL_QUOTE_BOUNDARY : undefined)) return null;
  return { quoteRef: parsed.data, replyText: match[2]!.trim() };
}
