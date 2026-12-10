import type { PluginAttachmentItem } from "@getpaseo/plugin";
import {
  useComposer,
  useComposers,
  type PluginComposer,
  type PluginComposerItemProps,
  type PluginComposerSelector,
} from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import {
  Component,
  type MutableRefObject,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  getWatchBotAgentId,
  subscribeWatchBotAgentId,
} from "./watchCollabBus";

const TTL_MS = 30_000;
const DUTY_BOT_ROLE_KEY = "paseoWatch.role";
const DUTY_BOT_ROLE_VALUE = "duty-bot";
export const BOT_COMPOSER_DRAFT_EVENT = "paseo-watch:bot-composer-draft";

export type BotComposerDraftPlacement = "append" | "prepend";

export interface BotComposerDraftOptions {
  placement?: BotComposerDraftPlacement;
  toastMessage?: string;
}

type Draft = {
  id: string;
  hostId: string | null;
  agentId: string | null;
  text: string;
  placement: BotComposerDraftPlacement;
  attachment?: {
    sourceId: string;
    item: PluginAttachmentItem;
  };
  toastMessage?: string;
  expiresAt: number;
};

type EventTargetLike = {
  addEventListener?: (type: string, listener: (ev: { detail?: unknown }) => void) => void;
  removeEventListener?: (type: string, listener: (ev: { detail?: unknown }) => void) => void;
  dispatchEvent?: (ev: unknown) => boolean;
  CustomEvent?: new (type: string, init?: { detail?: unknown }) => unknown;
  __paseoWatchClaimedDraftIds?: Set<string>;
};

const FOCUSED_SELECTOR: PluginComposerSelector = { focused: true };
let pending: Draft | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let draftSeq = 0;
const listeners = new Set<() => void>();
const directHandlers = new Set<(draft: Draft) => boolean>();
const fallbackClaimedIds = new Set<string>();
type MountedComposerReader = () => {
  hostId: string;
  mounted: PluginComposer | null;
  live: PluginComposer | null;
  liveAgentId: string | null;
};
const mountedComposerReaders = new Set<MountedComposerReader>();

function getGlobalEventTarget(): EventTargetLike | null {
  const g = globalThis as unknown as { window?: EventTargetLike } & EventTargetLike;
  if (g.window && typeof g.window === "object") return g.window;
  return typeof g.addEventListener === "function" ? g : null;
}

function getClaimedIds(): Set<string> {
  const host = getGlobalEventTarget();
  if (!host) return fallbackClaimedIds;
  if (!(host.__paseoWatchClaimedDraftIds instanceof Set)) {
    host.__paseoWatchClaimedDraftIds = new Set<string>();
  }
  return host.__paseoWatchClaimedDraftIds;
}

function isDraftClaimed(id: string): boolean {
  return getClaimedIds().has(id);
}

function claimDraft(draft: Draft): boolean {
  const claimed = getClaimedIds();
  if (claimed.has(draft.id)) return false;
  claimed.add(draft.id);
  if (claimed.size > 64) {
    const oldest = claimed.values().next().value;
    if (typeof oldest === "string") claimed.delete(oldest);
  }
  if (pending?.id === draft.id) publish(null);
  return true;
}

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
  }, Math.max(0, draft.expiresAt - Date.now())) : undefined;
  for (const listener of listeners) listener();
}

function isValidDraftPayload(value: unknown): value is Draft {
  if (!value || typeof value !== "object") return false;
  const d = value as Partial<Draft>;
  return (
    typeof d.id === "string" &&
    d.id.length > 0 &&
    (d.hostId === null || typeof d.hostId === "string") &&
    (d.agentId === null || typeof d.agentId === "string") &&
    typeof d.text === "string" &&
    (d.placement === "append" || d.placement === "prepend") &&
    typeof d.expiresAt === "number"
  );
}

