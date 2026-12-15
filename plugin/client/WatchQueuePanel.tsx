import {
  type PluginScreenProps,
  useComposers,
  useRpc,
} from "@getpaseo/plugin/client";
import { appendBotHandoffDraft, stageBotHandoffDraft } from "./BotHandoffDraft";
import { formatWatchHandoffMessage } from "../shared/timelineCards";
import {
  Icon,
  Loading,
  Modal,
  ScrollView,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ViewStyle,
} from "react-native";

const QUEUE_PAGE_SIZE = 25;

const NO_OUTLINE_WEB =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0, boxShadow: "none" } as unknown as ViewStyle)
    : undefined;

const WEB_CURSOR_POINTER =
  Platform.OS === "web" ? ({ cursor: "pointer" } as unknown as ViewStyle) : undefined;
import {
  getWatchStateRpc,
  type ProviderOption,
  type WatchDecisionRecord,
  type WatchEventItem,
  type WatchMemoryCategory,
  type WatchMemoryItem,
} from "../shared/contracts";
import { confirmNativeBot } from "./confirmNativeBot";
import { EventCard } from "./EventCard";
import { WatchActionMenu } from "./WatchActionMenu";
import { IconTooltipButton } from "./IconTooltipButton";
import {
  WatchDecisionCard,
  type WatchDecisionAnswerPayload,
} from "./WatchDecisionCard";
import { WatchMemoryPanel } from "./WatchMemoryPanel";
import {
  getActiveProjectFilter,
  getPrimaryLoadingVersion,
  hasOtherPrimaryLoading,
  isActiveDecisionStatus,
  requestLocateBotMessage,
  setPrimaryLoadingActive,
  subscribePrimaryLoading,
  subscribeProjectFilter,
} from "./watchCollabBus";
import { useWatchStore } from "./useWatchStore";
import {
  type ActiveTurnBehavior,
  countWatchEventsForFilter,
  EVENT_FILTER_TABS,
  type EventFilterKey,
  extractErrorMessage,
  filterWatchEvents,
  formatWatchSubscriptionNotice,
} from "./watchTypes";
import {
  animateWebCollapseHeight,
  animateWebRevealHeight,
  prefersReducedMotion,
  stopWebHeightAnimation,
} from "./watchMotion";
import {
  bindWebPasteFiles,
  disableWebScrollAnchoring,
  ensureWatchCardStyles,
  isWebTopTabsMounted,
  navigateWatchHostSurface,
  notifyAndroidActiveWatchEvents,
  notifyAndroidWatchCounts,
  notifyAndroidWatchRoute,
  pickWebReplyAttachments,
  processWebFilesToReplyAttachments,
  subscribeWebTopTabs,
  type PickedReplyAttachment,
  updateWebTopTabsTheme,
} from "./web";

export interface WatchQueuePanelProps extends PluginScreenProps {
  dockMode?: boolean;
  onOpenWatch?: () => void;
  onOpenSettings?: (report: (title: string, err: unknown) => void) => void;
}

// Mutation results and host services can change identity on every render. Keep
// memoized card props stable while dispatching to the last committed handlers.
function useCardAction<Args extends unknown[], Result>(action: (...args: Args) => Result) {
  const latest = useRef(action);
  useLayoutEffect(() => { latest.current = action; }, [action]);
  return useCallback((...args: Args) => latest.current(...args), []);
}

function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function pickSafeDefaultMode(modes: ReadonlyArray<{ id: string }>): string {
  const safePreferred = modes.find((m) => m.id === "auto" || m.id === "default");
  if (safePreferred) return safePreferred.id;
  const nonDangerous = modes.find(
    (m) => m.id !== "full-access" && m.id !== "bypassPermissions",
  );
  return nonDangerous?.id ?? modes[0]?.id ?? "";
}

function matchesWatchProjectFilter(
  projectKey: string | null,
  itemServerId: string | null | undefined,
  itemWorkspaceId: string | null | undefined,
  localServerId: string,
  itemProjectKey?: string | null,
): boolean {
  if (!projectKey) return true;
  if (itemProjectKey && itemProjectKey === projectKey) return true;
  if (!itemWorkspaceId) return false;
  const normalizedServerId =
    !itemServerId || itemServerId === localServerId ? null : itemServerId;
  if (JSON.stringify([normalizedServerId, itemWorkspaceId]) === projectKey) {
    return true;
  }
  return JSON.stringify([itemServerId || null, itemWorkspaceId]) === projectKey;
}

function AnimatedQueueCardSlot({
  entering,
  exiting,
  children,
}: {
  entering: boolean;
  exiting: boolean;
  children: ReactNode;
}) {
  const slotRef = useRef<unknown>(null);
  const prevStateRef = useRef<{ entering: boolean; exiting: boolean }>({
    entering: false,
    exiting: false,
  });

  useLayoutEffect(() => {
    const prev = prevStateRef.current;
    prevStateRef.current = { entering, exiting };
    if (Platform.OS !== "web") return;
    if (exiting && !prev.exiting) {
      animateWebCollapseHeight(slotRef.current, {
        duration: 240,
        layoutOnly: true,
        translateY: -5,
        scale: 0.98,
        fadeStop: 0.42,
      });
    } else if (prev.exiting || (entering && !prev.entering)) {
      animateWebRevealHeight(slotRef.current, {
        duration: 240,
        layoutOnly: true,
      });
    }
  }, [entering, exiting]);

  const slotTestId = exiting
    ? "pw-card-slot-exiting"
    : entering
      ? "pw-card-slot-entering"
      : "pw-card-slot";
  return (
    <View ref={slotRef as never} testID={slotTestId}>
      {children}
    </View>
  );
}

function AnimatedInlineReplySlot({
  open,
  closing,
  onExited,
  style,
  children,
}: {
  open: boolean;
  closing: boolean;
  onExited: () => void;
  style: ViewStyle;
  children: ReactNode;
}) {
  const panelRef = useRef<unknown>(null);
  const prevOpenRef = useRef(open);
  const collapseTokenRef = useRef(0);
  const onExitedRef = useRef(onExited);
  onExitedRef.current = onExited;

  useEffect(() => {
    return () => {
      collapseTokenRef.current += 1;
      stopWebHeightAnimation(panelRef.current);
    };
  }, []);

  useLayoutEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (Platform.OS !== "web") return;
    if (open) {
      collapseTokenRef.current += 1;
      if (!wasOpen) {
        animateWebRevealHeight(panelRef.current, { duration: 220, translateY: -6 });
      }
      return;
    }
    if (closing && wasOpen) {
      const token = ++collapseTokenRef.current;
      const exit = animateWebCollapseHeight(panelRef.current, {
        duration: 185,
        translateY: -4,
        fadeStop: 0.45,
      });
      if (!exit) {
        stopWebHeightAnimation(panelRef.current);
        onExitedRef.current();
      } else {
        void exit.then((finished) => {
          if (finished && collapseTokenRef.current === token && !prevOpenRef.current) {
            onExitedRef.current();
          }
        });
      }
    } else if (!open && !closing) {
      stopWebHeightAnimation(panelRef.current);
    }
  }, [closing, open]);

  const visible = open || closing;
  return (
    <View
      ref={panelRef as never}
      testID={
        open
          ? "pw-inline-reply-panel"
          : closing
            ? "pw-inline-reply-panel-closing"
            : "pw-inline-reply-panel-closed"
      }
      aria-hidden={!open || undefined}
      pointerEvents={open ? undefined : "none"}
      style={visible ? style : styles.inlinePanelClosed}
    >
      {visible ? children : null}
    </View>
  );
}

