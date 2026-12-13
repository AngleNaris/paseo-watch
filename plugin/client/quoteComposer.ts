import type { PluginAttachmentItem } from "@getpaseo/plugin";
import type { PluginClientContext, PluginComposer } from "@getpaseo/plugin/client";
import {
  buildWatchQuoteAttachmentItem,
  WATCH_QUOTE_ATTACHMENT_SOURCE_ID,
  type QuoteRef,
} from "../shared/quote";
import {
  getMountedDutyBotComposer,
  isDutyBotComposer,
  prependBotQuoteDraft,
} from "./BotHandoffDraft";
import { formatMarkdownQuoteDraft } from "../shared/quote";

export interface QuoteComposerDeps {
  getHostId: () => string | null;
  getBotAgentId: () => string | null;
  setBotAgentId?: (agentId: string) => void;
  resolveProjectLabel?: (projectKey?: string) => string | undefined;
  getUrlAgentId?: () => string | null;
  composers?: PluginClientContext["composers"];
  getMountedComposer?: (
    hostId: string | null,
    preferredAgentId?: string | null,
  ) => PluginComposer | null;
  hydrateBotAgentId?: () => Promise<string | null>;
  hasAttachmentSource: boolean;
  stageFallbackAttachment?: (
    agentId: string | null,
    sourceId: string,
    item: PluginAttachmentItem,
  ) => { delivered: boolean; cancel: () => void };
  openWatchWorkspace?: () => void;
  notify?: (message: string, variant: "info" | "error") => void;
}

export interface AttachQuoteInput {
  quoteRef: QuoteRef;
  projectLabel?: string;
  sourceLabel?: string;
  navigateIfMissing?: boolean;
}

export type AttachQuoteResult =
  | {
      ok: true;
      focused: boolean;
      staged?: boolean;
      fallbackMode?: "text";
      item: PluginAttachmentItem;
    }
  | {
      ok: false;
      error: string;
    };

function isAcceptableForVerifiedBot(composer: PluginComposer | null | undefined): composer is PluginComposer {
  if (!composer || composer.context !== "agent") return false;
  const role = composer.agent?.metadata?.["paseoWatch.role"];
  return role === undefined || role === "duty-bot";
}

function safeComposers(
  composers: PluginClientContext["composers"] | undefined,
  selector: Parameters<PluginClientContext["composers"]>[0],
): readonly PluginComposer[] {
  if (typeof composers !== "function") return [];
  try {
    return composers(selector) ?? [];
  } catch {
    return [];
  }
}

export function resolveDutyBotComposerSync(deps: QuoteComposerDeps): PluginComposer | null {
  const hostId = deps.getHostId();
  const knownBotId = deps.getBotAgentId()?.trim() || null;

  // 1. Primary path: resolve directly by known Duty Bot agentId.
  //    Works on desktop (1440px), narrow windows (760px), mobile (390px), and plugin screens
  //    even when addComposerItem is unmounted inside the overflow sheet.
  if (knownBotId) {
    const byId = safeComposers(deps.composers, { agentId: knownBotId })[0];
    if (isAcceptableForVerifiedBot(byId)) return byId;
    // A previous Duty Bot can still be mounted. Hydrate the current ID before falling back.
    return (deps.getMountedComposer ?? getMountedDutyBotComposer)(hostId, knownBotId);
  }

  // 2. Cold-start fast path: inspect live URL agentId and accept ONLY if verified as Duty Bot metadata.
  const urlAgentId = deps.getUrlAgentId?.()?.trim() || null;
  if (urlAgentId && urlAgentId !== knownBotId) {
    const byUrl = safeComposers(deps.composers, { agentId: urlAgentId })[0];
    if (isDutyBotComposer(byUrl)) {
      deps.setBotAgentId?.(urlAgentId);
      return byUrl;
    }
  }

  // 3. Focused-composer fast path: accept ONLY if verified as Duty Bot metadata.
  const byFocused = safeComposers(deps.composers, { focused: true }).find(isDutyBotComposer);
  if (byFocused) return byFocused;

  // 4. Mounted addComposerItem fallback (wide desktop when BotHandoffDraft is mounted).
  const readMounted = deps.getMountedComposer ?? getMountedDutyBotComposer;
  return readMounted(hostId, knownBotId);
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === "string" && err.trim()) return err.trim();
  return "未知错误";
}

