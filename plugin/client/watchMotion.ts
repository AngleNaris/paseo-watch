import { Platform } from "react-native";

interface MotionGlobal {
  matchMedia?(query: string): { matches: boolean };
  requestAnimationFrame?(cb: () => void): number;
  cancelAnimationFrame?(id: number): void;
}

interface WebAnimatableNode {
  scrollHeight?: number;
  offsetHeight?: number;
  getBoundingClientRect?: () => { height: number; width: number };
  animate?: (
    keyframes: Array<Record<string, string | number>>,
    options: { duration: number; easing: string; fill?: "none" | "forwards" | "backwards" | "both" },
  ) => { cancel?: () => void };
  getAnimations?: () => Array<{ cancel?: () => void }>;
}

const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";
const EASE_IN_OUT = "cubic-bezier(0.4, 0, 0.2, 1)";

export function prefersReducedMotion(): boolean {
  if (Platform.OS !== "web") return false;
  try {
    const g = globalThis as unknown as MotionGlobal;
    return Boolean(g.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  } catch {
    return false;
  }
}

function asAnimatable(node: unknown): WebAnimatableNode | null {
  if (Platform.OS !== "web" || !node || typeof node !== "object") return null;
  const el = node as WebAnimatableNode;
  return typeof el.animate === "function" ? el : null;
}

/**
 * Exact-height reveal via WAAPI (fail-open: no fill-forwards so height/overflow
 * return to natural auto/visible as soon as the animation completes or cancels).
 */
export function animateWebRevealHeight(
  node: unknown,
  options?: { duration?: number; translateY?: number; scale?: number },
): void {
  if (prefersReducedMotion()) return;
  const el = asAnimatable(node);
  if (!el) return;
  const targetH = Math.ceil(
    el.scrollHeight || el.getBoundingClientRect?.().height || el.offsetHeight || 0,
  );
  if (targetH <= 0) return;
  const duration = options?.duration ?? 220;
  const ty = options?.translateY ?? -6;
  const sc = options?.scale ?? 1;
  const fromTransform = sc !== 1
    ? `translate3d(0, ${ty}px, 0) scale(${sc})`
    : `translate3d(0, ${ty}px, 0)`;
  const toTransform = sc !== 1
    ? "translate3d(0, 0, 0) scale(1)"
    : "translate3d(0, 0, 0)";
  try {
    el.getAnimations?.().forEach((a) => a.cancel?.());
    el.animate?.(
      [
        {
          height: "0px",
          opacity: 0,
          overflow: "hidden",
          transform: fromTransform,
        },
        {
          height: `${targetH}px`,
          opacity: 1,
          overflow: "hidden",
          transform: toTransform,
        },
      ],
      { duration, easing: EASE_OUT },
    );
  } catch {
    // Fail open: element stays visible at its natural height.
  }
}

/**
 * Two-phase exact-height collapse via WAAPI: fade out cleanly first, then
 * smoothly collapse actual height to 0px before unmount.
 */
export function animateWebCollapseHeight(
  node: unknown,
  options?: { duration?: number; translateY?: number; scale?: number; fadeStop?: number },
): void {
  if (prefersReducedMotion()) return;
  const el = asAnimatable(node);
  if (!el) return;
  const startH = Math.ceil(
    el.getBoundingClientRect?.().height || el.scrollHeight || el.offsetHeight || 0,
  );
  if (startH <= 0) return;
  const duration = options?.duration ?? 200;
  const ty = options?.translateY ?? -4;
  const sc = options?.scale ?? 1;
  const fadeStop = Math.max(0.25, Math.min(0.65, options?.fadeStop ?? 0.42));
  const midTransform = sc !== 1
    ? `translate3d(0, ${ty}px, 0) scale(${sc})`
    : `translate3d(0, ${ty}px, 0)`;
  try {
    el.getAnimations?.().forEach((a) => a.cancel?.());
    el.animate?.(
      [
        {
          height: `${startH}px`,
          opacity: 1,
          overflow: "hidden",
          transform: sc !== 1 ? "translate3d(0, 0, 0) scale(1)" : "translate3d(0, 0, 0)",
        },
        {
          height: `${startH}px`,
          opacity: 0,
          overflow: "hidden",
          transform: midTransform,
          offset: fadeStop,
        },
        {
          height: "0px",
          opacity: 0,
          overflow: "hidden",
          marginTop: "0px",
          marginBottom: "0px",
          paddingTop: "0px",
          paddingBottom: "0px",
          transform: midTransform,
        },
      ],
      { duration, easing: EASE_IN_OUT, fill: "forwards" },
    );
  } catch {
    // Ignore unsupported WAAPI environments.
  }
}

/**
 * Smooth in-place height interpolation between a pre-commit height and the new
 * committed layout height (fail-open: releases height/overflow automatically).
 */
export function animateWebHeightDelta(
  node: unknown,
  prevHeight: number,
  options?: { duration?: number },
): void {
  if (prefersReducedMotion() || !Number.isFinite(prevHeight) || prevHeight <= 0) return;
  const el = asAnimatable(node);
  if (!el) return;
  const nextHeight = Math.ceil(
    el.getBoundingClientRect?.().height || el.scrollHeight || el.offsetHeight || 0,
  );
  if (nextHeight <= 0 || Math.abs(nextHeight - prevHeight) < 2) return;
  const duration = options?.duration ?? 210;
  try {
    el.getAnimations?.().forEach((a) => a.cancel?.());
    el.animate?.(
      [
        { height: `${Math.ceil(prevHeight)}px`, overflow: "hidden" },
        { height: `${nextHeight}px`, overflow: "hidden" },
      ],
      { duration, easing: EASE_OUT },
    );
  } catch {
    // Fail open.
  }
}

export function measureWebHeight(node: unknown): number {
  if (Platform.OS !== "web" || !node || typeof node !== "object") return 0;
  const el = node as WebAnimatableNode;
  return Math.ceil(el.getBoundingClientRect?.().height || el.offsetHeight || 0);
}

export function scheduleWebFrame(cb: () => void): () => void {
  if (Platform.OS !== "web") {
    const timer = setTimeout(cb, 0);
    return () => clearTimeout(timer);
  }
  const g = globalThis as unknown as MotionGlobal;
  if (typeof g.requestAnimationFrame === "function") {
    let raf2 = 0;
    const raf1 = g.requestAnimationFrame(() => {
      if (typeof g.requestAnimationFrame === "function") {
        raf2 = g.requestAnimationFrame(cb);
      } else {
        cb();
      }
    });
    return () => {
      g.cancelAnimationFrame?.(raf1);
      if (raf2) g.cancelAnimationFrame?.(raf2);
    };
  }
  const timer = setTimeout(cb, 16);
  return () => clearTimeout(timer);
}