export function isDutyBotComposer(composer: PluginComposer | null | undefined): composer is PluginComposer {
  return Boolean(
    composer &&
      composer.context === "agent" &&
      composer.agent?.metadata?.[DUTY_BOT_ROLE_KEY] === DUTY_BOT_ROLE_VALUE,
  );
}

export function getMountedDutyBotComposer(
  hostId: string | null,
  preferredAgentId?: string | null,
): PluginComposer | null {
  const normalizedHost = hostId?.trim() || null;
  const normalizedAgent = preferredAgentId?.trim() || null;
  for (const read of mountedComposerReaders) {
    try {
      const snap = read();
      if (normalizedHost && snap.hostId !== normalizedHost) continue;
      if (snap.live && (!normalizedAgent || snap.liveAgentId === normalizedAgent)) {
        if (isDutyBotComposer(snap.live) || normalizedAgent) return snap.live;
      }
      if (isDutyBotComposer(snap.mounted)) return snap.mounted;
    } catch {
      // Ignore isolated reader errors.
    }
  }
  return null;
}

function notifyDirectHandlers(draft: Draft): boolean {
  for (const handler of directHandlers) {
    try {
      if (handler(draft)) return true;
    } catch {
      // Ignore isolated handler errors so other mounted instances can deliver.
    }
  }
  return false;
}

function dispatchDraftEvent(draft: Draft): void {
  const host = getGlobalEventTarget();
  const CustomEventCtor = host?.CustomEvent ?? (globalThis as unknown as EventTargetLike).CustomEvent;
  if (!host?.dispatchEvent || typeof CustomEventCtor !== "function") return;
  try {
    host.dispatchEvent(new CustomEventCtor(BOT_COMPOSER_DRAFT_EVENT, { detail: draft }));
  } catch {
    // Ignore environments without CustomEvent dispatch support.
  }
}

export function deliverOrStageBotComposerDraft(
  hostId: string | null,
  agentId: string | null,
  text: string,
  options?: BotComposerDraftOptions,
): { delivered: boolean; cancel: () => void } {
  const draft: Draft = {
    id: `pw-draft-${Date.now()}-${++draftSeq}`,
    hostId: hostId?.trim() || null,
    agentId: agentId?.trim() || null,
    text,
    placement: options?.placement ?? "append",
    ...(options?.toastMessage ? { toastMessage: options.toastMessage } : {}),
    expiresAt: Date.now() + TTL_MS,
  };
  const cancel = () => {
    if (pending?.id === draft.id) publish(null);
  };
  if (notifyDirectHandlers(draft) || isDraftClaimed(draft.id)) {
    return { delivered: true, cancel };
  }
  dispatchDraftEvent(draft);
  if (isDraftClaimed(draft.id)) {
    return { delivered: true, cancel };
  }
  publish(draft);
  return { delivered: false, cancel };
}

export function stageBotHandoffDraft(
  hostId: string | null,
  agentId: string | null,
  text: string,
  options?: BotComposerDraftOptions,
) {
  return deliverOrStageBotComposerDraft(hostId, agentId, text, options).cancel;
}

export function stageBotQuoteAttachment(
  hostId: string | null,
  agentId: string | null,
  sourceId: string,
  item: PluginAttachmentItem,
  options?: { toastMessage?: string },
): { delivered: boolean; cancel: () => void } {
  const draft: Draft = {
    id: `pw-attach-${Date.now()}-${++draftSeq}`,
    hostId: hostId?.trim() || null,
    agentId: agentId?.trim() || null,
    text: "",
    placement: "append",
    attachment: { sourceId, item },
    ...(options?.toastMessage ? { toastMessage: options.toastMessage } : {}),
    expiresAt: Date.now() + TTL_MS,
  };
  const cancel = () => {
    if (pending?.id === draft.id) publish(null);
  };
  if (notifyDirectHandlers(draft) || isDraftClaimed(draft.id)) {
    return { delivered: true, cancel };
  }
  publish(draft);
  return { delivered: false, cancel };
}

export function clearBotHandoffDraft() { publish(null); }

