import { z } from "zod";

export const WatchQuestionSchema = z.object({
  id: z.string(),
  header: z.string(),
  question: z.string(),
  options: z.array(z.object({ label: z.string(), description: z.string().optional() })),
  multiSelect: z.boolean().optional(),
});
export type WatchQuestion = z.infer<typeof WatchQuestionSchema>;
export const QuestionAnswersSchema = z.record(z.string(), z.string().trim().min(1));

function object(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "string") {
    try { return object(JSON.parse(value)); } catch { return undefined; }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export interface QuestionRequest {
  kind?: string;
  name?: string;
  input?: unknown;
  metadata?: unknown;
  detail?: { type?: string };
}

// Never let an ordinary command/tool with a questions-shaped argument become an approval bypass.
export function isQuestionRequest(request: QuestionRequest): boolean {
  const detail = request.detail?.type;
  if (detail && detail !== "plain_text" && detail !== "unknown") return false;
  if (request.kind === "question") return true;
  if (/^(?:(?:mcp__)[\w-]+__)?request_user_input(?:_async)?$/i.test(request.name ?? "")) return true;
  return !request.kind && Array.isArray(object(request.input)?.questions);
}

export function extractQuestions(request: QuestionRequest): WatchQuestion[] {
  const raw = object(request.input)?.questions ?? object(request.metadata)?.questions;
  if (!Array.isArray(raw)) return [];
  const questions: WatchQuestion[] = [];
  for (const [index, value] of raw.entries()) {
    const q = object(value);
    const text = q?.question ?? q?.title;
    if (!q || typeof text !== "string" || !text.trim()) return [];
    const options: WatchQuestion["options"] = [];
    if (Array.isArray(q.options)) for (const option of q.options) {
      const o = typeof option === "string" ? { label: option } : object(option);
      if (typeof o?.label === "string" && o.label.trim()) options.push({ label: o.label,
        ...(typeof o.description === "string" ? { description: o.description } : {}) });
    }
    questions.push({ id: typeof q.id === "string" || typeof q.id === "number" ? String(q.id) : String(index),
      header: typeof q.header === "string" ? q.header : `Question ${index + 1}`,
      question: text, options, ...(typeof q.multiSelect === "boolean" ? { multiSelect: q.multiSelect } : {}) });
  }
  if (new Set(questions.map(q => q.id)).size !== questions.length) return [];
  return questions;
}

export function formatQuestions(questions: WatchQuestion[]): string {
  return questions.map(q => [q.header, q.question,
    ...q.options.map(o => `• ${o.label}${o.description ? ` — ${o.description}` : ""}`)].filter(Boolean).join("\n")).join("\n\n");
}

export function mapQuestionAnswers(questions: WatchQuestion[], answers?: Record<string, string>, singleAnswer?: string): Record<string, string> {
  if (!questions.length) throw new Error("无法读取完整题目，请打开原对话回答");
  const result = Object.create(null) as Record<string, string>;
  for (const q of questions) {
    const answer = (answers?.[q.id] ?? (questions.filter(other => other.header === q.header).length === 1 ? answers?.[q.header] : undefined) ??
      (questions.length === 1 ? singleAnswer : undefined))?.trim();
    if (!answer) throw new Error(`请回答「${q.header || q.question}」后再提交`);
    result[q.id] = answer;
  }
  const knownKeys = new Set(questions.flatMap(q => [q.id, q.header]));
  if (answers && Object.keys(answers).some(key => !knownKeys.has(key))) throw new Error("答案与当前题目不匹配，请刷新后重试");
  return { ...result };
}
