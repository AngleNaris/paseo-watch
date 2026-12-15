import type { WatchEventItem } from "../shared/contracts";
import { extractQuestions, formatQuestions, isQuestionRequest, type QuestionRequest, type WatchQuestion } from "../shared/questions";

// The form and Bot use stable IDs. Claude's AskUserQuestion has no IDs and
// accepts full question text or headers. Headers can repeat across questions.
export function providerAnswers(provider: string, request: QuestionRequest, questions: WatchQuestion[], byId: Record<string, string>) {
  if (provider !== "claude" || request.name !== "AskUserQuestion") return byId;
  if (new Set(questions.map(q => q.question)).size !== questions.length) {
    throw new Error("题目正文重复，无法区分答案，请打开原对话确认");
  }
  return Object.fromEntries(questions.map(q => [q.question, byId[q.id]]));
}

export function permissionAttention(request: QuestionRequest & { id: string; title?: string; description?: string }):
  Pick<WatchEventItem, "category" | "summary" | "detail" | "permission"> {
  const question = isQuestionRequest(request);
  const questions = question ? extractQuestions(request) : [];
  const body = question ? formatQuestions(questions) || request.description || "等待回答，请打开原对话查看问题" : request.description;
  return { category: question ? "question" : "permission",
    summary: question ? (questions[0]?.question || body!).slice(0, 600) : request.title || request.description || request.name || "权限审批请求",
    detail: body,
    permission: { requestId: request.id, title: request.title, description: request.description,
      toolName: request.name, kind: question ? "question" : request.kind, resolved: false,
      ...(question ? { questions } : {}) } };
}
