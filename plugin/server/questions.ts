import type { WatchEventItem } from "../shared/contracts";
import { extractQuestions, formatQuestions, isQuestionRequest, type QuestionRequest } from "../shared/questions";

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
