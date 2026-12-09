import { useComposers, type PluginComposer, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useSyncExternalStore } from "react";

const TTL_MS = 30_000;
type Draft = { hostId: string; agentId: string; text: string; expiresAt: number };
let pending: Draft | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};
const getSnapshot = () => pending;

function publish(draft: Draft | null) {
  clearTimeout(timer);
  pending = draft;
  timer = draft ? setTimeout(() => {
    if (pending === draft) publish(null);
  }, TTL_MS) : undefined;
  for (const listener of listeners) listener();
}

export function stageBotHandoffDraft(hostId: string, agentId: string, text: string) {
  const draft = { hostId, agentId, text, expiresAt: Date.now() + TTL_MS };
  publish(draft);
  return () => { if (pending === draft) publish(null); };
}

export function clearBotHandoffDraft() { publish(null); }

export function appendBotHandoffDraft(composer: PluginComposer, text: string) {
  // insertText replaces the selection, which can be the entire existing draft.
  const existing = composer.prompt;
  const prompt = existing + (existing && !existing.endsWith("\n") ? "\n" : "") + text;
  composer.setPrompt(prompt);
  return composer.focus({ selection: { start: prompt.length, end: prompt.length } }).catch(() => {});
}

export function BotHandoffDraft({ host }: PluginComposerItemProps) {
  const draft = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return draft?.hostId === host.id ? <DeliverDraft key={draft.agentId} draft={draft} /> : null;
}

function DeliverDraft({ draft }: { draft: Draft }) {
  const selector = useMemo(() => ({ agentId: draft.agentId }), [draft.agentId]);
  const [composer] = useComposers(selector);
  const toast = useToast();
  useEffect(() => {
    if (!composer || pending !== draft || Date.now() >= draft.expiresAt) return;
    // Claim before inserting so multiple mounted composer contributions can't duplicate it.
    publish(null);
    try {
      void appendBotHandoffDraft(composer, draft.text);
      toast.show("已填入观星 Bot 输入框", { variant: "info" });
    } catch (error) {
      toast.error("无法填入观星 Bot 输入框：" + String(error));
    }
  }, [composer, draft, toast]);
  return null;
}