export function appendBotHandoffDraft(composer: PluginComposer, text: string) {
  // insertText replaces the selection, which can be the entire existing draft.
  const existing = composer.prompt ?? "";
  const prompt = existing + (existing && !existing.endsWith("\n") ? "\n" : "") + text;
  composer.setPrompt(prompt);
  return composer.focus({ selection: { start: prompt.length, end: prompt.length } }).catch(() => {});
}

export function prependBotQuoteDraft(composer: PluginComposer, text: string) {
  const existing = composer.prompt ?? "";
  const quotePrefix = text.endsWith("\n\n")
    ? text
    : text.endsWith("\n")
      ? `${text}\n`
      : `${text}\n\n`;
  const trimmedBody = existing.trim() ? existing.replace(/^(?:\r?\n)+/, "") : "";
  const prompt = trimmedBody ? `${quotePrefix}${trimmedBody}` : quotePrefix;
  const cursor = prompt.length;
  composer.setPrompt(prompt);
  return composer.focus({ selection: { start: cursor, end: cursor } }).catch(() => {});
}

export function applyBotComposerDraft(
  composer: PluginComposer,
  text: string,
  placement: BotComposerDraftPlacement = "append",
) {
  return placement === "prepend"
    ? prependBotQuoteDraft(composer, text)
    : appendBotHandoffDraft(composer, text);
}

function applyDraftRecord(composer: PluginComposer, draft: Draft): Promise<void> {
  if (draft.attachment) {
    composer.addAttachment({
      sourceId: draft.attachment.sourceId,
      item: draft.attachment.item,
    });
    return composer.focus().catch(() => {});
  }
  return applyBotComposerDraft(composer, draft.text, draft.placement);
}

class SilentComposerBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override componentDidCatch() { /* Expected when mounted outside PluginComposerProvider in isolated tests. */ }
  override render() { return this.state.failed ? null : this.props.children; }
}

function CurrentComposerProbe({
  composerRef,
}: {
  composerRef: MutableRefObject<PluginComposer | null>;
}) {
  const composer = typeof useComposer === "function" ? useComposer() : null;
  composerRef.current = composer;
  useEffect(() => {
    composerRef.current = composer;
    return () => {
      if (composerRef.current === composer) composerRef.current = null;
    };
  }, [composer, composerRef]);
  return null;
}

function LiveAgentComposerProbe({
  agentId,
  composerRef,
}: {
  agentId: string;
  composerRef: MutableRefObject<PluginComposer | null>;
}) {
  const selector = useMemo<PluginComposerSelector>(() => ({ agentId }), [agentId]);
  const [composer] = useComposers(selector);
  composerRef.current = composer ?? null;
  useEffect(() => {
    composerRef.current = composer ?? null;
    return () => {
      if (composerRef.current === (composer ?? null)) composerRef.current = null;
    };
  }, [composer, composerRef]);
  return null;
}

