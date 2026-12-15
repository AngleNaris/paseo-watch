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

// Never echo raw transport messages or user-supplied question content into the UI or logs.
export function questionSubmissionError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/question_answer_required|requires updatedInput\.answers/i.test(message)) {
    return "主机未识别回答格式，请刷新题目后再提交。";
  }
  if (/题目正文重复/.test(message)) return "题目正文重复，无法区分答案，请打开原对话确认。";
  if (/已回答或已失效|已由其他客户端取消|no pending permission|事件不存在或已清理/i.test(message)) {
    return "提问已处理或已失效，请刷新待关注列表。";
  }
  if (/提问已变更|题目不匹配|事件与提问请求不匹配|不是提问请求/.test(message)) {
    return "提问已变化，请刷新并核对题目后再回答。";
  }
  if (/尚未收到|超时|timeout|timed out|disconnected/i.test(message)) {
    return "尚未确认回答是否送达，请先刷新查看结果，避免重复提交。";
  }
  if (/host_offline|离线或不可用|无法连接|网络失败/i.test(message)) {
    return "暂时无法连接主机，回答已保留，请稍后重试。";
  }
  return "回答未能提交，请重试。";
}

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