export async function attachQuoteToNativeComposer(
  deps: QuoteComposerDeps,
  input: AttachQuoteInput,
): Promise<AttachQuoteResult> {
  const resolvedProject =
    input.projectLabel?.trim() || deps.resolveProjectLabel?.(input.quoteRef.projectKey);
  const item = buildWatchQuoteAttachmentItem(input.quoteRef, {
    projectLabel: resolvedProject,
    sourceLabel: input.sourceLabel,
  });
  if (!item) {
    const error = "选中内容为空，无法引用";
    deps.notify?.(error, "error");
    return { ok: false, error };
  }

  let composer = resolveDutyBotComposerSync(deps);
  let hydratedBotId = deps.getBotAgentId()?.trim() || null;

  // 5. Async hydration path: recovers from cold-start unhydrated activeBotAgentId,
  //    stale/archived botAgentId after Bot recreation, narrow screens, or plugin screens.
  if (!composer && deps.hydrateBotAgentId) {
    try {
      const freshId = (await deps.hydrateBotAgentId())?.trim() || null;
      if (freshId) {
        hydratedBotId = freshId;
        deps.setBotAgentId?.(freshId);
        const byFreshId = safeComposers(deps.composers, { agentId: freshId })[0];
        if (isAcceptableForVerifiedBot(byFreshId)) {
          composer = byFreshId;
        } else {
          const readMounted = deps.getMountedComposer ?? getMountedDutyBotComposer;
          composer = readMounted(deps.getHostId(), freshId);
        }
      }
    } catch {
      // Fall through to honest unavailable feedback below.
    }
  }

  if (!composer) {
    if (input.navigateIfMissing && deps.openWatchWorkspace) {
      if (deps.hasAttachmentSource && deps.stageFallbackAttachment) {
        const staged = deps.stageFallbackAttachment(
          hydratedBotId,
          WATCH_QUOTE_ATTACHMENT_SOURCE_ID,
          item,
        );
        if (staged.delivered) {
          return { ok: true, focused: true, item };
        }
      }
      deps.openWatchWorkspace();
      deps.notify?.("正在打开观星台并附加引用…", "info");
      return { ok: true, focused: false, staged: true, item };
    }
    const error = "未找到可用的观星 Bot 输入框，请先打开观星台对话";
    deps.notify?.(error, "error");
    return { ok: false, error };
  }

  if (typeof composer.addAttachment === "function") {
    if (!deps.hasAttachmentSource) {
      const error = "引用暂不可用，请重新打开观星台。";
      deps.notify?.(error, "error");
      return { ok: false, error };
    }
    try {
      composer.addAttachment({
        sourceId: WATCH_QUOTE_ATTACHMENT_SOURCE_ID,
        item,
      });
    } catch (err) {
      const error = `附加引用失败：${errorMessage(err)}`;
      deps.notify?.(error, "error");
      return { ok: false, error };
    }
    try {
      await composer.focus();
      return { ok: true, focused: true, item };
    } catch {
      // Attachment is already persisted in Paseo's draft store even if tab reveal/focus timed out.
      deps.notify?.("已附加引用到观星 Bot，切回星台对话即可发送", "info");
      return { ok: true, focused: false, item };
    }
  }

  // Legacy fallback ONLY for ancient Paseo hosts lacking composer.addAttachment.
  const markdownQuote = formatMarkdownQuoteDraft(input.quoteRef.snippet, {
    projectLabel: resolvedProject,
  });
  if (!markdownQuote) {
    const error = "当前客户端不支持引用附件";
    deps.notify?.(error, "error");
    return { ok: false, error };
  }
  try {
    await prependBotQuoteDraft(composer, markdownQuote);
    return { ok: true, focused: true, fallbackMode: "text", item };
  } catch (err) {
    const error = `填入引用失败：${errorMessage(err)}`;
    deps.notify?.(error, "error");
    return { ok: false, error };
  }
}