export function BotHandoffDraft({ host }: PluginComposerItemProps) {
  const draft = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const knownBotAgentId = useSyncExternalStore(
    subscribeWatchBotAgentId,
    () => getWatchBotAgentId(host.id),
    () => null,
  );
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const knownBotAgentIdRef = useRef(knownBotAgentId);
  knownBotAgentIdRef.current = knownBotAgentId;
  const mountedComposerRef = useRef<PluginComposer | null>(null);
  const liveAgentComposerRef = useRef<PluginComposer | null>(null);

  useEffect(() => {
    const tryDeliverNow = (incoming: Draft): boolean => {
      if (Date.now() >= incoming.expiresAt || isDraftClaimed(incoming.id)) return false;
      if (incoming.hostId && incoming.hostId !== host.id) return false;
      const mountedDuty = isDutyBotComposer(mountedComposerRef.current)
        ? mountedComposerRef.current
        : null;
      const liveForTarget =
        liveAgentComposerRef.current &&
        (!incoming.agentId || incoming.agentId === knownBotAgentIdRef.current)
          ? liveAgentComposerRef.current
          : null;
      const composer = liveForTarget ?? mountedDuty;
      if (!composer) return false;
      if (!claimDraft(incoming)) return true;
      try {
        void applyDraftRecord(composer, incoming);
        toastRef.current.show(
          incoming.toastMessage || (incoming.attachment ? "已附加引用到观星 Bot" : "已填入观星 Bot 输入框"),
          { variant: "info" },
        );
      } catch (error) {
        toastRef.current.error(
          (incoming.attachment ? "无法附加引用到观星 Bot：" : "无法填入观星 Bot 输入框：") + String(error),
        );
      }
      return true;
    };

    const readMounted: MountedComposerReader = () => ({
      hostId: host.id,
      mounted: mountedComposerRef.current,
      live: liveAgentComposerRef.current,
      liveAgentId: knownBotAgentIdRef.current,
    });

    const onWindowDraftEvent = (ev: { detail?: unknown }) => {
      const incoming = ev?.detail;
      if (!isValidDraftPayload(incoming)) return;
      if (Date.now() >= incoming.expiresAt || isDraftClaimed(incoming.id)) return;
      if (incoming.hostId && incoming.hostId !== host.id) return;
      if (tryDeliverNow(incoming)) return;
      if (pending?.id !== incoming.id) publish(incoming);
    };

    mountedComposerReaders.add(readMounted);
    directHandlers.add(tryDeliverNow);
    const target = getGlobalEventTarget();
    target?.addEventListener?.(BOT_COMPOSER_DRAFT_EVENT, onWindowDraftEvent);
    return () => {
      mountedComposerReaders.delete(readMounted);
      directHandlers.delete(tryDeliverNow);
      target?.removeEventListener?.(BOT_COMPOSER_DRAFT_EVENT, onWindowDraftEvent);
    };
  }, [host.id]);

  const matchesHost = Boolean(draft && (!draft.hostId || draft.hostId === host.id));
  return (
    <>
      <SilentComposerBoundary>
        <CurrentComposerProbe composerRef={mountedComposerRef} />
      </SilentComposerBoundary>
      {knownBotAgentId ? (
        <LiveAgentComposerProbe
          agentId={knownBotAgentId}
          composerRef={liveAgentComposerRef}
        />
      ) : null}
      {matchesHost && draft ? (
        <DeliverDraft
          key={draft.id}
          draft={draft}
          mountedComposerRef={mountedComposerRef}
        />
      ) : null}
    </>
  );
}

function DeliverDraft({
  draft,
  mountedComposerRef,
}: {
  draft: Draft;
  mountedComposerRef: MutableRefObject<PluginComposer | null>;
}) {
  const selector = useMemo<PluginComposerSelector>(
    () => (draft.agentId ? { agentId: draft.agentId } : FOCUSED_SELECTOR),
    [draft.agentId],
  );
  const [resolvedComposer] = useComposers(selector);
  const toast = useToast();
  useEffect(() => {
    if (Date.now() >= draft.expiresAt || isDraftClaimed(draft.id)) return;
    const mountedDuty = isDutyBotComposer(mountedComposerRef.current)
      ? mountedComposerRef.current
      : null;
    const composer = draft.agentId
      ? (resolvedComposer ?? mountedDuty)
      : (mountedDuty ?? (isDutyBotComposer(resolvedComposer) ? resolvedComposer : null));
    if (!composer) return;
    // Claim before inserting so multiple mounted composer contributions can't duplicate it.
    if (!claimDraft(draft)) return;
    try {
      void applyDraftRecord(composer, draft);
      toast.show(
        draft.toastMessage || (draft.attachment ? "已附加引用到观星 Bot" : "已填入观星 Bot 输入框"),
        { variant: "info" },
      );
    } catch (error) {
      toast.error(
        (draft.attachment ? "无法附加引用到观星 Bot：" : "无法填入观星 Bot 输入框：") + String(error),
      );
    }
  }, [draft, mountedComposerRef, resolvedComposer, toast]);
  return null;
}