export function WatchQueuePanel({
  theme,
  host,
  layout,
  navigation,
  dockMode = false,
  onOpenWatch,
  onOpenSettings,
}: WatchQueuePanelProps) {
  const toast = useToast();
  const getWatchState = useRpc(getWatchStateRpc);
  const getWatchStateRef = useRef(getWatchState);
  getWatchStateRef.current = getWatchState;
  const {
    state,
    decisions = [],
    isLoading,
    loadError,
    subscription,
    refetch,
    replyMutation,
    resolvePermissionMutation,
    dismissEventMutation,
    clearHandledMutation,
    ensureNativeBotMutation,
    saveBotPersonaMutation,
    upsertMemoryMutation,
    deleteMemoryMutation,
    answerDecisionMutation,
    dismissDecisionMutation,
  } = useWatchStore(host.id);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const primaryLoadingOwnerId = dockMode ? "watch-queue-dock" : "watch-queue";
  useSyncExternalStore(
    subscribePrimaryLoading,
    getPrimaryLoadingVersion,
    getPrimaryLoadingVersion,
  );
  const otherPrimaryLoading = hasOtherPrimaryLoading(primaryLoadingOwnerId);

  const [filter, setFilter] = useState<EventFilterKey>("pending");
  const [hostFilter, setHostFilter] = useState<string>("all");
  const [visibleCount, setVisibleCount] = useState<number>(QUEUE_PAGE_SIZE);
  const [openDropdown, setOpenDropdown] = useState<"status" | "host" | null>(null);
  const [closingDropdown, setClosingDropdown] = useState<"status" | "host" | null>(null);
  const [dropdownAnchor, setDropdownAnchor] = useState<{
    left: number;
    top: number;
    width: number;
    maxHeight: number;
    align: "left" | "right";
  } | null>(null);
  const [hoveredTrigger, setHoveredTrigger] = useState<"status" | "host" | null>(null);
  const [focusedTrigger, setFocusedTrigger] = useState<"status" | "host" | null>(null);
  const [hoveredDropdownKey, setHoveredDropdownKey] = useState<string | null>(null);
  const [kbdDropdownIndex, setKbdDropdownIndex] = useState<number>(-1);
  const dropdownCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queueRootRef = useRef<unknown>(null);
  const statusBtnRef = useRef<unknown>(null);
  const hostBtnRef = useRef<unknown>(null);
  const [inlineReplyEventId, setInlineReplyEventId] = useState<string | null>(null);
  const [closingInlineReplyEventId, setClosingInlineReplyEventId] = useState<string | null>(null);
  const inlineReplyIdRef = useRef(inlineReplyEventId);
  inlineReplyIdRef.current = inlineReplyEventId;
  const [inlineDraft, setInlineDraft] = useState("");
  const [inlineAttachments, setInlineAttachments] = useState<PickedReplyAttachment[]>([]);
  const [inlineBehavior, setInlineBehavior] = useState<ActiveTurnBehavior>("steer");
  const [inlineInputFocused, setInlineInputFocused] = useState(false);

  const measureDropdownAnchor = useCallback(
    (which: "status" | "host") => {
      if (Platform.OS !== "web") return null;
      const rootEl = queueRootRef.current as {
        getBoundingClientRect?: () => { left: number; top: number; width: number; right: number };
      } | null;
      const btnEl = (which === "status" ? statusBtnRef.current : hostBtnRef.current) as {
        getBoundingClientRect?: () => { left: number; top: number; width: number; right: number; bottom: number };
      } | null;
      const rootRect = rootEl?.getBoundingClientRect?.();
      const btnRect = btnEl?.getBoundingClientRect?.();
      if (!rootRect || !btnRect || rootRect.width <= 0 || btnRect.width <= 0) return null;
      const pad = layout.compact ? 10 : 12;
      const rootW = Math.round(rootRect.width);
      const btnLeft = Math.round(btnRect.left - rootRect.left);
      const btnRight = Math.round(btnRect.right - rootRect.left);
      const btnW = Math.round(btnRect.width);
      const maxAvail = Math.max(1, rootW - pad * 2);
      const width = Math.min(maxAvail, Math.max(btnW, 188));
      const left =
        which === "host"
          ? Math.max(pad, Math.min(rootW - pad - width, btnRight - width))
          : Math.max(pad, Math.min(rootW - pad - width, btnLeft));
      const vh = (globalThis as unknown as { innerHeight?: number }).innerHeight ?? 768;
      const below = vh - btnRect.bottom - 12;
      const above = btnRect.top - 12;
      const flip = below < 170 && above > below;
      const maxHeight = Math.max(1, Math.min(360, flip ? above : below));
      const top = flip ? btnRect.top - rootRect.top - 4 - maxHeight : btnRect.bottom - rootRect.top + 4;
      return {
        maxHeight,
        left,
        top,
        width,
        align: which === "host" ? ("right" as const) : ("left" as const),
      };
    },
    [layout.compact],
  );

  const openDropdownRef = useRef(openDropdown);
  openDropdownRef.current = openDropdown;
  const closeDropdownSmooth = useCallback((immediate = false) => {
    const current = openDropdownRef.current;
    if (current && !immediate) ((current === "status" ? statusBtnRef : hostBtnRef).current as { focus?(): void } | null)?.focus?.();
    if (dropdownCloseTimerRef.current) {
      clearTimeout(dropdownCloseTimerRef.current);
      dropdownCloseTimerRef.current = null;
    }
    setHoveredDropdownKey(null);
    setKbdDropdownIndex(-1);
    setOpenDropdown((prev) => {
      if (!prev) return null;
      if (immediate || Platform.OS !== "web" || prefersReducedMotion()) {
        setClosingDropdown(null);
      } else {
        setClosingDropdown(prev);
        dropdownCloseTimerRef.current = setTimeout(() => {
          dropdownCloseTimerRef.current = null;
          setClosingDropdown(null);
        }, 175);
      }
      return null;
    });
  }, []);

  const toggleDropdown = useCallback(
    (which: "status" | "host") => {
      if (dropdownCloseTimerRef.current) {
        clearTimeout(dropdownCloseTimerRef.current);
        dropdownCloseTimerRef.current = null;
      }
      setClosingDropdown(null);
      setHoveredDropdownKey(null);
      setKbdDropdownIndex(-1);
      setOpenDropdown((prev) => {
        if (prev === which) {
          if (Platform.OS === "web" && !prefersReducedMotion()) {
            setClosingDropdown(which);
            dropdownCloseTimerRef.current = setTimeout(() => {
              dropdownCloseTimerRef.current = null;
              setClosingDropdown(null);
            }, 175);
          }
          return null;
        }
        const anchor = measureDropdownAnchor(which);
        if (anchor) setDropdownAnchor(anchor);
        return which;
      });
    },
    [measureDropdownAnchor],
  );

  const closeInlineReplySmooth = useCallback((closingId: string | null) => {
    inlineReplyIdRef.current = null;
    setInlineReplyEventId(null);
    setClosingInlineReplyEventId(closingId && Platform.OS === "web" && !prefersReducedMotion() ? closingId : null);
  }, []);

  useEffect(() => {
    if (!inlineReplyEventId || Platform.OS !== "web") return;
    type ReplyNode = { closest?(query: string): ReplyNode | null; previousElementSibling?: { querySelector?(query: string): { focus?(): void } | null } };
    type EscapeEvent = { key?: string; target?: ReplyNode; preventDefault?(): void };
    const g = globalThis as unknown as {
      addEventListener(type: string, handler: (event: EscapeEvent) => void): void;
      removeEventListener(type: string, handler: (event: EscapeEvent) => void): void;
    };
    const escape = (event: EscapeEvent) => {
      if (event.key !== "Escape") return;
      const panel = event.target?.closest?.('[data-testid="pw-inline-reply-panel"]');
      if (!panel) return;
      event.preventDefault?.();
      panel.previousElementSibling?.querySelector?.('[aria-label^="直接回复"], [data-testid="pw-overflow-trigger"]')?.focus?.();
      closeInlineReplySmooth(inlineReplyEventId);
    };
    g.addEventListener("keydown", escape);
    return () => g.removeEventListener("keydown", escape);
  }, [closeInlineReplySmooth, inlineReplyEventId]);

  useEffect(() => {
    return () => {
      if (dropdownCloseTimerRef.current) clearTimeout(dropdownCloseTimerRef.current);
      setPrimaryLoadingActive(primaryLoadingOwnerId, false);
    };
  }, [primaryLoadingOwnerId]);

  const showInitialBodyLoading = isLoading && !state && !otherPrimaryLoading;
  useEffect(() => {
    setPrimaryLoadingActive(primaryLoadingOwnerId, showInitialBodyLoading);
  }, [primaryLoadingOwnerId, showInitialBodyLoading]);

  const handleManualRefresh = useCallback(() => {
    if (manualRefreshing) return;
    setManualRefreshing(true);
    void Promise.resolve(refetch()).finally(() => {
      setManualRefreshing(false);
    });
  }, [manualRefreshing, refetch]);
  const scrollRef = useRef<unknown>(null);
  const inlineBoxRef = useRef<unknown>(null);
  const inlineInputRef = useRef<unknown>(null);
  const draftSessionRef = useRef<{ hostId: string; eventId: string | null; gen: number }>({
    hostId: host.id,
    eventId: null,
    gen: 0,
  });
  const botHandoffAttempt = useRef(0);
  const [resolvingMap, setResolvingMap] = useState<Record<string, "allow" | "deny">>({});
  const [dismissingMap, setDismissingMap] = useState<Record<string, boolean>>({});
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [personaOpen, setPersonaOpen] = useState(false);
  const [personaDraft, setPersonaDraft] = useState("");
  const [providerOptions, setProviderOptions] = useState<ProviderOption[]>([]);
  const [providerDraft, setProviderDraft] = useState("");
  const [modelDraft, setModelDraft] = useState("");
  const [modeDraft, setModeDraft] = useState("");
  const [loadingProviders, setLoadingProviders] = useState(false);
  const [deletingMemoryId, setDeletingMemoryId] = useState<string | null>(null);

  const botAgentId = state?.botStatus.botAgentId ?? null;
  // Never fall back to `{ focused: true }`: only bind to the verified Duty Bot agent composer.
  const botSelector = useMemo(
    () => ({ agentId: botAgentId ?? "__paseo_watch_no_bot__" } as const),
    [botAgentId],
  );
  const botComposers = useComposers(botSelector);
  const currentBot = useRef({ botAgentId, composer: botComposers[0] });
  const handoffSource = useRef({ mounted: false, generation: 0 });
  useLayoutEffect(() => {
    handoffSource.current.mounted = true;
    return () => {
      handoffSource.current.mounted = false;
      handoffSource.current.generation++;
    };
  }, [host.id]);
  useLayoutEffect(() => {
    currentBot.current = { botAgentId, composer: botComposers[0] };
  }, [botAgentId, botComposers]);


  useEffect(() => {
    draftSessionRef.current = {
      hostId: host.id,
      eventId: null,
      gen: draftSessionRef.current.gen + 1,
    };
    setInlineReplyEventId(null);
    setClosingInlineReplyEventId(null);
    setInlineDraft("");
    setInlineAttachments([]);
    setCardErrors({});
  }, [host.id]);

  useEffect(() => {
    const events = state?.events;
    if (!events) return;
    setCardErrors((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      const liveIds = new Set(events.map((e) => e.id));
      const kept = keys.filter((id) => liveIds.has(id)).slice(-64);
      if (kept.length === keys.length) return prev;
      const next: Record<string, string> = {};
      for (const id of kept) next[id] = prev[id]!;
      return next;
    });
  }, [state?.events]);

  const personaModalEditedRef = useRef(false);
  useEffect(() => {
    if (!personaOpen) {
      personaModalEditedRef.current = false;
      return;
    }
    personaModalEditedRef.current = false;
    setPersonaDraft(state?.botStatus.persona ?? "");
    setProviderDraft(state?.botStatus.provider ?? "");
    setModelDraft(state?.botStatus.model ?? "");
    setModeDraft(state?.botStatus.modeId ?? "");
    let cancelled = false;
    setLoadingProviders(true);
    setProviderOptions([]);
    void getWatchStateRef.current({ includeProviders: true })
      .then((full) => {
        if (cancelled) return;
        setProviderOptions(full.providers);
        if (!personaModalEditedRef.current && typeof full.botStatus?.persona === "string") {
          setPersonaDraft(full.botStatus.persona);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingProviders(false);
      });
    return () => {
      cancelled = true;
    };
    // Intentionally initialize only when the modal opens so background stream refreshes preserve user draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host.id, personaOpen]);

  const activeProviderOption = useMemo(
    () => providerOptions.find((p) => p.id === providerDraft) ?? null,
    [providerDraft, providerOptions],
  );

  const events = state?.events ?? [];
  const unreadCount = state?.unreadCount ?? 0;
  const webTopTabsActive = useSyncExternalStore(
    subscribeWebTopTabs, isWebTopTabsMounted, () => false,
  );
  const activeProjectKey = useSyncExternalStore(
    subscribeProjectFilter,
    () => (dockMode ? null : getActiveProjectFilter(host.id)),
    () => null,
  );

  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles(theme.colors);
    disableWebScrollAnchoring(scrollRef.current);
  }, [theme.colors]);


  // Allow pasting screenshots/files directly into the inline card reply composer on web.
  useEffect(() => {
    if (Platform.OS !== "web" || !inlineReplyEventId) return;
    const snap = { ...draftSessionRef.current };
    return bindWebPasteFiles(inlineBoxRef.current, (files) => {
      void processWebFilesToReplyAttachments(files).then(({ items, errors }) => {
        const cur = draftSessionRef.current;
        if (cur.gen !== snap.gen || cur.hostId !== snap.hostId || cur.eventId !== snap.eventId) {
          return;
        }
        if (items.length > 0) {
          setInlineAttachments((prev) => [...prev, ...items].slice(0, 8));
        }
        if (errors.length > 0) {
          toast.error(errors[0]!);
        }
      });
    });
  }, [inlineReplyEventId, toast]);

  // Auto-scroll and focus the inline reply input whenever a card's Reply button opens it.
  useEffect(() => {
    if (!inlineReplyEventId) return;
    let cancelled = false;
    const locateAndFocus = () => {
      if (cancelled) return;
      const box = inlineBoxRef.current as {
        scrollIntoView?: (opts: { block?: string; behavior?: string }) => void;
        querySelector?: (sel: string) => {
          focus?: (opts?: { preventScroll?: boolean }) => void;
          value?: string;
          setSelectionRange?: (start: number, end: number) => void;
        } | null;
      } | null;
      const inputEl = inlineInputRef.current as {
        focus?: (opts?: { preventScroll?: boolean }) => void;
        setSelectionRange?: (start: number, end: number) => void;
        value?: string;
      } | null;

      if (Platform.OS === "web") {
        try {
          box?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
        } catch {
          // Ignore scroll fallback errors on older webviews.
        }
      }

      const targetInput =
        typeof inputEl?.focus === "function"
          ? inputEl
          : box?.querySelector?.("textarea,input") ?? null;
      if (targetInput && typeof targetInput.focus === "function") {
        try {
          targetInput.focus({ preventScroll: true });
        } catch {
          targetInput.focus();
        }
        if (typeof targetInput.setSelectionRange === "function" && typeof targetInput.value === "string") {
          const len = targetInput.value.length;
          targetInput.setSelectionRange(len, len);
        }
      }
    };

    const timer = setTimeout(locateAndFocus, 24);
    const raf =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(() => locateAndFocus())
        : 0;
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (raf && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(raf);
      }
    };
  }, [inlineReplyEventId]);

  useEffect(() => {
    updateWebTopTabsTheme(theme.colors);
  }, [theme.colors]);

  useEffect(() => {
    notifyAndroidWatchRoute(host.id, state?.botStatus.botWorkspaceId, unreadCount);
    notifyAndroidWatchCounts(state?.counts, { serverId: host.id, hostLabel: host.label });
    notifyAndroidActiveWatchEvents(state?.events);
  }, [host.id, host.label, state?.botStatus.botWorkspaceId, state?.counts, state?.events, unreadCount]);
  const monitoredHosts = useMemo(
    () => state?.counts.hosts ?? [],
    [state?.counts.hosts],
  );
  const localServerId = useMemo(
    () => monitoredHosts.find((h) => h.authoritative)?.serverId ?? host.id,
    [host.id, monitoredHosts],
  );
  const openDecisions = useMemo(
    () => decisions.filter((item) => isActiveDecisionStatus(item.status)),
    [decisions],
  );
  const projectScopedDecisions = useMemo(() => {
    if (!activeProjectKey) return openDecisions;
    return openDecisions.filter((item) =>
      matchesWatchProjectFilter(
        activeProjectKey,
        item.serverId,
        item.workspaceId,
        localServerId,
        item.projectKey,
      ),
    );
  }, [activeProjectKey, localServerId, openDecisions]);
  const hostScopedDecisions = useMemo(() => {
    if (hostFilter === "all") return projectScopedDecisions;
    return projectScopedDecisions.filter((item) => (item.serverId ?? localServerId) === hostFilter);
  }, [hostFilter, localServerId, projectScopedDecisions]);
  const visibleDecisions = useMemo(
    () => (filter === "pending" || filter === "all" ? hostScopedDecisions : []),
    [filter, hostScopedDecisions],
  );
  const totalAttentionCount = unreadCount + openDecisions.length;
  const hostLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const h of monitoredHosts) {
      map.set(h.serverId, h.hostLabel);
    }
    return map;
  }, [monitoredHosts]);
  const allHostScopedEvents = useMemo(() => {
    if (hostFilter === "all") return events;
    return events.filter((item) => {
      const sid = item.serverId ?? localServerId;
      return sid === hostFilter;
    });
  }, [events, hostFilter, localServerId]);
  const hostScopedEvents = useMemo(() => {
    if (!activeProjectKey) return allHostScopedEvents;
    return allHostScopedEvents.filter((item) =>
      matchesWatchProjectFilter(
        activeProjectKey,
        item.serverId,
        item.workspaceId,
        localServerId,
      ),
    );
  }, [activeProjectKey, allHostScopedEvents, localServerId]);
  const filteredEvents = useMemo(
    () => filterWatchEvents(hostScopedEvents, filter),
    [filter, hostScopedEvents],
  );
  useEffect(() => {
    setVisibleCount(QUEUE_PAGE_SIZE);
  }, [activeProjectKey, filter, host.id, hostFilter]);
  const visibleEvents = useMemo(
    () => (filteredEvents.length > visibleCount ? filteredEvents.slice(0, visibleCount) : filteredEvents),
    [filteredEvents, visibleCount],
  );
  const remainingCount = Math.max(0, filteredEvents.length - visibleEvents.length);
  const handledCount = useMemo(
    () => allHostScopedEvents.reduce((acc, item) => acc + (item.handled ? 1 : 0), 0),
    [allHostScopedEvents],
  );

  // One-shot enter (for genuinely newly arriving IDs only) & smooth in-place exit convergence
  // so existing cards stay 100% DOM-stable across polls/refreshes with zero animation replay or flicker.
  const queueScopeSig = `${host.id}|${filter}|${hostFilter}|${activeProjectKey ?? ""}`;
  const prevDecisionsRef = useRef<{ scope: string; items: WatchDecisionRecord[]; seeded: boolean }>({
    scope: queueScopeSig,
    items: [],
    seeded: false,
  });
  const [exitingDecisions, setExitingDecisions] = useState<
    Array<{ scope: string; item: WatchDecisionRecord; index: number }>
  >([]);
  const [enteringDecisionIds, setEnteringDecisionIds] = useState<Set<string>>(() => new Set());
  const decisionExitTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const decisionEnterTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const prevEventsRef = useRef<{ scope: string; items: WatchEventItem[]; seeded: boolean }>({
    scope: queueScopeSig,
    items: [],
    seeded: false,
  });
  const [exitingEvents, setExitingEvents] = useState<
    Array<{ item: WatchEventItem; index: number }>
  >([]);
  const [enteringEventIds, setEnteringEventIds] = useState<Set<string>>(() => new Set());
  const eventExitTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const eventEnterTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const decisionTimers = decisionExitTimersRef.current;
    const decisionEnterTimers = decisionEnterTimersRef.current;
    const eventTimers = eventExitTimersRef.current;
    const eventEnterTimers = eventEnterTimersRef.current;
    return () => {
      for (const t of decisionTimers.values()) clearTimeout(t);
      decisionTimers.clear();
      for (const t of decisionEnterTimers.values()) clearTimeout(t);
      decisionEnterTimers.clear();
      for (const t of eventTimers.values()) clearTimeout(t);
      eventTimers.clear();
      for (const t of eventEnterTimers.values()) clearTimeout(t);
      eventEnterTimers.clear();
    };
  }, []);

  useEffect(() => {
    const prev = prevDecisionsRef.current;
    const scopeChanged = prev.scope !== queueScopeSig;
    const wasSeeded = !scopeChanged && prev.seeded;
    const nowSeeded = wasSeeded || Boolean(state);
    prevDecisionsRef.current = { scope: queueScopeSig, items: visibleDecisions, seeded: nowSeeded };

    if (scopeChanged || Platform.OS !== "web" || prefersReducedMotion()) {
      for (const t of decisionExitTimersRef.current.values()) clearTimeout(t);
      decisionExitTimersRef.current.clear();
      for (const t of decisionEnterTimersRef.current.values()) clearTimeout(t);
      decisionEnterTimersRef.current.clear();
      setExitingDecisions([]);
      setEnteringDecisionIds((cur) => (cur.size === 0 ? cur : new Set()));
      return;
    }

    const prevIds = new Set(prev.items.map((d) => d.id));
    const currentIds = new Set(visibleDecisions.map((d) => d.id));

    if (wasSeeded) {
      const newlyArrived = visibleDecisions.filter(
        (d) => !prevIds.has(d.id) && !decisionEnterTimersRef.current.has(d.id),
      );
      if (newlyArrived.length > 0) {
        setEnteringDecisionIds((cur) => {
          const next = new Set(cur);
          for (const d of newlyArrived) next.add(d.id);
          return next;
        });
        for (const d of newlyArrived) {
          const id = d.id;
          const timer = setTimeout(() => {
            decisionEnterTimersRef.current.delete(id);
            setEnteringDecisionIds((cur) => {
              if (!cur.has(id)) return cur;
              const next = new Set(cur);
              next.delete(id);
              return next;
            });
          }, 250);
          decisionEnterTimersRef.current.set(id, timer);
        }
      }
    }

    setExitingDecisions((cur) => {
      const kept = cur.filter((entry) => !currentIds.has(entry.item.id));
      for (const entry of cur) {
        if (currentIds.has(entry.item.id)) {
          const t = decisionExitTimersRef.current.get(entry.item.id);
          if (t) {
            clearTimeout(t);
            decisionExitTimersRef.current.delete(entry.item.id);
          }
        }
      }
      const added: typeof cur = [];
      prev.items.forEach((item, index) => {
        if (!currentIds.has(item.id) && !kept.some((k) => k.item.id === item.id)) {
          added.push({ scope: queueScopeSig, item, index });
          const timer = setTimeout(() => {
            decisionExitTimersRef.current.delete(item.id);
            setExitingDecisions((list) => list.filter((x) => x.item.id !== item.id));
          }, 250);
          decisionExitTimersRef.current.set(item.id, timer);
        }
      });
      if (added.length === 0) return kept.length === cur.length ? cur : kept;
      return [...kept, ...added];
    });
  }, [queueScopeSig, state, visibleDecisions]);

  useEffect(() => {
    const prev = prevEventsRef.current;
    const scopeChanged = prev.scope !== queueScopeSig;
    const wasSeeded = !scopeChanged && prev.seeded;
    const nowSeeded = wasSeeded || Boolean(state);
    prevEventsRef.current = { scope: queueScopeSig, items: visibleEvents, seeded: nowSeeded };

    if (scopeChanged || Platform.OS !== "web" || prefersReducedMotion()) {
      for (const t of eventExitTimersRef.current.values()) clearTimeout(t);
      eventExitTimersRef.current.clear();
      for (const t of eventEnterTimersRef.current.values()) clearTimeout(t);
      eventEnterTimersRef.current.clear();
      setExitingEvents([]);
      setEnteringEventIds((cur) => (cur.size === 0 ? cur : new Set()));
      return;
    }

    const prevIds = new Set(prev.items.map((e) => e.id));
    const currentIds = new Set(visibleEvents.map((e) => e.id));

    if (wasSeeded) {
      const newlyArrived = visibleEvents.filter(
        (e) => !prevIds.has(e.id) && !eventEnterTimersRef.current.has(e.id),
      );
      if (newlyArrived.length > 0) {
        setEnteringEventIds((cur) => {
          const next = new Set(cur);
          for (const e of newlyArrived) next.add(e.id);
          return next;
        });
        for (const e of newlyArrived) {
          const id = e.id;
          const timer = setTimeout(() => {
            eventEnterTimersRef.current.delete(id);
            setEnteringEventIds((cur) => {
              if (!cur.has(id)) return cur;
              const next = new Set(cur);
              next.delete(id);
              return next;
            });
          }, 250);
          eventEnterTimersRef.current.set(id, timer);
        }
      }
    }

    setExitingEvents((cur) => {
      const kept = cur.filter((entry) => !currentIds.has(entry.item.id));
      for (const entry of cur) {
        if (currentIds.has(entry.item.id)) {
          const t = eventExitTimersRef.current.get(entry.item.id);
          if (t) {
            clearTimeout(t);
            eventExitTimersRef.current.delete(entry.item.id);
          }
        }
      }
      const added: Array<{ item: WatchEventItem; index: number }> = [];
      prev.items.forEach((item, index) => {
        if (!currentIds.has(item.id) && !kept.some((k) => k.item.id === item.id)) {
          added.push({ item, index });
          const timer = setTimeout(() => {
            eventExitTimersRef.current.delete(item.id);
            setExitingEvents((list) => list.filter((x) => x.item.id !== item.id));
          }, 250);
          eventExitTimersRef.current.set(item.id, timer);
        }
      });
      if (added.length === 0) return kept.length === cur.length ? cur : kept;
      return [...kept, ...added];
    });
  }, [queueScopeSig, state, visibleEvents]);

  const renderedDecisions = useMemo(() => {
    if (exitingDecisions.length === 0) {
      return visibleDecisions.map((item) => ({ item, exiting: false }));
    }
    const list = visibleDecisions.map((item) => ({ item, exiting: false }));
    const sortedExiting = [...exitingDecisions].sort((a, b) => a.index - b.index);
    for (const entry of sortedExiting) {
      if (entry.scope !== queueScopeSig) continue;
      const pos = Math.max(0, Math.min(list.length, entry.index));
      list.splice(pos, 0, { item: entry.item, exiting: true });
    }
    return list;
  }, [exitingDecisions, queueScopeSig, visibleDecisions]);

  const renderedEvents = useMemo(() => {
    if (exitingEvents.length === 0) {
      return visibleEvents.map((item) => ({ item, exiting: false }));
    }
    const list = visibleEvents.map((item) => ({ item, exiting: false }));
    const sortedExiting = [...exitingEvents].sort((a, b) => a.index - b.index);
    for (const entry of sortedExiting) {
      const pos = Math.max(0, Math.min(list.length, entry.index));
      list.splice(pos, 0, { item: entry.item, exiting: true });
    }
    return list;
  }, [exitingEvents, visibleEvents]);

  useEffect(() => {
    if (hostFilter !== "all" && monitoredHosts.length > 0 && !monitoredHosts.some((h) => h.serverId === hostFilter)) {
      setHostFilter("all");
    }
  }, [hostFilter, monitoredHosts]);

  // Keep queue dropdown menu anchored flush to its trigger button on resize and handle keyboard arrow/Enter/Escape nav.
  useEffect(() => {
    if (Platform.OS !== "web" || !openDropdown) return;
    const syncAnchor = () => {
      const anchor = measureDropdownAnchor(openDropdown);
      if (anchor) setDropdownAnchor(anchor);
    };
    syncAnchor();
    const g = globalThis as unknown as {
      addEventListener?: (t: string, fn: (ev: { key?: string; preventDefault?: () => void }) => void) => void;
      removeEventListener?: (t: string, fn: (ev: { key?: string; preventDefault?: () => void }) => void) => void;
    };
    const root = queueRootRef.current as { querySelectorAll?(selector: string): ArrayLike<{ focus?(): void; click?(): void; scrollIntoView?(options: { block: string }): void }> } | null;
    const items = () => Array.from(root?.querySelectorAll?.('[data-testid="pw-queue-dropdown-menu"] [role="option"]') ?? []);
    const move = (index: number) => {
      const node = items()[index];
      setHoveredDropdownKey(null);
      setKbdDropdownIndex(index);
      node?.focus?.();
      node?.scrollIntoView?.({ block: "nearest" });
    };
    const itemCount = openDropdown === "status" ? EVENT_FILTER_TABS.length : 1 + monitoredHosts.length;
    const onKeyDown = (ev: { key?: string; preventDefault?: () => void }) => {
      const key = ev.key;
      if (key === "Escape") {
        ev.preventDefault?.();
        closeDropdownSmooth();
        return;
      }
      if (itemCount <= 0) return;
      if (key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End") {
        ev.preventDefault?.();
        move(key === "Home" ? 0 : key === "End" ? itemCount - 1 : key === "ArrowDown"
          ? (kbdDropdownIndex + 1) % itemCount
          : (kbdDropdownIndex < 0 ? itemCount - 1 : (kbdDropdownIndex - 1 + itemCount) % itemCount));
      } else if ((key === "Enter" || key === " ") && kbdDropdownIndex >= 0) {
        ev.preventDefault?.();
        items()[kbdDropdownIndex]?.click?.();
      }
    };
    g.addEventListener?.("resize", syncAnchor);
    g.addEventListener?.("keydown", onKeyDown);
    return () => {
      g.removeEventListener?.("resize", syncAnchor);
      g.removeEventListener?.("keydown", onKeyDown);
    };
  }, [closeDropdownSmooth, kbdDropdownIndex, measureDropdownAnchor, monitoredHosts, openDropdown]);

  const canOpenAgent = Boolean(navigation?.openAgent);

  const handleResolvePermission = useCardAction(
    async (event: WatchEventItem, decision: "allow" | "deny") => {
      if (!event.permission) return;
      setResolvingMap((prev) => ({ ...prev, [event.id]: decision }));
      setCardErrors((prev) => {
        const next = { ...prev };
        delete next[event.id];
        return next;
      });
      try {
        const result = await resolvePermissionMutation.mutateAsync({
          agentId: event.agentId,
          serverId: event.serverId ?? undefined,
          requestId: event.permission.requestId,
          decision,
          eventId: event.id,
        });
        if (!result.ok) {
          setCardErrors((prev) => ({
            ...prev,
            [event.id]: result.error ?? "权限处理失败",
          }));
          return;
        }
        toast.show(decision === "allow" ? "已批准权限请求" : "已拒绝权限请求", {
          variant: "success",
        });
      } catch (err) {
        setCardErrors((prev) => ({
          ...prev,
          [event.id]: extractErrorMessage(err, "权限处理失败"),
        }));
      } finally {
        setResolvingMap((prev) => {
          const next = { ...prev };
          delete next[event.id];
          return next;
        });
      }
    },
  );

  const handleToggleHandled = useCardAction(
    async (event: WatchEventItem) => {
      setDismissingMap((prev) => ({ ...prev, [event.id]: true }));
      try {
        const result = await dismissEventMutation.mutateAsync({
          eventId: event.id,
          handled: !event.handled,
        });
        if (!result.ok) throw new Error("更新状态失败，请刷新后重试");
      } catch (err) {
        setCardErrors((prev) => ({
          ...prev,
          [event.id]: extractErrorMessage(err, "更新状态失败"),
        }));
      } finally {
        setDismissingMap((prev) => {
          const next = { ...prev };
          delete next[event.id];
          return next;
        });
      }
    },
  );

  const handleClearHandled = useCallback(async () => {
    try {
      const res = await clearHandledMutation.mutateAsync({
        serverId: hostFilter === "all" ? null : hostFilter,
      });
      if (res.ok && res.removedCount > 0) {
        toast.show(`已清理 ${res.removedCount} 条已处理记录`, { variant: "info" });
      }
    } catch (err) {
      toast.error(extractErrorMessage(err, "清理失败"));
    }
  }, [clearHandledMutation, hostFilter, toast]);

  const handlePickInlineAttachments = useCallback(async () => {
    const snap = { ...draftSessionRef.current };
    const { items, errors } = await pickWebReplyAttachments();
    const cur = draftSessionRef.current;
    if (cur.gen !== snap.gen || cur.hostId !== snap.hostId || cur.eventId !== snap.eventId) {
      return;
    }
    if (items.length > 0) {
      setInlineAttachments((prev) => [...prev, ...items].slice(0, 8));
    }
    if (errors.length > 0) {
      toast.error(errors[0]!);
    }
  }, [toast]);

  const handleInlineReplySubmit = useCallback(
    async (event: WatchEventItem) => {
      const trimmed = inlineDraft.trim();
      const hasAttachments = inlineAttachments.length > 0;
      if ((!trimmed && !hasAttachments) || replyMutation.isPending) return;
      setCardErrors((prev) => {
        const next = { ...prev };
        delete next[event.id];
        return next;
      });
      const images = inlineAttachments
        .filter((a) => a.kind === "image" && a.dataBase64)
        .map((a) => ({ data: a.dataBase64!, mimeType: a.mimeType, name: a.name }));
      const files = inlineAttachments
        .filter((a) => a.kind === "file" && (a.dataBase64 || typeof a.textContent === "string"))
        .map((a) => ({
          fileName: a.name,
          mimeType: a.mimeType,
          size: a.size,
          ...(a.dataBase64 ? { dataBase64: a.dataBase64 } : {}),
          ...(typeof a.textContent === "string" ? { textContent: a.textContent } : {}),
        }));
      try {
        const res = await replyMutation.mutateAsync({
          agentId: event.agentId,
          serverId: event.serverId ?? undefined,
          message: trimmed,
          eventId: event.id,
          activeTurnBehavior: inlineBehavior,
          ...(images.length > 0 ? { images } : {}),
          ...(files.length > 0 ? { files } : {}),
        });
        if (!res.ok) {
          setCardErrors((prev) => ({ ...prev, [event.id]: res.error ?? "发送失败" }));
          return;
        }
        draftSessionRef.current = {
          hostId: host.id,
          eventId: null,
          gen: draftSessionRef.current.gen + 1,
        };
        setInlineDraft("");
        setInlineAttachments([]);
        closeInlineReplySmooth(event.id);
        toast.show(`已回复 ${event.agentTitle}`, { variant: "success" });
      } catch (err) {
        setCardErrors((prev) => ({
          ...prev,
          [event.id]: extractErrorMessage(err, "发送失败"),
        }));
      }
    },
    [closeInlineReplySmooth, host.id, inlineAttachments, inlineBehavior, inlineDraft, replyMutation, toast],
  );

  const handleHandToNativeBot = useCardAction(
    async (event: WatchEventItem) => {
      const attempt = ++botHandoffAttempt.current;
      const { generation } = handoffSource.current;
      const isCurrent = () => handoffSource.current.mounted && handoffSource.current.generation === generation &&
        attempt === botHandoffAttempt.current;
      let cancelDraft: (() => void) | undefined;
      try {
        const { botAgentId: targetBotId } = await confirmNativeBot(ensureNativeBotMutation.mutateAsync);
        if (!isCurrent()) return;
        const promptSnippet = formatWatchHandoffMessage(event);
        const targetComposer = targetBotId === currentBot.current.botAgentId ? currentBot.current.composer : undefined;
        if (targetComposer) {
          await appendBotHandoffDraft(targetComposer, promptSnippet);
          if (isCurrent()) toast.show("已填入观星 Bot 输入框", { variant: "info" });
          return;
        }
        if (targetBotId && navigation?.openAgent) {
          cancelDraft = stageBotHandoffDraft(host.id, targetBotId, promptSnippet);
          await navigation.openAgent({ agentId: targetBotId, serverId: host.id, focusHost: true });
          if (isCurrent()) toast.show("已切换到星台对话", { variant: "info" });
        } else {
          throw new Error("当前客户端不支持直接跳转到原生对话。");
        }
      } catch (err) {
        cancelDraft?.();
        if (!isCurrent()) return;
        toast.error(extractErrorMessage(err, "转交观星 Bot 失败"));
      }
    },
  );

  const handleSavePersona = useCallback(
    async (recreateBot: boolean) => {
      try {
        const providerChanged =
          Boolean(providerDraft) &&
          (providerDraft !== (state?.botStatus.provider ?? "") ||
            modelDraft !== (state?.botStatus.model ?? "") ||
            modeDraft !== (state?.botStatus.modeId ?? ""));

        const res = await saveBotPersonaMutation.mutateAsync({
          persona: personaDraft,
          recreateBot: recreateBot || providerChanged,
          ...(providerChanged
            ? {
                provider: providerDraft,
                model: modelDraft,
                modeId: modeDraft,
                thinkingOptionId: state?.botStatus.thinkingOptionId ?? "",
              }
            : {}),
        });
        if (!res.ok) {
          toast.error("设定未能应用，请检查当前配置后重试。");
          return;
        }
        setPersonaOpen(false);
        toast.show(
          recreateBot || providerChanged
            ? "已保存，已在新会话中应用"
            : "Bot 设定已保存，将用于下次新会话",
          { variant: "success" },
        );
        if ((recreateBot || providerChanged) && navigation?.openAgent) {
          const { botAgentId: targetBotId } = await confirmNativeBot(ensureNativeBotMutation.mutateAsync);
          if (draftSessionRef.current.hostId === host.id) {
            await navigation.openAgent({ agentId: targetBotId, serverId: host.id, focusHost: true });
          }
        }
      } catch (err) {
        toast.error("设定未能保存，草稿已保留。请重试。");
      }
    },
    [
      ensureNativeBotMutation,
      host.id,
      modeDraft,
      modelDraft,
      navigation,
      personaDraft,
      providerDraft,
      saveBotPersonaMutation,
      state?.botStatus.modeId,
      state?.botStatus.model,
      state?.botStatus.provider,
      state?.botStatus.thinkingOptionId,
      toast,
    ],
  );

  const handleToggleHandledSync = useCallback(
    (item: WatchEventItem) => {
      void handleToggleHandled(item);
    },
    [handleToggleHandled],
  );

  const handleResolvePermissionSync = useCallback(
    (item: WatchEventItem, decision: "allow" | "deny") => {
      void handleResolvePermission(item, decision);
    },
    [handleResolvePermission],
  );

  const handleFocusBotSync = useCallback(
    (item: WatchEventItem) => {
      void handleHandToNativeBot(item);
    },
    [handleHandToNativeBot],
  );

  const handleAnswerDecision = useCardAction(
    async (decision: WatchDecisionRecord, payload: WatchDecisionAnswerPayload) => {
      if (!answerDecisionMutation?.mutateAsync) {
        throw new Error("当前环境暂不支持决策回复");
      }
      const res = await answerDecisionMutation.mutateAsync({
        decisionId: decision.id,
        ...(payload.optionId ? { optionId: payload.optionId } : {}),
        ...(payload.replyText ? { replyText: payload.replyText } : {}),
      });
      if (!res.ok) {
        throw new Error(res.error ?? "提交决策回复失败，请重试");
      }
      toast.show(
        res.decision?.status === "resolving"
          ? "已提交回复，等待观星 Bot 确认"
          : "已回复并关闭决策",
        { variant: "success" },
      );
    },
  );

  const handleDismissDecision = useCardAction(
    async (decision: WatchDecisionRecord) => {
      if (!dismissDecisionMutation?.mutateAsync) {
        throw new Error("当前环境暂不支持忽略决策");
      }
      const res = await dismissDecisionMutation.mutateAsync({
        decisionId: decision.id,
      });
      if (!res.ok) {
        throw new Error(res.error ?? "关闭决策失败，请重试");
      }
      toast.show("已忽略该待决策项", { variant: "info" });
    },
  );

  const handleLocateDecisionSource = useCardAction(
    (decision: WatchDecisionRecord) => {
      if (!decision.sourceMessageId) return;
      requestLocateBotMessage({
        hostId: host.id,
        messageId: decision.sourceMessageId,
        projectKey: decision.projectKey,
      });
      if (!dockMode && onOpenWatch) {
        onOpenWatch();
      }
    },
  );

  const handleAnswerQuestion = useCardAction(
    async (item: WatchEventItem, answers: Record<string, string>) => {
      const result = await replyMutation.mutateAsync({
        agentId: item.agentId,
        serverId: item.serverId ?? undefined,
        eventId: item.id,
        questionRequestId: item.permission!.requestId,
        answers,
        message: "",
      });
      if (!result.ok) throw new Error(result.error ?? "回答提交失败，请重试");
      toast.show("已回答问题", { variant: "success" });
    },
  );

  const handleReplyTarget = useCallback(
    (item: WatchEventItem) => {
      const open = inlineReplyIdRef.current;
      const next = open === item.id ? null : item.id;
      draftSessionRef.current = { hostId: host.id, eventId: next, gen: draftSessionRef.current.gen + 1 };
      if (next) {
        setClosingInlineReplyEventId(null);
        inlineReplyIdRef.current = next;
        setInlineReplyEventId(next);
      } else {
        closeInlineReplySmooth(open);
      }
      setInlineDraft("");
      setInlineAttachments([]);
    },
    [closeInlineReplySmooth, host.id],
  );

  const handleOpenAgent = useCardAction(
    (agentId: string, serverId?: string | null) => {
      navigation?.openAgent({
        agentId,
        serverId: serverId ?? undefined,
        focusHost: Boolean(serverId),
      });
    },
  );

  const handleSaveMemory = useCallback(
    async (input: {
      key: string;
      content: string;
      category: WatchMemoryCategory;
      scope?: string;
    }): Promise<boolean> => {
      try {
        const res = await upsertMemoryMutation.mutateAsync(input);
        if (!res.ok) {
          toast.error("未能保存记忆，请重试。");
          return false;
        }
        toast.show(res.created ? "已写入长期记忆" : "已更新长期记忆", {
          variant: "success",
        });
        return true;
      } catch (err) {
        toast.error("未能保存记忆，请重试。");
        return false;
      }
    },
    [toast, upsertMemoryMutation],
  );

  const handleDeleteMemory = useCallback(
    async (item: WatchMemoryItem) => {
      setDeletingMemoryId(item.id);
      try {
        const res = await deleteMemoryMutation.mutateAsync({ id: item.id, key: item.key });
        if (!res.ok) {
          toast.error("未能删除记忆，请重试。");
          return;
        }
        toast.show(`已删除记忆`, { variant: "info" });
      } catch (err) {
        toast.error("未能删除记忆，请重试。");
      } finally {
        setDeletingMemoryId((prev) => (prev === item.id ? null : prev));
      }
    },
    [deleteMemoryMutation, toast],
  );

  const [confirmClear, setConfirmClear] = useState<string | null>(null);
  const toolbarIconSize = dockMode ? 26 : 32;
  const clearLabel = hostFilter === "all" ? "清理全部已处理事件" : "清理当前主机已处理事件";
  const toolbarActionsEl = (
    <View testID="paseo-watch-dock-actions" style={styles.toolbarActions}>
      <WatchActionMenu theme={theme} size={toolbarIconSize} label="队列更多操作" onDismiss={() => setConfirmClear(null)}>
        {(close) => {
          const confirming = confirmClear === hostFilter;
          const row = (label: string, icon: string, run: () => void, danger = false, confirmation = false) => (
            <Pressable accessibilityRole="button" onPress={run}
              ref={confirmation && !danger ? ((node: unknown) => (node as { focus?(): void } | null)?.focus?.()) as never : undefined}
              style={[styles.overflowRow, confirmation && styles.confirmationAction, { borderColor: theme.colors.border }]}>
              <Icon name={icon} size={14} color={danger ? theme.colors.statusDanger : theme.colors.foregroundMuted} />
              <Text style={{ color: danger ? theme.colors.statusDanger : theme.colors.foreground, fontSize: 12 }}>{label}</Text>
            </Pressable>
          );
          return confirming ? (
            <View testID="pw-queue-clear-confirm" style={{ gap: 6 }}>
              <Text accessibilityRole="alert" style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 18 }}>
                {hostFilter === "all" ? "清理所有主机的已处理事件？" : "清理当前主机的已处理事件？"}
                此操作无法撤销。
              </Text>
              <View style={{ flexDirection: "row", gap: 6 }}>
                {row("取消", "X", () => setConfirmClear(null), false, true)}
                {row("确认清理", "Trash2", () => {
                  setConfirmClear(null);
                  close();
                  void handleClearHandled();
                }, true, true)}
              </View>
            </View>
          ) : (
            <>
              {row("观星 Bot 设定", "SlidersHorizontal", () => { close(); setPersonaOpen(true); })}
              {onOpenSettings ? row("观星台设置", "Settings", () => {
                close();
                onOpenSettings((title) => toast.error(title));
              }) : null}
              {handledCount > 0 && !clearHandledMutation.isPending
                ? row(clearLabel, "Trash2", () => setConfirmClear(hostFilter), true)
                : null}
            </>
          );
        }}
      </WatchActionMenu>

      <IconTooltipButton
        theme={theme}
        icon="RefreshCw"
        size={toolbarIconSize}
        tooltip="刷新待关注队列"
        disabled={manualRefreshing || (isLoading && !state)}
        loading={manualRefreshing && Boolean(state) && !clearHandledMutation.isPending && !otherPrimaryLoading}
        onPress={handleManualRefresh}
      />
    </View>
  );

  const dropdownTop = dockMode ? 75 : webTopTabsActive ? 41 : 83;

  return (
    <View
      ref={queueRootRef as never}
      testID={dockMode ? "paseo-watch-queue-dock" : "paseo-watch-queue-root"}
      style={[styles.root, { backgroundColor: theme.colors.surface0 }]}
    >
      {dockMode ? (
        <View
          testID="paseo-watch-dock-header"
          style={[
            styles.dockHeader,
            {
              backgroundColor: theme.colors.surface1,
              borderBottomColor: theme.colors.border,
            },
          ]}
        >
          <View style={styles.dockHeaderLeft}>
            <Icon name="Bell" size={14} color={theme.colors.foregroundMuted} />
            <Text style={[styles.dockHeaderTitle, { color: theme.colors.foreground }]} numberOfLines={1}>
              待关注
            </Text>
            {totalAttentionCount > 0 ? (
              <View
                style={[
                  styles.dockCountBadge,
                  {
                    backgroundColor: theme.colors.surface2,
                    borderColor:
                      openDecisions.length > 0 ? theme.colors.accent : theme.colors.border,
                  },
                ]}
              >
                <Text style={[styles.dockCountText, { color: theme.colors.foreground }]}>
                  {totalAttentionCount > 99 ? "99+" : String(totalAttentionCount)}
                </Text>
              </View>
            ) : null}
          </View>
          {toolbarActionsEl}
        </View>
      ) : !webTopTabsActive ? (
        <View
          style={[
            styles.viewTabBar,
            {
              backgroundColor: theme.colors.surface1,
              borderBottomColor: theme.colors.border,
              paddingHorizontal: layout.compact ? 10 : 12,
            },
          ]}
        >
          <View style={styles.viewTabs}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="切换到星台对话"
              onPress={onOpenWatch}
              style={({ pressed }) => [
                styles.viewTab,
                {
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
            >
              <Icon name="Bot" size={13} color={theme.colors.foregroundMuted} />
              <Text style={[styles.viewTabText, { color: theme.colors.foregroundMuted }]}>
                星台对话
              </Text>
            </Pressable>

            <View
              style={[
                styles.viewTab,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.accent,
                },
              ]}
            >
              <Icon name="Bell" size={13} color={theme.colors.foreground} />
              <Text
                style={[
                  styles.viewTabText,
                  { color: theme.colors.foreground, fontWeight: "600" },
                ]}
              >
                {totalAttentionCount > 0 ? `待关注 (${totalAttentionCount})` : "待关注"}
              </Text>
            </View>
          </View>

          {toolbarActionsEl}
        </View>
      ) : null}

      <View
        style={[
          styles.headerBar,
          {
            borderBottomColor: theme.colors.border,
            paddingHorizontal: layout.compact ? 10 : 12,
          },
        ]}
      >
        <View style={styles.dropdownTriggers}>
          {(() => {
            const activeTab = EVENT_FILTER_TABS.find((t) => t.key === filter) ?? EVENT_FILTER_TABS[0]!;
            const baseCount = countWatchEventsForFilter(hostScopedEvents, filter).total;
            const activeCount =
              filter === "pending" || filter === "all"
                ? baseCount + hostScopedDecisions.length
                : baseCount;
            const isOpen = openDropdown === "status";
            const isHovered = hoveredTrigger === "status";
            const isFocused = focusedTrigger === "status";
            return (
                <Pressable
                  ref={statusBtnRef as never}
                  testID="pw-queue-status-filter"
              aria-controls={openDropdown === "status" ? "pw-queue-filter-options" : undefined}
                  accessibilityRole="button"
                  accessibilityLabel="筛选状态"
                  aria-expanded={isOpen}
                  onHoverIn={() => setHoveredTrigger("status")}
                  onHoverOut={() => setHoveredTrigger((p) => (p === "status" ? null : p))}
                  onFocus={() => setFocusedTrigger("status")}
                  onBlur={() => setFocusedTrigger((p) => (p === "status" ? null : p))}
                  onPress={() => toggleDropdown("status")}
                  style={[
                    styles.dropdownBtn,
                    NO_OUTLINE_WEB,
                    WEB_CURSOR_POINTER,
                    {
                      backgroundColor: isOpen || isHovered ? theme.colors.surface2 : theme.colors.surface1,
                      borderColor: isOpen || isFocused
                        ? theme.colors.accent
                        : isHovered
                          ? theme.colors.foregroundMuted
                          : theme.colors.border,
                    },
                  ]}
                >
                <Text
                  numberOfLines={1}
                  style={[styles.dropdownBtnText, { color: theme.colors.foreground }]}
                >
                  {activeCount > 0 ? `${activeTab.label} ${activeCount}` : activeTab.label}
                </Text>
                <View
                  testID={isOpen ? "pw-chevron-open" : "pw-chevron-closed"}
                  style={styles.dropdownChevron}
                >
                  <Icon
                    name="ChevronDown"
                    size={12}
                    color={theme.colors.foregroundMuted}
                  />
                </View>
              </Pressable>
            );
          })()}

          {monitoredHosts.length > 1
            ? (() => {
                const selectedHost =
                  hostFilter === "all"
                    ? null
                    : monitoredHosts.find((h) => h.serverId === hostFilter) ?? null;
                const hostBtnLabel = selectedHost
                  ? selectedHost.hostLabel
                  : `全部主机 (${monitoredHosts.length})`;
                const isOpen = openDropdown === "host";
                const isHovered = hoveredTrigger === "host";
                const isFocused = focusedTrigger === "host";
                return (
                    <Pressable
                      ref={hostBtnRef as never}
                      testID="pw-queue-host-filter"
                    aria-controls={openDropdown === "host" ? "pw-queue-filter-options" : undefined}
                      accessibilityRole="button"
                      accessibilityLabel="筛选主机"
                      aria-expanded={isOpen}
                      onHoverIn={() => setHoveredTrigger("host")}
                      onHoverOut={() => setHoveredTrigger((p) => (p === "host" ? null : p))}
                      onFocus={() => setFocusedTrigger("host")}
                      onBlur={() => setFocusedTrigger((p) => (p === "host" ? null : p))}
                      onPress={() => toggleDropdown("host")}
                      style={[
                        styles.dropdownBtn,
                        styles.hostDropdownBtn,
                        NO_OUTLINE_WEB,
                        WEB_CURSOR_POINTER,
                        {
                          backgroundColor: isOpen || isHovered ? theme.colors.surface2 : theme.colors.surface1,
                          borderColor: isOpen || isFocused
                            ? theme.colors.accent
                            : isHovered
                              ? theme.colors.foregroundMuted
                              : theme.colors.border,
                        },
                      ]}
                    >
                    <Text
                      numberOfLines={1}
                      style={[styles.dropdownBtnText, { color: theme.colors.foreground }]}
                    >
                      {hostBtnLabel}
                    </Text>
                    <View
                      testID={isOpen ? "pw-chevron-open" : "pw-chevron-closed"}
                      style={styles.dropdownChevron}
                    >
                      <Icon
                        name="ChevronDown"
                        size={12}
                        color={theme.colors.foregroundMuted}
                      />
                    </View>
                  </Pressable>
                );
              })()
            : null}
        </View>

        {!dockMode && webTopTabsActive ? toolbarActionsEl : null}
      </View>

      {openDropdown || closingDropdown ? (() => {
        const activeMenu = openDropdown ?? closingDropdown;
        const isClosing = !openDropdown && Boolean(closingDropdown);
        const pad = layout.compact ? 10 : 12;
        const menuPositionStyle = dropdownAnchor
          ? {
              top: dropdownAnchor.top,
              left: dropdownAnchor.left,
              width: dropdownAnchor.width,
              maxHeight: dropdownAnchor.maxHeight,
            }
          : activeMenu === "host"
            ? { top: dropdownTop + 4, right: pad, minWidth: 204 }
            : { top: dropdownTop + 4, left: pad, minWidth: 204 };
        return (
        <View style={styles.dropdownOverlay} pointerEvents={isClosing ? "none" : undefined}>
          <Pressable
            accessible={false}
            focusable={false}
            aria-hidden
            onPress={() => closeDropdownSmooth()}
            style={styles.dropdownBackdrop}
          />
          <View
            key={activeMenu ?? "menu"}
            nativeID="pw-queue-filter-options"
            role={"listbox" as never}
            aria-label={activeMenu === "host" ? "主机筛选" : "状态筛选"}
            aria-hidden={isClosing || undefined}
            testID={isClosing ? "pw-queue-dropdown-menu-closing" : "pw-queue-dropdown-menu"}
            style={[
              styles.dropdownMenu,
              menuPositionStyle,
              {
                backgroundColor: theme.colors.surface1,
                borderColor: theme.colors.border,
              },
            ]}
          >
            {activeMenu === "status"
              ? EVENT_FILTER_TABS.map((tab, idx) => {
                  const active = filter === tab.key;
                  const itemKey = `status:${tab.key}`;
                  const highlighted = hoveredDropdownKey === itemKey || kbdDropdownIndex === idx;
                  const raw = countWatchEventsForFilter(hostScopedEvents, tab.key);
                  const decisionDelta =
                    tab.key === "pending" || tab.key === "all" ? hostScopedDecisions.length : 0;
                  const total = raw.total + decisionDelta;
                  const pending = raw.pending + decisionDelta;
                  const countText =
                    tab.key === "pending" || tab.key === "all"
                      ? String(total)
                      : pending > 0 && pending < total
                        ? `待处理 ${pending} · ${total}`
                        : String(total);
                  const highlightCount =
                    tab.key === "all" ? total > 0 : pending > 0;
                  return (
                    <Pressable
                      key={tab.key}
                      testID={`pw-queue-dropdown-item-status-${tab.key}`}
                      role="option"
                      aria-selected={active}
                      aria-current={highlighted ? "true" : undefined}
                      onHoverIn={() => {
                        setKbdDropdownIndex(-1);
                        setHoveredDropdownKey(itemKey);
                      }}
                      onHoverOut={() =>
                        setHoveredDropdownKey((p) => (p === itemKey ? null : p))
                      }
                      onFocus={() => setKbdDropdownIndex(idx)}
                      onBlur={() => setKbdDropdownIndex((p) => (p === idx ? -1 : p))}
                      onPress={() => {
                        setFilter(tab.key);
                        closeDropdownSmooth();
                      }}
                      style={[
                        styles.dropdownItem,
                        NO_OUTLINE_WEB,
                        WEB_CURSOR_POINTER,
                        idx > 0 ? { borderTopWidth: 1, borderTopColor: theme.colors.border } : null,
                        {
                          backgroundColor: highlighted
                            ? theme.colors.surface2
                            : active
                              ? theme.colors.surface0
                              : "transparent",
                        },
                      ]}
                    >
                      <View style={styles.dropdownItemLeft}>
                        <View style={styles.dropdownCheckSlot}>
                          {active ? (
                            <Icon name="Check" size={13} color={theme.colors.accent} />
                          ) : null}
                        </View>
                        <Text
                          style={[
                            styles.dropdownItemLabel,
                            {
                              color:
                                active || highlighted
                                  ? theme.colors.foreground
                                  : theme.colors.foregroundMuted,
                              fontWeight: active ? "600" : highlighted ? "500" : "400",
                            },
                          ]}
                        >
                          {tab.label}
                        </Text>
                      </View>
                      <Text
                        style={[
                          styles.dropdownItemMeta,
                          {
                            color: highlightCount
                              ? tab.key === "failed" && pending > 0
                                ? theme.colors.statusDanger
                                : theme.colors.accent
                              : total > 0
                                ? theme.colors.foreground
                                : theme.colors.foregroundMuted,
                          },
                        ]}
                      >
                        {countText}
                      </Text>
                    </Pressable>
                  );
                })
              : (
                  <>
                    {(() => {
                      const active = hostFilter === "all";
                      const itemKey = "host:all";
                      const highlighted = hoveredDropdownKey === itemKey || kbdDropdownIndex === 0;
                      return (
                        <Pressable
                          testID="pw-queue-dropdown-item-host-all"
                          role="option"
                          aria-selected={active}
                          aria-current={highlighted ? "true" : undefined}
                          onHoverIn={() => {
                            setKbdDropdownIndex(-1);
                            setHoveredDropdownKey(itemKey);
                          }}
                          onHoverOut={() =>
                            setHoveredDropdownKey((p) => (p === itemKey ? null : p))
                          }
                          onFocus={() => setKbdDropdownIndex(0)}
                          onBlur={() => setKbdDropdownIndex((p) => (p === 0 ? -1 : p))}
                          onPress={() => {
                            setHostFilter("all");
                            closeDropdownSmooth();
                          }}
                          style={[
                            styles.dropdownItem,
                            NO_OUTLINE_WEB,
                            WEB_CURSOR_POINTER,
                            {
                              backgroundColor: highlighted
                                ? theme.colors.surface2
                                : active
                                  ? theme.colors.surface0
                                  : "transparent",
                            },
                          ]}
                        >
                          <View style={styles.dropdownItemLeft}>
                            <View style={styles.dropdownCheckSlot}>
                              {active ? (
                                <Icon name="Check" size={13} color={theme.colors.accent} />
                              ) : null}
                            </View>
                            <Text
                              style={[
                                styles.dropdownItemLabel,
                                {
                                  color:
                                    active || highlighted
                                      ? theme.colors.foreground
                                      : theme.colors.foregroundMuted,
                                  fontWeight: active ? "600" : highlighted ? "500" : "400",
                                },
                              ]}
                            >
                              {`全部主机 (${monitoredHosts.length})`}
                            </Text>
                          </View>
                        </Pressable>
                      );
                    })()}
                    {monitoredHosts.map((h, hIdx) => {
                      const active = hostFilter === h.serverId;
                      const itemKey = `host:${h.serverId}`;
                      const kbdIdx = hIdx + 1;
                      const highlighted = hoveredDropdownKey === itemKey || kbdDropdownIndex === kbdIdx;
                      const hostDecisionCount = openDecisions.filter(
                        (d) => (d.serverId ?? localServerId) === h.serverId,
                      ).length;
                      const pending =
                        h.question + h.permission + h.failed + h.completed + hostDecisionCount;
                      const metaParts: string[] = [];
                      if (h.running > 0) metaParts.push(`运行 ${h.running}`);
                      if (pending > 0) metaParts.push(`待处理 ${pending}`);
                      const statusText = metaParts.length > 0 ? metaParts.join(" · ") : "空闲";
                      return (
                        <Pressable
                          key={h.serverId}
                          testID={`pw-queue-dropdown-item-host-${h.serverId}`}
                          role="option"
                          aria-selected={active}
                          aria-current={highlighted ? "true" : undefined}
                          onHoverIn={() => {
                            setKbdDropdownIndex(-1);
                            setHoveredDropdownKey(itemKey);
                          }}
                          onHoverOut={() =>
                            setHoveredDropdownKey((p) => (p === itemKey ? null : p))
                          }
                          onFocus={() => setKbdDropdownIndex(kbdIdx)}
                          onBlur={() => setKbdDropdownIndex((p) => (p === kbdIdx ? -1 : p))}
                          onPress={() => {
                            setHostFilter(h.serverId);
                            closeDropdownSmooth();
                          }}
                          style={[
                            styles.dropdownItem,
                            NO_OUTLINE_WEB,
                            WEB_CURSOR_POINTER,
                            {
                              borderTopWidth: 1,
                              borderTopColor: theme.colors.border,
                              backgroundColor: highlighted
                                ? theme.colors.surface2
                                : active
                                  ? theme.colors.surface0
                                  : "transparent",
                            },
                          ]}
                        >
                          <View style={styles.dropdownItemLeft}>
                            <View style={styles.dropdownCheckSlot}>
                              {active ? (
                                <Icon name="Check" size={13} color={theme.colors.accent} />
                              ) : null}
                            </View>
                            <Text
                              numberOfLines={1}
                              style={[
                                styles.dropdownItemLabel,
                                {
                                  color:
                                    active || highlighted
                                      ? theme.colors.foreground
                                      : theme.colors.foregroundMuted,
                                  fontWeight: active ? "600" : highlighted ? "500" : "400",
                                },
                              ]}
                            >
                              {h.hostLabel}
                            </Text>
                          </View>
                          <Text
                            style={[
                              styles.dropdownItemMeta,
                              {
                                color:
                                  metaParts.length > 0
                                    ? theme.colors.accent
                                    : theme.colors.foregroundMuted,
                              },
                            ]}
                          >
                            {statusText}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </>
                )}
          </View>
        </View>
        );
      })() : null}

      {loadError && state ? (
        <View style={[styles.noticeBar, { borderBottomColor: theme.colors.border }]}>
          <Text style={[styles.noticeText, { color: theme.colors.statusDanger }]}>
            暂时无法刷新，仍显示上次读取的记录。
          </Text>
        </View>
      ) : state?.storageError ? (
        <View style={[styles.noticeBar, { borderBottomColor: theme.colors.border }]}>
          <Text style={[styles.noticeText, { color: theme.colors.statusWarning }]}>
            暂时无法读取部分记录。请刷新后重试。
          </Text>
        </View>
      ) : formatWatchSubscriptionNotice(subscription.status, subscription.status === "error" ? subscription.error : null) ? (
        <View style={[styles.noticeBar, { borderBottomColor: theme.colors.border }]}>
          <Text style={[styles.noticeText, { color: theme.colors.statusWarning }]}>
            {formatWatchSubscriptionNotice(
              subscription.status,
              subscription.status === "error" ? subscription.error : null,
            )}
          </Text>
        </View>
      ) : null}

      <ScrollView
        ref={scrollRef as never}
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
      >
        {isLoading && !state ? (
          showInitialBodyLoading ? <Loading /> : null
        ) : loadError && !state ? (
          <View style={styles.emptyState}>
            <Icon name="AlertTriangle" size={20} color={theme.colors.statusDanger} />
            <Text style={[styles.emptyTitle, { color: theme.colors.foreground }]}>
              无法加载观星台数据
            </Text>
            <Text style={[styles.emptySubtitle, { color: theme.colors.foregroundMuted }]}>
              请检查主机连接后重试。
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void refetch();
              }}
              style={[
                styles.emptyActionBtn,
                {
                  marginTop: 6,
                  backgroundColor: theme.colors.surface1,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Icon name="RefreshCw" size={12} color={theme.colors.foreground} />
              <Text style={[styles.inlineBtnText, { color: theme.colors.foreground }]}>
                重试
              </Text>
            </Pressable>
          </View>
        ) : renderedEvents.length === 0 && renderedDecisions.length === 0 ? (
          <View style={styles.emptyState}>
            <Icon name="Inbox" size={20} color={theme.colors.foregroundMuted} />
            <Text style={[styles.emptyTitle, { color: theme.colors.foreground }]}>
              {filter === "pending" ? "当前没有待处理事件" : "当前筛选下暂无记录"}
            </Text>
            <Text style={[styles.emptySubtitle, { color: theme.colors.foregroundMuted }]}>
              已转交、已查看或已回复的完成通知可在「全部」或「完成」查看。审批、提问和错误仍列在「待处理」。
            </Text>
          </View>
        ) : (
          <>
            {renderedDecisions.length > 0 ? (
              <View
                testID="pw-decision-section"
                style={[
                  styles.decisionSection,
                  {
                    borderBottomColor: theme.colors.border,
                    backgroundColor: theme.colors.surface0,
                  },
                ]}
              >
                <View
                  style={[
                    styles.decisionSectionHeader,
                    {
                      paddingHorizontal: layout.compact ? 10 : 12,
                      borderBottomColor: theme.colors.border,
                    },
                  ]}
                >
                  <Icon name="Bot" size={12} color={theme.colors.accent} />
                  <Text style={[styles.decisionSectionTitle, { color: theme.colors.accent }]}>
                    {`待决策 · ${visibleDecisions.length}`}
                  </Text>
                </View>
                <View
                  style={[
                    styles.decisionList,
                    {
                      paddingHorizontal: layout.compact ? 10 : 12,
                    },
                  ]}
                >
                  {renderedDecisions.map(({ item: decision, exiting }) => {
                    const entering = !exiting && enteringDecisionIds.has(decision.id);
                    return (
                      <AnimatedQueueCardSlot
                        key={decision.id}
                        entering={entering}
                        exiting={exiting}
                      >
                        <WatchDecisionCard
                          decision={decision}
                          hostId={host.id}
                          hostLabel={
                            decision.serverId && decision.serverId !== localServerId
                              ? hostLabelMap.get(decision.serverId) ?? decision.serverId
                              : null
                          }
                          theme={theme}
                          compact={layout.compact}
                          exiting={exiting}
                          onAnswer={handleAnswerDecision}
                          onDismiss={handleDismissDecision}
                          onLocateSource={handleLocateDecisionSource}
                        />
                      </AnimatedQueueCardSlot>
                    );
                  })}
                </View>
              </View>
            ) : null}
            {renderedEvents.map(({ item: event, exiting }) => {
              const replyOpen = !exiting && inlineReplyEventId === event.id;
              const replyClosing = !exiting && !replyOpen && closingInlineReplyEventId === event.id;
              const entering = !exiting && enteringEventIds.has(event.id);
              return (
                <AnimatedQueueCardSlot
                  key={event.id}
                  entering={entering}
                  exiting={exiting}
                >
                  <EventCard
                    event={event}
                    defaultHostLabel={state?.localHostLabel ?? null}
                    theme={theme}
                    compact={layout.compact}
                    isReplySelected={replyOpen}
                    isBotFocused={false}
                    canOpenAgent={canOpenAgent}
                    resolvingDecision={resolvingMap[event.id] ?? null}
                    dismissing={Boolean(dismissingMap[event.id])}
                    exiting={exiting}
                    actionError={cardErrors[event.id] ?? null}
                    onAnswerQuestion={handleAnswerQuestion}
                    onResolvePermission={handleResolvePermissionSync}
                    onReplyTarget={handleReplyTarget}
                    onFocusBot={handleFocusBotSync}
                    onToggleHandled={handleToggleHandledSync}
                    onOpenAgent={canOpenAgent ? handleOpenAgent : undefined}
                  />

                <AnimatedInlineReplySlot
                  open={replyOpen}
                  closing={replyClosing}
                  onExited={() => setClosingInlineReplyEventId((id) => id === event.id ? null : id)}
                  style={styles.inlinePanelOuter}
                >
                  {replyOpen || replyClosing ? (
                  <View testID="pw-inline-reply-panel-inner" style={styles.inlinePanelInner}>
                  <View
                    ref={inlineBoxRef as never}
                    testID="pw-inline-reply-box"
                    style={[
                      styles.inlineReplyBox,
                      {
                        backgroundColor: theme.colors.surface1,
                        borderBottomColor: theme.colors.border,
                      },
                    ]}
                  >
                    <TextInput
                      ref={inlineInputRef as never}
                      value={inlineDraft}
                      onChangeText={setInlineDraft}
                      onFocus={() => setInlineInputFocused(true)}
                      onBlur={() => setInlineInputFocused(false)}
                      multiline
                      placeholder={`直接回复 ${event.agentTitle}…（支持粘贴/添加图片与文件）`}
                      placeholderTextColor={theme.colors.foregroundMuted}
                      textAlignVertical="top"
                      style={[
                        styles.inlineInput,
                        NO_OUTLINE_WEB,
                        {
                          color: theme.colors.foreground,
                          backgroundColor: theme.colors.surface0,
                          borderColor: inlineInputFocused ? theme.colors.accent : theme.colors.border,
                        },
                      ]}
                    />

                    {inlineAttachments.length > 0 ? (
                      <View style={styles.attachmentList}>
                        {inlineAttachments.map((att) => (
                          <View
                            key={att.id}
                            style={[
                              styles.attachmentChip,
                              {
                                backgroundColor: theme.colors.surface0,
                                borderColor: theme.colors.border,
                              },
                            ]}
                          >
                            {att.kind === "image" && att.previewUrl ? (
                              <Image
                                source={{ uri: att.previewUrl }}
                                style={styles.attachmentThumb}
                                resizeMode="cover"
                              />
                            ) : (
                              <Icon name="FileText" size={13} color={theme.colors.accent} />
                            )}
                            <Text
                              style={[styles.attachmentName, { color: theme.colors.foreground }]}
                              numberOfLines={1}
                            >
                              {att.name}
                            </Text>
                            <Text style={[styles.attachmentSize, { color: theme.colors.foregroundMuted }]}>
                              {formatAttachmentSize(att.size)}
                            </Text>
                            <IconTooltipButton theme={theme} icon="X" tooltip={`移除附件 ${att.name}`}
                              size={26} placement="top" onPress={() =>
                                setInlineAttachments((prev) => prev.filter((x) => x.id !== att.id))
                              } />
                          </View>
                        ))}
                      </View>
                    ) : null}

                    <View testID="pw-inline-reply-footer" style={styles.inlineFooter}>
                      <View testID="pw-inline-reply-behaviors" style={styles.inlineBehaviors}>
                        {Platform.OS === "web" ? (
                          <IconTooltipButton
                            theme={theme}
                            icon="Paperclip"
                            tooltip="添加图片或文件"
                            size={28}
                            backgroundColor={theme.colors.surface0}
                            placement="top"
                            align="left"
                            onPress={() => {
                              void handlePickInlineAttachments();
                            }}
                          />
                        ) : null}
                        {(() => {
                          const isInterrupt = inlineBehavior === "interrupt";
                          return (
                            <Pressable
                              testID="pw-inline-reply-mode-toggle"
                              accessibilityRole="switch"
                              accessibilityState={{ checked: isInterrupt }}
                              aria-checked={isInterrupt}
                              accessibilityLabel={
                                isInterrupt
                                  ? "发送模式：打断当前回合，点击切换为排队"
                                  : "发送模式：排队补充消息，点击切换为打断"
                              }
                              onPress={() =>
                                setInlineBehavior((prev) => (prev === "interrupt" ? "steer" : "interrupt"))
                              }
                              style={({ pressed, hovered, focused }: { pressed: boolean; hovered?: boolean; focused?: boolean }) => [
                                styles.modeToggleBtn,
                                NO_OUTLINE_WEB,
                                WEB_CURSOR_POINTER,
                                {
                                  backgroundColor:
                                    hovered || focused
                                      ? theme.colors.surface2
                                      : isInterrupt
                                        ? theme.colors.surface2
                                        : theme.colors.surface0,
                                  borderColor:
                                    focused || isInterrupt
                                      ? theme.colors.accent
                                      : hovered
                                        ? theme.colors.foregroundMuted
                                        : theme.colors.border,
                                  opacity: pressed ? 0.8 : 1,
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.behaviorText,
                                  {
                                    color: !isInterrupt
                                      ? theme.colors.foreground
                                      : theme.colors.foregroundMuted,
                                    fontWeight: !isInterrupt ? "600" : "500",
                                  },
                                ]}
                                numberOfLines={1}
                              >
                                排队
                              </Text>
                              <View
                                style={[
                                  styles.modeToggleTrack,
                                  {
                                    backgroundColor: isInterrupt
                                      ? theme.colors.accent
                                      : theme.colors.surface1,
                                    borderColor: isInterrupt
                                      ? theme.colors.accent
                                      : theme.colors.border,
                                  },
                                ]}
                              >
                                <View
                                  testID="pw-inline-reply-mode-thumb"
                                  style={[
                                    styles.modeToggleThumb,
                                    {
                                      backgroundColor: isInterrupt
                                        ? theme.colors.accentForeground
                                        : theme.colors.foregroundMuted,
                                    },
                                    Platform.OS === "web"
                                      ? ({ transform: isInterrupt ? "translateX(10px)" : "translateX(0px)" } as unknown as ViewStyle)
                                      : { transform: [{ translateX: isInterrupt ? 10 : 0 }] },
                                  ]}
                                />
                              </View>
                              <Text
                                style={[
                                  styles.behaviorText,
                                  {
                                    color: isInterrupt
                                      ? theme.colors.foreground
                                      : theme.colors.foregroundMuted,
                                    fontWeight: isInterrupt ? "600" : "500",
                                  },
                                ]}
                                numberOfLines={1}
                              >
                                打断
                              </Text>
                            </Pressable>
                          );
                        })()}
                      </View>

                      <View testID="pw-inline-reply-actions" style={styles.inlineBtns}>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => {
                            draftSessionRef.current = {
                              hostId: host.id,
                              eventId: null,
                              gen: draftSessionRef.current.gen + 1,
                            };
                            closeInlineReplySmooth(event.id);
                            setInlineAttachments([]);
                          }}
                          style={({ pressed, hovered, focused }: { pressed: boolean; hovered?: boolean; focused?: boolean }) => [
                            styles.inlineBtn,
                            NO_OUTLINE_WEB,
                            WEB_CURSOR_POINTER,
                            {
                              backgroundColor: hovered || focused ? theme.colors.surface2 : theme.colors.surface0,
                              borderColor: focused
                                ? theme.colors.accent
                                : hovered
                                  ? theme.colors.foregroundMuted
                                  : theme.colors.border,
                              opacity: pressed ? 0.8 : 1,
                            },
                          ]}
                        >
                          <Text style={[styles.inlineBtnText, { color: theme.colors.foregroundMuted }]} numberOfLines={1}>
                            取消
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          disabled={
                            (!inlineDraft.trim() && inlineAttachments.length === 0) ||
                            replyMutation.isPending
                          }
                          onPress={() => {
                            void handleInlineReplySubmit(event);
                          }}
                          style={({ pressed }: { pressed: boolean }) => [
                            styles.inlineBtn,
                            NO_OUTLINE_WEB,
                            WEB_CURSOR_POINTER,
                            {
                              backgroundColor:
                                inlineDraft.trim() || inlineAttachments.length > 0
                                  ? theme.colors.accent
                                  : theme.colors.surface2,
                              borderColor:
                                inlineDraft.trim() || inlineAttachments.length > 0
                                  ? theme.colors.accent
                                  : theme.colors.border,
                              opacity:
                                (!inlineDraft.trim() && inlineAttachments.length === 0) ||
                                replyMutation.isPending
                                  ? 0.55
                                  : pressed
                                    ? 0.84
                                    : 1,
                            },
                          ]}
                        >
                          {replyMutation.isPending ? (
                            <ActivityIndicator size="small" color={theme.colors.accentForeground} />
                          ) : (
                            <Icon
                              name="Send"
                              size={12}
                              color={
                                inlineDraft.trim() || inlineAttachments.length > 0
                                  ? theme.colors.accentForeground
                                  : theme.colors.foregroundMuted
                              }
                            />
                          )}
                          <Text
                            style={[
                              styles.inlineBtnText,
                              {
                                color:
                                  inlineDraft.trim() || inlineAttachments.length > 0
                                    ? theme.colors.accentForeground
                                    : theme.colors.foregroundMuted,
                              },
                            ]}
                            numberOfLines={1}
                          >
                            发送
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  </View>
                  </View>
                  ) : null}
                </AnimatedInlineReplySlot>
              </AnimatedQueueCardSlot>
            );
          })}
          {remainingCount > 0 ? (
            <View style={styles.loadMoreWrap}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`加载更早记录，剩余 ${remainingCount} 条`}
                onPress={() => setVisibleCount((prev) => prev + QUEUE_PAGE_SIZE)}
                style={({ pressed }) => [
                  styles.loadMoreBtn,
                  NO_OUTLINE_WEB,
                  {
                    backgroundColor: theme.colors.surface1,
                    borderColor: theme.colors.border,
                    opacity: pressed ? 0.78 : 1,
                  },
                ]}
              >
                <Text style={[styles.loadMoreText, { color: theme.colors.foregroundMuted }]}>
                  {`加载更早记录（剩余 ${remainingCount} 条）`}
                </Text>
              </Pressable>
            </View>
          ) : null}
          </>
        )}
      </ScrollView>

      <Modal
        title={`观星台 Bot 设定 · ${host.label}`}
        open={personaOpen}
        onOpenChange={setPersonaOpen}
      >
        <Modal.Content>
          <View testID="pw-queue-persona" style={styles.modalBody}>
            {monitoredHosts.length > 1 ? (
              <>
                <Text style={[styles.modalSectionLabel, { color: theme.colors.foreground }]}>
                  观星 Bot 运行主机（点击切换）
                </Text>
                <View style={styles.chipWrap}>
                  {monitoredHosts.map((h) => {
                    const isCurrent = h.serverId === localServerId || h.serverId === host.id;
                    return (
                      <Pressable
                        key={h.serverId}
                        accessibilityRole="button"
                        onPress={() => {
                          if (isCurrent) return;
                          void navigateWatchHostSurface(h.serverId, "watchtower").then(
                            () => setPersonaOpen(false),
                            () => toast.error("无法切换主机，请检查连接后重试。"),
                          );
                        }}
                        style={[
                          styles.providerChip,
                          {
                            backgroundColor: isCurrent ? theme.colors.surface2 : theme.colors.surface1,
                            borderColor: isCurrent ? theme.colors.accent : theme.colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.providerChipText,
                            {
                              color: isCurrent ? theme.colors.foreground : theme.colors.foregroundMuted,
                              fontWeight: isCurrent ? "600" : "400",
                            },
                          ]}
                        >
                          {isCurrent ? `${h.hostLabel} (当前)` : h.hostLabel}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </>
            ) : null}

            <Text style={[styles.modalSectionLabel, { color: theme.colors.foreground }]}>
              模型服务（更改后将开启新的 Bot 会话）
            </Text>
            {loadingProviders && providerOptions.length === 0 ? (
              <ActivityIndicator size="small" color={theme.colors.accent} />
            ) : (
              <View style={styles.chipWrap}>
                {providerOptions.filter((p) => p.available || p.id === providerDraft).map((p) => {
                  const active = p.id === providerDraft;
                  return (
                    <Pressable
                      key={p.id}
                      accessibilityRole="button"
                      onPress={() => {
                        setProviderDraft(p.id);
                        setModelDraft("");
                        setModeDraft(pickSafeDefaultMode(p.modes));
                      }}
                      style={[
                        styles.providerChip,
                        {
                          backgroundColor: active ? theme.colors.surface2 : theme.colors.surface1,
                          borderColor: active ? theme.colors.accent : theme.colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.providerChipText,
                          {
                            color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                            fontWeight: active ? "600" : "400",
                          },
                        ]}
                      >
                        {p.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}

            {activeProviderOption && activeProviderOption.models.length > 0 ? (
              <>
                <Text style={[styles.modalSectionLabel, { color: theme.colors.foreground }]}>
                  模型
                </Text>
                <View style={styles.chipWrap}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setModelDraft("")}
                    style={[
                      styles.providerChip,
                      {
                        backgroundColor: !modelDraft ? theme.colors.surface2 : theme.colors.surface1,
                        borderColor: !modelDraft ? theme.colors.accent : theme.colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.providerChipText,
                        { color: !modelDraft ? theme.colors.foreground : theme.colors.foregroundMuted },
                      ]}
                    >
                      默认
                    </Text>
                  </Pressable>
                  {activeProviderOption.models.slice(0, 12).map((m) => {
                    const active = m.id === modelDraft;
                    return (
                      <Pressable
                        key={m.id}
                        accessibilityRole="button"
                        onPress={() => setModelDraft(m.id)}
                        style={[
                          styles.providerChip,
                          {
                            backgroundColor: active ? theme.colors.surface2 : theme.colors.surface1,
                            borderColor: active ? theme.colors.accent : theme.colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.providerChipText,
                            {
                              color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                              fontWeight: active ? "600" : "400",
                            },
                          ]}
                        >
                          {m.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </>
            ) : null}

            <Text style={[styles.modalSectionLabel, { color: theme.colors.foreground }]}>
              人格与系统提示词
            </Text>
            <Text style={[styles.modalHint, { color: theme.colors.foregroundMuted }]}>
              设定观星台 Bot 的语气、角色定位或调度规则。
            </Text>
            <TextInput
              value={personaDraft}
              onChangeText={(text) => {
                personaModalEditedRef.current = true;
                setPersonaDraft(text);
              }}
              multiline
              numberOfLines={6}
              placeholder="例如：用简短轻松的口吻汇报进展；遇到高风险命令先提醒我再执行…"
              placeholderTextColor={theme.colors.foregroundMuted}
              textAlignVertical="top"
              style={[
                styles.personaInput,
                NO_OUTLINE_WEB,
                {
                  color: theme.colors.foreground,
                  backgroundColor: theme.colors.surface1,
                  borderColor: theme.colors.border,
                },
              ]}
            />
            <View style={styles.modalActions}>
              <Pressable
                accessibilityRole="button"
                disabled={saveBotPersonaMutation.isPending}
                onPress={() => {
                  void handleSavePersona(false);
                }}
                style={[
                  styles.modalBtn,
                  {
                    backgroundColor: theme.colors.surface1,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <Text style={[styles.modalBtnText, { color: theme.colors.foreground }]}>
                  仅保存
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={saveBotPersonaMutation.isPending}
                onPress={() => {
                  void handleSavePersona(true);
                }}
                style={[
                  styles.modalBtn,
                  {
                    backgroundColor: theme.colors.accent,
                    borderColor: theme.colors.accent,
                  },
                ]}
              >
                {saveBotPersonaMutation.isPending ? (
                  <ActivityIndicator size="small" color={theme.colors.accentForeground} />
                ) : (
                  <Icon name="Check" size={13} color={theme.colors.accentForeground} />
                )}
                <Text style={[styles.modalBtnText, { color: theme.colors.accentForeground }]}>
                  保存并立即应用
                </Text>
              </Pressable>
            </View>

            <Text style={[styles.modalSectionLabel, { color: theme.colors.foreground, marginTop: 6 }]}>
              长期记忆
            </Text>
            <WatchMemoryPanel
              theme={theme}
              memories={state?.memories ?? []}
              saving={upsertMemoryMutation.isPending}
              deletingId={deletingMemoryId}
              onSave={handleSaveMemory}
              onDelete={handleDeleteMemory}
            />
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    position: "relative",
    flex: 1,
    minWidth: 0,
  },
  dockHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    height: 36,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    gap: 8,
    zIndex: 30,
  },
  dockHeaderLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  dockHeaderTitle: {
    fontSize: 13,
    fontWeight: "600",
    flexShrink: 1,
  },
  dockCountBadge: {
    borderWidth: 1,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  dockCountText: {
    fontSize: 11,
    fontWeight: "600",
  },
  viewTabBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    height: 44,
    borderBottomWidth: 1,
    gap: 8,
    zIndex: 40,
  },
  viewTabs: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  viewTab: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 32,
    paddingHorizontal: 10,
    borderWidth: 1,
  },
  viewTabText: {
    fontSize: 12.5,
  },
  headerBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    height: 38,
    borderBottomWidth: 1,
    gap: 6,
    zIndex: 20,
  },
  filterPills: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  filterPill: {
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  filterPillText: {
    fontSize: 12,
  },
  confirmationAction: { flex: 1, minWidth: 0, justifyContent: "center" },
  overflowRow: { flexGrow: 1, minHeight: 30, borderWidth: 1, flexDirection: "row", alignItems: "center", paddingHorizontal: 7, gap: 6 },
  toolbarActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  iconAction: {
    display: "flex",
    flexDirection: "row",
    width: 28,
    height: 28,
    padding: 0,
    margin: 0,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  noticeBar: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  noticeText: {
    fontSize: 12,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
  },
  emptyState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 40,
    paddingHorizontal: 20,
    gap: 8,
  },
  emptyTitle: {
    fontSize: 14,
    fontWeight: "600",
  },
  emptySubtitle: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: "center",
  },
  emptyActionBtn: {
    width: "100%",
    maxWidth: 320,
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderWidth: 1,
    paddingHorizontal: 14,
  },
  inlinePanelOuter: {
    width: "100%",
    minWidth: 0,
  },
  inlinePanelClosed: {
    display: "none",
    width: "100%",
    minWidth: 0,
  },
  inlinePanelInner: {
    overflow: "hidden",
    minHeight: 0,
    minWidth: 0,
    width: "100%",
  },
  inlineReplyBox: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 8,
  },
  inlineInput: {
    minHeight: 52,
    maxHeight: 120,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
    lineHeight: 19,
  },
  attachmentList: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  attachmentChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    paddingHorizontal: 6,
    paddingVertical: 4,
    maxWidth: 220,
  },
  attachmentThumb: {
    width: 24,
    height: 24,
  },
  attachmentName: {
    fontSize: 11.5,
    fontWeight: "500",
    flexShrink: 1,
  },
  attachmentSize: {
    fontSize: 11,
  },
  attachmentRemove: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 2,
  },
  inlineFooter: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    width: "100%",
    minWidth: 0,
  },
  inlineBehaviors: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
    gap: 6,
  },
  modeToggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    height: 28,
    borderWidth: 1,
    paddingHorizontal: 8,
    gap: 6,
  },
  modeToggleTrack: {
    width: 24,
    height: 12,
    borderWidth: 1,
    padding: 1,
    justifyContent: "center",
  },
  modeToggleThumb: {
    width: 10,
    height: 8,
  },
  behaviorText: {
    fontSize: 11.5,
  },
  inlineBtns: {
    flex: 1,
    flexBasis: 148,
    minWidth: 148,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  inlineBtn: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderWidth: 1,
    height: 28,
    paddingHorizontal: 10,
  },
  inlineBtnText: {
    fontSize: 12,
    fontWeight: "600",
  },
  modalBody: {
    gap: 10,
  },
  modalSectionLabel: {
    fontSize: 12.5,
    fontWeight: "600",
  },
  chipWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  providerChip: {
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  providerChipText: {
    fontSize: 12,
  },
  modalHint: {
    fontSize: 12.5,
    lineHeight: 19,
  },
  personaInput: {
    minHeight: 132,
    borderWidth: 1,
    padding: 10,
    fontSize: 13,
    lineHeight: 20,
  },
  modalActions: {
    flexDirection: "row",
    width: "100%",
    gap: 8,
  },
  modalBtn: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderWidth: 1,
    minHeight: 36,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  modalBtnText: {
    fontSize: 12.5,
    fontWeight: "600",
  },
  dropdownTriggers: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
  },
  dropdownBtn: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 5,
    height: 28,
    paddingHorizontal: 9,
    borderWidth: 1,
  },
  dropdownChevron: {
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  hostDropdownBtn: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
  },
  dropdownBtnText: {
    fontSize: 12,
    fontWeight: "600",
    flexShrink: 1,
  },
  dropdownOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 40,
  },
  dropdownBackdrop: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  dropdownMenu: {
    position: "absolute",
    borderWidth: 1,
  },
  dropdownItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    minHeight: 36,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  dropdownItemLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  dropdownCheckSlot: {
    width: 14,
    height: 14,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  dropdownItemLabel: {
    fontSize: 12.5,
    flexShrink: 1,
  },
  dropdownItemMeta: {
    fontSize: 11.5,
  },
  loadMoreWrap: {
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  loadMoreBtn: {
    borderWidth: 1,
    minHeight: 34,
    paddingHorizontal: 12,
    paddingVertical: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  loadMoreText: {
    fontSize: 12,
    fontWeight: "500",
  },
  decisionSection: {
    borderBottomWidth: 1,
  },
  decisionSectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 30,
    borderBottomWidth: 1,
  },
  decisionSectionTitle: {
    fontSize: 11.5,
    fontWeight: "600",
    lineHeight: 16,
  },
  decisionList: {
    paddingVertical: 9,
    gap: 8,
  },
});
